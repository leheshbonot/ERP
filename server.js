const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { db, DATA_DIR, hashPassword, verifyPassword } = require('./db');

const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const GOOGLE_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_DOMAIN = (process.env.GOOGLE_ALLOWED_DOMAIN || '').toLowerCase().replace(/^@/, '');
const SESSION_DAYS = 14;
const ExcelJS = require('exceljs');
const SECURE_COOKIE = BASE_URL.startsWith('https://');

const STATUSES = {
  in_transit: 'בדרך',
  in_container: 'במכולה',
  unloaded: 'נפרק ממכולה',
  assembling: 'בהרכבה',
  assembled_faulty: 'מורכב תקול',
  assembled_ok: 'מורכב תקין',
  in_store: 'בחנות',
  sold: 'נמכר',
};
const FIELD_LABELS = {
  vin: 'מספר שלדה', model_code: 'קוד דגם', description: 'תיאור/הערות', status: 'סטטוס',
  arrival_date: 'תאריך הגעה', assembly_date: 'תאריך הרכבה', video_url: 'קישור לסרטון',
};

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ---------- עזרים ----------
const fail = (res, code, msg) => res.status(code).json({ error: msg });
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const clean = v => (typeof v === 'string' ? v.trim() : v);

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setSessionCookie(res, token, maxAgeSec) {
  res.append('Set-Cookie',
    `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${SECURE_COOKIE ? '; Secure' : ''}`);
}
function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .run(token, userId, Date.now() + SESSION_DAYS * 86400e3);
  setSessionCookie(res, token, SESSION_DAYS * 86400);
}
function loadUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const row = db.prepare(`SELECT u.id, u.email, u.name, u.role, u.active, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`).get(token);
  if (!row || row.expires_at < Date.now() || !row.active) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}
const requireAuth = (req, res, next) => {
  const u = loadUser(req);
  if (!u) return fail(res, 401, 'נדרשת התחברות');
  req.user = u;
  next();
};
const requireAdmin = (req, res, next) =>
  req.user.role === 'admin' ? next() : fail(res, 403, 'פעולה למנהלים בלבד');

function audit(vehicleId, userId, action, field = null, oldV = null, newV = null) {
  db.prepare('INSERT INTO audit_log (vehicle_id, user_id, action, field, old_value, new_value) VALUES (?,?,?,?,?,?)')
    .run(vehicleId, userId, action, field, oldV == null ? null : String(oldV), newV == null ? null : String(newV));
}
function touch(vehicleId, userId) {
  db.prepare("UPDATE vehicles SET updated_by = ?, updated_at = datetime('now') WHERE id = ?").run(userId, vehicleId);
}

// ---------- התחברות ----------
const loginAttempts = new Map(); // הגנה בסיסית מפני ניחוש סיסמאות
function tooManyAttempts(key) {
  const now = Date.now();
  const list = (loginAttempts.get(key) || []).filter(t => now - t < 15 * 60e3);
  loginAttempts.set(key, list);
  return list.length >= 10;
}

app.get('/api/config', (req, res) => res.json({ googleEnabled: !!(GOOGLE_ID && GOOGLE_SECRET), statuses: STATUSES }));

app.post('/api/login', (req, res) => {
  const email = clean(req.body.email) || '';
  const password = req.body.password || '';
  const key = `${req.ip}|${email.toLowerCase()}`;
  if (tooManyAttempts(key)) return fail(res, 429, 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות');
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
    loginAttempts.get(key).push(Date.now());
    return fail(res, 401, 'אימייל או סיסמה שגויים');
  }
  createSession(res, u.id);
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req).sid;
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const u = loadUser(req);
  u ? res.json(u) : fail(res, 401, 'לא מחובר');
});

// Google OAuth (authorization code flow). נכנסים רק משתמשים שהמנהל הגדיר מראש לפי אימייל.
app.get('/auth/google', (req, res) => {
  if (!GOOGLE_ID || !GOOGLE_SECRET) return res.redirect('/?error=' + encodeURIComponent('התחברות עם גוגל לא הוגדרה בשרת'));
  const state = crypto.randomBytes(16).toString('base64url');
  res.append('Set-Cookie', `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${SECURE_COOKIE ? '; Secure' : ''}`);
  const q = new URLSearchParams({
    client_id: GOOGLE_ID, redirect_uri: `${BASE_URL}/auth/google/callback`, response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account',
  });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
});

