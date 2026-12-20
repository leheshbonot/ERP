// בדיקת עשן: מפעיל שרת עם מסד נתונים זמני ובודק זרימה מלאה, כולל תיעוד לפי משתמש.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const assert = require('assert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-'));
const port = 3100 + Math.floor(Math.random() * 500);
const base = `http://localhost:${port}`;
const srv = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: port, DATA_DIR: dir } });
let out = '';
srv.stdout.on('data', d => (out += d));
srv.stderr.on('data', d => (out += d));

async function client(email, password) {
  let cookie = '';
  const call = async (method, url, body) => {
    const init = { method, headers: { cookie } };
    if (body instanceof FormData) init.body = body;
    else if (body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const r = await fetch(base + url, init);
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  if (email) assert.strictEqual((await call('POST', '/api/login', { email, password })).status, 200, 'login ' + email);
  return call.bind(null) && Object.assign(call, {});
}

(async () => {
  try {
    for (let i = 0; i < 50 && !out.includes('localhost'); i++) await new Promise(r => setTimeout(r, 100));
    const pw = n => out.split('\n').find(l => l.includes(n)).split('סיסמה: ')[1].trim();

    const anon = await client();
    assert.strictEqual((await anon('GET', '/api/vehicles')).status, 401, 'חייבים התחברות');
    assert.strictEqual((await anon('POST', '/api/login', { email: 'user1@example.com', password: 'wrong' })).status, 401);

    const u1 = await client('user1@example.com', pw('user1@example.com'));
    const u2 = await client('user2@example.com', pw('user2@example.com'));
    const admin = await client('admin@example.com', pw('admin@example.com'));

    // משתמש 1 יוצר רכב
    const c = await u1('POST', '/api/vehicles', { vin: 'lzsabc12345', model_code: 'GC-4', arrival_date: '2026-12-01', description: 'רכב ראשון' });
    assert.strictEqual(c.status, 201);
    const id = c.body.id;
    assert.strictEqual((await u1('POST', '/api/vehicles', { vin: 'LZSABC12345', model_code: 'X' })).status, 409, 'שלדה כפולה');
    assert.strictEqual((await u1('POST', '/api/vehicles', { vin: 'ZZZZZ1', model_code: 'X', video_url: 'javascript:alert(1)' })).status, 400, 'קישור לא בטוח');

    // משתמש 2 משנה סטטוס, מוסיף תקלה
    assert.strictEqual((await u2('PATCH', `/api/vehicles/${id}`, { status: 'sold' })).status, 200);
    const iss = await u2('POST', `/api/vehicles/${id}/issues`, { description: 'מצבר חלש' });
    assert.strictEqual((await u1('PATCH', `/api/issues/${iss.body.id}`, { resolved: true })).status, 200);

    // תמונה
    const fd = new FormData();
    fd.append('photos', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'a.png');
    assert.strictEqual((await u2('POST', `/api/vehicles/${id}/photos`, fd)).status, 201);
    const bad = new FormData(); bad.append('photos', new Blob(['<script>'], { type: 'text/html' }), 'x.html');
    assert.strictEqual((await u2('POST', `/api/vehicles/${id}/photos`, bad)).status, 400, 'רק תמונות');

    const v = (await u1('GET', `/api/vehicles/${id}`)).body;
    assert.strictEqual(v.created_by_name, 'משתמש 1');
    assert.strictEqual(v.updated_by_name, 'משתמש 2'); // u2 הוסיף תמונה אחרון
    const h = v.history.map(x => `${x.user_name}:${x.action}`);
    console.log(h.reverse());
    assert.deepStrictEqual(h, ['משתמש 1:create', 'משתמש 2:status', 'משתמש 2:issue_add', 'משתמש 1:issue_resolve', 'משתמש 2:photo_add']);
    const st = v.history.find(x => x.action === 'status');
    assert.strictEqual(st.old_value, 'unloaded'); assert.strictEqual(st.new_value, 'sold');

    // חיפוש
    assert.strictEqual((await u1('GET', '/api/vehicles?vin=abc123')).body.length, 1);
    assert.strictEqual((await u1('GET', '/api/vehicles?model=GC')).body.length, 1);
    assert.strictEqual((await u1('GET', '/api/vehicles?from=2026-12-02')).body.length, 0);
    assert.strictEqual((await u1('GET', '/api/vehicles?status=sold')).body.length, 1);

    // הרשאות מנהל
    assert.strictEqual((await u1('GET', '/api/users')).status, 403);
    assert.strictEqual((await admin('GET', '/api/users')).body.length, 3);
    const nu = await admin('POST', '/api/users', { email: 'new@example.com', name: 'חדש' });
    assert.strictEqual(nu.status, 201);
    await admin('PATCH', `/api/users/${nu.body.id}`, { active: false });
    console.log('כל הבדיקות עברו ✔');
  } catch (e) { console.error('נכשל:', e); process.exitCode = 1; }
  finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
})();
