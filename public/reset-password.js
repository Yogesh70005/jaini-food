"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const { api, showToast, qs } = window.BrewAndBite;
  const form = qs("#resetPasswordForm");
  const token = new URLSearchParams(location.search).get("token");

  if (!token) {
    qs("#resetPasswordError").textContent = "The reset link is invalid.";
    form.querySelector("button").disabled = true;
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(form);
    if (data.get("password") !== data.get("confirmPassword")) {
      qs("#resetPasswordError").textContent = "Passwords do not match.";
      return;
    }
    try {
      await api("/api/auth/reset-password", {
        method:"POST",
        body:JSON.stringify({ token, password:data.get("password") })
      });
      showToast("Password updated");
      setTimeout(() => location.href = "/account", 700);
    } catch (error) {
      qs("#resetPasswordError").textContent = error.message;
    }
  });
});
