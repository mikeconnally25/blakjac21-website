import fs from "fs/promises";
import path from "path";
import { listGuessUserProfiles } from "./guesses.js";
import { listGiveawayUserProfiles } from "./giveaway-entries.js";
import { listSlotRequestUserProfiles } from "./slot-requests.js";
import { isStakeUsernameOnAffiliateCode, fetchAffiliateRoster } from "./leaderboard-handlers.js";
import { getStakeTrackingMap } from "./stake-affiliate-postback.js";
import {
  getActiveKickSubscriberIndex,
  isActiveKickSubscriber,
  isKickSubscriberInIndex,
} from "./kick-subscribers.js";
import { isIgnoredLoginIp, normalizeIp } from "./client-ip.js";
import { getPointsBalancesMap } from "./points.js";
import { isKickAdmin } from "./admins.js";
import { isAltImmune } from "./alt-immunity.js";

const DATA_DIR = path.resolve("data");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const USERS_KEY = "bj:users";
const MAX_LOGIN_HISTORY = 25;

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

  if (!url || !token) {
    return null;
  }

  return { url: url.replace(/\/$/, ""), token };
}

function resolveKickUserId(kickProfile) {
  const id = kickProfile?.user_id ?? kickProfile?.id ?? kickProfile?.userId;
  return id ? String(id) : "";
}

function buildUser(kickProfile, existing = null) {
  const kickUserId = resolveKickUserId(kickProfile);
  const now = new Date().toISOString();

  return {
    kickUserId,
    username: kickProfile.name || kickProfile.username || `user-${kickUserId}`,
    profilePicture: kickProfile.profile_picture || null,
    createdAt: existing?.createdAt || now,
    lastLoginAt: now,
    loginHistory: normalizeLoginHistory(existing?.loginHistory),
    isNew: !existing,
  };
}

function normalizeLoginHistory(history) {
  if (!Array.isArray(history)) {
    return [];
  }

  return history
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => {
      const rawIp = normalizeIp(entry.ip);
      return {
        ip: rawIp && !isIgnoredLoginIp(rawIp) ? rawIp : null,
        at: entry.at || null,
        userAgent: entry.userAgent ? String(entry.userAgent).slice(0, 240) : null,
        city: entry.city ? String(entry.city).slice(0, 80) : null,
        region: entry.region ? String(entry.region).slice(0, 80) : null,
        country: entry.country ? String(entry.country).slice(0, 80) : null,
      };
    })
    .filter((entry) => entry.at)
    .slice(-MAX_LOGIN_HISTORY);
}

function appendLoginHistory(existingHistory, loginMeta = null) {
  const history = normalizeLoginHistory(existingHistory);
  if (!loginMeta || typeof loginMeta !== "object") {
    return history;
  }

  const rawIp = normalizeIp(loginMeta.ip);
  // Keep a login event even when IP is missing/local; only store public IPs.
  const ip = rawIp && !isIgnoredLoginIp(rawIp) ? rawIp : null;
  const at = loginMeta.at || new Date().toISOString();
  const userAgent = loginMeta.userAgent
    ? String(loginMeta.userAgent).slice(0, 240)
    : null;
  const city = loginMeta.city ? String(loginMeta.city).slice(0, 80) : null;
  const region = loginMeta.region ? String(loginMeta.region).slice(0, 80) : null;
  const country = loginMeta.country
    ? String(loginMeta.country).slice(0, 80)
    : null;
  const last = history[history.length - 1];

  if (
    last &&
    last.ip === ip &&
    Date.now() - Date.parse(last.at) < 60 * 60 * 1000
  ) {
    history[history.length - 1] = {
      ip,
      at,
      userAgent: userAgent || last.userAgent || null,
      city: city || last.city || null,
      region: region || last.region || null,
      country: country || last.country || null,
    };
    return history;
  }

  history.push({ ip, at, userAgent, city, region, country });
  return history.slice(-MAX_LOGIN_HISTORY);
}

function toStoredUser(user) {
  const loginHistory = normalizeLoginHistory(user.loginHistory);
  const banned = Boolean(user.banned);
  return {
    kickUserId: user.kickUserId,
    username: user.username,
    profilePicture: user.profilePicture,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    stakeUsername: user.stakeUsername ?? null,
    stakeLinkedAt: user.stakeLinkedAt ?? null,
    stakeCodeVerified: Boolean(user.stakeCodeVerified),
    stakeCodeVerifiedAt: user.stakeCodeVerifiedAt ?? null,
    affGranted: Boolean(user.affGranted),
    banned,
    bannedAt: banned ? user.bannedAt || null : null,
    banReason: banned ? user.banReason || null : null,
    banDetail: banned ? user.banDetail || null : null,
    banConfirmed: banned ? Boolean(user.banConfirmed) : false,
    altExempt: Boolean(user.altExempt),
    adminKeyAccepted: Boolean(user.adminKeyAccepted),
    loginHistory,
  };
}

export async function getLiveStakeCodeVerification(stakeUsername) {
  if (!stakeUsername) {
    return { stakeCodeVerified: false, stakeCodeVerifiedAt: null };
  }

  const verified = await isStakeUsernameOnAffiliateCode(stakeUsername);
  return {
    stakeCodeVerified: verified,
    stakeCodeVerifiedAt: verified ? new Date().toISOString() : null,
  };
}

export async function withKickSubscriberStatus(user) {
  const kickSubActive = await isActiveKickSubscriber(
    user?.kickUserId,
    user?.username
  );
  return {
    ...user,
    kickSubActive,
  };
}

export async function withLiveUserBadges(user) {
  const withStake = await withLiveStakeCodeVerification(user);
  return withKickSubscriberStatus(withStake);
}

export async function withLiveStakeCodeVerification(user) {
  const stakeUsername = user?.stakeUsername;
  const kickUsername = user?.username;
  const affGranted = Boolean(user?.affGranted);

  if (!stakeUsername && !kickUsername && !affGranted) {
    return {
      ...user,
      affGranted: false,
      stakeCodeVerified: false,
      stakeCodeVerifiedAt: null,
    };
  }

  let stakeCodeVerified = false;
  try {
    if (stakeUsername) {
      stakeCodeVerified = await isStakeUsernameOnAffiliateCode(stakeUsername);
    }
    if (!stakeCodeVerified && kickUsername) {
      stakeCodeVerified = await isStakeUsernameOnAffiliateCode(kickUsername);
    }
  } catch (error) {
    console.error("Affiliate verification failed:", error.message);
    stakeCodeVerified = Boolean(user?.stakeCodeVerified);
  }

  if (!stakeCodeVerified && affGranted) {
    stakeCodeVerified = true;
  }

  return {
    ...user,
    affGranted,
    stakeCodeVerified,
    stakeCodeVerifiedAt: stakeCodeVerified
      ? user?.stakeCodeVerifiedAt || new Date().toISOString()
      : null,
  };
}