app.get('/auth/google/callback', wrap(async (req, res) => {
  const back = msg => res.redirect('/?error=' + encodeURIComponent(msg));
  const { code, state } = req.query;
  if (!code || !state || state !== parseCookies(req).oauth_state) return back('התחברות עם גוגל נכשלה (state)');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: GOOGLE_ID, client_secret: GOOGLE_SECRET,
      redirect_uri: `${BASE_URL}/auth/google/callback`, grant_type: 'authorization_code',
    }),
  });
  const tok = await r.json();
  if (!tok.id_token) return back('התחברות עם גוגל נכשלה');
  // ה-id_token התקבל ישירות מגוגל בחיבור TLS מול ה-token endpoint, ולכן מותר לקרוא אותו ללא אימות חתימה.
  const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
  if (claims.aud !== GOOGLE_ID || !claims.email_verified) return back('חשבון הגוגל לא אומת');
  let u = db.prepare('SELECT * FROM users WHERE email = ?').get(claims.email);
  // אם הוגדר דומיין מורשה, משתמש חדש מהדומיין נוצר אוטומטית כמשתמש רגיל (בלי סיסמה)
  if (!u && GOOGLE_DOMAIN && claims.hd === GOOGLE_DOMAIN && claims.email.toLowerCase().endsWith('@' + GOOGLE_DOMAIN)) {
    const r = db.prepare('INSERT INTO users (email, name, role) VALUES (?,?,?)').run(claims.email, claims.name || claims.email, 'user');
    u = db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
  }
  if (!u || !u.active) return back(`החשבון ${claims.email} לא מורשה. בקשו ממנהל המערכת להוסיף אותו`);
  createSession(res, u.id);
  res.redirect('/');
}));

// ---------- רכבים ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: path.join(DATA_DIR, 'uploads'),
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + (
      { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[file.mimetype] || '.bin')),
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) =>
    cb(['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype) ? null : new Error('מותר להעלות תמונות בלבד'), true),
});

const VEHICLE_SELECT = `
  SELECT v.*, cu.name AS created_by_name, uu.name AS updated_by_name,
    (SELECT COUNT(*) FROM issues i WHERE i.vehicle_id = v.id AND i.resolved = 0) AS open_issues
  FROM vehicles v
  JOIN users cu ON cu.id = v.created_by
  JOIN users uu ON uu.id = v.updated_by`;

function queryVehicles(req, limit = 500) {
  const where = [], args = [];
  const { model, vin, from, to, status, location, archived } = req.query;
  where.push('v.archived = ?'); args.push(archived === '1' ? 1 : 0);
  if (location) { where.push('v.location LIKE ?'); args.push(`%${location}%`); }
  if (model) { where.push('v.model_code LIKE ?'); args.push(`%${model}%`); }
  if (vin) { where.push('v.vin LIKE ?'); args.push(`%${vin}%`); }
  if (from) { where.push('v.arrival_date >= ?'); args.push(from); }
  if (to) { where.push('v.arrival_date <= ?'); args.push(to); }
  if (status && STATUSES[status]) { where.push('v.status = ?'); args.push(status); }
  const sql = `${VEHICLE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY v.arrival_date DESC, v.id DESC LIMIT ${limit}`;
  return db.prepare(sql).all(...args);
}
app.get('/api/vehicles', requireAuth, (req, res) => res.json(queryVehicles(req)));

app.get('/api/models', requireAuth, (req, res) =>
  res.json(db.prepare('SELECT DISTINCT model_code FROM vehicles ORDER BY model_code').all().map(r => r.model_code)));

