"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const buttons = [...document.querySelectorAll("[data-firebase-google-login]")];
  if (!buttons.length) return;

  const fallbackLinks = [...document.querySelectorAll("[data-google-oauth-fallback]")];
  const githubLinks = [...document.querySelectorAll('[data-oauth-provider="github"]')];
  const providerStatus = [...document.querySelectorAll("[data-auth-provider-status]")];
  const configError = new Error("Firebase Google sign-in is unavailable.");
  let firebaseAuth;

  function showProviderStatus(message) {
    providerStatus.forEach(element => {
      element.textContent = message;
      element.hidden = !message;
    });
  }

  function showError(button, message) {
    const target = document.getElementById(button.dataset.errorTarget);
    if (target) target.textContent = message;
  }

  async function completeSignIn(user, intent) {
    const idToken = await user.getIdToken(true);
    const result = await window.BrewAndBite.api("/api/auth/firebase/google", {
      method:"POST",
      body:JSON.stringify({ idToken, intent })
    });

    if (intent === "customer" && result.user.role !== "customer") {
      throw new Error("Owner accounts must sign in from the admin page.");
    }

    window.BrewAndBite.state.user = result.user;
    window.BrewAndBite.state.csrf = result.csrfToken;
    location.replace(intent === "owner" ? "/admin" : "/account");
  }

  try {
    const [firebaseResponse, oauthResponse] = await Promise.all([
      fetch("/api/auth/firebase/config", { credentials:"same-origin" }),
      fetch("/api/auth/oauth/config", { credentials:"same-origin" })
    ]);
    if (!firebaseResponse.ok || !oauthResponse.ok) throw configError;
    const [data, oauthProviders] = await Promise.all([firebaseResponse.json(), oauthResponse.json()]);
    fallbackLinks.forEach(link => { link.hidden = !oauthProviders.google; });
    githubLinks.forEach(link => { link.hidden = !oauthProviders.github; });
    if (!data.enabled) {
      if (!oauthProviders.google && !oauthProviders.github) {
        showProviderStatus("Google sign-in is not configured yet. Use email and password for now.");
      }
      return;
    }
    if (!window.firebase?.initializeApp || !window.firebase?.auth) throw configError;

    if (!firebase.apps.length) firebase.initializeApp(data.config);
    firebaseAuth = firebase.auth();
    firebaseAuth.useDeviceLanguage();
    await firebaseAuth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
    window.JainiFirebaseSignOut = () => firebaseAuth.signOut();

    buttons.forEach(button => {
      button.hidden = false;
      button.addEventListener("click", async () => {
        button.disabled = true;
        showError(button, "");
        try {
          const provider = new firebase.auth.GoogleAuthProvider();
          provider.setCustomParameters({ prompt:"select_account" });
          const result = await firebaseAuth.signInWithPopup(provider);
          await completeSignIn(result.user, button.dataset.intent);
        } catch (error) {
          const fallbackAvailable = Boolean(oauthProviders.google);
          const message = error.code === "auth/popup-closed-by-user"
            ? "Google sign-in was closed before it finished."
            : error.code === "auth/popup-blocked"
              ? fallbackAvailable
                ? "Your browser blocked the sign-in popup. Use the alternate Google sign-in link."
                : "Your browser blocked the sign-in popup. Allow pop-ups and try again."
              : error.message || "Google sign-in could not be completed.";
          showError(button, message);
          if (error.code === "auth/popup-blocked" && fallbackAvailable) {
            fallbackLinks.forEach(link => { link.hidden = false; });
          }
          if (firebaseAuth.currentUser) await firebaseAuth.signOut();
        } finally {
          button.disabled = false;
        }
      });
    });
    fallbackLinks.forEach(link => { link.hidden = true; });
  } catch (error) {
    console.error("Firebase Google sign-in initialization failed.", error.message);
    if (!fallbackLinks.some(link => !link.hidden)) {
      showProviderStatus("Google sign-in could not be initialized. Use email and password for now.");
    }
  }
});
