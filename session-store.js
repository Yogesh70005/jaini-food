"use strict";

const session = require("express-session");

class DatabaseSessionStore extends session.Store {
  constructor(db) {
    super();
    this.db = db;
  }

  get(sid, callback) {
    this.db.prepare("SELECT sess FROM sessions WHERE sid = ? AND expires > ?")
      .get(sid, Date.now())
      .then(row => callback(null, row ? (typeof row.sess === "string" ? JSON.parse(row.sess) : row.sess) : null))
      .catch(callback);
  }

  set(sid, sessionData, callback) {
    const expires = sessionData.cookie?.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 1000 * 60 * 60 * 24;
    this.db.prepare(`
      INSERT INTO sessions(sid, sess, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires
    `).run(sid, JSON.stringify(sessionData), expires)
      .then(() => callback(null))
      .catch(callback);
  }

  touch(sid, sessionData, callback) {
    const expires = sessionData.cookie?.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 1000 * 60 * 60 * 24;
    this.db.prepare("UPDATE sessions SET expires = ? WHERE sid = ?")
      .run(expires, sid)
      .then(() => callback(null))
      .catch(callback);
  }

  destroy(sid, callback) {
    this.db.prepare("DELETE FROM sessions WHERE sid = ?")
      .run(sid)
      .then(() => callback(null))
      .catch(callback);
  }

  clear(callback) {
    this.db.prepare("DELETE FROM sessions")
      .run()
      .then(() => callback(null))
      .catch(callback);
  }

  length(callback) {
    this.db.prepare("SELECT COUNT(*)::int AS count FROM sessions WHERE expires > ?")
      .get(Date.now())
      .then(row => callback(null, row.count))
      .catch(callback);
  }
}

module.exports = DatabaseSessionStore;
