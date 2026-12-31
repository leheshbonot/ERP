const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const ExcelJS = require('exceljs');
const { query, all, one, tx, init, NOW, hashPassword, verifyPassword } = require('./db');

const PORT = process.env.PORT || 3000;
// ב-Vercel הכתובת מגיעה אוטומטית; אפשר לדרוס עם BASE_URL (למשל דומיין מותאם)
const BASE_URL = (process.env.BASE_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`)
  || `http://localhost:${PORT}`).replace(/\/$/, '');
const GOOGLE_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_DOMAIN = (process.env.GOOGLE_ALLOWED_DOMAIN || '').toLowerCase().replace(/^@/, '');
const REMEMBER_DAYS = 180; // "זכור אותי": נשאר מחובר, והתוקף מתחדש בשימוש
const SHORT_HOURS = 24;   // בלי "זכור אותי": עוגייה זמנית (נמחקת בסגירת הדפדפן) ותוקף יום
const SECURE_COOKIE = BASE_URL.startsWith('https://');
const MAX_UPLOAD = 4 * 1024 * 1024; // מגבלת גוף בקשה ב-Vercel היא 4.5MB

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

// הרשאות. מנהל מערכת (admin) מורשה לכל דבר. משתמש רגיל מקבל רק את מה שהוגדר לו; צפייה ברכבים מותרת לכל משתמש פעיל.
const PERMS = {
  add: 'הוספת רכב',
  edit: 'עריכת פרטי רכב וסטטוס',
  issues: 'ניהול תקלות',
  photos: 'העלאה והסרה של תמונות',
  archive: 'העברה לארכיון (מחיקה)',
  export: 'ייצוא לאקסל',
  import: 'ייבוא מאקסל',
  parts_view: 'צפייה במלאי חלפים',
  parts_edit: 'הוספה ועריכה של חלפים (כולל תמונות)',
};
const DEFAULT_PERMS = ['add', 'edit', 'issues', 'photos', 'export', 'import', 'parts_view', 'parts_edit'];
const parsePerms = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim()).filter(x => PERMS[x]))];
const can = (user, perm) => user.role === 'admin' || user.permissions.includes(perm);
const requirePerm = perm => (req, res, next) => (can(req.user, perm) ? next() : fail(res, 403, 'אין לך הרשאה לפעולה זו'));

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ---------- עזרים ----------
const fail = (res, code, msg) => res.status(code).json({ error: msg });
const A = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// ראוטר שעוטף כל handler (כולל middleware) כך ששגיאות אסינכרוניות מגיעות ל-error handler
const route = {};
for (const m of ['get', 'post', 'patch', 'delete']) route[m] = (p, ...fns) => app[m](p, ...fns.map(A));
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const clean = v => (typeof v === 'string' ? v.trim() : v);

// גרסת האתר (משתנה בכל פריסה) וגרסת ה-APK העדכנית. האפליקציה בנייד משווה מולן כדי להציג "יש עדכון".
const BUILD = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || String(Date.now());
const APK_LATEST = process.env.APK_LATEST_VERSION || '1.0.2';
const APK_URL = process.env.APK_URL || 'https://github.com/leheshbonot/ERP/releases/latest/download/vehicle-inventory.apk';
route.get('/api/version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ build: BUILD, apk: { latest: APK_LATEST, url: APK_URL } });
});

// אתחול המסד (יצירת טבלאות) לפני הבקשה הראשונה
app.use(A(async (req, res, next) => {
  try { await init(); } catch (e) { console.error(e); return fail(res, 503, 'מסד הנתונים אינו זמין. בדקו את הגדרת DATABASE_URL'); }
  next();
}));

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
const ttlMs = remember => (remember ? REMEMBER_DAYS * 86400e3 : SHORT_HOURS * 3600e3);
function setSid(res, token, remember) {
  res.append('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax${remember ? `; Max-Age=${REMEMBER_DAYS * 86400}` : ''}${SECURE_COOKIE ? '; Secure' : ''}`);
}
async function createSession(res, userId, remember) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query('INSERT INTO sessions (token, user_id, expires_at, remember) VALUES ($1,$2,$3,$4)',
    [token, userId, Date.now() + ttlMs(remember), remember ? 1 : 0]);
  setSid(res, token, remember);
}
async function loadUser(req, res) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const row = await one(`SELECT u.id, u.email, u.name, u.role, u.active, u.permissions, s.expires_at, s.remember
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1`, [token]);
  if (!row || Number(row.expires_at) < Date.now() || !row.active) return null;
  // חידוש תוקף: כשנשארה פחות ממחצית התקופה, מאריכים (כך מי שמשתמש באפליקציה לא נזרק החוצה)
  const ttl = ttlMs(row.remember);
  if (res && Number(row.expires_at) - Date.now() < ttl / 2) {
    await query('UPDATE sessions SET expires_at = $1 WHERE token = $2', [Date.now() + ttl, token]);
    setSid(res, token, !!row.remember);
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role, permissions: parsePerms(row.permissions) };
}
const requireAuth = async (req, res, next) => {
  const u = await loadUser(req, res);
  if (!u) return fail(res, 401, 'נדרשת התחברות');
  req.user = u;
  next();
};
const requireAdmin = (req, res, next) =>
  req.user.role === 'admin' ? next() : fail(res, 403, 'פעולה למנהלים בלבד');

