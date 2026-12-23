import { handleActiveChatterRoll } from "../../../lib/giveaway-handlers.js";

export default function handler(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Allow", "POST");
    res.end("Method Not Allowed");
    return;
  }

  return handleActiveChatterRoll(req, res);
}