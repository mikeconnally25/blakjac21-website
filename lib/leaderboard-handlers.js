const STAKE_AFFILIATE_LEADERBOARD_URL =
  "https://api.stake.com/affiliate/leaderboard";
const ROSTER_FETCH_LIMIT = 50;
const ROSTER_CACHE_TTL_MS = 60 * 1000;
const STALE_ROSTER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ROSTER_REDIS_KEY = "bj:leaderboard-roster-v2";
const LEADERBOARD_CACHE_CONTROL = "public, max-age=0, s-maxage=60, stale-while-revalidate=60";

let cachedRoster = null;
let cachedRosterAt = 0;
let rosterInFlight = null;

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

function sendJson(res, statusCode, payload, cacheControl = "no-store") {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", cacheControl);
  res.end(JSON.stringify(payload));
}

const SHEET_MONTHS = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/** Sheet dates are Eastern wall times, including a trailing "12:00 am". */
export function parseLeaderboardSheetDate(value, timeZone = "America/New_York") {
  const match = String(value || "")
    .trim()
    .match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2})(?:\s+(\d{1,2}):(\d{2})\s*([ap]m))?/i);
  if (!match) return null;
  const month = SHEET_MONTHS[match[2].toLowerCase()];
  if (month === undefined) return null;

  const day = Number(match[1]);
  const year = 2000 + Number(match[3]);
  let hour = 0;
  let minute = 0;
  if (match[4]) {
    hour = Number(match[4]) % 12;
    if (String(match[6]).toLowerCase() === "pm") hour += 12;
    minute = Number(match[5]);
  }

  const utcDate = new Date(Date.UTC(year, month, day, hour, minute, 0));
  const parts = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(utcDate)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }

  const asUTC = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    parts.hour === "24" ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return new Date(utcDate.getTime() - (asUTC - utcDate.getTime()));
}

const SHEET_MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatLeaderboardSheetDate(date) {
  const day = date.getUTCDate();
  const month = SHEET_MONTH_SHORT[date.getUTCMonth()];
  const year = String(date.getUTCFullYear()).slice(-2);
  return `${day}-${month}-${year}`;
}

function currentMonthPeriod() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return {
    periodStart: formatLeaderboardSheetDate(start),
    periodEnd: formatLeaderboardSheetDate(end),
  };
}

function getStakeAffiliateAccessToken() {
  return String(
    process.env.STAKE_AFFILIATE_ACCESS_TOKEN || process.env.STAKE_ACCESS_TOKEN || ""
  ).trim();
}

function parseUsdAmount(value) {
  const amount = Number(String(value || "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(amount) ? amount : 0;
}

function parseCsvRow(line) {
  const cells = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === "," && !inQuotes) {
      cells.push(current);
      current = "";
      continue;
    }
    current += char;
  }

  cells.push(current);
  return cells;
}

function parseStakeAffiliateLeaderboardCsv(text) {
  const lines = String(text || "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (lines.length < 2) {
    return [];
  }

  const headers = parseCsvRow(lines[0]).map((header) => header.trim());
  const userIndex = headers.indexOf("user_name");
  const wageredIndex = headers.indexOf("total_wagered_amount (USD)");
  const weightedIndex = headers.indexOf("total_weighted_amount (USD)");
  if (userIndex === -1 || wageredIndex === -1) {
    throw new Error("Unexpected affiliate leaderboard format.");
  }

  const entries = lines
    .slice(1)
    .map((line) => {
      const cols = parseCsvRow(line);
      const wageredLabel = String(cols[wageredIndex] || "").trim();
      const weightedLabel =
        weightedIndex === -1
          ? wageredLabel
          : String(cols[weightedIndex] || "").trim();
      const weightedWagered = parseUsdAmount(weightedLabel);
      return {
        username: String(cols[userIndex] || "").trim(),
        wagered: parseUsdAmount(wageredLabel),
        wageredLabel: wageredLabel || "$0.00",
        weightedWagered,
        weightedWageredLabel: weightedLabel || wageredLabel || "$0.00",
      };
    })
    .filter((entry) => entry.username);

  entries.sort(
    (a, b) =>
      b.weightedWagered - a.weightedWagered ||
      b.wagered - a.wagered ||
      a.username.localeCompare(b.username)
  );
  entries.forEach((entry, index) => {
    entry.rank = index + 1;
  });
  return entries;
}

function buildStakeLeaderboardUrl() {
  const params = new URLSearchParams({
    timePeriod: "currentMonth",
    isStakeExclusive: "false",
    limit: String(ROSTER_FETCH_LIMIT),
  });
  const campaignIds = String(process.env.STAKE_AFFILIATE_CAMPAIGN_IDS || "").trim();
  if (campaignIds) {
    params.set("campaignIds", campaignIds);
  }
  return `${STAKE_AFFILIATE_LEADERBOARD_URL}?${params.toString()}`;
}

