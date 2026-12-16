import { env } from "cloudflare:workers";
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

for (const key of workerEnvironmentKeys) {
  if (typeof env[key] === "string") process.env[key] = env[key];
}

if (!env.APP_ORIGIN || !env.SESSION_SECRET || !env.OWNER_EMAIL || !env.OWNER_PASSWORD) {
  throw new Error("APP_ORIGIN, SESSION_SECRET, OWNER_EMAIL and OWNER_PASSWORD must be configured as Worker secrets or variables.");
}

const hyperdrive = env.MYSQL_URL ? null : env.HYPERDRIVE;
if (!hyperdrive && !env.MYSQL_URL) {
  throw new Error("Bind a Hyperdrive MySQL database or set MYSQL_URL for local development.");
}

const app = await server.createApp({
  production: env.NODE_ENV === "production",
  dialect: "mysql",
  mysql: hyperdrive
    ? {
      host: hyperdrive.host,
      port: hyperdrive.port,
      database: hyperdrive.database,
      user: hyperdrive.user,
      password: hyperdrive.password,
      disableEval: true
    }
    : { url: env.MYSQL_URL },
  skipDatabaseSetup: true,
  assets: env.ASSETS,
  uploadBucket: env.UPLOADS,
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

export default httpServerHandler({ port: 3000 });
