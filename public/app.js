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
const FIELD = { name: 'שם החלק', part_number: 'מק״ט', models: 'שייך לדגמים', quantity: 'כמות', location: 'מיקום', color: 'צבע', customer_name: 'לקוח', sale_price: 'מחיר מכירה', sold_date: 'תאריך מכירה', vin: 'מספר שלדה', model_code: 'דגם', model_text: 'קוד דגם', description: 'תיאור/הערות', status: 'סטטוס', arrival_date: 'תאריך הגעה', assembly_date: 'תאריך הרכבה', video_url: 'קישור לסרטון' };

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

// ---------- הרשאות ----------
const can = p => me.role === 'admin' || me.permissions.includes(p);
const PERM_PRESETS = {
  'צפייה בלבד': ['parts_view'],
  'הוספה בלבד (כולל תמונות)': ['add', 'photos', 'parts_view'],
  'עורך': ['add', 'edit', 'issues', 'photos', 'export', 'import', 'parts_view', 'parts_edit'],
  'הכל (ללא ניהול משתמשים)': ['add', 'edit', 'issues', 'photos', 'archive', 'export', 'import', 'parts_view', 'parts_edit'],
};
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
function permSummary(u) {
  if (u.role === 'admin') return 'מנהל מערכת (הכל)';
  for (const [name, list] of Object.entries(PERM_PRESETS)) if (sameSet(u.permissions, list)) return name.replace(' (כולל תמונות)', '').replace(' (ללא ניהול משתמשים)', '');
  return `${u.permissions.length} הרשאות`;
}
const permsHtml = selected => `<div class="presets">${Object.keys(PERM_PRESETS).map(n => `<button type="button" class="sec small" data-preset="${esc(n)}">${esc(n)}</button>`).join('')}</div>
  <div class="checks permchecks">${Object.entries(config.permissions).map(([k, t]) => `<label class="chk"><input type="checkbox" name="perm" value="${k}" ${selected.includes(k) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</div>`;
function bindPerms(root) {
  root.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
    const list = PERM_PRESETS[b.dataset.preset];
    root.querySelectorAll('input[name=perm]').forEach(c => (c.checked = list.includes(c.value)));
  });
  const role = root.querySelector('select[name=role]');
  const sync = () => { const adm = role && role.value === 'admin'; root.querySelector('.permbox').style.opacity = adm ? .45 : 1; root.querySelectorAll('input[name=perm],[data-preset]').forEach(c => (c.disabled = adm)); };
  if (role) { role.onchange = sync; sync(); }
}
const pickedPerms = form => [...form.querySelectorAll('input[name=perm]:checked')].map(c => c.value);

// ---------- עדכונים ----------
// האתר נטען מחדש מהשרת בכל פתיחה, ולכן עדכוני קוד מגיעים לנייד בלי APK חדש. כאן בודקים אם השרת התעדכן בזמן שהאפליקציה פתוחה.
let appBuild = null, webUpdate = false, apkUpdate = null;
const nativeVer = (navigator.userAgent.match(/CarInventoryApp\/([\d.]+)/) || [])[1] || null; // קיים רק בתוך אפליקציית ה-APK
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const verText = () => `אפליקציה: ${nativeVer ? 'v' + nativeVer : 'דפדפן'} · אתר: ${appBuild ? String(appBuild).slice(-6) : '…'}${apkUpdate ? ` · זמינה v${apkUpdate.latest}` : ''}${webUpdate ? ' · יש גרסת אתר חדשה' : ''}`;
function paintDot() {
  document.querySelectorAll('.upd-dot').forEach(el => (el.hidden = !(webUpdate || apkUpdate)));
  const vi = document.getElementById('verInfo'); if (vi) vi.textContent = verText();
}
function toast(msg, ms = 2800) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}
async function checkUpdates() {
  const v = await fetch('/api/version', { cache: 'no-store' }).then(r => r.json());
  if (appBuild === null) appBuild = v.build;
  webUpdate = v.build !== appBuild;
  apkUpdate = nativeVer && newer(v.apk.latest, nativeVer) ? v.apk : null;
  paintDot();
  return v;
}
async function onCheckUpdates() {
  document.body.classList.remove('menu-open');
  try {
    const v = await checkUpdates();
    if (webUpdate) { toast('יש עדכון חדש. מעדכן…', 1500); setTimeout(() => location.reload(), 600); return; }
    if (apkUpdate && confirm(`יש גרסה חדשה של האפליקציה (${apkUpdate.latest}), מותקנת ${nativeVer}. להוריד עכשיו?`)) { window.open(apkUpdate.url, '_blank'); return; }
    toast(`האפליקציה מעודכנת ✓ (${String(v.build).slice(-6)}${nativeVer ? ' · v' + nativeVer : ''})`);
  } catch { toast('אין חיבור לשרת, נסו שוב'); }
}
setInterval(() => checkUpdates().catch(() => {}), 5 * 60e3);
async function refreshMe() {
  if (!me) return;
  try {
    const m = await api('/api/me');
    if (m.role !== me.role || m.permissions.join() !== me.permissions.join()) { me = m; render(); } // ההרשאות שונו על ידי מנהל
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkUpdates().catch(() => {}); refreshMe(); } });

const PAGE_TITLES = { search: 'איתור רכב', new: 'הוספת רכב', summary: 'סיכום', import: 'ייבוא מאקסל', models: 'דגמים', users: 'משתמשים', parts: 'מלאי חלפים', 'part-new': 'הוספת חלק' };
function layout(active, inner, title) {
  const items = [['-', 'ניהול רכבים'], ['search', 'איתור רכב', '🔍']];
  if (can('add')) items.push(['new', 'הוספת רכב', '➕']);
  items.push(['summary', 'סיכום', '📊']);
  if (can('import')) items.push(['import', 'ייבוא מאקסל', '📥']);
  if (can('parts_view')) { items.push(['-', 'ניהול חלפים'], ['parts', 'מלאי חלפים', '🔧']); if (can('parts_edit')) items.push(['part-new', 'הוספת חלק', '➕']); }
  if (me.role === 'admin') items.push(['-', 'הגדרות'], ['models', 'דגמים', '🏷️'], ['users', 'משתמשים', '👥']);
  return `<header class="top"><button id="menuBtn" aria-label="תפריט">☰<i class="upd-dot" ${webUpdate || apkUpdate ? '' : 'hidden'}></i></button><span class="ttl">${esc(title || PAGE_TITLES[active] || '')}</span></header>
  <div id="scrim"></div>
  <aside id="drawer"><div class="dh">🚗 ניהול מלאי רכבים<div class="who">${esc(me.name)} · ${esc(permSummary(me))}</div></div>
    <nav>${items.map(([k, t, ic]) => k === '-' ? `<div class="nh">${t}</div>` : `<a data-go="#/${k}" class="${active === k ? 'active' : ''}"><span>${ic}</span>${t}</a>`).join('')}</nav>
    <div class="df"><div class="muted" id="verInfo" style="margin-bottom:6px;text-align:center">${esc(verText())}</div><button class="sec" id="updBtn">🔄 בדוק עדכונים<i class="upd-dot" ${webUpdate || apkUpdate ? '' : 'hidden'}></i></button><button class="sec" id="logout" style="margin-top:6px">יציאה</button></div></aside>
  <main>${inner}</main>`;
}
function bindNav() {
  const close = () => document.body.classList.remove('menu-open');
  close();
  const mb = document.getElementById('menuBtn');
  if (mb) mb.onclick = () => document.body.classList.toggle('menu-open');
  const sc = document.getElementById('scrim'); if (sc) sc.onclick = close;
  document.querySelectorAll('[data-go]').forEach(a => a.onclick = () => { close(); location.hash = a.dataset.go; });
  const ub = document.getElementById('updBtn'); if (ub) ub.onclick = onCheckUpdates;
  const lo = document.getElementById('logout');
  if (lo) lo.onclick = async () => { close(); await api('/api/logout', { method: 'POST' }); me = null; location.hash = ''; render(); };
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
      <label class="chk" style="margin-top:10px"><input type="checkbox" name="remember" checked> זכור אותי (להישאר מחובר)</label>
      <button style="margin-top:12px;width:100%">כניסה</button>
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
let modelsCache = [];
const loadModels = async () => (modelsCache = await api('/api/models'));
const modelOptions = (selected, placeholder) => {
  const list = [...modelsCache];
  if (selected && !list.includes(selected)) list.push(selected); // דגם ישן שאינו ברשימה
  return `<option value="">${esc(placeholder)}</option>` + list.map(m =>
    `<option value="${esc(m)}" ${m === selected ? 'selected' : ''}>${esc(m)}${modelsCache.includes(m) ? '' : ' (לא ברשימה)'}</option>`).join('');
};

let searchState = { mode: 'model', q: {}, sort: null };
async function searchView() {
  try { modelsCache = await api('/api/models?all=1'); } catch {}
  const modes = { model: 'לפי דגם', vin: 'לפי מספר שלדה', date: 'לפי תאריך הגעה' };
  const s = searchState;
  const fields = {
    model: `<div style="flex-basis:100%"><label>דגמים (אפשר לסמן כמה; בלי סימון = כולם)</label>
      <div class="checks">${modelsCache.map(m => `<label class="chk"><input type="checkbox" name="model" value="${esc(m)}" ${(s.q.model || []).includes(m) ? 'checked' : ''}> ${esc(m)}</label>`).join('')}</div></div>`,
    vin: `<div><label>מספר שלדה</label><input name="vin" value="${esc(s.q.vin || '')}" placeholder="חלק מהמספר מספיק" dir="ltr"></div>`,
    date: `<div><label>מתאריך</label><input type="date" name="from" value="${esc(s.q.from || '')}"></div>
           <div><label>עד תאריך</label><input type="date" name="to" value="${esc(s.q.to || '')}"></div>`,
  };
  const selSt = [].concat(s.q.status || []);
  const WAREHOUSE = ['unloaded', 'assembling', 'assembled_faulty', 'assembled_ok']; // קיצור "במחסן": אחרי פריקה, לפני חנות/מכירה
  const statusBox = `<div style="flex-basis:100%"><label>סטטוסים (אפשר לסמן כמה; בלי סימון = כולם)</label>
    <div class="presets"><button type="button" class="sec small" id="stWh">📦 במחסן</button><button type="button" class="sec small" id="stClr">נקה סימון</button></div>
    <div class="checks">${Object.entries(config.statuses).map(([k, v]) => `<label class="chk"><input type="checkbox" name="status" value="${k}" ${selSt.includes(k) ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</div></div>`;
  $app.innerHTML = layout('search', `
    <div class="card"><input type="search" id="qbox" class="qbox" placeholder="🔍 חיפוש חופשי: שלדה, צבע, דגם, הערות…" value="${esc(s.q.q || '')}" autocomplete="off" enterkeyhint="search">
      <details class="filters" ${window.innerWidth >= 700 ? "open" : ""}><summary>סינון וחיפוש</summary>
      <div class="tabs">${Object.entries(modes).map(([k, v]) => `<button type="button" data-mode="${k}" class="${s.mode === k ? 'on' : ''}">${v}</button>`).join('')}</div>
      <form id="sf" class="row">${fields[s.mode]}
        ${statusBox}
        <div style="min-width:120px;flex:1"><label>קוד דגם</label><input name="model_text" value="${esc(s.q.model_text || '')}"></div>
        <div style="min-width:120px;flex:1"><label>מיקום</label><input name="location" value="${esc(s.q.location || '')}"></div>
        <label class="chk" style="margin-bottom:9px"><input type="checkbox" name="archived" value="1" ${s.q.archived ? 'checked' : ''}> ארכיון</label>
        <div class="row" style="width:100%"><button>חיפוש</button><button type="button" class="sec" id="all">הצג הכל</button>
        ${can('export') ? '<a class="btn sec" id="exp">ייצוא לאקסל</a>' : ''}</div></form></details></div>
    <div class="card" id="results">טוען…</div>
    ${can('add') ? '<button class="fab" id="fab" aria-label="הוספת רכב">+</button>' : ''}`);
  bindNav();
  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { searchState = { mode: b.dataset.mode, q: {}, sort: searchState.sort }; searchView(); });
  const run = async () => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(searchState.q)) for (const x of [].concat(v)) if (x) params.append(k, x);
    const box = document.getElementById('results');
    const ex = document.getElementById('exp'); if (ex) ex.href = '/api/export.xlsx?' + params;
    try {
      const rows = await api('/api/vehicles?' + params);
      const COLS = [['vin', 'מספר שלדה'], ['model_code', 'דגם'], ['model_text', 'קוד דגם'], ['color', 'צבע'], ['status', 'סטטוס'], ['arrival_date', 'תאריך הגעה'], ['location', 'מיקום'], ['updated_at', 'עודכן']];
      const statusOrder = Object.keys(config.statuses);
      const sorted = () => {
        const so = searchState.sort; if (!so) return rows;
        const val = v => so.key === 'status' ? statusOrder.indexOf(v.status) : (v[so.key] ?? '');
        return [...rows].sort((a, b) => {
          const x = val(a), y = val(b);
          if ((x === '') !== (y === '')) return x === '' ? 1 : -1; // ערכים ריקים תמיד בסוף
          const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'he', { numeric: true });
          return so.dir === 'desc' ? -c : c;
        });
      };
      const setSort = (k, dir) => { searchState.sort = k ? { key: k, dir } : null; draw(); };
      const draw = () => {
        if (!rows.length) { box.innerHTML = '<div class="muted">לא נמצאו רכבים</div>'; return; }
        const so = searchState.sort, list = sorted();
        box.innerHTML = `<div class="muted" style="margin-bottom:6px">נמצאו ${rows.length} רכבים</div>
          <div class="sortbar"><select id="sortSel"><option value="">מיון: ברירת מחדל</option>${COLS.map(([k, t]) => `<option value="${k}" ${so && so.key === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
            <button class="sec" id="sortDir">${so && so.dir === 'desc' ? '▼ יורד' : '▲ עולה'}</button></div>
          <div class="tbl"><table><thead><tr>${COLS.map(([k, t]) => `<th class="sortable" data-sort="${k}">${t}${so && so.key === k ? (so.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>
          ${list.map(v => `<tr class="click" data-id="${v.id}"><td dir="ltr" style="text-align:right">${esc(v.vin)}</td><td>${esc(v.model_code)}</td><td>${esc(v.model_text || '—')}</td><td>${esc(v.color || '—')}</td>
            <td>${statusBadge(v.status)} ${v.open_issues ? `<div class="warn">⚠ ${v.open_issues} תקלות פתוחות</div>` : ''}</td>
            <td>${fmtDate(v.arrival_date)}</td><td>${esc(v.location || '—')}</td><td class="muted">${esc(v.updated_by_name)}<br>${fmtTs(v.updated_at)}</td></tr>`).join('')}
          </tbody></table></div>
          <div class="cards">${list.map(v => `<div class="vcard" data-id="${v.id}">
            <div class="r1"><b dir="ltr">${esc(v.vin)}</b>${statusBadge(v.status)}</div>
            <div class="r2">${[v.model_code, v.model_text, v.color].filter(Boolean).map(esc).join(' · ')}</div>
            <div class="r3 muted">${[v.location && '📍 ' + esc(v.location), v.arrival_date && '📅 ' + fmtDate(v.arrival_date)].filter(Boolean).join('  ')}${v.open_issues ? ` <span class="warn">⚠ ${v.open_issues}</span>` : ''}</div></div>`).join('')}</div>`;
        box.querySelectorAll('[data-id]').forEach(el => el.onclick = () => (location.hash = '#/vehicle/' + el.dataset.id));
        box.querySelectorAll('th[data-sort]').forEach(th => th.onclick = () => {
          const k = th.dataset.sort, cur = searchState.sort;
          if (cur && cur.key === k) setSort(cur.dir === 'asc' ? k : null, 'desc'); else setSort(k, 'asc');
        });
        box.querySelector('#sortSel').onchange = e => setSort(e.target.value, so ? so.dir : 'asc');
        box.querySelector('#sortDir').onclick = () => so && setSort(so.key, so.dir === 'asc' ? 'desc' : 'asc');
      };
      draw();
    } catch (e) { showErr(box, e); }
  };
  document.getElementById('sf').onsubmit = e => {
    e.preventDefault();
    const q = {};
    for (const [k, v] of new FormData(e.target)) { if (k === 'model') (q.model ||= []).push(v); else if (k === 'status') (q.status ||= []).push(v); else q[k] = v; }
    q.q = document.getElementById('qbox').value.trim();
    searchState.q = q; run();
    if (window.innerWidth < 700) document.querySelector('details.filters').open = false; // חוסך מקום במסך קטן
  };
  document.getElementById('all').onclick = () => { searchState.q = {}; searchView(); };
  // חיפוש חופשי תוך כדי הקלדה (השהיה קצרה כדי לא להציף את השרת)
  let qTimer; const qbox = document.getElementById('qbox');
  qbox.oninput = () => { clearTimeout(qTimer); qTimer = setTimeout(() => { searchState.q.q = qbox.value.trim(); run(); }, 300); };
  qbox.onsearch = () => { clearTimeout(qTimer); searchState.q.q = qbox.value.trim(); run(); };
  const tick = list => document.querySelectorAll('#sf input[name=status]').forEach(c => (c.checked = list.includes(c.value)));
  document.getElementById('stWh').onclick = () => tick(WAREHOUSE);
  document.getElementById('stClr').onclick = () => tick([]);
  const fab = document.getElementById('fab'); if (fab) fab.onclick = () => (location.hash = '#/new');
  run();
}

// ---------- טופס רכב ----------
function vehicleForm(v = {}) {
  const st = Object.entries(config.statuses).map(([k, t]) => `<option value="${k}" ${(v.status || 'unloaded') === k ? 'selected' : ''}>${esc(t)}</option>`).join('');
  return `<div class="grid">
    <div><label>מספר שלדה *</label><input name="vin" required dir="ltr" value="${esc(v.vin)}"></div>
    <div><label>דגם *</label><select name="model_code" required>${modelOptions(v.model_code, 'בחרו דגם…')}</select></div>
    <div><label>קוד דגם</label><input name="model_text" maxlength="100" value="${esc(v.model_text)}"></div>
    <div><label>סטטוס</label><select name="status">${st}</select></div>
    <div><label>תאריך הגעה</label><input type="date" name="arrival_date" value="${esc(v.arrival_date)}"></div>
    <div><label>תאריך הרכבה</label><input type="date" name="assembly_date" value="${esc(v.assembly_date)}"></div>
    <div><label>קישור לסרטון</label><input type="url" name="video_url" dir="ltr" placeholder="https://" value="${esc(v.video_url)}"></div>
    <div><label>מיקום (חצר/חנות/מחסן)</label><input name="location" value="${esc(v.location)}"></div>
    <div><label>צבע</label><input name="color" value="${esc(v.color)}"></div>
    <div><label>לקוח (במכירה)</label><input name="customer_name" value="${esc(v.customer_name)}"></div>
    <div><label>מחיר מכירה</label><input type="number" min="0" step="any" name="sale_price" value="${esc(v.sale_price)}"></div>
    <div><label>תאריך מכירה</label><input type="date" name="sold_date" value="${esc(v.sold_date)}"></div>
  </div><label style="margin-top:14px">תיאור / הערות</label><textarea name="description">${esc(v.description)}</textarea>`;
}

async function newView() {
  if (!can('add')) { location.hash = '#/search'; return; }
  try { await loadModels(); } catch {}
  $app.innerHTML = layout('new', `<div class="card"><div id="msg"></div>
    <form id="f">${vehicleForm({ arrival_date: new Date().toISOString().slice(0, 10) })}
      <label style="margin-top:14px">תמונות (לא חובה)</label>${photoPickerHtml()}
      <button class="save" style="margin-top:14px">שמירה</button></form></div>`);
  bindNav();
  const picker = initPhotoPicker(document.getElementById('f'));
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    const form = e.target, btn = form.querySelector('button.save');
    const files = picker.files();
    const body = Object.fromEntries(new FormData(form));
    btn.disabled = true; btn.textContent = 'שומר…';
    let r;
    try { r = await api('/api/vehicles', { method: 'POST', body }); }
    catch (err) { showErr(document.getElementById('msg'), err); btn.disabled = false; btn.textContent = 'שמירה'; return; }
    if (files.length) {
      try { await uploadPhotos(r.id, files); }
      catch (err) { alert('הרכב נשמר, אך העלאת התמונות נכשלה: ' + err.message + '\nאפשר להעלות אותן שוב בכרטיס הרכב.'); }
    }
    location.hash = '#/vehicle/' + r.id;
  };
}

