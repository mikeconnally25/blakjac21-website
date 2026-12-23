function setDesk(user) {
  const locked = document.getElementById("admin-locked");
  const open = document.getElementById("admin-open");
  const copy = document.getElementById("admin-lock-copy");
  const signin = document.getElementById("admin-lock-signin");
  const form = document.getElementById("admin-key-form");
  const unlocked = Boolean(user?.isAdmin);
  const eligible = Boolean(user?.adminEligible);

  locked?.classList.toggle("is-hidden", unlocked);
  open?.classList.toggle("is-hidden", !unlocked);
  form?.classList.toggle("is-hidden", !eligible || unlocked);
  signin?.classList.toggle("is-hidden", Boolean(user));

  if (!copy) return;
  if (!user) {
    copy.textContent = "Sign in with an admin Kick account, then enter the admin key.";
  } else if (!eligible) {
    copy.textContent = "This Kick account cannot open the admin desk.";
  } else if (!unlocked) {
    copy.textContent = "Enter the admin key. It is checked on the server.";
  }
}

async function submitDeskKey(event) {
  event.preventDefault();
  const input = document.getElementById("admin-desk-key");
  const submit = document.getElementById("admin-key-submit");
  const error = document.getElementById("admin-key-error");
  const key = String(input?.value || "");
  if (submit) submit.disabled = true;
  if (error) error.classList.add("is-hidden");

  try {
    const response = await fetch("/api/auth/admin-key", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (error) {
        error.textContent = data.error || "That key was not accepted.";
        error.classList.remove("is-hidden");
      }
      return;
    }
    window.location.reload();
  } catch {
    if (error) {
      error.textContent = "Could not check the admin key.";
      error.classList.remove("is-hidden");
    }
  } finally {
    if (submit) submit.disabled = false;
  }
}

document.getElementById("admin-key-form")?.addEventListener("submit", (event) => {
  void submitDeskKey(event);
});

async function loadStakeTracking(user) {
  const panel = document.getElementById("admin-stake-tracking");
  const urlField = document.getElementById("admin-stake-postback-url");
  const stats = document.getElementById("admin-stake-tracking-stats");
  const error = document.getElementById("admin-stake-tracking-error");
  if (!panel || !user?.isAdmin) return;

  try {
    const response = await fetch("/api/stake/affiliate-tracking", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Could not load Stake tracking.");
    }

    error?.classList.add("is-hidden");
    if (data.postbackUrl && urlField) {
      urlField.value = data.postbackUrl;
      urlField.classList.remove("is-hidden");
    } else if (urlField) {
      urlField.classList.add("is-hidden");
      if (error) {
        error.textContent =
          "Set STAKE_AFFILIATE_POSTBACK_SECRET in Vercel, redeploy, then refresh this page.";
        error.classList.remove("is-hidden");
      }
    }

    if (stats) {
      const last = data.recentEvents?.[0];
      const lastLine = last
        ? ` Last event: ${last.eventType} · ${last.username} · $${Number(last.amount || 0).toLocaleString()}.`
        : " No postbacks received yet.";
      stats.textContent = `${data.eventCount || 0} events · ${data.trackedPlayers || 0} players tracked.${lastLine}`;
      stats.classList.remove("is-hidden");
    }
  } catch (err) {
    if (error) {
      error.textContent = err.message || "Could not load Stake tracking.";
      error.classList.remove("is-hidden");
    }
  }
}

window.addEventListener("auth:change", (event) => {
  const user = event.detail?.user || null;
  setDesk(user);
  if (user?.isAdmin) {
    void loadStakeTracking(user);
  }
});
