import { handleAdminKey } from "../../lib/auth-handlers.js";

export default function handler(req, res) {
  return handleAdminKey(req, res);
}
