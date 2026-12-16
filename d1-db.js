"use strict";

const bcrypt = require("bcryptjs");
const crypto = require("crypto");

function toD1Sql(sql) {
  if (/pg_advisory_xact_lock/i.test(sql)) {
    throw new Error("PostgreSQL advisory locks are not supported by Cloudflare D1.");
  }

  return sql
    .replace(/\bNOW\(\)\s*\+\s*INTERVAL\s+'(\d+)\s+(minute|hour|day|second)s?'/gi,
      (_, amount, unit) => `datetime('now', '+${amount} ${unit}${amount === "1" ? "" : "s"}')`)
    .replace(/\bNOW\(\)\s*-\s*INTERVAL\s+'(\d+)\s+(minute|hour|day|second)s?'/gi,
      (_, amount, unit) => `datetime('now', '-${amount} ${unit}${amount === "1" ? "" : "s"}')`)
    .replace(/COUNT\(\*\)::int/gi, "CAST(COUNT(*) AS INTEGER)")
    .replace(/\s+FOR UPDATE\b/gi, "")
    .replace(/\bNOW\(\)/gi, "CURRENT_TIMESTAMP")
    .trim();
}

function normalizeResult(result, rows = []) {
  const changes = Number(result.meta?.changes || 0);
  return {
    rows,
    changes,
    rowCount:rows.length || changes,
    lastInsertRowid:result.meta?.last_row_id
  };
}

class D1Database {
  constructor(binding) {
    if (!binding || typeof binding.prepare !== "function" || typeof binding.batch !== "function") {
      throw new Error("A Cloudflare D1 database binding is required.");
    }
    this.binding = binding;
    this.dialect = "d1";
  }

  statement(sql, params) {
    const statement = this.binding.prepare(toD1Sql(sql));
    return params.length ? statement.bind(...params) : statement;
  }

  async query(sql, params = []) {
    const statement = this.statement(sql, params);
    if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      const result = await statement.all();
      return normalizeResult(result, result.results || []);
    }
    const result = await statement.run();
    return normalizeResult(result);
  }

  prepare(sql) {
    const returnsRows = /\bRETURNING\b/i.test(sql);
    return {
      get: async (...params) => {
        const statement = this.statement(sql, params);
        if (returnsRows) {
          const result = await statement.all();
          return result.results?.[0];
        }
        return (await statement.first()) || undefined;
      },
      all: async (...params) => {
        const result = await this.statement(sql, params).all();
        return result.results || [];
      },
      run: async (...params) => {
        const statement = this.statement(sql, params);
        const result = returnsRows ? await statement.all() : await statement.run();
        const rows = result.results || [];
        return normalizeResult(result, rows);
      }
    };
  }

  async batch(statements) {
    const prepared = statements.map(({ sql, params = [] }) => this.statement(sql, params));
    const results = await this.binding.batch(prepared);
    return results.map(result => normalizeResult(result, result.results || []));
  }

  async transaction() {
    throw new Error("Use D1Database.batch() for atomic Cloudflare D1 writes.");
  }

  async close() {}
}

async function initializeD1Database(options, { initialDishes, initialSettings }) {
  const db = new D1Database(options.d1);
  if (!options.skipSchemaInitialization) {
    throw new Error("Apply the D1 schema with Wrangler migrations before starting the app.");
  }
  await db.prepare("SELECT 1 AS connected").get();

  const ownerEmail = options.ownerEmail || process.env.OWNER_EMAIL;
  const ownerPassword = options.ownerPassword || process.env.OWNER_PASSWORD;
  if (!ownerEmail || !ownerPassword) throw new Error("OWNER_EMAIL and OWNER_PASSWORD are required.");

  const normalizedEmail = ownerEmail.toLowerCase();
  await db.prepare(`
    INSERT INTO users(name, email, password_hash, role, email_verified)
    VALUES (?, ?, ?, 'owner', TRUE)
    ON CONFLICT(email) DO NOTHING
  `).run("Cafe Owner", normalizedEmail, bcrypt.hashSync(ownerPassword, 12));
  const owner = await db.prepare("SELECT id FROM users WHERE email = ?").get(normalizedEmail);
  await db.prepare("UPDATE users SET role='owner', email_verified=TRUE WHERE id=?").run(owner.id);

  if (options.seed !== false) {
    const seedToken = crypto.randomUUID();
    await db.batch([
      {
        sql:`
          INSERT INTO system_state(key, value)
          SELECT 'initial_menu_seed', ?
          WHERE NOT EXISTS (SELECT 1 FROM dishes)
          ON CONFLICT(key) DO NOTHING
        `,
        params:[seedToken]
      },
      ...initialDishes.map(dish => ({
        sql:`
          INSERT INTO dishes(name, description, price, category, image_url, created_by)
          SELECT ?, ?, ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM system_state WHERE key='initial_menu_seed' AND value=?
          )
        `,
        params:[...dish, owner.id, seedToken]
      }))
    ]);
  }
  await db.batch(Object.entries(initialSettings).map(([key, value]) => ({
    sql:"INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
    params:[key, value]
  })));

  return db;
}

module.exports = { D1Database, initializeD1Database, toD1Sql };
