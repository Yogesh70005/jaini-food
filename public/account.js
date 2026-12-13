"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { api, state, loadUser, showToast, qs, qsa, money } = window.BrewAndBite;
  const guest = qs("#accountGuest");
  const userBox = qs("#accountUser");

  function setMode(mode) {
    qsa("[data-auth-tab]").forEach(button => button.classList.toggle("active", button.dataset.authTab === mode));
    qs("#loginForm").hidden = mode !== "login";
    qs("#registerForm").hidden = mode !== "register";
    qs("#forgotPasswordForm").hidden = true;
  }

  function setForgotMode(forgot) {
    qs("#loginForm").hidden = forgot;
    qs("#forgotPasswordForm").hidden = !forgot;
  }

  const requestedMode = new URLSearchParams(location.search).get("mode");
  setMode(requestedMode === "register" ? "register" : "login");

  async function render() {
    await loadUser();
    guest.hidden = Boolean(state.user);
    userBox.hidden = !state.user;
    if (!state.user) return;
    qs("#accountName").textContent = state.user.name;
    qs("#accountEmail").textContent = state.user.email;
    try {
      const data = await api("/api/orders/my");
      qs("#orderList").innerHTML = data.orders.length ? data.orders.map(order =>
        `<div class="order-row"><span>${order.id} · ${order.status}</span><b>${money(order.total)}</b></div>`
      ).join("") : "<p>No orders yet.</p>";
    } catch (error) {
      qs("#orderList").textContent = error.message;
    }
  }

  qsa("[data-auth-tab]").forEach(button => button.addEventListener("click", () => setMode(button.dataset.authTab)));
  qs("[data-forgot-password]").addEventListener("click", () => setForgotMode(true));
  qs("[data-back-login]").addEventListener("click", () => setForgotMode(false));
  qs("#loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/login", { method:"POST", body:JSON.stringify({ email:data.get("email"), password:data.get("password") }) });
      state.user = result.user;
      state.csrf = result.csrfToken;
      await render();
      showToast(`Welcome back, ${result.user.name}`);
    } catch (error) {
      qs("#loginError").textContent = error.message;
    }
  });
  qs("#registerForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/register", { method:"POST", body:JSON.stringify({ name:data.get("name"), email:data.get("email"), password:data.get("password") }) });
      state.user = result.user;
      state.csrf = result.csrfToken;
      await render();
      showToast(`Welcome, ${result.user.name}`);
    } catch (error) {
      qs("#registerError").textContent = error.message;
    }
  });
  qs("#forgotPasswordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await api("/api/auth/forgot-password", {
        method:"POST",
        body:JSON.stringify({ email:data.get("email") })
      });
      showToast("If that account exists, reset instructions were sent.");
      setForgotMode(false);
    } catch (error) {
      qs("#forgotPasswordError").textContent = error.message;
    }
  });
  qs("#logoutButton").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method:"POST" });
      state.user = null;
      await render();
      showToast("Signed out");
    } catch (error) {
      showToast(error.message);
    }
  });
  await render();
});
