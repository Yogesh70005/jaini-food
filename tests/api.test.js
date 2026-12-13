"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { createApp } = require("../server");

let app;
const suffix = Date.now();

before(async () => {
  app = await createApp({
    production: false,
    database: "jaini_food_test",
    password: process.env.PGPASSWORD,
    sessionSecret: "test-session-secret-that-is-long-enough",
    ownerEmail: "owner@example.test",
    ownerPassword: "OwnerPassword123!",
    origin: "http://localhost",
    emailOtpRequired:false,
    deliverEmail:async () => {}
  });
});

async function csrf(agent) {
  const response = await agent.get("/api/csrf-token").expect(200);
  return response.body.token;
}

test("customer cannot create dishes and owner can manage dishes", async () => {
  const customer = request.agent(app);
  let token = await csrf(customer);
  await customer.post("/api/auth/register")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Test Customer", email:`customer-${suffix}@example.test`, password:"CustomerPass123!" })
    .expect(201);

  token = await csrf(customer);
  await customer.post("/api/admin/dishes")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Test Dish", description:"Test description", price:149, category:"Test" })
    .expect(403);

  const owner = request.agent(app);
  token = await csrf(owner);
  await owner.post("/api/auth/login")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ email:"owner@example.test", password:"OwnerPassword123!" })
    .expect(200);

  token = await csrf(owner);
  const created = await owner.post("/api/admin/dishes")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Test Dish", description:"Test description", price:149, category:"Test" })
    .expect(201);

  token = await csrf(owner);
  await owner.put(`/api/admin/dishes/${created.body.dish.id}`)
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Updated Dish", description:"Updated description", price:159, category:"Test" })
    .expect(200);

  token = await csrf(owner);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await owner.post(`/api/admin/dishes/${created.body.dish.id}/photo`)
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .attach("photo", png, { filename:"dish.png", contentType:"image/png" })
    .expect(200);

  token = await csrf(owner);
  await owner.delete(`/api/admin/dishes/${created.body.dish.id}`)
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .expect(200);
});

test("only an authenticated owner can create another admin account", async () => {
  const anonymous = request.agent(app);
  let token = await csrf(anonymous);
  await anonymous.post("/api/auth/admin-register")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({
      name:"Unapproved Owner",
      email:`unapproved-owner-${suffix}@example.test`,
      password:"SecondOwnerPass123!"
    })
    .expect(401);

  const customer = request.agent(app);
  token = await csrf(customer);
  await customer.post("/api/auth/register")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Regular Customer", email:`regular-${suffix}@example.test`, password:"CustomerPass123!" })
    .expect(201);
  token = await csrf(customer);
  await customer.post("/api/auth/admin-register")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({
      name:"Unapproved Owner",
      email:`unapproved-owner-${suffix}@example.test`,
      password:"SecondOwnerPass123!"
    })
    .expect(403);

  const owner = request.agent(app);
  token = await csrf(owner);
  await owner.post("/api/auth/login")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ email:"owner@example.test", password:"OwnerPassword123!" })
    .expect(200);
  token = await csrf(owner);
  const created = await owner.post("/api/auth/admin-register")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({
      name:"Second Owner",
      email:`second-owner-${suffix}@example.test`,
      password:"SecondOwnerPass123!"
    })
    .expect(201);
  assert.equal(created.body.user.role, "owner");
  assert.equal((await owner.get("/api/auth/me").expect(200)).body.user.email, "owner@example.test");
});

test("forgot-password returns a generic response and rejects invalid reset links", async () => {
  const customer = request.agent(app);
  let token = await csrf(customer);
  await customer.post("/api/auth/forgot-password")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ email:`missing-${suffix}@example.test` })
    .expect(200);

  token = await csrf(customer);
  await customer.post("/api/auth/reset-password")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ token:"invalid-reset-token-value", password:"NewPassword123!" })
    .expect(400);
});

