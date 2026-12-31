// שכבת נתונים: Postgres (Neon וכו') כש-DATABASE_URL מוגדר, אחרת Postgres מוטמע (PGlite) לפיתוח מקומי.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const URL_ = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const NOW = "to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS')";

let query, exec, tx;
if (URL_) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: URL_, max: 3, idleTimeoutMillis: 10000 });
  query = (sql, p) => pool.query(sql, p);
  exec = sql => pool.query(sql);
  tx = async fn => {
    const c = await pool.connect();
    try { await c.query('BEGIN'); const r = await fn((s, p) => c.query(s, p)); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    finally { c.release(); }
  };
} else if (process.env.VERCEL) {
  throw new Error('DATABASE_URL לא מוגדר. הוסיפו מסד Postgres (Neon) ב-Vercel > Storage');
} else {
  const { PGlite } = require('@electric-sql/pglite');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const lite = new PGlite(path.join(DATA_DIR, 'pgdata'));
  query = (sql, p) => lite.query(sql, p);
  exec = sql => lite.exec(sql);
  tx = fn => lite.transaction(t => fn((s, p) => t.query(s, p)));
}

const all = async (sql, p) => (await query(sql, p)).rows;
const one = async (sql, p) => (await query(sql, p)).rows[0];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions TEXT NOT NULL DEFAULT 'add,edit,issues,photos,export,import,parts_view,parts_edit';
CREATE UNIQUE INDEX IF NOT EXISTS users_email_ci ON users (lower(email));
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at BIGINT NOT NULL
);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS remember INTEGER NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS vehicles (
  id SERIAL PRIMARY KEY,
  vin TEXT NOT NULL UNIQUE,
  model_code TEXT NOT NULL,
  model_text TEXT,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unloaded',
  arrival_date TEXT,
  assembly_date TEXT,
  video_url TEXT,
  location TEXT,
  color TEXT,
  sale_price DOUBLE PRECISION,
  customer_name TEXT,
  sold_date TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (${NOW})
);
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS model_text TEXT;
CREATE INDEX IF NOT EXISTS idx_vehicles_model ON vehicles(model_code);
CREATE INDEX IF NOT EXISTS idx_vehicles_arrival ON vehicles(arrival_date);
CREATE TABLE IF NOT EXISTS issues (
  id SERIAL PRIMARY KEY,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  description TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  resolved_by INTEGER REFERENCES users(id),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_issues_vehicle ON issues(vehicle_id);
CREATE TABLE IF NOT EXISTS photos (
  id SERIAL PRIMARY KEY,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  mime TEXT NOT NULL,
  data BYTEA NOT NULL,
  original_name TEXT,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (${NOW}),
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_photos_vehicle ON photos(vehicle_id);
CREATE TABLE IF NOT EXISTS models (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
-- יומן שינויים: שורה לכל שינוי, עם המשתמש שביצע אותו. לא נמחק לעולם.
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  vehicle_id INTEGER REFERENCES vehicles(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  field TEXT,
  old_value TEXT,
  new_value TEXT,
  at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_audit_vehicle ON audit_log(vehicle_id);

-- מלאי חלפים
CREATE TABLE IF NOT EXISTS parts (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  part_number TEXT,
  model_text TEXT,
  location TEXT,
  quantity INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_parts_name ON parts(name);
CREATE TABLE IF NOT EXISTS part_models (
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  PRIMARY KEY (part_id, model_name)
);
CREATE TABLE IF NOT EXISTS part_photos (
  id SERIAL PRIMARY KEY,
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BYTEA NOT NULL,
  original_name TEXT,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (${NOW}),
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_part_photos_part ON part_photos(part_id);
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS part_id INTEGER REFERENCES parts(id);
CREATE INDEX IF NOT EXISTS idx_audit_part ON audit_log(part_id);
ALTER TABLE users ALTER COLUMN permissions SET DEFAULT 'add,edit,issues,photos,export,import,parts_view,parts_edit';
`;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  return crypto.timingSafeEqual(expected, crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length));
}

const DEFAULT_MODELS = ['ארגז', 'סולארי קטן', 'קטן ללא סולארי', 'קטן 2 מקומות', '4/4', '6 מקומות', '4 מקומות פשוט', '4 מקומות משודרג', '2 מקומות'];
async function seedModels() {
  if ((await one('SELECT COUNT(*)::int AS c FROM models')).c > 0) return;
  for (const m of DEFAULT_MODELS) await query('INSERT INTO models (name) VALUES ($1) ON CONFLICT DO NOTHING', [m]);
}

async function bootstrapUsers() {
  if ((await one('SELECT COUNT(*)::int AS c FROM users')).c > 0) return;
  const seeds = [
    { email: process.env.ADMIN_EMAIL || 'admin@example.com', name: 'מנהל מערכת', role: 'admin', pw: process.env.ADMIN_PASSWORD },
    { email: process.env.USER1_EMAIL || 'user1@example.com', name: 'משתמש 1', role: 'user' },
    { email: process.env.USER2_EMAIL || 'user2@example.com', name: 'משתמש 2', role: 'user' },
  ];
  console.log('\n=== נוצרו משתמשים ראשוניים (הסיסמאות מוצגות פעם אחת בלבד, שנו אותן במסך המשתמשים) ===');
  for (const s of seeds) {
    const pw = s.pw || crypto.randomBytes(6).toString('base64url');
    const r = await query('INSERT INTO users (email, name, role, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [s.email, s.name, s.role, hashPassword(pw)]);
    if ((r.affectedRows ?? r.rowCount) !== 0) console.log(`${s.name} (${s.role})  ${s.email}  ${s.pw ? 'סיסמה: (מהגדרת הסביבה)' : 'סיסמה: ' + pw}`);
  }
  console.log('===========================================================================\n');
}

let ready = null;
function init() {
  return (ready ||= (async () => {
    await exec(SCHEMA);
    await bootstrapUsers();
    await seedModels();
    // חד-פעמי: משתמשים קיימים מקבלים צפייה בחלפים, ומי שרשאי לערוך רכבים גם עורך חלפים. אחרי זה המנהל שולט בהרשאות.
    const mig = await query('INSERT INTO migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', ['parts-permissions']);
    if ((mig.affectedRows ?? mig.rowCount) !== 0) {
      await query(`UPDATE users SET permissions = permissions || ',parts_view' || (CASE WHEN ',' || permissions || ',' LIKE '%,edit,%' THEN ',parts_edit' ELSE '' END)
        WHERE permissions NOT LIKE '%parts_view%'`);
    }
    await query('DELETE FROM sessions WHERE expires_at < $1', [Date.now()]);
  })().catch(e => { ready = null; throw e; }));
}

module.exports = { query, all, one, tx, init, NOW, DATA_DIR, hashPassword, verifyPassword };
