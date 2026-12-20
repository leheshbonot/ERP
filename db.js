const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'inventory.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vin TEXT NOT NULL UNIQUE COLLATE NOCASE,
  model_code TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unloaded',
  arrival_date TEXT,
  assembly_date TEXT,
  video_url TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_vehicles_model ON vehicles(model_code);
CREATE INDEX IF NOT EXISTS idx_vehicles_arrival ON vehicles(arrival_date);
CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  description TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_by INTEGER REFERENCES users(id),
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  filename TEXT NOT NULL,
  original_name TEXT,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  removed INTEGER NOT NULL DEFAULT 0
);
-- יומן שינויים: שורה לכל שינוי, עם המשתמש שביצע אותו. לא נמחק לעולם.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_id INTEGER REFERENCES vehicles(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  field TEXT,
  old_value TEXT,
  new_value TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_vehicle ON audit_log(vehicle_id);
`);

// ---- מיגרציות (עמודות שנוספו אחרי הגרסה הראשונה) ----
const vcols = db.prepare('PRAGMA table_info(vehicles)').all().map(c => c.name);
for (const [name, ddl] of [
  ['location', 'TEXT'], ['color', 'TEXT'], ['sale_price', 'REAL'], ['customer_name', 'TEXT'],
  ['sold_date', 'TEXT'], ['archived', 'INTEGER NOT NULL DEFAULT 0'],
]) if (!vcols.includes(name)) db.exec(`ALTER TABLE vehicles ADD COLUMN ${name} ${ddl}`);

// ---- סיסמאות ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

// ---- יצירת משתמשים ראשונית ----
function bootstrapUsers() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (count > 0) return;
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com';
  const seeds = [
    { email: adminEmail, name: 'מנהל מערכת', role: 'admin' },
    { email: process.env.USER1_EMAIL || 'user1@example.com', name: 'משתמש 1', role: 'user' },
    { email: process.env.USER2_EMAIL || 'user2@example.com', name: 'משתמש 2', role: 'user' },
  ];
  console.log('\n=== נוצרו משתמשים ראשוניים (הסיסמאות מוצגות פעם אחת בלבד, שנו אותן במסך המשתמשים) ===');
  for (const s of seeds) {
    const pw = crypto.randomBytes(6).toString('base64url');
    db.prepare('INSERT INTO users (email, name, role, password_hash) VALUES (?,?,?,?)')
      .run(s.email, s.name, s.role, hashPassword(pw));
    console.log(`${s.name} (${s.role})  ${s.email}  סיסמה: ${pw}`);
  }
  console.log('===========================================================================\n');
}
bootstrapUsers();

module.exports = { db, DATA_DIR, hashPassword, verifyPassword };
