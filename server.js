"use strict";

require("dotenv").config();

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const DatabaseSessionStore = require("./session-store");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const cors = require("cors");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const nodemailer = require("nodemailer");
const { z } = require("zod");
const { initializeDatabase } = require("./db");
const { cert: firebaseAdminCert, initializeApp: initializeFirebaseAdminApp } = require("firebase-admin/app");
const { getAuth: getFirebaseAdminAuth } = require("firebase-admin/auth");

const PROJECT_DIR = typeof __dirname === "string" ? __dirname : ".";
const PUBLIC_DIR = path.join(PROJECT_DIR, "public");
const UPLOAD_DIR = path.join(PROJECT_DIR, "uploads");
const DEFAULT_FIREBASE_WEB_CONFIG = Object.freeze({
  apiKey:"AIzaSyA1uI1VS96ZYSd3wLPiEhuP75H2M65WWmk",
  authDomain:"jaini-food-234f7.firebaseapp.com",
  projectId:"jaini-food-234f7",
  storageBucket:"jaini-food-234f7.firebasestorage.app",
  messagingSenderId:"734425742358",
  appId:"1:734425742358:web:a7118945cd45cc1d7fc937"
});

async function createApp(options = {}) {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || (production ? null : crypto.randomBytes(32).toString("hex"));
  const ownerEmail = options.ownerEmail || process.env.OWNER_EMAIL;
  const ownerPassword = options.ownerPassword || process.env.OWNER_PASSWORD;

  if (!sessionSecret) throw new Error("SESSION_SECRET is required in production.");
  if (!ownerEmail || !ownerPassword) throw new Error("OWNER_EMAIL and OWNER_PASSWORD are required.");

  if (!options.uploadBucket && !options.disableLocalUploads) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const databaseDialect = String(options.databaseDialect || options.dialect || process.env.DB_DIALECT || "postgres").toLowerCase();
  const databaseConnectionOptions = databaseDialect === "mysql"
    ? {
      ...(options.mysql || {}),
      url: options.url || options.mysql?.url || process.env.MYSQL_URL,
      host: options.host || options.mysql?.host || process.env.MYSQLHOST || process.env.MYSQL_HOST,
      port: options.port || options.mysql?.port || process.env.MYSQLPORT || process.env.MYSQL_PORT,
      database: options.database || options.mysql?.database || process.env.MYSQLDATABASE || process.env.MYSQL_DATABASE,
      user: options.user || options.mysql?.user || process.env.MYSQLUSER || process.env.MYSQL_USER,
      password: options.password ?? options.mysql?.password ?? process.env.MYSQLPASSWORD ?? process.env.MYSQL_PASSWORD,
      ssl: options.ssl ?? options.mysql?.ssl
    }
    : databaseDialect === "d1"
      ? { d1:options.d1 }
      : {
      ...(options.postgres || {}),
      host: options.host || options.postgres?.host || process.env.PGHOST || "localhost",
      port: options.port || options.postgres?.port || process.env.PGPORT || 5432,
      database: options.database || options.postgres?.database || process.env.PGDATABASE || "jaini_food",
      user: options.user || options.postgres?.user || process.env.PGUSER || "postgres",
      password: options.password || options.postgres?.password || process.env.PGPASSWORD,
      ssl: options.ssl ?? options.postgres?.ssl ?? String(process.env.PGSSL || "false").toLowerCase() === "true"
    };
  const db = await initializeDatabase({
    ...databaseConnectionOptions,
    dialect: databaseDialect,
    skipSchemaInitialization: options.skipDatabaseSetup,
    ownerEmail,
    ownerPassword
    });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", production ? 1 : false);
  app.locals.db = db;

  const appOrigin = options.origin || process.env.APP_ORIGIN || "http://localhost:3000";
  const appBaseOrigin = appOrigin.split(",")[0].trim();
  const allowedOrigins = new Set(appOrigin.split(",").map(value => value.trim()).filter(Boolean));
  const environmentFirebaseWebConfig = {
    apiKey:process.env.FIREBASE_API_KEY,
    authDomain:process.env.FIREBASE_AUTH_DOMAIN,
    projectId:process.env.FIREBASE_PROJECT_ID,
    storageBucket:process.env.FIREBASE_STORAGE_BUCKET,
    messagingSenderId:process.env.FIREBASE_MESSAGING_SENDER_ID,
    appId:process.env.FIREBASE_APP_ID
  };
  const hasEnvironmentFirebaseWebConfig = Object.values(environmentFirebaseWebConfig)
    .some(value => typeof value === "string" && value.trim());
  const firebaseWebConfig = options.firebaseWebConfig
    || (hasEnvironmentFirebaseWebConfig ? environmentFirebaseWebConfig : DEFAULT_FIREBASE_WEB_CONFIG);
  const firebaseWebConfigured = ["apiKey", "authDomain", "projectId", "appId"]
    .every(key => typeof firebaseWebConfig[key] === "string" && firebaseWebConfig[key].trim());
  const firebaseClientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const firebasePrivateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const firebaseAdminConfigured = Boolean(firebaseWebConfig.projectId && firebaseClientEmail && firebasePrivateKey);
  let firebaseAuthVerifier = options.firebaseAuthVerifier || null;
  const canVerifyFirebaseTokens = firebaseAdminConfigured || firebaseWebConfigured;
  if (!firebaseAuthVerifier && canVerifyFirebaseTokens) {
    if (firebaseAdminConfigured) {
      const firebaseApp = initializeFirebaseAdminApp({
        credential:firebaseAdminCert({
          projectId:firebaseWebConfig.projectId,
          clientEmail:firebaseClientEmail,
          privateKey:firebasePrivateKey
        }),
        projectId:firebaseWebConfig.projectId
      }, options.firebaseAppName || `jaini-food-${crypto.randomBytes(8).toString("hex")}`);
      firebaseAuthVerifier = getFirebaseAdminAuth(firebaseApp);
    } else {
      firebaseAuthVerifier = {
        async verifyIdToken(idToken, checkRevoked) {
          const response = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseWebConfig.apiKey)}`,
            {
              method:"POST",
              headers:{ "Content-Type":"application/json" },
              body:JSON.stringify({ idToken }),
              signal:AbortSignal.timeout(10000)
            }
          );
          if (!response.ok) {
            const error = new Error("Firebase rejected the ID token.");
            error.code = "auth/invalid-id-token";
            throw error;
          }

          const result = await response.json();
          const account = result.users?.[0];
          const tokenParts = idToken.split(".");
          if (!account || tokenParts.length !== 3) {
            const error = new Error("Firebase returned no matching account.");
            error.code = "auth/invalid-id-token";
            throw error;
          }

          let claims;
          try {
            claims = JSON.parse(Buffer.from(tokenParts[1], "base64url").toString("utf8"));
          } catch {
            const error = new Error("Firebase returned an invalid ID token.");
            error.code = "auth/invalid-id-token";
            throw error;
          }

          const now = Math.floor(Date.now() / 1000);
          const provider = claims.firebase?.sign_in_provider;
          const identityProvider = account.providerUserInfo?.some(identity => identity.providerId === provider);
          if (claims.aud !== firebaseWebConfig.projectId
            || claims.iss !== `https://securetoken.google.com/${firebaseWebConfig.projectId}`
            || claims.sub !== account.localId
            || claims.email?.toLowerCase() !== account.email?.toLowerCase()
            || !Number.isFinite(claims.exp)
            || claims.exp <= now
            || !Number.isFinite(claims.iat)
            || claims.iat > now + 60
            || !Number.isFinite(claims.auth_time)
            || claims.auth_time > now + 60
            || account.disabled
            || account.emailVerified !== true
            || !["google.com", "password"].includes(provider)
            || !identityProvider
            || (checkRevoked && Number(account.validSince) > claims.auth_time)) {
            const error = new Error("Firebase ID token validation failed.");
            error.code = "auth/invalid-id-token";
            throw error;
          }

          return {
            ...claims,
            uid:account.localId,
            email:account.email,
            email_verified:account.emailVerified
          };
        }
      };
    }
  }
  const firebaseRevocationCheckEnabled = Boolean(firebaseAuthVerifier);
  const firebaseAuthEnabled = firebaseWebConfigured && Boolean(firebaseAuthVerifier)
    && (!production || firebaseRevocationCheckEnabled);
  if (firebaseWebConfigured !== Boolean(firebaseAuthVerifier)
    || ((firebaseClientEmail || firebasePrivateKey) && !firebaseAdminConfigured)) {
    console.error("Firebase authentication is disabled because its configuration is incomplete.");
  }
  if (firebaseAuthEnabled && !firebaseRevocationCheckEnabled) {
    console.warn("Firebase token revocation checks are disabled outside production; configure the Admin service account for production.");
  }
  const mailUser = process.env.GMAIL_USER || process.env.SMTP_USER;
  const mailPassword = process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS;
  const smtpHost = process.env.SMTP_HOST || "smtp.gmail.com";
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const smtpSecure = String(process.env.SMTP_SECURE || "false").toLowerCase() === "true";
  const smtpConfigured = Boolean(options.deliverEmail || (mailUser && mailPassword));
  const assetLinkFingerprints = String(
    options.androidAssetLinksFingerprints ?? process.env.ANDROID_ASSET_LINKS_SHA256_FINGERPRINT ?? ""
  ).split(",").map(value => value.trim().toUpperCase()).filter(Boolean);
  if (assetLinkFingerprints.some(value => !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value))) {
    throw new Error("ANDROID_ASSET_LINKS_SHA256_FINGERPRINT must contain colon-separated SHA-256 certificate fingerprints.");
  }
  const otpResendCooldownSeconds = options.otpResendCooldownSeconds ?? 60;
  const emailOtpRequired = options.emailOtpRequired ?? (
    String(process.env.EMAIL_OTP_REQUIRED || "true").toLowerCase() === "true"
  );

  app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://www.gstatic.com", "https://apis.google.com"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        connectSrc: [
          "'self'",
          "https://identitytoolkit.googleapis.com",
          "https://securetoken.googleapis.com",
          "https://www.googleapis.com"
        ],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameSrc: ["'self'", "https://*.firebaseapp.com", "https://accounts.google.com"],
        baseUri: ["'self'"],
        formAction: ["'self'"]
      }
    }
  }));

  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) callback(null, true);
      else callback(new Error("Origin not allowed"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token", "Idempotency-Key"]
  }));

  app.use(express.json({ limit: "10kb" }));
  app.use(express.urlencoded({ extended: false, limit: "10kb" }));

  const store = new DatabaseSessionStore(db);
  app.use(session({
    name: "jaini-food.sid",
    secret: sessionSecret,
    store,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: production,
      sameSite: "lax",
      maxAge: 1000 * 60 * 60 * 8
    }
  }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Please try again later." }
  });
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Please slow down." }
  });
  app.use("/api", apiLimiter);

  function requireCsrf(req, res, next) {
    if (!["POST", "PUT", "DELETE"].includes(req.method)) return next();
    const token = req.get("X-CSRF-Token");
    if (!token || !req.session.csrfToken || token !== req.session.csrfToken) {
      return res.status(403).json({ error: "Invalid CSRF token." });
    }
    next();
  }

  function verifyOrigin(req, res, next) {
    const origin = req.get("Origin");
    if (origin && !allowedOrigins.has(origin)) return res.status(403).json({ error: "Origin not allowed." });
    next();
  }

  async function requireAuth(req, res, next) {
    try {
      if (!req.session.userId) return res.status(401).json({ error: "Authentication required." });
      const user = await db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(req.session.userId);
      if (!user) {
        req.session.destroy(() => {});
        return res.status(401).json({ error: "Session is no longer valid." });
      }
      req.user = user;
      next();
    } catch (error) {
      next(error);
    }
  }

  function requireOwner(req, res, next) {
    if (!req.user || req.user.role !== "owner") return res.status(403).json({ error: "Owner access required." });
    next();
  }

  function emailLayout(title, content) {
    return `<!doctype html><html lang="en"><body style="margin:0;background:#f4f0e8;color:#24342d;font-family:Arial,sans-serif">
      <div style="max-width:560px;margin:32px auto;padding:32px;background:#fff">
        <p style="margin:0 0 24px;color:#8b6a42;font-size:12px;letter-spacing:2px;text-transform:uppercase">Jaini Food · Nimbahera</p>
        <h1 style="margin:0 0 20px;font-family:Georgia,serif;font-size:30px;font-weight:400">${title}</h1>
        <div style="font-size:16px;line-height:1.6">${content}</div>
        <p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #e8e2d8;color:#6b716c;font-size:12px">If you did not request this, you can safely ignore this email.</p>
      </div>
    </body></html>`;
  }

  async function sendEmail(message) {
    if (typeof options.deliverEmail === "function") return options.deliverEmail(message);
    const transporter = nodemailer.createTransport({
      host:smtpHost,
      port:smtpPort,
      secure:smtpSecure,
      auth:{ user:mailUser, pass:mailPassword }
    });
    return transporter.sendMail(message);
  }

  function mailFrom() {
    return process.env.MAIL_FROM || `Jaini Food <${mailUser}>`;
  }

  function createOtpEmail(code, purpose) {
    const title = purpose === "registration" ? "Verify your email" : "Your sign-in code";
    const subject = purpose === "registration" ? "Verify your Jaini Food account" : "Your Jaini Food sign-in code";
    const text = `Your Jaini Food verification code is ${code}. It expires in 5 minutes. If you did not request this, ignore this email.`;
    const html = emailLayout(title, `
      <p>Use this one-time code to ${purpose === "registration" ? "verify your email and finish creating your account" : "finish signing in"}:</p>
      <p style="margin:24px 0;padding:16px;background:#f4f0e8;text-align:center;font-size:30px;letter-spacing:8px;font-weight:bold">${code}</p>
      <p>This code expires in 5 minutes and can be used once. Never share it with anyone.</p>
    `);
    return { subject, text, html };
  }

  function otpCodeHash(code) {
    return crypto.createHmac("sha256", sessionSecret).update(code).digest("hex");
  }

  async function sendOtpEmail(email, code, purpose) {
    const content = createOtpEmail(code, purpose);
    await sendEmail({ from:mailFrom(), to:email, ...content });
  }

  async function getOtpRetryAfterD1(email) {
    const cooldown = await db.prepare(`
      SELECT MAX(0, CAST(strftime('%s', last_sent_at) + ? - strftime('%s', 'now') AS INTEGER)) AS retry_after_seconds
      FROM email_otp_rate_limits WHERE email=?
    `).get(otpResendCooldownSeconds, email);
    return Number(cooldown?.retry_after_seconds || 0);
  }

  async function issueEmailOtp({ purpose, userId = null, email, name = null, passwordHash = null, pendingRole = "customer" }) {
    if (!smtpConfigured) {
      const error = new Error("Email verification is not configured.");
      error.status = 503;
      throw error;
    }

    const challengeId = crypto.randomBytes(24).toString("hex");
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const codeHash = otpCodeHash(code);
    let ratePermitToken;
    let created;
    if (db.dialect === "d1") {
      ratePermitToken = crypto.randomBytes(24).toString("hex");
      const results = await db.batch([
        {
          sql:`
            INSERT INTO email_otp_rate_limits(email, last_sent_at, permit_token)
            VALUES (?, CURRENT_TIMESTAMP, ?)
            ON CONFLICT(email) DO UPDATE SET
              last_sent_at=CURRENT_TIMESTAMP,
              permit_token=excluded.permit_token
            WHERE email_otp_rate_limits.last_sent_at <= datetime('now', ?)
            RETURNING permit_token
          `,
          params:[email, ratePermitToken, `-${otpResendCooldownSeconds} seconds`]
        },
        {
          sql:`
            DELETE FROM email_otp_challenges
            WHERE email=? AND purpose=? AND used_at IS NULL
              AND EXISTS (
                SELECT 1 FROM email_otp_rate_limits
                WHERE email=? AND permit_token=?
              )
          `,
          params:[email, purpose, email, ratePermitToken]
        },
        {
          sql:"DELETE FROM email_otp_challenges WHERE expires_at < datetime('now', '-1 day')"
        },
        {
          sql:`
            INSERT INTO email_otp_challenges(
              id, purpose, pending_role, user_id, email, pending_name, pending_password_hash, code_hash, expires_at, last_sent_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+5 minutes'), CURRENT_TIMESTAMP
            WHERE EXISTS (
              SELECT 1 FROM email_otp_rate_limits
              WHERE email=? AND permit_token=?
            )
          `,
          params:[
            challengeId, purpose, pendingRole, userId, email, name, passwordHash, codeHash,
            email, ratePermitToken
          ]
        }
      ]);
      if (results[3].changes) {
        created = { id:challengeId };
      } else {
        created = { retryAfterSeconds:await getOtpRetryAfterD1(email) };
      }
    } else {
      created = await db.transaction(async tx => {
        if (tx.dialect === "mysql") await tx.lockOtpEmail(email);
        else await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(email);
        const latest = await tx.prepare(`
          SELECT last_sent_at
          FROM email_otp_challenges
          WHERE email=? AND used_at IS NULL AND expires_at>NOW() AND attempts<5
          ORDER BY last_sent_at DESC
          LIMIT 1
        `).get(email);
        if (latest) {
          const seconds = Math.floor((Date.now() - new Date(latest.last_sent_at).getTime()) / 1000);
          if (seconds < otpResendCooldownSeconds) {
            return { retryAfterSeconds:otpResendCooldownSeconds - Math.max(0, seconds) };
          }
        }
        await tx.prepare("DELETE FROM email_otp_challenges WHERE email=? AND purpose=? AND used_at IS NULL").run(email, purpose);
        await tx.prepare("DELETE FROM email_otp_challenges WHERE expires_at < NOW() - INTERVAL '1 day'").run();
        await tx.prepare(`
          INSERT INTO email_otp_challenges(
            id, purpose, pending_role, user_id, email, pending_name, pending_password_hash, code_hash, expires_at, last_sent_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW() + INTERVAL '5 minutes', NOW())
        `).run(challengeId, purpose, pendingRole, userId, email, name, passwordHash, codeHash);
        return { id:challengeId };
      });
    }
    if (created.retryAfterSeconds) return created;

    try {
      await sendOtpEmail(email, code, purpose);
    } catch (error) {
      if (db.dialect === "d1") {
        await db.batch([
          { sql:"UPDATE email_otp_challenges SET used_at=CURRENT_TIMESTAMP WHERE id=?", params:[challengeId] },
          {
            sql:"DELETE FROM email_otp_rate_limits WHERE email=? AND permit_token=?",
            params:[email, ratePermitToken]
          }
        ]);
      } else {
        await db.prepare("UPDATE email_otp_challenges SET used_at=NOW() WHERE id=?").run(challengeId);
      }
      throw error;
    }
    return created;
  }

  function regenerateSession(req, configure) {
    return new Promise((resolve, reject) => {
      req.session.regenerate(error => {
        if (error) return reject(error);
        configure(req.session);
        resolve();
      });
    });
  }

  async function beginOtpSession(req, challengeId) {
    let csrfToken;
    await regenerateSession(req, session => {
      session.emailOtpChallengeId = challengeId;
      session.csrfToken = crypto.randomBytes(32).toString("hex");
      csrfToken = session.csrfToken;
    });
    return csrfToken;
  }

  async function establishUserSession(req, user) {
    let csrfToken;
    await regenerateSession(req, session => {
      session.userId = user.id;
      session.csrfToken = crypto.randomBytes(32).toString("hex");
      csrfToken = session.csrfToken;
    });
    return csrfToken;
  }

  app.use("/api", verifyOrigin, requireCsrf);

  app.get("/api/csrf-token", (req, res) => {
    if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    res.json({ token: req.session.csrfToken });
  });

  app.post("/api/auth/register", authLimiter, async (req, res, next) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(60),
        email: z.string().trim().email().max(120).transform(value => value.toLowerCase()),
        password: z.string().min(8).max(72)
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid registration details." });
      if (emailOtpRequired && !smtpConfigured) {
        return res.status(503).json({ error: "Email verification is not configured. Please contact the cafe owner." });
      }
      const existing = await db.prepare("SELECT id FROM users WHERE email = ?").get(parsed.data.email);
      if (existing) return res.status(409).json({ error: "An account with this email already exists." });
      if (emailOtpRequired) {
        const passwordHash = bcrypt.hashSync(parsed.data.password, 12);
        let challenge;
        try {
          challenge = await issueEmailOtp({
            purpose:"registration",
            email:parsed.data.email,
            name:parsed.data.name,
            passwordHash
          });
        } catch (error) {
          console.error("Registration verification email failed.", error?.code || "unknown error");
          return res.status(error.status || 503).json({ error: "Unable to send a verification code right now. Please try again later." });
        }
        if (challenge.retryAfterSeconds) {
          return res.status(429).json({
            error:"Please wait before requesting another verification code.",
            retryAfterSeconds:challenge.retryAfterSeconds
          });
        }
        const csrfToken = await beginOtpSession(req, challenge.id);
        return res.status(202).json({
          requiresOtp:true,
          purpose:"registration",
          email:parsed.data.email,
          resendAfterSeconds:otpResendCooldownSeconds,
          csrfToken
        });
      }
      const user = await db.prepare(`
        INSERT INTO users(name, email, password_hash, role)
        VALUES (?, ?, ?, 'customer') RETURNING id, name, email, role
      `).get(parsed.data.name, parsed.data.email, bcrypt.hashSync(parsed.data.password, 12));
      const csrfToken = await establishUserSession(req, user);
      res.status(201).json({
        user,
        csrfToken
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/admin-register", authLimiter, requireAuth, requireOwner, async (req, res, next) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(60),
        email: z.string().trim().email().max(120).transform(value => value.toLowerCase()),
        password: z.string().min(8).max(72)
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid admin registration details." });
      const existing = await db.prepare("SELECT id FROM users WHERE email = ?").get(parsed.data.email);
      if (existing) return res.status(409).json({ error: "An account with this email already exists." });
      if (emailOtpRequired) {
        if (!smtpConfigured) {
          return res.status(503).json({ error:"Email verification is not configured. Please contact the cafe owner." });
        }
        const passwordHash = bcrypt.hashSync(parsed.data.password, 12);
        let challenge;
        try {
          challenge = await issueEmailOtp({
            purpose:"registration",
            pendingRole:"owner",
            email:parsed.data.email,
            name:parsed.data.name,
            passwordHash
          });
        } catch (error) {
          console.error("Admin registration verification email failed.", error?.code || "unknown error");
          return res.status(503).json({ error:"Unable to send a verification code right now. Please try again later." });
        }
        if (challenge.retryAfterSeconds) {
          return res.status(429).json({
            error:"Please wait before requesting another verification code.",
            retryAfterSeconds:challenge.retryAfterSeconds
          });
        }
        req.session.emailOtpChallengeId = challenge.id;
        req.session.adminRegistrationOwnerId = req.user.id;
        return res.status(202).json({
          requiresOtp:true,
          purpose:"registration",
          email:parsed.data.email,
          resendAfterSeconds:otpResendCooldownSeconds
        });
      }
      const result = await db.prepare(`
        INSERT INTO users(name, email, password_hash, role)
        VALUES (?, ?, ?, 'owner') RETURNING id
      `).run(parsed.data.name, parsed.data.email, bcrypt.hashSync(parsed.data.password, 12));
      res.status(201).json({
        user: { id: Number(result.lastInsertRowid), name: parsed.data.name, email: parsed.data.email, role: "owner" }
      });
    } catch (error) {
      next(error);
    }
  });

  function oauthConfig(provider) {
    if (provider === "google") {
      return {
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scope: "openid email profile"
      };
    }
    if (provider === "github") {
      return {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
        authUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
        scope: "read:user user:email"
      };
    }
    return null;
  }

  app.get("/api/auth/oauth/config", (req, res) => {
    const google = oauthConfig("google");
    const github = oauthConfig("github");
    res.set("Cache-Control", "no-store");
    res.json({
      google: Boolean(google?.clientId && google.clientSecret),
      github: Boolean(github?.clientId && github.clientSecret)
    });
  });

  let googleKeys = null;
  let googleKeysExpiresAt = 0;

  async function googleSigningKey(keyId) {
    if (!googleKeys || Date.now() >= googleKeysExpiresAt) {
      const response = await fetch("https://www.googleapis.com/oauth2/v3/certs", { signal:AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Unable to verify Google identity.");
      const data = await response.json();
      googleKeys = data.keys;
      const cacheControl = response.headers.get("cache-control") || "";
      const maxAge = Number(cacheControl.match(/max-age=(\d+)/i)?.[1] || 3600);
      googleKeysExpiresAt = Date.now() + maxAge * 1000;
    }
    return googleKeys.find(key => key.kid === keyId);
  }

  async function googleProfile(idToken, clientId, nonce) {
    const parts = idToken.split(".");
    if (parts.length !== 3) throw new Error("Google returned an invalid identity token.");
    let header;
    let claims;
    try {
      header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    } catch {
      throw new Error("Google returned an invalid identity token.");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") {
      throw new Error("Google returned an unsupported identity token.");
    }
    const jwk = await googleSigningKey(header.kid);
    if (!jwk) throw new Error("Unable to verify Google identity.");
    const publicKey = crypto.createPublicKey({ key:jwk, format:"jwk" });
    const signedContent = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], "base64url");
    if (!crypto.verify("RSA-SHA256", signedContent, publicKey, signature)) {
      throw new Error("Google identity signature is invalid.");
    }
    const now = Math.floor(Date.now() / 1000);
    const audienceMatches = claims.aud === clientId || (Array.isArray(claims.aud) && claims.aud.includes(clientId));
    if (!["accounts.google.com", "https://accounts.google.com"].includes(claims.iss)
      || !audienceMatches
      || (claims.azp && claims.azp !== clientId)
      || !Number.isFinite(claims.exp)
      || claims.exp <= now
      || !Number.isFinite(claims.iat)
      || claims.iat > now + 60
      || claims.nonce !== nonce
      || claims.email_verified !== true
      || !claims.sub
      || !claims.email) {
      throw new Error("Google account verification failed.");
    }
    return {
      providerId:String(claims.sub),
      email:claims.email.toLowerCase(),
      emailVerified:true,
      name:claims.name || claims.given_name || "Jaini Food User"
    };
  }

  async function githubProfile(accessToken) {
    const headers = {
      Authorization:`Bearer ${accessToken}`,
      Accept:"application/vnd.github+json",
      "User-Agent":"Jaini-Food-App"
    };
    const profileResponse = await fetch("https://api.github.com/user", { headers, signal:AbortSignal.timeout(10000) });
    if (!profileResponse.ok) throw new Error("Unable to read the GitHub profile.");
    const profile = await profileResponse.json();
    const emailResponse = await fetch("https://api.github.com/user/emails", { headers, signal:AbortSignal.timeout(10000) });
    if (!emailResponse.ok) throw new Error("Unable to verify the GitHub email.");
    const emails = await emailResponse.json();
    const email = emails.find(item => item.primary && item.verified)?.email
      || emails.find(item => item.verified)?.email;
    if (!email) throw new Error("The GitHub account does not have a verified email.");
    return {
      providerId:String(profile.id),
      email:email.toLowerCase(),
      emailVerified:true,
      name:profile.name || profile.login || "Jaini Food User"
    };
  }

  async function authenticateOAuth(provider, profile, intent) {
    if (!profile.emailVerified) throw new Error("The provider email is not verified.");
    if (db.dialect === "d1") {
      let user = await db.prepare(`
        SELECT u.id, u.name, u.email, u.role
        FROM provider_accounts p JOIN users u ON u.id=p.user_id
        WHERE p.provider=? AND p.provider_user_id=?
      `).get(provider, profile.providerId);

      if (!user) {
        const accountByEmail = await db.prepare("SELECT id, name, email, role FROM users WHERE email=?")
          .get(profile.email);
        if (!accountByEmail && intent === "owner") {
          throw new Error("No owner account matches this provider email.");
        }
        if (accountByEmail && intent === "customer" && accountByEmail.role !== "customer") {
          throw new Error("Owner accounts must sign in from the admin page.");
        }

        const statements = [];
        if (accountByEmail) {
          statements.push({
            sql:"UPDATE users SET email_verified=TRUE WHERE id=?",
            params:[accountByEmail.id]
          });
        } else {
          statements.push({
            sql:`
              INSERT INTO users(name, email, password_hash, role, email_verified)
              VALUES (?, ?, ?, 'customer', TRUE)
              ON CONFLICT(email) DO NOTHING
            `,
            params:[
              profile.name,
              profile.email,
              bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 12)
            ]
          });
        }
        statements.push({
          sql:`
            INSERT INTO provider_accounts(provider, provider_user_id, user_id)
            SELECT ?, ?, id FROM users WHERE email=?
            ON CONFLICT(provider, provider_user_id) DO NOTHING
          `,
          params:[provider, profile.providerId, profile.email]
        });
        await db.batch(statements);
        user = await db.prepare(`
          SELECT u.id, u.name, u.email, u.role
          FROM provider_accounts p JOIN users u ON u.id=p.user_id
          WHERE p.provider=? AND p.provider_user_id=?
        `).get(provider, profile.providerId);
        if (!user) throw new Error("This provider identity is already linked.");
      }

      if (user.email.toLowerCase() !== profile.email) {
        throw new Error("The verified provider email does not match the linked account.");
      }
      if (intent === "customer" && user.role !== "customer") {
        throw new Error("Owner accounts must sign in from the admin page.");
      }
      if (intent === "owner" && user.role !== "owner") {
        throw new Error("This provider account does not have owner access.");
      }
      await db.prepare("UPDATE users SET email_verified=TRUE WHERE id=?").run(user.id);
      return user;
    }

    return db.transaction(async tx => {
      let user = await tx.prepare(`
        SELECT u.id, u.name, u.email, u.role
        FROM provider_accounts p JOIN users u ON u.id=p.user_id
        WHERE p.provider=? AND p.provider_user_id=?
      `).get(provider, profile.providerId);
      if (!user) {
        user = await tx.prepare("SELECT id, name, email, role FROM users WHERE email=?").get(profile.email);
        if (user && intent === "customer" && user.role !== "customer") {
          throw new Error("Owner accounts must sign in from the admin page.");
        }
        if (user) {
          await tx.prepare("UPDATE users SET email_verified=TRUE WHERE id=?").run(user.id);
        } else {
          if (intent === "owner") throw new Error("No owner account matches this provider email.");
          user = await tx.prepare(`
            INSERT INTO users(name, email, password_hash, role, email_verified)
            VALUES (?, ?, ?, 'customer', TRUE)
            ON CONFLICT(email) DO NOTHING
            RETURNING id, name, email, role
          `).get(profile.name, profile.email, bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 12));
          if (!user) user = await tx.prepare("SELECT id, name, email, role FROM users WHERE email=?").get(profile.email);
          if (!user) throw new Error("Unable to create the account.");
        }
        await tx.prepare(`
          INSERT INTO provider_accounts(provider, provider_user_id, user_id)
          VALUES (?, ?, ?) ON CONFLICT(provider, provider_user_id) DO NOTHING
        `).run(provider, profile.providerId, user.id);
        const mapping = await tx.prepare(`
          SELECT user_id FROM provider_accounts WHERE provider=? AND provider_user_id=?
        `).get(provider, profile.providerId);
        if (!mapping || mapping.user_id !== user.id) throw new Error("This provider identity is already linked.");
      }
      if (user.email.toLowerCase() !== profile.email) {
        throw new Error("The verified provider email does not match the linked account.");
      }
      if (intent === "customer" && user.role !== "customer") {
        throw new Error("Owner accounts must sign in from the admin page.");
      }
      await tx.prepare("UPDATE users SET email_verified=TRUE WHERE id=?").run(user.id);
      if (intent === "owner" && user.role !== "owner") {
        throw new Error("This provider account does not have owner access.");
      }
      return user;
    });
  }

  app.get("/api/auth/firebase/config", (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!firebaseAuthEnabled) return res.json({ enabled:false });
    res.json({ enabled:true, config:firebaseWebConfig });
  });

  app.post(["/api/auth/firebase/session", "/api/auth/firebase/google"], authLimiter, async (req, res, next) => {
    if (!firebaseAuthEnabled) {
      return res.status(503).json({ error:"Firebase sign-in is not configured." });
    }

    const parsed = z.object({
      idToken:z.string().min(100).max(8192),
      intent:z.enum(["customer", "owner"]),
      name:z.string().trim().min(2).max(60).optional()
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error:"Invalid Firebase sign-in request." });

    let decoded;
    try {
      decoded = await firebaseAuthVerifier.verifyIdToken(parsed.data.idToken, firebaseRevocationCheckEnabled);
    } catch (error) {
      console.error("Firebase token verification failed.", error?.code || "token rejected");
      return res.status(401).json({ error:"Firebase sign-in could not be verified. Please try again." });
    }

    const signInProvider = decoded.firebase?.sign_in_provider;
    if (!["google.com", "password"].includes(signInProvider)
      || decoded.email_verified !== true
      || typeof decoded.email !== "string"
      || typeof decoded.uid !== "string") {
      return res.status(401).json({ error:"Verify your email address before signing in." });
    }

    if (signInProvider === "password" && parsed.data.intent !== "customer") {
      return res.status(403).json({ error:"Password-based Firebase sign-in is available for customer accounts only." });
    }

    const identities = decoded.firebase.identities?.["google.com"];
    const providerId = signInProvider === "google.com"
      ? Array.isArray(identities) && typeof identities[0] === "string" ? identities[0] : decoded.uid
      : decoded.uid;
    const tokenName = typeof decoded.name === "string" ? decoded.name.trim() : "";
    const profileName = tokenName.length >= 2 ? tokenName : parsed.data.name;
    const profile = {
      providerId,
      email:decoded.email.trim().toLowerCase(),
      emailVerified:true,
      name:profileName || (signInProvider === "google.com" ? "Google User" : "Jaini Food Customer")
    };

    let user;
    try {
      user = await authenticateOAuth(signInProvider === "google.com" ? "google" : "firebase-password", profile, parsed.data.intent);
    } catch (error) {
      if (error.message === "No owner account matches this provider email."
        || error.message === "This provider account does not have owner access.") {
        return res.status(403).json({ error:"This Google account does not have owner access." });
      }
      if (error.message === "Owner accounts must sign in from the admin page.") {
        return res.status(403).json({ error:error.message });
      }
      if (error.message === "This provider identity is already linked."
        || error.message === "The verified provider email does not match the linked account.") {
        return res.status(409).json({ error:"This Firebase account is linked to a different account." });
      }
      return next(error);
    }

    if (parsed.data.intent === "customer" && user.role !== "customer") {
      return res.status(403).json({ error:"Owner accounts must sign in from the admin page." });
    }

    try {
      const csrfToken = await establishUserSession(req, user);
      res.json({ user, csrfToken });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/auth/oauth/:provider/start", (req, res) => {
    const provider = req.params.provider;
    const config = oauthConfig(provider);
    const intent = req.query.role === "owner" ? "owner" : "customer";
    if (!config?.clientId || !config.clientSecret) return res.status(503).send("OAuth provider is not configured.");
    const state = crypto.randomBytes(32).toString("hex");
    req.session.oauthState = state;
    req.session.oauthIntent = intent;
    req.session.oauthProvider = provider;
    const redirectUri = `${appBaseOrigin}/api/auth/oauth/${provider}/callback`;
    const params = new URLSearchParams({
      client_id:config.clientId,
      redirect_uri:redirectUri,
      response_type:"code",
      scope:config.scope,
      state
    });
    if (provider === "google") {
      const nonce = crypto.randomBytes(32).toString("hex");
      const verifier = crypto.randomBytes(32).toString("base64url");
      req.session.oauthNonce = nonce;
      req.session.oauthCodeVerifier = verifier;
      params.set("nonce", nonce);
      params.set("code_challenge", crypto.createHash("sha256").update(verifier).digest("base64url"));
      params.set("code_challenge_method", "S256");
      params.set("prompt", "select_account");
    }
    res.redirect(`${config.authUrl}?${params}`);
  });

  app.get("/api/auth/oauth/:provider/callback", async (req, res) => {
    const intent = req.session.oauthIntent === "owner" ? "owner" : "customer";
    const loginPath = intent === "owner" ? "/admin" : "/account";
    try {
      const provider = req.params.provider;
      const config = oauthConfig(provider);
      if (!config?.clientId || !config.clientSecret) return res.status(503).send("OAuth provider is not configured.");
      if (req.query.error) return res.redirect(`${loginPath}?oauth_error=${encodeURIComponent("Sign-in was cancelled or denied.")}`);
      if (!req.query.state || req.query.state !== req.session.oauthState || provider !== req.session.oauthProvider) {
        return res.status(400).send("Invalid OAuth state.");
      }
      if (!req.query.code) return res.status(400).send("OAuth authorization was not completed.");
      const redirectUri = `${appBaseOrigin}/api/auth/oauth/${provider}/callback`;
      const tokenParams = new URLSearchParams({
        client_id:config.clientId,
        client_secret:config.clientSecret,
        code:req.query.code,
        redirect_uri:redirectUri,
        grant_type:"authorization_code"
      });
      if (provider === "google") tokenParams.set("code_verifier", req.session.oauthCodeVerifier || "");
      const tokenResponse = await fetch(config.tokenUrl, {
        method:"POST",
        headers:{ Accept:"application/json", "Content-Type":"application/x-www-form-urlencoded" },
        body:tokenParams,
        signal:AbortSignal.timeout(10000)
      });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok) throw new Error("OAuth provider rejected the authorization.");
      let profile;
      if (provider === "google") {
        if (!tokenData.id_token || !req.session.oauthNonce) throw new Error("Google did not return a valid identity token.");
        profile = await googleProfile(tokenData.id_token, config.clientId, req.session.oauthNonce);
      } else {
        if (!tokenData.access_token) throw new Error("GitHub rejected the authorization.");
        profile = await githubProfile(tokenData.access_token);
      }
      const user = await authenticateOAuth(provider, profile, intent);
      await establishUserSession(req, user);
      res.redirect(intent === "owner" ? "/admin" : "/account");
    } catch (error) {
      console.error("OAuth sign-in failed.", error?.code || "provider error");
      res.redirect(`${loginPath}?oauth_error=${encodeURIComponent("Sign-in could not be completed. Please try again.")}`);
    }
  });

  app.post("/api/auth/forgot-password", authLimiter, async (req, res) => {
    const schema = z.object({ email:z.string().trim().email().max(120).transform(value => value.toLowerCase()) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid email." });
    if (!smtpConfigured) {
      return res.status(503).json({ error: "Password reset email is not configured. Please contact the cafe owner." });
    }
    const user = await db.prepare("SELECT id FROM users WHERE email=?").get(parsed.data.email);
    if (user) {
      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      await db.prepare(`
        INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
        VALUES (?, ?, NOW() + INTERVAL '30 minutes')
      `).run(user.id, tokenHash);
      const resetUrl = `${appBaseOrigin}/reset-password?token=${token}`;
      try {
        await sendEmail({
          from:mailFrom(),
          to:parsed.data.email,
          subject:"Reset your Jaini Food password",
          text:`Reset your password using this one-time link: ${resetUrl}\n\nThe link expires in 30 minutes. If you did not request this, ignore this email.`,
          html:emailLayout("Reset your password", `
            <p>We received a request to reset the password for your Jaini Food account.</p>
            <p><a href="${resetUrl}" style="display:inline-block;padding:12px 20px;background:#24342d;color:#fff;text-decoration:none">Reset password</a></p>
            <p>This one-time link expires in 30 minutes. If you did not request this, ignore this email.</p>
          `)
        });
      } catch (error) {
        await db.prepare("DELETE FROM password_reset_tokens WHERE token_hash = ?").run(tokenHash);
        console.error("Password reset email delivery failed.", error?.code || "unknown error");
        return res.status(503).json({ error: "Unable to send password reset email right now. Please try again later." });
      }
    }
    res.json({ ok:true, message:"If the account exists, password reset instructions have been sent." });
  });

  app.post("/api/auth/reset-password", authLimiter, async (req, res) => {
    const schema = z.object({ token:z.string().min(40).max(100), password:z.string().min(8).max(72) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid reset details." });
    const tokenHash = crypto.createHash("sha256").update(parsed.data.token).digest("hex");
    const newPasswordHash = bcrypt.hashSync(parsed.data.password, 12);
    let reset;
    if (db.dialect === "d1") {
      const results = await db.batch([
        {
          sql:`
            UPDATE users SET password_hash=?
            WHERE id=(
              SELECT user_id FROM password_reset_tokens
              WHERE token_hash=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP
            )
            RETURNING id AS user_id
          `,
          params:[newPasswordHash, tokenHash]
        },
        {
          sql:`
            UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP
            WHERE token_hash=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP
          `,
          params:[tokenHash]
        }
      ]);
      reset = results[0].rows[0] ? { user_id:results[0].rows[0].user_id } : null;
    } else {
      reset = await db.transaction(async tx => {
        const token = await tx.prepare(`
          SELECT user_id FROM password_reset_tokens
          WHERE token_hash=? AND used_at IS NULL AND expires_at > NOW()
          FOR UPDATE
        `).get(tokenHash);
        if (!token) return null;
        await tx.prepare("UPDATE users SET password_hash=? WHERE id=?")
          .run(newPasswordHash, token.user_id);
        await tx.prepare("UPDATE password_reset_tokens SET used_at=NOW() WHERE user_id=? AND used_at IS NULL")
          .run(token.user_id);
        return token;
      });
    }
    if (!reset) return res.status(400).json({ error: "Reset link is invalid or expired." });
    const account = await db.prepare("SELECT email FROM users WHERE id=?").get(reset.user_id);
    try {
      await sendEmail({
        from:mailFrom(),
        to:account.email,
        subject:"Your Jaini Food password was changed",
        text:"Your Jaini Food password was changed. If you did not make this change, contact the cafe immediately.",
        html:emailLayout("Password changed", "<p>Your Jaini Food password was changed successfully.</p><p>If you did not make this change, contact the cafe immediately.</p>")
      });
    } catch (error) {
      console.error("Password reset confirmation email failed.", error?.code || "unknown error");
    }
    res.json({ ok:true });
  });

  app.post("/api/auth/login", authLimiter, async (req, res, next) => {
    try {
      const schema = z.object({
        email: z.string().trim().email().max(120).transform(value => value.toLowerCase()),
        password: z.string().min(8).max(72),
        intent: z.enum(["customer", "owner"]).optional()
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid login details." });
      if (!smtpConfigured) {
        return res.status(503).json({ error: "Email verification is not configured. Please contact the cafe owner." });
      }
      const user = await db.prepare("SELECT * FROM users WHERE email = ?").get(parsed.data.email);
      if (!user || !bcrypt.compareSync(parsed.data.password, user.password_hash)) {
        return res.status(401).json({ error: "Email or password is incorrect." });
      }
      if (parsed.data.intent && user.role !== parsed.data.intent) {
        return res.status(401).json({ error: "Email or password is incorrect." });
      }
      if (!emailOtpRequired) {
        const csrfToken = await establishUserSession(req, user);
        return res.json({
          user: { id:user.id, name:user.name, email:user.email, role:user.role },
          csrfToken
        });
      }
      const challenge = await issueEmailOtp({ purpose:"login", userId:user.id, email:user.email });
      if (challenge.retryAfterSeconds) {
        return res.status(429).json({
          error:"Please wait before requesting another verification code.",
          retryAfterSeconds:challenge.retryAfterSeconds
        });
      }
      const csrfToken = await beginOtpSession(req, challenge.id);
      res.json({
        requiresOtp:true,
        purpose:"login",
        email:user.email,
        resendAfterSeconds:otpResendCooldownSeconds,
        csrfToken
      });
    } catch (error) {
      if (error.status === 503) return res.status(503).json({ error:"Email verification is not configured. Please contact the cafe owner." });
      console.error("Login verification email delivery failed.", error?.code || "unknown error");
      res.status(503).json({ error:"Unable to send a verification code right now. Please try again later." });
    }
  });

  app.get("/api/auth/pending-email-otp", async (req, res) => {
    const challengeId = req.session.emailOtpChallengeId;
    if (!challengeId) return res.json({ pending:false });
    const challenge = await db.prepare(`
      SELECT email, purpose, pending_role, last_sent_at
      FROM email_otp_challenges
      WHERE id=? AND used_at IS NULL AND expires_at>NOW() AND attempts<5
    `).get(challengeId);
    if (!challenge) {
      delete req.session.emailOtpChallengeId;
      delete req.session.adminRegistrationOwnerId;
      return res.json({ pending:false });
    }
    const secondsSinceSent = Math.floor((Date.now() - new Date(challenge.last_sent_at).getTime()) / 1000);
    res.json({
      pending:true,
      email:challenge.email,
      purpose:challenge.purpose,
      role:challenge.pending_role,
      resendAfterSeconds:Math.max(0, otpResendCooldownSeconds - secondsSinceSent)
    });
  });

  async function verifyEmailOtpD1(challengeId, code, sessionData) {
    const challenge = await db.prepare(`
      SELECT * FROM email_otp_challenges
      WHERE id=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP AND attempts<5
    `).get(challengeId);
    if (!challenge) return { status:"invalid" };

    if (challenge.purpose === "registration" && challenge.pending_role === "owner") {
      const creatorId = sessionData.adminRegistrationOwnerId;
      if (!creatorId || String(creatorId) !== String(sessionData.userId)) return { status:"unauthorized" };
      const creator = await db.prepare("SELECT role FROM users WHERE id=?").get(creatorId);
      if (!creator || creator.role !== "owner") return { status:"unauthorized" };
    }

    const providedHash = Buffer.from(otpCodeHash(code), "hex");
    const savedHash = Buffer.from(challenge.code_hash, "hex");
    if (providedHash.length !== savedHash.length || !crypto.timingSafeEqual(providedHash, savedHash)) {
      const failures = await db.batch([{
        sql:`
          UPDATE email_otp_challenges
          SET attempts=attempts+1,
              used_at=CASE WHEN attempts>=4 THEN CURRENT_TIMESTAMP ELSE used_at END
          WHERE id=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP AND attempts<5
          RETURNING attempts
        `,
        params:[challengeId]
      }]);
      return {
        status:"invalid",
        exhausted:Number(failures[0].rows[0]?.attempts || 0) >= 5
      };
    }

    const verificationToken = crypto.randomBytes(24).toString("hex");
    const ownerRegistration = challenge.purpose === "registration" && challenge.pending_role === "owner";
    const claimSql = ownerRegistration
      ? `
        UPDATE email_otp_challenges
        SET used_at=CURRENT_TIMESTAMP, verification_token=?
        WHERE id=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP AND attempts<5
          AND code_hash=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='owner')
        RETURNING id
      `
      : `
        UPDATE email_otp_challenges
        SET used_at=CURRENT_TIMESTAMP, verification_token=?
        WHERE id=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP AND attempts<5
          AND code_hash=?
        RETURNING id
      `;
    const claimParams = ownerRegistration
      ? [verificationToken, challengeId, challenge.code_hash, sessionData.adminRegistrationOwnerId]
      : [verificationToken, challengeId, challenge.code_hash];
    const completeSql = challenge.purpose === "registration"
      ? `
        INSERT INTO users(name, email, password_hash, role, email_verified)
        SELECT pending_name, email, pending_password_hash, pending_role, TRUE
        FROM email_otp_challenges
        WHERE id=? AND verification_token=? AND purpose='registration'
        ON CONFLICT(email) DO NOTHING
        RETURNING id, name, email, role
      `
      : `
        UPDATE users SET email_verified=TRUE
        WHERE id=(
          SELECT user_id FROM email_otp_challenges
          WHERE id=? AND verification_token=? AND purpose='login'
        )
        RETURNING id, name, email, role
      `;
    const results = await db.batch([
      { sql:claimSql, params:claimParams },
      { sql:completeSql, params:[challengeId, verificationToken] }
    ]);
    if (!results[0].rows.length) return { status:"invalid" };
    const user = results[1].rows[0];
    if (!user) {
      return { status:challenge.purpose === "registration" ? "duplicate" : "invalid" };
    }
    return { status:"verified", user, registered:challenge.purpose === "registration" };
  }

  app.post("/api/auth/verify-email-otp", authLimiter, async (req, res, next) => {
    try {
      const parsed = z.object({ code:z.string().regex(/^\d{6}$/) }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Enter the 6-digit verification code." });
      const challengeId = req.session.emailOtpChallengeId;
      if (!challengeId) return res.status(400).json({ error:"No verification is pending." });
      const result = db.dialect === "d1"
        ? await verifyEmailOtpD1(challengeId, parsed.data.code, req.session)
        : await db.transaction(async tx => {
        const challenge = await tx.prepare(`
          SELECT * FROM email_otp_challenges
          WHERE id=? AND used_at IS NULL AND expires_at>NOW() AND attempts<5
          FOR UPDATE
        `).get(challengeId);
        if (!challenge) return { status:"invalid" };

        const providedHash = Buffer.from(otpCodeHash(parsed.data.code), "hex");
        const savedHash = Buffer.from(challenge.code_hash, "hex");
        if (!crypto.timingSafeEqual(providedHash, savedHash)) {
          await tx.prepare(`
            UPDATE email_otp_challenges
            SET attempts=attempts+1, used_at=CASE WHEN attempts>=4 THEN NOW() ELSE used_at END
            WHERE id=? AND used_at IS NULL
          `).run(challengeId);
          return { status:"invalid", exhausted:challenge.attempts >= 4 };
        }

        if (challenge.purpose === "registration" && challenge.pending_role === "owner") {
          const creatorId = req.session.adminRegistrationOwnerId;
          if (!creatorId || String(creatorId) !== String(req.session.userId)) return { status:"unauthorized" };
          const creator = await tx.prepare("SELECT role FROM users WHERE id=?").get(creatorId);
          if (!creator || creator.role !== "owner") return { status:"unauthorized" };
        }

        await tx.prepare("UPDATE email_otp_challenges SET used_at=NOW() WHERE id=? AND used_at IS NULL").run(challengeId);
        if (challenge.purpose === "registration") {
          const user = await tx.prepare(`
            INSERT INTO users(name, email, password_hash, role, email_verified)
            VALUES (?, ?, ?, ?, TRUE)
            ON CONFLICT(email) DO NOTHING
            RETURNING id, name, email, role
          `).get(challenge.pending_name, challenge.email, challenge.pending_password_hash, challenge.pending_role);
          return user ? { status:"verified", user, registered:true } : { status:"duplicate" };
        }

        const user = await tx.prepare("SELECT id, name, email, role FROM users WHERE id=?").get(challenge.user_id);
        if (!user) return { status:"invalid" };
        await tx.prepare("UPDATE users SET email_verified=TRUE WHERE id=?").run(user.id);
        return { status:"verified", user, registered:false };
      });
      if (result.status === "duplicate") {
        delete req.session.emailOtpChallengeId;
        delete req.session.adminRegistrationOwnerId;
        return res.status(409).json({ error:"An account with this email already exists." });
      }
      if (result.status === "unauthorized") {
        delete req.session.emailOtpChallengeId;
        delete req.session.adminRegistrationOwnerId;
        return res.status(403).json({ error:"Owner access is required to verify this admin account." });
      }
      if (result.status !== "verified") {
        if (result.exhausted || result.status === "invalid") {
          delete req.session.emailOtpChallengeId;
          delete req.session.adminRegistrationOwnerId;
        }
        return res.status(400).json({ error:"The verification code is invalid or expired." });
      }
      if (result.registered && result.user.role === "owner") {
        delete req.session.emailOtpChallengeId;
        delete req.session.adminRegistrationOwnerId;
        return res.status(201).json({
          createdAdmin:true,
          user:result.user,
          csrfToken:req.session.csrfToken
        });
      }
      delete req.session.adminRegistrationOwnerId;
      const csrfToken = await establishUserSession(req, result.user);
      res.status(result.registered ? 201 : 200).json({
        user:result.user,
        csrfToken,
        registered:result.registered
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/cancel-email-otp", authLimiter, async (req, res) => {
    const challengeId = req.session.emailOtpChallengeId;
    if (challengeId) {
      await db.prepare("UPDATE email_otp_challenges SET used_at=NOW() WHERE id=? AND used_at IS NULL").run(challengeId);
    }
    delete req.session.emailOtpChallengeId;
    delete req.session.adminRegistrationOwnerId;
    res.json({ ok:true });
  });

  app.post("/api/auth/resend-email-otp", authLimiter, async (req, res) => {
    const challengeId = req.session.emailOtpChallengeId;
    if (!challengeId) return res.status(400).json({ error:"No verification is pending." });
    const challenge = await db.prepare(`
      SELECT email, purpose FROM email_otp_challenges
      WHERE id=? AND used_at IS NULL AND expires_at>NOW() AND attempts<5
    `).get(challengeId);
    if (!challenge) {
      delete req.session.emailOtpChallengeId;
      delete req.session.adminRegistrationOwnerId;
      return res.status(400).json({ error:"The code expired. Start again to request a new one." });
    }

    let updated;
    if (db.dialect === "d1") {
      const permitToken = crypto.randomBytes(24).toString("hex");
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      const results = await db.batch([
        {
          sql:`
            INSERT INTO email_otp_rate_limits(email, last_sent_at, permit_token)
            VALUES (?, CURRENT_TIMESTAMP, ?)
            ON CONFLICT(email) DO UPDATE SET
              last_sent_at=CURRENT_TIMESTAMP,
              permit_token=excluded.permit_token
            WHERE email_otp_rate_limits.last_sent_at <= datetime('now', ?)
              AND EXISTS (
                SELECT 1 FROM email_otp_challenges
                WHERE id=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP AND attempts<5
              )
            RETURNING permit_token
          `,
          params:[
            challenge.email, permitToken, `-${otpResendCooldownSeconds} seconds`, challengeId
          ]
        },
        {
          sql:`
            UPDATE email_otp_challenges
            SET code_hash=?, expires_at=datetime('now', '+5 minutes'), last_sent_at=CURRENT_TIMESTAMP
            WHERE id=? AND used_at IS NULL AND expires_at>CURRENT_TIMESTAMP AND attempts<5
              AND EXISTS (
                SELECT 1 FROM email_otp_rate_limits
                WHERE email=? AND permit_token=?
              )
            RETURNING id
          `,
          params:[otpCodeHash(code), challengeId, challenge.email, permitToken]
        }
      ]);
      if (!results[0].rows.length) {
        updated = { retryAfterSeconds:await getOtpRetryAfterD1(challenge.email) };
      } else if (!results[1].rows.length) {
        await db.prepare("DELETE FROM email_otp_rate_limits WHERE email=? AND permit_token=?")
          .run(challenge.email, permitToken);
        updated = { invalid:true };
      } else {
        updated = { code, permitToken };
      }
    } else {
      updated = await db.transaction(async tx => {
        await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(challenge.email);
        const current = await tx.prepare(`
          SELECT last_sent_at FROM email_otp_challenges
          WHERE id=? AND used_at IS NULL AND expires_at>NOW() AND attempts<5
          FOR UPDATE
        `).get(challengeId);
        if (!current) return { invalid:true };
        const seconds = Math.floor((Date.now() - new Date(current.last_sent_at).getTime()) / 1000);
        if (seconds < otpResendCooldownSeconds) {
          return { retryAfterSeconds:otpResendCooldownSeconds - Math.max(0, seconds) };
        }
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
        await tx.prepare(`
          UPDATE email_otp_challenges
          SET code_hash=?, expires_at=NOW() + INTERVAL '5 minutes', last_sent_at=NOW()
          WHERE id=?
        `).run(otpCodeHash(code), challengeId);
        return { code };
      });
    }
    if (updated.invalid) {
      delete req.session.emailOtpChallengeId;
      delete req.session.adminRegistrationOwnerId;
      return res.status(400).json({ error:"The code expired. Start again to request a new one." });
    }
    if (updated.retryAfterSeconds) {
      return res.status(429).json({
        error:"Please wait before requesting another code.",
        retryAfterSeconds:updated.retryAfterSeconds
      });
    }
    try {
      await sendOtpEmail(challenge.email, updated.code, challenge.purpose);
    } catch (error) {
      if (db.dialect === "d1") {
        await db.batch([
          { sql:"UPDATE email_otp_challenges SET used_at=CURRENT_TIMESTAMP WHERE id=?", params:[challengeId] },
          {
            sql:"DELETE FROM email_otp_rate_limits WHERE email=? AND permit_token=?",
            params:[challenge.email, updated.permitToken]
          }
        ]);
      } else {
        await db.prepare("UPDATE email_otp_challenges SET used_at=NOW() WHERE id=?").run(challengeId);
      }
      delete req.session.emailOtpChallengeId;
      delete req.session.adminRegistrationOwnerId;
      console.error("OTP resend email delivery failed.", error?.code || "unknown error");
      return res.status(503).json({ error:"Unable to send a new code right now. Please try again later." });
    }
    res.json({ ok:true, resendAfterSeconds:otpResendCooldownSeconds });
  });

  app.post("/api/auth/logout", requireAuth, (req, res, next) => {
    req.session.destroy(error => {
      if (error) return next(error);
      res.clearCookie("jaini-food.sid");
      res.json({ ok: true });
    });
  });

  app.get("/api/auth/me", async (req, res) => {
    if (!req.session.userId) return res.json({ user: null });
    const user = await db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(req.session.userId);
    res.json({ user: user || null });
  });

  async function getSettings() {
    const rows = await db.prepare("SELECT key, value FROM settings").all();
    return Object.fromEntries(rows.map(row => [row.key, row.value]));
  }

  app.get("/api/settings", async (req, res) => {
    res.json({ settings: await getSettings() });
  });

  app.get("/api/admin/settings", requireAuth, requireOwner, async (req, res) => {
    res.json({ settings: await getSettings() });
  });

  app.put("/api/admin/settings", requireAuth, requireOwner, async (req, res) => {
    const schema = z.object({
      cafe_name:z.string().trim().min(2).max(60),
      tagline:z.string().trim().min(2).max(120),
      hero_title:z.string().trim().min(2).max(120),
      hero_subtitle:z.string().trim().min(2).max(240),
      about_text:z.string().trim().min(2).max(500),
      address:z.string().trim().min(5).max(240),
      phone:z.string().trim().regex(/^\+[0-9]{10,15}$/),
      whatsapp:z.string().trim().regex(/^\+[0-9]{10,15}$/),
      opening_hours:z.string().trim().min(2).max(160),
      delivery_fee:z.string().trim().regex(/^[0-9]{1,4}$/),
      tax_percent:z.string().trim().regex(/^[0-9]{1,2}$/),
      reservation_note:z.string().trim().min(2).max(240)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid cafe settings." });
    const updates = Object.entries(parsed.data);
    if (db.dialect === "d1") {
      await db.batch(updates.map(([key, value]) => ({
        sql:`
          INSERT INTO settings(key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `,
        params:[key, value]
      })));
    } else {
      await db.transaction(async tx => {
        for (const [key, value] of updates) {
          await tx.prepare(`
            INSERT INTO settings(key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
          `).run(key, value);
        }
      });
    }
    res.json({ settings: await getSettings() });
  });

  app.get("/api/dishes", async (req, res) => {
    const dishes = await db.prepare(`
      SELECT d.*,
        COALESCE(AVG(r.rating), 0) AS average_rating,
        COUNT(r.id) AS review_count
      FROM dishes d
      LEFT JOIN reviews r ON r.dish_id = d.id
      GROUP BY d.id
      ORDER BY d.id DESC
    `).all();
    res.json({ dishes });
  });

  app.get("/api/dishes/:id/reviews", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Invalid dish." });
    const reviews = await db.prepare(`
      SELECT r.id, r.rating, r.comment, r.created_at, u.name
      FROM reviews r JOIN users u ON u.id = r.user_id
      WHERE r.dish_id = ? ORDER BY r.created_at DESC
    `).all(id);
    res.json({ reviews });
  });

  app.post("/api/dishes/:id/reviews", requireAuth, async (req, res) => {
    const dishId = Number(req.params.id);
    const parsed = z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().min(1).max(500)
    }).safeParse(req.body);
    if (!Number.isInteger(dishId) || dishId < 1 || !parsed.success) {
      return res.status(400).json({ error: "Invalid review." });
    }
    const dish = await db.prepare("SELECT id FROM dishes WHERE id = ?").get(dishId);
    if (!dish) return res.status(404).json({ error: "Dish not found." });
    await db.prepare(`
      INSERT INTO reviews(dish_id, user_id, rating, comment)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(dish_id, user_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment
    `).run(dishId, req.user.id, parsed.data.rating, parsed.data.comment);
    res.status(201).json({ ok: true });
  });

  const dishSchema = z.object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().min(1).max(500),
    price: z.number().int().min(1).max(10000),
    category: z.string().trim().min(1).max(40)
  });

  app.post("/api/admin/dishes", requireAuth, requireOwner, async (req, res) => {
    const parsed = dishSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid dish details." });
    const result = await db.prepare(`
      INSERT INTO dishes(name, description, price, category, image_url, created_by)
      VALUES (?, ?, ?, ?, ?, ?) RETURNING id
    `).run(parsed.data.name, parsed.data.description, parsed.data.price, parsed.data.category, "/images/dish-placeholder.svg", req.user.id);
    res.status(201).json({ dish: await db.prepare("SELECT * FROM dishes WHERE id = ?").get(result.lastInsertRowid) });
  });

  app.put("/api/admin/dishes/:id", requireAuth, requireOwner, async (req, res) => {
    const id = Number(req.params.id);
    const parsed = dishSchema.safeParse(req.body);
    if (!Number.isInteger(id) || id < 1 || !parsed.success) return res.status(400).json({ error: "Invalid dish." });
    const result = await db.prepare(`
      UPDATE dishes SET name=?, description=?, price=?, category=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=? RETURNING id
    `).run(parsed.data.name, parsed.data.description, parsed.data.price, parsed.data.category, id);
    if (!result.changes) return res.status(404).json({ error: "Dish not found." });
    res.json({ dish: await db.prepare("SELECT * FROM dishes WHERE id = ?").get(id) });
  });

  app.delete("/api/admin/dishes/:id", requireAuth, requireOwner, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Invalid dish." });
    const result = await db.prepare("DELETE FROM dishes WHERE id = ?").run(id);
    if (!result.changes) return res.status(404).json({ error: "Dish not found." });
    res.json({ ok: true });
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter(req, file, callback) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
        return callback(new Error("Only JPEG, PNG and WebP images are allowed."));
      }
      callback(null, true);
    }
  });

  app.post("/api/admin/dishes/:id/photo", requireAuth, requireOwner, upload.single("photo"), async (req, res, next) => {
    try {
      if (options.disableLocalUploads && !options.uploadBucket) {
        return res.status(503).json({ error:"Image uploads are not configured on this server." });
      }
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1 || !req.file) return res.status(400).json({ error: "A valid dish image is required." });
      const { fileTypeFromBuffer } = await import("file-type");
      const type = await fileTypeFromBuffer(req.file.buffer);
      if (!type || !["image/jpeg", "image/png", "image/webp"].includes(type.mime)) {
        return res.status(400).json({ error: "The uploaded file signature is not a supported image." });
      }
      const filename = `${crypto.randomUUID()}.${type.ext}`;
      if (options.uploadBucket) {
        await options.uploadBucket.put(filename, req.file.buffer, {
          httpMetadata: { contentType: type.mime }
        });
      } else {
        fs.writeFileSync(path.join(UPLOAD_DIR, filename), req.file.buffer, { flag: "wx" });
      }
      const result = await db.prepare("UPDATE dishes SET image_url=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(`/uploads/${filename}`, id);
      if (!result.changes) {
        if (options.uploadBucket) await options.uploadBucket.delete(filename);
        else fs.unlinkSync(path.join(UPLOAD_DIR, filename));
        return res.status(404).json({ error: "Dish not found." });
      }
      res.json({ imageUrl: `/uploads/${filename}` });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/orders", requireAuth, async (req, res) => {
    const schema = z.object({
      customerName: z.string().trim().min(2).max(60),
      phone: z.string().trim().regex(/^[0-9 +()-]{10,15}$/),
      address: z.string().trim().max(180).optional(),
      orderType: z.enum(["delivery", "pickup"]),
      paymentMethod: z.enum(["upi", "card", "cash"]),
      items: z.array(z.object({
        id: z.number().int().positive(),
        quantity: z.number().int().min(1).max(20)
      })).min(1).max(30)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid order details." });
    if (parsed.data.orderType === "delivery" && (!parsed.data.address || parsed.data.address.length < 8)) {
      return res.status(400).json({ error: "A complete delivery address is required." });
    }

    const idempotencyKey = req.get("Idempotency-Key");
    if (idempotencyKey) {
      const existing = await db.prepare("SELECT id, total FROM orders WHERE idempotency_key = ?").get(idempotencyKey);
      if (existing) return res.status(200).json({ order: existing });
    }

    try {
      let order;
      if (db.dialect === "d1") {
        let subtotal = 0;
        const items = [];
        for (const item of parsed.data.items) {
          const dish = await db.prepare("SELECT id, name, price FROM dishes WHERE id = ?").get(item.id);
          if (!dish) throw new Error("A dish in the cart is no longer available.");
          subtotal += dish.price * item.quantity;
          items.push({ ...item, name:dish.name, unitPrice:dish.price });
        }
        const settings = await getSettings();
        const deliveryFee = parsed.data.orderType === "delivery" ? Number(settings.delivery_fee || 30) : 0;
        const tax = Math.round(subtotal * (Number(settings.tax_percent || 5) / 100));
        const total = subtotal + deliveryFee + tax;
        const orderId = `JF${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
        const statements = [{
          sql:`
            INSERT INTO orders(id,user_id,customer_name,phone,address,order_type,subtotal,delivery_fee,tax,total,payment_method,payment_status,idempotency_key)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
          `,
          params:[
            orderId, req.user.id, parsed.data.customerName, parsed.data.phone, parsed.data.address || null,
            parsed.data.orderType, subtotal, deliveryFee, tax, total, parsed.data.paymentMethod, "demo",
            idempotencyKey || null
          ]
        }];
        for (const item of items) {
          statements.push({
            sql:`
              INSERT INTO order_items(order_id,dish_id,dish_name,quantity,unit_price,line_total)
              VALUES(?,?,?,?,?,?)
            `,
            params:[orderId, item.id, item.name, item.quantity, item.unitPrice, item.unitPrice * item.quantity]
          });
        }
        await db.batch(statements);
        order = { id:orderId, subtotal, deliveryFee, tax, total, status:"received", paymentStatus:"demo" };
      } else {
        order = await db.transaction(async tx => {
        let subtotal = 0;
        const items = [];
        for (const item of parsed.data.items) {
          const dish = await tx.prepare("SELECT id, name, price FROM dishes WHERE id = ?").get(item.id);
          if (!dish) throw new Error("A dish in the cart is no longer available.");
          subtotal += dish.price * item.quantity;
          items.push({ ...item, name: dish.name, unitPrice: dish.price });
        }
        const settings = await getSettings();
        const deliveryFee = parsed.data.orderType === "delivery" ? Number(settings.delivery_fee || 30) : 0;
        const tax = Math.round(subtotal * (Number(settings.tax_percent || 5) / 100));
        const total = subtotal + deliveryFee + tax;
        const orderId = `JF${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
        await tx.prepare(`
          INSERT INTO orders(id,user_id,customer_name,phone,address,order_type,subtotal,delivery_fee,tax,total,payment_method,payment_status,idempotency_key)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(orderId, req.user.id, parsed.data.customerName, parsed.data.phone, parsed.data.address || null,
          parsed.data.orderType, subtotal, deliveryFee, tax, total, parsed.data.paymentMethod, "demo", idempotencyKey || null);
        for (const item of items) {
          await tx.prepare(`
            INSERT INTO order_items(order_id,dish_id,dish_name,quantity,unit_price,line_total)
            VALUES(?,?,?,?,?,?)
          `).run(orderId, item.id, item.name, item.quantity, item.unitPrice, item.unitPrice * item.quantity);
        }
        return { id: orderId, subtotal, deliveryFee, tax, total, status: "received", paymentStatus: "demo" };
        });
      }
      res.status(201).json({ order });
    } catch (error) {
      if (idempotencyKey) {
        const existing = await db.prepare("SELECT id, total FROM orders WHERE idempotency_key = ?").get(idempotencyKey);
        if (existing) return res.status(200).json({ order:existing });
      }
      res.status(400).json({ error: error.message || "Unable to place order." });
    }
  });

  app.get("/api/orders/my", requireAuth, async (req, res) => {
    const orders = await db.prepare(`
      SELECT id,total,status,payment_status,created_at FROM orders WHERE user_id=? ORDER BY created_at DESC
    `).all(req.user.id);
    res.json({ orders });
  });

  app.get("/api/admin/orders", requireAuth, requireOwner, async (req, res) => {
    const orders = await db.prepare(`
      SELECT o.*, u.email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 200
    `).all();
    res.json({ orders });
  });

  app.put("/api/admin/orders/:id/status", requireAuth, requireOwner, async (req, res) => {
    const parsed = z.object({
      status:z.enum(["received", "preparing", "ready", "completed", "cancelled"])
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid order status." });
    const result = await db.prepare("UPDATE orders SET status=? WHERE id=?").run(parsed.data.status, req.params.id);
    if (!result.changes) return res.status(404).json({ error: "Order not found." });
    res.json({ ok:true });
  });

  app.post("/api/reservations", async (req, res) => {
    const schema = z.object({
      customerName:z.string().trim().min(2).max(60),
      phone:z.string().trim().regex(/^[0-9 +()-]{10,15}$/),
      date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      guests:z.number().int().min(1).max(20),
      requests:z.string().trim().max(500).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid reservation details." });
    const selected = new Date(`${parsed.data.date}T${parsed.data.time}:00`);
    if (Number.isNaN(selected.getTime()) || selected.getTime() < Date.now()) {
      return res.status(400).json({ error: "Choose a future date and time." });
    }
    const result = await db.prepare(`
      INSERT INTO reservations(customer_name, phone, reservation_date, reservation_time, guests, requests)
      VALUES (?, ?, ?, ?, ?, ?) RETURNING id
    `).run(parsed.data.customerName, parsed.data.phone, parsed.data.date, parsed.data.time,
      parsed.data.guests, parsed.data.requests || null);
    res.status(201).json({ reservation: { id:Number(result.lastInsertRowid), status:"pending" } });
  });

  app.get("/api/admin/reservations", requireAuth, requireOwner, async (req, res) => {
    const reservations = await db.prepare(`
      SELECT * FROM reservations ORDER BY reservation_date DESC, reservation_time DESC LIMIT 200
    `).all();
    res.json({ reservations });
  });

  app.put("/api/admin/reservations/:id/status", requireAuth, requireOwner, async (req, res) => {
    const parsed = z.object({
      status:z.enum(["pending", "confirmed", "cancelled"])
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid reservation status." });
    const result = await db.prepare("UPDATE reservations SET status=? WHERE id=?").run(parsed.data.status, req.params.id);
    if (!result.changes) return res.status(404).json({ error: "Reservation not found." });
    res.json({ ok:true });
  });

  app.get("/.well-known/assetlinks.json", (req, res) => {
    if (!assetLinkFingerprints.length) {
      return res.status(404).json({ error:"Android app association is not configured." });
    }
    res.set("Cache-Control", "public, max-age=300");
    res.json([{
      relation:["delegate_permission/common.handle_all_urls"],
      target:{
        namespace:"android_app",
        package_name:"com.jainifood.app",
        sha256_cert_fingerprints:assetLinkFingerprints
      }
    }]);
  });

  app.get("/privacy", (req, res, next) => {
    if (options.assets) return next();
    res.sendFile(path.join(PUBLIC_DIR, "privacy.html"));
  });

  if (options.uploadBucket) {
    app.get("/uploads/:filename", async (req, res, next) => {
      try {
        if (!/^[a-f0-9-]+\.(?:jpg|jpeg|png|webp)$/i.test(req.params.filename)) {
          return res.status(404).end();
        }
        const object = await options.uploadBucket.get(req.params.filename);
        if (!object) return res.status(404).end();
        res.set("Content-Type", object.httpMetadata?.contentType || "application/octet-stream");
        res.set("Cache-Control", "public, max-age=86400");
        if (object.httpEtag) res.set("ETag", object.httpEtag);
        res.send(Buffer.from(await object.arrayBuffer()));
      } catch (error) {
        next(error);
      }
    });
  } else {
    app.use("/uploads", express.static(UPLOAD_DIR, {
      dotfiles: "deny",
      index: false,
      maxAge: "1d"
    }));
  }

  if (options.assets) {
    app.use(async (req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (req.path.startsWith("/api/") || req.path === "/api") return next();
      try {
        const url = new URL(req.originalUrl, appBaseOrigin);
        if (url.pathname !== "/" && !path.posix.extname(url.pathname)) {
          url.pathname = `${url.pathname.replace(/\/+$/, "")}.html`;
        }
        const response = await options.assets.fetch(new Request(url, { method: req.method }));
        if (response.status === 404) return next();
        res.status(response.status);
        response.headers.forEach((value, name) => res.setHeader(name, value));
        if (req.method === "HEAD") return res.end();
        res.send(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        next(error);
      }
    });
  } else {
    app.use("/images", express.static(path.join(PUBLIC_DIR, "images"), {
      dotfiles: "deny",
      index: false
    }));
    app.use(express.static(PUBLIC_DIR, {
      dotfiles: "deny",
      index: "index.html",
      extensions: ["html"],
      maxAge: production ? "1h" : 0
    }));
  }

  app.use((req, res, next) => {
    if (req.method === "GET" && !req.path.startsWith("/api")) {
      if (options.assets) return res.status(404).json({ error: "Not found." });
      return res.sendFile(path.join(PUBLIC_DIR, "index.html"));
    }
    next();
  });

  app.use((req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  app.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) return res.status(400).json({ error: "Upload is too large or invalid." });
    if (error.message === "Origin not allowed") return res.status(403).json({ error: "Origin not allowed." });
    if (error.message === "Only JPEG, PNG and WebP images are allowed.") {
      return res.status(400).json({ error: error.message });
    }
    console.error(error);
    res.status(500).json({ error: production ? "Internal server error." : error.message });
  });

  app.locals.store = store;
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createApp().then(app => {
    app.listen(port, () => {
      console.log(`Jaini Food server running at http://localhost:${port}`);
    });
  }).catch(error => {
    console.error("Failed to start Jaini Food server:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { createApp };
