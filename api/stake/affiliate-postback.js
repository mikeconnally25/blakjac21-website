import { handleStakeAffiliatePostback } from "../../lib/stake-affiliate-postback-handlers.js";

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, POST");
    res.end("Method Not Allowed");
    return;
  }

  return handleStakeAffiliatePostback(req, res);
}