// q = query או פונקציית הטרנזקציה
async function audit(q, vehicleId, userId, action, field = null, oldV = null, newV = null) {
  await q('INSERT INTO audit_log (vehicle_id, user_id, action, field, old_value, new_value) VALUES ($1,$2,$3,$4,$5,$6)',
    [vehicleId, userId, action, field, oldV == null ? null : String(oldV), newV == null ? null : String(newV)]);
}
const touch = (q, vehicleId, userId) =>
  q(`UPDATE vehicles SET updated_by = $1, updated_at = ${NOW} WHERE id = $2`, [userId, vehicleId]);

// ---------- התחברות ----------
const loginAttempts = new Map(); // הגנה בסיסית (בסביבה serverless היא לכל instance בנפרד)
function tooManyAttempts(key) {
  const now = Date.now();
  const list = (loginAttempts.get(key) || []).filter(t => now - t < 15 * 60e3);
  loginAttempts.set(key, list);
  return list.length >= 10;
}

route.get('/api/config', (req, res) => res.json({ googleEnabled: !!(GOOGLE_ID && GOOGLE_SECRET), statuses: STATUSES, permissions: PERMS }));

route.post('/api/login', async (req, res) => {
  const email = clean(req.body.email) || '';
  const password = req.body.password || '';
  const key = `${req.ip}|${email.toLowerCase()}`;
  if (tooManyAttempts(key)) return fail(res, 429, 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות');
  const u = await one('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
    loginAttempts.get(key).push(Date.now());
    return fail(res, 401, 'אימייל או סיסמה שגויים');
  }
  await createSession(res, u.id, !!req.body.remember);
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role, permissions: parsePerms(u.permissions) });
});

route.post('/api/logout', async (req, res) => {
  const token = parseCookies(req).sid;
  if (token) await query('DELETE FROM sessions WHERE token = $1', [token]);
  res.append('Set-Cookie', `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE_COOKIE ? '; Secure' : ''}`);
  res.json({ ok: true });
});

route.get('/api/me', async (req, res) => {
  const u = await loadUser(req, res);
  u ? res.json(u) : fail(res, 401, 'לא מחובר');
});

// Google OAuth (authorization code flow). נכנסים רק משתמשים שהמנהל הגדיר מראש לפי אימייל (או דומיין מורשה).
route.get('/auth/google', (req, res) => {
  if (!GOOGLE_ID || !GOOGLE_SECRET) return res.redirect('/?error=' + encodeURIComponent('התחברות עם גוגל לא הוגדרה בשרת'));
  const state = crypto.randomBytes(16).toString('base64url');
  res.append('Set-Cookie', `oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${SECURE_COOKIE ? '; Secure' : ''}`);
  const q = new URLSearchParams({
    client_id: GOOGLE_ID, redirect_uri: `${BASE_URL}/auth/google/callback`, response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account',
  });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
});

route.get('/auth/google/callback', async (req, res) => {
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
  let u = await one('SELECT * FROM users WHERE lower(email) = lower($1)', [claims.email]);
  // אם הוגדר דומיין מורשה, משתמש חדש מהדומיין נוצר אוטומטית כמשתמש רגיל (בלי סיסמה)
  if (!u && GOOGLE_DOMAIN && claims.hd === GOOGLE_DOMAIN && claims.email.toLowerCase().endsWith('@' + GOOGLE_DOMAIN)) {
    u = await one('INSERT INTO users (email, name, role) VALUES ($1,$2,$3) RETURNING *', [claims.email, claims.name || claims.email, 'user']);
  }
  if (!u || !u.active) return back(`החשבון ${claims.email} לא מורשה. בקשו ממנהל המערכת להוסיף אותו`);
  await createSession(res, u.id, true);
  res.redirect('/');
});

// ---------- רכבים ----------
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD, files: 10 },
  fileFilter: (req, file, cb) => cb(IMAGE_TYPES.includes(file.mimetype) ? null : new Error('מותר להעלות תמונות בלבד'), true),
});

const VEHICLE_SELECT = `
  SELECT v.*, cu.name AS created_by_name, uu.name AS updated_by_name,
    (SELECT COUNT(*)::int FROM issues i WHERE i.vehicle_id = v.id AND i.resolved = 0) AS open_issues
  FROM vehicles v
  JOIN users cu ON cu.id = v.created_by
  JOIN users uu ON uu.id = v.updated_by`;

function queryVehicles(req, limit = 500) {
  const where = [], args = [];
  const add = (cond, val) => { args.push(val); where.push(cond.replace('?', '$' + args.length)); };
  const { model, model_text, vin, from, to, status, location, archived } = req.query;
  add('v.archived = ?', archived === '1' ? 1 : 0);
  if (location) add('v.location ILIKE ?', `%${location}%`);
  const models = [].concat(model || []).filter(Boolean); // אפשר לשלוח כמה דגמים: ?model=a&model=b
  if (models.length) add('v.model_code = ANY(?)', models);
  if (model_text) add('v.model_text ILIKE ?', `%${model_text}%`);
  // חיפוש חופשי: כל מילה חייבת להופיע באחד השדות (שלדה, דגם, קוד דגם, צבע, מיקום, הערות, לקוח, או תווית סטטוס)
  const tokens = String(req.query.q || '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  for (const raw of tokens) {
    const t = raw.slice(0, 60);
    args.push('%' + t.replace(/[\\%_]/g, c => '\\' + c) + '%');
    const n = args.length;
    let cond = ['v.vin', 'v.model_code', 'v.model_text', 'v.color', 'v.location', 'v.description', 'v.customer_name'].map(c => `${c} ILIKE $${n}`).join(' OR ');
    const sts = Object.entries(STATUSES).filter(([, label]) => label.includes(t)).map(([k]) => k);
    if (sts.length) { args.push(sts); cond += ` OR v.status = ANY($${args.length})`; }
    where.push(`(${cond})`);
  }
  if (vin) add('v.vin ILIKE ?', `%${vin}%`);
  if (from) add('v.arrival_date >= ?', from);
  if (to) add('v.arrival_date <= ?', to);
  const statuses = [].concat(status || []).filter(x => STATUSES[x]); // אפשר כמה סטטוסים: ?status=a&status=b
  if (statuses.length) add('v.status = ANY(?)', statuses);
  return all(`${VEHICLE_SELECT} WHERE ${where.join(' AND ')}
    ORDER BY v.arrival_date DESC NULLS LAST, v.id DESC LIMIT ${limit}`, args);
}
route.get('/api/vehicles', requireAuth, async (req, res) => res.json(await queryVehicles(req)));

