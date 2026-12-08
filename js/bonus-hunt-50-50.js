let currentUser = null;
let catalog = [];
let selectedSlot = null;
let hunt = null;
let requests = [];
let acceptingRequests = false;

function money(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function setNote(message, isError = false) {
  const note = document.getElementById("bh5050-note");
  if (!note) return;
  note.textContent = message || "";
  note.classList.toggle("is-hidden", !message);
  note.classList.toggle("is-error", Boolean(isError));
}

function isAdmin() {
  return Boolean(currentUser?.isAdmin);
}

function thumb(name, url) {
  const logo = document.createElement("div");
  logo.className = "one-v-one-logo";
  const initials = String(name || "Slot")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  if (url) {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    image.addEventListener("error", () => {
      image.remove();
      logo.textContent = initials;
    });
    logo.append(image);
  } else {
    logo.textContent = initials;
  }
  return logo;
}

function renderBonuses() {
  const list = document.getElementById("bh5050-bonuses");
  const empty = document.getElementById("bh5050-bonus-empty");
  const count = document.getElementById("bh5050-bonus-count");
  const bonuses = Array.isArray(hunt?.bonuses) ? hunt.bonuses : [];
  if (count) count.textContent = bonuses.length === 1 ? "1 bonus" : `${bonuses.length} bonuses`;
  if (!list || !empty) return;
  empty.classList.toggle("is-hidden", bonuses.length > 0);
  list.classList.toggle("is-hidden", bonuses.length === 0);
  list.replaceChildren();

  bonuses.forEach((bonus) => {
    const item = document.createElement("li");
    item.className = "bh5050-row";
    item.append(thumb(bonus.slot, bonus.thumbnailUrl));

    const copy = document.createElement("div");
    copy.className = "bh5050-copy";
    const title = document.createElement("p");
    title.className = "bh5050-title";
    title.textContent = bonus.slot || "Bonus";
    const meta = document.createElement("p");
    meta.className = "bh5050-meta";
    const parts = [`Bet ${money(bonus.bet)}`];
    if (bonus.status === "opened") parts.push(money(bonus.payout ?? 0));
    if (bonus.requestedBy) parts.push(bonus.requestedBy);
    meta.textContent = parts.join(" · ");
    copy.append(title, meta);
    item.append(copy);

    if (isAdmin()) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn btn-sm btn-outline";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        void removeBonus(bonus.id);
      });
      item.append(remove);
    }

    list.append(item);
  });
}

function renderRequests() {
  const list = document.getElementById("bh5050-requests");
  const empty = document.getElementById("bh5050-request-empty");
  const count = document.getElementById("bh5050-request-count");
  const status = document.getElementById("bh5050-request-status");
  if (count) {
    count.textContent = requests.length === 1 ? "1 request" : `${requests.length} requests`;
  }
  if (status) {
    status.textContent = acceptingRequests ? "Requests open" : "Requests closed";
    status.classList.toggle("is-open", acceptingRequests);
  }
  if (!list || !empty) return;
  empty.classList.toggle("is-hidden", requests.length > 0);
  list.classList.toggle("is-hidden", requests.length === 0);
  if (!requests.length) {
    empty.textContent = acceptingRequests
      ? "No requests yet. Viewers can type !s and a slot name in chat."
      : "Requests are closed.";
  }
  list.replaceChildren();

  requests.forEach((request) => {
    const item = document.createElement("li");
    item.className = "bh5050-row";
    item.append(thumb(request.slotName, request.thumbnailUrl));
    const copy = document.createElement("div");
    copy.className = "bh5050-copy";
    const title = document.createElement("p");
    title.className = "bh5050-title";
    title.textContent = request.slotName || "Slot";
    const meta = document.createElement("p");
    meta.className = "bh5050-meta";
    const bits = [];
    if (request.username) bits.push(`by ${request.username}`);
    if (request.bet) bits.push(`Bet ${money(request.bet)}`);
    meta.textContent = bits.join(" · ") || "Chat request";
    copy.append(title, meta);
    item.append(copy);
    list.append(item);
  });
}

function renderAdmin() {
  document.getElementById("bh5050-admin")?.classList.toggle("is-hidden", !isAdmin());
}

function matches(slot, query) {
  const name = String(slot?.name || "").toLowerCase();
  return name.includes(query);
}

