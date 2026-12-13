"use strict";

require("dotenv").config();

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const PostgresSessionStore = require("./session-store");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const cors = require("cors");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const nodemailer = require("nodemailer");
const { z } = require("zod");
const { initializeDatabase } = require("./db");

const PUBLIC_DIR = path.join(__dirname, "public");
const UPLOAD_DIR = path.join(__dirname, "uploads");

async function createApp(options = {}) {
  const production = options.production ?? process.env.NODE_ENV === "production";
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || (production ? null : crypto.randomBytes(32).toString("hex"));
  const ownerEmail = options.ownerEmail || process.env.OWNER_EMAIL;
  const ownerPassword = options.ownerPassword || process.env.OWNER_PASSWORD;

  if (!sessionSecret) throw new Error("SESSION_SECRET is required in production.");
  if (!ownerEmail || !ownerPassword) throw new Error("OWNER_EMAIL and OWNER_PASSWORD are required.");

  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const db = await initializeDatabase({
    ...(options.postgres || {}),
    host: options.host || process.env.PGHOST || "localhost",
    port: Number(options.port || process.env.PGPORT || 5432),
    database: options.database || process.env.PGDATABASE || "jaini_food",
    user: options.user || process.env.PGUSER || "postgres",
    password: options.password || process.env.PGPASSWORD,
    ssl: options.ssl ?? String(process.env.PGSSL || "false").toLowerCase() === "true",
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

  app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameSrc: ["'none'"],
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

  const store = new PostgresSessionStore(db);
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
      const existing = await db.prepare("SELECT id FROM users WHERE email = ?").get(parsed.data.email);
      if (existing) return res.status(409).json({ error: "An account with this email already exists." });
      const result = await db.prepare(`
        INSERT INTO users(name, email, password_hash, role)
        VALUES (?, ?, ?, 'customer') RETURNING id
      `).run(parsed.data.name, parsed.data.email, bcrypt.hashSync(parsed.data.password, 12));
      req.session.regenerate(error => {
        if (error) return next(error);
        req.session.userId = Number(result.lastInsertRowid);
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
        res.status(201).json({
          user: { name: parsed.data.name, email: parsed.data.email, role: "customer" },
          csrfToken: req.session.csrfToken
        });
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/admin-register", authLimiter, async (req, res, next) => {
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
      const result = await db.prepare(`
        INSERT INTO users(name, email, password_hash, role)
        VALUES (?, ?, ?, 'owner') RETURNING id
      `).run(parsed.data.name, parsed.data.email, bcrypt.hashSync(parsed.data.password, 12));
      req.session.regenerate(error => {
        if (error) return next(error);
        req.session.userId = Number(result.lastInsertRowid);
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
        res.status(201).json({
          user: { name: parsed.data.name, email: parsed.data.email, role: "owner" },
          csrfToken: req.session.csrfToken
        });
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
        userUrl: "https://openidconnect.googleapis.com/v1/userinfo",
        scope: "openid email profile"
      };
    }
    if (provider === "github") {
      return {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
        authUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
        userUrl: "https://api.github.com/user",
        scope: "read:user user:email"
      };
    }
    return null;
  }

  async function oauthProfile(provider, accessToken) {
    const config = oauthConfig(provider);
    const headers = { Authorization:`Bearer ${accessToken}`, Accept:"application/json", "User-Agent":"Jaini-Food-App" };
    const userResponse = await fetch(config.userUrl, { headers });
    if (!userResponse.ok) throw new Error("Unable to read the provider profile.");
    const profile = await userResponse.json();
    let email = profile.email;
    if (provider === "github" && !email) {
      const emailResponse = await fetch("https://api.github.com/user/emails", { headers });
      if (emailResponse.ok) {
        const emails = await emailResponse.json();
        email = emails.find(item => item.primary && item.verified)?.email || emails.find(item => item.verified)?.email;
      }
    }
    if (!email) throw new Error("The provider account does not expose a verified email.");
    return {
      providerId: String(profile.sub || profile.id),
      email: email.toLowerCase(),
      name: profile.name || profile.login || "Jaini Food User"
    };
  }

  async function authenticateOAuth(provider, profile, intent) {
    const linked = await db.prepare(`
      SELECT u.id, u.name, u.email, u.role
      FROM provider_accounts p JOIN users u ON u.id=p.user_id
      WHERE p.provider=? AND p.provider_user_id=?
    `).get(provider, profile.providerId);
    let user = linked;
    if (!user) {
      user = await db.prepare("SELECT id, name, email, role FROM users WHERE email=?").get(profile.email);
      if (user) {
        await db.prepare(`
          INSERT INTO provider_accounts(provider, provider_user_id, user_id)
          VALUES (?, ?, ?) ON CONFLICT(provider, provider_user_id) DO NOTHING
        `).run(provider, profile.providerId, user.id);
      } else {
        if (intent === "owner") throw new Error("No owner account matches this provider email.");
        const result = await db.prepare(`
          INSERT INTO users(name, email, password_hash, role)
          VALUES (?, ?, ?, 'customer') RETURNING id
        `).run(profile.name, profile.email, bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 12));
        user = { id:Number(result.lastInsertRowid), name:profile.name, email:profile.email, role:"customer" };
        await db.prepare(`
          INSERT INTO provider_accounts(provider, provider_user_id, user_id)
          VALUES (?, ?, ?)
        `).run(provider, profile.providerId, user.id);
      }
    }
    if (intent === "owner" && user.role !== "owner") {
      throw new Error("This provider account does not have owner access.");
    }
    return user;
  }

  app.get("/api/auth/oauth/:provider/start", (req, res) => {
    const provider = req.params.provider;
    const config = oauthConfig(provider);
    const intent = req.query.role === "owner" ? "owner" : "customer";
    if (!config?.clientId) return res.status(503).send("OAuth provider is not configured.");
    const state = crypto.randomBytes(32).toString("hex");
    req.session.oauthState = state;
    req.session.oauthIntent = intent;
    const redirectUri = `${appBaseOrigin}/api/auth/oauth/${provider}/callback`;
    const params = new URLSearchParams({
      client_id:config.clientId,
      redirect_uri:redirectUri,
      response_type:"code",
      scope:config.scope,
      state
    });
    if (provider === "google") params.set("prompt", "select_account");
    res.redirect(`${config.authUrl}?${params}`);
  });

  app.get("/api/auth/oauth/:provider/callback", async (req, res, next) => {
    try {
      const provider = req.params.provider;
      const config = oauthConfig(provider);
      if (!config?.clientId || !config.clientSecret) return res.status(503).send("OAuth provider is not configured.");
      if (!req.query.state || req.query.state !== req.session.oauthState) return res.status(400).send("Invalid OAuth state.");
      if (!req.query.code) return res.status(400).send("OAuth authorization was not completed.");
      const redirectUri = `${appBaseOrigin}/api/auth/oauth/${provider}/callback`;
      const tokenResponse = await fetch(config.tokenUrl, {
        method:"POST",
        headers:{ Accept:"application/json", "Content-Type":"application/x-www-form-urlencoded" },
        body:new URLSearchParams({
          client_id:config.clientId,
          client_secret:config.clientSecret,
          code:req.query.code,
          redirect_uri:redirectUri,
          grant_type:"authorization_code"
        })
      });
      const tokenData = await tokenResponse.json();
      if (!tokenData.access_token) throw new Error("OAuth provider rejected the authorization.");
      const profile = await oauthProfile(provider, tokenData.access_token);
      const intent = req.session.oauthIntent || "customer";
      const user = await authenticateOAuth(provider, profile, intent);
      req.session.regenerate(error => {
        if (error) return next(error);
        req.session.userId = user.id;
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
        res.redirect(intent === "owner" ? "/admin" : "/account");
      });
    } catch (error) {
      res.redirect(`/login?oauth_error=${encodeURIComponent(error.message)}`);
    }
  });

  app.post("/api/auth/forgot-password", authLimiter, async (req, res) => {
    const schema = z.object({ email:z.string().trim().email().max(120).transform(value => value.toLowerCase()) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid email." });
    const user = await db.prepare("SELECT id FROM users WHERE email=?").get(parsed.data.email);
    if (user) {
      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      await db.prepare(`
        INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
        VALUES (?, ?, NOW() + INTERVAL '30 minutes')
      `).run(user.id, tokenHash);
      const resetUrl = `${appBaseOrigin}/reset-password?token=${token}`;
      if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
        const transporter = nodemailer.createTransport({
          host:process.env.SMTP_HOST,
          port:Number(process.env.SMTP_PORT || 587),
          secure:String(process.env.SMTP_SECURE || "false").toLowerCase() === "true",
          auth:{ user:process.env.SMTP_USER, pass:process.env.SMTP_PASS }
        });
        await transporter.sendMail({
          from:process.env.MAIL_FROM || "Jaini Food <no-reply@example.com>",
          to:parsed.data.email,
          subject:"Reset your Jaini Food password",
          text:`Reset your password: ${resetUrl}`,
          html:`<p>Reset your Jaini Food password:</p><p><a href="${resetUrl}">${resetUrl}</a></p>`
        });
      } else if (!production) {
        console.log(`Development password reset link: ${resetUrl}`);
      }
    }
    res.json({ ok:true, message:"If the account exists, password reset instructions have been sent." });
  });

  app.post("/api/auth/reset-password", authLimiter, async (req, res) => {
    const schema = z.object({ token:z.string().min(40).max(100), password:z.string().min(8).max(72) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid reset details." });
    const tokenHash = crypto.createHash("sha256").update(parsed.data.token).digest("hex");
    const reset = await db.prepare(`
      SELECT user_id FROM password_reset_tokens
      WHERE token_hash=? AND used_at IS NULL AND expires_at > NOW()
    `).get(tokenHash);
    if (!reset) return res.status(400).json({ error: "Reset link is invalid or expired." });
    await db.transaction(async tx => {
      await tx.prepare("UPDATE users SET password_hash=? WHERE id=?")
        .run(bcrypt.hashSync(parsed.data.password, 12), reset.user_id);
      await tx.prepare("UPDATE password_reset_tokens SET used_at=NOW() WHERE token_hash=?")
        .run(tokenHash);
    });
    res.json({ ok:true });
  });

  app.post("/api/auth/login", authLimiter, async (req, res, next) => {
    try {
      const schema = z.object({
        email: z.string().trim().email().max(120).transform(value => value.toLowerCase()),
        password: z.string().min(8).max(72)
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid login details." });
      const user = await db.prepare("SELECT * FROM users WHERE email = ?").get(parsed.data.email);
      if (!user || !bcrypt.compareSync(parsed.data.password, user.password_hash)) {
        return res.status(401).json({ error: "Email or password is incorrect." });
      }
      req.session.regenerate(error => {
        if (error) return next(error);
        req.session.userId = user.id;
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
        res.json({
          user: { id: user.id, name: user.name, email: user.email, role: user.role },
          csrfToken: req.session.csrfToken
        });
      });
    } catch (error) {
      next(error);
    }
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
    await db.transaction(async tx => {
      for (const [key, value] of Object.entries(parsed.data)) {
        await tx.prepare(`
          INSERT INTO settings(key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).run(key, value);
      }
    });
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
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1 || !req.file) return res.status(400).json({ error: "A valid dish image is required." });
      const { fileTypeFromBuffer } = await import("file-type");
      const type = await fileTypeFromBuffer(req.file.buffer);
      if (!type || !["image/jpeg", "image/png", "image/webp"].includes(type.mime)) {
        return res.status(400).json({ error: "The uploaded file signature is not a supported image." });
      }
      const filename = `${crypto.randomUUID()}.${type.ext}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, filename), req.file.buffer, { flag: "wx" });
      const result = await db.prepare("UPDATE dishes SET image_url=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(`/uploads/${filename}`, id);
      if (!result.changes) {
        fs.unlinkSync(path.join(UPLOAD_DIR, filename));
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
      const order = await db.transaction(async tx => {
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
      res.status(201).json({ order });
    } catch (error) {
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

  app.use("/uploads", express.static(UPLOAD_DIR, {
    dotfiles: "deny",
    index: false,
    maxAge: "1d"
  }));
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

  app.use((req, res, next) => {
    if (req.method === "GET" && !req.path.startsWith("/api")) {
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
