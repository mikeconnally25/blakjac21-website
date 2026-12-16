const DEFAULT_ADMIN_USERNAMES = ["blakjac21", "vzqie", "captainbonk"];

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

/** Admin powers require a Kick admin plus an unexpired key unlock. */
export function resolveSessionAdmin(session) {
  const kickUserId = String(session?.kickUserId || "").trim();
  if (!kickUserId) {
    return { isAdmin: false, adminEligible: false, adminUntil: 0 };
  }

  const adminEligible = isKickAdmin({
    name: session.username,
    username: session.username,
    user_id: kickUserId,
    kickUserId,
  });
  const adminUntil = Number(session?.adminUntil) || 0;
  const isAdmin = adminEligible && adminUntil * 1000 > Date.now();
  return {
    isAdmin,
    adminEligible,
    adminUntil: isAdmin ? adminUntil : 0,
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