// ---------- כרטיס רכב ----------
function describeChange(h) {
  const val = (f, x) => f === 'status' ? (config.statuses[x] || x) : f.endsWith('_date') ? fmtDate(x) : (x ?? '—') === '' ? '—' : (x ?? '—');
  switch (h.action) {
    case 'create': return h.field === 'import' ? 'ייבא/ה את הרכב מאקסל' : 'יצר/ה את הרכב';
    case 'archive': return 'העביר/ה את הרכב לארכיון';
    case 'unarchive': return 'שחזר/ה את הרכב מהארכיון';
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

// הקטנת תמונה בדפדפן לפני העלאה (השרת מוגבל ל-4MB לבקשה)
async function shrinkImage(file, max = 1600) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}

// בחירת תמונות: צילום ישיר מהמצלמה או מהגלריה. התמונות מצטברות ברשימה עם תצוגה מקדימה עד ההעלאה.
function photoPickerHtml() {
  return `<div class="pp"><div class="row">
    <button type="button" class="sec" data-pp="cam">📷 צילום</button><button type="button" class="sec" data-pp="gal">🖼️ מהגלריה</button></div>
    <input type="file" accept="image/*" capture="environment" hidden data-pp-in="cam">
    <input type="file" accept="image/*" multiple hidden data-pp-in="gal">
    <div class="photos pp-prev"></div></div>`;
}
function initPhotoPicker(root, onChange) {
  const files = [], prev = root.querySelector('.pp-prev');
  const draw = () => {
    prev.querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src));
    prev.innerHTML = '';
    files.forEach((f, i) => {
      const fig = document.createElement('figure');
      const img = document.createElement('img'); img.src = URL.createObjectURL(f); img.alt = '';
      const x = document.createElement('button'); x.type = 'button'; x.className = 'danger small'; x.textContent = '✕';
      x.onclick = () => { files.splice(i, 1); draw(); };
      fig.append(img, x); prev.appendChild(fig);
    });
    if (onChange) onChange(files.length);
  };
  root.querySelectorAll('[data-pp]').forEach(b => b.onclick = () => root.querySelector(`[data-pp-in="${b.dataset.pp}"]`).click());
  root.querySelectorAll('[data-pp-in]').forEach(inp => inp.onchange = () => { files.push(...inp.files); inp.value = ''; draw(); });
  return { files: () => [...files] };
}

