import { handleActiveChattersPublic } from "../../lib/giveaway-handlers.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET");
    res.end("Method Not Allowed");
    return;
  }

  return handleActiveChattersPublic(req, res);
}