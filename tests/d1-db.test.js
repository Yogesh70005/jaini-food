"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const SqliteDatabase = require("better-sqlite3");
const request = require("supertest");
const { createApp } = require("../server");
const { D1Database, initializeD1Database, toD1Sql } = require("../d1-db");

function createD1Binding(sqlite) {
  function resultFor(sql, params) {
    const before = sqlite.prepare("SELECT total_changes() AS count").get().count;
    const statement = sqlite.prepare(sql);
    const rows = /\bRETURNING\b/i.test(sql) || /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)
      ? statement.all(...params)
      : [];
    const runResult = rows.length || /\bRETURNING\b/i.test(sql)
      ? null
      : statement.run(...params);
    const after = sqlite.prepare("SELECT total_changes() AS count").get().count;
    const lastRowId = runResult?.lastInsertRowid
      || sqlite.prepare("SELECT last_insert_rowid() AS id").get().id;
    return {
      results:rows,
      meta:{ changes:after - before, last_row_id:lastRowId }
    };
  }

  function prepared(sql, params = []) {
    return {
      sql,
      params,
      bind(...values) {
        return prepared(sql, values);
      },
      all() {
        return resultFor(sql, params);
      },
      first() {
        return sqlite.prepare(sql).get(...params);
      },
      run() {
        return resultFor(sql, params);
      }
    };
  }

  return {
    prepare(sql) {
      return prepared(sql);
    },
    batch(statements) {
      return sqlite.transaction(() => statements.map(statement =>
        resultFor(statement.sql, statement.params)
      ))();
    }
  };
}

function createMigratedDatabase() {
  const sqlite = new SqliteDatabase(":memory:");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(fs.readFileSync(path.join(__dirname, "..", "migrations", "0001_init.sql"), "utf8"));
  sqlite.exec(fs.readFileSync(path.join(__dirname, "..", "migrations", "0002_system_state.sql"), "utf8"));
  return { sqlite, binding:createD1Binding(sqlite) };
}

test("D1 SQL conversion adapts PostgreSQL timestamp, count, and locking syntax", () => {
  assert.equal(
    toD1Sql("SELECT COUNT(*)::int AS count FROM sessions WHERE expires_at > NOW() - INTERVAL '1 day' FOR UPDATE"),
    "SELECT CAST(COUNT(*) AS INTEGER) AS count FROM sessions WHERE expires_at > datetime('now', '-1 day')"
  );
  assert.throws(() => toD1Sql("SELECT pg_advisory_xact_lock(hashtext(?))"), /not supported by Cloudflare D1/);
});

test("D1 adapter returns rows and change metadata for prepared statements", async () => {
  const { sqlite, binding } = createMigratedDatabase();
  const db = new D1Database(binding);
  try {
    const insert = await db.prepare(`
      INSERT INTO users(name, email, password_hash) VALUES (?, ?, ?)
      RETURNING id, email
    `).get("Test User", "test@example.test", "hash");
    assert.equal(insert.email, "test@example.test");

    const update = await db.prepare("UPDATE users SET email_verified=TRUE WHERE id=? RETURNING id")
      .run(insert.id);
    assert.equal(update.changes, 1);
    assert.equal(update.rows[0].id, insert.id);
    assert.equal((await db.prepare("SELECT email_verified FROM users WHERE id=?").get(insert.id)).email_verified, 1);
  } finally {
    sqlite.close();
  }
});

test("D1 batch rolls back all writes when a statement violates a constraint", async () => {
  const { sqlite, binding } = createMigratedDatabase();
  const db = new D1Database(binding);
  try {
    await assert.rejects(db.batch([
      {
        sql:"INSERT INTO users(name, email, password_hash) VALUES (?, ?, ?)",
        params:["Valid User", "valid@example.test", "hash"]
      },
      {
        sql:"INSERT INTO users(name, email, password_hash) VALUES (?, ?, ?)",
        params:["x", "invalid@example.test", "hash"]
      }
    ]));
    assert.equal(await db.prepare("SELECT COUNT(*) AS count FROM users").get().then(row => row.count), 0);
  } finally {
    sqlite.close();
  }
});

