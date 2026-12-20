'use strict';
const $app = document.getElementById('app');
let me = null, config = { statuses: {} };

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? d.split('-').reverse().join('/') : '—';
const fmtTs = t => { // SQLite שומר UTC
  const d = new Date(t.replace(' ', 'T') + 'Z');
  return d.toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });
};
const statusBadge = s => `<span class="badge s-${esc(s)}">${esc(config.statuses[s] || s)}</span>`;
const FIELD = { vin: 'מספר שלדה', model_code: 'קוד דגם', description: 'תיאור/הערות', status: 'סטטוס', arrival_date: 'תאריך הגעה', assembly_date: 'תאריך הרכבה', video_url: 'קישור לסרטון' };

async function api(url, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  const r = await fetch(url, init);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && me) { me = null; render(); throw new Error('פג תוקף ההתחברות'); }
  if (!r.ok) throw new Error(data.error || 'שגיאה');
  return data;
}

function layout(active, inner) {
  return `<header>
    <h1>🚗 ניהול מלאי רכבים</h1>
    <nav>
      <a data-go="#/search" class="${active === 'search' ? 'active' : ''}">איתור רכב</a>
      <a data-go="#/new" class="${active === 'new' ? 'active' : ''}">הוספת רכב</a>
      ${me.role === 'admin' ? `<a data-go="#/users" class="${active === 'users' ? 'active' : ''}">משתמשים</a>` : ''}
    </nav>
    <div class="who">${esc(me.name)} <button class="sec small" id="logout">יציאה</button></div>
  </header><main>${inner}</main>`;
}
function bindNav() {
  document.querySelectorAll('[data-go]').forEach(a => a.onclick = () => (location.hash = a.dataset.go));
  const lo = document.getElementById('logout');
  if (lo) lo.onclick = async () => { await api('/api/logout', { method: 'POST' }); me = null; location.hash = ''; render(); };
}
const showErr = (el, e) => { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; };

// ---------- התחברות ----------
function loginView() {
  const params = new URLSearchParams(location.search);
  $app.innerHTML = `<div class="login"><div class="card">
    <h2>ניהול מלאי רכבים</h2>
    <div id="msg">${params.get('error') ? `<div class="err">${esc(params.get('error'))}</div>` : ''}</div>
    ${config.googleEnabled ? `<a class="btn google" href="/auth/google">התחברות עם Google</a><div class="sep">או עם אימייל וסיסמה</div>` : ''}
    <form id="f">
      <label>אימייל</label><input type="email" name="email" required autocomplete="username">
      <label style="margin-top:10px">סיסמה</label><input type="password" name="password" required autocomplete="current-password">
      <button style="margin-top:14px;width:100%">כניסה</button>
    </form></div></div>`;
  if (params.get('error')) history.replaceState(null, '', '/');
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try { me = await api('/api/login', { method: 'POST', body: Object.fromEntries(fd) }); location.hash = '#/search'; render(); }
    catch (err) { showErr(document.getElementById('msg'), err); }
  };
}

