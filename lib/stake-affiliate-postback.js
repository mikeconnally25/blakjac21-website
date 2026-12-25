import crypto from "crypto";

const STORE_KEY = "bj:stake-affiliate-tracking";
const MAX_EVENTS = 800;

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

  if (!url || !token) {
    return null;
  }

  return { url: url.replace(/\/$/, ""), token };
}

async function redisCommand(config, command) {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Redis command failed.");
  }
  return data.result;
}

function defaultStore() {
  return {
    events: [],
    users: {},
    seenTransactionIds: [],
    updatedAt: null,
  };
}

function normalizeStore(raw) {
  const base = defaultStore();
  if (!raw || typeof raw !== "object") return base;

  const events = Array.isArray(raw.events)
    ? raw.events
        .filter((entry) => entry && typeof entry === "object")
        .slice(-MAX_EVENTS)
    : [];

  const users = {};
  if (raw.users && typeof raw.users === "object") {
    for (const [key, value] of Object.entries(raw.users)) {
      const name = String(key || "").trim().toLowerCase();
      if (!name || !value || typeof value !== "object") continue;
      users[name] = {
        stakeUsername: String(value.stakeUsername || name).trim() || name,
        clickId: String(value.clickId || "").trim() || null,
        signupAt: value.signupAt || null,
        firstDepositAt: value.firstDepositAt || null,
        lastDepositAt: value.lastDepositAt || null,
        depositCount: Math.max(0, Math.floor(Number(value.depositCount) || 0)),
        depositTotalUsd: Math.max(0, Number(value.depositTotalUsd) || 0),
        ftdAmountUsd:
          value.ftdAmountUsd === null || value.ftdAmountUsd === undefined
            ? null
            : Math.max(0, Number(value.ftdAmountUsd) || 0),
        vipTier: String(value.vipTier || "").trim() || null,
        vipLevelUpAt: value.vipLevelUpAt || null,
        vipLevelUpCount: Math.max(
          0,
          Math.floor(Number(value.vipLevelUpCount) || 0)
        ),
      };
    }
  }

  const seenTransactionIds = Array.isArray(raw.seenTransactionIds)
    ? raw.seenTransactionIds.map((id) => String(id || "").trim()).filter(Boolean)
    : [];

  return {
    events,
    users,
    seenTransactionIds: seenTransactionIds.slice(-5000),
    updatedAt: raw.updatedAt || null,
  };
}

async function readStore() {
  const config = getRedisConfig();
  if (!config) {
    throw new Error("Redis is required for Stake affiliate tracking.");
  }

  const result = await redisCommand(config, ["GET", STORE_KEY]);
  if (result === null || result === undefined) {
    return defaultStore();
  }

  try {
    const raw = typeof result === "string" ? JSON.parse(result) : result;
    return normalizeStore(raw);
  } catch {
    return defaultStore();
  }
}

async function writeStore(store) {
  const config = getRedisConfig();
  if (!config) {
    throw new Error("Redis is required for Stake affiliate tracking.");
  }

  const normalized = normalizeStore(store);
  normalized.updatedAt = new Date().toISOString();
  if (normalized.events.length > MAX_EVENTS) {
    normalized.events = normalized.events.slice(-MAX_EVENTS);
  }
  if (normalized.seenTransactionIds.length > 5000) {
    normalized.seenTransactionIds =
      normalized.seenTransactionIds.slice(-5000);
  }

  await redisCommand(config, ["SET", STORE_KEY, JSON.stringify(normalized)]);
  return normalized;
}

export function getPostbackSecret() {
  return String(process.env.STAKE_AFFILIATE_POSTBACK_SECRET || "").trim();
}