async function uploadPhotos(id, files, base = 'vehicles') {
  const fd = new FormData();
  for (const f of files) { const b = await shrinkImage(f); fd.append('photos', b, f.name.replace(/\.\w+$/, '') + (b.type === 'image/jpeg' ? '.jpg' : '')); }
  return api(`/api/${base}/${id}/photos`, { method: 'POST', body: fd });
}

async function vehicleView(id) {
  $app.innerHTML = layout('search', '<div class="card">טוען…</div>'); bindNav();
  let v;
  try { [v] = await Promise.all([api('/api/vehicles/' + id), loadModels()]); } catch (e) { $app.querySelector('main').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const open = v.issues.filter(i => !i.resolved), done = v.issues.filter(i => i.resolved);
  const issueRow = i => `<div class="issue ${i.resolved ? 'done' : ''}"><div><div class="txt">${esc(i.description)}</div>
    <div class="muted">נפתחה ע"י ${esc(i.created_by_name)} · ${fmtTs(i.created_at)}${i.resolved ? ` · טופלה ע"י ${esc(i.resolved_by_name)} · ${fmtTs(i.resolved_at)}` : ''}</div></div>
    ${can('issues') ? `<button class="small ${i.resolved ? 'sec' : ''}" data-issue="${i.id}" data-res="${i.resolved ? 0 : 1}">${i.resolved ? 'פתח מחדש' : 'סמן כטופלה'}</button>` : ''}</div>`;
  $app.innerHTML = layout('search', `
    <p style="margin:0 0 8px"><a href="#/search" class="muted">→ חזרה לחיפוש</a></p>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center">
      <h2 style="margin:0" dir="ltr">${esc(v.vin)}</h2>${statusBadge(v.status)}</div>
      <div class="muted" style="margin-top:6px">נוצר ע"י <b>${esc(v.created_by_name)}</b> · ${fmtTs(v.created_at)} &nbsp;|&nbsp; עודכן לאחרונה ע"י <b>${esc(v.updated_by_name)}</b> · ${fmtTs(v.updated_at)}</div>
      ${v.archived ? '<p class="warn">הרכב בארכיון</p>' : ''}
      ${can('archive') ? `<button class="sec small" id="arch">${v.archived ? 'שחזור מהארכיון' : 'העברה לארכיון'}</button>` : ''}
      ${me.role === 'admin' ? `<button class="danger small" id="del" style="margin-inline-start:6px">מחיקת רכב</button>` : ''}
      ${v.video_url ? `<p><a href="${esc(v.video_url)}" target="_blank" rel="noopener noreferrer">▶ צפייה בסרטון</a></p>` : ''}</div>
    <div class="card"><h3>פרטי רכב</h3><div id="msg"></div><form id="f"><fieldset class="plain" ${can('edit') ? '' : 'disabled'}>${vehicleForm(v)}</fieldset>${can('edit') ? '<button style="margin-top:14px">שמירת שינויים</button>' : '<p class="muted" style="margin:10px 0 0">צפייה בלבד: אין לך הרשאה לערוך</p>'}</form></div>
    <div class="card"><h3>תקלות לטיפול (${open.length})</h3>${open.map(issueRow).join('') || '<div class="muted">אין תקלות פתוחות</div>'}
      ${can('issues') ? '<form id="if" class="row" style="margin-top:12px"><div style="flex:1;min-width:220px"><input name="description" placeholder="תיאור תקלה חדשה" required></div><button>הוספת תקלה</button></form>' : ''}
      ${done.length ? `<h3 style="margin-top:18px">תקלות שטופלו (${done.length})</h3>${done.map(issueRow).join('')}` : ''}</div>
    <div class="card"><h3>תמונות (${v.photos.length})</h3>
      <div class="photos">${v.photos.map(p => `<figure><img src="/api/photos/${p.id}/file" data-full="/api/photos/${p.id}/file" alt="">
        <figcaption>${esc(p.uploaded_by_name)} · ${fmtTs(p.uploaded_at)}</figcaption>${can('photos') ? `<button class="danger small" data-photo="${p.id}">✕</button>` : ''}</figure>`).join('')}</div>
      ${can('photos') ? `<form id="pf" style="margin-top:10px">${photoPickerHtml()}<button class="save" id="pfSave" style="margin-top:10px" disabled>העלאה</button></form>` : ''}</div>
    <div class="card"><h3>היסטוריית שינויים</h3><div class="hist-wrap"><ul class="history">
      ${v.history.map(h => `<li><b>${esc(h.user_name)}</b> ${describeChange(h)}<div class="muted">${fmtTs(h.at)}</div></li>`).join('')}</ul></div></div>
    <dialog id="dlg"><img id="big" alt=""></dialog>`, 'כרטיס רכב');
  bindNav();
  const reload = () => vehicleView(id);
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    if (!can('edit')) return;
    try { await api('/api/vehicles/' + id, { method: 'PATCH', body: Object.fromEntries(new FormData(e.target)) }); reload(); }
    catch (err) { showErr(document.getElementById('msg'), err); window.scrollTo(0, 0); }
  };
  const db = document.getElementById('del');
  if (db) db.onclick = async () => {
    if (!confirm(`למחוק לצמיתות את הרכב ${v.vin}?\n\nיימחקו גם כל התקלות, התמונות וההיסטוריה שלו, ואי אפשר לשחזר.\nאם רק רוצים להסתיר אותו, העבר לארכיון במקום.`)) return;
    try { await api('/api/vehicles/' + id, { method: 'DELETE' }); location.hash = '#/search'; toast('הרכב נמחק'); }
    catch (err) { alert(err.message); }
  };
  const ab = document.getElementById('arch');
  if (ab) ab.onclick = async () => { try { await api(`/api/vehicles/${id}/archive`, { method: 'POST', body: { archived: !v.archived } }); reload(); } catch (err) { alert(err.message); } };
  const ifm = document.getElementById('if');
  if (ifm) ifm.onsubmit = async e => {
    e.preventDefault();
    try { await api(`/api/vehicles/${id}/issues`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); reload(); } catch (err) { alert(err.message); }
  };
  const pfSave = document.getElementById('pfSave');
  const pfPicker = pfSave && initPhotoPicker(document.getElementById('pf'), n => { pfSave.disabled = !n; pfSave.textContent = n ? `העלאה (${n})` : 'העלאה'; });
  if (pfSave) document.getElementById('pf').onsubmit = async e => {
    e.preventDefault();
    pfSave.disabled = true; pfSave.textContent = 'מעלה…';
    try { await uploadPhotos(id, pfPicker.files()); reload(); }
    catch (err) { alert(err.message); pfSave.disabled = false; pfSave.textContent = 'העלאה'; }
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

// ---------- סיכום ----------
async function summaryView() {
  $app.innerHTML = layout('summary', '<div class="card">טוען…</div>'); bindNav();
  const d = await api('/api/summary');
  const counts = Object.fromEntries(d.byStatus.map(r => [r.status, r.n]));
  const total = d.byStatus.reduce((a, r) => a + r.n, 0);
  const money = n => Number(n).toLocaleString('he-IL', { maximumFractionDigits: 0 });
  $app.querySelector('main').innerHTML = `
    <div class="card"><h2>סיכום מלאי (${total} רכבים)</h2><div class="grid">
      ${Object.entries(config.statuses).map(([k, t]) => `<a href="#/search" data-st="${k}" class="card" style="margin:0;text-align:center;text-decoration:none;color:inherit;cursor:pointer">
        <div style="font-size:30px;font-weight:700">${counts[k] || 0}</div>${statusBadge(k)}</a>`).join('')}</div></div>
    <div class="card"><h3>תקלות פתוחות</h3><b>${d.openIssues.issues}</b> תקלות ב-<b>${d.openIssues.vehicles}</b> רכבים</div>
    <div class="card"><h3>מכירות לפי חודש</h3>${d.sales.length ? `<table><thead><tr><th>חודש</th><th>רכבים</th><th>סכום</th></tr></thead><tbody>
      ${d.sales.map(r => `<tr><td>${esc(r.month)}</td><td>${r.n}</td><td>${money(r.total)} ₪</td></tr>`).join('')}</tbody></table>` : '<div class="muted">אין עדיין מכירות עם תאריך</div>'}</div>
    <div class="card"><h3>לפי דגם</h3>${d.byModel.length ? `<table><thead><tr><th>דגם</th><th>סה"כ</th><th>בחנות</th><th>נמכרו</th></tr></thead><tbody>
      ${d.byModel.map(r => `<tr><td>${esc(r.model_code)}</td><td>${r.total}</td><td>${r.in_store}</td><td>${r.sold}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">אין נתונים</div>'}</div>`;
  document.querySelectorAll('[data-st]').forEach(a => a.onclick = () => { searchState = { mode: 'model', q: { status: [a.dataset.st] }, sort: null }; });
}

// ---------- ייבוא ----------
function importView() {
  if (!can('import')) { location.hash = '#/search'; return; }
  $app.innerHTML = layout('import', `<div class="card">
    <p class="muted">קובץ xlsx עם כותרות בשורה הראשונה. חובה: "מספר שלדה" ו"דגם" (מהרשימה). "קוד דגם" הוא שדה חופשי. שלדות שכבר קיימות מדולגות. <a href="/api/import-template.xlsx">הורדת תבנית</a></p>
    <div id="msg"></div><form id="f" class="row"><div><input type="file" name="file" accept=".xlsx" required></div>
    <button data-dry="1" class="sec">בדיקה בלבד</button><button data-dry="0">ייבוא</button></form></div>`);
  bindNav();
  const f = document.getElementById('f'); let dry = '1';
  f.querySelectorAll('button').forEach(b => b.onclick = () => (dry = b.dataset.dry));
  f.onsubmit = async e => {
    e.preventDefault();
    const box = document.getElementById('msg');
    try {
      const r = await api('/api/import?dry=' + dry, { method: 'POST', body: new FormData(f) });
      box.innerHTML = `<div class="card" style="background:#f0f7ff"><b>${r.dry ? 'בדיקה (לא נשמר דבר)' : 'הייבוא הושלם'}:</b> ${r.added} רכבים ${r.dry ? 'ייובאו' : 'נוספו'}, ${r.skipped.length} שורות דולגו
        ${r.skipped.length ? `<ul>${r.skipped.slice(0, 50).map(x => `<li>שורה ${x.row}: ${esc(x.reason)}</li>`).join('')}</ul>` : ''}</div>`;
    } catch (err) { showErr(box, err); }
  };
}

// ---------- מלאי חלפים ----------
let partState = { q: {}, sort: null };
const PART_COLS = [['name', 'שם'], ['part_number', 'מק״ט'], ['location', 'מיקום'], ['quantity', 'כמות'], ['updated_at', 'עודכן']];

async function partsView() {
  if (!can('parts_view')) { location.hash = '#/search'; return; }
  try { await loadModels(); } catch {}
  const s = partState, selM = [].concat(s.q.model || []);
  $app.innerHTML = layout('parts', `
    <div class="card"><input type="search" id="pq" class="qbox" placeholder="🔍 חיפוש חלק: שם, מק״ט, דגם, מיקום…" value="${esc(s.q.q || '')}" autocomplete="off" enterkeyhint="search">
      <details class="filters" ${selM.length || s.q.location ? 'open' : ''}><summary>סינון לפי דגם ומיקום</summary>
        <form id="psf" class="row">
          <div style="flex-basis:100%"><label>שייך לדגמים (אפשר לסמן כמה; בלי סימון = הכל)</label>
            <div class="checks">${modelsCache.map(m => `<label class="chk"><input type="checkbox" name="model" value="${esc(m)}" ${selM.includes(m) ? 'checked' : ''}> ${esc(m)}</label>`).join('')}</div></div>
          <div style="min-width:140px;flex:1"><label>מיקום</label><input name="location" value="${esc(s.q.location || '')}"></div>
          <div class="row" style="width:100%"><button>סינון</button><button type="button" class="sec" id="pclr">נקה</button><a class="btn sec" id="pexp">ייצוא לאקסל</a></div>
        </form></details></div>
    <div class="card" id="presults">טוען…</div>
    ${can('parts_edit') ? '<button class="fab" id="pfab" aria-label="הוספת חלק">+</button>' : ''}`);
  bindNav();
  const run = async () => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(partState.q)) for (const x of [].concat(v)) if (x) params.append(k, x);
    document.getElementById('pexp').href = '/api/parts-export.xlsx?' + params;
    const box = document.getElementById('presults');
    try {
      const rows = await api('/api/parts?' + params);
      const draw = () => {
        if (!rows.length) { box.innerHTML = '<div class="muted">לא נמצאו חלקים</div>'; return; }
        const so = partState.sort;
        const list = so ? [...rows].sort((a, b) => {
          const x = a[so.key] ?? '', y = b[so.key] ?? '';
          if ((x === '') !== (y === '')) return x === '' ? 1 : -1;
          const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'he', { numeric: true });
          return so.dir === 'desc' ? -c : c;
        }) : rows;
        box.innerHTML = `<div class="muted" style="margin-bottom:6px">נמצאו ${rows.length} חלקים</div>
          <div class="sortbar2"><select id="psort"><option value="">מיון: לפי שם</option>${PART_COLS.map(([k, t]) => `<option value="${k}" ${so && so.key === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
            <button class="sec" id="pdir">${so && so.dir === 'desc' ? '▼ יורד' : '▲ עולה'}</button></div>
          <div class="pgrid">${list.map(p => `<div class="vcard" data-id="${p.id}">
            <div class="r1"><b>${esc(p.name)}</b><span class="badge ${p.quantity === 0 ? 's-assembled_faulty' : ''}">כמות: ${p.quantity}</span></div>
            <div class="r2">${[p.part_number && `מק״ט <span dir="ltr">${esc(p.part_number)}</span>`, p.model_text && `קוד דגם ${esc(p.model_text)}`].filter(Boolean).join(' · ') || '&nbsp;'}</div>
            <div class="r3 muted">${[p.models.length && esc(p.models.join(', ')), p.location && '📍 ' + esc(p.location), p.photo_count && '📷 ' + p.photo_count].filter(Boolean).join('  ·  ')}</div></div>`).join('')}</div>`;
        box.querySelectorAll('[data-id]').forEach(el => el.onclick = () => (location.hash = '#/part/' + el.dataset.id));
        box.querySelector('#psort').onchange = e => { partState.sort = e.target.value ? { key: e.target.value, dir: so ? so.dir : 'asc' } : null; draw(); };
        box.querySelector('#pdir').onclick = () => { if (so) { partState.sort = { key: so.key, dir: so.dir === 'asc' ? 'desc' : 'asc' }; draw(); } };
      };
      draw();
    } catch (e) { showErr(box, e); }
  };
  const pq = document.getElementById('pq'); let t;
  pq.oninput = () => { clearTimeout(t); t = setTimeout(() => { partState.q.q = pq.value.trim(); run(); }, 300); };
  document.getElementById('psf').onsubmit = e => {
    e.preventDefault();
    const q = { q: pq.value.trim() };
    for (const [k, v] of new FormData(e.target)) { if (k === 'model') (q.model ||= []).push(v); else q[k] = v; }
    partState.q = q; run();
    if (window.innerWidth < 700) document.querySelector('details.filters').open = false;
  };
  document.getElementById('pclr').onclick = () => { partState.q = {}; partsView(); };
  const fab = document.getElementById('pfab'); if (fab) fab.onclick = () => (location.hash = '#/part-new');
  run();
}

function partForm(p = {}) {
  const sel = p.models || [];
  return `<div class="grid">
    <div style="grid-column:1/-1"><label>שם החלק *</label><input name="name" required maxlength="150" value="${esc(p.name)}"></div>
    <div><label>מק״ט (קוד חלק)</label><input name="part_number" dir="ltr" maxlength="60" value="${esc(p.part_number)}"></div>
    <div><label>קוד דגם</label><input name="model_text" maxlength="100" value="${esc(p.model_text)}"></div>
    <div><label>מיקום</label><input name="location" maxlength="100" value="${esc(p.location)}"></div>
    <div><label>כמות במלאי</label><input type="number" name="quantity" min="0" step="1" inputmode="numeric" value="${p.quantity ?? 0}"></div>
  </div>
  <label style="margin-top:12px">שייך לדגמים (אפשר לסמן כמה)</label>
  <div class="checks">${modelsCache.map(m => `<label class="chk"><input type="checkbox" name="models" value="${esc(m)}" ${sel.includes(m) ? 'checked' : ''}> ${esc(m)}</label>`).join('')}</div>
  <label style="margin-top:12px">הערות</label><textarea name="description">${esc(p.description)}</textarea>`;
}
const partBody = form => { const fd = new FormData(form), b = {}; for (const [k, v] of fd) { if (k === 'models') (b.models ||= []).push(v); else b[k] = v; } b.models ||= []; return b; };

async function partNewView() {
  if (!can('parts_edit')) { location.hash = '#/parts'; return; }
  try { await loadModels(); } catch {}
  $app.innerHTML = layout('part-new', `<div class="card"><div id="msg"></div>
    <form id="f">${partForm({})}<label style="margin-top:14px">תמונות (לא חובה)</label>${photoPickerHtml()}
      <button class="save" style="margin-top:14px">שמירה</button></form></div>`);
  bindNav();
  const picker = initPhotoPicker(document.getElementById('f'));
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    const form = e.target, btn = form.querySelector('button.save'), files = picker.files();
    btn.disabled = true; btn.textContent = 'שומר…';
    let r;
    try { r = await api('/api/parts', { method: 'POST', body: partBody(form) }); }
    catch (err) { showErr(document.getElementById('msg'), err); btn.disabled = false; btn.textContent = 'שמירה'; return; }
    if (files.length) {
      try { await uploadPhotos(r.id, files, 'parts'); }
      catch (err) { alert('החלק נשמר, אך העלאת התמונות נכשלה: ' + err.message + '\nאפשר להעלות אותן שוב בכרטיס החלק.'); }
    }
    location.hash = '#/part/' + r.id;
  };
}

async function partView(id) {
  if (!can('parts_view')) { location.hash = '#/search'; return; }
  $app.innerHTML = layout('parts', '<div class="card">טוען…</div>', 'כרטיס חלק'); bindNav();
  let p;
  try { [p] = await Promise.all([api('/api/parts/' + id), loadModels()]); } catch (e) { $app.querySelector('main').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const canEdit = can('parts_edit');
  $app.innerHTML = layout('parts', `
    <p style="margin:0 0 8px"><a href="#/parts" class="muted">→ חזרה למלאי חלפים</a></p>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">${esc(p.name)}</h2><span class="badge ${p.quantity === 0 ? 's-assembled_faulty' : ''}">כמות: ${p.quantity}</span></div>
      <div class="muted" style="margin-top:6px">נוצר ע"י <b>${esc(p.created_by_name)}</b> · ${fmtTs(p.created_at)} &nbsp;|&nbsp; עודכן לאחרונה ע"י <b>${esc(p.updated_by_name)}</b> · ${fmtTs(p.updated_at)}</div>
      ${me.role === 'admin' ? '<button class="danger small" id="pdel" style="margin-top:8px">מחיקת חלק</button>' : ''}</div>
    <div class="card"><h3>פרטי החלק</h3><div id="msg"></div><form id="f"><fieldset class="plain" ${canEdit ? '' : 'disabled'}>${partForm(p)}</fieldset>
      ${canEdit ? '<button style="margin-top:14px">שמירת שינויים</button>' : '<p class="muted" style="margin:10px 0 0">צפייה בלבד: אין לך הרשאה לערוך</p>'}</form></div>
    <div class="card"><h3>תמונות (${p.photos.length})</h3>
      <div class="photos">${p.photos.map(ph => `<figure><img src="/api/part-photos/${ph.id}/file" data-full="/api/part-photos/${ph.id}/file" alt="">
        <figcaption>${esc(ph.uploaded_by_name)} · ${fmtTs(ph.uploaded_at)}</figcaption>${canEdit ? `<button class="danger small" data-photo="${ph.id}">✕</button>` : ''}</figure>`).join('')}</div>
      ${canEdit ? `<form id="ppf" style="margin-top:10px">${photoPickerHtml()}<button class="save" id="ppSave" style="margin-top:10px" disabled>העלאה</button></form>` : ''}</div>
    <div class="card"><h3>היסטוריית שינויים</h3><div class="hist-wrap"><ul class="history">
      ${p.history.map(h => `<li><b>${esc(h.user_name)}</b> ${describeChange(h).replace('את הרכב', 'את החלק')}<div class="muted">${fmtTs(h.at)}</div></li>`).join('')}</ul></div></div>
    <dialog id="dlg"><img id="big" alt=""></dialog>`, 'כרטיס חלק');
  bindNav();
  const reload = () => partView(id);
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault(); if (!canEdit) return;
    try { await api('/api/parts/' + id, { method: 'PATCH', body: partBody(e.target) }); reload(); }
    catch (err) { showErr(document.getElementById('msg'), err); window.scrollTo(0, 0); }
  };
  const pdel = document.getElementById('pdel');
  if (pdel) pdel.onclick = async () => {
    if (!confirm(`למחוק לצמיתות את החלק "${p.name}"?\n\nיימחקו גם התמונות וההיסטוריה שלו, ואי אפשר לשחזר.`)) return;
    try { await api('/api/parts/' + id, { method: 'DELETE' }); location.hash = '#/parts'; toast('החלק נמחק'); } catch (err) { alert(err.message); }
  };
  const ppSave = document.getElementById('ppSave');
  const ppPicker = ppSave && initPhotoPicker(document.getElementById('ppf'), n => { ppSave.disabled = !n; ppSave.textContent = n ? `העלאה (${n})` : 'העלאה'; });
  if (ppSave) document.getElementById('ppf').onsubmit = async e => {
    e.preventDefault(); ppSave.disabled = true; ppSave.textContent = 'מעלה…';
    try { await uploadPhotos(id, ppPicker.files(), 'parts'); reload(); } catch (err) { alert(err.message); ppSave.disabled = false; ppSave.textContent = 'העלאה'; }
  };
  document.querySelectorAll('[data-photo]').forEach(b => b.onclick = async () => {
    if (!confirm('להסיר את התמונה?')) return;
    try { await api('/api/part-photos/' + b.dataset.photo, { method: 'DELETE' }); reload(); } catch (err) { alert(err.message); }
  });
  const dlg = document.getElementById('dlg');
  document.querySelectorAll('[data-full]').forEach(img => img.onclick = () => { document.getElementById('big').src = img.dataset.full; dlg.showModal(); });
  dlg.onclick = () => dlg.close();
}

// ---------- דגמים (מנהל) ----------
async function modelsView() {
  if (me.role !== 'admin') { location.hash = '#/search'; return; }
  await loadModels();
  $app.innerHTML = layout('models', `<div class="card"><h2>רשימת דגמים</h2><div id="msg"></div>
    <p class="muted">הרכבים נבחרים מהרשימה הזו בלבד. רק מנהל יכול להוסיף דגמים.</p>
    <ul>${modelsCache.map(m => `<li>${esc(m)}</li>`).join('')}</ul>
    <form id="mf" class="row" style="margin-top:12px"><div style="flex:1;min-width:220px"><label>דגם חדש</label><input name="name" required maxlength="50"></div><button>הוספה</button></form></div>`);
  bindNav();
  document.getElementById('mf').onsubmit = async e => {
    e.preventDefault();
    try { await api('/api/models', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); modelsView(); }
    catch (err) { showErr(document.getElementById('msg'), err); }
  };
}

// ---------- משתמשים ----------
async function usersView() {
  if (me.role !== 'admin') { location.hash = '#/search'; return; }
  $app.innerHTML = layout('users', '<div class="card">טוען…</div>'); bindNav();
  const users = await api('/api/users');
  $app.innerHTML = layout('users', `
    <div class="card"><div id="msg"></div>
      <table><thead><tr><th>שם</th><th>הרשאות</th><th>סטטוס</th><th></th></tr></thead><tbody>
      ${users.map(u => `<tr><td>${esc(u.name)}<div class="muted" dir="ltr" style="text-align:right">${esc(u.email)}</div></td>
        <td>${esc(permSummary(u))}</td><td>${u.active ? 'פעיל' : '<span class="warn">מושבת</span>'}</td>
        <td><button class="sec small" data-edit="${u.id}">עריכה</button></td></tr>`).join('')}</tbody></table></div>
    <div class="card"><h3>הוספת משתמש</h3>
      <p class="muted">האימייל חייב להיות זהה לחשבון הגוגל של המשתמש כדי שיוכל להתחבר עם Google. ללא סיסמה: כניסה עם גוגל בלבד.</p>
      <form id="nf"><div class="grid"><div><label>שם</label><input name="name" required></div><div><label>אימייל</label><input type="email" name="email" required dir="ltr"></div>
        <div><label>סיסמה (לא חובה, 8+ תווים)</label><input type="password" name="password" autocomplete="new-password"></div>
        <div><label>תפקיד</label><select name="role"><option value="user">משתמש</option><option value="admin">מנהל מערכת</option></select></div></div>
        <div class="permbox" style="margin-top:10px"><label>הרשאות</label>${permsHtml(PERM_PRESETS['עורך'])}</div>
        <button style="margin-top:12px">הוספה</button></form></div>
    <dialog id="ud" class="wide"><form id="uf" method="dialog"></form></dialog>`);
  bindNav();
  const nf = document.getElementById('nf'); bindPerms(nf);
  nf.onsubmit = async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(nf)); delete body.perm; body.permissions = pickedPerms(nf);
    try { await api('/api/users', { method: 'POST', body }); usersView(); } catch (err) { alert(err.message); }
  };
  const dlg = document.getElementById('ud'), uf = document.getElementById('uf');
  document.querySelectorAll('[data-edit]').forEach(btn => btn.onclick = () => {
    const u = users.find(x => x.id === Number(btn.dataset.edit)), self = u.id === me.id;
    uf.innerHTML = `<h3>עריכת משתמש</h3><div id="umsg"></div>
      <div class="grid"><div><label>שם</label><input name="name" value="${esc(u.name)}" required></div>
        <div><label>אימייל</label><input type="email" name="email" value="${esc(u.email)}" dir="ltr" required></div>
        <div><label>תפקיד</label><select name="role" ${self ? 'disabled' : ''}><option value="user" ${u.role === 'user' ? 'selected' : ''}>משתמש</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>מנהל מערכת</option></select></div>
        <div><label>סיסמה חדשה (ריק = ללא שינוי)</label><input type="password" name="password" autocomplete="new-password"></div></div>
      <label class="chk" style="margin-top:10px"><input type="checkbox" name="active" ${u.active ? 'checked' : ''} ${self ? 'disabled' : ''}> משתמש פעיל</label>
      <div class="permbox" style="margin-top:10px"><label>הרשאות ${u.role === 'admin' ? '(מנהל מערכת מורשה לכל דבר)' : ''}</label>${permsHtml(u.permissions)}</div>
      <div class="row" style="margin-top:14px"><button>שמירה</button><button type="button" class="sec" id="ucancel">ביטול</button></div>`;
    bindPerms(uf);
    uf.querySelector('#ucancel').onclick = () => dlg.close();
    uf.onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(uf);
      const body = { name: fd.get('name'), email: fd.get('email'), permissions: pickedPerms(uf) };
      if (!self) { body.role = fd.get('role'); body.active = uf.querySelector('[name=active]').checked; }
      if (fd.get('password')) body.password = fd.get('password');
      try { await api('/api/users/' + u.id, { method: 'PATCH', body }); dlg.close(); usersView(); }
      catch (err) { showErr(uf.querySelector('#umsg'), err); }
    };
    dlg.showModal();
  });
}

// ---------- ניווט ----------
async function render() {
  if (!me) return loginView();
  const [, route, arg] = location.hash.split('/');
  if (route === 'new') return newView();
  if (route === 'vehicle' && arg) return vehicleView(arg);
  if (route === 'users') return usersView();
  if (route === 'models') return modelsView();
  if (route === 'parts') return partsView();
  if (route === 'part-new') return partNewView();
  if (route === 'part' && arg) return partView(arg);
  if (route === 'summary') return summaryView();
  if (route === 'import') return importView();
  return searchView();
}
window.addEventListener('hashchange', render);
(async () => {
  config = await fetch('/api/config').then(r => r.json());
  try { me = await api('/api/me'); } catch { me = null; }
  checkUpdates().catch(() => {});
  render();
})();