export function normalizeStakeUsername(raw) {
  const value = String(raw || "").trim();
  if (!value) {
    return null;
  }

  if (!/^[A-Za-z0-9_]{3,24}$/.test(value)) {
    return null;
  }

  return value;
}

function normalizeStore(parsed) {
  return {
    users:
      parsed?.users && typeof parsed.users === "object" ? parsed.users : {},
  };
}

async function readRedisStore() {
  const config = getRedisConfig();
  if (!config) return null;

  // Prefer command API so keys/values with special chars stay reliable.
  const commandResponse = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["GET", USERS_KEY]),
    cache: "no-store",
  });

  if (commandResponse.ok) {
    const data = await commandResponse.json().catch(() => ({}));
    if (data.result === null || data.result === undefined) {
      return { users: {} };
    }
    try {
      return normalizeStore(
        typeof data.result === "string" ? JSON.parse(data.result) : data.result
      );
    } catch {
      return { users: {} };
    }
  }

  const response = await fetch(`${config.url}/get/${USERS_KEY}`, {
    headers: { Authorization: `Bearer ${config.token}` },
    cache: "no-store",
  });

  if (!response.ok) return null;

  const data = await response.json();
  if (data.result === null || data.result === undefined) {
    return { users: {} };
  }

  try {
    return normalizeStore(JSON.parse(data.result));
  } catch {
    return { users: {} };
  }
}

async function writeRedisStore(store) {
  const config = getRedisConfig();
  if (!config) return false;

  const value = JSON.stringify(store);

  // Official Upstash REST form for large/awkward values: POST command as JSON.
  // Path-based /set/key/value can fail with 414 once profile URLs are included.
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["SET", USERS_KEY, value]),
    cache: "no-store",
  });

  const detail = await response.text().catch(() => "");
  let parsed = null;
  try {
    parsed = detail ? JSON.parse(detail) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    console.error(
      "Redis user save failed:",
      response.status,
      detail.slice(0, 300)
    );
    const upstashError = String(parsed?.error || "");
    if (/max requests limit exceeded/i.test(upstashError)) {
      throw new Error(
        "Upstash Redis free-tier request limit reached (500k/month). Upgrade the database or wait for the quota reset, then try again."
      );
    }
    return false;
  }

  if (parsed?.result === "OK") {
    return true;
  }

  console.error("Redis user save unexpected response:", parsed || detail);
  return false;
}

async function readFileStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });

  try {
    await fs.access(USERS_FILE);
  } catch {
    await fs.writeFile(USERS_FILE, JSON.stringify({ users: {} }, null, 2));
  }

  const raw = await fs.readFile(USERS_FILE, "utf8");
  return normalizeStore(JSON.parse(raw));
}

async function writeFileStore(store) {
  await fs.writeFile(USERS_FILE, JSON.stringify(store, null, 2));
}

async function readStore() {
  const redisStore = await readRedisStore();
  if (redisStore) {
    return redisStore;
  }

  if (process.env.VERCEL === "1") {
    return { users: {} };
  }

  return readFileStore();
}

const ALT_CLUSTER_RESET_ID = "2026-12-15-clear-all";
const ALT_CLUSTER_RESET_KEY = "bj:alt-cluster-reset";
let altClusterResetDone = false;
let altClusterResetTask = null;

async function readAltClusterResetId() {
  const config = getRedisConfig();
  if (!config) {
    try {
      return (await fs.readFile(path.join(DATA_DIR, "alt-cluster-reset.txt"), "utf8")).trim();
    } catch {
      return "";
    }
  }

  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["GET", ALT_CLUSTER_RESET_KEY]),
    cache: "no-store",
  });
  if (!response.ok) return "";
  const data = await response.json().catch(() => ({}));
  return data.result ? String(data.result) : "";
}

async function writeAltClusterResetId(id) {
  const config = getRedisConfig();
  if (!config) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(path.join(DATA_DIR, "alt-cluster-reset.txt"), id);
    return;
  }

  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["SET", ALT_CLUSTER_RESET_KEY, id]),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("Could not record the alt cluster reset.");
  }
}

/**
 * Drop saved login IPs so current alt clusters disappear, undo bans that
 * existed only because of those clusters, and leave manual bans in place.
 * Runs once. Fresh logins record a new IP and clustering starts over.
 */
export function resetAltClustersOnce() {
  if (altClusterResetDone) return Promise.resolve();
  if (!altClusterResetTask) {
    altClusterResetTask = runAltClusterReset()
      .then(() => {
        altClusterResetDone = true;
      })
      .catch((error) => {
        altClusterResetTask = null;
        throw error;
      });
  }
  return altClusterResetTask;
}

function userStillInAltCluster(user) {
  return (
    normalizeLoginHistory(user?.loginHistory).some((entry) => entry.ip) ||
    (Boolean(user?.banned) &&
      (String(user?.banReason || "") === "alt" ||
        String(user?.banReason || "") === "alt-review"))
  );
}

async function runAltClusterReset() {
  if ((await readAltClusterResetId()) === ALT_CLUSTER_RESET_ID) {
    return;
  }

  const config = getRedisConfig();
  if (config) {
    const lock = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "SET",
        "bj:alt-cluster-reset-lock",
        ALT_CLUSTER_RESET_ID,
        "NX",
        "EX",
        "120",
      ]),
      cache: "no-store",
    });
    const lockData = await lock.json().catch(() => ({}));
    if (!lock.ok || lockData.result !== "OK") {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if ((await readAltClusterResetId()) === ALT_CLUSTER_RESET_ID) return;
      throw new Error("Alt cluster reset is already running.");
    }
  }

  const store = await readStore();
  for (const [id, user] of Object.entries(store.users || {})) {
    const altBanned =
      Boolean(user.banned) &&
      (String(user.banReason || "") === "alt" ||
        String(user.banReason || "") === "alt-review");
    store.users[id] = toStoredUser({
      ...user,
      loginHistory: [],
      banned: altBanned ? false : Boolean(user.banned),
      bannedAt: altBanned ? null : user.bannedAt,
      banReason: altBanned ? null : user.banReason,
    });
  }
  await writeStore(store);

  const check = await readStore();
  if (Object.values(check.users || {}).some(userStillInAltCluster)) {
    throw new Error("Alt clusters were still present after the reset.");
  }

  softBlockCache = { at: 0, index: null };
  await writeAltClusterResetId(ALT_CLUSTER_RESET_ID);
}