async function fetchStakeAffiliateRoster() {
  const accessToken = getStakeAffiliateAccessToken();
  if (!accessToken) {
    throw new Error("Stake affiliate access token is not configured.");
  }

  const response = await fetch(buildStakeLeaderboardUrl(), {
    headers: {
      "x-access-token": accessToken,
      Accept: "text/csv",
    },
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error("Could not load affiliate roster.");
  }

  const text = await response.text();
  const entries = parseStakeAffiliateLeaderboardCsv(text);
  const period = currentMonthPeriod();
  return {
    entries,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    updatedAt: new Date().toISOString(),
  };
}

function rosterAgeMs(roster) {
  const stamped = Date.parse(roster?.updatedAt || "");
  if (!Number.isFinite(stamped)) {
    return Number.POSITIVE_INFINITY;
  }
  return Date.now() - stamped;
}

function rosterShapeIsCurrent(roster) {
  const sample = roster?.entries?.[0];
  if (!sample || !sample.username) return false;
  return Number.isFinite(Number(sample.weightedWagered));
}

function rememberRoster(roster) {
  cachedRoster = roster;
  const stamped = Date.parse(roster?.updatedAt || "");
  cachedRosterAt = Number.isFinite(stamped) ? stamped : Date.now();
  return roster;
}

async function readSharedRoster({ allowStale = false } = {}) {
  const config = getRedisConfig();
  if (!config) return null;

  try {
    const result = await redisCommand(config, ["GET", ROSTER_REDIS_KEY]);
    if (result === null || result === undefined) return null;
    const roster = typeof result === "string" ? JSON.parse(result) : result;
    if (!roster || !Array.isArray(roster.entries) || !rosterShapeIsCurrent(roster)) {
      return null;
    }
    const age = rosterAgeMs(roster);
    if (!allowStale && age >= ROSTER_CACHE_TTL_MS) return null;
    if (allowStale && age >= STALE_ROSTER_MAX_AGE_MS) return null;
    return roster;
  } catch {
    return null;
  }
}

function readCachedRoster({ allowStale = false } = {}) {
  if (
    !cachedRoster ||
    !Array.isArray(cachedRoster.entries) ||
    !rosterShapeIsCurrent(cachedRoster)
  ) {
    return null;
  }
  const age = rosterAgeMs(cachedRoster);
  if (!allowStale && age >= ROSTER_CACHE_TTL_MS) {
    return null;
  }
  if (allowStale && age >= STALE_ROSTER_MAX_AGE_MS) {
    return null;
  }
  return cachedRoster;
}

async function writeSharedRoster(roster) {
  const config = getRedisConfig();
  if (!config) return;

  try {
    await redisCommand(config, [
      "SET",
      ROSTER_REDIS_KEY,
      JSON.stringify(roster),
      "EX",
      String(Math.ceil(ROSTER_CACHE_TTL_MS / 1000)),
    ]);
  } catch {
    // The in-memory copy still serves this instance.
  }
}

export async function fetchAffiliateRoster() {
  const now = Date.now();
  if (cachedRoster && now - cachedRosterAt < ROSTER_CACHE_TTL_MS) {
    return cachedRoster;
  }

  if (rosterInFlight) {
    return rosterInFlight;
  }

  rosterInFlight = (async () => {
    const shared = await readSharedRoster();
    if (shared) {
      return rememberRoster(shared);
    }

    let roster;
    try {
      roster = await fetchStakeAffiliateRoster();
    } catch (error) {
      const staleShared = await readSharedRoster({ allowStale: true });
      const staleMemory = readCachedRoster({ allowStale: true });
      const fallback = staleShared || staleMemory;
      if (fallback) {
        return rememberRoster(fallback);
      }
      throw error;
    }

    rememberRoster(roster);
    await writeSharedRoster(roster);
    return roster;
  })();

  try {
    return await rosterInFlight;
  } finally {
    rosterInFlight = null;
  }
}

export async function isStakeUsernameOnAffiliateCode(stakeUsername) {
  const target = String(stakeUsername || "").trim().toLowerCase();
  if (!target) {
    return false;
  }

  const roster = await fetchAffiliateRoster();
  return roster.entries.some(
    (entry) => entry.username.toLowerCase() === target
  );
}

export async function fetchLeaderboardTop(limit = 10) {
  const roster = await fetchAffiliateRoster();
  return {
    entries: roster.entries.slice(0, limit),
    periodStart: roster.periodStart,
    periodEnd: roster.periodEnd,
    signature: String(roster.entries.length),
    updatedAt: roster.updatedAt,
  };
}

export async function handleLeaderboardGet(req, res) {
  try {
    const data = await fetchLeaderboardTop(10);
    sendJson(res, 200, data, LEADERBOARD_CACHE_CONTROL);
  } catch (error) {
    sendJson(res, 500, { error: error.message || "Could not load leaderboard." });
  }
}