function validateVehicle(b, partial = false) {
  const out = {};
  const need = (k, label) => { if (!partial && !clean(b[k])) throw new Error(`חסר ${label}`); };
  need('vin', 'מספר שלדה'); need('model_code', 'קוד דגם');
  if (b.vin !== undefined) {
    out.vin = clean(b.vin).toUpperCase();
    if (!/^[A-Z0-9\-]{5,30}$/.test(out.vin)) throw new Error('מספר שלדה חייב להיות 5-30 תווים (אותיות, ספרות ומקף)');
  }
  if (b.model_code !== undefined) {
    out.model_code = clean(b.model_code);
    if (!out.model_code || out.model_code.length > 50) throw new Error('קוד דגם לא תקין');
  }
  if (b.description !== undefined) out.description = String(b.description).slice(0, 5000);
  if (b.status !== undefined) {
    if (!STATUSES[b.status]) throw new Error('סטטוס לא תקין');
    out.status = b.status;
  }
  for (const k of ['arrival_date', 'assembly_date']) {
    if (b[k] !== undefined) {
      const v = clean(b[k]) || null;
      if (v && !isDate(v)) throw new Error('תאריך לא תקין');
      out[k] = v;
    }
  }
  for (const k of ['location', 'color', 'customer_name']) {
    if (b[k] !== undefined) { out[k] = (clean(b[k]) || '').slice(0, 100) || null; }
  }
  if (b.sold_date !== undefined) {
    const v = clean(b.sold_date) || null;
    if (v && !isDate(v)) throw new Error('תאריך מכירה לא תקין');
    out.sold_date = v;
  }
  if (b.sale_price !== undefined) {
    const raw = clean(b.sale_price);
    if (raw === '' || raw === null) out.sale_price = null;
    else { const n = Number(raw); if (!isFinite(n) || n < 0) throw new Error('מחיר לא תקין'); out.sale_price = n; }
  }
  if (b.video_url !== undefined) {
    const v = clean(b.video_url) || null;
    if (v && !/^https?:\/\/\S+$/i.test(v)) throw new Error('קישור הסרטון חייב להתחיל ב-http:// או https://');
    out.video_url = v;
  }
  return out;
}

