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

window.addEventListener("auth:change", (event) => {
  setDesk(event.detail?.user || null);
});