/** Matches SESSION_MIN_IAT in session.js. Sign-ins before this are the old session. */
const REFRESH_SIGN_IN_AT = "2026-12-15T05:48:00.000Z";

function signedInAfterRefresh(user) {
  const cutoff = Date.parse(REFRESH_SIGN_IN_AT);
  const last = Date.parse(user?.lastLoginAt || "");
  if (Number.isFinite(last) && last >= cutoff) return true;
  return normalizeLoginHistory(user?.loginHistory).some((entry) => {
    const at = Date.parse(entry?.at || "");
    return Number.isFinite(at) && at >= cutoff;
  });
}

function isFirstRefreshSignIn(existing, loginMeta) {
  if (!loginMeta || !existing?.altExempt) return false;
  const previous = Date.parse(existing.lastLoginAt || "");
  return !Number.isFinite(previous) || previous < Date.parse(REFRESH_SIGN_IN_AT);
}

const STAKE_RELINK_ID = "2026-12-15-stake-relink";
const STAKE_RELINK_KEY = "bj:stake-relink";
let stakeRelinkDone = false;
let stakeRelinkTask = null;

/**
 * Clear saved Stake usernames so everyone has to link Stake again.
 * Runs once. Manual bans and Kick sign-ins are left alone.
 */
export function resetStakeLinksOnce() {
  if (stakeRelinkDone) return Promise.resolve();
  if (!stakeRelinkTask) {
    stakeRelinkTask = runStakeRelink()
      .then(() => {
        stakeRelinkDone = true;
      })
      .catch((error) => {
        stakeRelinkTask = null;
        throw error;
      });
  }
  return stakeRelinkTask;
}

async function runStakeRelink() {
  if ((await readResetFlag(STAKE_RELINK_KEY)) === STAKE_RELINK_ID) {
    return;
  }

  const config = getRedisConfig();
  if (config) {
    const lock = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "SET",
        "bj:stake-relink-lock",
        STAKE_RELINK_ID,
        "NX",
        "EX",
        "120",
      ]),
      cache: "no-store",
    });
    const lockData = await lock.json().catch(() => ({}));
    if (!lock.ok || lockData.result !== "OK") {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if ((await readResetFlag(STAKE_RELINK_KEY)) === STAKE_RELINK_ID) return;
      throw new Error("Stake relink is already running.");
    }
  }

  const store = await readStore();
  for (const [id, user] of Object.entries(store.users || {})) {
    store.users[id] = toStoredUser({
      ...user,
      stakeUsername: null,
      stakeLinkedAt: null,
      stakeCodeVerified: false,
      stakeCodeVerifiedAt: null,
      loginHistory: normalizeLoginHistory(user.loginHistory),
    });
  }
  await writeStore(store);

  const check = await readStore();
  if (
    Object.values(check.users || {}).some((user) =>
      String(user?.stakeUsername || "").trim()
    )
  ) {
    throw new Error("Stake links were still present after the reset.");
  }

  await writeResetFlag(STAKE_RELINK_KEY, STAKE_RELINK_ID);
}

const ALT_EXEMPT_RESET_ID = "2026-12-15-clear-alt-exempt";
const ALT_EXEMPT_RESET_KEY = "bj:alt-exempt-reset";
let altExemptResetDone = false;
let altExemptResetTask = null;

/** Remove ALT EXEMPT from accounts that already completed the refreshed sign-in. */
export function clearRefreshAltExemptOnce() {
  if (altExemptResetDone) return Promise.resolve();
  if (!altExemptResetTask) {
    altExemptResetTask = runAltExemptReset()
      .then(() => {
        altExemptResetDone = true;
      })
      .catch((error) => {
        altExemptResetTask = null;
        throw error;
      });
  }
  return altExemptResetTask;
}

async function runAltExemptReset() {
  if ((await readResetFlag(ALT_EXEMPT_RESET_KEY)) === ALT_EXEMPT_RESET_ID) {
    return;
  }

  const store = await readStore();
  let changed = false;
  for (const [id, user] of Object.entries(store.users || {})) {
    if (!user?.altExempt || !signedInAfterRefresh(user)) continue;
    store.users[id] = toStoredUser({
      ...user,
      altExempt: false,
      loginHistory: normalizeLoginHistory(user.loginHistory),
    });
    changed = true;
  }
  if (changed) await writeStore(store);
  softBlockCache = { at: 0, index: null };
  await writeResetFlag(ALT_EXEMPT_RESET_KEY, ALT_EXEMPT_RESET_ID);
}

async function readResetFlag(key) {
  const config = getRedisConfig();
  if (!config) {
    try {
      return (await fs.readFile(path.join(DATA_DIR, `${key}.txt`), "utf8")).trim();
    } catch {
      return "";
    }
  }

  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["GET", key]),
    cache: "no-store",
  });
  if (!response.ok) return "";
  const data = await response.json().catch(() => ({}));
  return data.result ? String(data.result) : "";
}

async function writeResetFlag(key, id) {
  const config = getRedisConfig();
  if (!config) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(path.join(DATA_DIR, `${key}.txt`), id);
    return;
  }

  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["SET", key, id]),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("Could not record the Stake relink.");
  }
}

async function writeStore(store) {
  if (getRedisConfig()) {
    const saved = await writeRedisStore(store);
    if (!saved) {
      throw new Error(
        "Could not save users to Redis. Check UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in Vercel."
      );
    }
    return;
  }

  if (process.env.VERCEL === "1") {
    throw new Error("Users need shared storage. Add Upstash Redis in Vercel.");
  }

  await writeFileStore(store);
}