function renderSearch() {
  const box = document.getElementById("bh5050-results");
  const empty = document.getElementById("bh5050-search-empty");
  const input = document.getElementById("bh5050-search");
  if (!box || !input) return;
  const query = input.value.trim().toLowerCase();
  box.replaceChildren();
  if (query.length < 2) {
    box.classList.add("is-hidden");
    empty?.classList.add("is-hidden");
    return;
  }
  const hits = catalog.filter((slot) => matches(slot, query)).slice(0, 8);
  box.classList.toggle("is-hidden", hits.length === 0);
  empty?.classList.toggle("is-hidden", hits.length > 0);
  if (empty && !hits.length) empty.textContent = "No matching slots.";
  hits.forEach((slot) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hunt-add-slot-option";
    button.append(thumb(slot.name, slot.thumbnailUrl));
    const copy = document.createElement("span");
    copy.className = "hunt-add-slot-option-copy";
    const name = document.createElement("span");
    name.className = "hunt-add-slot-option-name";
    name.textContent = slot.name;
    copy.append(name);
    if (slot.provider) {
      const provider = document.createElement("span");
      provider.className = "hunt-add-slot-option-provider";
      provider.textContent = slot.provider;
      copy.append(provider);
    }
    button.append(copy);
    button.addEventListener("click", () => selectSlot(slot));
    box.append(button);
  });
}

function selectSlot(slot) {
  selectedSlot = slot;
  const input = document.getElementById("bh5050-search");
  const selected = document.getElementById("bh5050-selected");
  const name = document.getElementById("bh5050-selected-name");
  if (input) input.value = slot.name || "";
  if (name) name.textContent = slot.name || "";
  selected?.classList.remove("is-hidden");
  document.getElementById("bh5050-results")?.classList.add("is-hidden");
  document.getElementById("bh5050-bet")?.focus();
}

async function loadCatalog() {
  const response = await fetch("/api/bonus-hunt/slots", {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) return;
  const data = await response.json();
  catalog = Array.isArray(data.slots) ? data.slots : [];
}

async function loadBoard() {
  const [huntResponse, requestResponse] = await Promise.all([
    fetch("/api/bonus-hunt", { credentials: "same-origin", cache: "no-store" }),
    fetch("/api/bonus-hunt/requests", { credentials: "same-origin", cache: "no-store" }),
  ]);
  if (huntResponse.ok) hunt = await huntResponse.json();
  if (requestResponse.ok) {
    const data = await requestResponse.json();
    requests = Array.isArray(data.requests) ? data.requests : [];
    acceptingRequests = Boolean(data.acceptingRequests);
  }
  renderBonuses();
  renderRequests();
}

async function addBonus(event) {
  event.preventDefault();
  const bet = Number(document.getElementById("bh5050-bet")?.value);
  const slotName = selectedSlot?.name;
  if (!slotName) {
    setNote("Pick a slot from the list.", true);
    return;
  }
  if (!Number.isFinite(bet) || bet < 0) {
    setNote("Enter a bet amount.", true);
    return;
  }
  setNote("Adding bonus…");
  const response = await fetch("/api/bonus-hunt/add", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      slot: slotName,
      bet,
      slotSlug: selectedSlot?.slug || undefined,
      thumbnailUrl: selectedSlot?.thumbnailUrl || undefined,
      provider: selectedSlot?.provider || undefined,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setNote(data.error || "Could not add bonus.", true);
    return;
  }
  selectedSlot = null;
  document.getElementById("bh5050-selected")?.classList.add("is-hidden");
  const search = document.getElementById("bh5050-search");
  const betInput = document.getElementById("bh5050-bet");
  if (search) search.value = "";
  if (betInput) betInput.value = "";
  setNote("Bonus added.");
  await loadBoard();
}

async function removeBonus(id) {
  const response = await fetch("/api/bonus-hunt/remove", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setNote(data.error || "Could not remove bonus.", true);
    return;
  }
  setNote("Bonus removed.");
  await loadBoard();
}

document.getElementById("bh5050-admin")?.addEventListener("submit", (event) => {
  void addBonus(event);
});
document.getElementById("bh5050-search")?.addEventListener("input", () => {
  selectedSlot = null;
  document.getElementById("bh5050-selected")?.classList.add("is-hidden");
  renderSearch();
});
document.getElementById("bh5050-clear")?.addEventListener("click", () => {
  selectedSlot = null;
  const search = document.getElementById("bh5050-search");
  if (search) search.value = "";
  document.getElementById("bh5050-selected")?.classList.add("is-hidden");
  renderSearch();
});

window.addEventListener("auth:change", (event) => {
  currentUser = event.detail?.user || null;
  renderAdmin();
  renderBonuses();
});

void loadCatalog();
void loadBoard();
window.setInterval(() => {
  void loadBoard();
}, 4000);