function secretsMatch(expected, given) {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function postbackAuthorized(req, params = {}) {
  const expected = getPostbackSecret();
  if (!expected) return false;

  const given = String(
    params.secret ||
      params.key ||
      params.token ||
      req.headers?.["x-stake-postback-secret"] ||
      req.headers?.["x-postback-secret"] ||
      ""
  ).trim();

  return secretsMatch(expected, given);
}

function pickParam(params, keys) {
  for (const key of keys) {
    const value = params[key];
    if (value === undefined || value === null || value === "") continue;
    return value;
  }
  return null;
}

function normalizeEventType(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
  if (!value) return "unknown";
  if (value.includes("ftd") || value === "first_deposit" || value === "firstdeposit") {
    return "ftd";
  }
  if (
    value.includes("signup") ||
    value.includes("sign_up") ||
    value.includes("register") ||
    value === "reg" ||
    value === "registration"
  ) {
    return "signup";
  }
  if (value.includes("deposit")) return "deposit";
  if (value.includes("vip")) return "vip";
  return value;
}

function isUnresolvedMacro(raw) {
  const value = String(raw || "").trim();
  return /^\{\{.+\}\}$/.test(value) || /^\{.+\}$/.test(value);
}

function isPlaceholderUsername(raw) {
  const value = String(raw || "").trim();
  if (!value || isUnresolvedMacro(value)) return true;
  const upper = value.toUpperCase();
  return (
    upper === "USERNAME_MACRO" ||
    upper === "REPLACE_WITH_STAKE_USERNAME_MACRO" ||
    upper.includes("USERNAME_MACRO")
  );
}

function normalizeUsername(raw) {
  const value = String(raw || "").trim();
  if (!value || isPlaceholderUsername(value)) return "";
  if (/^\d+$/.test(value)) return "";
  return value;
}

function normalizeClickId(raw) {
  const value = String(raw || "").trim();
  if (!value || isUnresolvedMacro(value) || isPlaceholderUsername(value)) {
    return "";
  }
  return value;
}

export function stakePlayerKey(event) {
  const username = normalizeUsername(event?.username);
  if (username) return username;
  const clickId = normalizeClickId(event?.clickId || event?.subId);
  if (clickId) return `click:${clickId}`;
  return "";
}

export function stakePlayerLabel(eventOrUser) {
  const username = normalizeUsername(
    eventOrUser?.username || eventOrUser?.stakeUsername
  );
  if (username) return username;
  const clickId = normalizeClickId(eventOrUser?.clickId || eventOrUser?.subId);
  if (clickId) return `Click ID: ${clickId}`;
  const fallback = String(
    eventOrUser?.username || eventOrUser?.stakeUsername || ""
  ).trim();
  return fallback || "Unknown player";
}

function parseAmount(raw) {
  const amount = Number(String(raw || "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(amount) ? amount : 0;
}

export function parseStakePostbackParams(source) {
  const params = source && typeof source === "object" ? source : {};
  const eventType = normalizeEventType(
    pickParam(params, [
      "event",
      "type",
      "goal",
      "goal_name",
      "conversion",
      "status",
    ])
  );
  const username = normalizeUsername(
    pickParam(params, [
      "username",
      "user",
      "user_name",
      "player",
      "player_name",
      "name",
    ])
  );
  const amount = parseAmount(
    pickParam(params, ["amount", "sum", "value", "deposit", "deposit_amount"])
  );
  const currency = String(
    pickParam(params, ["currency", "cur"]) || "USD"
  )
    .trim()
    .toUpperCase();
  const rawTransactionId = String(
    pickParam(params, [
      "transaction_id",
      "txid",
      "tx_id",
      "id",
      "deposit_id",
      "conversion_id",
    ]) || ""
  ).trim();
  const clickId =
    normalizeClickId(
      pickParam(params, [
        "clickId",
        "click_id",
        "clickid",
        "subid",
        "sub_id",
      ])
    ) || normalizeClickId(rawTransactionId);
  const transactionId =
    rawTransactionId &&
    !isUnresolvedMacro(rawTransactionId) &&
    rawTransactionId !== clickId
      ? rawTransactionId
      : "";
  const campaignId = String(
    pickParam(params, ["campaign", "campaign_id", "campaign_code", "cid"]) || ""
  ).trim();
  const subId = clickId;
  const vipFlag = String(
    pickParam(params, [
      "vip_flag",
      "vipflag",
      "vipFlag",
      "vip",
      "vip_tier",
      "vip_level",
      "tier",
    ]) || ""
  ).trim();

  return {
    eventType,
    username,
    amount,
    currency,
    transactionId,
    campaignId,
    subId,
    clickId,
    vipFlag,
    receivedAt: new Date().toISOString(),
  };
}

function eventDedupeKey(event) {
  const playerKey = stakePlayerKey(event).toLowerCase();
  if (event.transactionId) {
    return `tx:${event.transactionId}`;
  }
  if (event.eventType === "vip" && event.vipFlag) {
    return `vip:${playerKey}:${event.vipFlag}:${event.receivedAt.slice(0, 13)}`;
  }
  return `evt:${event.eventType}:${playerKey}:${event.amount}:${event.receivedAt}`;
}

function applyEventToUserProfile(profile, event) {
  const next = {
    stakeUsername:
      normalizeUsername(profile?.stakeUsername) ||
      normalizeUsername(event.username) ||
      stakePlayerLabel(event),
    clickId: normalizeClickId(profile?.clickId) || normalizeClickId(event.clickId) || null,
    signupAt: profile?.signupAt || null,
    firstDepositAt: profile?.firstDepositAt || null,
    lastDepositAt: profile?.lastDepositAt || null,
    depositCount: Math.max(0, Math.floor(Number(profile?.depositCount) || 0)),
    depositTotalUsd: Math.max(0, Number(profile?.depositTotalUsd) || 0),
    ftdAmountUsd:
      profile?.ftdAmountUsd === null || profile?.ftdAmountUsd === undefined
        ? null
        : Number(profile.ftdAmountUsd) || 0,
    vipTier: profile?.vipTier || null,
    vipLevelUpAt: profile?.vipLevelUpAt || null,
    vipLevelUpCount: Math.max(
      0,
      Math.floor(Number(profile?.vipLevelUpCount) || 0)
    ),
  };

  if (event.eventType === "signup") {
    if (!next.signupAt) next.signupAt = event.receivedAt;
    return next;
  }

  if (event.eventType === "vip") {
    if (event.vipFlag) next.vipTier = event.vipFlag;
    next.vipLevelUpAt = event.receivedAt;
    next.vipLevelUpCount += 1;
    return next;
  }

  const isDeposit = event.eventType === "deposit" || event.eventType === "ftd";
  if (!isDeposit || event.amount <= 0) {
    return next;
  }

  next.depositCount += 1;
  next.depositTotalUsd += event.amount;
  if (!next.firstDepositAt) {
    next.firstDepositAt = event.receivedAt;
    next.ftdAmountUsd = event.amount;
  }
  next.lastDepositAt = event.receivedAt;
  return next;
}

export async function recordStakeAffiliatePostback(event) {
  const playerKey = stakePlayerKey(event);
  if (!playerKey) {
    throw new Error("Postback is missing a Stake username or click ID.");
  }

  const store = await readStore();
  const dedupeKey = eventDedupeKey(event);
  if (store.seenTransactionIds.includes(dedupeKey)) {
    return { store, event: null, duplicate: true };
  }

  store.seenTransactionIds.push(dedupeKey);
  store.events.push(event);

  const userKey = playerKey.toLowerCase();
  store.users[userKey] = applyEventToUserProfile(store.users[userKey], {
    ...event,
    username: normalizeUsername(event.username) || stakePlayerLabel(event),
  });

  const saved = await writeStore(store);
  return { store: saved, event, duplicate: false };
}

export async function getStakeTrackingMap() {
  try {
    const store = await readStore();
    return store.users || {};
  } catch {
    return {};
  }
}

function isDepositLeaderboardName(user) {
  const label = String(user?.stakeUsername || "").trim();
  if (!normalizeUsername(label)) return false;
  if (/^click id:/i.test(label) || /^click:/i.test(label)) return false;
  return true;
}

export async function getStakeDepositLeaderboard(limit = 10) {
  const store = await readStore();
  const entries = Object.values(store.users || {})
    .filter(
      (user) => Number(user.depositTotalUsd) > 0 && isDepositLeaderboardName(user)
    )
    .sort(
      (a, b) =>
        Number(b.depositTotalUsd) - Number(a.depositTotalUsd) ||
        Number(b.depositCount) - Number(a.depositCount) ||
        String(a.stakeUsername || "").localeCompare(String(b.stakeUsername || ""))
    )
    .slice(0, limit)
    .map((user, index) => ({
      rank: index + 1,
      username: stakePlayerLabel(user),
      depositTotalUsd: Number(user.depositTotalUsd) || 0,
      depositCount: Math.max(0, Math.floor(Number(user.depositCount) || 0)),
      lastDepositAt: user.lastDepositAt || null,
    }));

  return {
    entries,
    updatedAt: store.updatedAt,
  };
}

export async function getRecentStakeDeposits({ limit = 200 } = {}) {
  const store = await readStore();
  const max = Math.min(500, Math.max(1, Math.floor(Number(limit) || 200)));
  const deposits = (store.events || [])
    .filter((event) => {
      const type = String(event?.eventType || "");
      return (type === "deposit" || type === "ftd") && Number(event?.amount) > 0;
    })
    .slice(-max)
    .reverse()
    .map((event) => {
      const playerKey = stakePlayerKey(event);
      const profile =
        (playerKey && store.users?.[playerKey.toLowerCase()]) ||
        store.users?.[String(event.username || "").trim().toLowerCase()] ||
        null;
      return {
        username: stakePlayerLabel(event),
        clickId: normalizeClickId(event.clickId || event.subId) || null,
        amountUsd: Number(event.amount) || 0,
        currency: String(event.currency || "USD").trim() || "USD",
        eventType: event.eventType === "ftd" ? "ftd" : "deposit",
        receivedAt: event.receivedAt || null,
        transactionId: String(event.transactionId || "").trim() || null,
        depositTotalUsd: Number(profile?.depositTotalUsd) || 0,
        depositCount: Math.max(0, Math.floor(Number(profile?.depositCount) || 0)),
      };
    });

  return {
    deposits,
    count: deposits.length,
    updatedAt: store.updatedAt,
  };
}

export async function getStakeTrackingStatus({ limit = 25 } = {}) {
  const store = await readStore();
  const recentEvents = store.events.slice(-limit).reverse();
  const topDepositors = Object.values(store.users || {})
    .filter((user) => user.depositTotalUsd > 0)
    .sort((a, b) => b.depositTotalUsd - a.depositTotalUsd)
    .slice(0, 15);

  return {
    configured: Boolean(getPostbackSecret()),
    updatedAt: store.updatedAt,
    eventCount: store.events.length,
    trackedPlayers: Object.keys(store.users || {}).length,
    recentEvents,
    topDepositors,
  };
}

function buildStakePostbackUrl(origin, secret, queryParts) {
  const encoded = [
    `secret=${encodeURIComponent(secret)}`,
    ...queryParts,
  ];
  return `${origin}/api/stake/affiliate-postback?${encoded.join("&")}`;
}

/** Stake-ready postback URLs ({{macros}} must stay unencoded in the dashboard). */
export function buildStakePostbackUrls(baseUrl) {
  const secret = getPostbackSecret();
  if (!secret) return null;

  const origin = String(baseUrl || "https://www.blakjac21.com").replace(
    /\/$/,
    ""
  );

  return {
    usernameMacroNote:
      "Stake sends click ID and deposit amount. The site turns that click ID into a Stake username when the player linked Stake and opened Stake from this site.",
    register: buildStakePostbackUrl(origin, secret, [
      "event=signup",
      "click_id={{clickId}}",
    ]),
    ftd: buildStakePostbackUrl(origin, secret, [
      "event=ftd",
      "amount={{amount}}",
      "click_id={{clickId}}",
    ]),
    deposit: buildStakePostbackUrl(origin, secret, [
      "event=deposit",
      "amount={{amount}}",
      "click_id={{clickId}}",
    ]),
    vipLevelUp: buildStakePostbackUrl(origin, secret, [
      "event=vip",
      "vip_flag={{vipFlag}}",
      "click_id={{clickId}}",
    ]),
  };
}

/** @deprecated Prefer buildStakePostbackUrls */
export function buildStakePostbackTemplate(baseUrl) {
  const urls = buildStakePostbackUrls(baseUrl);
  return urls?.deposit || null;
}
