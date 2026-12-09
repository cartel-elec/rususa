/**
 * CARTEL MULTI-ENGINEERING LTD
 * Database Initialization Script
 * Creates tables and seeds the three required accounts.
 */

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

const DB_PATH = process.env.CARTEL_DB || path.join(__dirname, '..', 'data', 'cartel.db');

// Ensure directory exists
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

// Remove existing DB for clean init (comment out later if you want to keep data)
if (fs.existsSync(DB_PATH)) {
  fs.unlinkSync(DB_PATH);
  console.log('Removed existing database for clean initialization.');
}

const db = new DatabaseSync(DB_PATH);

// Enable foreign keys
db.exec('PRAGMA foreign_keys = ON;');

console.log('Creating tables...');

db.exec(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    position TEXT,
    role TEXT NOT NULL CHECK(role IN ('admin', 'worker')),
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    daily_rate INTEGER DEFAULT 0,
    must_change_password INTEGER DEFAULT 1,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    last_login TEXT
  );

  CREATE TABLE attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    full_name TEXT NOT NULL,
    position TEXT,
    attendance_date TEXT NOT NULL,          -- YYYY-MM-DD (Africa/Kigali)
    status TEXT NOT NULL CHECK(status IN ('PRESENT', 'ABSENT')),
    absence_reason TEXT,
    daily_rate INTEGER NOT NULL,
    daily_earnings INTEGER NOT NULL,
    submission_timestamp TEXT NOT NULL,
    is_locked INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT,
    updated_by TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id),
    UNIQUE(user_id, attendance_date)
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id INTEGER,
    table_name TEXT,
    action TEXT NOT NULL,
    previous_value TEXT,
    new_value TEXT,
    reason TEXT,
    updated_by TEXT NOT NULL,
    timestamp TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    worker_username TEXT NOT NULL,
    worker_name TEXT NOT NULL,
    reminder_date TEXT NOT NULL,
    reminder_time TEXT NOT NULL,
    channel TEXT DEFAULT 'in-app',
    delivery_status TEXT DEFAULT 'sent',
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

console.log('Tables created.');

// Password hashing helper (scrypt)
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

// Seed users
const users = [
  {
    username: 'admin',
    full_name: 'System Administrator',
    position: 'Super Administrator',
    role: 'admin',
    password: 'Admin2026',
    daily_rate: 0
  },
  {
    username: 'aimable',
    full_name: 'IRADUHA HIMBAZWA AIMABLE',
    position: 'Technician',
    role: 'worker',
    password: 'Admin2026',
    daily_rate: 7000
  },
  {
    username: 'shema',
    full_name: 'SHEMA SAMUEL',
    position: 'Helper',
    role: 'worker',
    password: 'Admin2026',
    daily_rate: 3500
  }
];

const insertUser = db.prepare(`
  INSERT INTO users (username, full_name, position, role, password_hash, salt, daily_rate, must_change_password)
  VALUES (?, ?, ?, ?, ?, ?, ?, 1)
`);

for (const u of users) {
  const { salt, hash } = hashPassword(u.password);
  insertUser.run(u.username, u.full_name, u.position, u.role, hash, salt, u.daily_rate);
  console.log(`Seeded user: ${u.username} (${u.role})`);
}

// Default settings
const insertSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
insertSetting.run('company_name', 'CARTEL MULTI-ENGINEERING LTD');
insertSetting.run('slogan', 'Powering Progress with Precision.');
insertSetting.run('location', 'Rwanda');
insertSetting.run('telephone', '+250 788 725 620');
insertSetting.run('email', 'roi.nipatrick@gmail.com');
insertSetting.run('timezone', 'Africa/Kigali');
insertSetting.run('reminder_time_1', '08:00');
insertSetting.run('reminder_time_2', '14:00');
insertSetting.run('google_sheets_webhook', ''); // User will fill this

console.log('Default settings inserted.');
console.log('\\nDatabase initialized successfully at:', DB_PATH);
console.log('\\nAccounts ready (all must change password on first login):');
console.log('  admin / Admin2026');
console.log('  aimable / Admin2026');
console.log('  shema / Admin2026');

db.close();
