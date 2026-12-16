"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "..", "public", "firebase-auth.js"), "utf8");

async function triggerBlockedGooglePopup(googleOAuthConfigured) {
  let initialize;
  let click;
  const errorTarget = { textContent:"" };
  const fallbackLink = { hidden:true };
  const button = {
    hidden:true,
    disabled:false,
    dataset:{ intent:"customer", errorTarget:"loginError" },
    addEventListener(event, handler) {
      if (event === "click") click = handler;
    }
  };
  const auth = {
    currentUser:null,
    useDeviceLanguage() {},
    async setPersistence() {},
    async signInWithPopup() {
      const error = new Error("Popup blocked");
      error.code = "auth/popup-blocked";
      throw error;
    },
    async signOut() {}
  };
  const authFactory = Object.assign(() => auth, {
    Auth:{ Persistence:{ LOCAL:"local" } },
    GoogleAuthProvider:class {
      setCustomParameters() {}
    }
  });
  const firebase = {
    apps:[],
    initializeApp() {
      this.apps.push({});
    },
    auth:authFactory
  };
  const document = {
    addEventListener(event, handler) {
      if (event === "DOMContentLoaded") initialize = handler;
    },
    querySelectorAll(selector) {
      if (selector === "[data-firebase-google-login]") return [button];
      if (selector === "[data-google-oauth-fallback]") return [fallbackLink];
      return [];
    },
    getElementById() {
      return errorTarget;
    }
  };
  const window = {
    firebase,
    BrewAndBite:{ api:async () => ({}) },
    location:{ replace() {} }
  };

  vm.runInNewContext(script, {
    document,
    window,
    firebase,
    fetch:async url => ({
      ok:true,
      async json() {
        return url.endsWith("/api/auth/firebase/config")
          ? { enabled:true, config:{} }
          : { google:googleOAuthConfigured, github:false };
      }
    }),
    console
  });

  await initialize();
  await click();
  return { errorTarget, fallbackLink };
}

test("blocked Firebase popup does not expose an unconfigured OAuth fallback", async () => {
  const { errorTarget, fallbackLink } = await triggerBlockedGooglePopup(false);

  assert.equal(fallbackLink.hidden, true);
  assert.match(errorTarget.textContent, /Allow pop-ups and try again/);
  assert.doesNotMatch(errorTarget.textContent, /alternate Google sign-in link/);
});

test("blocked Firebase popup exposes a configured OAuth fallback", async () => {
  const { errorTarget, fallbackLink } = await triggerBlockedGooglePopup(true);

  assert.equal(fallbackLink.hidden, false);
  assert.match(errorTarget.textContent, /alternate Google sign-in link/);
});
