import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { listRecentChatters } from "./kick-chat-archive.js";
import { getUserByKickId } from "./users.js";

export const ACTIVE_CHATTER_WINDOW_MINUTES = 5;

const DATA_DIR = path.resolve("data");
const ROLL_FILE = path.join(DATA_DIR, "active-chatter-roll.json");
const ROLL_KEY = "giveaways:active-chatter-roll";

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

  if (!url || !token) {
    return null;
  }

  return { url: url.replace(/\/$/, ""), token };
}

async function redisGet(key) {
  const config = getRedisConfig();
  if (!config) return null;

  const response = await fetch(`${config.url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${config.token}` },
    cache: "no-store",
  });
  if (!response.ok) return null;

  const data = await response.json();
  if (data.result === null || data.result === undefined) return null;

  try {
    return typeof data.result === "string"
      ? JSON.parse(data.result)
      : data.result;
  } catch {
    return null;
  }
}

async function redisSet(key, value) {
  const config = getRedisConfig();
  if (!config) return false;

  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["SET", key, JSON.stringify(value)]),
    cache: "no-store",
  });

  if (!response.ok) return false;
  const data = await response.json().catch(() => ({}));
  return data.result === "OK";
}

function normalizeRoll(raw) {
  if (!raw || typeof raw !== "object") return null;
  const username = String(raw.username || "").trim();
  if (!username) return null;

  const tipUsd = Number(raw.tipUsd);
  return {
    id: String(raw.id || crypto.randomUUID()),
    username,
    kickUserId: String(raw.kickUserId || "").trim() || null,
    stakeUsername: String(raw.stakeUsername || "").trim() || null,
    tipUsd: Number.isFinite(tipUsd) ? tipUsd : 0,
    rolledAt: raw.rolledAt || new Date().toISOString(),
    poolSize: Math.max(0, Math.floor(Number(raw.poolSize) || 0)),
    windowMinutes:
      Math.max(1, Math.floor(Number(raw.windowMinutes) || ACTIVE_CHATTER_WINDOW_MINUTES)),
    minTipUsd: Number(raw.minTipUsd) || null,
    maxTipUsd: Number(raw.maxTipUsd) || null,
  };
}

function formatTipUsd(amount) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export async function getActiveChatterPool() {
  const chatters = await listRecentChatters({
    withinMinutes: ACTIVE_CHATTER_WINDOW_MINUTES,
  });

  return chatters
    .map((entry) => ({
      kickUserId: String(entry.kickUserId || "").trim(),
      username: String(entry.username || "viewer").trim() || "viewer",
      lastSeenAt: entry.lastSeenAt || null,
    }))
    .filter((entry) => entry.kickUserId);
}

export async function getLastActiveChatterRoll() {
  const fromRedis = await redisGet(ROLL_KEY);
  if (fromRedis) {
    return normalizeRoll(fromRedis);
  }

  if (process.env.VERCEL === "1") {
    return null;
  }

  try {
    const raw = await fs.readFile(ROLL_FILE, "utf8");
    return normalizeRoll(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function saveLastActiveChatterRoll(roll) {
  const normalized = normalizeRoll(roll);
  if (!normalized) return null;

  const wrote = await redisSet(ROLL_KEY, normalized);
  if (!wrote && process.env.VERCEL === "1") {
    throw new Error("Redis is required to save active chatter rolls on Vercel.");
  }
  if (!wrote) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(ROLL_FILE, JSON.stringify(normalized, null, 2));
  }

  return normalized;
}

export async function rollActiveChatterTip({ minUsd = 10, maxUsd = 25 } = {}) {
  const pool = await getActiveChatterPool();
  if (!pool.length) {
    throw new Error(
      `No active chatters in the last ${ACTIVE_CHATTER_WINDOW_MINUTES} minutes.`
    );
  }

  let min = Number(minUsd);
  let max = Number(maxUsd);
  if (!Number.isFinite(min)) min = 10;
  if (!Number.isFinite(max)) max = 25;
  if (min > max) [min, max] = [max, min];
  min = Math.max(1, min);
  max = Math.min(500, max);

  const minCents = Math.round(min * 100);
  const maxCents = Math.round(max * 100);
  const tipCents =
    minCents === maxCents
      ? minCents
      : crypto.randomInt(minCents, maxCents + 1);
  const tipUsd = tipCents / 100;

  const pick = pool[crypto.randomInt(0, pool.length)];
  let stakeUsername = null;
  if (pick.kickUserId) {
    try {
      const user = await getUserByKickId(pick.kickUserId);
      stakeUsername = String(user?.stakeUsername || "").trim() || null;
    } catch {
      stakeUsername = null;
    }
  }

  return saveLastActiveChatterRoll({
    id: crypto.randomUUID(),
    username: pick.username,
    kickUserId: pick.kickUserId,
    stakeUsername,
    tipUsd,
    rolledAt: new Date().toISOString(),
    poolSize: pool.length,
    windowMinutes: ACTIVE_CHATTER_WINDOW_MINUTES,
    minTipUsd: min,
    maxTipUsd: max,
  });
}

export function publicActiveChatterRoll(roll) {
  const normalized = normalizeRoll(roll);
  if (!normalized) return null;
  return {
    ...normalized,
    tipLabel: formatTipUsd(normalized.tipUsd),
  };
}