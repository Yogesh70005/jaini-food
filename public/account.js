"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { api, state, loadUser, showToast, qs, qsa, money } = window.BrewAndBite;
  const guest = qs("#accountGuest");
  const userBox = qs("#accountUser");
  let resendTimer;

  function startResendCountdown(seconds) {
    clearInterval(resendTimer);
    const button = qs("[data-resend-email-otp]");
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

  function setMode(mode) {
    clearInterval(resendTimer);
    qsa("[data-auth-tab]").forEach(button => button.classList.toggle("active", button.dataset.authTab === mode));
    qs("#accountAuthTabs").hidden = false;
    qs("#loginForm").hidden = mode !== "login";
    qs("#registerForm").hidden = mode !== "register";
    qs("#forgotPasswordForm").hidden = true;
    qs("#loginOtpForm").hidden = true;
    qs("#registerStatus").hidden = true;
  }

  function setForgotMode(forgot) {
    qs("#loginError").textContent = "";
    qs("#forgotPasswordError").textContent = "";
    qs("#accountAuthTabs").hidden = forgot;
    qs("#loginForm").hidden = forgot;
    qs("#forgotPasswordForm").hidden = !forgot;
    qs("#loginOtpForm").hidden = true;
  }

  function setOtpMode(enabled, email, purpose = "login", resendAfterSeconds = 60) {
    qs("#accountAuthTabs").hidden = enabled;
    qs("#loginForm").hidden = enabled;
    qs("#registerForm").hidden = true;
    qs("#forgotPasswordForm").hidden = true;
    qs("#loginOtpForm").hidden = !enabled;
    if (enabled) {
      qs("#loginOtpHint").textContent = purpose === "registration"
        ? `Verify ${email || "your email address"} to finish creating your account.`
        : `Enter the 6-digit sign-in code sent to ${email || "your email address"}.`;
      qs("#loginOtpSubmit").textContent = purpose === "registration" ? "Verify email and create account" : "Verify and sign in";
      startResendCountdown(resendAfterSeconds);
      qs("#loginOtpForm").elements.code.focus();
    }
  }

  const requestedMode = new URLSearchParams(location.search).get("mode");
  setMode(requestedMode === "register" ? "register" : "login");
  const oauthError = new URLSearchParams(location.search).get("oauth_error");
  if (oauthError) qs("#loginError").textContent = oauthError;
  qs("#loginOtpForm").elements.code.addEventListener("input", event => {
    event.currentTarget.value = event.currentTarget.value.replace(/\D/g, "").slice(0, 6);
  });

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
      await window.JainiFirebaseAuthReady;
      if (window.JainiFirebaseEmailAuth) {
        const result = await window.JainiFirebaseEmailAuth.signIn(data.get("email"), data.get("password"));
        state.user = result.user;
        state.csrf = result.csrfToken;
        await render();
        showToast(`Welcome back, ${result.user.name}`);
        return;
      }
      const result = await api("/api/auth/login", {
        method:"POST",
        body:JSON.stringify({ email:data.get("email"), password:data.get("password"), intent:"customer" })
      });
      if (result.requiresOtp) {
        state.csrf = result.csrfToken;
        setOtpMode(true, result.email, result.purpose, result.resendAfterSeconds);
        return;
      }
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
      await window.JainiFirebaseAuthReady;
      if (window.JainiFirebaseEmailAuth) {
        const result = await window.JainiFirebaseEmailAuth.createAccount(
          data.get("name"),
          data.get("email"),
          data.get("password")
        );
        qs("#registerError").textContent = "";
        qs("#registerStatus").textContent = `Account created. Check ${result.email} for the verification link, then sign in.`;
        qs("#registerStatus").hidden = false;
        event.currentTarget.reset();
        return;
      }
      const result = await api("/api/auth/register", { method:"POST", body:JSON.stringify({ name:data.get("name"), email:data.get("email"), password:data.get("password") }) });
      if (result.requiresOtp) {
        state.csrf = result.csrfToken;
        setOtpMode(true, result.email, result.purpose, result.resendAfterSeconds);
        return;
      }
      state.user = result.user;
      state.csrf = result.csrfToken;
      await render();
      showToast(`Welcome, ${result.user.name}`);
    } catch (error) {
      qs("#registerError").textContent = error.message;
    }
  });
  qs("#loginOtpForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const result = await api("/api/auth/verify-email-otp", {
        method:"POST",
        body:JSON.stringify({ code:data.get("code") })
      });
      state.user = result.user;
      state.csrf = result.csrfToken;
      await render();
      showToast(result.registered ? `Email verified. Welcome, ${result.user.name}` : `Welcome back, ${result.user.name}`);
    } catch (error) {
      qs("#loginOtpError").textContent = error.message;
    }
  });
  qs("[data-resend-email-otp]").addEventListener("click", async () => {
    try {
      const result = await api("/api/auth/resend-email-otp", { method:"POST", body:JSON.stringify({}) });
      qs("#loginOtpError").textContent = "";
      startResendCountdown(result.resendAfterSeconds || 60);
      showToast("A new verification code was sent.");
    } catch (error) {
      qs("#loginOtpError").textContent = error.message;
    }
  });
  qs("[data-cancel-email-otp]").addEventListener("click", async () => {
    try {
      await api("/api/auth/cancel-email-otp", { method:"POST", body:JSON.stringify({}) });
      setMode("login");
      qs("#loginOtpError").textContent = "";
    } catch (error) {
      qs("#loginOtpError").textContent = error.message;
    }
  });
  qs("#forgotPasswordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await window.JainiFirebaseAuthReady;
      if (window.JainiFirebaseEmailAuth) {
        await window.JainiFirebaseEmailAuth.sendPasswordReset(data.get("email"));
        showToast("If that account exists, password reset instructions were sent.");
        setForgotMode(false);
        return;
      }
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
      try {
        await window.JainiFirebaseSignOut?.();
      } catch (error) {
        console.warn("Firebase sign-out failed.", error.message);
      }
      state.user = null;
      await render();
      showToast("Signed out");
    } catch (error) {
      showToast(error.message);
    }
  });
  await render();
  try {
    const pendingOtp = await api("/api/auth/pending-email-otp");
    if (pendingOtp.pending && !state.user) {
      setOtpMode(true, pendingOtp.email, pendingOtp.purpose, pendingOtp.resendAfterSeconds);
    }
  } catch (error) {
    qs("#loginOtpError").textContent = error.message;
  }
});
