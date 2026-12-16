"use strict";

const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");

function mysqlConfig(options = {}) {
  const connectionUrl = options.url || process.env.MYSQL_URL;
  if (connectionUrl) {
    const url = new URL(connectionUrl);
    if (url.protocol !== "mysql:") throw new Error("MYSQL_URL must use the mysql:// protocol.");
    return {
      host: url.hostname,
      port: Number(url.port || 3306),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      waitForConnections: true,
      connectionLimit: Number(options.connectionLimit || process.env.MYSQL_CONNECTION_LIMIT || 10),
      decimalNumbers: true,
      supportBigNumbers: true,
      bigNumberStrings: false,
      disableEval: true,
      flags: "FOUND_ROWS",
      ...(options.ssl === true || String(process.env.MYSQLSSL || "false").toLowerCase() === "true"
        ? { ssl: { rejectUnauthorized: true } }
        : {})
    };
  }

  return {
    host: options.host || process.env.MYSQLHOST || process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(options.port || process.env.MYSQLPORT || process.env.MYSQL_PORT || 3306),
    database: options.database || process.env.MYSQLDATABASE || process.env.MYSQL_DATABASE || "jaini_food",
    user: options.user || process.env.MYSQLUSER || process.env.MYSQL_USER || "root",
    password: options.password ?? process.env.MYSQLPASSWORD ?? process.env.MYSQL_PASSWORD ?? "",
    waitForConnections: true,
    connectionLimit: Number(options.connectionLimit || process.env.MYSQL_CONNECTION_LIMIT || 10),
    decimalNumbers: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    disableEval: true,
    flags: "FOUND_ROWS",
    ...(options.ssl === true || String(process.env.MYSQLSSL || "false").toLowerCase() === "true"
      ? { ssl: { rejectUnauthorized: true } }
      : {})
  };
}

function primaryKeyFor(table) {
  return table === "settings" ? "key" : "id";
}

function toMySqlSql(sql) {
  let converted = sql
    .replace(/\bsettings\s*\(\s*key\b/gi, "settings (`key`")
    .replace(/\bSELECT\s+key\s*,\s*value\s+FROM\s+settings\b/gi, "SELECT `key`, value FROM settings")
    .replace(/COUNT\(\*\)::int/gi, "COUNT(*)")
    .replace(/NOW\(\)\s*\+\s*INTERVAL\s+'(\d+)\s+(minute|hour|day|second)s?'/gi,
      (_, amount, unit) => `DATE_ADD(NOW(), INTERVAL ${amount} ${unit.toUpperCase()})`)
    .replace(/NOW\(\)\s*-\s*INTERVAL\s+'(\d+)\s+(minute|hour|day|second)s?'/gi,
      (_, amount, unit) => `DATE_SUB(NOW(), INTERVAL ${amount} ${unit.toUpperCase()})`);

  converted = converted.replace(
    /ON CONFLICT(?:\s*\(([^)]+)\))?\s+DO NOTHING/gi,
    (match, columns, offset, source) => {
      const table = source.slice(0, offset).match(/INSERT\s+INTO\s+([a-z_]+)/i)?.[1];
      const key = (columns?.split(",")[0].trim() || primaryKeyFor(table))
        .replace(/\bkey\b/gi, "`key`");
      return `ON DUPLICATE KEY UPDATE ${key}=${key}`;
    }
  );
  converted = converted.replace(
    /ON CONFLICT\s*\([^)]+\)\s+DO UPDATE SET([\s\S]*?)(?=RETURNING\b|$)/gi,
    (_, assignments) => `ON DUPLICATE KEY UPDATE${assignments.replace(/\bexcluded\.([a-z_]+)/gi, "VALUES($1)")}`
  );
  return converted.replace(/\s+RETURNING\s+[\w,\s.]+$/i, "").trim();
}

function returningClause(sql) {
  return sql.match(/\s+RETURNING\s+([\w,\s.]+)$/i)?.[1]
    .split(",")
    .map(column => column.trim().split(".").pop());
}

function tableFor(sql) {
  return sql.match(/(?:INSERT\s+INTO|UPDATE)\s+([a-z_]+)/i)?.[1];
}

function idFromWhere(sql, params) {
  const match = sql.match(/\bWHERE\s+id\s*=\s*\?/i);
  if (!match) return undefined;
  return params[sql.slice(0, match.index + match[0].indexOf("?")).match(/\?/g)?.length || 0];
}

class MySqlDatabase {
  constructor(connection, pooled = false) {
    this.connection = connection;
    this.pooled = pooled;
    this.dialect = "mysql";
  }