test("customer reviews and server-calculated checkout are enforced", async () => {
  const customer = request.agent(app);
  let token = await csrf(customer);
  await customer.post("/api/auth/register")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Order Customer", email:`order-${suffix}@example.test`, password:"CustomerPass123!" })
    .expect(201);

  token = await csrf(customer);
  const dish = await customer.post("/api/admin/dishes")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Forbidden Dish", description:"Forbidden", price:100, category:"Test" })
    .expect(403);
  assert.equal(dish.body.error, "Owner access required.");

  const owner = request.agent(app);
  token = await csrf(owner);
  await owner.post("/api/auth/login")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ email:"owner@example.test", password:"OwnerPassword123!" })
    .expect(200);
  token = await csrf(owner);
  const settings = await owner.get("/api/admin/settings")
    .set("Origin", "http://localhost")
    .expect(200);
  token = await csrf(owner);
  await owner.put("/api/admin/settings")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ ...settings.body.settings, delivery_fee:"30", tax_percent:"5" })
    .expect(200);
  token = await csrf(owner);
  const created = await owner.post("/api/admin/dishes")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ name:"Review Dish", description:"Review description", price:149, category:"Test" })
    .expect(201);

  token = await csrf(customer);
  await customer.post(`/api/dishes/${created.body.dish.id}/reviews`)
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ rating:5, comment:"Fresh and delicious." })
    .expect(201);

  token = await csrf(customer);
  const order = await customer.post("/api/orders")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .set("Idempotency-Key", `test-order-key-${suffix}`)
    .send({
      customerName:"Order Customer",
      phone:"9876543210",
      address:"Raza Colony Nimbahera",
      orderType:"delivery",
      paymentMethod:"cash",
      items:[{ id:created.body.dish.id, quantity:1 }]
    })
    .expect(201);
  assert.equal(order.body.order.subtotal, 149);
  assert.equal(order.body.order.total, 186);

  token = await csrf(customer);
  await customer.post("/api/orders")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({
      customerName:"Order Customer",
      phone:"9876543210",
      address:"Raza Colony Nimbahera",
      orderType:"delivery",
      paymentMethod:"cash",
      items:[{ id:created.body.dish.id, quantity:-1 }]
    })
    .expect(400);
});

test("owner settings and public reservation requests are server-controlled", async () => {
  const owner = request.agent(app);
  let token = await csrf(owner);
  await owner.post("/api/auth/login")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({ email:"owner@example.test", password:"OwnerPassword123!" })
    .expect(200);

  token = await csrf(owner);
  const settings = await owner.get("/api/admin/settings")
    .set("Origin", "http://localhost")
    .expect(200);
  const body = {
    ...settings.body.settings,
    opening_hours:"Monday–Sunday · 7:00 AM–11:30 PM",
    delivery_fee:"35",
    tax_percent:"6"
  };
  token = await csrf(owner);
  await owner.put("/api/admin/settings")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send(body)
    .expect(200);

  const publicSettings = await request(app).get("/api/settings")
    .set("Origin", "http://localhost")
    .expect(200);
  assert.equal(publicSettings.body.settings.opening_hours, "Monday–Sunday · 7:00 AM–11:30 PM");

  const customer = request.agent(app);
  token = await csrf(customer);
  const reservation = await customer.post("/api/reservations")
    .set("Origin", "http://localhost")
    .set("X-CSRF-Token", token)
    .send({
      customerName:"Test Guest",
      phone:"9876543210",
      date:"2030-12-20",
      time:"18:30",
      guests:4,
      requests:"Birthday table"
    })
    .expect(201);
  assert.equal(reservation.body.reservation.status, "pending");

  token = await csrf(owner);
  const reservations = await owner.get("/api/admin/reservations")
    .set("Origin", "http://localhost")
    .expect(200);
  assert.ok(reservations.body.reservations.some(item => item.customer_name === "Test Guest"));
});