test("D1 initializer provisions the owner and seeds the menu once", async () => {
  const { sqlite, binding } = createMigratedDatabase();
  try {
    const options = {
      d1:binding,
      skipSchemaInitialization:true,
      ownerEmail:"owner@example.test",
      ownerPassword:"OwnerPassword123!",
      seed:true
    };
    const db = await initializeD1Database(options, {
      initialDishes:[
        ["Test Dish", "A test description.", 125, "Test", "https://example.test/dish.png"],
        ["Another Dish", "Another test description.", 135, "Test", "https://example.test/another.png"]
      ],
      initialSettings:{ cafe_name:"Jaini Food" }
    });
    await initializeD1Database(options, {
      initialDishes:[
        ["Test Dish", "A test description.", 125, "Test", "https://example.test/dish.png"],
        ["Another Dish", "Another test description.", 135, "Test", "https://example.test/another.png"]
      ],
      initialSettings:{ cafe_name:"Jaini Food" }
    });

    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM users").get()).count, 1);
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM dishes").get()).count, 2);
    assert.equal((await db.prepare("SELECT value FROM settings WHERE key=?").get("cafe_name")).value, "Jaini Food");
  } finally {
    sqlite.close();
  }
});

test("D1 OTP registration and order retries work through the app", async () => {
  const { sqlite, binding } = createMigratedDatabase();
  const sentEmails = [];
  try {
    const app = await createApp({
      dialect:"d1",
      d1:binding,
      skipDatabaseSetup:true,
      ownerEmail:"owner@example.test",
      ownerPassword:"OwnerPassword123!",
      sessionSecret:"d1-app-test-session-secret-123456789",
      production:false,
      disableLocalUploads:true,
      emailOtpRequired:true,
      deliverEmail:async message => sentEmails.push(message),
      firebaseWebConfig:{}
    });
    const agent = request.agent(app);
    const csrf = await agent.get("/api/csrf-token");
    const registration = await agent.post("/api/auth/register")
      .set("X-CSRF-Token", csrf.body.token)
      .send({
        name:"Test Customer",
        email:"customer@example.test",
        password:"CustomerPassword123!"
      });

    assert.equal(registration.status, 202);
    const code = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    const verification = await agent.post("/api/auth/verify-email-otp")
      .set("X-CSRF-Token", registration.body.csrfToken)
      .send({ code });
    assert.equal(verification.status, 201);
    assert.equal(verification.body.user.email, "customer@example.test");

    const dish = sqlite.prepare("SELECT id FROM dishes LIMIT 1").get();
    const orderRequest = agent.post("/api/orders")
      .set("X-CSRF-Token", verification.body.csrfToken)
      .set("Idempotency-Key", "d1-order-retry-test")
      .send({
        customerName:"Test Customer",
        phone:"+911234567890",
        orderType:"pickup",
        paymentMethod:"cash",
        items:[{ id:dish.id, quantity:1 }]
      });
    const firstOrder = await orderRequest;
    const retryOrder = await agent.post("/api/orders")
      .set("X-CSRF-Token", verification.body.csrfToken)
      .set("Idempotency-Key", "d1-order-retry-test")
      .send({
        customerName:"Test Customer",
        phone:"+911234567890",
        orderType:"pickup",
        paymentMethod:"cash",
        items:[{ id:dish.id, quantity:1 }]
      });

    assert.equal(firstOrder.status, 201);
    assert.equal(retryOrder.status, 200);
    assert.equal(retryOrder.body.order.id, firstOrder.body.order.id);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM order_items").get().count, 1);
  } finally {
    sqlite.close();
  }
});