  async query(sql, params = []) {
    const [rows, fields] = await this.connection.query(toMySqlSql(sql), params);
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row.email_verified === 0 || row.email_verified === 1) row.email_verified = Boolean(row.email_verified);
      }
      return { rows, rowCount: rows.length, fields };
    }
    return {
      rows: [],
      rowCount: rows.affectedRows,
      insertId: rows.insertId,
      affectedRows: rows.affectedRows
    };
  }

  prepare(sql) {
    const returning = returningClause(sql);
    const table = tableFor(sql);
    const selectReturned = async (result, params) => {
      if (!returning?.length || !table || !result.rowCount) return undefined;
      const id = result.insertId || idFromWhere(sql, params);
      if (id === undefined || id === 0) return undefined;
      const columns = returning.map(column => `\`${column}\``).join(", ");
      const key = primaryKeyFor(table);
      const selected = await this.query(`SELECT ${columns} FROM \`${table}\` WHERE \`${key}\` = ?`, [id]);
      return selected.rows[0];
    };
    return {
      get: async (...params) => {
        const result = await this.query(sql, params);
        if (result.rows.length) return result.rows[0];
        return selectReturned(result, params);
      },
      all: async (...params) => (await this.query(sql, params)).rows,
      run: async (...params) => {
        const result = await this.query(sql, params);
        const returned = await selectReturned(result, params);
        return {
          changes: result.rowCount,
          rowCount: result.rowCount,
          lastInsertRowid: result.insertId || returned?.id,
          rows: returned ? [returned] : []
        };
      }
    };
  }

  async transaction(callback) {
    const connection = this.pooled ? await this.connection.getConnection() : this.connection;
    const tx = new MySqlDatabase(connection);
    let transactionStarted = false;
    try {
      await connection.beginTransaction();
      transactionStarted = true;
      const result = await callback(tx);
      await connection.commit();
      transactionStarted = false;
      return result;
    } catch (error) {
      if (transactionStarted) await connection.rollback();
      throw error;
    } finally {
      try {
        if (tx.otpLock) {
          await tx.query("SELECT RELEASE_LOCK(CONCAT('jaini-otp-', LEFT(SHA2(?, 256), 48)))", [tx.otpLock]);
          tx.otpLock = null;
        }
      } finally {
        if (this.pooled) connection.release();
      }
    }
  }

  async lockOtpEmail(email) {
    const result = await this.query("SELECT GET_LOCK(CONCAT('jaini-otp-', LEFT(SHA2(?, 256), 48)), 10) AS acquired", [email]);
    if (result.rows[0]?.acquired !== 1) throw new Error("Unable to acquire the email verification lock.");
    this.otpLock = email;
  }

  async close() {
    if (this.pooled) await this.connection.end();
    else this.connection.release();
  }
}

async function ensureIndex(db, name, table, columns) {
  const existing = await db.prepare(`
    SELECT 1 AS found FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?
  `).get(table, name);
  if (!existing) {
    await db.query(`CREATE INDEX \`${name}\` ON \`${table}\` (${columns})`);
  }
}

