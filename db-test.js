"use strict";

require("dotenv").config();
const { initializeDatabase } = require("./db");

async function testConnection() {
  const db = await initializeDatabase({
    host: process.env.PGHOST || "localhost",
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || "jaini_food",
    user: process.env.PGUSER || "postgres",
    password: process.env.PGPASSWORD,
    ownerEmail: process.env.OWNER_EMAIL,
    ownerPassword: process.env.OWNER_PASSWORD,
    seed: false
  });
  try {
    const result = await db.prepare("SELECT NOW() AS now").get();
    console.log(`PostgreSQL connected: ${result.now.toISOString()}`);
  } finally {
    await db.close();
  }
}

testConnection().catch(error => {
  console.error("PostgreSQL connection failed:", error.message);
  process.exitCode = 1;
});