test("Firebase Google sign-in verifies tokens and keeps owner access separate", async () => {
  const projectId = "jaini-food-firebase-test";
  const webConfig = {
    apiKey:"test-public-api-key",
    authDomain:`${projectId}.firebaseapp.com`,
    projectId,
    storageBucket:`${projectId}.firebasestorage.app`,
    messagingSenderId:"123456789",
    appId:"1:123456789:web:abcdef"
  };
  const identities = new Map([
    ["customer", {
      uid:`firebase-customer-${suffix}`,
      email:`firebase-customer-${suffix}@example.test`,
      email_verified:true,
      name:"Firebase Customer",
      firebase:{ sign_in_provider:"google.com", identities:{ "google.com":[`google-customer-${suffix}`] } }
    }],
    ["unverified", {
      uid:`firebase-unverified-${suffix}`,
      email:`firebase-unverified-${suffix}@example.test`,
      email_verified:false,
      firebase:{ sign_in_provider:"google.com" }
    }],
    ["owner", {
      uid:`firebase-owner-${suffix}`,
      email:"owner@example.test",
      email_verified:true,
      name:"Cafe Owner",
      firebase:{ sign_in_provider:"google.com", identities:{ "google.com":[`google-owner-${suffix}`] } }
    }]
  ]);
  const verificationCalls = [];
  const firebaseApp = await createApp({
    production:false,
    database:"jaini_food_test",
    password:process.env.PGPASSWORD,
    sessionSecret:"test-firebase-session-secret-that-is-long-enough",
    ownerEmail:"owner@example.test",
    ownerPassword:"OwnerPassword123!",
    origin:"http://localhost",
    firebaseWebConfig:webConfig,
    firebaseAuthVerifier:{
      async verifyIdToken(token, checkRevoked) {
        verificationCalls.push({ token, checkRevoked });
        const key = token.slice(0, token.indexOf("-credential"));
        const identity = identities.get(key);
        if (!identity) throw new Error("Invalid test token.");
        return identity;
      }
    }
  });

  try {
    const config = await request(firebaseApp).get("/api/auth/firebase/config").expect(200);
    assert.equal(config.body.enabled, true);
    assert.equal(config.body.config.projectId, projectId);
    assert.deepEqual(Object.keys(config.body.config).sort(), [
      "apiKey",
      "appId",
      "authDomain",
      "messagingSenderId",
      "projectId",
      "storageBucket"
    ]);

    const unverifiedAgent = request.agent(firebaseApp);
    let token = await csrf(unverifiedAgent);
    await unverifiedAgent.post("/api/auth/firebase/google")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ idToken:"unverified-credential".padEnd(120, "x"), intent:"customer" })
      .expect(401);
    assert.equal((await unverifiedAgent.get("/api/auth/me").expect(200)).body.user, null);

    const customer = request.agent(firebaseApp);
    token = await csrf(customer);
    const customerLogin = await customer.post("/api/auth/firebase/google")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ idToken:"customer-credential".padEnd(120, "x"), intent:"customer" })
      .expect(200);
    assert.equal(customerLogin.body.user.role, "customer");
    assert.equal(customerLogin.body.user.email, `firebase-customer-${suffix}@example.test`);

    const customerAsOwner = request.agent(firebaseApp);
    token = await csrf(customerAsOwner);
    await customerAsOwner.post("/api/auth/firebase/google")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ idToken:"customer-credential".padEnd(120, "x"), intent:"owner" })
      .expect(403);
    assert.equal((await customerAsOwner.get("/api/auth/me").expect(200)).body.user, null);

    const owner = request.agent(firebaseApp);
    token = await csrf(owner);
    await owner.post("/api/auth/firebase/google")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ idToken:"owner-credential".padEnd(120, "x"), intent:"customer" })
      .expect(403);
    assert.equal((await owner.get("/api/auth/me").expect(200)).body.user, null);

    token = await csrf(owner);
    const ownerLogin = await owner.post("/api/auth/firebase/google")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ idToken:"owner-credential".padEnd(120, "x"), intent:"owner" })
      .expect(200);
    assert.equal(ownerLogin.body.user.role, "owner");
    assert.ok(verificationCalls.every(call => call.checkRevoked === true));
  } finally {
    await firebaseApp.locals.db.close();
  }
});

