import {
  buildAuthorizeUrl,
  createPkcePair,
  exchangeCodeForTokenWithFallback,
  fetchKickUser,
} from "../lib/kick-auth.js";
import { ensureKickConfig, getKickConfig } from "../lib/config.js";
import { isAdminKeyAccount, isKickAdmin, resolveSessionAdmin } from "../lib/admins.js";
import {
  adminKeyIsLimited,
  adminKeyMatches,
  clearAdminKeyFailures,
  noteAdminKeyFailure,
} from "../lib/admin-key.js";
import {
  appendSetCookies,
  buildSessionCookie,
  clearCookie,
  clearSession,
  consumeOAuthState,
  createOAuthCookie,
  createSignedOAuthState,
  getBotOAuthState,
  getOAuthState,
  getRawSession,
} from "../lib/session.js";

import { banVisitorMessage, enforceAltBans, ensureUserRecord, getUserByKickId, setUserAdminKeyAccepted, setUserBanned, upsertKickUser, withLiveUserBadges } from "../lib/users.js";
import { getClientGeo, getClientIp, getUserAgent } from "../lib/client-ip.js";
import { detectVpnOrProxy, getVpnBlockMessage } from "../lib/vpn-check.js";
import { handleKickBotCallback } from "./kick-bot-auth-handlers.js";

function buildBonusHuntBotRedirect(params) {
  const url = new URL("/bonus-hunt/", "http://local");
  Object.entries(params).forEach(([key, value]) => {
    url.searchParams.set(key, value);
  });
  return `${url.pathname}${url.search}`;
}

function redirect(res, location, cookies) {
  if (cookies) {
    appendSetCookies(res, cookies);
  }
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.end();
}

function requestHostname(req) {
  return String(req.headers.host || "")
    .split(",")[0]
    .trim()
    .replace(/:\d+$/, "")
    .toLowerCase();
}

/**
 * Kick's registered redirect is the other Vercel project. That project does
 * not share this site's sign-in secret, so forward the callback home.
 */
function bounceOAuthToPublicSite(req, res) {
  const host = requestHostname(req);
  if (!host.endsWith(".vercel.app")) return false;

  const incoming = new URL(req.url, "https://local");
  if (
    !incoming.searchParams.get("code") &&
    !incoming.searchParams.get("state") &&
    !incoming.searchParams.get("error")
  ) {
    return false;
  }

  const dest = new URL("/api/auth/callback", "https://www.blakjac21.com");
  for (const [key, value] of incoming.searchParams) {
    dest.searchParams.append(key, value);
  }
  redirect(res, dest.toString());
  return true;
}

function authErrorMessage({ code, state, oauth }) {
  if (!code) {
    return "Kick did not return an authorization code. Check that your redirect URI matches exactly in Kick developer settings.";
  }
  if (!state) {
    return "Kick did not return OAuth state. Try signing in again.";
  }
  if (!oauth) {
    return "Sign-in could not be verified. Please try again.";
  }
  return "Missing authorization data";
}

function sanitizeReturnTo(value) {
  if (!value || typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const url = new URL(value, "http://local");
    if (url.origin !== "http://local") return "/";
    url.searchParams.delete("auth");
    url.searchParams.delete("message");
    url.searchParams.delete("kickBot");
    const qs = url.searchParams.toString();
    return `${url.pathname}${qs ? `?${qs}` : ""}`;
  } catch {
    return "/";
  }
}

function buildAuthRedirect(returnTo, params) {
  const path = sanitizeReturnTo(returnTo);
  const url = new URL(path, "http://local");
  Object.entries(params).forEach(([key, val]) => {
    url.searchParams.set(key, val);
  });
  return `${url.pathname}${url.search}`;
}

export async function handleLogin(req, res) {
  const config = getKickConfig(req);
  ensureKickConfig(config);

  const loginUrl = new URL(req.url, config.baseUrl);
  const returnTo = sanitizeReturnTo(loginUrl.searchParams.get("returnTo"));

  const { codeVerifier, codeChallenge } = createPkcePair();
  // Signed state carries PKCE verifier so callbacks work without cookies/Redis.
  const state = await createSignedOAuthState({
    codeVerifier,
    returnTo,
    kind: "user",
  });

  const oauthCookie = await createOAuthCookie({ state, codeVerifier, returnTo });

  const authorizeUrl = buildAuthorizeUrl({
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    scopes: ["user:read"],
    state,
    codeChallenge,
  });

  redirect(res, authorizeUrl, [oauthCookie, clearCookie("kick_bot_oauth")]);
}

