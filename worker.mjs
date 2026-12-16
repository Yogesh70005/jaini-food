import { httpServerHandler } from "cloudflare:node";
import server from "./server.js";

const workerEnvironmentKeys = [
  "NODE_ENV",
  "APP_ORIGIN",
  "SESSION_SECRET",
  "OWNER_EMAIL",
  "OWNER_PASSWORD",
  "FIREBASE_API_KEY",
  "FIREBASE_AUTH_DOMAIN",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_STORAGE_BUCKET",
  "FIREBASE_MESSAGING_SENDER_ID",
  "FIREBASE_APP_ID",
  "FIREBASE_CLIENT_EMAIL",
  "FIREBASE_PRIVATE_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GMAIL_USER",
  "GMAIL_APP_PASSWORD",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_USER",
  "SMTP_PASS",
  "MAIL_FROM",
  "EMAIL_OTP_REQUIRED",
  "ANDROID_ASSET_LINKS_SHA256_FINGERPRINT"
];

async function initializeHandler(env) {
  for (const key of workerEnvironmentKeys) {
    if (typeof env[key] === "string") process.env[key] = env[key];
  }

  if (!env.APP_ORIGIN || !env.SESSION_SECRET || !env.OWNER_EMAIL || !env.OWNER_PASSWORD) {
    throw new Error("APP_ORIGIN, SESSION_SECRET, OWNER_EMAIL and OWNER_PASSWORD must be configured as Worker secrets or variables.");
  }
  if (!env.DB) {
    throw new Error("Bind a Cloudflare D1 database using the DB binding.");
  }

  const app = await server.createApp({
    production: env.NODE_ENV === "production",
    dialect: "d1",
    d1: env.DB,
    skipDatabaseSetup: true,
    assets: env.ASSETS,
    uploadBucket: env.UPLOADS,
    disableLocalUploads: true,
    origin: env.APP_ORIGIN,
    sessionSecret: env.SESSION_SECRET,
    ownerEmail: env.OWNER_EMAIL,
    ownerPassword: env.OWNER_PASSWORD,
    firebaseAppName: "jaini-food-worker",
    firebaseWebConfig: {
      apiKey: env.FIREBASE_API_KEY,
      authDomain: env.FIREBASE_AUTH_DOMAIN,
      projectId: env.FIREBASE_PROJECT_ID,
      storageBucket: env.FIREBASE_STORAGE_BUCKET,
      messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID,
      appId: env.FIREBASE_APP_ID
    }
  });
  app.listen(3000);
  return httpServerHandler({ port: 3000 });
}

let handlerPromise;

export default {
  async fetch(request, env, ctx) {
    if (!handlerPromise) handlerPromise = initializeHandler(env);
    const pending = handlerPromise;
    try {
      const handler = await pending;
      if (typeof handler === "function") return handler(request, env, ctx);
      if (typeof handler.fetch === "function") return handler.fetch(request, env, ctx);
      throw new Error("Cloudflare Node HTTP handler did not provide a fetch handler.");
    } catch (error) {
      if (handlerPromise === pending) handlerPromise = null;
      throw error;
    }
  }
};
