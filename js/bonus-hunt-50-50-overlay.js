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

function bonusMultiplier(bonus) {
  if (Number.isFinite(Number(bonus?.multiplier))) return Number(bonus.multiplier);
  const bet = Number(bonus?.bet);
  if (!bet) return null;
  return Number(bonus.payout || 0) / bet;
}

function sideStats(bonuses) {
  const list = Array.isArray(bonuses) ? bonuses : [];
  const opened = list.filter(
    (bonus) => bonus.status === "opened" && bonus.payout !== null && bonus.payout !== undefined
  );
  const pending = list.filter((bonus) => bonus.status !== "opened");
  const start = list.reduce((sum, bonus) => sum + Number(bonus.bet || 0), 0);
  const won = opened.reduce((sum, bonus) => sum + Number(bonus.payout || 0), 0);
  const pendingBet = pending.reduce((sum, bonus) => sum + Number(bonus.bet || 0), 0);
  const withX = opened.filter((bonus) => Number(bonus.bet) > 0);
  const runAvg = withX.length
    ? withX.reduce((sum, bonus) => sum + Number(bonus.payout || 0) / Number(bonus.bet), 0) / withX.length
    : null;
  const reqAvg = pendingBet > 0 ? Math.max(0, start - won) / pendingBet : null;
  const best =
    opened.slice().sort((a, b) => Number(b.payout || 0) - Number(a.payout || 0))[0] || null;
  const lucky =
    withX.slice().sort((a, b) => bonusMultiplier(b) - bonusMultiplier(a))[0] || null;
  return {
    start,
    total: list.length,
    remaining: pending.length,
    won,
    runAvg,
    reqAvg,
    best,
    lucky,
    profit: won - start,
    opened: opened.length,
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

function setText(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = value;
}

function renderHighlight(prefix, kind, bonus, metaText) {
  renderThumb(document.getElementById(`${prefix}-${kind}-thumb`), bonus);
  setText(`${prefix}-${kind}`, bonus?.slot || "—");
  setText(`${prefix}-${kind}-meta`, bonus ? metaText(bonus) : "—");
}

function renderSide(prefix, stats, showLucky) {
  setText(`${prefix}-start`, money(stats.start));
  setText(`${prefix}-total`, String(stats.total));
  setText(`${prefix}-run`, multiplier(stats.runAvg));
  setText(`${prefix}-won`, money(stats.won));
  setText(`${prefix}-remaining`, String(stats.remaining));
  setText(`${prefix}-req`, multiplier(stats.reqAvg));
  renderHighlight(prefix, "best", stats.best, (bonus) => {
    return `${money(bonus.payout ?? 0)} (${money(bonus.bet)})`;
  });
  const luckyCard = document.getElementById(`${prefix}-lucky-card`);
  const highlights = document.getElementById(`${prefix}-highlights`);
  luckyCard?.classList.toggle("is-hidden", !showLucky);
  highlights?.classList.toggle("is-single", !showLucky);
  if (showLucky) {
    renderHighlight(prefix, "lucky", stats.lucky, (bonus) => {
      const line = `${multiplier(bonusMultiplier(bonus))} (${money(bonus.bet)})`;
      const requester = String(bonus.requestedBy || "").trim();
      return requester ? `${line} · by ${requester}` : line;
    });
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
    const showLucky = Boolean(hunt.hunt?.showHighestMulti);
    const blak = sideStats(bonuses.filter((bonus) => !String(bonus.requestedBy || "").trim()));
    const viewers = sideStats(bonuses.filter((bonus) => String(bonus.requestedBy || "").trim()));
    renderSide("hh-blak", blak, showLucky);
    renderSide("hh-view", viewers, showLucky);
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