export async function handleCallback(req, res) {
  const config = getKickConfig(req);
  ensureKickConfig(config);

  const url = new URL(req.url, config.baseUrl);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");

  if (bounceOAuthToPublicSite(req, res)) {
    return;
  }

  const oauth = await getOAuthState(req, state);
  const botOAuth = await getBotOAuthState(req, state);

  const returnTo = sanitizeReturnTo(oauth?.returnTo);

  if (error) {
    if (botOAuth) {
      redirect(
        res,
        buildBonusHuntBotRedirect({
          kickBot: "error",
          message: errorDescription || error,
        }),
        clearCookie("kick_bot_oauth")
      );
      return;
    }

    redirect(
      res,
      buildAuthRedirect(returnTo, {
        auth: "error",
        message: errorDescription || error,
      })
    );
    return;
  }

  if (botOAuth && state === botOAuth.state) {
    return handleKickBotCallback(req, res, { code, state, oauth: botOAuth });
  }

  if (!code || !state || !oauth) {
    redirect(
      res,
      buildAuthRedirect(returnTo, {
        auth: "error",
        message: authErrorMessage({ code, state, oauth }),
      })
    );
    return;
  }

  if (state !== oauth.state) {
    redirect(
      res,
      buildAuthRedirect(returnTo, {
        auth: "error",
        message: "Invalid OAuth state",
      })
    );
    return;
  }

  try {
    const tokens = await exchangeCodeForTokenWithFallback({
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri,
      codeVerifier: oauth.codeVerifier,
    });

    const kickUser = await fetchKickUser(tokens.access_token);
    const kickUserId = String(
      kickUser?.user_id ?? kickUser?.id ?? kickUser?.userId ?? ""
    );
    const adminLogin = isKickAdmin(kickUser);

    if (kickUserId) {
      const existing = await getUserByKickId(kickUserId);
      if (existing?.banned && !adminLogin) {
        let current = existing;
        const reason = String(existing.banReason || "");
        if (reason === "alt" || reason === "alt-review") {
          try {
            await enforceAltBans();
            current = (await getUserByKickId(kickUserId)) || existing;
          } catch (error) {
            console.error("Could not refresh alt review:", error.message);
          }
        }
        if (current?.banned) {
          await consumeOAuthState(state);
          redirect(
            res,
            buildAuthRedirect(oauth.returnTo, {
              auth: "error",
              message: banVisitorMessage(current),
            }),
            clearCookie("kick_oauth")
          );
          return;
        }
      }
      if (existing?.banned && adminLogin) {
        await setUserBanned(kickUserId, false);
      }
    }

    if (!adminLogin) {
      const vpn = await detectVpnOrProxy(getClientIp(req));
      if (vpn.blocked) {
        await consumeOAuthState(state);
        redirect(
          res,
          buildAuthRedirect(oauth.returnTo, {
            auth: "error",
            message: vpn.message || getVpnBlockMessage(),
          }),
          clearCookie("kick_oauth")
        );
        return;
      }
    }

    const geo = getClientGeo(req);
    const user = await upsertKickUser(kickUser, {
      ip: getClientIp(req),
      userAgent: getUserAgent(req),
      city: geo?.city || null,
      region: geo?.region || null,
      country: geo?.country || null,
    });

    if (user?.banned && !isKickAdmin(kickUser)) {
      await consumeOAuthState(state);
      redirect(
        res,
        buildAuthRedirect(oauth.returnTo, {
          auth: "error",
          message: banVisitorMessage(user),
        }),
        clearCookie("kick_oauth")
      );
      return;
    }

    if (user?.banned && isKickAdmin(kickUser)) {
      await setUserBanned(user.kickUserId, false);
    }

    const sessionPayload = {
      kickUserId: user.kickUserId,
      username: user.username,
      profilePicture: user.profilePicture,
      isNew: user.isNew,
    };
    if (
      user.adminKeyAccepted &&
      isAdminKeyAccount({ kickUserId: user.kickUserId, user_id: user.kickUserId })
    ) {
      sessionPayload.adminKeyAccepted = true;
    }
    const sessionCookie = await buildSessionCookie(sessionPayload);

    const redirectFlag = user.isNew ? "created" : "signed-in";
    await consumeOAuthState(state);
    redirect(res, buildAuthRedirect(oauth.returnTo, { auth: redirectFlag }), [
      sessionCookie,
      clearCookie("kick_oauth"),
    ]);
  } catch (err) {
    console.error("OAuth callback failed:", err);
    redirect(
      res,
      buildAuthRedirect(oauth.returnTo, {
        auth: "error",
        message: err.message,
      })
    );
  }
}

