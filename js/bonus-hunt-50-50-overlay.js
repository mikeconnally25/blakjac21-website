const POLL_MS = 5000;

function money(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "$0.00";
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function multiplier(value) {
  if (value === null || value === undefined || value === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `${amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}x`;
}

function initials(name) {
  return (
    String(name || "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0] || "")
      .join("")
      .toUpperCase() || "?"
  );
}

function sideStats(bonuses) {
  const list = Array.isArray(bonuses) ? bonuses : [];
  const opened = list.filter(
    (bonus) => bonus.status === "opened" && bonus.payout !== null && bonus.payout !== undefined
  );
  const wagered = list.reduce((sum, bonus) => sum + Number(bonus.bet || 0), 0);
  const won = opened.reduce((sum, bonus) => sum + Number(bonus.payout || 0), 0);
  const withX = opened.filter((bonus) => Number(bonus.bet) > 0);
  const avg = withX.length
    ? withX.reduce((sum, bonus) => sum + Number(bonus.payout || 0) / Number(bonus.bet), 0) /
      withX.length
    : null;
  const best = opened
    .slice()
    .sort((a, b) => Number(b.payout || 0) - Number(a.payout || 0))[0] || null;
  return {
    count: list.length,
    opened: opened.length,
    wagered,
    won,
    profit: won - wagered,
    avg,
    best,
  };
}

function renderThumb(container, bonus) {
  if (!container) return;
  container.replaceChildren();
  const name = bonus?.slot || "";
  const url = String(bonus?.thumbnailUrl || "").trim();
  if (!bonus) {
    container.textContent = "—";
    return;
  }
  if (!url) {
    container.textContent = initials(name);
    return;
  }
  const image = document.createElement("img");
  image.src = url;
  image.alt = "";
  image.addEventListener("error", () => {
    container.replaceChildren();
    container.textContent = initials(name);
  });
  container.append(image);
}

function renderSide(prefix, stats) {
  const count = document.getElementById(`${prefix}-count`);
  const wagered = document.getElementById(`${prefix}-wagered`);
  const won = document.getElementById(`${prefix}-won`);
  const avg = document.getElementById(`${prefix}-avg`);
  const profit = document.getElementById(`${prefix}-pl`);
  const best = document.getElementById(`${prefix}-best`);
  const meta = document.getElementById(`${prefix}-best-meta`);
  if (count) {
    count.textContent = stats.opened
      ? `${stats.count} · ${stats.opened} open`
      : String(stats.count);
  }
  if (wagered) wagered.textContent = money(stats.wagered);
  if (won) won.textContent = money(stats.won);
  if (avg) avg.textContent = multiplier(stats.avg);
  if (profit) {
    const sign = stats.profit > 0 ? "+" : "";
    profit.textContent = `${sign}${money(stats.profit)}`;
    profit.classList.toggle("is-up", stats.profit > 0);
    profit.classList.toggle("is-down", stats.profit < 0);
  }
  renderThumb(document.getElementById(`${prefix}-thumb`), stats.best);
  if (best) best.textContent = stats.best?.slot || "—";
  if (meta) {
    meta.textContent = stats.best
      ? `${money(stats.best.payout ?? 0)} · ${multiplier(stats.best.multiplier)}`
      : "—";
  }
}

function renderQueue(requests) {
  const queue = document.getElementById("hh-view-queue");
  if (!queue) return;
  const list = Array.isArray(requests) ? requests : [];
  const betTotal = list.reduce((sum, request) => sum + Number(request.bet || 0), 0);
  const label = list.length === 1 ? "1 request in chat" : `${list.length} requests in chat`;
  queue.textContent = betTotal > 0 ? `${label} · ${money(betTotal)} bet` : label;
}

function markLeader(blak, viewers) {
  const blakLead = document.getElementById("hh-blak-lead");
  const viewLead = document.getElementById("hh-view-lead");
  const blakSide = document.getElementById("hh-blak");
  const viewSide = document.getElementById("hh-viewers");
  const comparable = blak.opened > 0 || viewers.opened > 0;
  const blakAhead = comparable && blak.profit > viewers.profit;
  const viewAhead = comparable && viewers.profit > blak.profit;
  blakLead?.classList.toggle("is-hidden", !blakAhead);
  viewLead?.classList.toggle("is-hidden", !viewAhead);
  blakSide?.classList.toggle("is-leading", blakAhead);
  viewSide?.classList.toggle("is-leading", viewAhead);
}

async function loadOverlay() {
  try {
    const [huntResponse, requestResponse] = await Promise.all([
      fetch("/api/bonus-hunt", { cache: "no-store" }),
      fetch("/api/bonus-hunt/requests", { cache: "no-store" }),
    ]);
    if (!huntResponse.ok) return;
    const hunt = await huntResponse.json();
    const bonuses = Array.isArray(hunt.bonuses) ? hunt.bonuses : [];
    const blak = sideStats(bonuses.filter((bonus) => !String(bonus.requestedBy || "").trim()));
    const viewers = sideStats(bonuses.filter((bonus) => String(bonus.requestedBy || "").trim()));
    renderSide("hh-blak", blak);
    renderSide("hh-view", viewers);
    markLeader(blak, viewers);
    if (requestResponse.ok) {
      const data = await requestResponse.json();
      renderQueue(data.requests);
    }
  } catch {
    // Keep the last rendered frame.
  }
}

loadOverlay();
setInterval(() => {
  if (document.hidden) return;
  loadOverlay();
}, POLL_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") loadOverlay();
});
