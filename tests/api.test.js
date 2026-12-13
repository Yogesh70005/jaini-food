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
    origin: "http://localhost"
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

test("admin registration creates an owner account without an invite code", async () => {
  const owner = request.agent(app);
  let token = await csrf(owner);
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

after(async () => {
  await app.locals.db.close();
});
