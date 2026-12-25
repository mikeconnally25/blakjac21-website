function formatUsd(amount) {
  return `$${Number(amount || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatWhen(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function eventLabel(type) {
  return type === "ftd" ? "First deposit" : "Deposit";
}

function renderDeposits(payload) {
  const list = document.getElementById("admin-deposits-list");
  const empty = document.getElementById("admin-deposits-empty");
  const count = document.getElementById("admin-deposits-count");
  const updated = document.getElementById("admin-deposits-updated");
  const deposits = Array.isArray(payload?.deposits) ? payload.deposits : [];

  if (count) count.textContent = String(deposits.length);
  if (updated) {
    updated.textContent = payload?.updatedAt
      ? `Updated ${formatWhen(payload.updatedAt)}`
      : "Updated —";
  }

  if (!list || !empty) return;
  list.replaceChildren();

  if (!deposits.length) {
    empty.classList.remove("is-hidden");
    list.classList.add("is-hidden");
    return;
  }

  empty.classList.add("is-hidden");
  list.classList.remove("is-hidden");

  deposits.forEach((entry) => {
    const item = document.createElement("li");
    item.className = "admin-deposit-row";

    const name = document.createElement("p");
    name.className = "admin-deposit-username";
    name.textContent =
      String(entry.username || "").trim() ||
      (entry.clickId ? `Click ID: ${entry.clickId}` : "Unknown player");

    const meta = document.createElement("p");
    meta.className = "admin-deposit-meta";
    const total =
      Number(entry.depositCount) > 0
        ? ` · player total ${formatUsd(entry.depositTotalUsd)}`
        : "";
    meta.textContent = `${eventLabel(entry.eventType)} · ${formatWhen(entry.receivedAt)}${total}`;

    const amount = document.createElement("p");
    amount.className = "admin-deposit-amount";
    amount.textContent = formatUsd(entry.amountUsd);

    item.append(name, meta, amount);
    list.appendChild(item);
  });
}

async function loadRecentDeposits(user) {
  const error = document.getElementById("admin-deposits-error");
  if (!user?.isAdmin) return;

  error?.classList.add("is-hidden");

  try {
    const response = await fetch("/api/stake/recent-deposits", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Could not load recent deposits.");
    }
    renderDeposits(data);
  } catch (err) {
    if (error) {
      error.textContent = err.message || "Could not load recent deposits.";
      error.classList.remove("is-hidden");
    }
  }
}

window.addEventListener("auth:change", (event) => {
  const user = event.detail?.user || null;
  if (user?.isAdmin) {
    void loadRecentDeposits(user);
  }
});
