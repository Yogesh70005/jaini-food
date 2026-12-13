"use strict";

require("dotenv").config();

const path = require("path");
const Database = require("better-sqlite3");
const { initializeDatabase } = require("./db");

async function migrate() {
  const sqlitePath = path.resolve(process.env.SQLITE_PATH || "./data/brew-bite.sqlite");
  const sqlite = new Database(sqlitePath, { readonly: true });
  const pg = await initializeDatabase({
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
    const tables = [
      ["users", "id,name,email,password_hash,role,created_at"],
      ["dishes", "id,name,description,price,category,image_url,created_by,created_at,updated_at"],
      ["reviews", "id,dish_id,user_id,rating,comment,created_at"],
      ["orders", "id,user_id,customer_name,phone,address,order_type,status,subtotal,delivery_fee,tax,total,payment_method,payment_status,idempotency_key,created_at"],
      ["order_items", "id,order_id,dish_id,dish_name,quantity,unit_price,line_total"],
      ["settings", "key,value,updated_at"],
      ["reservations", "id,customer_name,phone,reservation_date,reservation_time,guests,requests,status,created_at"]
    ];

    for (const [table, columns] of tables) {
      const columnList = columns.split(",");
      const rows = sqlite.prepare(`SELECT ${columns} FROM ${table}`).all();
      for (const row of rows) {
        const placeholders = columnList.map((_, index) => `?`).join(",");
        const update = table === "settings"
          ? " ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
          : " ON CONFLICT DO NOTHING";
        await pg.prepare(`
          INSERT INTO ${table}(${columns}) VALUES (${placeholders})${update}
        `).run(...columnList.map(column => row[column]));
      }
      console.log(`${table}: ${rows.length} rows migrated`);
    }

    const sequences = ["users", "dishes", "reviews", "order_items", "reservations"];
    for (const table of sequences) {
      await pg.query(`
        SELECT setval(pg_get_serial_sequence('${table}', 'id'),
          COALESCE((SELECT MAX(id) FROM ${table}), 1), true)
      `);
    }

    console.log("SQLite data migrated to PostgreSQL without deleting existing records.");
  } finally {
    sqlite.close();
    await pg.close();
  }
}

migrate().catch(error => {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
});
