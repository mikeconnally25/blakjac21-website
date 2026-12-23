import { getSession } from "./session.js";
import { buildStreamOverlayCatalog } from "./stream-overlays.js";

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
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

export async function handleAdminStreamOverlays(req, res) {
  const session = await getSession(req);
  if (!session?.isAdmin) {
    sendJson(res, 403, { error: "Admin required." });
    return;
  }

  const overlays = buildStreamOverlayCatalog(requestOrigin(req));
  sendJson(res, 200, {
    overlays,
    count: overlays.length,
    updatedAt: new Date().toISOString(),
  });
}