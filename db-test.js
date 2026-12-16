"use strict";

require("dotenv").config();
const { initializeDatabase } = require("./db");

async function testConnection() {
  const dialect = String(process.env.DB_DIALECT || "postgres").toLowerCase();
  const mysql = dialect === "mysql";
  const db = await initializeDatabase({
    dialect,
    url: mysql ? process.env.MYSQL_URL : undefined,
    host: mysql ? process.env.MYSQLHOST || process.env.MYSQL_HOST || "127.0.0.1" : process.env.PGHOST || "localhost",
    port: Number(mysql ? process.env.MYSQLPORT || process.env.MYSQL_PORT || 3306 : process.env.PGPORT || 5432),
    database: mysql
      ? process.env.MYSQLDATABASE || process.env.MYSQL_DATABASE || "jaini_food"
      : process.env.PGDATABASE || "jaini_food",
    user: mysql ? process.env.MYSQLUSER || process.env.MYSQL_USER || "root" : process.env.PGUSER || "postgres",
    password: mysql ? process.env.MYSQLPASSWORD ?? process.env.MYSQL_PASSWORD ?? "" : process.env.PGPASSWORD,
    ssl: mysql
      ? String(process.env.MYSQLSSL || "false").toLowerCase() === "true"
      : String(process.env.PGSSL || "false").toLowerCase() === "true",
    ownerEmail: process.env.OWNER_EMAIL,
    ownerPassword: process.env.OWNER_PASSWORD,
    seed: process.env.DB_SEED === "true"
  });
  try {
    const result = await db.prepare("SELECT NOW() AS now").get();
    console.log(`${dialect} connected: ${new Date(result.now).toISOString()}`);
  } finally {
    await db.close();
  }
}

testConnection().catch(error => {
  console.error(`${String(process.env.DB_DIALECT || "postgres").toLowerCase()} connection failed:`, error.message);
  process.exitCode = 1;
});