export async function ensureUserRecord({
  kickUserId,
  username,
  profilePicture = null,
  seenAt = new Date().toISOString(),
  loginMeta = null,
} = {}) {
  const userId = String(kickUserId || "").trim();
  if (!userId || userId === "undefined") {
    return null;
  }

  const store = await readStore();
  const existing = store.users[userId];
  const nextUsername =
    String(username || existing?.username || `user-${userId}`).trim() ||
    `user-${userId}`;
  const loginHistory = appendLoginHistory(existing?.loginHistory, loginMeta);
  const user = {
    kickUserId: userId,
    username: nextUsername,
    profilePicture: profilePicture ?? existing?.profilePicture ?? null,
    createdAt: existing?.createdAt || seenAt,
    lastLoginAt:
      existing?.lastLoginAt &&
      new Date(existing.lastLoginAt) > new Date(seenAt)
        ? existing.lastLoginAt
        : seenAt,
    stakeUsername: existing?.stakeUsername ?? null,
    stakeLinkedAt: existing?.stakeLinkedAt ?? null,
    stakeCodeVerified: existing?.stakeCodeVerified ?? false,
    stakeCodeVerifiedAt: existing?.stakeCodeVerifiedAt ?? null,
    affGranted: existing?.affGranted ?? false,
    banned: Boolean(existing?.banned),
    bannedAt: existing?.bannedAt ?? null,
    banReason: existing?.banReason ?? null,
    banDetail: existing?.banDetail ?? null,
    banConfirmed: Boolean(existing?.banConfirmed),
    altExempt: isFirstRefreshSignIn(existing, loginMeta)
      ? false
      : Boolean(existing?.altExempt),
    adminKeyAccepted: Boolean(existing?.adminKeyAccepted),
    loginHistory,
    isNew: !existing,
  };

  store.users[userId] = toStoredUser(user);
  await writeStore(store);
  return user;
}

function mergeActivityProfile(store, profile) {
  const userId = String(profile.kickUserId || "").trim();
  if (!userId) {
    return false;
  }

  const existing = store.users[userId];
  const seenAt = profile.lastSeenAt || new Date().toISOString();
  const firstSeenAt = profile.firstSeenAt || seenAt;
  const next = {
    kickUserId: userId,
    username:
      String(profile.username || existing?.username || `user-${userId}`).trim() ||
      `user-${userId}`,
    profilePicture:
      profile.profilePicture ?? existing?.profilePicture ?? null,
    createdAt: existing?.createdAt || firstSeenAt,
    lastLoginAt:
      existing?.lastLoginAt &&
      new Date(existing.lastLoginAt) > new Date(seenAt)
        ? existing.lastLoginAt
        : seenAt,
    stakeUsername: existing?.stakeUsername ?? null,
    stakeLinkedAt: existing?.stakeLinkedAt ?? null,
    stakeCodeVerified: existing?.stakeCodeVerified ?? false,
    stakeCodeVerifiedAt: existing?.stakeCodeVerifiedAt ?? null,
    affGranted: existing?.affGranted ?? false,
    banned: Boolean(existing?.banned),
    bannedAt: existing?.bannedAt ?? null,
    banReason: existing?.banReason ?? null,
    banDetail: existing?.banDetail ?? null,
    banConfirmed: Boolean(existing?.banConfirmed),
    altExempt: Boolean(existing?.altExempt),
    adminKeyAccepted: Boolean(existing?.adminKeyAccepted),
    loginHistory: normalizeLoginHistory(existing?.loginHistory),
  };

  const stored = toStoredUser(next);
  const unchanged =
    existing &&
    existing.username === stored.username &&
    existing.profilePicture === stored.profilePicture &&
    existing.createdAt === stored.createdAt &&
    existing.lastLoginAt === stored.lastLoginAt &&
    existing.stakeUsername === stored.stakeUsername &&
    existing.stakeLinkedAt === stored.stakeLinkedAt &&
    existing.stakeCodeVerified === stored.stakeCodeVerified &&
    existing.stakeCodeVerifiedAt === stored.stakeCodeVerifiedAt &&
    Boolean(existing.affGranted) === Boolean(stored.affGranted) &&
    Boolean(existing.banned) === Boolean(stored.banned) &&
    (existing.bannedAt || null) === (stored.bannedAt || null) &&
    (existing.banReason || null) === (stored.banReason || null) &&
    (existing.banDetail || null) === (stored.banDetail || null) &&
    Boolean(existing.banConfirmed) === Boolean(stored.banConfirmed) &&
    Boolean(existing.altExempt) === Boolean(stored.altExempt) &&
    Boolean(existing.adminKeyAccepted) === Boolean(stored.adminKeyAccepted) &&
    JSON.stringify(normalizeLoginHistory(existing.loginHistory)) ===
      JSON.stringify(stored.loginHistory);

  if (unchanged) {
    return false;
  }

  store.users[userId] = stored;
  return true;
}

export async function syncUsersFromActivity() {
  const [guessProfiles, giveawayProfiles, slotProfiles] = await Promise.all([
    listGuessUserProfiles(),
    listGiveawayUserProfiles(),
    listSlotRequestUserProfiles(),
  ]);

  const store = await readStore();
  let changed = false;

  for (const profile of [
    ...guessProfiles,
    ...giveawayProfiles,
    ...slotProfiles,
  ]) {
    if (mergeActivityProfile(store, profile)) {
      changed = true;
    }
  }

  if (changed) {
    await writeStore(store);
  }
}

export async function upsertKickUser(kickProfile, loginMeta = null) {
  const kickUserId = resolveKickUserId(kickProfile);
  if (!kickUserId) {
    throw new Error("Kick profile is missing a user id.");
  }

  const user = await ensureUserRecord({
    kickUserId,
    username: kickProfile.name || kickProfile.username,
    profilePicture: kickProfile.profile_picture || null,
    loginMeta: {
      ...(loginMeta && typeof loginMeta === "object" ? loginMeta : {}),
      at: loginMeta?.at || new Date().toISOString(),
    },
  });

  try {
    await enforceAltBans();
  } catch (error) {
    console.error("Could not enforce alt bans after login:", error.message);
  }

  const refreshed = (await getUserByKickId(kickUserId)) || user;
  return {
    ...refreshed,
    isNew: user.isNew,
  };
}

export async function getUserByKickId(kickUserId) {
  try {
    const store = await readStore();
    return store.users[String(kickUserId)] || null;
  } catch {
    return null;
  }
}

export async function getUserByStakeUsername(stakeUsername) {
  const target = String(stakeUsername || "")
    .trim()
    .toLowerCase();
  if (!target) return null;

  try {
    const store = await readStore();
    return (
      Object.values(store.users || {}).find(
        (user) =>
          String(user?.stakeUsername || "")
            .trim()
            .toLowerCase() === target
      ) || null
    );
  } catch {
    return null;
  }
}

