import { getSession } from "./session.js";
import { getUserByStakeUsername } from "./users.js";
import { fetchAffiliateRoster } from "./leaderboard-handlers.js";
import {
  buildStakePostbackTemplate,
  buildStakePostbackUrls,
  getStakeDepositLeaderboard,
  getRecentStakeDeposits,
  parseStakePostbackParams,
  postbackAuthorized,
  recordStakeAffiliatePostback,
  getStakeTrackingStatus,
  stakePlayerKey,
  stakePlayerLabel,
} from "./stake-affiliate-postback.js";

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

function sendText(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(body);
}

function requestOrigin(req) {
  const proto =
    String(req.headers?.["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim() || "https";
  const host = String(req.headers?.host || "").trim();
  if (!host) return "https://www.blakjac21.com";
  return `${proto}://${host}`;
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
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

async function resolveUsernameFromClickId(clickId) {
  const needle = String(clickId || "").trim();
  if (!needle) return "";

  try {
    const linked = await getUserByStakeUsername(needle);
    const linkedName = String(linked?.stakeUsername || "").trim();
    if (linkedName) return linkedName;
  } catch {
    /* keep looking */
  }

  try {
    const roster = await fetchAffiliateRoster();
    const match = (roster.entries || []).find(
      (entry) =>
        String(entry.username || "")
          .trim()
          .toLowerCase() === needle.toLowerCase()
    );
    const rosterName = String(match?.username || "").trim();
    if (rosterName) return rosterName;
  } catch {
    /* click ID stays unresolved */
  }

  return "";
}

function collectQueryParams(req) {
  const out = {};
  const query = req.query;
  if (!query || typeof query !== "object") return out;
  for (const [key, value] of Object.entries(query)) {
    out[key] = Array.isArray(value) ? value[0] : value;
  }
  return out;
}

/** Stake affiliate S2S postback (signup, FTD, deposit). */
export async function handleStakeAffiliatePostback(req, res) {
  let params = collectQueryParams(req);

  if (req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      params = { ...params, ...(body || {}) };
    } catch {
      sendJson(res, 400, { error: "Invalid postback body." });
      return;
    }
  }

  if (!postbackAuthorized(req, params)) {
    sendText(res, 401, "Unauthorized");
    return;
  }

  const event = parseStakePostbackParams(params);
  if (event.eventType === "unknown" && event.vipFlag) {
    event.eventType = "vip";
  }
  if (!event.username && event.clickId) {
    event.username = await resolveUsernameFromClickId(event.clickId);
  }
  if (
    event.eventType === "unknown" &&
    !stakePlayerKey(event) &&
    event.amount <= 0 &&
    !event.vipFlag
  ) {
    sendJson(res, 400, { error: "Unrecognized postback payload." });
    return;
  }

  if (!stakePlayerKey(event) && event.eventType !== "unknown") {
    sendJson(res, 400, {
      error: "Postback is missing a Stake username or click ID.",
    });
    return;
  }

  if (!stakePlayerKey(event)) {
    sendText(res, 200, "OK");
    return;
  }

  try {
    const result = await recordStakeAffiliatePostback(event);
    sendJson(res, 200, {
      ok: true,
      duplicate: result.duplicate,
      eventType: event.eventType,
      username: stakePlayerLabel(event),
      clickId: event.clickId || null,
    });
  } catch (error) {
    console.error("Stake affiliate postback failed:", error.message);
    sendJson(res, 503, {
      error: error.message || "Could not record the postback.",
    });
  }
}

export async function handleStakeDepositLeaderboard(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  try {
    const data = await getStakeDepositLeaderboard(10);
    sendJson(res, 200, data);
  } catch (error) {
    sendJson(res, 500, {
      error: error.message || "Could not load the deposit leaderboard.",
    });
  }
}

export async function handleRecentStakeDeposits(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  try {
    const data = await getRecentStakeDeposits({ limit: 200 });
    sendJson(res, 200, data);
  } catch (error) {
    sendJson(res, 500, {
      error: error.message || "Could not load recent deposits.",
    });
  }
}

export async function handleStakeAffiliateTracking(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin access required." });
    return;
  }

  try {
    const status = await getStakeTrackingStatus({ limit: 30 });
    const origin = requestOrigin(req);
    const postbackUrls = buildStakePostbackUrls(origin);
    const postbackUrl = buildStakePostbackTemplate(origin);
    sendJson(res, 200, {
      ...status,
      postbackUrl,
      postbackUrls,
      acceptedParameters: {
        event: ["event", "type", "goal"],
        username: ["username", "user", "user_name", "player"],
        amount: ["amount", "sum", "value", "deposit"],
        click_id: ["clickId", "click_id", "clickid", "transaction_id"],
        transaction_id: ["transaction_id", "txid", "conversion_id"],
        vip_flag: ["vip_flag", "vipFlag", "vip", "vip_tier", "tier"],
      },
      stakeEvents: ["signup", "ftd", "deposit", "vip"],
    });
  } catch (error) {
    sendJson(res, 500, {
      error: error.message || "Could not load Stake affiliate tracking.",
    });
  }
}