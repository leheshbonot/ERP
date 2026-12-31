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

    await fetch(base + '/api/config'); // מפעיל אתחול מסד ויצירת משתמשים
    const ver = await fetch(base + '/api/version').then(r => r.json());
    assert.ok(ver.build && ver.apk.latest && ver.apk.url, 'גרסה זמינה גם בלי התחברות');
    // "זכור אותי": עוגייה קבועה (Max-Age) רק כשביקשו; בלי זה עוגייה זמנית
    const lg = async remember => (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'user1@example.com', password: pw('user1@example.com'), remember }) })).headers.get('set-cookie');
    assert.ok(/Max-Age=15552000/.test(await lg(true)), 'זכור אותי = עוגייה קבועה');
    assert.ok(!/Max-Age/.test(await lg(false)), 'בלי זכור אותי = עוגיית סשן');
    const anon = await client();
    assert.strictEqual((await anon('GET', '/api/vehicles')).status, 401, 'חייבים התחברות');
    assert.strictEqual((await anon('POST', '/api/login', { email: 'user1@example.com', password: 'wrong' })).status, 401);

    const u1 = await client('user1@example.com', pw('user1@example.com'));
    const u2 = await client('user2@example.com', pw('user2@example.com'));
    const admin = await client('admin@example.com', pw('admin@example.com'));

    // משתמש 1 יוצר רכב
    const c = await u1('POST', '/api/vehicles', { vin: 'lzsabc12345', model_code: 'ארגז', arrival_date: '2026-12-01', description: 'רכב ראשון' });
    assert.strictEqual(c.status, 201);
    const id = c.body.id;
    assert.strictEqual((await u1('POST', '/api/vehicles', { vin: 'LZSABC12345', model_code: 'ארגז' })).status, 409, 'שלדה כפולה');
    assert.strictEqual((await u1('POST', '/api/vehicles', { vin: 'ZZZZZ1', model_code: 'ארגז', video_url: 'javascript:alert(1)' })).status, 400, 'קישור לא בטוח');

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
    assert.deepStrictEqual(h, ['משתמש 1:create', 'משתמש 2:status', 'משתמש 2:update', 'משתמש 2:issue_add', 'משתמש 1:issue_resolve', 'משתמש 2:photo_add']);
    const st = v.history.find(x => x.action === 'status');
    assert.strictEqual(st.old_value, 'unloaded'); assert.strictEqual(st.new_value, 'sold');

    // חיפוש
    assert.strictEqual((await u1('GET', '/api/vehicles?vin=abc123')).body.length, 1);
    assert.strictEqual((await u1('GET', '/api/vehicles?model=' + encodeURIComponent('ארגז'))).body.length, 1);
    assert.strictEqual((await u1('GET', '/api/vehicles?from=2026-12-02')).body.length, 0);
    assert.strictEqual((await u1('GET', '/api/vehicles?status=sold')).body.length, 1);

    // הרשאות מנהל
    assert.strictEqual((await u1('GET', '/api/users')).status, 403);
    assert.strictEqual((await admin('GET', '/api/users')).body.length, 3);
    const nu = await admin('POST', '/api/users', { email: 'new@example.com', name: 'חדש' });
    assert.strictEqual(nu.status, 201);
    await admin('PATCH', `/api/users/${nu.body.id}`, { active: false });
    // --- קוד דגם (טקסט חופשי) ---
    assert.strictEqual((await u1('PATCH', `/api/vehicles/${id}`, { model_text: 'ABC-123 / v2' })).status, 200);
    assert.strictEqual((await u1('GET', '/api/vehicles?model_text=abc-1')).body.length, 1, 'חיפוש חלקי בקוד דגם');
    assert.strictEqual((await u1('GET', `/api/vehicles/${id}`)).body.model_text, 'ABC-123 / v2');
    // --- חיפוש חופשי ---
    const qn = async q => (await u1('GET', '/api/vehicles?q=' + encodeURIComponent(q))).body.length;
    assert.strictEqual(await qn('abc-123'), 1, 'קוד דגם');
    assert.strictEqual(await qn('bc1234'), 1, 'חלק משלדה');
    assert.strictEqual(await qn('ABC-123 12345'), 1, 'שתי מילים: שתיהן חייבות להופיע');
    assert.strictEqual(await qn('ABC-123 99999'), 0, 'מילה שאינה קיימת');
    assert.strictEqual(await qn('נמכר'), 1, 'תווית סטטוס');
    assert.strictEqual(await qn('%'), 0, 'תו מיוחד לא מתפרש כתו כללי');
    assert.strictEqual(await qn("'; DROP TABLE vehicles;--"), 0, 'הזרקה');
    assert.strictEqual(await qn(''), (await u1('GET', '/api/vehicles')).body.length, 'ריק = הכל');
    // --- דגמים מרשימה ---
    const ml = (await u1('GET', '/api/models')).body;
    assert.strictEqual(ml.length, 9); assert.ok(ml.includes('4/4'));
    assert.strictEqual((await u1('POST', '/api/vehicles', { vin: 'BADMODEL1', model_code: 'לא ברשימה' })).status, 400, 'דגם חייב להיות ברשימה');
    assert.strictEqual((await u1('POST', '/api/models', { name: 'חדש' })).status, 403, 'רק מנהל מוסיף דגם');
    assert.strictEqual((await admin('POST', '/api/models', { name: 'חדש' })).status, 201);
    assert.strictEqual((await admin('POST', '/api/models', { name: 'חדש' })).status, 409);
    assert.strictEqual((await u1('PATCH', `/api/vehicles/${id}`, { model_code: 'חדש' })).status, 200, 'דגם שנוסף זמין');
    assert.strictEqual((await u1('PATCH', `/api/vehicles/${id}`, { model_code: 'לא קיים' })).status, 400);
    assert.strictEqual((await u1('PATCH', `/api/vehicles/${id}`, { model_code: 'ארגז' })).status, 200);
    // --- תוספות: מיקום/מכירה, ארכיון, סיכום, ייצוא וייבוא ---
    assert.strictEqual((await u1('POST', '/api/vehicles', { vin: 'NEW111', model_code: '6 מקומות', status: 'in_transit', location: 'חצר' })).status, 201);
    assert.strictEqual((await u1('GET', '/api/vehicles?model=' + encodeURIComponent('ארגז') + '&model=' + encodeURIComponent('6 מקומות'))).body.length, 2, 'כמה דגמים יחד');
    assert.strictEqual((await u1('GET', '/api/vehicles?status=sold&status=in_transit')).body.length, 2, 'כמה סטטוסים יחד');
    assert.strictEqual((await u1('GET', '/api/vehicles?status=in_transit&status=bogus')).body.length, 1, 'סטטוס לא מוכר מסונן');
    assert.strictEqual((await u1('GET', '/api/vehicles?status=in_store&status=assembling')).body.length, 0);
    const sold = (await u1('GET', `/api/vehicles/${id}`)).body;
    assert.ok(sold.sold_date, 'תאריך מכירה אוטומטי');
    await u2('PATCH', `/api/vehicles/${id}`, { sale_price: '45000', customer_name: 'דני', color: 'לבן' });
    assert.strictEqual((await u1('GET', '/api/vehicles?location=חצר')).body.length, 1);
    assert.strictEqual((await u1('POST', `/api/vehicles/${id}/archive`, { archived: true })).status, 403, 'ארכיון למנהל בלבד');
    assert.strictEqual((await admin('POST', `/api/vehicles/${id}/archive`, { archived: true })).status, 200);
    assert.strictEqual((await u1('GET', '/api/vehicles')).body.length, 1);
    assert.strictEqual((await u1('GET', '/api/vehicles?archived=1')).body.length, 1);
    const sum = (await u1('GET', '/api/summary')).body;
    assert.strictEqual(sum.byStatus.find(x => x.status === 'in_transit').n, 1);

    const ex = await fetch(base + '/api/export.xlsx', { headers: { cookie: (await (async () => { const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'user1@example.com', password: pw('user1@example.com') }) }); return r.headers.get('set-cookie').split(';')[0]; })()) } });
    assert.strictEqual(ex.status, 200); assert.ok((await ex.arrayBuffer()).byteLength > 1000);

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('x');
    ws.addRow(['מספר שלדה', 'דגם', 'סטטוס', 'תאריך הגעה', 'קוד דגם']);
    ws.addRow(['IMP0001', 'ארגז', 'בהרכבה', new Date('2026-11-05'), 'XY-77']);
    ws.addRow(['NEW111', 'ארגז', '', '']);          // קיים כבר
    ws.addRow(['IMP0002', 'ארגז', 'לא קיים', '']);  // סטטוס שגוי
    const buf = await wb.xlsx.writeBuffer();
    const mk = () => { const f = new FormData(); f.append('file', new Blob([buf]), 'a.xlsx'); return f; };
    const dryR = (await u1('POST', '/api/import?dry=1', mk())).body;
    assert.deepStrictEqual([dryR.added, dryR.skipped.length], [1, 2]);
    assert.strictEqual((await u1('GET', '/api/vehicles?vin=IMP')).body.length, 0, 'בדיקה לא שומרת');
    await u1('POST', '/api/import', mk());
    const imp = (await u1('GET', '/api/vehicles?vin=IMP')).body;
    assert.strictEqual(imp.length, 1); assert.strictEqual(imp[0].status, 'assembling'); assert.strictEqual(imp[0].arrival_date, '2026-11-05'); assert.strictEqual(imp[0].model_text, 'XY-77');
    // --- מחיקת רכב (מנהל בלבד, כולל תקלות/תמונות/היסטוריה) ---
    assert.strictEqual((await u1('DELETE', `/api/vehicles/${id}`)).status, 403, 'רק מנהל מוחק');
    const photoId = (await u1('GET', `/api/vehicles/${id}`)).body.photos[0].id;
    assert.strictEqual((await u1('GET', `/api/photos/${photoId}/file`)).status, 200);
    const before = (await admin('GET', '/api/vehicles?archived=1')).body.length + (await admin('GET', '/api/vehicles')).body.length;
    assert.strictEqual((await admin('DELETE', `/api/vehicles/${id}`)).status, 200);
    assert.strictEqual((await admin('GET', `/api/vehicles/${id}`)).status, 404, 'הרכב נמחק');
    assert.strictEqual((await u1('GET', `/api/photos/${photoId}/file`)).status, 404, 'התמונות נמחקו');
    assert.strictEqual((await admin('DELETE', `/api/vehicles/${id}`)).status, 404, 'מחיקה כפולה');
    assert.strictEqual((await admin('GET', '/api/vehicles?archived=1')).body.length + (await admin('GET', '/api/vehicles')).body.length, before - 1);
    // --- הרשאות לפי משתמש ---
    const me1 = (await u1('GET', '/api/me')).body;
    assert.deepStrictEqual(me1.permissions, ['add', 'edit', 'issues', 'photos', 'export', 'import', 'parts_view', 'parts_edit'], 'ברירת מחדל למשתמשים');
    const mk2 = async (email, permissions) => { assert.strictEqual((await admin('POST', '/api/users', { email, name: email.split('@')[0], password: 'password123', permissions })).status, 201); return client(email, 'password123'); };
    const keep = (await admin('POST', '/api/vehicles', { vin: 'KEEP12345', model_code: 'ארגז' })).body.id;
    const viewer = await mk2('viewer@example.com', []);
    assert.strictEqual((await viewer('GET', '/api/vehicles')).status, 200, 'צפייה מותרת');
    assert.strictEqual((await viewer('GET', `/api/vehicles/${keep}`)).status, 200);
    for (const [m, url, body] of [['POST', '/api/vehicles', { vin: 'VIEW1234', model_code: 'ארגז' }], ['PATCH', `/api/vehicles/${keep}`, { color: 'x' }],
      ['POST', `/api/vehicles/${keep}/issues`, { description: 'x' }], ['POST', `/api/vehicles/${keep}/archive`, { archived: true }],
      ['GET', '/api/export.xlsx'], ['POST', '/api/import', undefined]])
      assert.strictEqual((await viewer(m, url, body)).status, 403, `צופה חסום: ${m} ${url}`);
    const vf = new FormData(); vf.append('photos', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'a.png');
    assert.strictEqual((await viewer('POST', `/api/vehicles/${keep}/photos`, vf)).status, 403);
    assert.strictEqual((await viewer('GET', '/api/summary')).status, 200);
    assert.strictEqual((await viewer('GET', '/api/users')).status, 403);

    const adder = await mk2('adder@example.com', ['add']);
    assert.strictEqual((await adder('POST', '/api/vehicles', { vin: 'ADDER1234', model_code: 'ארגז' })).status, 201, 'מוסיף רשאי להוסיף');
    assert.strictEqual((await adder('PATCH', `/api/vehicles/${keep}`, { color: 'x' })).status, 403, 'מוסיף לא עורך');
    const addId = (await admin('GET', '/api/vehicles?vin=ADDER1234')).body[0].id;
    // המנהל משנה הרשאות: נכנס לתוקף מיד, בלי התחברות מחדש
    const adderUser = (await admin('GET', '/api/users')).body.find(u => u.email === 'adder@example.com');
    assert.strictEqual((await admin('PATCH', `/api/users/${adderUser.id}`, { permissions: ['add', 'edit'] })).status, 200);
    assert.strictEqual((await adder('PATCH', `/api/vehicles/${addId}`, { color: 'כחול' })).status, 200, 'הרשאה חדשה בתוקף מיד');
    assert.strictEqual((await adder('POST', `/api/vehicles/${addId}/archive`, { archived: true })).status, 403, 'ארכוב דורש הרשאה');
    assert.strictEqual((await admin('PATCH', `/api/users/${adderUser.id}`, { permissions: ['archive', 'bogus'] })).status, 200);
    assert.deepStrictEqual((await adder('GET', '/api/me')).body.permissions, ['archive'], 'הרשאה לא מוכרת מסוננת');
    assert.strictEqual((await adder('POST', `/api/vehicles/${addId}/archive`, { archived: true })).status, 200, 'הרשאת ארכוב עובדת');
    // עריכת משתמש: אימייל כפול, אימייל לא תקין, שינוי עצמי
    assert.strictEqual((await admin('PATCH', `/api/users/${adderUser.id}`, { email: 'viewer@example.com' })).status, 409);
    assert.strictEqual((await admin('PATCH', `/api/users/${adderUser.id}`, { email: 'nope' })).status, 400);
    assert.strictEqual((await admin('PATCH', `/api/users/${adderUser.id}`, { email: 'adder2@example.com', name: 'שם חדש', role: 'admin' })).status, 200);
    const meAdmin = (await admin('GET', '/api/me')).body;
    assert.strictEqual((await admin('PATCH', `/api/users/${meAdmin.id}`, { role: 'user' })).status, 400, 'מנהל לא מוריד את עצמו');
    assert.strictEqual((await adder('GET', '/api/users')).status, 200, 'משתמש ששודרג למנהל רואה משתמשים');
    // השבתה מנתקת
    assert.strictEqual((await admin('PATCH', `/api/users/${adderUser.id}`, { active: false })).status, 200);
    assert.strictEqual((await adder('GET', '/api/vehicles')).status, 401, 'משתמש מושבת מנותק');
    // --- מלאי חלפים ---
    assert.strictEqual((await viewer('GET', '/api/parts')).status, 403, 'בלי הרשאת צפייה בחלפים');
    const pv = await mk2('partsview@example.com', ['parts_view']);
    const pBody = { name: 'פילטר שמן', part_number: 'F-100', model_text: 'XJ-1', models: ['ארגז', '4/4'], location: 'מחסן א', quantity: 5, description: 'פילטר מקורי' };
    assert.strictEqual((await pv('POST', '/api/parts', pBody)).status, 403, 'צפייה בלבד לא מוסיפה חלק');
    assert.strictEqual((await u1('POST', '/api/parts', { ...pBody, models: ['לא ברשימה'] })).status, 400, 'דגם חייב להיות מהרשימה');
    assert.strictEqual((await u1('POST', '/api/parts', { ...pBody, quantity: -3 })).status, 400, 'כמות שלילית');
    assert.strictEqual((await u1('POST', '/api/parts', { ...pBody, name: ' ' })).status, 400, 'שם חובה');
    const cp = await u1('POST', '/api/parts', pBody); assert.strictEqual(cp.status, 201);
    const pid = cp.body.id;
    await u2('POST', '/api/parts', { name: 'מצבר 12V', part_number: 'B-12', models: ['6 מקומות'], location: 'חנות', quantity: 2 });
    const pn = async qs => (await pv('GET', '/api/parts?' + qs)).body.length;
    assert.strictEqual(await pn(''), 2);
    assert.strictEqual(await pn('q=' + encodeURIComponent('פילטר')), 1, 'חיפוש לפי שם');
    assert.strictEqual(await pn('q=f-100'), 1, 'חיפוש לפי מק״ט');
    assert.strictEqual(await pn('q=' + encodeURIComponent('4/4')), 1, 'חיפוש לפי שם דגם');
    assert.strictEqual(await pn('model=' + encodeURIComponent('ארגז')), 1, 'סינון לפי דגם');
    assert.strictEqual(await pn('model=' + encodeURIComponent('ארגז') + '&model=' + encodeURIComponent('6 מקומות')), 2, 'כמה דגמים');
    assert.strictEqual(await pn('location=' + encodeURIComponent('חנות')), 1);
    assert.deepStrictEqual((await pv('GET', `/api/parts/${pid}`)).body.models, ['4/4', 'ארגז'], 'שיוך לכמה דגמים');
    assert.strictEqual((await pv('PATCH', `/api/parts/${pid}`, { quantity: 9 })).status, 403);
    assert.strictEqual((await u2('PATCH', `/api/parts/${pid}`, { quantity: '3', models: ['ארגז'] })).status, 200);
    const pd = (await pv('GET', `/api/parts/${pid}`)).body;
    assert.strictEqual(pd.quantity, 3); assert.deepStrictEqual(pd.models, ['ארגז']); assert.strictEqual(pd.updated_by_name, 'משתמש 2');
    assert.deepStrictEqual(pd.history.map(h => `${h.user_name}:${h.action}:${h.field || ''}`).reverse(), ['משתמש 1:create:', 'משתמש 2:update:quantity', 'משתמש 2:update:models'], 'תיעוד לפי משתמש');
    assert.strictEqual((await u2('PATCH', `/api/parts/${pid}`, { quantity: 3 })).body.changed, 0, 'בלי שינוי אין רישום');
    const pph = new FormData(); pph.append('photos', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'p.png');
    assert.strictEqual((await u1('POST', `/api/parts/${pid}/photos`, pph)).status, 201);
    const phId = (await pv('GET', `/api/parts/${pid}`)).body.photos[0].id;
    assert.strictEqual((await pv('GET', `/api/part-photos/${phId}/file`)).status, 200);
    assert.strictEqual((await viewer('GET', `/api/part-photos/${phId}/file`)).status, 403);
    assert.strictEqual((await pv('DELETE', `/api/part-photos/${phId}`)).status, 403);
    assert.strictEqual((await u1('DELETE', `/api/part-photos/${phId}`)).status, 200);
    assert.strictEqual((await pv('GET', `/api/part-photos/${phId}/file`)).status, 404);
    assert.strictEqual((await pv('GET', '/api/parts-export.xlsx')).status, 200);
    assert.strictEqual((await u1('DELETE', `/api/parts/${pid}`)).status, 403, 'רק מנהל מוחק חלק');
    assert.strictEqual((await admin('DELETE', `/api/parts/${pid}`)).status, 200);
    assert.strictEqual((await pv('GET', `/api/parts/${pid}`)).status, 404);
    assert.strictEqual(await pn(''), 1);
    console.log('כל הבדיקות עברו ✔');
  } catch (e) { console.error('נכשל:', e); process.exitCode = 1; }
  finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
})();