/** One users-store read for many Kick IDs (avoids N Redis GETs). */
export async function getUsersByKickIds(kickUserIds) {
  const ids = [
    ...new Set(
      (Array.isArray(kickUserIds) ? kickUserIds : [])
        .map((id) => String(id || "").trim())
        .filter(Boolean)
    ),
  ];
  const byId = new Map();
  if (!ids.length) return byId;

  try {
    const store = await readStore();
    for (const id of ids) {
      byId.set(id, store.users[id] || null);
    }
  } catch {
    for (const id of ids) {
      byId.set(id, null);
    }
  }
  return byId;
}

export async function findUserByUsername(username) {
  const target = String(username || "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
  if (!target) {
    return null;
  }

  try {
    const store = await readStore();
    return (
      Object.values(store.users || {}).find(
        (user) =>
          String(user?.username || "")
            .trim()
            .toLowerCase() === target
      ) || null
    );
  } catch {
    return null;
  }
}

export async function linkStakeUsername(
  kickUserId,
  rawStakeUsername,
  profile = {}
) {
  const userId = String(kickUserId || "").trim();
  const stakeUsername = normalizeStakeUsername(rawStakeUsername);

  if (!userId) {
    throw new Error("User id is required.");
  }

  if (!stakeUsername) {
    throw new Error(
      "Enter a valid Stake username (3-24 letters, numbers, or underscores)."
    );
  }

  let store = await readStore();
  let existing = store.users[userId];

  if (!existing) {
    await ensureUserRecord({
      kickUserId: userId,
      username: profile.username,
      profilePicture: profile.profilePicture ?? null,
    });
    store = await readStore();
    existing = store.users[userId];
  }

  if (!existing) {
    throw new Error(
      "Could not save your account. Sign out, sign in with Kick again, then link Stake."
    );
  }

  const takenBy = Object.values(store.users).find(
    (user) =>
      user.kickUserId !== userId &&
      String(user.stakeUsername || "").toLowerCase() ===
        stakeUsername.toLowerCase()
  );

  if (takenBy) {
    throw new Error("That Stake username is already linked to another account.");
  }

  const linkedAt = new Date().toISOString();
  let stakeCodeVerified = false;
  try {
    stakeCodeVerified = await isStakeUsernameOnAffiliateCode(stakeUsername);
  } catch (err) {
    console.error("Stake code verification failed:", err);
  }

  const updated = toStoredUser({
    ...existing,
    stakeUsername,
    stakeLinkedAt: linkedAt,
    stakeCodeVerified,
    stakeCodeVerifiedAt: stakeCodeVerified ? linkedAt : null,
    loginHistory: normalizeLoginHistory(existing.loginHistory),
  });

  store.users[userId] = updated;
  await writeStore(store);

  return updated;
}

export async function setUserAffGranted(kickUserId, granted) {
  const userId = String(kickUserId || "").trim();
  if (!userId) {
    throw new Error("User id is required.");
  }

  const store = await readStore();
  const existing = store.users[userId];
  if (!existing) {
    throw new Error("User not found.");
  }

  const nextGranted = Boolean(granted);
  const updated = toStoredUser({
    ...existing,
    affGranted: nextGranted,
    stakeCodeVerified: nextGranted
      ? true
      : Boolean(existing.stakeCodeVerified),
    stakeCodeVerifiedAt: nextGranted
      ? existing.stakeCodeVerifiedAt || new Date().toISOString()
      : existing.stakeCodeVerifiedAt,
    loginHistory: normalizeLoginHistory(existing.loginHistory),
  });

  store.users[userId] = updated;
  await writeStore(store);
  return updated;
}

function userLooksLikeAdmin(user) {
  return isKickAdmin({
    name: user?.username,
    username: user?.username,
    user_id: user?.kickUserId,
    kickUserId: user?.kickUserId,
  });
}

function userHasAltImmunity(user) {
  return isAltImmune({
    name: user?.username,
    username: user?.username,
    user_id: user?.kickUserId,
    kickUserId: user?.kickUserId,
  });
}

/** Admins, trusted names, and accounts an admin explicitly unbanned. */
function userSkipsAltFlag(user) {
  return userHasAltImmunity(user) || Boolean(user?.altExempt);
}

export async function setUserAdminKeyAccepted(kickUserId) {
  const userId = String(kickUserId || "").trim();
  if (!userId) return null;

  const store = await readStore();
  const existing = store.users[userId];
  if (!existing || existing.adminKeyAccepted) return existing || null;

  const updated = toStoredUser({
    ...existing,
    adminKeyAccepted: true,
    loginHistory: normalizeLoginHistory(existing.loginHistory),
  });
  store.users[userId] = updated;
  await writeStore(store);
  return updated;
}

export async function setUserBanned(kickUserId, banned, banReason = null) {
  const userId = String(kickUserId || "").trim();
  if (!userId) {
    throw new Error("User id is required.");
  }

  const store = await readStore();
  const existing = store.users[userId];
  if (!existing) {
    throw new Error("User not found.");
  }

  const nextBanned = Boolean(banned);
  if (nextBanned && userLooksLikeAdmin(existing)) {
    throw new Error("Admin accounts cannot be banned.");
  }

  const nextReason = nextBanned
    ? banReason || existing.banReason || "manual"
    : null;
  const confirming = nextBanned && String(banReason || "") === "alt";
  const updated = toStoredUser({
    ...existing,
    banned: nextBanned,
    bannedAt: nextBanned ? existing.bannedAt || new Date().toISOString() : null,
    banReason: nextReason,
    banDetail: nextBanned ? existing.banDetail || null : null,
    banConfirmed: confirming
      ? true
      : nextBanned
        ? String(nextReason) === "alt-review"
          ? false
          : Boolean(existing.banConfirmed)
        : false,
    altExempt: nextBanned ? Boolean(existing.altExempt) : true,
    loginHistory: normalizeLoginHistory(existing.loginHistory),
  });

  store.users[userId] = updated;
  await writeStore(store);
  softBlockCache = { at: 0, index: null };
  return updated;
}

function isAltReviewHold(user) {
  if (!user?.banned) return false;
  const reason = String(user.banReason || "");
  if (reason === "alt-review") return true;
  return reason === "alt" && !user.banConfirmed;
}

/**
 * Message shown when a banned account tries to sign in or participate.
 * Never include the stored review reason: it names the other account and IP.
 */
export function banVisitorMessage(user) {
  if (isAltReviewHold(user)) {
    return "This account is temporarily banned until an admin reviews it.";
  }
  if (String(user?.banReason || "") === "alt") {
    return "This account was permanently banned. It cannot sign in again.";
  }
  return "This account has been banned.";
}

/**
 * Hold newer accounts that share an exact login IP until an admin confirms.
 * The oldest account stays. A hold records why the account was questioned.
 * Admins and alt-immune accounts are never held.
 */
export async function enforceAltBans() {
  const store = await readStore();
  const users = Object.values(store.users || {}).map((user) => ({
    ...user,
    loginHistory: normalizeLoginHistory(user.loginHistory),
  }));
  const softBlockIndex = buildAltSoftBlockIndex(users);
  const now = new Date().toISOString();
  let changed = false;
  const bannedIds = [];

  for (const user of users) {
    if (userLooksLikeAdmin(user) || userHasAltImmunity(user)) {
      if (user.banned) {
        store.users[user.kickUserId] = toStoredUser({
          ...user,
          banned: false,
          bannedAt: null,
          banReason: null,
          banDetail: null,
          banConfirmed: false,
        });
        changed = true;
      }
      continue;
    }

    if (user.altExempt) {
      const reason = String(user.banReason || "");
      if (user.banned && (reason === "alt" || reason === "alt-review")) {
        store.users[user.kickUserId] = toStoredUser({
          ...user,
          banned: false,
          bannedAt: null,
          banReason: null,
          banDetail: null,
          banConfirmed: false,
        });
        changed = true;
      }
      continue;
    }

    const soft = softBlockIndex.get(user.kickUserId);
    const reason = String(user.banReason || "");
    const manualBan =
      user.banned && reason !== "alt" && reason !== "alt-review";

    if (!soft?.softBlocked || manualBan) {
      if (isAltReviewHold(user) && !soft?.softBlocked) {
        store.users[user.kickUserId] = toStoredUser({
          ...user,
          banned: false,
          bannedAt: null,
          banReason: null,
          banDetail: null,
          banConfirmed: false,
        });
        changed = true;
      }
      continue;
    }

    if (user.banned && user.banConfirmed && reason === "alt") {
      const detail = soft.question || user.banDetail || null;
      if ((user.banDetail || null) !== detail) {
        store.users[user.kickUserId] = toStoredUser({
          ...user,
          banDetail: detail,
        });
        changed = true;
      }
      continue;
    }

    const detail =
      soft.question || "Login IP looks similar to another account.";
    const alreadyHeld =
      user.banned &&
      reason === "alt-review" &&
      !user.banConfirmed &&
      (user.banDetail || "") === detail;
    if (alreadyHeld) continue;

    store.users[user.kickUserId] = toStoredUser({
      ...user,
      banned: true,
      bannedAt: user.bannedAt || now,
      banReason: "alt-review",
      banDetail: detail,
      banConfirmed: false,
    });
    changed = true;
    bannedIds.push(user.kickUserId);
  }

  if (changed) {
    await writeStore(store);
  }

  return bannedIds;
}

export async function removeUser(kickUserId) {
  const userId = String(kickUserId || "").trim();
  if (!userId) {
    throw new Error("User id is required.");
  }

  const store = await readStore();
  if (!store.users[userId]) {
    throw new Error("User not found.");
  }

  if (store.users[userId].banned) {
    throw new Error(
      "Banned accounts cannot be removed. Keeping them blocked stops re-registration."
    );
  }

  delete store.users[userId];
  await writeStore(store);
  return { kickUserId: userId };
}

function getUserIps(user) {
  return [
    ...new Set(
      normalizeLoginHistory(user?.loginHistory)
        .map((entry) => entry.ip)
        .filter((ip) => ip && !isIgnoredLoginIp(ip))
    ),
  ];
}

function formatStoredLoginLocation(entry) {
  if (!entry) {
    return null;
  }

  const parts = [entry.city, entry.region, entry.country].filter(Boolean);
  if (parts.length) {
    return parts.join(", ");
  }

  return entry.ip || null;
}

function accountAgeMs(user) {
  const created = Date.parse(user?.createdAt || "");
  if (Number.isFinite(created)) {
    return created;
  }

  const lastLogin = Date.parse(user?.lastLoginAt || "");
  if (Number.isFinite(lastLogin)) {
    return lastLogin;
  }

  return Number.POSITIVE_INFINITY;
}

function compareUsersByAge(a, b) {
  const ageDiff = accountAgeMs(a) - accountAgeMs(b);
  if (ageDiff !== 0) {
    return ageDiff;
  }

  return String(a?.kickUserId || "").localeCompare(String(b?.kickUserId || ""));
}

/** Login IPs must match exactly before an account is held as an alt. */
const ALT_IP_SIMILARITY_THRESHOLD = 1;

function levenshteinDistance(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  const m = left.length;
  const n = right.length;
  if (!m) return n;
  if (!n) return m;

  const prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i += 1) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const next =
        left[i - 1] === right[j - 1]
          ? last
          : 1 + Math.min(last, prev[j], prev[j - 1]);
      last = prev[j];
      prev[j] = next;
    }
  }
  return prev[n];
}