async function initializeMySqlDatabase(options, { initialDishes, initialSettings }) {
  const pool = mysql.createPool(mysqlConfig(options));
  const db = new MySqlDatabase(pool, true);

  try {
    if (options.skipSchemaInitialization) return db;
    await db.query("SELECT NOW()");
    const schema = [
      `CREATE TABLE IF NOT EXISTS users (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(60) NOT NULL,
        email VARCHAR(120) NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'customer',
        email_verified BOOLEAN NOT NULL DEFAULT FALSE,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(CHAR_LENGTH(name) BETWEEN 2 AND 60),
        CHECK(role IN ('customer', 'owner'))
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS dishes (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(80) NOT NULL,
        description VARCHAR(500) NOT NULL,
        price INTEGER NOT NULL,
        category VARCHAR(40) NOT NULL,
        image_url TEXT NOT NULL,
        created_by BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(CHAR_LENGTH(name) BETWEEN 2 AND 80),
        CHECK(CHAR_LENGTH(description) BETWEEN 1 AND 500),
        CHECK(price BETWEEN 1 AND 10000),
        CHECK(CHAR_LENGTH(category) BETWEEN 1 AND 40),
        FOREIGN KEY(created_by) REFERENCES users(id)
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS reviews (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        dish_id BIGINT NOT NULL,
        user_id BIGINT NOT NULL,
        rating INTEGER NOT NULL,
        comment VARCHAR(500) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_reviews_dish_user (dish_id, user_id),
        CHECK(rating BETWEEN 1 AND 5),
        CHECK(CHAR_LENGTH(comment) BETWEEN 1 AND 500),
        FOREIGN KEY(dish_id) REFERENCES dishes(id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS orders (
        id VARCHAR(100) PRIMARY KEY,
        user_id BIGINT NOT NULL,
        customer_name VARCHAR(60) NOT NULL,
        phone VARCHAR(15) NOT NULL,
        address VARCHAR(180),
        order_type VARCHAR(20) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'received',
        subtotal INTEGER NOT NULL,
        delivery_fee INTEGER NOT NULL,
        tax INTEGER NOT NULL,
        total INTEGER NOT NULL,
        payment_method VARCHAR(20) NOT NULL,
        payment_status VARCHAR(20) NOT NULL DEFAULT 'demo',
        idempotency_key VARCHAR(191) UNIQUE,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(order_type IN ('delivery', 'pickup')),
        CHECK(payment_method IN ('upi', 'card', 'cash')),
        FOREIGN KEY(user_id) REFERENCES users(id)
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS order_items (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        order_id VARCHAR(100) NOT NULL,
        dish_id BIGINT,
        dish_name VARCHAR(80) NOT NULL,
        quantity INTEGER NOT NULL,
        unit_price INTEGER NOT NULL,
        line_total INTEGER NOT NULL,
        CHECK(quantity BETWEEN 1 AND 20),
        CHECK(unit_price >= 1),
        FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE,
        FOREIGN KEY(dish_id) REFERENCES dishes(id) ON DELETE SET NULL
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS settings (
        \`key\` VARCHAR(100) PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS reservations (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        customer_name VARCHAR(60) NOT NULL,
        phone VARCHAR(15) NOT NULL,
        reservation_date DATE NOT NULL,
        reservation_time TIME NOT NULL,
        guests INTEGER NOT NULL,
        requests VARCHAR(500),
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(guests BETWEEN 1 AND 20),
        CHECK(status IN ('pending', 'confirmed', 'cancelled'))
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS sessions (
        sid VARCHAR(128) PRIMARY KEY,
        sess JSON NOT NULL,
        expires BIGINT NOT NULL
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS provider_accounts (
        provider VARCHAR(20) NOT NULL,
        provider_user_id VARCHAR(128) NOT NULL,
        user_id BIGINT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(provider, provider_user_id),
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        token_hash CHAR(64) NOT NULL UNIQUE,
        expires_at DATETIME NOT NULL,
        used_at DATETIME,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS email_otp_challenges (
        id CHAR(48) PRIMARY KEY,
        purpose VARCHAR(20) NOT NULL,
        pending_role VARCHAR(20) NOT NULL DEFAULT 'customer',
        user_id BIGINT,
        email VARCHAR(120) NOT NULL,
        pending_name VARCHAR(60),
        pending_password_hash TEXT,
        code_hash CHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_sent_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        used_at DATETIME,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(purpose IN ('registration', 'login')),
        CHECK(pending_role IN ('customer', 'owner')),
        CHECK(attempts BETWEEN 0 AND 5),
        CHECK(
          (purpose='registration' AND user_id IS NULL AND pending_name IS NOT NULL AND pending_password_hash IS NOT NULL)
          OR (purpose='login' AND user_id IS NOT NULL AND pending_name IS NULL AND pending_password_hash IS NULL)
        ),
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB`
    ];
    for (const statement of schema) await db.query(statement);

    const [columns] = await pool.query(`
      SELECT 1 AS found FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = 'email_otp_challenges' AND column_name = 'pending_role'
    `);
    if (columns.length === 0) {
      await db.query("ALTER TABLE email_otp_challenges ADD COLUMN pending_role VARCHAR(20) NOT NULL DEFAULT 'customer'");
    }

    await ensureIndex(db, "idx_dishes_category", "dishes", "category");
    await ensureIndex(db, "idx_reviews_dish", "reviews", "dish_id");
    await ensureIndex(db, "idx_orders_user", "orders", "user_id");
    await ensureIndex(db, "idx_sessions_expires", "sessions", "expires");
    await ensureIndex(db, "idx_provider_accounts_user", "provider_accounts", "user_id");
    await ensureIndex(db, "idx_password_reset_user", "password_reset_tokens", "user_id");
    await ensureIndex(db, "idx_email_otp_email_sent", "email_otp_challenges", "email, last_sent_at");
    await ensureIndex(db, "idx_email_otp_user", "email_otp_challenges", "user_id");

    const ownerEmail = options.ownerEmail || process.env.OWNER_EMAIL;
    const ownerPassword = options.ownerPassword || process.env.OWNER_PASSWORD;
    if (!ownerEmail || !ownerPassword) throw new Error("OWNER_EMAIL and OWNER_PASSWORD are required.");

    const owner = await db.prepare("SELECT id FROM users WHERE email = ?").get(ownerEmail.toLowerCase());
    if (!owner) {
      await db.prepare(`
        INSERT INTO users(name, email, password_hash, role, email_verified)
        VALUES (?, ?, ?, 'owner', TRUE)
      `).run("Cafe Owner", ownerEmail.toLowerCase(), bcrypt.hashSync(ownerPassword, 12));
    } else {
      await db.prepare("UPDATE users SET role = 'owner', email_verified = TRUE WHERE id = ?").run(owner.id);
    }

    const count = await db.prepare("SELECT COUNT(*) AS count FROM dishes").get();
    if (options.seed !== false && Number(count.count) === 0) {
      const ownerRow = await db.prepare("SELECT id FROM users WHERE email = ?").get(ownerEmail.toLowerCase());
      for (const dish of initialDishes) {
        await db.prepare(`
          INSERT INTO dishes(name, description, price, category, image_url, created_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(...dish, ownerRow.id);
      }
    }

    for (const [key, value] of Object.entries(initialSettings)) {
      await db.prepare("INSERT INTO settings(`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE `key`=`key`")
        .run(key, value);
    }

    return db;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

module.exports = { MySqlDatabase, mysqlConfig, toMySqlSql, initializeMySqlDatabase };