// רשימת הדגמים. all=1 מוסיף גם דגמים ישנים שקיימים ברכבים אך לא ברשימה (לצורך סינון בחיפוש)
route.get('/api/models', requireAuth, async (req, res) => {
  const names = (await all('SELECT name FROM models ORDER BY id')).map(r => r.name);
  if (req.query.all === '1') {
    for (const r of await all('SELECT DISTINCT model_code FROM vehicles ORDER BY model_code')) if (!names.includes(r.model_code)) names.push(r.model_code);
  }
  res.json(names);
});

route.post('/api/models', requireAuth, requireAdmin, async (req, res) => {
  const name = clean(req.body.name);
  if (!name || name.length > 50) return fail(res, 400, 'שם דגם לא תקין (עד 50 תווים)');
  if (await one('SELECT 1 FROM models WHERE lower(name) = lower($1)', [name])) return fail(res, 409, 'הדגם כבר קיים ברשימה');
  await query('INSERT INTO models (name, created_by) VALUES ($1,$2)', [name, req.user.id]);
  res.status(201).json({ ok: true });
});

// דגם חייב להיות מהרשימה. רכב ותיק שדגמו לא ברשימה יכול להישאר עם הערך הקיים.
async function assertModel(q, name, current = null) {
  if (name === undefined || name === current) return;
  if (!(await q('SELECT 1 FROM models WHERE name = $1', [name])).rows.length) throw new Error('הדגם חייב להיות מהרשימה. מנהל יכול להוסיף דגמים חדשים');
}