export function ipSimilarity(a, b) {
  const left = String(a || "").trim();
  const right = String(b || "").trim();
  if (!left || !right) return 0;
  if (left === right) return 1;
  const maxLen = Math.max(left.length, right.length);
  return 1 - levenshteinDistance(left, right) / maxLen;
}

function buildPossibleAlts(users) {
  const ipOwners = new Map();

  for (const user of users) {
    if (userHasAltImmunity(user)) {
      continue;
    }
    for (const ip of getUserIps(user)) {
      if (!ipOwners.has(ip)) {
        ipOwners.set(ip, []);
      }
      ipOwners.get(ip).push(user);
    }
  }

  const ips = [...ipOwners.keys()];
  const parent = new Map(ips.map((ip) => [ip, ip]));

  function find(ip) {
    let current = ip;
    while (parent.get(current) !== current) {
      parent.set(current, parent.get(parent.get(current)));
      current = parent.get(current);
    }
    return current;
  }

  function union(a, b) {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) {
      parent.set(rootA, rootB);
    }
  }

  for (let i = 0; i < ips.length; i += 1) {
    for (let j = i + 1; j < ips.length; j += 1) {
      if (ipSimilarity(ips[i], ips[j]) >= ALT_IP_SIMILARITY_THRESHOLD) {
        union(ips[i], ips[j]);
      }
    }
  }

  const ipGroups = new Map();
  for (const ip of ips) {
    const root = find(ip);
    if (!ipGroups.has(root)) {
      ipGroups.set(root, []);
    }
    ipGroups.get(root).push(ip);
  }

  const byUser = new Map();

  for (const groupIps of ipGroups.values()) {
    const ownersById = new Map();
    const ownerIps = new Map();

    for (const ip of groupIps) {
      for (const user of ipOwners.get(ip) || []) {
        ownersById.set(user.kickUserId, user);
        if (!ownerIps.has(user.kickUserId)) {
          ownerIps.set(user.kickUserId, new Set());
        }
        ownerIps.get(user.kickUserId).add(ip);
      }
    }

    if (ownersById.size < 2) {
      continue;
    }

    const owners = [...ownersById.values()];
    for (const user of owners) {
      if (!byUser.has(user.kickUserId)) {
        byUser.set(user.kickUserId, new Map());
      }

      const matches = byUser.get(user.kickUserId);
      const userIps = ownerIps.get(user.kickUserId) || new Set();

      for (const other of owners) {
        if (other.kickUserId === user.kickUserId) {
          continue;
        }

        const otherIps = ownerIps.get(other.kickUserId) || new Set();
        const relatedIps = [...new Set([...userIps, ...otherIps])].sort();
        const existing = matches.get(other.kickUserId) || {
          kickUserId: other.kickUserId,
          username: other.username,
          profilePicture: other.profilePicture || null,
          sharedIps: [],
        };

        for (const ip of relatedIps) {
          if (!existing.sharedIps.includes(ip)) {
            existing.sharedIps.push(ip);
          }
        }
        matches.set(other.kickUserId, existing);
      }
    }
  }

  return byUser;
}