// ---------- איתור רכב ----------
let searchState = { mode: 'model', q: {} };
async function searchView() {
  const modes = { model: 'לפי דגם', vin: 'לפי מספר שלדה', date: 'לפי תאריך הגעה' };
  const s = searchState;
  const fields = {
    model: `<div><label>קוד דגם</label><input name="model" list="models" value="${esc(s.q.model || '')}" placeholder="חלק מהקוד מספיק"><datalist id="models"></datalist></div>`,
    vin: `<div><label>מספר שלדה</label><input name="vin" value="${esc(s.q.vin || '')}" placeholder="חלק מהמספר מספיק" dir="ltr"></div>`,
    date: `<div><label>מתאריך</label><input type="date" name="from" value="${esc(s.q.from || '')}"></div>
           <div><label>עד תאריך</label><input type="date" name="to" value="${esc(s.q.to || '')}"></div>`,
  };
  const statusOpts = `<option value="">כל הסטטוסים</option>` +
    Object.entries(config.statuses).map(([k, v]) => `<option value="${k}" ${s.q.status === k ? 'selected' : ''}>${esc(v)}</option>`).join('');
  $app.innerHTML = layout('search', `
    <div class="card"><h2>איתור רכב</h2>
      <div class="tabs">${Object.entries(modes).map(([k, v]) => `<button type="button" data-mode="${k}" class="${s.mode === k ? 'on' : ''}">${v}</button>`).join('')}</div>
      <form id="sf" class="row">${fields[s.mode]}
        <div><label>סטטוס</label><select name="status">${statusOpts}</select></div>
        <button>חיפוש</button><button type="button" class="sec" id="all">הצג הכל</button></form></div>
    <div class="card" id="results">טוען…</div>`);
  bindNav();
  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { searchState = { mode: b.dataset.mode, q: {} }; searchView(); });
  const run = async () => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(searchState.q)) if (v) params.set(k, v);
    const box = document.getElementById('results');
    try {
      const rows = await api('/api/vehicles?' + params);
      box.innerHTML = rows.length ? `<div class="muted" style="margin-bottom:8px">נמצאו ${rows.length} רכבים</div>
        <table><thead><tr><th>מספר שלדה</th><th>דגם</th><th>סטטוס</th><th>תאריך הגעה</th><th>עודכן</th></tr></thead><tbody>
        ${rows.map(v => `<tr class="click" data-id="${v.id}"><td dir="ltr" style="text-align:right">${esc(v.vin)}</td><td>${esc(v.model_code)}</td>
          <td>${statusBadge(v.status)} ${v.open_issues ? `<div class="warn">⚠ ${v.open_issues} תקלות פתוחות</div>` : ''}</td>
          <td>${fmtDate(v.arrival_date)}</td><td class="muted">${esc(v.updated_by_name)}<br>${fmtTs(v.updated_at)}</td></tr>`).join('')}
        </tbody></table>` : '<div class="muted">לא נמצאו רכבים</div>';
      box.querySelectorAll('tr.click').forEach(tr => tr.onclick = () => (location.hash = '#/vehicle/' + tr.dataset.id));
    } catch (e) { showErr(box, e); }
  };
  document.getElementById('sf').onsubmit = e => { e.preventDefault(); searchState.q = Object.fromEntries(new FormData(e.target)); run(); };
  document.getElementById('all').onclick = () => { searchState.q = {}; searchView(); };
  api('/api/models').then(ms => { const dl = document.getElementById('models'); if (dl) dl.innerHTML = ms.map(m => `<option value="${esc(m)}">`).join(''); });
  run();
}

// ---------- טופס רכב ----------
function vehicleForm(v = {}) {
  const st = Object.entries(config.statuses).map(([k, t]) => `<option value="${k}" ${(v.status || 'unloaded') === k ? 'selected' : ''}>${esc(t)}</option>`).join('');
  return `<div class="grid">
    <div><label>מספר שלדה *</label><input name="vin" required dir="ltr" value="${esc(v.vin)}"></div>
    <div><label>קוד דגם *</label><input name="model_code" required value="${esc(v.model_code)}"></div>
    <div><label>סטטוס</label><select name="status">${st}</select></div>
    <div><label>תאריך הגעה</label><input type="date" name="arrival_date" value="${esc(v.arrival_date)}"></div>
    <div><label>תאריך הרכבה</label><input type="date" name="assembly_date" value="${esc(v.assembly_date)}"></div>
    <div><label>קישור לסרטון</label><input type="url" name="video_url" dir="ltr" placeholder="https://" value="${esc(v.video_url)}"></div>
  </div><label style="margin-top:14px">תיאור / הערות</label><textarea name="description">${esc(v.description)}</textarea>`;
}

function newView() {
  $app.innerHTML = layout('new', `<div class="card"><h2>הוספת רכב</h2><div id="msg"></div>
    <form id="f">${vehicleForm({ arrival_date: new Date().toISOString().slice(0, 10) })}<button style="margin-top:14px">שמירה</button></form></div>`);
  bindNav();
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('/api/vehicles', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); location.hash = '#/vehicle/' + r.id; }
    catch (err) { showErr(document.getElementById('msg'), err); }
  };
}

