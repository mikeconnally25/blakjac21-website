import crypto from "crypto";

/** How long an accepted admin key stays valid. */
export const ADMIN_KEY_TTL_SEC = 60 * 60 * 12;

/** Scrypt hash only. The key itself is not stored in the site. */
const STORED_ADMIN_KEY_HASH =
  "scrypt$16384$8$1$a421bb8376d062db407180ed29fd3029$8f6e2504c891667e806d8d23b286a5236f3c8d8c4bedd9740379acfc12e6b2bc";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const FAIL_LIMIT = 8;
const LOCK_MS = 15 * 60 * 1000;
const failures = new Map();

export function hashAdminKey(key) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(key), salt, 32, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** Compare a typed key with the scrypt hash in ADMIN_ACCESS_KEY_HASH. */
export function adminKeyMatches(input) {
  const stored = String(
    process.env.ADMIN_ACCESS_KEY_HASH || STORED_ADMIN_KEY_HASH
  ).trim();
  const given = String(input || "");
  if (!stored || !given || given.length > 200) return false;

  const parts = stored.split("$");
  if (
    parts.length !== 6 ||
    parts[0] !== "scrypt" ||
    parts[1] !== String(SCRYPT_N) ||
    parts[2] !== String(SCRYPT_R) ||
    parts[3] !== String(SCRYPT_P)
  ) {
    return false;
  }

  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[4], "hex");
    expected = Buffer.from(parts[5], "hex");
  } catch {
    return false;
  }
  if (!salt.length || expected.length !== 32) return false;

  const actual = crypto.scryptSync(given, salt, expected.length, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function adminKeyIsLimited(ip) {
  const id = String(ip || "unknown");
  const row = failures.get(id);
  if (!row) return false;
  if (row.count >= FAIL_LIMIT && Date.now() < row.until) return true;
  if (Date.now() >= row.until) failures.delete(id);
  return false;
}

export function noteAdminKeyFailure(ip) {
  const id = String(ip || "unknown");
  const row = failures.get(id);
  const count = row && Date.now() < row.until ? row.count + 1 : 1;
  failures.set(id, { count, until: Date.now() + LOCK_MS });
}

export function clearAdminKeyFailures(ip) {
  failures.delete(String(ip || "unknown"));
}