function buildConnectedAltClusters(users, altsByUser) {
  const byId = new Map(users.map((user) => [user.kickUserId, user]));
  const visited = new Set();
  const clusters = [];

  for (const user of users) {
    const startId = user.kickUserId;
    if (!altsByUser.has(startId) || visited.has(startId)) {
      continue;
    }

    const memberIds = [];
    const sharedIpSet = new Set();
    const queue = [startId];
    visited.add(startId);

    while (queue.length) {
      const currentId = queue.shift();
      memberIds.push(currentId);

      const matches = altsByUser.get(currentId);
      if (!matches) continue;

      for (const [otherId, match] of matches.entries()) {
        for (const ip of match.sharedIps || []) {
          sharedIpSet.add(ip);
        }
        if (visited.has(otherId) || !byId.has(otherId)) {
          continue;
        }
        visited.add(otherId);
        queue.push(otherId);
      }
    }

    if (memberIds.length < 2) {
      continue;
    }

    const members = memberIds
      .map((id) => byId.get(id))
      .filter(Boolean)
      .sort(compareUsersByAge);
    const primary = members[0];
    const sharedIps = [...sharedIpSet].sort();

    clusters.push({
      sharedIps,
      primaryKickUserId: primary.kickUserId,
      users: members.map((member) => ({
        kickUserId: member.kickUserId,
        username: member.username || member.kickUserId,
        profilePicture: member.profilePicture || null,
        createdAt: member.createdAt || null,
        lastLoginAt: member.lastLoginAt || null,
        isPrimary: member.kickUserId === primary.kickUserId,
        banReason: member.banned ? member.banReason || null : null,
        banDetail: member.banned ? member.banDetail || null : null,
        banConfirmed: Boolean(member.banned && member.banConfirmed),
      })),
    });
  }

  return clusters.sort((a, b) => b.users.length - a.users.length);
}

function describeAltQuestion(user, members) {
  const group = (members || []).filter(Boolean);
  const others = group.filter((other) => other.kickUserId !== user?.kickUserId);
  const oldest = [...group].sort(compareUsersByAge)[0];
  const oldestName = oldest?.username || "another account";
  let best = null;

  for (const other of others) {
    const otherName = other.username || other.kickUserId;
    for (const left of getUserIps(user)) {
      for (const right of getUserIps(other)) {
        const score = ipSimilarity(left, right);
        if (!best || score > best.score) {
          best = { score, left, right, username: otherName };
        }
      }
    }
  }

  const oldestNote =
    best && best.username !== oldestName
      ? ` Oldest account in the group is ${oldestName}.`
      : "";

  if (best && best.score >= 0.999) {
    return `Same login IP ${best.left} as ${best.username}.${oldestNote}`;
  }
  if (best && best.score >= ALT_IP_SIMILARITY_THRESHOLD) {
    const pct = Math.round(best.score * 100);
    return `Login IP ${best.left} is ${pct}% similar to ${best.right} on ${best.username}.${oldestNote}`;
  }
  return `Login IP looks similar to ${oldestName}.`;
}

export function buildAltSoftBlockIndex(users) {
  const list = Array.isArray(users) ? users : [];
  const altsByUser = buildPossibleAlts(list);
  const clusters = buildConnectedAltClusters(list, altsByUser);
  const index = new Map();

  for (const cluster of clusters) {
    const primaryKickUserId = cluster.primaryKickUserId;
    const fullMembers = cluster.users.map(
      (member) =>
        list.find((user) => user.kickUserId === member.kickUserId) || member
    );
    for (const member of cluster.users) {
      const full =
        fullMembers.find((user) => user.kickUserId === member.kickUserId) ||
        member;
      const immune = userSkipsAltFlag(full);
      index.set(member.kickUserId, {
        softBlocked: !immune && member.kickUserId !== primaryKickUserId,
        primaryKickUserId,
        clusterSize: cluster.users.length,
        sharedIps: cluster.sharedIps,
        question: describeAltQuestion(full, fullMembers),
      });
    }
  }

  return index;
}

export async function getAltSoftBlockIndex() {
  const store = await readStore();
  const users = Object.values(store.users || {}).map((user) => ({
    ...user,
    loginHistory: normalizeLoginHistory(user.loginHistory),
  }));
  return buildAltSoftBlockIndex(users);
}

const SOFT_BLOCK_CACHE_TTL_MS = 30_000;
let softBlockCache = { at: 0, index: null };

async function getCachedAltSoftBlockIndex() {
  if (
    softBlockCache.index &&
    Date.now() - softBlockCache.at < SOFT_BLOCK_CACHE_TTL_MS
  ) {
    return softBlockCache.index;
  }
  const index = await getAltSoftBlockIndex();
  softBlockCache = { at: Date.now(), index };
  return index;
}

/**
 * Banned or similar-IP soft-blocked accounts cannot participate on the site or via Kick chat.
 * @returns {{ blocked: boolean, reason: string|null }}
 */
