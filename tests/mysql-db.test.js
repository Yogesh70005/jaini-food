"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MySqlDatabase, mysqlConfig, toMySqlSql } = require("../mysql-db");

test("MySQL configuration accepts local settings and a connection URL", () => {
  const local = mysqlConfig({
    host: "127.0.0.1",
    port: 3307,
    database: "cafe",
    user: "app",
    password: "local-only"
  });
  assert.equal(local.host, "127.0.0.1");
  assert.equal(local.port, 3307);
  assert.equal(local.database, "cafe");
  assert.equal(local.disableEval, true);

  const url = mysqlConfig({ url: "mysql://app:secret@db.example.test:3308/cafe" });
  assert.equal(url.host, "db.example.test");
  assert.equal(url.port, 3308);
  assert.equal(url.database, "cafe");
});

test("MySQL SQL compatibility rewrites PostgreSQL intervals and returning clauses", () => {
  assert.equal(
    toMySqlSql("UPDATE email_otp_challenges SET expires_at=NOW() + INTERVAL '5 minutes' WHERE id=? RETURNING id"),
    "UPDATE email_otp_challenges SET expires_at=DATE_ADD(NOW(), INTERVAL 5 MINUTE) WHERE id=?"
  );
  assert.equal(
    toMySqlSql("SELECT COUNT(*)::int AS count FROM dishes"),
    "SELECT COUNT(*) AS count FROM dishes"
  );
});

test("MySQL SQL compatibility converts conflict-safe inserts and upserts", () => {
  assert.equal(
    toMySqlSql("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING"),
    "INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE `key`=`key`"
  );
  assert.equal(
    toMySqlSql("INSERT INTO reviews(dish_id, user_id, rating, comment) VALUES (?, ?, ?, ?) ON CONFLICT(dish_id, user_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment"),
    "INSERT INTO reviews(dish_id, user_id, rating, comment) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE rating = VALUES(rating), comment = VALUES(comment)"
  );
});

test("MySQL database adapter emulates returned rows for inserts and updates", async () => {
  const statements = [];
  const connection = {
    async query(sql, params) {
      statements.push(sql);
      if (sql.startsWith("INSERT")) return [{ affectedRows: 1, insertId: 27 }, []];
      if (sql.startsWith("UPDATE")) return [{ affectedRows: 1 }, []];
      return [[{ id: params[0] }], []];
    }
  };
  const db = new MySqlDatabase(connection);

  const inserted = await db.prepare("INSERT INTO users(name) VALUES (?) RETURNING id").get("Customer");
  assert.deepEqual(inserted, { id: 27 });

  const updated = await db.prepare("UPDATE dishes SET name=? WHERE id=? RETURNING id").run("New name", 42);
  assert.equal(updated.changes, 1);
  assert.equal(updated.lastInsertRowid, 42);
  assert.match(statements[0], /^INSERT INTO users/);
  assert.match(statements[1], /^SELECT `id` FROM `users` WHERE `id` = \?/);
});
