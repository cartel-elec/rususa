/**
 * Authentication & Session helpers
 * Uses crypto.scrypt for password hashing and signed session cookies.
 */
const crypto = require('node:crypto');
const { getDb } = require('./db');

const SESSION_SECRET = process.env.SESSION_SECRET || 'cartel-rwanda-2026-secure-session-key-change-in-production';
const SESSION_DAYS = 7;

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function createSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function verifyPassword(password, salt, storedHash) {
  const hash = hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(storedHash, 'hex'));
}

function createSession(user) {
  const db = getDb();
  const sessionId = crypto.randomBytes(32).toString('hex');
  const expires = new Date();
  expires.setDate(expires.getDate() + SESSION_DAYS);

  db.prepare(`
    INSERT INTO sessions (id, user_id, username, role, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(sessionId, user.id, user.username, user.role, expires.toISOString());

  return { sessionId, expires };
}

function getSession(sessionId) {
  if (!sessionId) return null;
  const db = getDb();
  const row = db.prepare(`
    SELECT s.*, u.full_name, u.position, u.daily_rate, u.must_change_password, u.is_active
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires_at > datetime('now')
  `).get(sessionId);

  if (!row) return null;
  return row;
}

function destroySession(sessionId) {
  if (!sessionId) return;
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}

function cleanExpiredSessions() {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE expires_at <= datetime('now')`).run();
}

function signCookie(value) {
  const hmac = crypto.createHmac('sha256', SESSION_SECRET);
  hmac.update(value);
  return value + '.' + hmac.digest('hex');
}

function unsignCookie(signed) {
  if (!signed || !signed.includes('.')) return null;
  const parts = signed.split('.');
  if (parts.length !== 2) return null;
  const [value, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('hex');
  try {
    if (crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return value;
    }
  } catch {
    return null;
  }
  return null;
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(c => {
    const [k, ...v] = c.trim().split('=');
    if (k) cookies[k] = decodeURIComponent(v.join('='));
  });
  return cookies;
}

module.exports = {
  hashPassword,
  createSalt,
  verifyPassword,
  createSession,
  getSession,
  destroySession,
  cleanExpiredSessions,
  signCookie,
  unsignCookie,
  parseCookies
};