function validateVehicle(b, partial = false) {
  const out = {};
  const need = (k, label) => { if (!partial && !clean(b[k])) throw new Error(`חסר ${label}`); };
  need('vin', 'מספר שלדה'); need('model_code', 'דגם');
  if (b.vin !== undefined) {
    out.vin = clean(b.vin).toUpperCase();
    if (!/^[A-Z0-9\-]{5,30}$/.test(out.vin)) throw new Error('מספר שלדה חייב להיות 5-30 תווים (אותיות, ספרות ומקף)');
  }
  if (b.model_code !== undefined) {
    out.model_code = clean(b.model_code);
    if (!out.model_code || out.model_code.length > 50) throw new Error('דגם לא תקין');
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
  for (const k of ['location', 'color', 'customer_name', 'model_text']) {
    if (b[k] !== undefined) out[k] = (clean(b[k]) || '').slice(0, 100) || null;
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

async function insertVehicle(q, d, userId) {
  const r = await q(`INSERT INTO vehicles (vin, model_code, model_text, description, status, arrival_date, assembly_date, video_url,
    location, color, customer_name, sale_price, sold_date, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
    RETURNING id`,
    [d.vin, d.model_code, d.model_text || null, d.description || '', d.status || 'unloaded', d.arrival_date || null, d.assembly_date || null,
      d.video_url || null, d.location || null, d.color || null, d.customer_name || null, d.sale_price ?? null,
      d.sold_date || null, userId]);
  return r.rows[0].id;
}

route.post('/api/vehicles', requireAuth, requirePerm('add'), async (req, res) => {
  let d;
  try { d = validateVehicle(req.body); await assertModel(query, d.model_code); } catch (e) { return fail(res, 400, e.message); }
  if (await one('SELECT 1 FROM vehicles WHERE vin = $1', [d.vin])) return fail(res, 409, 'מספר שלדה זה כבר קיים במערכת');
  const id = await tx(async q => {
    const vid = await insertVehicle(q, d, req.user.id);
    await audit(q, vid, req.user.id, 'create', null, null, d.vin);
    return vid;
  });
  res.status(201).json({ id });
});

route.get('/api/vehicles/:id', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const v = Number.isInteger(id) && await one(`${VEHICLE_SELECT} WHERE v.id = $1`, [id]);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  v.issues = await all(`SELECT i.*, cu.name AS created_by_name, ru.name AS resolved_by_name FROM issues i
    JOIN users cu ON cu.id = i.created_by LEFT JOIN users ru ON ru.id = i.resolved_by
    WHERE i.vehicle_id = $1 ORDER BY i.resolved, i.id DESC`, [v.id]);
  v.photos = await all(`SELECT p.id, p.uploaded_at, u.name AS uploaded_by_name FROM photos p
    JOIN users u ON u.id = p.uploaded_by WHERE p.vehicle_id = $1 AND p.removed = 0 ORDER BY p.id`, [v.id]);
  v.history = await all(`SELECT a.*, u.name AS user_name FROM audit_log a JOIN users u ON u.id = a.user_id
    WHERE a.vehicle_id = $1 ORDER BY a.id DESC`, [v.id]);
  res.json(v);
});

route.patch('/api/vehicles/:id', requireAuth, requirePerm('edit'), async (req, res) => {
  const v = await one('SELECT * FROM vehicles WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  let d;
  try { d = validateVehicle(req.body, true); await assertModel(query, d.model_code, v.model_code); } catch (e) { return fail(res, 400, e.message); }
  if (d.vin && d.vin !== v.vin && await one('SELECT 1 FROM vehicles WHERE vin = $1 AND id != $2', [d.vin, v.id]))
    return fail(res, 409, 'מספר שלדה זה כבר קיים במערכת');
  if (d.status === 'sold' && !v.sold_date && d.sold_date === undefined) d.sold_date = new Date().toISOString().slice(0, 10);
  const changed = Object.keys(d).filter(k => (d[k] ?? null) !== (v[k] ?? null));
  if (!changed.length) return res.json({ changed: 0 });
  await tx(async q => {
    for (const k of changed) { // שמות העמודות מגיעים רק מ-validateVehicle (רשימה סגורה)
      await q(`UPDATE vehicles SET ${k} = $1 WHERE id = $2`, [d[k], v.id]);
      await audit(q, v.id, req.user.id, k === 'status' ? 'status' : 'update', k, v[k], d[k]);
    }
    await touch(q, v.id, req.user.id);
  });
  res.json({ changed: changed.length });
});

// ארכיון (מנהל בלבד): הרכב נשאר במערכת עם כל ההיסטוריה, אך מוסתר מהחיפוש
route.post('/api/vehicles/:id/archive', requireAuth, requirePerm('archive'), async (req, res) => {
  const v = await one('SELECT * FROM vehicles WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  const a = req.body.archived ? 1 : 0;
  if (a === v.archived) return res.json({ changed: 0 });
  await tx(async q => {
    await q('UPDATE vehicles SET archived = $1 WHERE id = $2', [a, v.id]);
    await audit(q, v.id, req.user.id, a ? 'archive' : 'unarchive');
    await touch(q, v.id, req.user.id);
  });
  res.json({ changed: 1 });
});

// מחיקה לצמיתות (מנהל מערכת בלבד): מוחקת את הרכב ואת כל התקלות, התמונות וההיסטוריה שלו.
// נשארת רשומת מחיקה ביומן (מי מחק, מתי ופרטי הרכב), כדי שתהיה אחריות גם אחרי המחיקה.
route.delete('/api/vehicles/:id', requireAuth, requireAdmin, async (req, res) => {
  const v = await one(`SELECT v.*, cu.name AS created_by_name FROM vehicles v JOIN users cu ON cu.id = v.created_by WHERE v.id = $1`, [parseInt(req.params.id, 10) || 0]);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  const summary = `דגם: ${v.model_code}; סטטוס: ${STATUSES[v.status] || v.status}; נוצר ע"י ${v.created_by_name} ב-${v.created_at}`;
  await tx(async q => {
    await q('DELETE FROM audit_log WHERE vehicle_id = $1', [v.id]);
    await q('DELETE FROM photos WHERE vehicle_id = $1', [v.id]);
    await q('DELETE FROM issues WHERE vehicle_id = $1', [v.id]);
    await q('DELETE FROM vehicles WHERE id = $1', [v.id]);
    await audit(q, null, req.user.id, 'vehicle_delete', v.vin, summary, null);
  });
  res.json({ ok: true });
});

// סיכום ודוחות
route.get('/api/summary', requireAuth, async (req, res) => {
  const [byStatus, byModel, sales, openIssues] = await Promise.all([
    all('SELECT status, COUNT(*)::int AS n FROM vehicles WHERE archived = 0 GROUP BY status'),
    all(`SELECT model_code, COUNT(*)::int AS total,
      SUM(CASE WHEN status = 'in_store' THEN 1 ELSE 0 END)::int AS in_store,
      SUM(CASE WHEN status = 'sold' THEN 1 ELSE 0 END)::int AS sold FROM vehicles WHERE archived = 0
      GROUP BY model_code ORDER BY total DESC LIMIT 50`),
    all(`SELECT substr(sold_date,1,7) AS month, COUNT(*)::int AS n, COALESCE(SUM(sale_price),0)::float8 AS total
      FROM vehicles WHERE status = 'sold' AND sold_date IS NOT NULL AND archived = 0 GROUP BY 1 ORDER BY 1 DESC LIMIT 24`),
    one(`SELECT COUNT(*)::int AS issues, COUNT(DISTINCT vehicle_id)::int AS vehicles FROM issues i
      JOIN vehicles v ON v.id = i.vehicle_id WHERE i.resolved = 0 AND v.archived = 0`),
  ]);
  res.json({ byStatus, byModel, sales, openIssues });
});

// ייצוא לאקסל (לפי אותם מסננים של החיפוש)
const COLS = [
  ['vin', 'מספר שלדה'], ['model_code', 'דגם'], ['model_text', 'קוד דגם'], ['status', 'סטטוס'], ['arrival_date', 'תאריך הגעה'],
  ['assembly_date', 'תאריך הרכבה'], ['location', 'מיקום'], ['color', 'צבע'], ['description', 'הערות'],
  ['video_url', 'קישור לסרטון'], ['customer_name', 'לקוח'], ['sale_price', 'מחיר מכירה'], ['sold_date', 'תאריך מכירה'],
];
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
route.get('/api/export.xlsx', requireAuth, requirePerm('export'), async (req, res) => {
  const rows = await queryVehicles(req, 100000);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('רכבים', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = [...COLS.map(([k, h]) => ({ header: h, key: k, width: k === 'description' ? 40 : 18 })),
    { header: 'תקלות פתוחות', key: 'open_issues', width: 14 }, { header: 'עודכן ע"י', key: 'updated_by_name', width: 16 }];
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow({ ...r, status: STATUSES[r.status] || r.status });
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="vehicles.xlsx"' });
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

route.get('/api/import-template.xlsx', requireAuth, requirePerm('import'), async (req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('רכבים', { views: [{ rightToLeft: true }] });
  const cols = COLS.filter(([k]) => !['customer_name', 'sale_price', 'sold_date'].includes(k));
  ws.columns = cols.map(([k, h]) => ({ header: h, key: k, width: 18 }));
  ws.getRow(1).font = { bold: true };
  ws.addRow({ vin: 'LZSABC123456789', model_code: 'ארגז', status: 'בדרך', arrival_date: '2026-12-31', location: 'מחסן א', color: 'לבן', description: 'דוגמה - למחוק שורה זו' });
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="import-template.xlsx"' });
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

// ייבוא מאקסל. dry=1 בודק בלי לשמור
const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD } });
const cellText = c => {
  if (c == null) return '';
  if (c instanceof Date) return c.toISOString().slice(0, 10);
  if (typeof c === 'object') return String(c.text ?? c.result ?? (c.richText || []).map(t => t.text).join('') ?? '').trim();
  return String(c).trim();
};
route.post('/api/import', requireAuth, requirePerm('import'), (req, res, next) => {
  importUpload.single('file')(req, res, err => {
    if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'קובץ גדול מ-4MB' : err.message);
    next();
  });
}, async (req, res) => {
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
    return fail(res, 400, 'בשורה הראשונה חייבות להיות עמודות "מספר שלדה" ו"דגם". אפשר להוריד תבנית');
  const dry = req.query.dry === '1';
  const rows = [];
  ws.eachRow((row, rn) => {
    if (rn === 1) return;
    const raw = {};
    for (const [n, k] of Object.entries(colKey)) raw[k] = cellText(row.getCell(Number(n)).value);
    if (!Object.values(raw).some(Boolean)) return;
    if (raw.status) raw.status = byStatusLabel[raw.status] || raw.status;
    for (const k of Object.keys(raw)) if (raw[k] === '') delete raw[k];
    rows.push([rn, raw]);
  });
  if (rows.length > 2000) return fail(res, 400, 'עד 2000 שורות בכל ייבוא');
  let added = 0; const skipped = []; const seen = new Set();
  // טרנזקציה אחת; ב-dry-run מבטלים אותה בסוף בזריקת שגיאה ייעודית
  const ROLLBACK = new Error('dry-run');
  try {
    await tx(async q => {
      for (const [rn, raw] of rows) {
        try {
          const d = validateVehicle(raw);
          await assertModel(q, d.model_code);
          if (seen.has(d.vin) || (await q('SELECT 1 FROM vehicles WHERE vin = $1', [d.vin])).rows.length) throw new Error('מספר שלדה כבר קיים');
          seen.add(d.vin);
          const vid = await insertVehicle(q, d, req.user.id);
          await audit(q, vid, req.user.id, 'create', 'import', null, d.vin);
          added++;
        } catch (e) { skipped.push({ row: rn, reason: e.message }); }
      }
      if (dry) throw ROLLBACK;
    });
  } catch (e) { if (e !== ROLLBACK) throw e; }
  res.json({ dry, added, skipped });
});

// תקלות
route.post('/api/vehicles/:id/issues', requireAuth, requirePerm('issues'), async (req, res) => {
  const v = await one('SELECT id FROM vehicles WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!v) return fail(res, 404, 'רכב לא נמצא');
  const text = clean(req.body.description);
  if (!text) return fail(res, 400, 'חסר תיאור תקלה');
  const id = await tx(async q => {
    const r = await q('INSERT INTO issues (vehicle_id, description, created_by) VALUES ($1,$2,$3) RETURNING id', [v.id, text.slice(0, 2000), req.user.id]);
    await audit(q, v.id, req.user.id, 'issue_add', 'תקלה', null, text.slice(0, 200));
    await touch(q, v.id, req.user.id);
    return r.rows[0].id;
  });
  res.status(201).json({ id });
});

route.patch('/api/issues/:id', requireAuth, requirePerm('issues'), async (req, res) => {
  const i = await one('SELECT * FROM issues WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!i) return fail(res, 404, 'תקלה לא נמצאה');
  const resolved = req.body.resolved ? 1 : 0;
  if (resolved === i.resolved) return res.json({ changed: 0 });
  await tx(async q => {
    if (resolved) await q(`UPDATE issues SET resolved = 1, resolved_by = $1, resolved_at = ${NOW} WHERE id = $2`, [req.user.id, i.id]);
    else await q('UPDATE issues SET resolved = 0, resolved_by = NULL, resolved_at = NULL WHERE id = $1', [i.id]);
    await audit(q, i.vehicle_id, req.user.id, resolved ? 'issue_resolve' : 'issue_reopen', 'תקלה', null, i.description.slice(0, 200));
    await touch(q, i.vehicle_id, req.user.id);
  });
  res.json({ changed: 1 });
});

// תמונות (נשמרות במסד הנתונים; הדפדפן מקטין אותן לפני ההעלאה)
route.post('/api/vehicles/:id/photos', requireAuth, requirePerm('photos'), async (req, res, next) => {
  const vid = parseInt(req.params.id, 10) || 0;
  if (!(await one('SELECT 1 FROM vehicles WHERE id = $1', [vid]))) return fail(res, 404, 'רכב לא נמצא');
  req.vehicleId = vid;
  photoUpload.array('photos', 10)(req, res, err => {
    if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'קובץ גדול מ-4MB' : err.message);
    next();
  });
}, async (req, res) => {
  if (!req.files?.length) return fail(res, 400, 'לא נבחרו קבצים');
  await tx(async q => {
    for (const f of req.files) {
      await q('INSERT INTO photos (vehicle_id, mime, data, original_name, uploaded_by) VALUES ($1,$2,$3,$4,$5)',
        [req.vehicleId, f.mimetype, f.buffer, f.originalname.slice(0, 200), req.user.id]);
      await audit(q, req.vehicleId, req.user.id, 'photo_add', 'תמונה', null, f.originalname.slice(0, 200));
    }
    await touch(q, req.vehicleId, req.user.id);
  });
  res.status(201).json({ added: req.files.length });
});

route.get('/api/photos/:id/file', requireAuth, async (req, res) => {
  const p = await one('SELECT mime, data FROM photos WHERE id = $1 AND removed = 0', [parseInt(req.params.id, 10) || 0]);
  if (!p) return res.sendStatus(404);
  res.set({ 'Content-Type': p.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' });
  res.send(Buffer.from(p.data));
});

route.delete('/api/photos/:id', requireAuth, requirePerm('photos'), async (req, res) => {
  const p = await one('SELECT id, vehicle_id, original_name FROM photos WHERE id = $1 AND removed = 0', [parseInt(req.params.id, 10) || 0]);
  if (!p) return fail(res, 404, 'תמונה לא נמצאה');
  await tx(async q => {
    // מסמנים כמוסרת ולא מוחקים, כדי שהיומן יישאר שלם
    await q('UPDATE photos SET removed = 1 WHERE id = $1', [p.id]);
    await audit(q, p.vehicle_id, req.user.id, 'photo_remove', 'תמונה', p.original_name, null);
    await touch(q, p.vehicle_id, req.user.id);
  });
  res.json({ ok: true });
});

// ---------- מלאי חלפים ----------
async function auditPart(q, partId, userId, action, field = null, oldV = null, newV = null) {
  await q('INSERT INTO audit_log (part_id, user_id, action, field, old_value, new_value) VALUES ($1,$2,$3,$4,$5,$6)',
    [partId, userId, action, field, oldV == null ? null : String(oldV), newV == null ? null : String(newV)]);
}
const touchPart = (q, partId, userId) => q(`UPDATE parts SET updated_by = $1, updated_at = ${NOW} WHERE id = $2`, [userId, partId]);

const PART_SELECT = `
  SELECT p.*, cu.name AS created_by_name, uu.name AS updated_by_name,
    COALESCE((SELECT array_agg(pm.model_name ORDER BY pm.model_name) FROM part_models pm WHERE pm.part_id = p.id), '{}') AS models,
    (SELECT COUNT(*)::int FROM part_photos ph WHERE ph.part_id = p.id AND ph.removed = 0) AS photo_count
  FROM parts p JOIN users cu ON cu.id = p.created_by JOIN users uu ON uu.id = p.updated_by`;

function queryParts(req, limit = 1000) {
  const where = [], args = [];
  const add = (cond, val) => { args.push(val); where.push(cond.replace(/\?/g, '$' + args.length)); };
  const models = [].concat(req.query.model || []).filter(Boolean);
  if (models.length) add('EXISTS (SELECT 1 FROM part_models pm WHERE pm.part_id = p.id AND pm.model_name = ANY(?))', models);
  if (req.query.location) add('p.location ILIKE ?', `%${req.query.location}%`);
  for (const raw of String(req.query.q || '').trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
    const t = '%' + raw.slice(0, 60).replace(/[\\%_]/g, c => '\\' + c) + '%';
    args.push(t); const n = args.length;
    where.push(`(${['p.name', 'p.part_number', 'p.model_text', 'p.location', 'p.description'].map(c => `${c} ILIKE $${n}`).join(' OR ')}
      OR EXISTS (SELECT 1 FROM part_models pm WHERE pm.part_id = p.id AND pm.model_name ILIKE $${n}))`);
  }
  return all(`${PART_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.name, p.id LIMIT ${limit}`, args);
}

async function validatePart(q, b, partial = false) {
  const out = {};
  const str = (k, max, label) => { if (b[k] !== undefined) { const v = (clean(b[k]) || '').slice(0, max); out[k] = v || null; } };
  if (b.name !== undefined || !partial) {
    out.name = (clean(b.name) || '').slice(0, 150);
    if (!out.name) throw new Error('חסר שם חלק');
  }
  str('part_number', 60); str('model_text', 100); str('location', 100);
  if (b.description !== undefined) out.description = String(b.description).slice(0, 5000);
  if (b.quantity !== undefined) {
    const n = Number(clean(b.quantity) === '' ? 0 : b.quantity);
    if (!Number.isInteger(n) || n < 0 || n > 1e6) throw new Error('כמות חייבת להיות מספר שלם, 0 ומעלה');
    out.quantity = n;
  }
  if (b.models !== undefined) {
    const names = [...new Set([].concat(b.models).map(x => String(x).trim()).filter(Boolean))];
    if (names.length) {
      const found = (await q('SELECT name FROM models WHERE name = ANY($1)', [names])).rows.map(r => r.name);
      if (found.length !== names.length) throw new Error('דגם חייב להיות מהרשימה');
    }
    out.models = names.sort();
  }
  return out;
}
const setPartModels = async (q, partId, names) => {
  await q('DELETE FROM part_models WHERE part_id = $1', [partId]);
  for (const m of names) await q('INSERT INTO part_models (part_id, model_name) VALUES ($1,$2)', [partId, m]);
};

route.get('/api/parts', requireAuth, requirePerm('parts_view'), async (req, res) => res.json(await queryParts(req)));

route.post('/api/parts', requireAuth, requirePerm('parts_edit'), async (req, res) => {
  let d;
  try { d = await validatePart(query, req.body); } catch (e) { return fail(res, 400, e.message); }
  const id = await tx(async q => {
    const r = await q(`INSERT INTO parts (name, part_number, model_text, location, quantity, description, created_by, updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`, [d.name, d.part_number || null, d.model_text || null, d.location || null, d.quantity ?? 0, d.description || '', req.user.id]);
    const pid = r.rows[0].id;
    await setPartModels(q, pid, d.models || []);
    await auditPart(q, pid, req.user.id, 'create', null, null, d.name);
    return pid;
  });
  res.status(201).json({ id });
});

route.get('/api/parts/:id', requireAuth, requirePerm('parts_view'), async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const p = await one(`${PART_SELECT} WHERE p.id = $1`, [id]);
  if (!p) return fail(res, 404, 'חלק לא נמצא');
  p.photos = await all(`SELECT ph.id, ph.uploaded_at, u.name AS uploaded_by_name FROM part_photos ph JOIN users u ON u.id = ph.uploaded_by
    WHERE ph.part_id = $1 AND ph.removed = 0 ORDER BY ph.id`, [id]);
  p.history = await all(`SELECT a.*, u.name AS user_name FROM audit_log a JOIN users u ON u.id = a.user_id WHERE a.part_id = $1 ORDER BY a.id DESC`, [id]);
  res.json(p);
});

route.patch('/api/parts/:id', requireAuth, requirePerm('parts_edit'), async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const p = await one(`${PART_SELECT} WHERE p.id = $1`, [id]);
  if (!p) return fail(res, 404, 'חלק לא נמצא');
  let d;
  try { d = await validatePart(query, req.body, true); } catch (e) { return fail(res, 400, e.message); }
  const cols = Object.keys(d).filter(k => k !== 'models' && (d[k] ?? null) !== (p[k] ?? null));
  const modelsChanged = d.models !== undefined && d.models.join(',') !== p.models.join(',');
  if (!cols.length && !modelsChanged) return res.json({ changed: 0 });
  await tx(async q => {
    for (const k of cols) { // שמות עמודות מגיעים רק מ-validatePart
      await q(`UPDATE parts SET ${k} = $1 WHERE id = $2`, [d[k], id]);
      await auditPart(q, id, req.user.id, 'update', k, p[k], d[k]);
    }
    if (modelsChanged) { await setPartModels(q, id, d.models); await auditPart(q, id, req.user.id, 'update', 'models', p.models.join(', '), d.models.join(', ')); }
    await touchPart(q, id, req.user.id);
  });
  res.json({ changed: cols.length + (modelsChanged ? 1 : 0) });
});

// מחיקה לצמיתות: מנהל בלבד, עם רשומת מחיקה ביומן
route.delete('/api/parts/:id', requireAuth, requireAdmin, async (req, res) => {
  const p = await one(`${PART_SELECT} WHERE p.id = $1`, [parseInt(req.params.id, 10) || 0]);
  if (!p) return fail(res, 404, 'חלק לא נמצא');
  await tx(async q => {
    await q('DELETE FROM audit_log WHERE part_id = $1', [p.id]);
    await q('DELETE FROM parts WHERE id = $1', [p.id]); // תמונות ושיוך לדגמים נמחקים בקסקדה
    await q('INSERT INTO audit_log (user_id, action, field, old_value) VALUES ($1,$2,$3,$4)',
      [req.user.id, 'part_delete', p.name, `מק״ט: ${p.part_number || '-'}; כמות: ${p.quantity}; נוצר ע"י ${p.created_by_name} ב-${p.created_at}`]);
  });
  res.json({ ok: true });
});

route.post('/api/parts/:id/photos', requireAuth, requirePerm('parts_edit'), async (req, res, next) => {
  const pid = parseInt(req.params.id, 10) || 0;
  if (!(await one('SELECT 1 FROM parts WHERE id = $1', [pid]))) return fail(res, 404, 'חלק לא נמצא');
  req.partId = pid;
  photoUpload.array('photos', 10)(req, res, err => {
    if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'קובץ גדול מ-4MB' : err.message);
    next();
  });
}, async (req, res) => {
  if (!req.files?.length) return fail(res, 400, 'לא נבחרו קבצים');
  await tx(async q => {
    for (const f of req.files) {
      await q('INSERT INTO part_photos (part_id, mime, data, original_name, uploaded_by) VALUES ($1,$2,$3,$4,$5)',
        [req.partId, f.mimetype, f.buffer, f.originalname.slice(0, 200), req.user.id]);
      await auditPart(q, req.partId, req.user.id, 'photo_add', 'תמונה', null, f.originalname.slice(0, 200));
    }
    await touchPart(q, req.partId, req.user.id);
  });
  res.status(201).json({ added: req.files.length });
});

route.get('/api/part-photos/:id/file', requireAuth, requirePerm('parts_view'), async (req, res) => {
  const p = await one('SELECT mime, data FROM part_photos WHERE id = $1 AND removed = 0', [parseInt(req.params.id, 10) || 0]);
  if (!p) return res.sendStatus(404);
  res.set({ 'Content-Type': p.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' });
  res.send(Buffer.from(p.data));
});

route.delete('/api/part-photos/:id', requireAuth, requirePerm('parts_edit'), async (req, res) => {
  const p = await one('SELECT id, part_id, original_name FROM part_photos WHERE id = $1 AND removed = 0', [parseInt(req.params.id, 10) || 0]);
  if (!p) return fail(res, 404, 'תמונה לא נמצאה');
  await tx(async q => {
    await q('UPDATE part_photos SET removed = 1 WHERE id = $1', [p.id]);
    await auditPart(q, p.part_id, req.user.id, 'photo_remove', 'תמונה', p.original_name, null);
    await touchPart(q, p.part_id, req.user.id);
  });
  res.json({ ok: true });
});

route.get('/api/parts-export.xlsx', requireAuth, requirePerm('parts_view'), async (req, res) => {
  const rows = await queryParts(req, 100000);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('חלפים', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = [['name', 'שם החלק', 28], ['part_number', 'מק״ט', 18], ['model_text', 'קוד דגם', 18], ['models', 'שייך לדגמים', 30], ['location', 'מיקום', 18],
    ['quantity', 'כמות', 10], ['description', 'הערות', 40], ['updated_by_name', 'עודכן ע"י', 16]].map(([key, header, width]) => ({ key, header, width }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow({ ...r, models: r.models.join(', ') });
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="parts.xlsx"' });
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

// ---------- ניהול משתמשים (מנהל בלבד) ----------
const userRow = u => ({ id: u.id, email: u.email, name: u.name, role: u.role, active: u.active, created_at: u.created_at,
  has_password: u.has_password, permissions: parsePerms(u.permissions) });

route.get('/api/users', requireAuth, requireAdmin, async (req, res) =>
  res.json((await all('SELECT id, email, name, role, active, created_at, permissions, (password_hash IS NOT NULL) AS has_password FROM users ORDER BY id')).map(userRow)));

route.post('/api/users', requireAuth, requireAdmin, async (req, res) => {
  const email = clean(req.body.email), name = clean(req.body.name), password = req.body.password || '';
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  const perms = req.body.permissions === undefined ? DEFAULT_PERMS : parsePerms(req.body.permissions);
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return fail(res, 400, 'אימייל לא תקין');
  if (!name) return fail(res, 400, 'חסר שם');
  if (password && password.length < 8) return fail(res, 400, 'סיסמה חייבת להכיל לפחות 8 תווים');
  if (await one('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email])) return fail(res, 409, 'משתמש עם אימייל זה כבר קיים');
  // בלי סיסמה = כניסה עם גוגל בלבד
  const r = await one('INSERT INTO users (email, name, role, password_hash, permissions) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [email, name, role, password ? hashPassword(password) : null, perms.join(',')]);
  await audit(query, null, req.user.id, 'user_create', email, null, `${role}; ${perms.join(',') || 'צפייה בלבד'}`);
  res.status(201).json({ id: r.id });
});

route.patch('/api/users/:id', requireAuth, requireAdmin, async (req, res) => {
  const u = await one('SELECT * FROM users WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!u) return fail(res, 404, 'משתמש לא נמצא');
  const isSelf = u.id === req.user.id, b = req.body, sets = [], vals = [], changes = [];
  const set = (col, val) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
  if (b.active !== undefined) {
    if (isSelf && !b.active) return fail(res, 400, 'אי אפשר להשבית את עצמך');
    if ((b.active ? 1 : 0) !== u.active) { set('active', b.active ? 1 : 0); changes.push(`פעיל: ${b.active ? 'כן' : 'לא'}`); }
  }
  if (b.role !== undefined && b.role !== u.role) {
    if (isSelf) return fail(res, 400, 'אי אפשר לשנות את ההרשאה של עצמך');
    set('role', b.role === 'admin' ? 'admin' : 'user'); changes.push(`תפקיד: ${b.role}`);
  }
  if (b.name !== undefined && clean(b.name) && clean(b.name) !== u.name) { set('name', clean(b.name)); changes.push('שם'); }
  if (b.email !== undefined && clean(b.email) && clean(b.email).toLowerCase() !== u.email.toLowerCase()) {
    const email = clean(b.email);
    if (!/^\S+@\S+\.\S+$/.test(email)) return fail(res, 400, 'אימייל לא תקין');
    if (await one('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id != $2', [email, u.id])) return fail(res, 409, 'משתמש עם אימייל זה כבר קיים');
    set('email', email); changes.push(`אימייל: ${email}`);
  }
  if (b.permissions !== undefined) {
    const perms = parsePerms(b.permissions);
    if (perms.join(',') !== parsePerms(u.permissions).join(',')) { set('permissions', perms.join(',')); changes.push(`הרשאות: ${perms.join(',') || 'צפייה בלבד'}`); }
  }
  if (b.password) {
    if (b.password.length < 8) return fail(res, 400, 'סיסמה חייבת להכיל לפחות 8 תווים');
    set('password_hash', hashPassword(b.password)); changes.push('סיסמה');
  }
  if (!sets.length) return res.json({ changed: 0 });
  vals.push(u.id);
  await tx(async q => {
    await q(`UPDATE users SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    // שינוי סיסמה, השבתה או הרשאות מנתקים את המשתמש כדי שייכנס מחדש עם ההגדרות החדשות
    if (b.password || (b.active !== undefined && !b.active)) await q('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    await audit(q, null, req.user.id, 'user_update', u.email, null, changes.join('; '));
  });
  res.json({ changed: sets.length });
});

// ---------- סטטי ----------
app.use((req, res, next) => {
  res.set({ 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', (req, res) => fail(res, 404, 'לא נמצא'));
app.use((err, req, res, next) => {
  if (err.code === '23505') return fail(res, 409, 'הרשומה כבר קיימת');
  console.error(err);
  fail(res, 500, 'שגיאת שרת');
});

if (require.main === module) app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
module.exports = app;
