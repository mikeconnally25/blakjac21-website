const DEFAULT_ADMIN_USERNAMES = ["blakjac21", "vzqie", "captainbonk"];

/** Kick user ids allowed to see and use the admin key. */
const ADMIN_KEY_KICK_IDS = new Set(["285545", "18635"]);

function getAdminUsernames() {
  const fromEnv = String(process.env.ADMIN_KICK_USERNAMES || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return [...new Set([...DEFAULT_ADMIN_USERNAMES, ...fromEnv])];
}

function getAdminUserIds() {
  return (process.env.ADMIN_KICK_USER_IDS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/** True only for the Blakjac21 and CaptainBonk Kick accounts. */
export function isAdminKeyAccount(profile) {
  const userId = String(
    profile?.user_id ||
      profile?.kickUserId ||
      profile?.id ||
      profile?.userId ||
      ""
  ).trim();
  return Boolean(userId) && ADMIN_KEY_KICK_IDS.has(userId);
}

/** Admin powers stay on after that Kick account has accepted the key. */
export function resolveSessionAdmin(session) {
  const kickUserId = String(session?.kickUserId || "").trim();
  if (!kickUserId) {
    return { isAdmin: false, adminEligible: false };
  }

  const keyAccount = isAdminKeyAccount({
    kickUserId,
    user_id: kickUserId,
  });
  const accepted = Boolean(session?.adminKeyAccepted);
  return {
    isAdmin: keyAccount && accepted,
    adminEligible: keyAccount && !accepted,
  };
}

export function isKickAdmin(kickProfile) {
  if (!kickProfile || typeof kickProfile !== "object") return false;

  const username = String(
    kickProfile.name || kickProfile.username || ""
  ).toLowerCase();
  const userId = String(
    kickProfile.user_id ||
      kickProfile.kickUserId ||
      kickProfile.id ||
      kickProfile.userId ||
      ""
  );

  return (
    (userId && getAdminUserIds().includes(userId)) ||
    (username && getAdminUsernames().includes(username))
  );
}
