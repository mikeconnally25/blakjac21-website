import { getSession } from "./session.js";
import {
  getAltSoftBlockIndex,
  getUserByKickId,
  linkStakeUsername,
  listUsers,
  removeUser,
  setUserAffGranted,
  setUserBanned,
} from "./users.js";
import { isKickAdmin } from "./admins.js";
import { getClientIp, getUserAgent } from "./client-ip.js";

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") {
    return req.body;
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString();
  if (!raw) return {};

  return JSON.parse(raw);
}

export async function handleStakeLink(req, res) {
  const session = await getSession(req);
  if (!session?.kickUserId) {
    sendJson(res, 401, { error: "Sign in with Kick first." });
    return;
  }

  try {
    const body = await readJsonBody(req);
    const user = await linkStakeUsername(session.kickUserId, body.stakeUsername, {
      username: session.username,
      profilePicture: session.profilePicture,
    });
    sendJson(res, 200, {
      ok: true,
      user: {
        kickUserId: user.kickUserId,
        username: user.username,
        profilePicture: user.profilePicture,
        stakeUsername: user.stakeUsername,
        stakeLinkedAt: user.stakeLinkedAt,
        stakeCodeVerified: user.stakeCodeVerified,
        stakeCodeVerifiedAt: user.stakeCodeVerifiedAt,
        isAdmin: session.isAdmin,
      },
    });
  } catch (err) {
    sendJson(res, 400, { error: err.message || "Could not link Stake account." });
  }
}

export async function handleUsersList(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  try {
    const { users, altClusters } = await listUsers();
    sendJson(res, 200, {
      users,
      altClusters,
      total: users.length,
      altClusterCount: altClusters.length,
    });
  } catch {
    sendJson(res, 500, { error: "Could not load users." });
  }
}

export async function handleUserAffGrant(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "Invalid request body." });
    return;
  }

  if (typeof body.granted !== "boolean") {
    sendJson(res, 400, { error: "Provide granted as true or false." });
    return;
  }

  try {
    const user = await setUserAffGranted(body.kickUserId, body.granted);
    const { users, altClusters } = await listUsers();
    sendJson(res, 200, {
      ok: true,
      user: {
        kickUserId: user.kickUserId,
        username: user.username,
        affGranted: Boolean(user.affGranted),
      },
      users,
      altClusters,
      total: users.length,
      altClusterCount: altClusters.length,
    });
  } catch (error) {
    sendJson(res, 400, {
      error: error.message || "Could not update AFF status.",
    });
  }
}

export async function handleUserSetStake(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "Invalid request body." });
    return;
  }

  const kickUserId = String(body.kickUserId || "").trim();
  if (!kickUserId) {
    sendJson(res, 400, { error: "Provide a kickUserId." });
    return;
  }

  try {
    const user = await linkStakeUsername(kickUserId, body.stakeUsername);
    const { users, altClusters } = await listUsers();
    sendJson(res, 200, {
      ok: true,
      user: {
        kickUserId: user.kickUserId,
        username: user.username,
        stakeUsername: user.stakeUsername,
        stakeLinkedAt: user.stakeLinkedAt,
        stakeCodeVerified: user.stakeCodeVerified,
      },
      users,
      altClusters,
      total: users.length,
      altClusterCount: altClusters.length,
    });
  } catch (error) {
    sendJson(res, 400, {
      error: error.message || "Could not update Stake username.",
    });
  }
}

async function assertAdminCanModerateTarget(session, kickUserId) {
  const userId = String(kickUserId || "").trim();
  if (!userId) {
    throw new Error("Provide a kickUserId.");
  }

  if (String(session.kickUserId) === userId) {
    throw new Error("You cannot ban or remove your own account.");
  }

  const target = await getUserByKickId(userId);
  if (!target) {
    throw new Error("User not found.");
  }

  if (
    isKickAdmin({
      name: target.username,
      username: target.username,
      user_id: target.kickUserId,
    })
  ) {
    throw new Error("Cannot ban or remove an admin account.");
  }

  return target;
}

export async function handleUserBan(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "Invalid request body." });
    return;
  }

  if (typeof body.banned !== "boolean") {
    sendJson(res, 400, { error: "Provide banned as true or false." });
    return;
  }

  try {
    let user;
    if (body.confirmAlt) {
      await assertAdminCanModerateTarget(session, body.kickUserId);
      const target = await getUserByKickId(body.kickUserId);
      const reason = String(target?.banReason || "");
      const review =
        Boolean(target?.banned) &&
        (reason === "alt-review" || (reason === "alt" && !target?.banConfirmed));
      const flagged = Boolean(
        (await getAltSoftBlockIndex()).get(String(body.kickUserId || "").trim())
          ?.softBlocked
      );
      if (!review && !flagged) {
        throw new Error("Only a flagged alt account can be confirmed.");
      }
      user = await setUserBanned(body.kickUserId, true, "alt");
    } else {
      if (body.banned) {
        await assertAdminCanModerateTarget(session, body.kickUserId);
      }
      user = await setUserBanned(body.kickUserId, body.banned);
    }
    const { users, altClusters } = await listUsers();
    sendJson(res, 200, {
      ok: true,
      user: {
        kickUserId: user.kickUserId,
        username: user.username,
        banned: Boolean(user.banned),
        bannedAt: user.bannedAt || null,
        banReason: user.banReason || null,
        banDetail: user.banDetail || null,
        banConfirmed: Boolean(user.banConfirmed),
      },
      users,
      altClusters,
      total: users.length,
      altClusterCount: altClusters.length,
    });
  } catch (error) {
    sendJson(res, 400, {
      error: error.message || "Could not update ban status.",
    });
  }
}

export async function handleUserRemove(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "Invalid request body." });
    return;
  }

  try {
    await assertAdminCanModerateTarget(session, body.kickUserId);
    const removed = await removeUser(body.kickUserId);
    const { users, altClusters } = await listUsers();
    sendJson(res, 200, {
      ok: true,
      removed,
      users,
      altClusters,
      total: users.length,
      altClusterCount: altClusters.length,
    });
  } catch (error) {
    sendJson(res, 400, {
      error: error.message || "Could not remove account.",
    });
  }
}

export { getClientIp, getUserAgent };
