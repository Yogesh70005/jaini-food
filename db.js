"use strict";

const bcrypt = require("bcryptjs");
const { Pool, types } = require("pg");
const { initializeMySqlDatabase, MySqlDatabase, mysqlConfig, toMySqlSql } = require("./mysql-db");
const { D1Database, initializeD1Database, toD1Sql } = require("./d1-db");

types.setTypeParser(20, value => Number(value));

const initialDishes = [
  ["Velvet Cappuccino", "Double espresso, silky milk foam and cocoa dust.", 180, "Coffee", "https://images.unsplash.com/photo-1572449043416-55f4685c9bb7?auto=format&fit=crop&w=900&q=85"],
  ["Espresso Tonic", "Bright espresso poured over tonic, citrus and ice.", 220, "Cold beverages", "https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?auto=format&fit=crop&w=900&q=85"],
  ["Masala Chai", "House chai with cardamom, ginger and fresh milk.", 110, "Tea", "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=900&q=85"],
  ["Smoked Paneer Burger", "Charred paneer, crisp lettuce, onion and house sauce.", 249, "Burgers", "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=900&q=85"],
  ["Burrata Garden Pizza", "Burrata, tomato, basil and slow-roasted vegetables.", 399, "Pizza", "https://images.unsplash.com/photo-1574071318508-1cdbab80d002?auto=format&fit=crop&w=900&q=85"],
  ["Pesto Chicken Sandwich", "Grilled chicken, pesto, mozzarella and garden greens.", 279, "Sandwiches", "https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=900&q=85"],
  ["Truffle Fries", "Crisp fries with truffle cream, parmesan and herbs.", 199, "Fast food", "https://images.unsplash.com/photo-1573080496219-bb080dd4f877?auto=format&fit=crop&w=900&q=85"],
  ["Burnt Basque Cheesecake", "Caramelised top, creamy centre and berry compote.", 229, "Desserts", "https://images.unsplash.com/photo-1578985545062-69928b1d9587?auto=format&fit=crop&w=900&q=85"]
];

const initialSettings = {
  cafe_name:"Jaini Food",
  tagline:"Coffee, comfort & conversations",
  hero_title:"A slower kind of coffee.",
  hero_subtitle:"Thoughtful coffee, comforting food and a warm corner to stay awhile.",
  about_text:"Jaini Food is a neighbourhood cafe made for unhurried mornings, lively lunches and conversations that stretch into the evening.",
  address:"78A, Raza Colony, Kalyan Chowk, Nimbahera, Rajasthan 312601",
  phone:"+918005616804",
  whatsapp:"+918005616804",
  opening_hours:"Monday–Sunday · 8:00 AM–11:30 PM",
  delivery_fee:"30",
  tax_percent:"5",
  reservation_note:"Reservation requests open WhatsApp. The cafe team confirms availability there."
};

