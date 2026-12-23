function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function renderOverlayCard(entry) {
  const article = document.createElement("article");
  article.className = "admin-overlay-card";
  article.dataset.overlayId = entry.id;

  const size = `${entry.obsWidth} × ${entry.obsHeight}`;

  article.innerHTML = `
    <div class="admin-overlay-card-head">
      <p class="admin-overlay-card-category">${escapeHtml(entry.category)}</p>
      <h3 class="admin-overlay-card-title">${escapeHtml(entry.title)}</h3>
      <p class="admin-overlay-card-copy">${escapeHtml(entry.description)}</p>
      <p class="admin-overlay-card-size">Suggested OBS size: <strong>${escapeHtml(size)}</strong></p>
    </div>
    <label class="guess-label admin-overlay-card-label">Browser source URL</label>
    <div class="admin-overlay-url-row">
      <input class="admin-postback-url admin-overlay-url" type="text" readonly spellcheck="false" value="${escapeHtml(entry.liveSourceUrl)}" />
      <button type="button" class="btn btn-sm btn-primary admin-overlay-copy">Copy</button>
    </div>
    <p class="admin-overlay-copy-status" role="status" aria-live="polite"></p>
    <div class="admin-overlay-card-actions">
      <a class="btn btn-sm btn-outline" href="${escapeHtml(entry.previewUrl)}" target="_blank" rel="noopener noreferrer">Preview page</a>
      ${
        entry.manageUrl
          ? `<a class="btn btn-sm btn-outline" href="${escapeHtml(entry.manageUrl)}">Manage</a>`
          : ""
      }
      <a class="btn btn-sm btn-outline" href="${escapeHtml(entry.liveSourceUrl)}" target="_blank" rel="noopener noreferrer">Open source</a>
    </div>
  `;

  const input = article.querySelector(".admin-overlay-url");
  const status = article.querySelector(".admin-overlay-copy-status");
  article.querySelector(".admin-overlay-copy")?.addEventListener("click", async () => {
    const ok = await copyText(input?.value || "");
    if (status) {
      status.textContent = ok ? "Copied." : "Could not copy — select the URL manually.";
    }
  });

  return article;
}

function groupByCategory(overlays) {
  const groups = new Map();
  overlays.forEach((entry) => {
    const key = entry.category || "Other";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  });
  return groups;
}

function renderCatalog(overlays) {
  const root = document.getElementById("admin-overlay-catalog");
  const count = document.getElementById("admin-overlays-count");
  if (!root) return;

  root.replaceChildren();
  if (count) count.textContent = String(overlays.length);

  const groups = groupByCategory(overlays);
  const order = ["Stream", "Chat", "Games", "Other"];

  order.forEach((category) => {
    const items = groups.get(category);
    if (!items?.length) return;
    groups.delete(category);

    const section = document.createElement("section");
    section.className = "admin-overlay-group";
    section.setAttribute("aria-label", category);

    const heading = document.createElement("h3");
    heading.className = "admin-overlay-group-title";
    heading.textContent = category;
    section.appendChild(heading);

    const grid = document.createElement("div");
    grid.className = "admin-overlay-grid";
    items.forEach((entry) => grid.appendChild(renderOverlayCard(entry)));
    section.appendChild(grid);
    root.appendChild(section);
  });

  groups.forEach((items, category) => {
    const section = document.createElement("section");
    section.className = "admin-overlay-group";
    const heading = document.createElement("h3");
    heading.className = "admin-overlay-group-title";
    heading.textContent = category;
    section.appendChild(heading);
    const grid = document.createElement("div");
    grid.className = "admin-overlay-grid";
    items.forEach((entry) => grid.appendChild(renderOverlayCard(entry)));
    section.appendChild(grid);
    root.appendChild(section);
  });
}

async function loadOverlayCatalog(user) {
  const error = document.getElementById("admin-overlays-error");
  if (!user?.isAdmin) return;

  error?.classList.add("is-hidden");

  try {
    const response = await fetch("/api/admin/stream-overlays", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Could not load overlays.");
    }
    renderCatalog(Array.isArray(data.overlays) ? data.overlays : []);
  } catch (err) {
    if (error) {
      error.textContent = err.message || "Could not load overlays.";
      error.classList.remove("is-hidden");
    }
  }
}

window.addEventListener("auth:change", (event) => {
  const user = event.detail?.user || null;
  if (user?.isAdmin) {
    void loadOverlayCatalog(user);
  }
});