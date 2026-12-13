"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { api, state, loadUser, loadDishes, escapeHtml, money, showToast, qs, qsa } = window.BrewAndBite;
  const login = qs("#adminLogin");
  const app = qs("#adminApp");
  let resendTimer;

  function startResendCountdown(seconds, buttonSelector = "[data-admin-resend-otp]") {
    clearInterval(resendTimer);
    const button = qs(buttonSelector);
    const endAt = Date.now() + seconds * 1000;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      button.disabled = remaining > 0;
      button.textContent = remaining ? `Send a new code in ${remaining}s` : "Send a new code";
      if (!remaining) clearInterval(resendTimer);
    };
    update();
    if (seconds > 0) resendTimer = setInterval(update, 1000);
  }

  function setAdminForgotMode(forgot) {
    clearInterval(resendTimer);
    qs("#ownerLoginForm").hidden = forgot;
    qs("#ownerForgotPasswordForm").hidden = !forgot;
    qs("#ownerLoginOtpForm").hidden = true;
  }

  function setAdminOtpMode(enabled, email, resendAfterSeconds = 60) {
    qs("#ownerLoginForm").hidden = enabled;
    qs("#ownerForgotPasswordForm").hidden = true;
    qs("#ownerLoginOtpForm").hidden = !enabled;
    qs("#ownerRegisterOtpForm").hidden = true;
    if (enabled) {
      qs("#ownerLoginOtpHint").textContent = email
        ? `Enter the 6-digit code sent to ${email}.`
        : "Enter the 6-digit code sent to your email address.";
      startResendCountdown(resendAfterSeconds);
      qs("#ownerLoginOtpForm").elements.code.focus();
    }
  }

  function setAdminRegistrationOtpMode(enabled, email, resendAfterSeconds = 60) {
    qs("#ownerRegisterForm").hidden = enabled;
    qs("#ownerRegisterOtpForm").hidden = !enabled;
    if (enabled) {
      qs("#ownerRegisterOtpHint").textContent = `Enter the 6-digit code sent to ${email || "the new admin's email address"}.`;
      startResendCountdown(resendAfterSeconds, "[data-admin-register-resend-otp]");
      qs("#ownerRegisterOtpForm").elements.code.focus();
    } else {
      clearInterval(resendTimer);
    }
  }

  async function loadOwnerData() {
    await loadDishes();
    const settings = await api("/api/admin/settings");
    const settingsForm = qs("#settingsForm");
    Object.entries(settings.settings).forEach(([key, value]) => {
      if (settingsForm.elements[key]) settingsForm.elements[key].value = value;
    });
    const orders = await api("/api/admin/orders");
    qs("#adminOrders").innerHTML = orders.orders.map(order => `
      <tr><td>${escapeHtml(order.id)}</td><td>${escapeHtml(order.customer_name)}<br><small>${escapeHtml(order.phone)}</small></td><td>${money(order.total)}</td>
      <td><select class="status-select" data-order-status="${escapeHtml(order.id)}"><option value="received" ${order.status === "received" ? "selected" : ""}>Received</option><option value="preparing" ${order.status === "preparing" ? "selected" : ""}>Preparing</option><option value="ready" ${order.status === "ready" ? "selected" : ""}>Ready</option><option value="completed" ${order.status === "completed" ? "selected" : ""}>Completed</option><option value="cancelled" ${order.status === "cancelled" ? "selected" : ""}>Cancelled</option></select></td></tr>
    `).join("");
    const reservations = await api("/api/admin/reservations");
    qs("#adminReservations").innerHTML = reservations.reservations.map(item => `
      <tr><td>${escapeHtml(item.customer_name)}<br><small>${escapeHtml(item.phone)}</small></td><td>${escapeHtml(item.reservation_date)} · ${escapeHtml(item.reservation_time)}</td><td>${item.guests}</td>
      <td><select class="status-select" data-reservation-status="${item.id}"><option value="pending" ${item.status === "pending" ? "selected" : ""}>Pending</option><option value="confirmed" ${item.status === "confirmed" ? "selected" : ""}>Confirmed</option><option value="cancelled" ${item.status === "cancelled" ? "selected" : ""}>Cancelled</option></select></td></tr>
    `).join("");
    renderDishes();
  }

  function renderDishes() {
    qs("#adminDishes").innerHTML = state.dishes.map(dish => `
      <article class="admin-dish"><img src="${escapeHtml(dish.image_url)}" alt=""><div><h3>${escapeHtml(dish.name)}</h3><p>${money(dish.price)} · ${escapeHtml(dish.category)}</p><label class="field">Photo<input type="file" accept="image/jpeg,image/png,image/webp" data-photo="${dish.id}"></label></div><div class="admin-dish-actions"><button type="button" data-edit="${dish.id}">Edit</button><button type="button" data-delete="${dish.id}">Delete</button></div></article>
    `).join("");
  }

  async function renderAccess() {
    await loadUser();
    const owner = state.user?.role === "owner";
    login.hidden = owner;
    app.hidden = !owner;
    if (owner) {
      try { await loadOwnerData(); } catch (error) { showToast(error.message); }
    }
  }

  const query = new URLSearchParams(location.search);
  if (query.has("oauth_error")) qs("#ownerLoginError").textContent = query.get("oauth_error");
  qs("#ownerLoginOtpForm").elements.code.addEventListener("input", event => {
    event.currentTarget.value = event.currentTarget.value.replace(/\D/g, "").slice(0, 6);
  });
  qs("#ownerRegisterOtpForm").elements.code.addEventListener("input", event => {
    event.currentTarget.value = event.currentTarget.value.replace(/\D/g, "").slice(0, 6);
  });

  qs("#ownerLoginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/login", {
        method:"POST",
        body:JSON.stringify({ email:data.get("email"), password:data.get("password"), intent:"owner" })
      });
      if (result.requiresOtp) {
        state.csrf = result.csrfToken;
        setAdminOtpMode(true, result.email, result.resendAfterSeconds);
        return;
      }
      if (result.user.role !== "owner") throw new Error("This account does not have owner access.");
      state.user = result.user;
      state.csrf = result.csrfToken;
      await renderAccess();
    } catch (error) {
      qs("#ownerLoginError").textContent = error.message;
    }
  });

  qs("#ownerLoginOtpForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/verify-email-otp", {
        method:"POST",
        body:JSON.stringify({ code:data.get("code") })
      });
      if (result.user.role !== "owner") throw new Error("This account does not have owner access.");
      state.user = result.user;
      state.csrf = result.csrfToken;
      await renderAccess();
    } catch (error) {
      qs("#ownerLoginOtpError").textContent = error.message;
    }
  });

  qs("[data-admin-resend-otp]").addEventListener("click", async () => {
    try {
      const result = await api("/api/auth/resend-email-otp", { method:"POST", body:JSON.stringify({}) });
      qs("#ownerLoginOtpError").textContent = "";
      startResendCountdown(result.resendAfterSeconds || 60);
      showToast("A new verification code was sent.");
    } catch (error) {
      qs("#ownerLoginOtpError").textContent = error.message;
    }
  });

  qs("[data-admin-cancel-otp]").addEventListener("click", async () => {
    try {
      await api("/api/auth/cancel-email-otp", { method:"POST", body:JSON.stringify({}) });
      setAdminOtpMode(false);
      qs("#ownerLoginOtpError").textContent = "";
    } catch (error) {
      qs("#ownerLoginOtpError").textContent = error.message;
    }
  });

  qs("#ownerRegisterForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/admin-register", {
        method:"POST",
        body:JSON.stringify({
          name:data.get("name"),
          email:data.get("email"),
          password:data.get("password")
        })
      });
      if (result.requiresOtp) {
        setAdminRegistrationOtpMode(true, result.email, result.resendAfterSeconds);
        return;
      }
      event.currentTarget.reset();
      qs("#ownerRegisterError").textContent = "";
      showToast(`Admin account created for ${result.user.name}`);
    } catch (error) {
      qs("#ownerRegisterError").textContent = error.message;
    }
  });

  qs("#ownerRegisterOtpForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/verify-email-otp", {
        method:"POST",
        body:JSON.stringify({ code:data.get("code") })
      });
      if (!result.createdAdmin) throw new Error("Admin account verification could not be completed.");
      state.csrf = result.csrfToken;
      event.currentTarget.reset();
      qs("#ownerRegisterOtpError").textContent = "";
      setAdminRegistrationOtpMode(false);
      qs("#ownerRegisterForm").reset();
      showToast(`Admin account created for ${result.user.name}`);
    } catch (error) {
      qs("#ownerRegisterOtpError").textContent = error.message;
    }
  });

  qs("[data-admin-register-resend-otp]").addEventListener("click", async () => {
    try {
      const result = await api("/api/auth/resend-email-otp", { method:"POST", body:JSON.stringify({}) });
      qs("#ownerRegisterOtpError").textContent = "";
      startResendCountdown(result.resendAfterSeconds || 60, "[data-admin-register-resend-otp]");
      showToast("A new verification code was sent.");
    } catch (error) {
      qs("#ownerRegisterOtpError").textContent = error.message;
    }
  });

  qs("[data-admin-register-cancel-otp]").addEventListener("click", async () => {
    try {
      await api("/api/auth/cancel-email-otp", { method:"POST", body:JSON.stringify({}) });
      setAdminRegistrationOtpMode(false);
      qs("#ownerRegisterOtpError").textContent = "";
    } catch (error) {
      qs("#ownerRegisterOtpError").textContent = error.message;
    }
  });

  qs("[data-admin-forgot]").addEventListener("click", () => setAdminForgotMode(true));
  qs("[data-admin-back-login]").addEventListener("click", () => setAdminForgotMode(false));
  qs("#ownerForgotPasswordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await api("/api/auth/forgot-password", {
        method:"POST",
        body:JSON.stringify({ email:data.get("email") })
      });
      showToast("If that account exists, reset instructions were sent.");
      setAdminForgotMode(false);
    } catch (error) {
      qs("#ownerForgotError").textContent = error.message;
    }
  });

  qs("#adminLogout").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method:"POST" });
    } catch (error) {
      showToast(error.message);
    }
    try {
      await window.JainiFirebaseSignOut?.();
    } catch (error) {
      console.warn("Firebase sign-out failed.", error.message);
    }
    state.user = null;
    await renderAccess();
  });

  qsa("[data-admin-tab]").forEach(button => button.addEventListener("click", () => {
    qsa("[data-admin-tab]").forEach(item => item.classList.toggle("active", item === button));
    qsa("[data-admin-panel]").forEach(panel => panel.classList.toggle("active", panel.dataset.adminPanel === button.dataset.adminTab));
    qs("#adminTitle").textContent = {
      dishes:"Dish management",
      settings:"Cafe settings",
      team:"Admin team",
      orders:"Order management",
      reservations:"Reservation requests"
    }[button.dataset.adminTab];
  }));

  qs("#dishForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const id = data.get("id");
    const body = { name:data.get("name"), description:data.get("description"), price:Number(data.get("price")), category:data.get("category") };
    try {
      await api(id ? `/api/admin/dishes/${id}` : "/api/admin/dishes", { method:id ? "PUT" : "POST", body:JSON.stringify(body) });
      form.reset();
      await loadOwnerData();
      showToast(id ? "Dish updated" : "Dish added");
    } catch (error) {
      qs("#dishError").textContent = error.message;
    }
  });

  qs("#adminDishes").addEventListener("click", async event => {
    const edit = event.target.closest("[data-edit]");
    const remove = event.target.closest("[data-delete]");
    if (edit) {
      const dish = state.dishes.find(item => item.id === Number(edit.dataset.edit));
      const form = qs("#dishForm");
      form.elements.id.value = dish.id;
      form.elements.name.value = dish.name;
      form.elements.description.value = dish.description;
      form.elements.price.value = dish.price;
      form.elements.category.value = dish.category;
      form.scrollIntoView({ behavior:"smooth" });
    }
    if (remove && confirm("Remove this dish?")) {
      await api(`/api/admin/dishes/${remove.dataset.delete}`, { method:"DELETE" });
      await loadOwnerData();
      showToast("Dish removed");
    }
  });

  qs("#adminDishes").addEventListener("change", async event => {
    const input = event.target.closest("[data-photo]");
    if (!input?.files[0]) return;
    const form = new FormData();
    form.append("photo", input.files[0]);
    await api(`/api/admin/dishes/${input.dataset.photo}/photo`, { method:"POST", body:form });
    await loadOwnerData();
    showToast("Dish photo updated");
  });

  qs("#settingsForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = Object.fromEntries(data.entries());
    try {
      await api("/api/admin/settings", { method:"PUT", body:JSON.stringify(body) });
      showToast("Cafe settings updated");
    } catch (error) {
      qs("#settingsError").textContent = error.message;
    }
  });

  qs("#adminOrders").addEventListener("change", async event => {
    const select = event.target.closest("[data-order-status]");
    if (!select) return;
    await api(`/api/admin/orders/${select.dataset.orderStatus}/status`, { method:"PUT", body:JSON.stringify({ status:select.value }) });
    showToast("Order status updated");
  });

  qs("#adminReservations").addEventListener("change", async event => {
    const select = event.target.closest("[data-reservation-status]");
    if (!select) return;
    await api(`/api/admin/reservations/${select.dataset.reservationStatus}/status`, { method:"PUT", body:JSON.stringify({ status:select.value }) });
    showToast("Reservation status updated");
  });

  await renderAccess();
  try {
    const pendingOtp = await api("/api/auth/pending-email-otp");
    if (pendingOtp.pending && state.user?.role === "owner" && pendingOtp.role === "owner") {
      setAdminRegistrationOtpMode(true, pendingOtp.email, pendingOtp.resendAfterSeconds);
    } else if (pendingOtp.pending && !state.user && pendingOtp.purpose === "login") {
      setAdminOtpMode(true, pendingOtp.email, pendingOtp.resendAfterSeconds);
    }
  } catch (error) {
    showToast(error.message);
  }
});