export async function handleMe(req, res) {
  const session = await getRawSession(req);

  if (!session) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ authenticated: false }));
    return;
  }

  const storedUser = await getUserByKickId(session.kickUserId);
  const keyAccount = isAdminKeyAccount({
    kickUserId: session.kickUserId,
    user_id: session.kickUserId,
  });
  const stillUnlocked = Number(session.adminUntil) * 1000 > Date.now();
  let accepted =
    keyAccount &&
    (Boolean(storedUser?.adminKeyAccepted) ||
      Boolean(session.adminKeyAccepted) ||
      stillUnlocked);
  if (accepted && storedUser && !storedUser.adminKeyAccepted) {
    try {
      await setUserAdminKeyAccepted(session.kickUserId);
    } catch (error) {
      console.error("Could not keep admin key unlock:", error.message);
    }
  }
  const admin = resolveSessionAdmin({
    ...session,
    adminKeyAccepted: accepted,
  });
  const sessionIsAdmin = admin.isAdmin;

  if (storedUser?.banned && sessionIsAdmin) {
    await setUserBanned(session.kickUserId, false);
  } else if (storedUser?.banned) {
    let message = banVisitorMessage(storedUser);
    const reason = String(storedUser.banReason || "");
    if (
      (reason === "alt" || reason === "alt-review") &&
      !storedUser.banDetail
    ) {
      try {
        await enforceAltBans();
        const current =
          (await getUserByKickId(session.kickUserId)) || storedUser;
        message = banVisitorMessage(current);
      } catch (error) {
        console.error("Could not refresh alt review:", error.message);
      }
    }
    clearSession(res);
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        authenticated: false,
        error: message,
      })
    );
    return;
  }

  const { getParticipationBlock } = await import("./users.js");
  const block = await getParticipationBlock(session.kickUserId);
  if (block.blocked) {
    clearSession(res);
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        authenticated: false,
        error:
          block.reason === "alt-review"
            ? banVisitorMessage({
                banned: true,
                banReason: "alt-review",
                banDetail: block.detail,
                banConfirmed: false,
              })
            : "This account is blocked and cannot participate.",
      })
    );
    return;
  }

  try {
    await ensureUserRecord({
      kickUserId: session.kickUserId,
      username: session.username,
      profilePicture: session.profilePicture,
    });
  } catch (err) {
    console.error("Could not persist user record:", err);
  }

  const refreshedUser = (await getUserByKickId(session.kickUserId)) || storedUser;
  const user = await withLiveUserBadges({
    ...session,
    stakeUsername: refreshedUser?.stakeUsername ?? null,
    stakeLinkedAt: refreshedUser?.stakeLinkedAt ?? null,
    stakeCodeVerified: refreshedUser?.stakeCodeVerified ?? false,
    stakeCodeVerifiedAt: refreshedUser?.stakeCodeVerifiedAt ?? null,
    affGranted: Boolean(refreshedUser?.affGranted),
    isAdmin: sessionIsAdmin,
    adminEligible: admin.adminEligible,
  });
    delete user.adminUntil;
    delete user.adminKeyAccepted;

  // Sliding session: extend cookie so active users stay signed in.
  try {
    const sessionPayload = {
      kickUserId: session.kickUserId,
      username: user.username || session.username,
      profilePicture: user.profilePicture || session.profilePicture,
      isNew: Boolean(session.isNew),
    };
    if (sessionIsAdmin) sessionPayload.adminKeyAccepted = true;
    const sessionCookie = await buildSessionCookie(sessionPayload);
    appendSetCookies(res, sessionCookie);
  } catch (err) {
    console.error("Could not refresh session cookie:", err.message);
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      authenticated: true,
      user,
    })
  );
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendAuthJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

export async function handleAdminKey(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end("Method not allowed");
    return;
  }

  const session = await getRawSession(req);
  if (!session?.kickUserId) {
    sendAuthJson(res, 401, { error: "Sign in with Kick first." });
    return;
  }

  const ip = getClientIp(req) || "unknown";
  if (adminKeyIsLimited(ip)) {
    sendAuthJson(res, 429, { error: "Too many attempts. Try again later." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    sendAuthJson(res, 400, { error: "Invalid request body." });
    return;
  }

  const eligible = isAdminKeyAccount({
    kickUserId: session.kickUserId,
    user_id: session.kickUserId,
  });
  const accepted = eligible && adminKeyMatches(body?.key);
  if (!accepted) {
    noteAdminKeyFailure(ip);
    sendAuthJson(res, 401, { error: "That key was not accepted." });
    return;
  }

  clearAdminKeyFailures(ip);
  await setUserAdminKeyAccepted(session.kickUserId);
  const sessionCookie = await buildSessionCookie({
    kickUserId: session.kickUserId,
    username: session.username,
    profilePicture: session.profilePicture || null,
    isNew: Boolean(session.isNew),
    adminKeyAccepted: true,
  });
  appendSetCookies(res, sessionCookie);
  sendAuthJson(res, 200, { ok: true });
}

export async function handleLogout(req, res) {
  clearSession(res);
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: true }));
}