export async function getParticipationBlock(kickUserId) {
  const id = String(kickUserId || "").trim();
  if (!id) {
    return { blocked: false, reason: null };
  }

  const user = await getUserByKickId(id);
  if (user?.banned) {
    const reason = String(user.banReason || "banned");
    const review =
      reason === "alt-review" || (reason === "alt" && !user.banConfirmed);
    return {
      blocked: true,
      reason: review ? "alt-review" : reason,
      detail: user.banDetail || null,
    };
  }

  if (userLooksLikeAdmin(user) || userSkipsAltFlag(user)) {
    return { blocked: false, reason: null };
  }

  try {
    const soft = (await getCachedAltSoftBlockIndex()).get(id);
    if (soft?.softBlocked) {
      return {
        blocked: true,
        reason: "alt-review",
        detail: soft.question || null,
      };
    }
  } catch (error) {
    console.error("Participation soft-block check failed:", error.message);
  }

  return { blocked: false, reason: null };
}

export async function isParticipationBlocked(kickUserId) {
  const result = await getParticipationBlock(kickUserId);
  return result.blocked;
}

export async function assertCanParticipate(kickUserId) {
  const result = await getParticipationBlock(kickUserId);
  if (!result.blocked) return;
  if (result.reason === "alt-review") {
    throw new Error(
      "This account is temporarily banned until an admin reviews it."
    );
  }
  if (result.reason === "alt") {
    throw new Error("This account is blocked as an alt and cannot participate.");
  }
  throw new Error("This account is banned and cannot participate.");
}

export async function getStakeLinkedKickUserIds() {
  const store = await readStore();
  const linked = new Set();

  for (const user of Object.values(store.users || {})) {
    const kickUserId = String(user?.kickUserId || "").trim();
    const stakeUsername = String(user?.stakeUsername || "").trim();
    if (kickUserId && stakeUsername) {
      linked.add(kickUserId);
    }
  }

  return linked;
}

/** Map lowercase Stake username → Kick user (first match), excluding banned users. */
export async function getKickLinksByStakeUsername() {
  const store = await readStore();
  const softBlockIndex = await getAltSoftBlockIndex();
  const byStake = new Map();

  for (const user of Object.values(store.users || {})) {
    const kickUserId = String(user?.kickUserId || "").trim();
    const stakeUsername = String(user?.stakeUsername || "").trim().toLowerCase();
    if (!kickUserId || !stakeUsername) continue;
    if (user?.banned) continue;
    if (softBlockIndex.get(kickUserId)?.softBlocked) continue;
    if (byStake.has(stakeUsername)) continue;

    byStake.set(stakeUsername, {
      kickUserId,
      kickUsername: String(user?.username || "").trim() || null,
    });
  }

  return byStake;
}

function buildAltClusters(users, altsByUser) {
  return buildConnectedAltClusters(users, altsByUser);
}

export async function listUsers() {
  await syncUsersFromActivity();
  try {
    await enforceAltBans();
  } catch (error) {
    console.error("Could not enforce alt bans:", error.message);
  }
  const store = await readStore();
  const users = Object.values(store.users)
    .map((user) => ({
      ...user,
      loginHistory: normalizeLoginHistory(user.loginHistory),
    }))
    .sort((a, b) => new Date(b.lastLoginAt) - new Date(a.lastLoginAt));

  const altsByUser = buildPossibleAlts(users);
  const softBlockIndex = buildAltSoftBlockIndex(users);
  const pointsByUser = await getPointsBalancesMap();
  let affiliateNames = new Set();
  try {
    const roster = await fetchAffiliateRoster();
    affiliateNames = new Set(
      (roster.entries || [])
        .map((entry) => String(entry.username || "").trim().toLowerCase())
        .filter(Boolean)
    );
  } catch (error) {
    console.error("Could not load affiliate roster for badges:", error.message);
  }

  const subscriberIndex = await getActiveKickSubscriberIndex();
  const stakeTrackingByUser = await getStakeTrackingMap();

  const withBadges = users.map((user) => {
    const stakeUsername = String(user.stakeUsername || "").trim().toLowerCase();
    const kickUsername = String(user.username || "").trim().toLowerCase();
    const affOnRoster = Boolean(
      (stakeUsername && affiliateNames.has(stakeUsername)) ||
        (kickUsername && affiliateNames.has(kickUsername))
    );
    const affGranted = Boolean(user.affGranted);
    const stakeCodeVerified = affOnRoster || affGranted;
    const kickSubActive = isKickSubscriberInIndex(subscriberIndex, {
      kickUserId: user.kickUserId,
      username: user.username,
    });
    const loginHistory = normalizeLoginHistory(user.loginHistory);
    const possibleAlts = [...(altsByUser.get(user.kickUserId)?.values() || [])]
      .map((match) => ({
        ...match,
        sharedIps: [...match.sharedIps].sort(),
      }))
      .sort(
        (a, b) =>
          b.sharedIps.length - a.sharedIps.length ||
          a.username.localeCompare(b.username)
      );
    const softBlock = softBlockIndex.get(user.kickUserId) || null;
    const points = pointsByUser[user.kickUserId]?.points || 0;
    const stakeTracking =
      (stakeUsername && stakeTrackingByUser[stakeUsername]) ||
      (kickUsername && stakeTrackingByUser[kickUsername]) ||
      null;

    return {
      ...user,
      affGranted,
      isAdmin: userLooksLikeAdmin(user),
      altImmune: userSkipsAltFlag(user),
      altExempt: Boolean(user.altExempt),
      banned: Boolean(user.banned),
      bannedAt: user.banned ? user.bannedAt || null : null,
      banReason: user.banned ? user.banReason || null : null,
      banDetail: user.banned ? user.banDetail || null : null,
      banConfirmed: Boolean(user.banned && user.banConfirmed),
      affOnRoster,
      stakeCodeVerified,
      stakeCodeVerifiedAt: stakeCodeVerified
        ? user.stakeCodeVerifiedAt || new Date().toISOString()
        : null,
      kickSubActive,
      loginHistory,
      lastLoginIp: loginHistory[loginHistory.length - 1]?.ip || null,
      lastLoginLocation: formatStoredLoginLocation(
        loginHistory[loginHistory.length - 1]
      ),
      registrationIp: loginHistory[0]?.ip || null,
      registrationLocation: formatStoredLoginLocation(loginHistory[0]),
      registrationAt: loginHistory[0]?.at || user.createdAt || null,
      possibleAlts,
      altSoftBlocked: Boolean(softBlock?.softBlocked),
      altPrimaryKickUserId: softBlock?.primaryKickUserId || null,
      altClusterSize: softBlock?.clusterSize || 0,
      points,
      stakeTracking,
    };
  });

  return {
    users: withBadges,
    altClusters: buildAltClusters(users, altsByUser),
  };
}