test("registration and password login require expiring, single-use email OTPs", async () => {
  const sentCodes = [];
  const otpApp = await createApp({
    production:false,
    database:"jaini_food_test",
    password:process.env.PGPASSWORD,
    sessionSecret:"test-otp-session-secret-that-is-long-enough",
    ownerEmail:"owner@example.test",
    ownerPassword:"OwnerPassword123!",
    origin:"http://localhost",
    emailOtpRequired:true,
    deliverEmail:async message => {
      sentCodes.push(message.text.match(/\b\d{6}\b/)[0]);
    }
  });

  try {
    const owner = request.agent(otpApp);
    let token = await csrf(owner);
    const pending = await owner.post("/api/auth/login")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ email:"owner@example.test", password:"OwnerPassword123!", intent:"owner" })
      .expect(200);
    assert.equal(pending.body.requiresOtp, true);
    assert.equal((await owner.get("/api/auth/me").expect(200)).body.user, null);
    assert.equal(sentCodes.length, 1);

    token = await csrf(owner);
    const wrongCode = sentCodes[0] === "000000" ? "000001" : "000000";
    await owner.post("/api/auth/verify-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ code:wrongCode })
      .expect(400);

    token = await csrf(owner);
    await owner.post("/api/auth/resend-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({})
      .expect(429);
    await otpApp.locals.db.prepare(`
      UPDATE email_otp_challenges
      SET last_sent_at=NOW() - INTERVAL '61 seconds'
      WHERE email=? AND purpose='login' AND used_at IS NULL
    `).run("owner@example.test");
    token = await csrf(owner);
    await owner.post("/api/auth/resend-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({})
      .expect(200);
    assert.equal(sentCodes.length, 2);

    token = await csrf(owner);
    await owner.post("/api/auth/verify-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ code:sentCodes[1] })
      .expect(200)
      .then(response => assert.equal(response.body.user.role, "owner"));

    token = await csrf(owner);
    await owner.post("/api/auth/verify-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ code:sentCodes[1] })
      .expect(400);

    const adminEmail = `otp-admin-${suffix}@example.test`;
    token = await csrf(owner);
    const adminRegistration = await owner.post("/api/auth/admin-register")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ name:"OTP Admin", email:adminEmail, password:"AdminPass123!" })
      .expect(202);
    assert.equal(adminRegistration.body.requiresOtp, true);
    assert.equal((await owner.get("/api/auth/me").expect(200)).body.user.role, "owner");
    token = await csrf(owner);
    await owner.post("/api/auth/verify-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ code:sentCodes[2] })
      .expect(201)
      .then(response => assert.equal(response.body.createdAdmin, true));
    assert.equal((await owner.get("/api/auth/me").expect(200)).body.user.role, "owner");
    const verifiedAdmin = await otpApp.locals.db.prepare("SELECT email_verified, role FROM users WHERE email=?").get(adminEmail);
    assert.equal(verifiedAdmin.email_verified, true);
    assert.equal(verifiedAdmin.role, "owner");

    const customerEmail = `otp-customer-${suffix}@example.test`;
    const customer = request.agent(otpApp);
    token = await csrf(customer);
    const registration = await customer.post("/api/auth/register")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ name:"OTP Customer", email:customerEmail, password:"CustomerPass123!" })
      .expect(202);
    assert.equal(registration.body.requiresOtp, true);
    assert.equal((await customer.get("/api/auth/me").expect(200)).body.user, null);
    assert.equal(sentCodes.length, 4);

    token = await csrf(customer);
    await customer.post("/api/auth/verify-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ code:sentCodes[3] })
      .expect(201)
      .then(response => assert.equal(response.body.registered, true));
    const verifiedCustomer = await otpApp.locals.db.prepare("SELECT email_verified FROM users WHERE email=?").get(customerEmail);
    assert.equal(verifiedCustomer.email_verified, true);

    token = await csrf(customer);
    await customer.post("/api/auth/register")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ name:"OTP Customer", email:customerEmail, password:"CustomerPass123!" })
      .expect(409);

    await otpApp.locals.db.prepare(`
      UPDATE email_otp_challenges
      SET last_sent_at=NOW() - INTERVAL '61 seconds'
      WHERE email=? AND purpose='registration'
    `).run(customerEmail);
    const customerAgain = request.agent(otpApp);
    token = await csrf(customerAgain);
    await customerAgain.post("/api/auth/login")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ email:customerEmail, password:"CustomerPass123!", intent:"customer" })
      .expect(200);
    await otpApp.locals.db.prepare(`
      UPDATE email_otp_challenges
      SET expires_at=NOW() - INTERVAL '1 second'
      WHERE email=? AND purpose='login' AND used_at IS NULL
    `).run(customerEmail);
    token = await csrf(customerAgain);
    await customerAgain.post("/api/auth/verify-email-otp")
      .set("Origin", "http://localhost")
      .set("X-CSRF-Token", token)
      .send({ code:sentCodes[4] })
      .expect(400);
  } finally {
    await otpApp.locals.db.close();
  }
});

after(async () => {
  if (app) await app.locals.db.close();
});
