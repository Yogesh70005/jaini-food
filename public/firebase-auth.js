"use strict";

window.JainiFirebaseAuthReady = new Promise(resolve => document.addEventListener("DOMContentLoaded", async () => {
  const buttons = [...document.querySelectorAll("[data-firebase-google-login]")];
  const fallbackLinks = [...document.querySelectorAll("[data-google-oauth-fallback]")];
  const githubLinks = [...document.querySelectorAll('[data-oauth-provider="github"]')];
  const providerStatus = [...document.querySelectorAll("[data-auth-provider-status]")];
  const configError = new Error("Firebase Google sign-in is unavailable.");
  let firebaseAuth;
  const unavailable = { enabled:false };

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

  function firebaseError(error) {
    const messages = {
      "auth/email-already-in-use":"An account with this email already exists. Sign in instead.",
      "auth/invalid-email":"Enter a valid email address.",
      "auth/invalid-credential":"Email or password is incorrect.",
      "auth/user-not-found":"No account was found. Create an account first.",
      "auth/wrong-password":"Email or password is incorrect.",
      "auth/weak-password":"Choose a password with at least 8 characters.",
      "auth/too-many-requests":"Too many attempts. Please wait and try again.",
      "auth/operation-not-allowed":"Email and password sign-in is not enabled for this app.",
      "auth/network-request-failed":"Network error. Check your connection and try again."
    };
    return messages[error.code] || error.message || "Firebase authentication failed. Please try again.";
  }

  async function exchangeSession(user, intent, name) {
    const idToken = await user.getIdToken(true);
    const result = await window.BrewAndBite.api("/api/auth/firebase/session", {
      method:"POST",
      body:JSON.stringify({ idToken, intent, name:name || user.displayName || undefined })
    });

    if (intent === "customer" && result.user.role !== "customer") {
      throw new Error("Owner accounts must sign in from the admin page.");
    }

    window.BrewAndBite.state.user = result.user;
    window.BrewAndBite.state.csrf = result.csrfToken;
    return result;
  }

  async function completeSignIn(user, intent) {
    await exchangeSession(user, intent);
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
        showProviderStatus("Secure email verification is not configured yet. Please try again later.");
      }
      resolve(unavailable);
      return;
    }
    if (!window.firebase?.initializeApp || !window.firebase?.auth) throw configError;

    if (!firebase.apps.length) firebase.initializeApp(data.config);
    firebaseAuth = firebase.auth();
    firebaseAuth.useDeviceLanguage();
    await firebaseAuth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
    window.JainiFirebaseSignOut = () => firebaseAuth.signOut();

    window.JainiFirebaseEmailAuth = {
      async signIn(email, password) {
        let credential;
        try {
          credential = await firebaseAuth.signInWithEmailAndPassword(email, password);
          if (!credential.user.emailVerified) {
            await credential.user.sendEmailVerification();
            await firebaseAuth.signOut();
            throw new Error("Verify your email using the link we just sent, then sign in again.");
          }
          return await exchangeSession(credential.user, "customer");
        } catch (error) {
          if (firebaseAuth.currentUser) await firebaseAuth.signOut();
          throw new Error(firebaseError(error));
        }
      },
      async createAccount(name, email, password) {
        let credential;
        try {
          credential = await firebaseAuth.createUserWithEmailAndPassword(email, password);
          await credential.user.updateProfile({ displayName:name });
          await credential.user.sendEmailVerification();
          return { requiresEmailVerification:true, email:credential.user.email };
        } catch (error) {
          throw new Error(firebaseError(error));
        } finally {
          if (firebaseAuth.currentUser) await firebaseAuth.signOut();
        }
      },
      async sendPasswordReset(email) {
        try {
          await firebaseAuth.sendPasswordResetEmail(email);
        } catch (error) {
          if (error.code !== "auth/user-not-found") throw new Error(firebaseError(error));
        }
      }
    };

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
    resolve({ enabled:true });
  } catch (error) {
    console.error("Firebase Google sign-in initialization failed.", error.message);
    if (!fallbackLinks.some(link => !link.hidden)) {
      showProviderStatus("Secure sign-in could not be initialized. Please try again later.");
    }
    resolve(unavailable);
  }
}));