function toPostgresSql(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

class PostgresDatabase {
  constructor(pool) {
    this.pool = pool;
  }

  async query(sql, params = []) {
    return this.pool.query(toPostgresSql(sql), params);
  }

  prepare(sql) {
    return {
      get: async (...params) => {
        const result = await this.query(sql, params);
        return result.rows[0];
      },
      all: async (...params) => {
        const result = await this.query(sql, params);
        return result.rows;
      },
      run: async (...params) => {
        const result = await this.query(sql, params);
        return {
          changes: result.rowCount,
          rowCount: result.rowCount,
          lastInsertRowid: result.rows[0]?.id,
          rows: result.rows
        };
      }
    };
  }

  async transaction(callback) {
    const client = await this.pool.connect();
    const tx = new PostgresDatabase(client);
    try {
      await client.query("BEGIN");
      const result = await callback(tx);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async close() {
    await this.pool.end();
  }
}

function postgresConfig(options = {}) {
  const host = options.host || process.env.PGHOST || "localhost";
  const port = Number(options.port || process.env.PGPORT || 5432);
  const database = options.database || process.env.PGDATABASE || "jaini_food";
  const user = options.user || process.env.PGUSER || "postgres";
  const password = options.password || process.env.PGPASSWORD;
  const useSsl = options.ssl === true || String(process.env.PGSSL || "false").toLowerCase() === "true";

  if (!password) throw new Error("PGPASSWORD is required for the local PostgreSQL connection.");

  return {
    host,
    port,
    database,
    user,
    password,
    ssl: useSsl ? { rejectUnauthorized:false } : false
  };
}

async function initializeDatabase(options = {}) {
  const dialect = String(options.dialect || process.env.DB_DIALECT || "postgres").toLowerCase();
  if (dialect === "d1") {
    return initializeD1Database(options, { initialDishes, initialSettings });
  }
  if (dialect === "mysql") {
    return initializeMySqlDatabase(options, { initialDishes, initialSettings });
  }
  if (dialect !== "postgres") throw new Error(`Unsupported database type: ${dialect}`);
  return initializePostgresDatabase(options);
}

async function initializePostgresDatabase(options = {}) {
  const config = postgresConfig(options);
  const pool = new Pool(config);
  const db = new PostgresDatabase(pool);

  try {
    await pool.query("SELECT NOW()");
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGSERIAL PRIMARY KEY,
        name VARCHAR(60) NOT NULL CHECK(length(name) BETWEEN 2 AND 60),
        email VARCHAR(120) NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'customer' CHECK(role IN ('customer', 'owner')),
        email_verified BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;

      CREATE TABLE IF NOT EXISTS dishes (
        id BIGSERIAL PRIMARY KEY,
        name VARCHAR(80) NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
        description VARCHAR(500) NOT NULL CHECK(length(description) BETWEEN 1 AND 500),
        price INTEGER NOT NULL CHECK(price >= 1 AND price <= 10000),
        category VARCHAR(40) NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
        image_url TEXT NOT NULL,
        created_by BIGINT NOT NULL REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS reviews (
        id BIGSERIAL PRIMARY KEY,
        dish_id BIGINT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
        comment VARCHAR(500) NOT NULL CHECK(length(comment) BETWEEN 1 AND 500),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(dish_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id),
        customer_name VARCHAR(60) NOT NULL,
        phone VARCHAR(15) NOT NULL,
        address VARCHAR(180),
        order_type VARCHAR(20) NOT NULL CHECK(order_type IN ('delivery', 'pickup')),
        status VARCHAR(20) NOT NULL DEFAULT 'received',
        subtotal INTEGER NOT NULL,
        delivery_fee INTEGER NOT NULL,
        tax INTEGER NOT NULL,
        total INTEGER NOT NULL,
        payment_method VARCHAR(20) NOT NULL CHECK(payment_method IN ('upi', 'card', 'cash')),
        payment_status VARCHAR(20) NOT NULL DEFAULT 'demo',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS order_items (
        id BIGSERIAL PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        dish_id BIGINT REFERENCES dishes(id) ON DELETE SET NULL,
        dish_name VARCHAR(80) NOT NULL,
        quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 20),
        unit_price INTEGER NOT NULL CHECK(unit_price >= 1),
        line_total INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS reservations (
        id BIGSERIAL PRIMARY KEY,
        customer_name VARCHAR(60) NOT NULL,
        phone VARCHAR(15) NOT NULL,
        reservation_date DATE NOT NULL,
        reservation_time TIME NOT NULL,
        guests INTEGER NOT NULL CHECK(guests BETWEEN 1 AND 20),
        requests VARCHAR(500),
        status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'confirmed', 'cancelled')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS sessions (
        sid TEXT PRIMARY KEY,
        sess JSONB NOT NULL,
        expires BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_accounts (
        provider VARCHAR(20) NOT NULL,
        provider_user_id TEXT NOT NULL,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(provider, provider_user_id)
      );

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id BIGSERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS email_otp_challenges (
        id TEXT PRIMARY KEY,
        purpose VARCHAR(20) NOT NULL CHECK(purpose IN ('registration', 'login')),
        pending_role VARCHAR(20) NOT NULL DEFAULT 'customer' CHECK(pending_role IN ('customer', 'owner')),
        user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
        email VARCHAR(120) NOT NULL,
        pending_name VARCHAR(60),
        pending_password_hash TEXT,
        code_hash TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
        last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (
          (purpose='registration' AND user_id IS NULL AND pending_name IS NOT NULL AND pending_password_hash IS NOT NULL)
          OR (purpose='login' AND user_id IS NOT NULL AND pending_name IS NULL AND pending_password_hash IS NULL)
        )
      );
      ALTER TABLE email_otp_challenges
        ADD COLUMN IF NOT EXISTS pending_role VARCHAR(20) NOT NULL DEFAULT 'customer'
        CHECK(pending_role IN ('customer', 'owner'));

      CREATE INDEX IF NOT EXISTS idx_dishes_category ON dishes(category);
      CREATE INDEX IF NOT EXISTS idx_reviews_dish ON reviews(dish_id);
      CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
      CREATE INDEX IF NOT EXISTS idx_provider_accounts_user ON provider_accounts(user_id);
      CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id);
      CREATE INDEX IF NOT EXISTS idx_email_otp_email_sent ON email_otp_challenges(email, last_sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_email_otp_user ON email_otp_challenges(user_id);
    `);

    const ownerEmailValue = options.ownerEmail || process.env.OWNER_EMAIL;
    const ownerPasswordValue = options.ownerPassword || process.env.OWNER_PASSWORD;
    if (!ownerEmailValue || !ownerPasswordValue) {
      throw new Error("OWNER_EMAIL and OWNER_PASSWORD are required.");
    }

    const owner = await db.prepare("SELECT id FROM users WHERE email = ?").get(ownerEmailValue.toLowerCase());
    if (!owner) {
      await db.prepare(`
        INSERT INTO users(name, email, password_hash, role, email_verified)
        VALUES (?, ?, ?, 'owner', TRUE) RETURNING id
      `).run("Cafe Owner", ownerEmailValue.toLowerCase(), bcrypt.hashSync(ownerPasswordValue, 12));
    } else {
      await db.prepare("UPDATE users SET role = 'owner', email_verified = TRUE WHERE id = ?").run(owner.id);
    }

    const count = await db.prepare("SELECT COUNT(*)::int AS count FROM dishes").get();
    if (options.seed !== false && count.count === 0) {
      const ownerRow = await db.prepare("SELECT id FROM users WHERE email = ?").get(ownerEmailValue.toLowerCase());
      for (const dish of initialDishes) {
        await db.prepare(`
          INSERT INTO dishes(name, description, price, category, image_url, created_by)
          VALUES (?, ?, ?, ?, ?, ?) RETURNING id
        `).run(...dish, ownerRow.id);
      }
    }

    for (const [key, value] of Object.entries(initialSettings)) {
      await db.prepare(`
        INSERT INTO settings(key, value) VALUES (?, ?)
        ON CONFLICT(key) DO NOTHING
      `).run(key, value);
    }

    return db;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

module.exports = {
  initializeDatabase,
  PostgresDatabase,
  postgresConfig,
  D1Database,
  toD1Sql,
  MySqlDatabase,
  mysqlConfig,
  toMySqlSql
};