function insertVehicle(d, userId) {
  return db.prepare(`INSERT INTO vehicles (vin, model_code, description, status, arrival_date, assembly_date, video_url,
    location, color, customer_name, sale_price, sold_date, created_by, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(d.vin, d.model_code, d.description || '', d.status || 'unloaded', d.arrival_date || null, d.assembly_date || null,
      d.video_url || null, d.location || null, d.color || null, d.customer_name || null, d.sale_price ?? null,
      d.sold_date || null, userId, userId);
}
app.post('/api/vehicles', requireAuth, (req, res) => {
  let d;
  try { d = validateVehicle(req.body); } catch (e) { return fail(res, 400, e.message); }
  if (db.prepare('SELECT 1 FROM vehicles WHERE vin = ?').get(d.vin)) return fail(res, 409, 'מספר שלדה זה כבר קיים במערכת');
  const r = insertVehicle(d, req.user.id);
  audit(r.lastInsertRowid, req.user.id, 'create', null, null, d.vin);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.get('/api/vehicles/:id', requireAuth, (req, res) => {
  const v = db.prepare(`${VEHICLE_SELECT} WHERE v.id = ?`).get(req.params.id);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  v.issues = db.prepare(`SELECT i.*, cu.name AS created_by_name, ru.name AS resolved_by_name FROM issues i
    JOIN users cu ON cu.id = i.created_by LEFT JOIN users ru ON ru.id = i.resolved_by
    WHERE i.vehicle_id = ? ORDER BY i.resolved, i.id DESC`).all(v.id);
  v.photos = db.prepare(`SELECT p.id, p.filename, p.uploaded_at, u.name AS uploaded_by_name FROM photos p
    JOIN users u ON u.id = p.uploaded_by WHERE p.vehicle_id = ? AND p.removed = 0 ORDER BY p.id`).all(v.id);
  v.history = db.prepare(`SELECT a.*, u.name AS user_name FROM audit_log a JOIN users u ON u.id = a.user_id
    WHERE a.vehicle_id = ? ORDER BY a.id DESC`).all(v.id);
  res.json(v);
});

app.patch('/api/vehicles/:id', requireAuth, (req, res) => {
  const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(req.params.id);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  let d;
  try { d = validateVehicle(req.body, true); } catch (e) { return fail(res, 400, e.message); }
  if (d.vin && d.vin !== v.vin.toUpperCase() && db.prepare('SELECT 1 FROM vehicles WHERE vin = ? AND id != ?').get(d.vin, v.id))
    return fail(res, 409, 'מספר שלדה זה כבר קיים במערכת');
  if (d.status === 'sold' && !v.sold_date && d.sold_date === undefined) d.sold_date = new Date().toISOString().slice(0, 10);
  const changed = Object.keys(d).filter(k => (d[k] ?? null) !== (v[k] ?? null));
  if (!changed.length) return res.json({ changed: 0 });
  db.exec('BEGIN');
  try {
    for (const k of changed) {
      db.prepare(`UPDATE vehicles SET ${k} = ? WHERE id = ?`).run(d[k], v.id);
      audit(v.id, req.user.id, k === 'status' ? 'status' : 'update', k, v[k], d[k]);
    }
    touch(v.id, req.user.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ changed: changed.length });
});

// ארכיון (מנהל בלבד): הרכב נשאר במערכת עם כל ההיסטוריה, אך מוסתר מהחיפוש
app.post('/api/vehicles/:id/archive', requireAuth, requireAdmin, (req, res) => {
  const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(req.params.id);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  const a = req.body.archived ? 1 : 0;
  if (a === v.archived) return res.json({ changed: 0 });
  db.prepare('UPDATE vehicles SET archived = ? WHERE id = ?').run(a, v.id);
  audit(v.id, req.user.id, a ? 'archive' : 'unarchive');
  touch(v.id, req.user.id);
  res.json({ changed: 1 });
});

// סיכום ודוחות
app.get('/api/summary', requireAuth, (req, res) => {
  const byStatus = db.prepare('SELECT status, COUNT(*) AS n FROM vehicles WHERE archived = 0 GROUP BY status').all();
  const byModel = db.prepare(`SELECT model_code, COUNT(*) AS total,
    SUM(status IN ('in_store')) AS in_store, SUM(status = 'sold') AS sold FROM vehicles WHERE archived = 0
    GROUP BY model_code ORDER BY total DESC LIMIT 50`).all();
  const sales = db.prepare(`SELECT substr(sold_date,1,7) AS month, COUNT(*) AS n, COALESCE(SUM(sale_price),0) AS total
    FROM vehicles WHERE status = 'sold' AND sold_date IS NOT NULL AND archived = 0 GROUP BY month ORDER BY month DESC LIMIT 24`).all();
  const openIssues = db.prepare(`SELECT COUNT(*) AS issues, COUNT(DISTINCT vehicle_id) AS vehicles FROM issues i
    JOIN vehicles v ON v.id = i.vehicle_id WHERE i.resolved = 0 AND v.archived = 0`).get();
  res.json({ byStatus, byModel, sales, openIssues });
});

// ייצוא לאקסל (לפי אותם מסננים של החיפוש)
const COLS = [
  ['vin', 'מספר שלדה'], ['model_code', 'קוד דגם'], ['status', 'סטטוס'], ['arrival_date', 'תאריך הגעה'],
  ['assembly_date', 'תאריך הרכבה'], ['location', 'מיקום'], ['color', 'צבע'], ['description', 'הערות'],
  ['video_url', 'קישור לסרטון'], ['customer_name', 'לקוח'], ['sale_price', 'מחיר מכירה'], ['sold_date', 'תאריך מכירה'],
];
app.get('/api/export.xlsx', requireAuth, wrap(async (req, res) => {
  const rows = queryVehicles(req, 100000);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('רכבים', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = [...COLS.map(([k, h]) => ({ header: h, key: k, width: k === 'description' ? 40 : 18 })),
    { header: 'תקלות פתוחות', key: 'open_issues', width: 14 }, { header: 'עודכן ע"י', key: 'updated_by_name', width: 16 }];
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow({ ...r, status: STATUSES[r.status] || r.status });
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="vehicles.xlsx"' });
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));

app.get('/api/import-template.xlsx', requireAuth, wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('רכבים', { views: [{ rightToLeft: true }] });
  const cols = COLS.filter(([k]) => !['customer_name', 'sale_price', 'sold_date'].includes(k));
  ws.columns = cols.map(([k, h]) => ({ header: h, key: k, width: 18 }));
  ws.getRow(1).font = { bold: true };
  ws.addRow({ vin: 'LZSABC123456789', model_code: 'GC-4', status: 'בדרך', arrival_date: '2026-12-31', location: 'מחסן א', color: 'לבן', description: 'דוגמה - למחוק שורה זו' });
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="import-template.xlsx"' });
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));

// ייבוא מאקסל. dry=1 בודק בלי לשמור
const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const cellText = c => {
  if (c == null) return '';
  if (c instanceof Date) return c.toISOString().slice(0, 10);
  if (typeof c === 'object') return String(c.text ?? c.result ?? (c.richText || []).map(t => t.text).join('') ?? '').trim();
  return String(c).trim();
};
app.post('/api/import', requireAuth, (req, res) => {
  importUpload.single('file')(req, res, async err => {
    try {
      if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'קובץ גדול מ-5MB' : err.message);
      if (!req.file) return fail(res, 400, 'לא נבחר קובץ');
      const wb = new ExcelJS.Workbook();
      try { await wb.xlsx.load(req.file.buffer); } catch { return fail(res, 400, 'הקובץ אינו קובץ xlsx תקין'); }
      const ws = wb.worksheets[0];
      if (!ws) return fail(res, 400, 'הקובץ ריק');
      const byLabel = Object.fromEntries(COLS.map(([k, h]) => [h, k]));
      const byStatusLabel = Object.fromEntries(Object.entries(STATUSES).map(([k, v]) => [v, k]));
      const colKey = {};
      ws.getRow(1).eachCell((c, n) => { const t = cellText(c.value); const k = byLabel[t] || (COLS.some(([kk]) => kk === t) ? t : null); if (k) colKey[n] = k; });
      if (!Object.values(colKey).includes('vin') || !Object.values(colKey).includes('model_code'))
        return fail(res, 400, 'בשורה הראשונה חייבות להיות עמודות "מספר שלדה" ו"קוד דגם". אפשר להוריד תבנית');
      const dry = req.query.dry === '1';
      let added = 0; const skipped = []; const seen = new Set();
      db.exec('BEGIN');
      try {
        ws.eachRow((row, rn) => {
          if (rn === 1) return;
          const raw = {};
          for (const [n, k] of Object.entries(colKey)) raw[k] = cellText(row.getCell(Number(n)).value);
          if (!Object.values(raw).some(Boolean)) return;
          if (raw.status) raw.status = byStatusLabel[raw.status] || raw.status;
          if (!raw.status) delete raw.status;
          for (const k of Object.keys(raw)) if (raw[k] === '') delete raw[k];
          try {
            const d = validateVehicle(raw);
            if (seen.has(d.vin) || db.prepare('SELECT 1 FROM vehicles WHERE vin = ?').get(d.vin)) throw new Error('מספר שלדה כבר קיים');
            seen.add(d.vin);
            const r = insertVehicle(d, req.user.id);
            audit(r.lastInsertRowid, req.user.id, 'create', 'import', null, d.vin);
            added++;
          } catch (e) { skipped.push({ row: rn, reason: e.message }); }
        });
        db.exec(dry ? 'ROLLBACK' : 'COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      res.json({ dry, added, skipped });
    } catch (e) { console.error(e); fail(res, 500, 'שגיאת שרת'); }
  });
});

// תקלות
app.post('/api/vehicles/:id/issues', requireAuth, (req, res) => {
  const v = db.prepare('SELECT id FROM vehicles WHERE id = ?').get(req.params.id);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  const text = clean(req.body.description);
  if (!text) return fail(res, 400, 'חסר תיאור תקלה');
  const r = db.prepare('INSERT INTO issues (vehicle_id, description, created_by) VALUES (?,?,?)')
    .run(v.id, text.slice(0, 2000), req.user.id);
  audit(v.id, req.user.id, 'issue_add', 'תקלה', null, text.slice(0, 200));
  touch(v.id, req.user.id);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.patch('/api/issues/:id', requireAuth, (req, res) => {
  const i = db.prepare('SELECT * FROM issues WHERE id = ?').get(req.params.id);
  if (!i) return fail(res, 404, 'תקלה לא נמצאה');
  const resolved = req.body.resolved ? 1 : 0;
  if (resolved === i.resolved) return res.json({ changed: 0 });
  if (resolved) db.prepare("UPDATE issues SET resolved = 1, resolved_by = ?, resolved_at = datetime('now') WHERE id = ?").run(req.user.id, i.id);
  else db.prepare('UPDATE issues SET resolved = 0, resolved_by = NULL, resolved_at = NULL WHERE id = ?').run(i.id);
  audit(i.vehicle_id, req.user.id, resolved ? 'issue_resolve' : 'issue_reopen', 'תקלה', null, i.description.slice(0, 200));
  touch(i.vehicle_id, req.user.id);
  res.json({ changed: 1 });
});

// תמונות
app.post('/api/vehicles/:id/photos', requireAuth, (req, res, next) => {
  if (!db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(req.params.id)) return fail(res, 404, 'רכב לא נמצא');
  upload.array('photos', 10)(req, res, err => {
    if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'קובץ גדול מ-10MB' : err.message);
    if (!req.files?.length) return fail(res, 400, 'לא נבחרו קבצים');
    for (const f of req.files) {
      db.prepare('INSERT INTO photos (vehicle_id, filename, original_name, uploaded_by) VALUES (?,?,?,?)')
        .run(req.params.id, f.filename, f.originalname, req.user.id);
      audit(Number(req.params.id), req.user.id, 'photo_add', 'תמונה', null, f.originalname);
    }
    touch(req.params.id, req.user.id);
    res.status(201).json({ added: req.files.length });
  });
});

app.delete('/api/photos/:id', requireAuth, (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ? AND removed = 0').get(req.params.id);
  if (!p) return fail(res, 404, 'תמונה לא נמצאה');
  // מסמנים כמוסרת ולא מוחקים את הקובץ, כדי שהיומן יישאר שלם
  db.prepare('UPDATE photos SET removed = 1 WHERE id = ?').run(p.id);
  audit(p.vehicle_id, req.user.id, 'photo_remove', 'תמונה', p.original_name, null);
  touch(p.vehicle_id, req.user.id);
  res.json({ ok: true });
});

// קבצי תמונות - רק למחוברים
app.get('/uploads/:file', requireAuth, (req, res) => {
  const f = path.basename(req.params.file);
  const full = path.join(DATA_DIR, 'uploads', f);
  if (!fs.existsSync(full)) return res.sendStatus(404);
  res.set('X-Content-Type-Options', 'nosniff').sendFile(full);
});

// ---------- ניהול משתמשים (מנהל בלבד) ----------
app.get('/api/users', requireAuth, requireAdmin, (req, res) =>
  res.json(db.prepare('SELECT id, email, name, role, active, created_at, (password_hash IS NOT NULL) AS has_password FROM users ORDER BY id').all()));

app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
  const email = clean(req.body.email), name = clean(req.body.name), password = req.body.password || '';
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return fail(res, 400, 'אימייל לא תקין');
  if (!name) return fail(res, 400, 'חסר שם');
  if (password && password.length < 8) return fail(res, 400, 'סיסמה חייבת להכיל לפחות 8 תווים');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return fail(res, 409, 'משתמש עם אימייל זה כבר קיים');
  // בלי סיסמה = כניסה עם גוגל בלבד
  const r = db.prepare('INSERT INTO users (email, name, role, password_hash) VALUES (?,?,?,?)')
    .run(email, name, role, password ? hashPassword(password) : null);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.patch('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return fail(res, 404, 'משתמש לא נמצא');
  const isSelf = u.id === req.user.id;
  if (req.body.active !== undefined) {
    if (isSelf && !req.body.active) return fail(res, 400, 'אי אפשר להשבית את עצמך');
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, u.id);
    if (!req.body.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  }
  if (req.body.role !== undefined) {
    if (isSelf) return fail(res, 400, 'אי אפשר לשנות את ההרשאה של עצמך');
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(req.body.role === 'admin' ? 'admin' : 'user', u.id);
  }
  if (req.body.name !== undefined && clean(req.body.name)) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(clean(req.body.name), u.id);
  if (req.body.password) {
    if (req.body.password.length < 8) return fail(res, 400, 'סיסמה חייבת להכיל לפחות 8 תווים');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.password), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  }
  res.json({ ok: true });
});

// ---------- סטטי ----------
app.use((req, res, next) => {
  res.set({ 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', (req, res) => fail(res, 404, 'לא נמצא'));
app.use((err, req, res, next) => {
  console.error(err);
  fail(res, 500, 'שגיאת שרת');
});

db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
if (require.main === module) app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
module.exports = app;