test("Firebase email/password sessions let verified customers sign up without SMTP", async () => {
  const { sqlite, binding } = createMigratedDatabase();
  const verifiedToken = "verified-firebase-customer-token".padEnd(120, "x");
  const unverifiedToken = "unverified-firebase-customer-token".padEnd(120, "x");
  const ownerToken = "verified-firebase-owner-token".padEnd(120, "x");
  const tokens = new Map([
    [verifiedToken, {
      uid:"firebase-customer-1",
      email:"customer@example.test",
      email_verified:true,
      name:"Firebase Customer",
      firebase:{ sign_in_provider:"password" }
    }],
    [unverifiedToken, {
      uid:"firebase-customer-2",
      email:"unverified@example.test",
      email_verified:false,
      name:"Unverified Customer",
      firebase:{ sign_in_provider:"password" }
    }],
    [ownerToken, {
      uid:"firebase-owner-1",
      email:"owner@example.test",
      email_verified:true,
      name:"Firebase Owner",
      firebase:{ sign_in_provider:"password" }
    }]
  ]);
  try {
    const app = await createApp({
      dialect:"d1",
      d1:binding,
      skipDatabaseSetup:true,
      ownerEmail:"owner@example.test",
      ownerPassword:"OwnerPassword123!",
      sessionSecret:"d1-firebase-customer-session-secret",
      production:false,
      disableLocalUploads:true,
      firebaseWebConfig:{
        apiKey:"test-public-api-key",
        authDomain:"jaini-food-test.firebaseapp.com",
        projectId:"jaini-food-test",
        appId:"1:123456789:web:abcdef"
      },
      firebaseAuthVerifier:{
        async verifyIdToken(token, checkRevoked) {
          assert.equal(checkRevoked, true);
          const identity = tokens.get(token);
          if (!identity) throw new Error("Invalid test token.");
          return identity;
        }
      }
    });

    const customer = request.agent(app);
    const config = await customer.get("/api/auth/firebase/config").expect(200);
    assert.equal(config.body.enabled, true);

    let csrf = await customer.get("/api/csrf-token").expect(200);
    const created = await customer.post("/api/auth/firebase/session")
      .set("X-CSRF-Token", csrf.body.token)
      .send({ idToken:verifiedToken, intent:"customer" })
      .expect(200);
    assert.equal(created.body.user.email, "customer@example.test");
    assert.equal(created.body.user.role, "customer");
    assert.equal((await customer.get("/api/auth/me").expect(200)).body.user.email, "customer@example.test");
    assert.equal((await app.locals.db.prepare("SELECT COUNT(*) AS count FROM users WHERE email = ?").get("customer@example.test")).count, 1);
    assert.equal((await app.locals.db.prepare("SELECT provider FROM provider_accounts").get()).provider, "firebase-password");

    const unverified = request.agent(app);
    csrf = await unverified.get("/api/csrf-token").expect(200);
    await unverified.post("/api/auth/firebase/session")
      .set("X-CSRF-Token", csrf.body.token)
      .send({ idToken:unverifiedToken, intent:"customer" })
      .expect(401);
    assert.equal((await unverified.get("/api/auth/me").expect(200)).body.user, null);
    assert.equal((await app.locals.db.prepare("SELECT COUNT(*) AS count FROM users WHERE email = ?").get("unverified@example.test")).count, 0);

    const ownerAttempt = request.agent(app);
    csrf = await ownerAttempt.get("/api/csrf-token").expect(200);
    await ownerAttempt.post("/api/auth/firebase/session")
      .set("X-CSRF-Token", csrf.body.token)
      .send({ idToken:ownerToken, intent:"customer" })
      .expect(403);
    assert.equal((await ownerAttempt.get("/api/auth/me").expect(200)).body.user, null);
  } finally {
    sqlite.close();
  }
});

test("Firebase web configuration remains enabled when deployment variables are absent", async () => {
  const { sqlite, binding } = createMigratedDatabase();
  const firebaseEnvKeys = [
    "FIREBASE_API_KEY",
    "FIREBASE_AUTH_DOMAIN",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_STORAGE_BUCKET",
    "FIREBASE_MESSAGING_SENDER_ID",
    "FIREBASE_APP_ID"
  ];
  const previousValues = new Map(firebaseEnvKeys.map(key => [key, process.env[key]]));
  firebaseEnvKeys.forEach(key => { delete process.env[key]; });

  try {
    const app = await createApp({
      dialect:"d1",
      d1:binding,
      skipDatabaseSetup:true,
      ownerEmail:"owner@example.test",
      ownerPassword:"OwnerPassword123!",
      sessionSecret:"d1-firebase-default-config-secret",
      production:false,
      disableLocalUploads:true,
      firebaseAuthVerifier:{ async verifyIdToken() { throw new Error("Not used by this test."); } }
    });

    const config = await request(app).get("/api/auth/firebase/config").expect(200);
    assert.equal(config.body.enabled, true);
    assert.equal(config.body.config.projectId, "jaini-food-234f7");
    assert.match(config.headers["content-security-policy"], /script-src[^;]*https:\/\/apis\.google\.com/);
  } finally {
    for (const [key, value] of previousValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    sqlite.close();
  }
});