// ---------- כרטיס רכב ----------
function describeChange(h) {
  const val = (f, x) => f === 'status' ? (config.statuses[x] || x) : f.endsWith('_date') ? fmtDate(x) : (x || '—');
  switch (h.action) {
    case 'create': return `יצר/ה את הרכב`;
    case 'status': return `שינה/תה סטטוס: <b>${esc(val('status', h.old_value))}</b> ← <b>${esc(val('status', h.new_value))}</b>`;
    case 'update': return `עדכן/ה ${esc(FIELD[h.field] || h.field)}: <b>${esc(val(h.field, h.old_value))}</b> ← <b>${esc(val(h.field, h.new_value))}</b>`;
    case 'issue_add': return `פתח/ה תקלה: ${esc(h.new_value)}`;
    case 'issue_resolve': return `סימן/ה תקלה כטופלה: ${esc(h.new_value)}`;
    case 'issue_reopen': return `פתח/ה מחדש תקלה: ${esc(h.new_value)}`;
    case 'photo_add': return `הוסיף/ה תמונה: ${esc(h.new_value)}`;
    case 'photo_remove': return `הסיר/ה תמונה: ${esc(h.old_value)}`;
    default: return esc(h.action);
  }
}

async function vehicleView(id) {
  $app.innerHTML = layout('search', '<div class="card">טוען…</div>'); bindNav();
  let v;
  try { v = await api('/api/vehicles/' + id); } catch (e) { $app.querySelector('main').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const open = v.issues.filter(i => !i.resolved), done = v.issues.filter(i => i.resolved);
  const issueRow = i => `<div class="issue ${i.resolved ? 'done' : ''}"><div><div class="txt">${esc(i.description)}</div>
    <div class="muted">נפתחה ע"י ${esc(i.created_by_name)} · ${fmtTs(i.created_at)}${i.resolved ? ` · טופלה ע"י ${esc(i.resolved_by_name)} · ${fmtTs(i.resolved_at)}` : ''}</div></div>
    <button class="small ${i.resolved ? 'sec' : ''}" data-issue="${i.id}" data-res="${i.resolved ? 0 : 1}">${i.resolved ? 'פתח מחדש' : 'סמן כטופלה'}</button></div>`;
  $app.innerHTML = layout('search', `
    <p><a href="#/search" class="muted">→ חזרה לחיפוש</a></p>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <h2 style="margin:0" dir="ltr">${esc(v.vin)}</h2>${statusBadge(v.status)}</div>
      <div class="muted" style="margin-top:6px">נוצר ע"י <b>${esc(v.created_by_name)}</b> · ${fmtTs(v.created_at)} &nbsp;|&nbsp; עודכן לאחרונה ע"י <b>${esc(v.updated_by_name)}</b> · ${fmtTs(v.updated_at)}</div>
      ${v.video_url ? `<p><a href="${esc(v.video_url)}" target="_blank" rel="noopener noreferrer">▶ צפייה בסרטון</a></p>` : ''}</div>
    <div class="card"><h3>פרטי רכב</h3><div id="msg"></div><form id="f">${vehicleForm(v)}<button style="margin-top:14px">שמירת שינויים</button></form></div>
    <div class="card"><h3>תקלות לטיפול (${open.length})</h3>${open.map(issueRow).join('') || '<div class="muted">אין תקלות פתוחות</div>'}
      <form id="if" class="row" style="margin-top:12px"><div style="flex:1;min-width:220px"><input name="description" placeholder="תיאור תקלה חדשה" required></div><button>הוספת תקלה</button></form>
      ${done.length ? `<h3 style="margin-top:18px">תקלות שטופלו (${done.length})</h3>${done.map(issueRow).join('')}` : ''}</div>
    <div class="card"><h3>תמונות (${v.photos.length})</h3>
      <div class="photos">${v.photos.map(p => `<figure><img src="/uploads/${esc(p.filename)}" data-full="/uploads/${esc(p.filename)}" alt="">
        <figcaption>${esc(p.uploaded_by_name)} · ${fmtTs(p.uploaded_at)}</figcaption><button class="danger small" data-photo="${p.id}">✕</button></figure>`).join('')}</div>
      <form id="pf" class="row" style="margin-top:12px"><div><input type="file" name="photos" accept="image/*" multiple required></div><button>העלאה</button></form></div>
    <div class="card"><h3>היסטוריית שינויים</h3><div class="hist-wrap"><ul class="history">
      ${v.history.map(h => `<li><b>${esc(h.user_name)}</b> ${describeChange(h)}<div class="muted">${fmtTs(h.at)}</div></li>`).join('')}</ul></div></div>
    <dialog id="dlg"><img id="big" alt=""></dialog>`);
  bindNav();
  const reload = () => vehicleView(id);
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    try { await api('/api/vehicles/' + id, { method: 'PATCH', body: Object.fromEntries(new FormData(e.target)) }); reload(); }
    catch (err) { showErr(document.getElementById('msg'), err); window.scrollTo(0, 0); }
  };
  document.getElementById('if').onsubmit = async e => {
    e.preventDefault();
    try { await api(`/api/vehicles/${id}/issues`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); reload(); } catch (err) { alert(err.message); }
  };
  document.getElementById('pf').onsubmit = async e => {
    e.preventDefault();
    try { await api(`/api/vehicles/${id}/photos`, { method: 'POST', body: new FormData(e.target) }); reload(); } catch (err) { alert(err.message); }
  };
  document.querySelectorAll('[data-issue]').forEach(b => b.onclick = async () => {
    try { await api('/api/issues/' + b.dataset.issue, { method: 'PATCH', body: { resolved: b.dataset.res === '1' } }); reload(); } catch (err) { alert(err.message); }
  });
  document.querySelectorAll('[data-photo]').forEach(b => b.onclick = async () => {
    if (!confirm('להסיר את התמונה?')) return;
    try { await api('/api/photos/' + b.dataset.photo, { method: 'DELETE' }); reload(); } catch (err) { alert(err.message); }
  });
  const dlg = document.getElementById('dlg');
  document.querySelectorAll('[data-full]').forEach(img => img.onclick = () => { document.getElementById('big').src = img.dataset.full; dlg.showModal(); });
  dlg.onclick = () => dlg.close();
}

// ---------- משתמשים ----------
async function usersView() {
  if (me.role !== 'admin') { location.hash = '#/search'; return; }
  $app.innerHTML = layout('users', '<div class="card">טוען…</div>'); bindNav();
  const users = await api('/api/users');
  $app.innerHTML = layout('users', `
    <div class="card"><h2>משתמשים</h2><div id="msg"></div>
      <table><thead><tr><th>שם</th><th>אימייל</th><th>הרשאה</th><th>סטטוס</th><th></th></tr></thead><tbody>
      ${users.map(u => `<tr><td>${esc(u.name)}</td><td dir="ltr" style="text-align:right">${esc(u.email)}</td>
        <td>${u.role === 'admin' ? 'מנהל' : 'משתמש'}</td><td>${u.active ? 'פעיל' : '<span class="warn">מושבת</span>'}</td>
        <td><button class="sec small" data-act="toggle" data-id="${u.id}" data-active="${u.active ? 0 : 1}">${u.active ? 'השבתה' : 'הפעלה'}</button>
            <button class="sec small" data-act="pw" data-id="${u.id}">סיסמה חדשה</button></td></tr>`).join('')}</tbody></table></div>
    <div class="card"><h3>הוספת משתמש</h3>
      <p class="muted">האימייל חייב להיות זהה לחשבון הגוגל של המשתמש כדי שיוכל להתחבר עם Google. ללא סיסמה - כניסה עם גוגל בלבד.</p>
      <form id="nf" class="grid"><div><label>שם</label><input name="name" required></div><div><label>אימייל</label><input type="email" name="email" required dir="ltr"></div>
        <div><label>סיסמה (לא חובה, 8+ תווים)</label><input type="password" name="password" autocomplete="new-password"></div>
        <div><label>הרשאה</label><select name="role"><option value="user">משתמש</option><option value="admin">מנהל</option></select></div>
        <div style="align-self:end"><button>הוספה</button></div></form></div>`);
  bindNav();
  const msg = () => document.getElementById('msg');
  document.getElementById('nf').onsubmit = async e => {
    e.preventDefault();
    try { await api('/api/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); usersView(); } catch (err) { alert(err.message); }
  };
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
    try {
      if (b.dataset.act === 'toggle') await api('/api/users/' + b.dataset.id, { method: 'PATCH', body: { active: b.dataset.active === '1' } });
      else { const pw = prompt('סיסמה חדשה (8 תווים לפחות):'); if (!pw) return; await api('/api/users/' + b.dataset.id, { method: 'PATCH', body: { password: pw } }); alert('הסיסמה עודכנה'); }
      usersView();
    } catch (err) { showErr(msg(), err); }
  });
}

// ---------- ניווט ----------
async function render() {
  if (!me) return loginView();
  const [, route, arg] = location.hash.split('/');
  if (route === 'new') return newView();
  if (route === 'vehicle' && arg) return vehicleView(arg);
  if (route === 'users') return usersView();
  return searchView();
}
window.addEventListener('hashchange', render);
(async () => {
  config = await fetch('/api/config').then(r => r.json());
  try { me = await api('/api/me'); } catch { me = null; }
  render();
})();
