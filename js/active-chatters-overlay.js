const POLL_MS = 4000;
const MIN_SCROLL_ITEMS = 7;
const BASE_SCROLL_SEC_PER_ITEM = 2.2;

const params = new URLSearchParams(window.location.search);
const demoMode = params.has("demo");

const DEMO_CHATTERS = [
  { kickUserId: "1", username: "CaptainBonk" },
  { kickUserId: "2", username: "Blakjac21" },
  { kickUserId: "3", username: "slotfan_99" },
  { kickUserId: "4", username: "bonushunter" },
  { kickUserId: "5", username: "xLuckySpin" },
  { kickUserId: "6", username: "viewer420" },
  { kickUserId: "7", username: "chatgang" },
  { kickUserId: "8", username: "wagewatcher" },
  { kickUserId: "9", username: "kicklurker" },
  { kickUserId: "10", username: "newsub_alice" },
];

let lastSignature = "";

function escapeText(value) {
  return String(value || "");
}

function buildSignature(chatters, windowMinutes) {
  const ids = (chatters || [])
    .map((entry) => `${entry.kickUserId}:${entry.username}`)
    .join("|");
  return `${windowMinutes}|${ids}`;
}

function createRow(entry, rank) {
  const row = document.createElement("li");
  row.className = "ac-overlay-row";

  const rankEl = document.createElement("span");
  rankEl.className = "ac-overlay-rank";
  rankEl.textContent = String(rank);

  const name = document.createElement("span");
  name.className = "ac-overlay-name";
  name.textContent = escapeText(entry.username);

  row.append(rankEl, name);
  return row;
}

function fillTrack(track, chatters) {
  track.replaceChildren();
  const shouldScroll = chatters.length >= MIN_SCROLL_ITEMS;
  const copies = shouldScroll ? 2 : 1;

  for (let copy = 0; copy < copies; copy += 1) {
    chatters.forEach((entry, index) => {
      track.appendChild(createRow(entry, index + 1));
    });
  }

  track.classList.toggle("is-scrolling", shouldScroll);
  if (shouldScroll) {
    const duration = Math.max(
      18,
      Math.round(chatters.length * BASE_SCROLL_SEC_PER_ITEM)
    );
    track.style.setProperty("--ac-scroll-duration", `${duration}s`);
  } else {
    track.style.removeProperty("--ac-scroll-duration");
  }
}

function setEmptyState(isEmpty) {
  const viewport = document.getElementById("ac-viewport");
  const empty = document.getElementById("ac-empty");
  viewport?.classList.toggle("is-hidden", isEmpty);
  empty?.classList.toggle("is-hidden", !isEmpty);
}

function renderPayload(payload) {
  const chatters = Array.isArray(payload?.activeChatters) ? payload.activeChatters : [];
  const windowMinutes =
    Number(payload?.activeChatterWindowMinutes) || 5;

  const countEl = document.getElementById("ac-count");
  const windowEl = document.getElementById("ac-window");
  const track = document.getElementById("ac-track");

  if (countEl) countEl.textContent = String(chatters.length);
  if (windowEl) {
    windowEl.textContent = `Last ${windowMinutes} min`;
  }

  if (!track) return;

  const signature = buildSignature(chatters, windowMinutes);
  if (signature === lastSignature) return;
  lastSignature = signature;

  if (!chatters.length) {
    track.replaceChildren();
    track.classList.remove("is-scrolling");
    setEmptyState(true);
    return;
  }

  setEmptyState(false);
  fillTrack(track, chatters);
}

async function fetchLive() {
  const response = await fetch("/api/giveaways/active-chatters", {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

async function refresh() {
  try {
    const payload = demoMode
      ? {
          activeChatters: DEMO_CHATTERS,
          activeChatterWindowMinutes: 5,
          count: DEMO_CHATTERS.length,
        }
      : await fetchLive();
    renderPayload(payload);
  } catch {
    /* keep last good frame */
  }
}

refresh();
window.setInterval(refresh, POLL_MS);