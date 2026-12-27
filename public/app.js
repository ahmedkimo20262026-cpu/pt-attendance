'use strict';
/* ==========================================================================
   نظام متابعة الحضور — واجهة المستخدم
   ========================================================================== */

const root = document.getElementById('root');
const toastEl = document.getElementById('toast');
let toastTimer = null;

/* ---------------------------------------------------------------- helpers */
function toast(msg, kind) {
  toastEl.textContent = msg;
  toastEl.className = 'show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.className = ''; }, 2600);
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* نصوص تُترجم وقت تحميل الصفحة — نُعيد بنائها عند تغيير اللغة (rebuildTranslatedTexts) */
let AR_DAYS = [T('الأحد'), T('الاثنين'), T('الثلاثاء'), T('الأربعاء'), T('الخميس'), T('الجمعة'), T('السبت')];
let AR_MONTHS = [T('يناير'), T('فبراير'), T('مارس'), T('أبريل'), T('مايو'), T('يونيو'),
  T('يوليو'), T('أغسطس'), T('سبتمبر'), T('أكتوبر'), T('نوفمبر'), T('ديسمبر')];
let FLOOR_TASKS = [T('تكيفات'), T('إضاءة'), T('ستاير'), T('نظافة'), T('أرضيات'), T('مرايات'), T('أجهزة'), T('البار'), T('خشب'), T('زرع'), T('الضامبل'), T('الاكسسوارات')];
let FLOOR_STATUSES = [
  { id: 'good', label: T('سليم / تم') },
  { id: 'cleaning', label: T('يحتاج نظافة') },
  { id: 'maintenance', label: T('يحتاج صيانة') },
];

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
function nowHM() { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function ymOf(iso) { return iso ? iso.slice(0, 7) : ''; }

function parseISO(iso) {
  const p = String(iso).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = parseISO(iso);
  if (isNaN(d)) return esc(iso);
  return AR_DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + AR_MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}
function fmtShort(iso) {
  if (!iso) return '—';
  const d = parseISO(iso);
  if (isNaN(d)) return esc(iso);
  return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear();
}
function fmtDayMonth(iso) {
  const d = parseISO(iso);
  if (isNaN(d)) return esc(iso);
  return d.getDate() + ' ' + AR_MONTHS[d.getMonth()];
}
function dateValue(value) {
  return `<span class="date-value">${value}</span>`;
}
function monthTitle(ym) {
  const p = ym.split('-');
  return AR_MONTHS[Number(p[1]) - 1] + ' ' + p[0];
}
function blankFloorItems() {
  return FLOOR_TASKS.map((task) => ({ task, status: '', note: '' }));
}
function shiftMonth(ym, delta) {
  const p = ym.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1 + delta, 1);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1);
}
function cur() { return T((S.state && S.state.settings && S.state.settings.currency) || 'ج.م'); }
function money(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US') + ' ' + cur();
}
function roleLabel(r) {
  return r === 'manager' ? T('مدير') : r === 'coach' ? T('كابتن') : r === 'reception' ? T('ريسيبشن') : r;
}

/* ------------------------------------------------------------------ state */
const S = {
  token: localStorage.getItem('pt_token') || localStorage.getItem('pt-token') || '',
  me: null,
  state: null,
  users: [],
  publicClients: [],
  pendingClientId: new URLSearchParams(location.search).get('client') || '',
  publicClient: null,
  view: 'home',
  params: {},
  side: 'coach',
  date: todayStr(),
  q: '',
  capFilter: 'all',
  statusFilter: 'all',
  groupFilter: 'all',
  calMonth: ymOf(todayStr()),
  mtab: 'captains',
  activityRole: 'all',
  logRole: 'all',
  logUser: 'all',
  logType: 'all',
  logLimit: 50,
  floorReports: [],
  floorLoading: false,
  floorError: '',
  floorForm: { date: todayStr(), shiftStart: '', shiftEnd: '', items: blankFloorItems(), photo: '' },
  floorDirty: false,
  floorFilters: { scope: 'month', month: ymOf(todayStr()), date: '', search: '', captainId: 'all', shift: 'all' },
  cmpFrom: '',
  cmpTo: '',
  cmpCap: 'all',
  cmpStatus: 'all',
  dashMonth: ymOf(todayStr()),
  plansClientId: '',
  plansCaptainId: '',
  rotationPick: 'all',
  analysisCap: 'all',
  analysisFrom: todayStr().slice(0, 4) + '-01-01',
  analysisTo: todayStr().slice(0, 4) + '-12-31',
  loginRole: 'coach',
  loginName: '',
  lastSync: '',
};

let clientSearchTimer = null;
let floorSearchTimer = null;

/* -------------------------------------------------------------------- api */
async function api(op, data, opts) {
  const fromQueue = !!(opts && opts._fromQueue);
  try {
    const r = await fetch('/api/op', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
      body: JSON.stringify({ op, data: data || {} }),
    });
    let j = {};
    try { j = await r.json(); } catch (e) { /* ignore */ }
    if (r.status === 401) {
      const err = new Error(T(j.error || 'انتهت الجلسة'));
      err.status = 401;
      if (!fromQueue) doLogout(true);
      throw err;
    }
    if (!r.ok || j.error) { const err = new Error(T(j.error || 'حدث خطأ')); err.status = r.status; throw err; }
    return j;
  } catch (e) {
    if (!fromQueue && isNetworkError(e) && S.token && shouldQueueOffline(op)) {
      enqueueOfflineOp(op, data);
      applyOpLocally(op, data);
      S.offline = true;
      renderSyncBadge();
      toast(T('لا يوجد اتصال — تم حفظ التعديل وسيتم رفعه تلقائيًا'), 'warn');
      return { ok: true, queued: true, offline: true };
    }
    throw e;
  }
}

/* ============================================================ أوفلاين + مزامنة */
const OFFLINE_STATE_KEY = 'pt_state_cache_v1';
const OFFLINE_QUEUE_KEY = 'pt_offline_queue_v1';
S.offline = !navigator.onLine;
S.pendingSync = 0;

function readOfflineQueue() {
  try { const q = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]'); return Array.isArray(q) ? q : []; }
  catch (e) { return []; }
}
function writeOfflineQueue(q) {
  try { localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(q || [])); } catch (e) { /* ignore */ }
  S.pendingSync = (q || []).length;
  renderSyncBadge();
}
const OFFLINE_READ_OPS = new Set(['floorReport.list']);

function shouldQueueOffline(op) {
  if (!op) return false;
  if (OFFLINE_READ_OPS.has(op)) return false;
  if (String(op).endsWith('.list')) return false;
  return true;
}

function enqueueOfflineOp(op, data) {
  const q = readOfflineQueue();
  q.push({ op: op, data: data || {}, ts: Date.now() });
  writeOfflineQueue(q);
}

function applyOpLocally(op, data) {
  // تحديث تفاؤلي بسيط حتى يرى المستخدم التعديل فورًا وهو أوفلاين
  try {
    if (!S.state) return;
    const d = data || {};
    if (op === 'attendance.set') {
      const c = (S.state.clients || []).find((x) => x.id === d.clientId);
      if (!c) return;
      const field = d.side === 'reception' ? 'attRec' : 'attCoach';
      const arr = Array.isArray(c[field]) ? c[field].slice() : [];
      const idx = arr.indexOf(d.date);
      if (d.present) { if (idx < 0 && d.date) arr.push(d.date); }
      else { if (idx >= 0) arr.splice(idx, 1); }
      arr.sort();
      c[field] = arr;
      saveStateCache();
      return;
    }
    if (op === 'attendance.bulk') {
      const ids = new Set(d.clientIds || []);
      const field = d.side === 'reception' ? 'attRec' : 'attCoach';
      (S.state.clients || []).forEach((c) => {
        if (!ids.has(c.id)) return;
        const arr = Array.isArray(c[field]) ? c[field].slice() : [];
        const idx = arr.indexOf(d.date);
        if (d.present) { if (idx < 0 && d.date) arr.push(d.date); }
        else { if (idx >= 0) arr.splice(idx, 1); }
        arr.sort();
        c[field] = arr;
      });
      saveStateCache();
      return;
    }
  } catch (e) { /* ignore */ }
}

let stateCacheTimer = null;
function flushStateCache() {
  if (stateCacheTimer) { clearTimeout(stateCacheTimer); stateCacheTimer = null; }
  try {
    if (S.state) localStorage.setItem(OFFLINE_STATE_KEY, JSON.stringify({ state: S.state, me: S.me, savedAt: Date.now() }));
  } catch (e) { /* quota/ignore */ }
}
function saveStateCache() {
  // تأجيل الكتابة على localStorage حتى لا تعطّل الواجهة على الموبايل
  if (stateCacheTimer) clearTimeout(stateCacheTimer);
  stateCacheTimer = setTimeout(flushStateCache, 150);
}
function loadStateCache() {
  try {
    const raw = localStorage.getItem(OFFLINE_STATE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j || !j.state) return null;
    return j;
  } catch (e) { return null; }
}

function isNetworkError(e) {
  const msg = String((e && e.message) || e || '');
  return !navigator.onLine || (e && e.name === 'TypeError') || (e && e.name === 'AbortError') || /failed to fetch|networkerror|load failed|network request failed|aborted/i.test(msg);
}

async function fetchWithTimeout(url, opts, ms) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const err = new Error('offline');
    err.name = 'OfflineError';
    throw err;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 6000);
  try {
    const r = await fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal }));
    clearTimeout(timer);
    return r;
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

function renderSyncBadge() {
  const n = readOfflineQueue().length;
  S.pendingSync = n;
  const el = document.getElementById('syncPending');
  if (el) {
    el.textContent = n ? (' ⏳' + n) : (S.offline ? ' 📡' : '');
    el.title = n ? T('تعديلات بانتظار الرفع') : '';
  }
  const dot = document.getElementById('syncDot');
  if (dot) dot.className = 'sync-dot' + (S.offline ? ' offline' : '');
  const bar = document.getElementById('offlineBar');
  if (bar) {
    const show = S.offline || n > 0;
    bar.style.display = show ? 'flex' : 'none';
    bar.innerHTML = show
      ? `<span>${S.offline ? '📡 ' + esc(T('وضع أوفلاين — يتم عرض آخر بيانات محفوظة')) : '⏳ ' + esc(T('تعديلات بانتظار الرفع'))}</span>${n ? `<span class="offline-count">${n}</span>` : ''}`
      : '';
  }
}

let _flushing = false;
async function flushOfflineQueue() {
  if (_flushing || !navigator.onLine || !S.token) return;
  const q = readOfflineQueue();
  if (!q.length) { renderSyncBadge(); return; }
  _flushing = true;
  renderSyncBadge();
  try {
    while (q.length) {
      const item = q[0];
      try {
        await api(item.op, item.data, { _fromQueue: true });
        q.shift();
        writeOfflineQueue(q);
      } catch (e) {
        if (e && e.status === 401) {
          // الجلسة انتهت — احتفظ بالطابور وسجّل خروج ليعيد الدخول ثم يرفع
          doLogout(true);
          toast(T('انتهت الجلسة — سجّل دخول مرة أخرى لرفع التعديلات المحفوظة'), 'err');
          return;
        }
        if (isNetworkError(e)) { break; } // لسه أوفلاين/ضعيف
        // خطأ من السيرفر (تعارض/صلاحية): نحذف العنصر المرفوض ونكمل الباقي حتى لا يعلق الطابور
        console.warn('offline sync drop', item.op, e);
        q.shift();
        writeOfflineQueue(q);
        toast(T('فشل رفع أحد التعديلات المحفوظة (تم تجاوزه): ') + item.op, 'err');
      }
    }
  } finally {
    _flushing = false;
    renderSyncBadge();
    if (readOfflineQueue().length === 0 && navigator.onLine && S.token) {
      try { await loadState(); render(); toast(T('تم رفع التعديلات المحفوظة'), 'ok'); } catch (e) { /* ignore */ }
    }
  }
}

async function loadState() {
  try {
    const r = await fetchWithTimeout('/api/state', { headers: { Authorization: 'Bearer ' + S.token } }, 6000);
    if (r.status === 401) { const e = new Error('session'); e.status = 401; throw e; }
    if (!r.ok) throw new Error('bad session');
    S.state = await r.json();
    S.me = S.state.me;
    S.lastSync = nowHM();
    S.offline = false;
    saveStateCache();
  } catch (e) {
    if (isNetworkError(e)) {
      const cached = loadStateCache();
      if (cached && cached.state) {
        if (!S.state) { S.state = cached.state; S.me = cached.me || cached.state.me; }
        S.offline = true;
        S.lastSync = S.lastSync || '--:--';
        renderSyncBadge();
        return; // استخدم البيانات الموجودة/المحفوظة بدون رمي خطأ
      }
      S.offline = true;
      renderSyncBadge();
    }
    throw e;
  }
}

async function loadFloorScreen() {
  if (!S.state || (S.me.role !== 'manager' && S.me.role !== 'coach')) return;
  S.floorLoading = true;
  S.floorError = '';
  if (S.view === 'floor') render();
  try {
    const filters = S.me.role === 'manager'
      ? S.floorFilters
      : { scope: 'all', date: S.floorForm.date };
    const result = await api('floorReport.list', filters);
    S.floorReports = result.reports || [];
    if (S.me.role === 'manager' && S.floorFilters.shift !== 'all' &&
        !S.floorReports.some((report) => report.shiftStart + '|' + report.shiftEnd === S.floorFilters.shift)) {
      S.floorFilters.shift = 'all';
    }
    if (S.me.role === 'coach' && !S.floorDirty) {
      const report = S.floorReports.find((item) =>
        item.date === S.floorForm.date &&
        item.shiftStart === S.floorForm.shiftStart &&
        item.shiftEnd === S.floorForm.shiftEnd
      );
      S.floorForm.items = report ? report.items.map((item) => ({ ...item })) : blankFloorItems();
      S.floorForm.photo = report ? (report.photo || '') : '';
    }
  } catch (e) {
    S.floorError = T(e.message || 'تعذر تحميل تقارير الفحص');
    if (S.view === 'floor') toast(S.floorError, 'err');
  } finally {
    S.floorLoading = false;
    if (S.view === 'floor' && !(S.me.role === 'coach' && S.floorDirty)) render();
  }
}

async function refresh(silent) {
  try {
    const prev = S.state ? S.state.version : 0;
    await loadState();
    if (S.view === 'floor') {
      await loadFloorScreen();
      return;
    }
    if (!silent || S.state.version !== prev || S.offline) render();
  } catch (e) {
    if (!silent && !isNetworkError(e)) toast(T(e.message), 'err');
    if (!silent && isNetworkError(e)) { S.offline = true; render(); }
  }
}

/* ------------------------------------- مزامنة فورية: SSE + فحص احتياطي */
let sse = null;

function connectSSE() {
  if (sse || !S.token) return;
  try {
    sse = new EventSource('/api/events?token=' + encodeURIComponent(S.token));
    sse.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (S.state && msg.version && msg.version !== S.state.version) syncFromServer(msg.version);
      } catch (e) { /* ignore */ }
    };
    sse.onerror = () => { /* يعيد الاتصال تلقائيًا — والفحص الدوري بديل احتياطي */ };
  } catch (e) { sse = null; }
}

function disconnectSSE() {
  if (sse) { try { sse.close(); } catch (e) { /* ignore */ } sse = null; }
}

async function syncFromServer(knownVersion) {
  if (!S.token || !S.state) return;
  if (document.hidden) return; // لا نحدّث في الخلفية (بطارية وبيانات الموبايل)
  if (document.querySelector('.modal-back')) return;
  try {
    const headers = { Authorization: 'Bearer ' + S.token };
    let version = knownVersion;
    if (typeof version !== 'number') {
      const versionResponse = await fetch('/api/version', { headers });
      if (!versionResponse.ok) return;
      version = (await versionResponse.json()).version;
    }
    if (version !== S.state.version) {
      const stateResponse = await fetch('/api/state', { headers });
      if (!stateResponse.ok) return;
      const fresh = await stateResponse.json();
      if (fresh.version !== S.state.version) {
        S.state = fresh;
        S.me = fresh.me;
        S.lastSync = nowHM();
        if (S.view === 'floor') {
          await loadFloorScreen();
          return;
        }
        if (!typingInField() && !document.querySelector('.modal-back')) render();
      }
    }
    S.lastSync = nowHM();
    const el = document.getElementById('syncTxt');
    if (el) el.textContent = S.lastSync;
  } catch (e) { /* offline */ }
}

async function loadUsers() {
  try {
    const r = await fetchWithTimeout('/api/users', {}, 6000);
    if (!r.ok) throw new Error(T('تعذر تحميل حسابات الدخول'));
    const users = await r.json();
    if (!Array.isArray(users)) throw new Error(T('استجابة حسابات الدخول غير صالحة'));
    S.users = users;
    try { localStorage.setItem('pt_users_cache', JSON.stringify(users)); } catch (e) {}
  } catch (e) {
    try {
      const cached = JSON.parse(localStorage.getItem('pt_users_cache') || 'null');
      if (Array.isArray(cached) && cached.length) { S.users = cached; return; }
    } catch (e2) {}
    throw e;
  }
}

async function loadPublicClients() {
  try {
    const r = await fetchWithTimeout('/api/public/clients', {}, 6000);
    if (r.ok) {
      S.publicClients = await r.json();
      try { localStorage.setItem('pt_pubclients_cache', JSON.stringify(S.publicClients)); } catch (e) {}
    }
  } catch (e) {
    try {
      const cached = JSON.parse(localStorage.getItem('pt_pubclients_cache') || 'null');
      if (Array.isArray(cached)) S.publicClients = cached;
    } catch (e2) {}
  }
}

async function download(url, filename) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + S.token } });
  if (!r.ok) { toast(T('فشل التحميل'), 'err'); return; }
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}

function appPublicUrl() {
  return location.origin + '/';
}

function clientPublicUrl(clientId) {
  return location.origin + '/?client=' + encodeURIComponent(clientId);
}

function openPendingClient() {
  if (!S.pendingClientId) return false;
  const id = S.pendingClientId;
  const c = clients().find((x) => x.id === id);
  if (!c) {
    S.pendingClientId = '';
    toast(T('العميل غير موجود أو خارج نطاق حسابك'), 'err');
    return false;
  }
  S.pendingClientId = '';
  S.view = 'client';
  S.params = { id };
  const url = new URL(location.href);
  url.searchParams.delete('client');
  history.replaceState({}, '', url.pathname + url.search + url.hash);
  return true;
}

function qrImageUrl(url, size) {
  return 'https://api.qrserver.com/v1/create-qr-code/?size=' + (size || 260) +
    'x' + (size || 260) + '&format=png&data=' + encodeURIComponent(url);
}

function openAppQrModal() {
  const url = appPublicUrl();
  const qr = qrImageUrl(url, 300);
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal" style="text-align:center">
      <h3>${T("باركود فتح التطبيق")}</h3>
      <img src="${qr}" alt="${T("باركود التطبيق")}" style="width:min(300px,100%);aspect-ratio:1;border:1px solid var(--line);border-radius:12px;background:white">
      <div style="direction:ltr;word-break:break-all;margin:12px 0">${esc(url)}</div>
      <div class="m-actions" style="justify-content:center">
        <a class="btn" href="${qr}" target="_blank" rel="noopener">${T("فتح / تنزيل الباركود")}</a>
        <a class="btn outline" href="${esc(url)}" target="_blank" rel="noopener">${T("فتح التطبيق")}</a>
        <button class="btn ghost" type="button" data-x="cancel">${T("إغلاق")}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  back.querySelector('[data-x="cancel"]').addEventListener('click', () => back.remove());
}

function openClientQrModal(c) {
  if (!c) return;
  const url = clientPublicUrl(c.id);
  const qr = qrImageUrl(url, 300);
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal" style="text-align:center">
      <h3>${T("باركود العميل")} — ${esc(c.name)}</h3>
      <img src="${qr}" alt="${T("باركود العميل")}" style="width:min(300px,100%);aspect-ratio:1;border:1px solid var(--line);border-radius:12px;background:white">
      <div class="note" style="margin:12px 0">${T("مسح الباركود يفتح صفحة عرض النظام الغذائي والتدريبي وجلسات البرايفت للعميل (للاطلاع والمشاهدة فقط")}).</div>
      <div class="m-actions" style="justify-content:center">
        <a class="btn" href="${qr}" target="_blank" rel="noopener">${T("فتح / تنزيل الباركود")}</a>
        <button class="btn ghost" type="button" data-x="cancel">${T("إغلاق")}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  back.querySelector('[data-x="cancel"]').addEventListener('click', () => back.remove());
}

function normalizeWhatsAppPhone(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = '20' + digits.slice(1);
  else if (digits.length === 10 && digits.startsWith('1')) digits = '20' + digits;
  return digits;
}

function clientShareMessage(c) {
  return `${T("أهلاً")} ${c.name} 👋\n${T("دي خطتك الغذائية والتدريبية وجلسات البرايفت الخاصة بيك للاطلاع والمشاهدة فقط")}:\n${clientPublicUrl(c.id)}`;
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

function openSendClientModal(c) {
  if (!c) return;
  const url = clientPublicUrl(c.id);
  const message = clientShareMessage(c);
  const waPhone = normalizeWhatsAppPhone(c.phone);
  const waUrl = 'https://wa.me/' + (waPhone ? waPhone : '') + '?text=' + encodeURIComponent(message);
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal">
      <h3>${T("إرسال النظام وجلسات البرايفت")} — ${esc(c.name)}</h3>
      <div class="note" style="margin-bottom:10px">${T("هيتم إرسال رابط صفحة للعميل للاطلاع والمشاهدة فقط، بدون أي صلاحية تعديل")}.</div>
      ${c.phone
        ? `<div class="kv"><span class="k">${T("هاتف العميل")}</span><span class="v" dir="ltr">${esc(c.phone)}</span></div>`
        : `<div class="note" style="margin-bottom:10px">${T("رقم الهاتف غير مسجل؛ يمكنك نسخ الرابط أو الرسالة وإرسالها يدويًا")}.</div>`}
      <div class="field" style="margin-top:10px">
        <label for="sendClientMessage">${T("نص الرسالة")}</label>
        <textarea id="sendClientMessage" readonly rows="4" style="min-height:110px">${esc(message)}</textarea>
      </div>
      <div class="field">
        <label for="sendClientUrl">${T("رابط الصفحة")}</label>
        <input id="sendClientUrl" readonly value="${esc(url)}" style="direction:ltr">
      </div>
      <div class="m-actions" style="flex-wrap:wrap">
        <a class="btn" id="sendClientWhatsApp" href="${esc(waUrl)}" target="_blank" rel="noopener">${T("إرسال على واتساب")}</a>
        <button class="btn outline" type="button" id="sendClientCopyMessage">${T("نسخ الرسالة")}</button>
        <button class="btn outline" type="button" id="sendClientCopyUrl">${T("نسخ الرابط")}</button>
        <a class="btn outline" href="${esc(url)}" target="_blank" rel="noopener">${T("معاينة الصفحة")}</a>
        <button class="btn ghost" type="button" data-x="cancel">${T("إغلاق")}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelector('[data-x="cancel"]').addEventListener('click', close);
  back.querySelector('#sendClientCopyMessage').addEventListener('click', async () => {
    const ok = await copyToClipboard(message);
    toast(ok ? T('تم نسخ الرسالة') : T('تعذر نسخ الرسالة'), ok ? 'ok' : 'err');
  });
  back.querySelector('#sendClientCopyUrl').addEventListener('click', async () => {
    const ok = await copyToClipboard(url);
    toast(ok ? T('تم نسخ الرابط') : T('تعذر نسخ الرابط'), ok ? 'ok' : 'err');
  });
}

function publicPlanHtml(nt) {
  if (!nt || typeof nt !== 'object') {
    return `<div class="card"><div class="card-title">${T("النظام الغذائي والتدريبي")}</div><div class="note">${T("لم يقم الكابتن بإضافة نظام غذائي أو تدريبي بعد")}.</div></div>`;
  }
  const updated = nt.updatedAt ? `${T("آخر تحديث")}: ${localDateTime(nt.updatedAt)}` : '';
  const macros = [
    nt.calories ? `${T("السعرات")}: ${esc(nt.calories)}` : '',
    nt.protein ? `${T("البروتين")}: ${esc(nt.protein)}` : '',
    nt.carbs ? `${T("الكربوهيدرات")}: ${esc(nt.carbs)}` : '',
    nt.fats ? `${T("الدهون")}: ${esc(nt.fats)}` : '',
  ].filter(Boolean);
  return `
    <div class="card client-plan-card">
      <div class="card-title">${T("النظام الغذائي والتدريبي")}</div>
      <div class="row-sub" style="margin-bottom:10px">
        ${nt.nutritionDate ? `${T("تاريخ النظام")}: ${esc(nt.nutritionDate)}` : ''}
        ${nt.nutritionDate && updated ? ' · ' : ''}${updated}
      </div>
      <div class="plans-grid">
        <section class="plan-box nutrition">
          <div class="plan-box-head"><span class="plan-ico">🥗</span><h3>${T("النظام الغذائي")}</h3></div>
          ${macros.length ? `<div class="plan-badges">${macros.map((b) => `<span class="badge gray">${b}</span>`).join('')}</div>` : ''}
          ${mealsReadHtml(nt)}
          ${nt.captainNotes ? `<div class="plan-content">${esc(nt.captainNotes)}</div>` : ''}
        </section>
        <section class="plan-box training">
          <div class="plan-box-head"><span class="plan-ico">🏋️</span><h3>${T("النظام التدريبي")}</h3></div>
          ${trainingReadHtml(nt)}
        </section>
      </div>
      ${planResultsReadHtml(nt)}
    </div>`;
}

function renderPublicClient() {
  const c = S.publicClient;
  if (!c) {
    root.innerHTML = `<div class="login-wrap"><div class="login-card"><div class="empty"><div class="big">😕</div>${T("العميل غير موجود")}</div></div></div>`;
    return;
  }
  const progress = c.sessions ? Math.min(100, Math.round((c.attended / c.sessions) * 100)) : 0;
  const attDates = Array.isArray(c.attDates) ? c.attDates : [];
  const attendanceHtml = attDates.length
    ? `<div class="chips">${attDates.map((d) => `<span class="chip">${dateValue(fmtShort(d))}</span>`).join('')}</div>`
    : `<div class="note">${T("لا يوجد حضور مسجل حتى الآن")}.</div>`;
  root.innerHTML = `
    <div class="login-wrap">
      <div class="login-card" style="max-width:760px;text-align:start">
        <div style="text-align:center">
          <div class="brand-mark"><img src="/brand-160.jpg" alt="CrossFit Oxygen" width="160" height="160"></div>
          <h1>${esc(c.name)}</h1>
          <div class="sub">${esc(c.captainName || '—')} · ${T("كود")} ${esc(c.code || '—')}</div>
        </div>
        <div class="stats" style="grid-template-columns:repeat(3,1fr)">
          <div class="stat"><div class="n">${c.sessions || 0}</div><div class="l">${T("جلسات البرايفت")}</div></div>
          <div class="stat blue"><div class="n">${c.attended || 0}</div><div class="l">${T("عدد الحضور")}</div></div>
          <div class="stat ${c.remaining > 0 ? 'red' : ''}"><div class="n">${c.remaining || 0}</div><div class="l">${T("المتبقي")}</div></div>
        </div>
        <div class="card">
          <div class="card-title">${T("بيانات الاشتراك")}</div>
          <div class="kv"><span class="k">${T("الكابتن")}</span><span class="v">${esc(c.captainName || '—')}</span></div>
          <div class="kv"><span class="k">${T("الكود / الرقم")}</span><span class="v">${esc(c.code || '—')}</span></div>
          <div class="kv"><span class="k">${T("تاريخ الاشتراك")}</span><span class="v">${c.subStart ? dateValue(fmtShort(c.subStart)) : '—'}</span></div>
          <div class="kv"><span class="k">${T("تاريخ الانتهاء")}</span><span class="v">${c.subEnd ? dateValue(fmtShort(c.subEnd)) : '—'}</span></div>
          <div class="kv"><span class="k">${T("الحالة")}</span><span class="v">${c.active ? (c.subEnd && c.subEnd < todayStr() ? T('منتهي') : T('نشط')) : T('ملغي')}</span></div>
          ${c.sessions ? `<div class="bar" style="margin-top:14px"><i class="${c.remaining === 0 ? 'over' : progress > 85 ? 'warn' : ''}" style="width:${progress}%"></i></div>` : ''}
        </div>
        <div class="card">
          <div class="card-title">${T("جلسات البرايفت")}</div>
          <div class="row-sub" style="margin-bottom:10px">${T("إجمالي الجلسات")}: <strong>${c.sessions || 0}</strong> · ${T("الحضور")}: <strong>${c.attended || 0}</strong> · ${T("المتبقي")}: <strong>${c.remaining || 0}</strong></div>
          ${attendanceHtml}
        </div>
        ${publicPlanHtml(c.nutritionTraining)}
        <div class="note" style="text-align:center">${T("هذه الصفحة للاطلاع والمشاهدة فقط ولا يمكن تعديل أي بيانات منها")}.</div>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ login */
function renderLogin() {
  const roles = [
    { id: 'manager', label: T('المديرون') },
    { id: 'coach', label: T('الكباتن') },
    { id: 'reception', label: T('الريسيبشن') },
    { id: 'client', label: T('العملاء') },
  ].filter((r) => S.users.some((u) => u.role === r.id));
  if (!roles.some((r) => r.id === 'client') && S.publicClients.length) {
    roles.push({ id: 'client', label: T('العملاء') });
  }

  if (S.loginRole !== 'client' && !S.users.some((u) => u.role === S.loginRole)) {
    S.loginRole = roles.length ? roles[0].id : 'manager';
  }
  const names = S.loginRole === 'client'
    ? S.publicClients
    : S.users.filter((u) => u.role === S.loginRole);
  if (!names.some((n) => n.name === S.loginName)) S.loginName = names.length ? names[0].name : '';

  root.innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="brand-mark"><img src="/brand-160.jpg" alt="CrossFit Oxygen" width="160" height="160"></div>
        <h1>CROSSFIT OXYGEN C2</h1>
        <div class="sub">${T("سجّل الدخول للمتابعة بين الكباتن والريسيبشن")}</div>

        <div class="role-tabs">
          ${roles.map((r) => `<button data-act="login-role" data-role="${r.id}" class="${r.id === S.loginRole ? 'active' : ''}">${r.label}</button>`).join('')}
        </div>

        <form id="loginForm">
          <div class="field">
            <label>${T("الاسم")}</label>
            <select name="name">
              ${names.map((n) => `<option value="${esc(n.name)}" ${n.name === S.loginName ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>${S.loginRole === 'client' ? T('الكود / الرقم السري') : T('الرقم السري')}</label>
            <input name="pin" type="${S.loginRole === 'client' ? 'password' : 'password'}" inputmode="text" autocomplete="${S.loginRole === 'client' ? 'off' : 'current-password'}" placeholder="${S.loginRole === 'client' ? T('كود العميل') : '••••'}" required>
          </div>
          <button class="btn" type="submit" id="loginBtn">${T("دخول")}</button>
        </form>
        <div class="note" style="margin-top:14px;text-align:center">
          ${T("البيانات محفوظة على خادم المنشأة ومتزامنة بين جميع الأجهزة")}
        </div>
        <div style="margin-top:16px;text-align:center">
          <img src="${qrImageUrl(appPublicUrl(), 150)}" alt="${T("باركود رابط التطبيق")}" style="width:150px;height:150px;border:1px solid var(--line);border-radius:10px;padding:6px;background:white">
          <div class="sub" style="margin:8px 0 0">${T("امسح الباركود لفتح التطبيق على الموبايل")}</div>
        </div>
      </div>
    </div>`;

  const form = document.getElementById('loginForm');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('loginBtn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>';
    try {
      if (S.loginRole === 'client') {
        const r = await fetch('/api/public/client-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: form.elements['name'].value,
            code: form.elements['pin'].value,
          }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(T(j.error || 'بيانات الدخول غير صحيحة'));
        S.publicClient = j;
        S.pendingClientId = '';
        renderPublicClient();
        return;
      }
      const r = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: form.elements['name'].value, pin: form.elements['pin'].value }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(T(j.error || 'خطأ في الدخول'));
      S.token = j.token;
      localStorage.setItem('pt_token', j.token);
      localStorage.setItem('pt-token', j.token);
      await loadState();
      S.view = 'home';
      openPendingClient();
      render();
      connectSSE();
      flushOfflineQueue();
      toast(T('أهلاً ') + j.me.name, 'ok');
    } catch (err) {
      const offline = !navigator.onLine || (err && err.name === 'TypeError') || /failed to fetch|networkerror|load failed/i.test(String(err && err.message || err || ''));
      toast(offline ? T('لا يوجد اتصال بالإنترنت — افتح التطبيق مرة والنت شغال وسجّل دخولك أولاً') : T(err.message), 'err');
      btn.disabled = false;
      btn.textContent = T('دخول');
      form.elements['pin'].value = '';
      form.elements['pin'].focus();
    }
  });
}

async function doLogout(silent) {
  if (!silent && S.token) {
    try {
      await fetch('/api/logout', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + S.token },
      });
    } catch (e) { /* ignore */ }
  }
  S.token = '';
  S.state = null;
  S.me = null;
  disconnectSSE();
  localStorage.removeItem('pt_token');
  localStorage.removeItem('pt-token');
  localStorage.removeItem(OFFLINE_STATE_KEY);
  try { localStorage.removeItem('pt_pubclients_cache'); } catch (e) {}
  if (!silent) writeOfflineQueue([]);
  try {
    await loadUsers();
  } catch (e) {
    if (!isNetworkError(e)) toast(T(e.message || 'تعذر تحديث حسابات الدخول'), 'err');
  }
  render();
}

/* ------------------------------------------------------- derived helpers */
function captains() { return (S.state && S.state.captains) || []; }
function captainName(id) {
  const c = captains().find((x) => x.id === id);
  return c ? c.name : '—';
}
function clients() { return (S.state && S.state.clients) || []; }
function rotationClients() { return (S.state && S.state.rotationClients) || []; }

/* توحيد الاسم للمقارنة: إزالة التشكيل والهمزات والمسافات */
function normClientName(s) {
  return String(s || '')
    .replace(/[\u064B-\u0652\u0670]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىي]/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

/* هل عميل الروتيشن ده اشتراك في قسم العملاء؟ بيرجع بيانات العميل لو موجود */
function rotationSubscribedClient(rc) {
  const n = normClientName(rc && rc.name);
  if (n.length < 3) return null;
  let prefix = null;
  for (const c of clients()) {
    if (c.active === false) continue;
    const cn = normClientName(c.name);
    if (cn.length < 3) continue;
    if (cn === n) return c;
    if (!prefix && (n.startsWith(cn) || cn.startsWith(n))) prefix = c;
  }
  return prefix;
}

/* هل العميل سجّل حضورًا (جدّد) خلال الفترة المحددة؟ */
function clientRenewedInPeriod(c, from, to) {
  if (!c) return false;
  const dates = [].concat(c.attCoach || [], c.attRec || []);
  return dates.some((d) => d && (!from || d >= from) && (!to || d <= to));
}

function mySide() {
  if (S.me.role === 'coach') return 'coach';
  if (S.me.role === 'reception') return 'reception';
  return S.side; // manager chooses
}
function sideField() { return mySide() === 'coach' ? 'attCoach' : 'attRec'; }

function datesOf(c) {
  if (S.me.role === 'manager') return c[sideField()] || [];
  if (S.me.role === 'coach') return c.attCoach || [];
  return c.attRec || [];
}
function coachCount(c) { return (c.attCoach || []).length; }
function recCount(c) { return (c.attRec || []).length; }
function attendedOf(c) {
  if (S.me.role === 'coach') return coachCount(c);
  if (S.me.role === 'reception') return recCount(c);
  return Math.max(coachCount(c), recCount(c));
}
function remainingSessions(c) { return Math.max(0, (c.sessions || 0) - attendedOf(c)); }
function dueOf(c) { return Math.max(0, (Number(c.total) || 0) - (Number(c.paid) || 0)); }
function isExpired(c) { return !!c.subEnd && c.subEnd < todayStr(); }
function hasMarked(c, date) { return datesOf(c).includes(date); }

/* تنبيهات انتهاء الجلسات: العملاء المنتهية والتي تنتهي خلال 7 أيام */
function expiryAlerts() {
  const today = todayStr();
  const out = [];
  for (const c of clients()) {
    if (c.active === false || !c.subEnd) continue;
    const days = Math.round((parseISO(c.subEnd) - parseISO(today)) / 86400000);
    if (days <= 7) out.push({ c, days });
  }
  out.sort((a, b) => a.days - b.days);
  return out;
}

/* شريحة الحالة: بدون أرقام حتى لا نحتاج صيغ الجمع */
function expiryChip(days) {
  if (days < 0) return { cls: 'danger', label: T('منتهي') };
  if (days === 0) return { cls: 'warn', label: T('ينتهي اليوم') };
  if (days === 1) return { cls: 'warn', label: T('ينتهي غدًا') };
  return { cls: 'soon', label: T('ينتهي هذا الأسبوع') };
}

/* --- تصنيف العملاء حسب الحالة --- */
function classifyClient(c) {
  const total = c.sessions || 0;
  const attended = attendedOf(c);
  const expired = isExpired(c);
  const daysToEnd = c.subEnd ? Math.round((parseISO(c.subEnd) - parseISO(todayStr())) / 86400000) : null;
  const attendancePct = total ? Math.round((attended / total) * 100) : 0;

  let group = 'nodata';
  let groupCls = 'gray';
  let groupLabel = T('بدون جلسات محددة');

  if (expired) {
    group = 'expired';
    groupCls = 'danger';
    groupLabel = T('منتهي');
  } else if (daysToEnd !== null && daysToEnd <= 7) {
    group = 'at_risk';
    groupCls = 'warn';
    groupLabel = T('ينتهي قريباً');
  } else if (!total) {
    group = 'nodata';
    groupCls = 'gray';
    groupLabel = T('بدون جلسات محددة');
  } else if (attendancePct >= 80) {
    group = 'excellent';
    groupCls = 'ok';
    groupLabel = T('متميز');
  } else if (attendancePct >= 50) {
    group = 'average';
    groupCls = 'soon';
    groupLabel = T('معتدل');
  } else {
    group = 'poor';
    groupCls = 'danger';
    groupLabel = T('متردد');
  }

  return { group, groupCls, groupLabel, attendancePct, daysToEnd, due: dueOf(c), expired };
}

function filteredClients() {
  const q = S.q.trim().toLowerCase();
  const groupFilter = S.groupFilter || 'all';
  return clients().filter((c) => {
    if (c.active === false) return false;
    if (S.capFilter !== 'all' && c.captainId !== S.capFilter) return false;
    if (q) {
      const hay = (c.name + ' ' + (c.code || '') + ' ' + (c.phone || '')).toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    // Apply group filter
    if (groupFilter !== 'all') {
      const classification = classifyClient(c);
      if (classification.group !== groupFilter) return false;
    }
    // Existing status filters
    if (S.statusFilter === 'in' && isExpired(c)) return false;
    if (S.statusFilter === 'out' && !isExpired(c)) return false;
    if (S.statusFilter === 'here' && !hasMarked(c, S.date)) return false;
    if (S.statusFilter === 'miss' && hasMarked(c, S.date)) return false;
    if (S.statusFilter === 'due' && dueOf(c) <= 0) return false;
    return true;
  });
}

/* ------------------------------------------------------------- navigation */
let VIEWS = {
  home: { label: T('الحضور'), ico: '✓' },
  dashboard: { label: T('لوحة القيادة'), ico: '📊', mgr: true },
  clients: { label: T('العملاء'), ico: '👥' },
  rotation: { label: T('روتيشن العملاء'), ico: '↻', rotation: true },
  floor: { label: T('مهام الفلور'), ico: '🧰', floor: true },
  plans: { label: T('تغذية وتدريب'), ico: '🥗' },
  discounts: { label: T('الخصومات'), ico: '📉' },
  compare: { label: T('المقارنة'), ico: '⚖', mgr: true },
  manage: { label: T('الإدارة'), ico: '⚙', mgr: true },
  me: { label: T('حسابي'), ico: '👤' },
};

function go(view, params) {
  if (S.me && S.me.role === 'reception' && !['home', 'client', 'me'].includes(view)) view = 'home';
  S.view = view;
  S.params = params || {};
  if (view === 'clients') S.q = '';
  if (view === 'plans' && params && params.id) S.plansClientId = params.id;
  render();
  if (view === 'floor') loadFloorScreen();
  window.scrollTo(0, 0);
}

/* ------------------------------------------------------------------ shell */
function render() {
  if (!S.state) return renderLogin();

  // keep focus/caret across re-renders
  const ae = document.activeElement;
  const focusId = ae && ae.id ? ae.id : null;
  const selStart = ae && typeof ae.selectionStart === 'number' ? ae.selectionStart : null;

  const nav = Object.keys(VIEWS)
    .filter((k) => !VIEWS[k].mgr || S.me.role === 'manager')
    .filter((k) => !VIEWS[k].rotation || S.me.role === 'manager' || S.me.role === 'coach')
    .filter((k) => !VIEWS[k].floor || S.me.role === 'coach' || S.me.role === 'manager')
    .filter((k) => S.me.role !== 'reception' || k === 'home' || k === 'me')
    .map((k) => {
      const active = S.view === k || (k === 'clients' && S.view === 'client');
      return `
      <button data-act="nav" data-view="${k}" class="${active ? 'active' : ''}">
        <span class="ico">${VIEWS[k].ico}</span><span>${VIEWS[k].label}</span>
      </button>`;
    }).join('');

  const title = S.view === 'client'
    ? (S.me.role === 'reception' ? T('حضور العميل') : T('تفاصيل العميل'))
    : (VIEWS[S.view] ? VIEWS[S.view].label : '');

  const pendingN = readOfflineQueue().length;
  const alertN = expiryAlerts().length;
  const offlineBanner = (S.offline || pendingN)
    ? `<div class="offline-bar" id="offlineBar"><span>${S.offline ? '📡 ' + esc(T('وضع أوفلاين — يتم عرض آخر بيانات محفوظة')) : '⏳ ' + esc(T('تعديلات بانتظار الرفع'))}</span>${pendingN ? `<span class="offline-count">${pendingN}</span>` : ''}</div>`
    : `<div class="offline-bar" id="offlineBar" style="display:none"></div>`;

  root.innerHTML = `
    <div class="app">
      <header class="topbar">
        <div class="tb-title">
          ${esc(title)}
          <small>${esc(S.me.name)} · ${roleLabel(S.me.role)} · <span class="sync-dot ${S.offline ? 'slow' : ''}" id="syncDot"></span> <span id="syncTxt">${S.lastSync}</span><span id="syncPending">${pendingN ? ' ⏳' + pendingN : (S.offline ? ' 📡' : '')}</span></small>
        </div>
        <button class="tb-btn tb-bell" data-act="alerts" title="${T("تنبيهات الجلسات")}">🔔${alertN ? `<span class="bell-badge">${alertN > 99 ? '99+' : alertN}</span>` : ''}</button>
        <button class="tb-btn tb-share only-mobile" data-act="share">${T("مشاركة")}</button>
        <button class="tb-btn" data-act="refresh">${T("تحديث")}</button>
      </header>
      ${offlineBanner}
      <nav class="bottom-nav">${nav}</nav>
      <main class="main">${viewHtml()}</main>
    </div>
    ${S.view === 'clients' && S.me.role !== 'reception' ? fabHtml() : ''}
  `;

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      if (selStart !== null && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(selStart, selStart); } catch (e) { /* ignore */ }
      }
    }
  }
  wireInputs();
}

function fabHtml() {
  return `<button class="fab" data-act="add-client" title="${T("إضافة عميل")}">＋</button>`;
}

function viewHtml() {
  if (S.me.role === 'reception' && !['home', 'client', 'me'].includes(S.view)) return homeHtml();
  switch (S.view) {
    case 'home': return homeHtml();
    case 'dashboard': return S.me.role === 'manager' ? dashboardHtml() : homeHtml();
    case 'clients': return clientsHtml();
    case 'rotation': return rotationHtml();
    case 'client': return clientHtml();
    case 'floor': return S.me.role === 'coach' || S.me.role === 'manager' ? floorHtml() : homeHtml();
    case 'plans': return plansHtml();
    case 'discounts': return S.me.role === 'manager' || S.me.role === 'coach' ? discountsHtml() : homeHtml();
    case 'compare': return S.me.role === 'manager' ? compareHtml() : homeHtml();
    case 'manage': return S.me.role === 'manager' ? manageHtml() : homeHtml();
    case 'me': return meHtml();
    default: return homeHtml();
  }
}

/* ------------------------------------------------------------- dashboard */
function dashMonthKey() {
  const m = S.dashMonth || ymOf(todayStr());
  return /^\d{4}-\d{2}$/.test(m) ? m : ymOf(todayStr());
}

function dashStatsFor(ym) {
  const list = clients();
  const payments = Array.isArray(S.state.payments) ? S.state.payments : [];
  const inMonth = (d) => typeof d === 'string' && d.slice(0, 7) === ym;

  const monthPayments = payments.filter((p) => p && inMonth(p.date));
  const revenue = monthPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);

  let attendance = 0;
  const attendees = new Set();
  const byCaptain = {};
  const clientAtt = {}; // clientId -> عدد أيام الحضور في الشهر

  for (const c of list) {
    const dates = new Set();
    for (const d of (c.attCoach || [])) if (inMonth(d)) dates.add(d);
    for (const d of (c.attRec || [])) if (inMonth(d)) dates.add(d);
    attendance += dates.size;
    if (dates.size) attendees.add(c.id);
    clientAtt[c.id] = dates.size;
    if (!byCaptain[c.captainId]) byCaptain[c.captainId] = { clients: 0, attendance: 0, revenue: 0, newClients: 0 };
    if (c.active !== false) byCaptain[c.captainId].clients += 1;
    byCaptain[c.captainId].attendance += dates.size;
  }

  // توزيع إيراد الشهر على الكباتن حسب كابتن العميل
  const captainByClient = {};
  for (const c of list) captainByClient[c.id] = c.captainId || '';
  for (const p of monthPayments) {
    const capId = captainByClient[p.clientId] || '';
    if (!byCaptain[capId]) byCaptain[capId] = { clients: 0, attendance: 0, revenue: 0, newClients: 0 };
    byCaptain[capId].revenue += Number(p.amount) || 0;
  }

  const newClients = list.filter((c) => inMonth(c.createdAt || c.distributedAt || '')).length;
  for (const c of list) {
    if (inMonth(c.createdAt || c.distributedAt || '') && c.active !== false && byCaptain[c.captainId]) {
      byCaptain[c.captainId].newClients += 1;
    }
  }

  const renewals = list.filter((c) => {
    if (!inMonth(c.subStart || '')) return false;
    const created = (c.createdAt || c.distributedAt || '').slice(0, 7);
    return created !== ym;
  }).length;

  // أفضل العملاء حضورًا في الشهر
  const topClients = list
    .map((c) => ({ c, days: clientAtt[c.id] || 0 }))
    .filter((x) => x.days > 0)
    .sort((a, b) => b.days - a.days)
    .slice(0, 5);

  return { ym, revenue, paymentCount: monthPayments.length, attendance, attendees: attendees.size, newClients, renewals, byCaptain, topClients };
}

function dashDeltaBadge(now, before) {
  if (!before) return now > 0 ? `<span class="badge green">${T('جديد')}</span>` : '';
  const diff = Math.round(((now - before) / before) * 100);
  if (diff === 0) return `<span class="badge gray">0%</span>`;
  return `<span class="badge ${diff > 0 ? 'green' : 'red'}">${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}%</span>`;
}

function dashBarChart(title, months, values, fmt) {
  const max = Math.max(1, ...values);
  const bars = months.map((m, i) => {
    const v = values[i];
    const h = Math.max(2, Math.round((v / max) * 100));
    return `
      <div class="dash-bar" title="${monthTitle(m)}: ${fmt(v)}">
        <div class="dash-bar-val">${fmt(v)}</div>
        <div class="dash-bar-track"><i style="height:${h}%"></i></div>
        <div class="dash-bar-lbl">${monthTitle(m)}</div>
      </div>`;
  }).join('');
  return `<div class="card"><div class="card-title">${title}</div><div class="dash-chart">${bars}</div></div>`;
}

function dashboardHtml() {
  const month = dashMonthKey();
  const cur = dashStatsFor(month);
  const prev = dashStatsFor(shiftMonth(month, -1));

  const activeClients = clients().filter((c) => c.active !== false);
  const dueTotal = activeClients.reduce((s, c) => s + dueOf(c), 0);
  const expiredCount = activeClients.filter((c) => isExpired(c)).length;
  const expiringSoon = expiryAlerts().length;

  // اتجاه آخر 6 أشهر حتى الشهر المختار
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(shiftMonth(month, -i));
  const revSeries = months.map((m) => dashStatsFor(m));
  const revenueChart = dashBarChart(T('الإيرادات آخر 6 أشهر'), months, revSeries.map((x) => x.revenue), (v) => money(v));
  const attChart = dashBarChart(T('أيام الحضور آخر 6 أشهر'), months, revSeries.map((x) => x.attendance), (v) => String(v));

  // جدول الكباتن
  const capRows = captains().map((cap) => {
    const s = cur.byCaptain[cap.id] || { clients: 0, attendance: 0, revenue: 0, newClients: 0 };
    return { cap, s };
  }).sort((a, b) => b.s.revenue - a.s.revenue);

  const capTableRows = capRows.map(({ cap, s }) => `
    <tr>
      <td><strong>${esc(cap.name)}</strong></td>
      <td class="num">${s.clients}</td>
      <td class="num">${s.newClients}</td>
      <td class="num">${s.attendance}</td>
      <td class="num">${money(s.revenue)}</td>
    </tr>`).join('');

  const capCards = capRows.map(({ cap, s }) => `
    <div class="cmp-card">
      <div class="top"><span class="nm">${esc(cap.name)}</span><span class="badge blue">${money(s.revenue)}</span></div>
      <div class="counts">
        <div><div class="n">${s.clients}</div><div class="l">${T('عملاء')}</div></div>
        <div><div class="n">${s.newClients}</div><div class="l">${T('جدد')}</div></div>
        <div><div class="n">${s.attendance}</div><div class="l">${T('حضور')}</div></div>
      </div>
    </div>`).join('');

  const topRows = cur.topClients.map(({ c, days }) => `
    <tr>
      <td><strong>${esc(c.name)}</strong></td>
      <td>${esc(captainName(c.captainId))}</td>
      <td class="num">${days} ${T('يوم')}</td>
    </tr>`).join('');

  return `
    <div class="toolbar">
      <button class="btn sm ghost" data-act="dash-month" data-delta="-1">‹</button>
      <input type="month" class="chip-select" id="dashMonth" value="${month}">
      <button class="btn sm ghost" data-act="dash-month" data-delta="1">›</button>
      <span class="badge blue">${monthTitle(month)}</span>
      <span style="flex:1"></span>
    </div>

    <div class="stats">
      <div class="stat green">
        <div class="n">${money(cur.revenue)}</div>
        <div class="l">${T('إيرادات الشهر')} ${dashDeltaBadge(cur.revenue, prev.revenue)}</div>
      </div>
      <div class="stat blue">
        <div class="n">${cur.attendance}</div>
        <div class="l">${T('أيام الحضور')} ${dashDeltaBadge(cur.attendance, prev.attendance)}</div>
      </div>
      <div class="stat">
        <div class="n">${cur.newClients}</div>
        <div class="l">${T('عملاء جدد')} ${dashDeltaBadge(cur.newClients, prev.newClients)}</div>
      </div>
    </div>

    <div class="stats">
      <div class="stat">
        <div class="n">${cur.renewals}</div>
        <div class="l">${T('تجديدات الشهر')}</div>
      </div>
      <div class="stat blue">
        <div class="n">${cur.attendees}</div>
        <div class="l">${T('عملاء حضروا')}</div>
      </div>
      <div class="stat">
        <div class="n">${cur.paymentCount}</div>
        <div class="l">${T('عدد الدفعات')}</div>
      </div>
    </div>

    <div class="stats">
      <div class="stat red">
        <div class="n">${money(dueTotal)}</div>
        <div class="l">${T('إجمالي المتأخرات')}</div>
      </div>
      <div class="stat red">
        <div class="n">${expiredCount}</div>
        <div class="l">${T('عملاء منتهية')}</div>
      </div>
      <div class="stat amber">
        <div class="n">${expiringSoon}</div>
        <div class="l">${T('تنتهي خلال 7 أيام')}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">${T('لمحة سريعة')}</div>
      <div class="note">${T('إجمالي العملاء النشطين')}: <strong>${activeClients.length}</strong> · ${T('مقارنة بالشهر السابق')} (${monthTitle(shiftMonth(month, -1))}): ${T('الإيرادات')} ${money(prev.revenue)} · ${T('الحضور')} ${prev.attendance}</div>
    </div>

    <div class="dash-two">
      ${revenueChart}
      ${attChart}
    </div>

    <div class="card">
      <div class="card-title">${T('أداء الكباتن')} · ${monthTitle(month)}</div>
      <div class="table-wrap desk">
        <table class="cmp">
          <thead>
            <tr>
              <th>${T('الكابتن')}</th>
              <th>${T('العملاء')}</th>
              <th>${T('جدد')}</th>
              <th>${T('أيام الحضور')}</th>
              <th>${T('الإيرادات')}</th>
            </tr>
          </thead>
          <tbody>${capTableRows || `<tr><td colspan="5" class="empty">${T('لا توجد بيانات')}</td></tr>`}</tbody>
        </table>
      </div>
      <div class="cmp-cards">${capCards || `<div class="empty">${T('لا توجد بيانات')}</div>`}</div>
    </div>

    <div class="card">
      <div class="card-title">${T('أكثر العملاء حضورًا')} · ${monthTitle(month)}</div>
      ${cur.topClients.length ? `
        <div class="table-wrap">
          <table class="cmp">
            <thead><tr><th>${T('العميل')}</th><th>${T('الكابتن')}</th><th>${T('أيام الحضور')}</th></tr></thead>
            <tbody>${topRows}</tbody>
          </table>
        </div>` : `<div class="empty">${T('لا يوجد حضور مسجل هذا الشهر')}</div>`}
    </div>

    <div class="card">
      <div class="card-title">${T('التنقل')}</div>
      <div class="row-actions">
        <button class="btn sm outline" data-act="nav" data-view="home">${T('الحضور')}</button>
        <button class="btn sm outline" data-act="nav" data-view="clients">${T('العملاء')}</button>
        <button class="btn sm outline" data-act="nav" data-view="compare">${T('المقارنة')}</button>
        <button class="btn sm outline" data-act="mtab-jump" data-k="expiring">${T('الجلسات المنتهية')}</button>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ home */
function homeHtml() {
  const list = filteredClients();
  const here = list.filter((c) => hasMarked(c, S.date)).length;
  const side = mySide();
  const sideLabel = side === 'coach' ? T('الكابتن') : T('الريسيبشن');

  const seg = S.me.role === 'manager' ? `
    <div class="seg ${S.side === 'coach' ? 'coach' : 'rec'}">
      <button data-act="side" data-side="coach" class="${S.side === 'coach' ? 'active' : ''}">${T("الكباتن")}</button>
      <button data-act="side" data-side="reception" class="${S.side === 'reception' ? 'active' : ''}">${T("الريسيبشن")}</button>
    </div>` : `
    <span class="badge ${side === 'coach' ? 'blue' : 'green'}">${T("تسجيل")}: ${sideLabel}</span>`;

  const capOptions = [T('<option value="all">كل الكباتن</option>')]
    .concat(captains().map((c) => `<option value="${c.id}" ${S.capFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`))
    .join('');

  const rows = list.map((c) => rowHtml(c)).join('');

  return `
    <div class="toolbar">
      <div class="grow"><input class="search" id="q" placeholder="🔍 ${T("بحث بالاسم أو الكود أو الهاتف")}..." value="${esc(S.q)}"></div>
      ${S.me.role !== 'coach' ? `<select class="chip-select" id="capFilter">${capOptions}</select>` : ''}
    </div>

    <div class="toolbar">
      <input type="date" class="chip-select" id="datePick" value="${S.date}">
      ${seg}
    </div>

    <div class="pill-row" style="margin-bottom:12px">
      ${[['all', T('الكل')], ['miss', T('لم يحضروا')], ['here', T('حضروا')], ['due', T('عليهم مبلغ')], ['out', T('منتهين')]]
      .filter(([k]) => S.me.role !== 'reception' || k === 'all' || k === 'miss' || k === 'here')
      .map(([k, l]) => `<button class="pill ${S.statusFilter === k ? 'active' : ''}" data-act="status" data-k="${k}">${l}</button>`).join('')}
    </div>

    <div class="stats">
      <div class="stat"><div class="n">${list.length}</div><div class="l">${T("إجمالي العملاء")}</div></div>
      <div class="stat green"><div class="n">${here}</div><div class="l">${T("حضروا")} ${dateValue(fmtDayMonth(S.date))}</div></div>
      <div class="stat red"><div class="n">${list.length - here}</div><div class="l">${T("لم يحضروا")}</div></div>
    </div>

    <div class="card" style="padding:11px 13px">
      <div class="row-actions">
        <button class="btn sm" data-act="bulk" data-v="1">${T("تسجيل الكل حاضر")}</button>
        <button class="btn sm ghost" data-act="bulk" data-v="0">${T("إلغاء الكل")}</button>
        <span style="flex:1"></span>
        <span class="badge ${side === 'coach' ? 'blue' : 'green'}">${sideLabel}</span>
      </div>
    </div>

    <div class="list" id="list">
      ${rows || `<div class="empty"><div class="big">🔍</div>${T("لا يوجد عملاء مطابقون")}</div>`}
    </div>`;
}

function rowHtml(c) {
  const marked = hasMarked(c, S.date);
  const side = mySide();
  const att = attendedOf(c);
  const total = c.sessions || 0;
  const pct = total ? Math.min(100, Math.round((att / total) * 100)) : 0;
  const barClass = total && att > total ? 'over' : total && att / total > 0.85 ? 'warn' : '';
  const expired = isExpired(c);
  const due = dueOf(c);
  const classification = classifyClient(c);
  
  const attendanceOnly = S.me.role === 'reception';
  return `
    <div class="row open" data-act="open-client" data-id="${c.id}">
      <div class="row-main">
        <div class="row-title">
          ${esc(c.name)}
          ${expired && !attendanceOnly ? T('<span class="badge red">منتهي</span>') : ''}
          ${c.sessions ? `<span class="badge gray">${att}/${total} ${T("جلسة")}</span>` : ''}
          ${S.me.role === 'manager' && due > 0 ? `<span class="badge amber">${T("مستحق")} ${money(due)}</span>` : ''}
          ${S.me.role === 'manager' ? `<span class="badge ${classification.groupCls}" title="${classification.groupLabel}">${classification.groupLabel}</span>` : ''}
        </div>
        <div class="row-sub">${esc(captainName(c.captainId))}${!attendanceOnly && c.phone ? T(' · هاتف ') + esc(c.phone) : ''}${!attendanceOnly && c.subEnd ? T(' · ينتهي ') + dateValue(fmtShort(c.subEnd)) : ''}</div>
        ${total ? `<div class="bar"><i class="${barClass}" style="width:${pct}%"></i></div>` : ''}
      </div>
      <button class="att-btn ${marked ? (side === 'coach' ? 'on-coach' : 'on-rec') : ''}"
              data-act="toggle" data-id="${c.id}"
              aria-label="${marked ? T('إلغاء الحضور') : T('تسجيل حضور')}">${marked ? '✓' : ''}</button>
  </div>`;
}

/* --------------------------------------------------------------- clients */
function clientsHtml() {
  const q = S.q.trim().toLowerCase();
  const list = clients().filter((c) => {
    if (S.capFilter !== 'all' && c.captainId !== S.capFilter) return false;
    if (S.statusFilter === 'out' && c.active === false) return false;
    if (!q) return true;
    return (c.name + ' ' + (c.code || '') + ' ' + (c.phone || '')).toLowerCase().indexOf(q) >= 0;
  });

  const capOptions = [T('<option value="all">كل الكباتن</option>')]
    .concat(captains().map((c) => `<option value="${c.id}" ${S.capFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`))
    .join('');

  const groupOptions = [T('<option value="all">الكل</option>')]
    .concat(['excellent', 'average', 'poor', 'at_risk', 'expired'].map((g) => {
      const labels = { excellent: 'متميز', average: 'معتدل', poor: 'متردد', at_risk: 'ينتهي قريباً', expired: 'منتهي' };
      return `<option value="${g}" ${S.groupFilter === g ? 'selected' : ''}>${labels[g]}</option>`;
    }))
    .join('');

  const canSeeMoney = S.me.role === 'manager' || S.me.role === 'coach';
  const totalDue = canSeeMoney
    ? list.reduce((s, c) => s + dueOf(c), 0) : 0;

  return `
    <div class="toolbar">
      <div class="grow"><input class="search" id="q" placeholder="🔍 ${T("بحث بالاسم أو الكود أو الهاتف")}..." value="${esc(S.q)}"></div>
      ${S.me.role !== 'coach' ? `<select class="chip-select" id="capFilter">${capOptions}</select>` : ''}
      ${S.me.role === 'manager' ? `<select class="chip-select" id="groupFilter">${groupOptions}</select>` : ''}
    </div>

    ${S.me.role === 'manager' && list.filter((client) => !client.phone).length
      ? `<div class="note phone-backfill-note">${list.filter((client) => !client.phone).length} ${T("عميل بلا رقم هاتف. حدّث بياناتهم من زر التعديل لإكمال الأرقام المتاحة")}.</div>` : ''}

    ${totalDue > 0 ? `<div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat"><div class="n">${list.length}</div><div class="l">${T("عدد العملاء")}</div></div>
      <div class="stat red"><div class="n">${money(totalDue)}</div><div class="l">${T("إجمالي المستحق")}</div></div>
    </div>` : ''}

    <div class="list" id="list">
      ${list.map((c) => clientCardHtml(c)).join('') || `<div class="empty"><div class="big">👥</div>${T("لا يوجد عملاء")}</div>`}
    </div>`;
}

function clientCardHtml(c) {
  const att = attendedOf(c);
  const total = c.sessions || 0;
  const pct = total ? Math.min(100, Math.round((att / total) * 100)) : 0;
  const due = dueOf(c);
  const canSeeMoney = S.me.role === 'manager' || S.me.role === 'coach';
  const plan = c.nutritionTraining;

  return `
    <div class="row open" data-act="open-client" data-id="${c.id}">
      <div class="row-main">
        <div class="row-title">
          ${esc(c.name)}
          ${c.active === false ? T('<span class="badge gray">ملغي</span>') : ''}
          ${isExpired(c) ? T('<span class="badge red">منتهي</span>') : ''}
        </div>
        <div class="row-sub">
          ${esc(captainName(c.captainId))} · ${T("كود")} ${esc(c.code || '—')}
          ${c.phone ? T(' · هاتف ') + esc(c.phone) : ''}
          ${c.subStart ? T(' · اشترك ') + dateValue(fmtShort(c.subStart)) : ''}
          ${c.subEnd ? T(' · ينتهي ') + dateValue(fmtShort(c.subEnd)) : ''}
        </div>
        ${plan ? `<div class="plan-badges">${planBadgesHtml(plan)}</div>` : ''}
        ${total ? `<div class="bar"><i class="${att > total ? 'over' : att / total > 0.85 ? 'warn' : ''}" style="width:${pct}%"></i></div>` : ''}
        <div class="row-sub" style="margin-top:4px">
          ${total ? `${T("جلسات")}: ${att} ${T("من")} ${total} · ${T("متبقى")} ${remainingSessions(c)}` : T('بدون تحديد جلسات')}
        </div>
        ${canSeeMoney ? `<div class="row-money">
            ${c.total ? `${T("إجمالي")} ${money(c.total)} · <span class="paid">${T("مدفوع")} ${money(c.paid)}</span>` : ''}
            ${due > 0 ? ` · <span class="due">${T("متبقى")} ${money(due)}</span>` : ''}
          </div>` : ''}
      </div>
      <span style="color:var(--muted)">‹</span>
    </div>`;
}

/* ---------------------------------------------------------- client detail */
function clientHtml() {
  const c = clients().find((x) => x.id === S.params.id);
  if (!c) return `<div class="empty"><div class="big">😕</div>${T("العميل غير موجود")}</div>`;
  if (S.me.role === 'reception') return receptionAttendanceHtml(c);

  const att = attendedOf(c);
  const total = c.sessions || 0;
  const due = dueOf(c);
  const canEditMoney = S.me.role === 'manager' || S.me.role === 'coach';
  const canEditInfo = S.me.role === 'manager' || S.me.role === 'reception' || S.me.role === 'coach';
  const showMoney = S.me.role === 'manager' || S.me.role === 'coach';

  return `
    <button class="btn ghost sm" data-act="nav" data-view="clients" style="margin-bottom:12px">› ${T("رجوع للعملاء")}</button>

    <div class="detail-head">
      <div class="dh-name">${esc(c.name)}</div>
      <div class="dh-sub">${esc(captainName(c.captainId))} · ${T("كود")} ${esc(c.code || '—')}</div>
      <div class="dh-tags">
        ${c.subStart ? `<span class="badge">${T("اشترك")} ${dateValue(fmtShort(c.subStart))}</span>` : ''}
        ${c.subEnd ? `<span class="badge">${T("ينتهي")} ${dateValue(fmtShort(c.subEnd))}</span>` : ''}
        ${isExpired(c) ? T('<span class="badge" style="background:#fecaca;color:#b91c1c">منتهي الصلاحية</span>') : ''}
        ${c.active === false ? T('<span class="badge" style="background:#e2e8f0;color:#475569">ملغي</span>') : ''}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <button class="btn xs outline" data-act="open-client-qr" data-id="${c.id}">${T("باركود العميل")}</button>
        <button class="btn xs outline" data-act="send-client" data-id="${c.id}">${T("إرسال النظام وجلسات البرايفت")}</button>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><div class="n">${att}</div><div class="l">${T("حضر من")} ${total || '—'}</div></div>
      <div class="stat blue"><div class="n">${remainingSessions(c)}</div><div class="l">${T("جلسات متبقية")}</div></div>
      <div class="stat ${showMoney && due > 0 ? 'red' : ''}"><div class="n">${showMoney ? (due > 0 ? money(due) : '0') : '—'}</div><div class="l">${showMoney ? T('متبقى مبلغ') : T('المبلغ للإدارة')}</div></div>
    </div>

    ${clientPlanHtml(c)}

    <div class="card">
      <div class="card-title">${T("الاشتراك والجلسات")} <span class="spacer"></span>
        ${canEditInfo ? `<button class="btn xs outline" data-act="edit-client" data-id="${c.id}">${T("تعديل")}</button>` : ''}
      </div>
      <div class="kv"><span class="k">${T("تاريخ الاشتراك")}</span><span class="v">${dateValue(fmtDate(c.subStart))}</span></div>
      <div class="kv"><span class="k">${T("تاريخ الانتهاء")}</span><span class="v">${dateValue(fmtDate(c.subEnd))}</span></div>
      <div class="kv"><span class="k">${T("رقم الهاتف")}</span><span class="v" dir="ltr">${c.phone ? esc(c.phone) : T('غير مسجل')}</span></div>
      <div class="kv"><span class="k">${T("عدد الجلسات")}</span><span class="v">${total || '—'}</span></div>
      ${S.me.role === 'manager' ? `<div class="kv"><span class="k">${T("حضور الكابتن")}</span><span class="v">${coachCount(c)}</span></div>
      <div class="kv"><span class="k">${T("حضور الريسيبشن")}</span><span class="v">${recCount(c)}</span></div>` : ''}
      <div class="kv"><span class="k">${T("الحضور المحسوب")}</span><span class="v">${att}</span></div>
      ${S.me.role === 'manager' && c.attLegacy ? `<div class="kv"><span class="k">${T("المسجل بالشيت القديم")}</span><span class="v">${c.attLegacy}</span></div>` : ''}
    </div>

    ${canEditMoney ? `
    <div class="card">
      <div class="card-title">${T("المبالغ")} <span class="spacer"></span>
        <button class="btn xs outline" data-act="edit-money" data-id="${c.id}">${T("تعديل")}</button>
      </div>
      <div class="kv"><span class="k">${T("إجمالي المبلغ")}</span><span class="v">${money(c.total)}</span></div>
      <div class="kv"><span class="k">${T("المدفوع")}</span><span class="v ok">${money(c.paid)}</span></div>
      <div class="kv"><span class="k">${T("المتبقي")}</span><span class="v ${due > 0 ? 'due' : ''}">${money(due)}</span></div>
    </div>` : ''}

    ${S.me.role === 'manager' ? `
    <div class="card" style="margin-top:8px">
      <div class="card-title">${T("سجل المدفوعات")}</div>
      ${c.payments ? `
        <div class="table-wrap">
          <table class="cmp">
            <thead>
              <tr>
                <th>${T("التاريخ")}</th><th>${T("المبلغ")}</th><th>${T("السبب")}</th><th>${T("بواسطة")}</th>
              </tr>
            </thead>
            <tbody>
              ${c.payments.map((p) => `<tr><td>${dateValue(p.date)}</td><td>${money(p.amount)}</td><td>${esc(p.reason)}</td><td>${esc(p.addedBy)}</td></tr>`).join('') || `<tr><td colspan="4" class="empty">${T("لا توجد مدفوعات مسجلة")}</td></tr>`}
            </tbody>
          </table>
        </div>` : T('لا توجد مدفوعات مسجلة')}
      ${c.payments ? `
        <div style="margin-top:10px; padding-top:10px; border-top:1px solid var(--line)">
          <strong>${T("إجمالي المدفوعات")}: ${money(c.payments.reduce((sum, p) => sum + Number(p.amount), 0))}</strong>
        </div>` : ''}
      ${c.active !== false ? `
        <div style="margin-top:10px">
          <button class="btn xs success" data-act="add-payment" data-id="${c.id}">${T("إضافة دفعة جديدة")}</button>
        </div>` : ''}
    </div>` : ''}

    ${S.me.role === 'manager' && c.active !== false ? `
    <div class="card" style="margin-top:8px">
      <div class="card-title">${T("نقل العميل لكابتن آخر")}</div>
      <div class="note">${T("اختر الكابتن الجديد الذي سيُسند إليه هذا العميل")}</div>
      <div class="row-actions">
        <select class="chip-select grow" id="transferCaptain">
          ${captains().filter((cap) => cap.id !== c.captainId)
            .map((cap) => `<option value="${cap.id}">${esc(cap.name)}</option>`).join('')}
        </select>
        <button class="btn sm" data-act="transfer-client" data-id="${c.id}">${T("نقل")}</button>
      </div>
      <div class="muted small" style="margin-top:6px">${T("الكابتن الحالي")}: ${esc(captainName(c.captainId))}</div>
    </div>` : ''}

    <div class="card">
      <div class="card-title">${T("الحضور")}
        <span class="spacer"></span>
        ${S.me.role === 'manager' ? `
          <div class="seg ${S.side === 'coach' ? 'coach' : 'rec'}" style="transform:scale(.9);transform-origin:right center">
            <button data-act="side" data-side="coach" class="${S.side === 'coach' ? 'active' : ''}">${T("كابتن")}</button>
            <button data-act="side" data-side="reception" class="${S.side === 'reception' ? 'active' : ''}">${T("ريسيبشن")}</button>
          </div>` : `<span class="badge ${mySide() === 'coach' ? 'blue' : 'green'}">${mySide() === 'coach' ? T('الكابتن') : T('الريسيبشن')}</span>`}
      </div>
      ${S.me.role === 'manager' ? `<div class="note" style="margin-bottom:10px">${T("اضغط على أي يوم لتسجيله للجهة المحددة")} (${S.side === 'coach' ? T('الكابتن') : T('الريسيبشن')})</div>` : ''}
      ${calendarHtml(c)}
      <div class="legend">
        <span><i style="background:var(--coach)"></i> ${T("الكابتن")}</span>
        <span><i style="background:var(--rec)"></i> ${T("الريسيبشن")}</span>
        <span><i style="background:var(--brand-2)"></i> ${T("الطرفان")}</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">${T("إضافة حضور يدوي")}</div>
      <div class="row-actions">
        <input type="date" class="chip-select" id="attDate" value="${S.date}">
        <button class="btn sm" data-act="add-att" data-id="${c.id}">${T("تسجيل حضور")}</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">${T("سجل التواريخ")}</div>
      ${attendanceChipsHtml(c)}
    </div>

    ${c.notes ? `<div class="card"><div class="card-title">${T("ملاحظات")}</div><div class="note">${esc(c.notes)}</div></div>` : ''}

    ${S.me.role === 'manager' || S.me.role === 'coach' ? `
    <div class="row-actions" style="margin-top:6px">
      <button class="btn sm outline" data-act="edit-client" data-id="${c.id}">${T("تعديل بيانات العميل")}</button>
      <button class="btn sm danger" data-act="del-client" data-id="${c.id}">${T("حذف")}</button>
    </div>` : ''}`;
}

function receptionAttendanceHtml(c) {
  const att = attendedOf(c);
  const total = c.sessions || 0;
  return `
    <button class="btn ghost sm" data-act="nav" data-view="home" style="margin-bottom:12px">› ${T("رجوع للحضور")}</button>

    <div class="detail-head">
      <div class="dh-name">${esc(c.name)}</div>
      <div class="dh-sub">${esc(captainName(c.captainId))} · ${T("كود")} ${esc(c.code || '—')}</div>
    </div>

    <div class="stats">
      <div class="stat"><div class="n">${att}</div><div class="l">${T("حضر من")} ${total || '—'}</div></div>
      <div class="stat blue"><div class="n">${remainingSessions(c)}</div><div class="l">${T("جلسات متبقية")}</div></div>
    </div>

    <div class="card">
      <div class="card-title">${T("الحضور")} <span class="spacer"></span><span class="badge green">${T("الريسيبشن")}</span></div>
      <div class="note" style="margin-bottom:10px">${T("اضغط على أي يوم لتسجيله أو إلغائه")}.</div>
      ${calendarHtml(c)}
      <div class="legend">
        <span><i style="background:var(--rec)"></i> ${T("الريسيبشن")}</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">${T("إضافة حضور يدوي")}</div>
      <div class="row-actions">
        <input type="date" class="chip-select" id="attDate" value="${S.date}">
        <button class="btn sm" data-act="add-att" data-id="${c.id}">${T("تسجيل حضور")}</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">${T("سجل التواريخ")}</div>
      ${attendanceChipsHtml(c)}
    </div>`;
}

function attendanceChipsHtml(c) {
  const groups = {};
  const src = S.me.role === 'manager'
    ? (c.attCoach || []).map((d) => ({ d, s: 'c' })).concat((c.attRec || []).map((d) => ({ d, s: 'r' })))
    : datesOf(c).map((d) => ({ d, s: mySide() === 'coach' ? 'c' : 'r' }));

  if (!src.length) return `<div class="note">${T("لا توجد تواريخ حضور مسجلة بعد")}.</div>`;

  src.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  src.forEach((x) => {
    const k = ymOf(x.d);
    (groups[k] = groups[k] || []).push(x);
  });

  return Object.keys(groups).sort().reverse().map((k) => `
    <div class="section-label">${dateValue(esc(monthTitle(k)))}</div>
    <div class="chips">
      ${groups[k].map((x) => `
        <span class="chip ${x.s === 'c' ? 'c' : 'r'}">
          ${dateValue(fmtDayMonth(x.d))}
          <button data-act="del-att" data-id="${c.id}" data-date="${x.d}" data-side="${x.s === 'c' ? 'coach' : 'reception'}" title="${T("حذف")}">×</button>
        </span>`).join('')}
    </div>`).join('');
}

/* ---------------------------------------------------------------- calendar */
function calendarHtml(c) {
  const ym = S.calMonth;
  const p = ym.split('-').map(Number);
  const y = p[0], m = p[1];
  const first = new Date(y, m - 1, 1);
  const lead = (first.getDay() + 1) % 7; // week starts Saturday
  const days = new Date(y, m, 0).getDate();
  const today = todayStr();
  const coachSet = new Set(c.attCoach || []);
  const recSet = new Set(c.attRec || []);
  const showCoach = S.me.role === 'manager' || S.me.role === 'coach';
  const showRec = S.me.role === 'manager' || S.me.role === 'reception';

  const dow = [T('السبت'), T('الأحد'), T('الاثنين'), T('الثلاثاء'), T('الأربعاء'), T('الخميس'), T('الجمعة')]
    .map((d) => `<div class="dow">${d}</div>`).join('');

  let cells = '';
  for (let i = 0; i < lead; i++) cells += `<div class="cal-cell empty"></div>`;
  for (let d = 1; d <= days; d++) {
    const iso = y + '-' + pad(m) + '-' + pad(d);
    const inC = showCoach && coachSet.has(iso);
    const inR = showRec && recSet.has(iso);
    const cls = ['cal-cell'];
    if (inC && inR) cls.push('both');
    else if (inC) cls.push('only-c');
    else if (inR) cls.push('only-r');
    if (iso === today) cls.push('today');
    if (iso > today) cls.push('future');
    cells += `<div class="${cls.join(' ')}" ${iso <= today ? `data-act="cal-day" data-id="${c.id}" data-date="${iso}"` : ''}>
      <span>${d}</span>
      <span class="dots">${inC ? '<i class="c"></i>' : ''}${inR ? '<i class="r"></i>' : ''}</span>
    </div>`;
  }

  return `
    <div class="cal">
      <div class="cal-head">
        <button data-act="cal-prev">‹</button>
        <span class="m">${dateValue(esc(monthTitle(ym)))}</span>
        <button data-act="cal-next">›</button>
      </div>
      <div class="cal-grid">${dow}${cells}</div>
    </div>`;
}

/* --------------------------------------------------------------- compare */
function compareRows() {
  const from = S.cmpFrom, to = S.cmpTo;
  return clients().map((c) => {
    const a = (c.attCoach || []).filter((d) => (!from || d >= from) && (!to || d <= to));
    const b = (c.attRec || []).filter((d) => (!from || d >= from) && (!to || d <= to));
    const aSet = new Set(a);
    const bSet = new Set(b);
    const missRec = a.filter((d) => !bSet.has(d));
    const missCoach = b.filter((d) => !aSet.has(d));
    const status = missRec.length && missCoach.length ? T('اختلاف')
      : missRec.length ? T('ريسيبشن مقصّر')
      : missCoach.length ? T('كابتن مقصّر') : T('متطابق');
    return { c, a, b, missRec, missCoach, status };
  });
}

function compareHtml() {
  if (!S.cmpFrom) S.cmpFrom = S.state.settings.compareFrom || ymOf(todayStr()) + '-01';
  if (!S.cmpTo) S.cmpTo = S.state.settings.compareTo || todayStr();

  let rows = compareRows();
  if (S.cmpCap !== 'all') rows = rows.filter((r) => r.c.captainId === S.cmpCap);
  if (S.cmpStatus !== 'all') rows = rows.filter((r) => r.status === S.cmpStatus);

  const totCoach = rows.reduce((s, r) => s + r.a.length, 0);
  const totRec = rows.reduce((s, r) => s + r.b.length, 0);
  const missRec = rows.reduce((s, r) => s + r.missRec.length, 0);
  const missCoach = rows.reduce((s, r) => s + r.missCoach.length, 0);
  const diffClients = rows.filter((r) => r.status !== T('متطابق')).length;

  let verdict = T('الجهتان متطابقتان ✔');
  let verdictCls = 'green';
  if (missRec > missCoach) { verdict = T('التقصير أكبر عند الريسيبشن (') + missRec + T(' يوم)'); verdictCls = 'red'; }
  else if (missCoach > missRec) { verdict = T('التقصير أكبر عند الكباتن (') + missCoach + T(' يوم)'); verdictCls = 'blue'; }
  else if (missRec > 0) { verdict = T('التقصير متساوٍ بين الجهتين (') + missRec + T(' يوم)'); verdictCls = 'amber'; }

  const capOptions = [T('<option value="all">كل الكباتن</option>')]
    .concat(captains().map((c) => `<option value="${c.id}" ${S.cmpCap === c.id ? 'selected' : ''}>${esc(c.name)}</option>`))
    .join('');

  const statusBadge = (s) => {
    const cls = s === T('متطابق') ? 'green' : s === T('ريسيبشن مقصّر') ? 'red' : s === T('كابتن مقصّر') ? 'blue' : 'amber';
    return `<span class="badge ${cls}">${s}</span>`;
  };

  const tableRows = rows.map((r) => `
    <tr class="${r.status !== T('متطابق') ? 'bad' : ''}">
      <td class="name">${esc(r.c.name)}</td>
      <td>${esc(captainName(r.c.captainId))}</td>
      <td class="num" style="color:var(--coach)">${r.a.length}</td>
      <td class="num" style="color:var(--rec)">${r.b.length}</td>
      <td class="num">${r.missRec.length || '—'}</td>
      <td class="num">${r.missCoach.length || '—'}</td>
      <td>${statusBadge(r.status)}</td>
    </tr>`).join('');

  const cards = rows.map((r) => `
    <div class="cmp-card">
      <div class="top"><span class="nm">${esc(r.c.name)}</span>${statusBadge(r.status)}</div>
      <div class="row-sub">${esc(captainName(r.c.captainId))}</div>
      <div class="counts">
        <div><div class="n" style="color:var(--coach)">${r.a.length}</div><div class="l">${T("كابتن")}</div></div>
        <div><div class="n" style="color:var(--rec)">${r.b.length}</div><div class="l">${T("ريسيبشن")}</div></div>
        <div><div class="n">${r.c.sessions || '—'}</div><div class="l">${T("الجلسات")}</div></div>
      </div>
      ${r.missRec.length || r.missCoach.length ? `<div class="miss">
        ${r.missRec.length ? `<div class="m-row"><span class="tag" style="color:var(--danger)">${T("ناقص عند الريسيبشن")}:</span><span>${r.missRec.map((date) => dateValue(fmtDayMonth(date))).join(T('، '))}</span></div>` : ''}
        ${r.missCoach.length ? `<div class="m-row"><span class="tag" style="color:var(--coach)">${T("ناقص عند الكابتن")}:</span><span>${r.missCoach.map((date) => dateValue(fmtDayMonth(date))).join(T('، '))}</span></div>` : ''}
      </div>` : ''}
    </div>`).join('');

  return `
    <div class="card" style="background:linear-gradient(135deg,var(--brand),var(--brand-2));color:#fff">
      <div style="font-size:17px;font-weight:800">⚖ ${T("تقرير المقارنة بين الجهتين")}</div>
      <div style="opacity:.9;font-size:13px;margin-top:4px">${T("من")} ${dateValue(fmtShort(S.cmpFrom))} ${T("إلى")} ${dateValue(fmtShort(S.cmpTo))}</div>
    </div>

    <div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat blue"><div class="n">${totCoach}</div><div class="l">${T("أيام تسجيل الكباتن")}</div></div>
      <div class="stat green"><div class="n">${totRec}</div><div class="l">${T("أيام تسجيل الريسيبشن")}</div></div>
    </div>
    <div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat red"><div class="n">${missRec}</div><div class="l">${T("أيام ناقصة عند الريسيبشن")}</div></div>
      <div class="stat blue"><div class="n">${missCoach}</div><div class="l">${T("أيام ناقصة عند الكباتن")}</div></div>
    </div>

    <div class="card">
      <div class="kv"><span class="k">${T("الطرف الأكبر نقصًا")}</span><span class="v" style="color:${verdictCls === 'red' ? 'var(--danger)' : verdictCls === 'blue' ? 'var(--coach)' : 'var(--ok)'}">${verdict}</span></div>
      <div class="kv"><span class="k">${T("عدد العملاء المختلفين")}</span><span class="v">${diffClients} ${T("من")} ${rows.length}</span></div>
    </div>

    <div class="toolbar">
      <input type="date" class="chip-select" id="cmpFrom" value="${S.cmpFrom}">
      <input type="date" class="chip-select" id="cmpTo" value="${S.cmpTo}">
      <select class="chip-select" id="cmpCap">${capOptions}</select>
      <select class="chip-select" id="cmpStatus">
        ${['all', T('متطابق'), T('ريسيبشن مقصّر'), T('كابتن مقصّر'), T('اختلاف')].map((s) =>
    `<option value="${s}" ${S.cmpStatus === s ? 'selected' : ''}>${s === 'all' ? T('كل الحالات') : s}</option>`).join('')}
      </select>
      <button class="btn sm outline" data-act="export-compare">⬇ ${T("تصدير")} CSV</button>
    </div>

    <div class="table-wrap desk card" style="padding:6px">
      <table class="cmp">
        <thead><tr>
          <th>${T("العميل")}</th><th>${T("الكابتن")}</th><th>${T("كابتن")}</th><th>${T("ريسيبشن")}</th>
          <th>${T("ناقص ريسيبشن")}</th><th>${T("ناقص كابتن")}</th><th>${T("الحالة")}</th>
        </tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>

    <div class="cmp-cards">${cards}</div>
    ${!rows.length ? `<div class="empty"><div class="big">⚖</div>${T("لا توجد نتائج في هذه الفترة")}</div>` : ''}`;
}

function floorTimeLabel(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  if (!match) return '';
  const hour = Number(match[1]);
  return (hour % 12 || 12) + ':' + match[2] + (hour < 12 ? T(' صباحًا') : T(' مساءً'));
}

function floorTimeOptions(value) {
  let options = T('<option value="">اختر الوقت</option>');
  for (let minutes = 0; minutes < 1440; minutes += 30) {
    const time = pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60);
    options += `<option value="${time}" ${value === time ? 'selected' : ''}>${floorTimeLabel(time)}</option>`;
  }
  return options;
}

function captureFloorForm() {
  const form = document.getElementById('floorReportForm');
  if (!form) return S.floorForm;
  S.floorForm.date = form.querySelector('#floorDate').value;
  S.floorForm.shiftStart = form.querySelector('#floorShiftStart').value;
  S.floorForm.shiftEnd = form.querySelector('#floorShiftEnd').value;
  S.floorForm.items = FLOOR_TASKS.map((task, index) => {
    const selected = form.querySelector(`[name="floor-status-${index}"]:checked`);
    const note = form.querySelector(`[data-floor-note="${index}"]`);
    return { task, status: selected ? selected.value : '', note: note ? note.value.trim() : '' };
  });
  return S.floorForm;
}

function compressFloorPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(T('تعذرت قراءة الصورة من الجهاز')));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error(T('تعذر فتح الصورة المختارة')));
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) { reject(new Error(T('تعذر تجهيز الصورة في هذا المتصفح'))); return; }
        try {
          for (const [maxSide, quality] of [[1280, 0.74], [1024, 0.64], [800, 0.54]]) {
            const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const photo = canvas.toDataURL('image/jpeg', quality);
            if (photo.length <= 850000) { resolve(photo); return; }
          }
          reject(new Error(T('تعذر ضغط الصورة إلى الحجم المطلوب؛ اختر صورة أصغر')));
        } catch (error) {
          reject(new Error(T('تعذر ضغط الصورة؛ جرّب صورة أخرى')));
        }
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function compressMealPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(T('تعذرت قراءة الصورة من الجهاز')));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error(T('تعذر فتح الصورة المختارة')));
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) { reject(new Error(T('تعذر تجهيز الصورة في هذا المتصفح'))); return; }
        try {
          for (const [maxSide, quality] of [[520, 0.68], [440, 0.58], [360, 0.5], [300, 0.45], [260, 0.4]]) {
            const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const photo = canvas.toDataURL('image/jpeg', quality);
            if (photo.length <= 75000) { resolve(photo); return; }
          }
          reject(new Error(T('حجم الصورة كبير جدًا؛ اختر صورة أصغر')));
        } catch (error) {
          reject(new Error(T('تعذر ضغط الصورة؛ جرّب صورة أخرى')));
        }
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function selectFloorFormReport() {
  const form = document.getElementById('floorReportForm');
  if (!form) return;
  const date = form.querySelector('#floorDate').value;
  const shiftStart = form.querySelector('#floorShiftStart').value;
  const shiftEnd = form.querySelector('#floorShiftEnd').value;
  if (S.floorDirty && !confirm(T('لديك تغييرات غير محفوظة. هل تريد تجاهلها واختيار شيفت آخر؟'))) {
    render();
    return;
  }
  const report = S.floorReports.find((item) =>
    item.date === date && item.shiftStart === shiftStart && item.shiftEnd === shiftEnd
  );
  S.floorForm = {
    date, shiftStart, shiftEnd,
    items: report ? report.items.map((item) => ({ ...item })) : blankFloorItems(),
    photo: report ? (report.photo || '') : '',
  };
  S.floorDirty = false;
  render();
}

function localDateTime(value) {
  if (!value) return T('لا يوجد تسجيل');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const isoDate = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  const hour = date.getHours();
  return dateValue(fmtShort(isoDate)) + ' · ' + (hour % 12 || 12) + ':' + pad(date.getMinutes()) +
    (hour < 12 ? T(' صباحًا') : T(' مساءً'));
}

/* translate a server label that may be composed with ' · ' separators */
function tLabel(value) {
  return String(value || '').split(' · ').map((part) => T(part)).join(' · ');
}

function discountDaysLabel(d) {
  const opt = DISCOUNT_DAY_OPTIONS.find((item) => String(item.days) === String(d && d.days));
  if (opt) return opt.label;
  return T((d && d.daysLabel) || '');
}

function floorPhotoHtml(photo, alt) {
  if (typeof photo !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)) return '';
  return `<div class="floor-report-photo"><img src="${esc(photo)}" alt="${esc(alt)}"></div>`;
}

function floorReportCardHtml(report) {
  const counts = { good: 0, cleaning: 0, maintenance: 0 };
  (report.items || []).forEach((item) => { if (counts[item.status] !== undefined) counts[item.status]++; });
  const issues = (report.items || []).filter((item) => item.status !== 'good').map((item) => {
    const status = FLOOR_STATUSES.find((entry) => entry.id === item.status);
    return `<li><b>${esc(item.task)}</b>: ${status ? status.label : ''}${item.note ? ' — ' + esc(item.note) : ''}</li>`;
  }).join('');
  return `
    <article class="floor-report-card">
      <div class="floor-report-head">
        <div>
          <strong>${esc(report.captainName || captainName(report.captainId))}</strong>
          <div class="muted small">${dateValue(fmtDate(report.date))} · ${T("الشيفت من")} ${floorTimeLabel(report.shiftStart)} ${T("إلى")} ${floorTimeLabel(report.shiftEnd)}</div>
        </div>
        <span class="badge">${report.items ? report.items.length : 0} / ${Math.max(FLOOR_TASKS.length, report.items ? report.items.length : 0)} ${T("مهام")}</span>
      </div>
      <div class="floor-counts">
        <span class="badge green">${T("سليم")}: ${counts.good}</span>
        <span class="badge amber">${T("نظافة")}: ${counts.cleaning}</span>
        <span class="badge red">${T("صيانة")}: ${counts.maintenance}</span>
      </div>
      ${issues ? `<details class="floor-issues"><summary>${T("عرض الملاحظات")} (${counts.cleaning + counts.maintenance})</summary><ul>${issues}</ul></details>` :
        T('<div class="muted small" style="margin-top:10px">جميع البنود سليمة ولا توجد ملاحظات.</div>')}
      ${floorPhotoHtml(report.photo, T('صورة مرفقة بتقرير ') + (report.captainName || T('الكابتن')))}
      <div class="muted small" style="margin-top:8px">${T("آخر حفظ")}: ${localDateTime(report.updatedAt)}</div>
    </article>`;
}

function floorCoachHtml() {
  const form = S.floorForm;
  const rows = FLOOR_TASKS.map((task, index) => {
    const item = form.items[index] || { status: '', note: '' };
    const options = FLOOR_STATUSES.map((status) => `
      <label class="floor-status-option ${status.id}">
        <input type="radio" name="floor-status-${index}" value="${status.id}" ${item.status === status.id ? 'checked' : ''}>
        <span>${status.label}</span>
      </label>`).join('');
    return `
      <div class="floor-task">
        <div class="floor-task-name"><span>${index + 1}</span><b>${task}</b></div>
        <div class="floor-status-options">${options}</div>
        <textarea data-floor-note="${index}" rows="1" maxlength="300" placeholder="${T("ملاحظة أو وصف المشكلة")}">${esc(item.note)}</textarea>
      </div>`;
  }).join('');
  return `
    <div class="card floor-panel">
      <div class="card-title">${T("قائمة فحص الفلور اليومية")}</div>
      <div class="note" style="margin-bottom:13px">${T("سجّل حالة المعدات والنظافة والصيانة لكل بند. التقرير خاص بحسابك ويظهر للإدارة فقط")}.</div>
      ${S.floorError ? `<div class="badge red" style="margin-bottom:12px">${esc(S.floorError)}</div>` : ''}
      <form id="floorReportForm">
        <div class="grid2 floor-fields">
          <div class="field"><label for="floorDate">${T("التاريخ")}</label><input id="floorDate" type="date" value="${esc(form.date)}" required></div>
          <div class="field"><label for="floorShiftStart">${T("بداية الشيفت")}</label><select id="floorShiftStart" required>${floorTimeOptions(form.shiftStart)}</select></div>
          <div class="field"><label for="floorShiftEnd">${T("نهاية الشيفت")}</label><select id="floorShiftEnd" required>${floorTimeOptions(form.shiftEnd)}</select></div>
        </div>
        <div class="floor-task-list">${rows}</div>
        <div class="field floor-camera">
          <label for="floorPhoto">${T("صورة توثيق للتقرير (اختياري")})</label>
          <input id="floorPhoto" type="file" accept="image/*" capture="environment">
          <div class="hint">${T("على الهاتف يمكنك التقاط صورة بالكاميرا الخلفية. سيتم ضغط الصورة قبل إرسالها")}.</div>
          ${form.photo ? `<div class="floor-photo-preview"><img src="${form.photo}" alt="${T("معاينة صورة التقرير")}"><button type="button" class="btn xs danger" data-act="floor-remove-photo">${T("إزالة الصورة")}</button></div>` : ''}
        </div>
        <button id="floorSaveButton" class="btn" type="submit" ${S.floorLoading ? 'disabled' : ''}>${T("حفظ تقرير الشيفت")}</button>
      </form>
      ${S.floorLoading ? T('<div class="muted small" style="margin-top:10px">جارٍ تحميل تقارير هذا اليوم...</div>') : ''}
      <div class="note" style="margin-top:12px">${T("يمكنك تحديث تقريرك لنفس التاريخ والشيفت؛ سيُعرض آخر حفظ للإدارة")}.</div>
    </div>`;
}

function floorManagerHtml() {
  const filters = S.floorFilters;
  const shifts = [...new Set(S.floorReports.map((report) => report.shiftStart + '|' + report.shiftEnd))];
  const reports = S.floorReports.filter((report) => {
    if (filters.captainId !== 'all' && report.captainId !== filters.captainId) return false;
    if (filters.shift !== 'all' && (report.shiftStart + '|' + report.shiftEnd) !== filters.shift) return false;
    const term = filters.search.trim().toLowerCase();
    if (term) {
      const itemText = (report.items || []).map((item) => (item.task || '') + ' ' + (item.note || '')).join(' ');
      const haystack = [report.captainName, report.date, report.shiftStart, report.shiftEnd, itemText].join(' ').toLowerCase();
      if (haystack.indexOf(term) < 0) return false;
    }
    return true;
  });
  const captainOptions = [T('<option value="all">كل الكباتن</option>')]
    .concat(captains().map((captain) =>
      `<option value="${esc(captain.id)}" ${filters.captainId === captain.id ? 'selected' : ''}>${esc(captain.name)}</option>`
    )).join('');
  const shiftOptions = [T('<option value="all">كل الشيفتات</option>')]
    .concat(shifts.map((key) => {
      const parts = key.split('|');
      return `<option value="${esc(key)}" ${filters.shift === key ? 'selected' : ''}>${floorTimeLabel(parts[0])} - ${floorTimeLabel(parts[1])}</option>`;
    })).join('');
  const flagged = reports.reduce((sum, report) =>
    sum + (report.items || []).filter((item) => item.status === 'cleaning' || item.status === 'maintenance').length, 0);
  return `
    <div class="card floor-panel">
      <div class="card-title">${T("تقارير فحص الفلور")} · ${T("للإدارة")}</div>
      <div class="grid2 floor-filters">
        <div class="field"><label for="floorScope">${T("نطاق البحث")}</label>
          <select id="floorScope"><option value="month" ${filters.scope === 'month' ? 'selected' : ''}>${T("الشهر المحدد")}</option><option value="all" ${filters.scope === 'all' ? 'selected' : ''}>${T("كل الأشهر")}</option></select>
        </div>
        <div class="field"><label for="floorMonth">${T("الشهر")}</label><input id="floorMonth" type="month" value="${esc(filters.month)}" ${filters.scope === 'all' ? 'disabled' : ''}></div>
        <div class="field"><label for="floorReportDate">${T("يوم محدد (اختياري")})</label><input id="floorReportDate" type="date" value="${esc(filters.date)}"></div>
        <div class="field"><label for="floorSearch">${T("بحث في التقارير")}</label><input id="floorSearch" type="search" value="${esc(filters.search)}" placeholder="${T("كابتن أو مهمة أو ملاحظة")}"></div>
        <div class="field"><label for="floorCaptainFilter">${T("الكابتن")}</label><select id="floorCaptainFilter">${captainOptions}</select></div>
        <div class="field"><label for="floorShiftFilter">${T("الشيفت")}</label><select id="floorShiftFilter">${shiftOptions}</select></div>
      </div>
      <div class="stats">
        <div class="stat"><div class="n">${reports.length}</div><div class="l">${T("التقارير في الفترة")}</div></div>
        <div class="stat amber"><div class="n">${flagged}</div><div class="l">${T("بنود تحتاج متابعة")}</div></div>
        <div class="stat"><div class="n">${new Set(reports.map((report) => report.captainId)).size}</div><div class="l">${T("كباتن سجلوا")}</div></div>
      </div>
      ${S.floorLoading ? T('<div class="empty"><span class="spin"></span><br>جارٍ تحميل التقارير...</div>') : ''}
      ${S.floorError ? `<div class="note" style="margin-bottom:12px">${esc(S.floorError)}</div>` : ''}
      <div class="floor-report-list">
        ${reports.map(floorReportCardHtml).join('') || (!S.floorLoading ? T('<div class="empty">لا توجد تقارير في الفترة المحددة</div>') : '')}
      </div>
    </div>`;
}

function floorHtml() {
  return S.me.role === 'manager' ? floorManagerHtml() : floorCoachHtml();
}

function parsePlanMeals(nt) {
  let mealCount = Number(nt.mealCount) || 0;
  let meals = Array.isArray(nt.meals) ? nt.meals.slice(0, 8) : [];
  if (!mealCount && nt.nutrition) {
    mealCount = 1;
    meals = [{ text: nt.nutrition, photo: '' }];
  }
  mealCount = Math.max(0, Math.min(8, mealCount));
  return { mealCount, meals };
}

function mealCountOptionsHtml(selected) {
  const labels = ['', T('وجبة واحدة'), T('وجبتان'), T('3 وجبات'), T('4 وجبات'), T('5 وجبات'), T('6 وجبات'), T('7 وجبات'), T('8 وجبات')];
  let out = T('<option value="">اختر عدد الوجبات</option>');
  for (let i = 1; i <= 8; i++) {
    out += `<option value="${i}" ${selected === i ? 'selected' : ''}>${labels[i]}</option>`;
  }
  return out;
}

function mealPhotoPreviewHtml(photo, index) {
  if (!photo) return '';
  return `<div class="meal-photo-preview"><img src="${esc(photo)}" alt="${T("صورة وجبة")} ${index + 1}"><button type="button" class="btn xs danger" data-act="remove-meal-photo">${T("حذف الصورة")}</button></div>`;
}

function resultPhotoKindLabel(kind) {
  if (kind === 'beforeNew') return 'before';
  if (kind === 'afterNew') return 'after';
  return 'inbody';
}

function resultPhotoPreviewHtml(photo, kind) {
  if (!photo) return '';
  const label = resultPhotoKindLabel(kind);
  return `<img src="${esc(photo)}" alt="${label}" style="max-width:100%; height:auto;"><button type="button" class="btn xs danger" data-act="remove-result-photo" data-kind="${kind}">${T("حذف الصورة")}</button>`;
}

function planPhotoDeleteBtn(clientId, kind, mealIndex) {
  if (!clientId) return '';
  const indexAttr = mealIndex === undefined ? '' : ` data-meal-index="${mealIndex}"`;
  const label = kind === 'meal' ? T('صورة الوجبة') : resultPhotoKindLabel(kind);
  return `<button type="button" class="btn xs danger" data-act="delete-plan-photo" data-client-id="${esc(clientId)}" data-photo-kind="${kind}"${indexAttr} aria-label="${T("حذف")} ${label}">${T("حذف الصورة")}</button>`;
}

let MEASUREMENT_FIELDS = [
  { key: 'age', label: T('السن') },
  { key: 'armRight', label: T('الذراع الايمن') },
  { key: 'armLeft', label: T('الذراع الايسر') },
  { key: 'shoulder', label: T('الكتف') },
  { key: 'chest', label: T('الصدر') },
  { key: 'back', label: T('الظهر') },
  { key: 'belly', label: T('البطن') },
  { key: 'legRight', label: T('الرجل اليمنى') },
  { key: 'legLeft', label: T('الرجل اليسرى') },
  { key: 'glutes', label: T('عضلات المؤخرة') },
  { key: 'calves', label: T('السمانة') },
];
let MEASUREMENT_SIDE_FIELDS = MEASUREMENT_FIELDS.filter(({ key }) => key !== 'age');

function measurementSide(nt, side) {
  const m = nt && nt.measurements && typeof nt.measurements === 'object' ? nt.measurements : {};
  const s = m[side] && typeof m[side] === 'object' ? m[side] : {};
  const legacy = side === 'before' ? m : {};
  const out = {};
  MEASUREMENT_SIDE_FIELDS.forEach(({ key }) => {
    out[key] = (typeof s[key] === 'string' && s[key]) || (typeof legacy[key] === 'string' ? legacy[key] : '') || '';
  });
  return out;
}

function captureMeasurements() {
  const out = { age: '', before: {}, after: {} };
  const ageEl = document.querySelector('[data-measure="age"]');
  out.age = ageEl ? ageEl.value : '';
  ['before', 'after'].forEach((side) => {
    MEASUREMENT_SIDE_FIELDS.forEach(({ key }) => {
      const el = document.querySelector(`[data-measure-side="${side}"][data-measure-key="${key}"]`);
      out[side][key] = el ? el.value : '';
    });
  });
  return out;
}

function measurementsReadHtml(nt) {
  const m = nt && nt.measurements && typeof nt.measurements === 'object' ? nt.measurements : {};
  const before = measurementSide(nt, 'before');
  const after = measurementSide(nt, 'after');
  const age = typeof m.age === 'string' ? m.age : '';
  const rows = MEASUREMENT_SIDE_FIELDS
    .filter(({ key }) => before[key] || after[key])
    .map(({ key, label }) => `
      <tr style="border-bottom:1px dashed var(--line);">
        <td style="text-align:start; padding:7px 4px; color:var(--muted);">${label}</td>
        <td style="text-align:center; padding:7px 4px; font-weight:700;">${before[key] ? esc(before[key]) : '—'}</td>
        <td style="text-align:center; padding:7px 4px; font-weight:700; color:var(--brand);">${after[key] ? esc(after[key]) : '—'}</td>
      </tr>`)
    .join('');
  if (!rows && !age) return '';
  return `
    <div class="plan-box" style="margin-top:12px">
      <div class="plan-box-head"><span class="plan-ico">📐</span><h3>${T("المقاسات")}</h3></div>
      ${age ? `<div class="kv"><span class="k">${T("السن")}</span><span class="v">${esc(age)}</span></div>` : ''}
      ${rows ? `
      <div style="overflow-x:auto; margin-top:4px;">
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
          <thead>
            <tr style="border-bottom:1px solid var(--line);">
              <th style="text-align:start; padding:7px 4px; color:var(--muted); font-size:12px;">${T("المقاس")}</th>
              <th style="text-align:center; padding:7px 4px; color:var(--muted); font-size:12px;">before</th>
              <th style="text-align:center; padding:7px 4px; color:var(--muted); font-size:12px;">after</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>` : ''}
    </div>`;
}

function planBadgesHtml(nt) {
  const badges = [];
  const meals = Array.isArray(nt.meals) ? nt.meals : [];
  const days = nt.trainingDays && typeof nt.trainingDays === 'object' ? nt.trainingDays : {};
  const hasNutrition = !!(nt.nutrition || Number(nt.mealCount) > 0 ||
    meals.some((m) => m && (m.text || m.photo || m.date)) ||
    nt.calories || nt.protein || nt.carbs || nt.fats || nt.nutritionDate);
  const hasTraining = !!(nt.training || nt.trainingType ||
    Object.keys(days).some((k) => typeof days[k] === 'string' && days[k]));
  const meas = nt.measurements && typeof nt.measurements === 'object' ? nt.measurements : {};
  const hasResults = !!(nt.resultsNotes || nt.photoBefore || nt.photoAfter ||
    nt.photoBeforeNew || nt.photoAfterNew ||
    meas.age ||
    (meas.before && MEASUREMENT_SIDE_FIELDS.some(({ key }) => meas.before[key])) ||
    (meas.after && MEASUREMENT_SIDE_FIELDS.some(({ key }) => meas.after[key])) ||
    MEASUREMENT_SIDE_FIELDS.some(({ key }) => meas[key]));
  if (hasNutrition) badges.push(T('<span class="badge green">🥗 نظام غذائي</span>'));
  if (hasTraining) badges.push(T('<span class="badge blue">🏋️ نظام تدريبي</span>'));
  if (hasResults) badges.push(T('<span class="badge amber">📊 نتائج</span>'));
  if (!badges.length) badges.push(T('<span class="badge gray">📋 نظام محفوظ</span>'));
  if (nt.nutritionDate) badges.push(`<span class="badge gray">📅 ${esc(nt.nutritionDate)}</span>`);
  return badges.join('');
}

function planResultsReadHtml(nt, deleteClientId) {
  const notes = typeof nt.resultsNotes === 'string' ? nt.resultsNotes : '';
  const before = typeof nt.photoBefore === 'string' ? nt.photoBefore : '';
  const after = typeof nt.photoAfter === 'string' ? nt.photoAfter : '';
  const beforeNew = typeof nt.photoBeforeNew === 'string' ? nt.photoBeforeNew : '';
  const afterNew = typeof nt.photoAfterNew === 'string' ? nt.photoAfterNew : '';
  const measurements = measurementsReadHtml(nt);
  if (!notes && !before && !after && !beforeNew && !afterNew && !measurements) return '';
  const photoBox = (photo, kind, badgeClass) => photo
    ? `<div class="plan-box"><span class="badge ${badgeClass}" style="align-self:flex-start">${resultPhotoKindLabel(kind)}</span><div class="meal-photo-preview"><img class="meal-read-photo" src="${esc(photo)}" alt="${resultPhotoKindLabel(kind)}">${planPhotoDeleteBtn(deleteClientId, kind)}</div></div>`
    : '';
  return `
    <div class="client-plan-results">
      <div class="plan-box-head" style="margin-top:14px"><span class="plan-ico">📊</span><h3>${T("النتائج")}</h3></div>
      ${notes ? `<div class="plan-content" style="margin-top:8px">${esc(notes)}</div>` : ''}
      ${before || after || beforeNew || afterNew ? `<div class="plans-grid" style="margin-top:10px">
        ${photoBox(before, 'before', 'green')}
        ${photoBox(after, 'after', 'blue')}
        ${photoBox(beforeNew, 'beforeNew', 'green')}
        ${photoBox(afterNew, 'afterNew', 'blue')}
      </div>` : ''}
      ${measurements}
    </div>`;
}

function clientPlanHtml(c) {
  const nt = c.nutritionTraining;
  /* الإنشاء والتعديل والحذف للكابتن فقط — المدير يعرض فقط */
  const canEdit = S.me.role === 'coach';
  const editBtn = canEdit
    ? `<button class="btn xs outline" data-act="edit-plan" data-id="${esc(c.id)}">${nt ? T('تعديل النظام') : T('إضافة نظام')}</button>`
    : '';
  const deleteBtn = canEdit && nt
    ? `<button class="btn xs danger" data-act="delete-plan" data-id="${esc(c.id)}">${T("حذف النظام")}</button>`
    : '';
  const sendBtn = `<button class="btn xs outline" data-act="send-client" data-id="${esc(c.id)}">${T("إرسال للعميل")}</button>`;
  const headActions = `<span style="display:inline-flex;gap:6px;flex-wrap:wrap">${editBtn}${deleteBtn}${sendBtn}</span>`;
  const clientHead = `
      <div class="plan-client-name">
        <span class="avatar">👤</span>
        <span class="nm">${esc(c.name)}</span>
        ${c.code ? `<span class="code" dir="ltr">${esc(c.code)}</span>` : ''}
        ${c.captainId ? `<span class="cap">${T("الكابتن")}: ${esc(captainName(c.captainId))}</span>` : ''}
      </div>`;
  if (!nt) {
    return `
      <div class="card client-plan-card">
        <div class="card-title">${T("النظام الغذائي والتدريبي")} <span class="spacer"></span>${headActions}</div>
        ${clientHead}
        <div class="note">${T("لم يتم حفظ نظام غذائي أو تدريبي لهذا العميل بعد")}.</div>
      </div>`;
  }
  const updated = nt.updatedAt
    ? `${T("آخر تحديث")}: ${localDateTime(nt.updatedAt)}${nt.updatedBy ? ' · ' + esc(nt.updatedBy) : ''}`
    : '';
  const macros = [
    nt.calories ? `${T("السعرات")}: ${esc(nt.calories)}` : '',
    nt.protein ? `${T("البروتين")}: ${esc(nt.protein)}` : '',
    nt.carbs ? `${T("الكربوهيدرات")}: ${esc(nt.carbs)}` : '',
    nt.fats ? `${T("الدهون")}: ${esc(nt.fats)}` : '',
  ].filter(Boolean);
  return `
    <div class="card client-plan-card">
      <div class="card-title">${T("النظام الغذائي والتدريبي")} <span class="spacer"></span>${headActions}</div>
      ${clientHead}
      <div class="row-sub" style="margin-bottom:10px">
        ${nt.nutritionDate ? `${T("تاريخ النظام")}: ${esc(nt.nutritionDate)}` : ''}
        ${nt.nutritionDate && updated ? ' · ' : ''}
        ${updated}
      </div>
      <div class="plans-grid">
        <section class="plan-box nutrition">
          <div class="plan-box-head"><span class="plan-ico">🥗</span><h3>${T("النظام الغذائي")}</h3></div>
          ${macros.length ? `<div class="plan-badges">${macros.map((b) => `<span class="badge gray">${b}</span>`).join('')}</div>` : ''}
          ${mealsReadHtml(nt, canEdit ? c.id : '')}
          ${nt.captainNotes ? `<div class="plan-content">${esc(nt.captainNotes)}</div>` : ''}
        </section>
        <section class="plan-box training">
          <div class="plan-box-head"><span class="plan-ico">🏋️</span><h3>${T("النظام التدريبي")}</h3></div>
          ${trainingReadHtml(nt)}
        </section>
      </div>
      ${planResultsReadHtml(nt, canEdit ? c.id : '')}
    </div>`;
}

function mealBoxHtml(index, meal) {
  const text = meal && typeof meal.text === 'string' ? meal.text : '';
  const photo = meal && typeof meal.photo === 'string' ? meal.photo : '';
  return `
    <div class="meal-card" data-meal-index="${index}">
      <div class="meal-card-head">
        <strong>${T("وجبة")} ${index + 1}</strong>
        <label class="btn xs outline meal-photo-add">📷 ${T("إضافة صورة")}<input type="file" accept="image/*" data-meal-photo="${index}"></label>
      </div>
      <textarea data-meal-text="${index}" rows="3" maxlength="3000" placeholder="${T("اكتب تفاصيل الوجبة: المكونات، الكميات، البدائل")}...">${esc(text)}</textarea>
      <input type="hidden" data-meal-photo-data="${index}" value="${esc(photo)}">
      <div class="meal-photo-preview-slot">${mealPhotoPreviewHtml(photo, index)}</div>
    </div>`;
}

function mealBoxesHtml(count, existing) {
  if (!count) return T('<div class="meal-empty">اختر عدد الوجبات أولًا لتظهر مربعات الوجبات هنا.</div>');
  const list = existing || [];
  let html = '';
  for (let i = 0; i < count; i++) html += mealBoxHtml(i, list[i] || { text: '', photo: '' });
  return html;
}

function captureMealBoxes() {
  const container = document.getElementById('mealBoxes');
  if (!container) return [];
  return Array.from(container.querySelectorAll('.meal-card')).map((card) => {
    const textEl = card.querySelector('[data-meal-text]');
    const photoEl = card.querySelector('[data-meal-photo-data]');
    return {
      text: textEl ? textEl.value : '',
      photo: photoEl ? photoEl.value : '',
    };
  });
}

function mealsReadHtml(nt, deleteClientId) {
  const parsed = parsePlanMeals(nt);
  if (!parsed.mealCount) return T('<span class="muted">لم تتم إضافة وجبات بعد.</span>');
  return `<div class="meal-list">${Array.from({ length: parsed.mealCount }, (_, index) => {
    const meal = parsed.meals[index] || { text: '', photo: '' };
    return `
      <div class="meal-card meal-read-card">
        <div class="meal-card-head"><strong>${T("وجبة")} ${index + 1}</strong></div>
        ${meal.photo ? `<div class="meal-photo-preview"><img class="meal-read-photo" src="${esc(meal.photo)}" alt="${T("صورة وجبة")} ${index + 1}">${planPhotoDeleteBtn(deleteClientId, 'meal', index)}</div>` : ''}
        <div class="plan-content meal-read-text">${meal.text ? esc(meal.text) : T('<span class="muted">بدون تفاصيل</span>')}</div>
      </div>`;
  }).join('')}</div>`;
}

const TRAINING_DAY_KEYS = ['push', 'pull', 'leg', 'upper', 'lower', 'fullBody', 'cardio', 'custom'];

function parseTrainingPlan(nt) {
  const type = ['ppl', 'upper_lower', 'full_body', 'custom'].includes(nt.trainingType) ? nt.trainingType : '';
  const src = nt.trainingDays && typeof nt.trainingDays === 'object' ? nt.trainingDays : {};
  const days = {};
  const dates = {};
  const sets = {};
  const reps = {};
  TRAINING_DAY_KEYS.forEach((key) => {
    days[key] = typeof src[key] === 'string' ? src[key] : '';
    dates[key + 'Date'] = typeof src[key + 'Date'] === 'string' ? src[key + 'Date'] : '';
    sets[key] = typeof src[key + 'Sets'] === 'string' ? src[key + 'Sets'] : '';
    reps[key] = typeof src[key + 'Reps'] === 'string' ? src[key + 'Reps'] : '';
  });
  return { type, days, dates, sets, reps };
}

let TRAINING_SPLIT_DAYS = {
  ppl: [
    { key: 'push', label: T('Push (دفع)') },
    { key: 'pull', label: T('Pull (سحب)') },
    { key: 'leg', label: T('Leg (أرجل)') },
  ],
  upper_lower: [
    { key: 'upper', label: T('Upper (علوي)') },
    { key: 'lower', label: T('Lower (سفلي)') },
  ],
  full_body: [
    { key: 'fullBody', label: T('Full Body (جسم بالكامل)') },
  ],
  custom: [
    { key: 'custom', label: T('Custom (مخصص)') },
  ],
};

function trainingTypeOptionsHtml(selected) {
  return `<option value="">${T("اختر النظام التدريبي")}</option>
    <option value="ppl" ${selected === 'ppl' ? 'selected' : ''}>Push / Pull / Leg</option>
    <option value="upper_lower" ${selected === 'upper_lower' ? 'selected' : ''}>${T("Upper / Lower (علوي / سفلي)")}</option>
    <option value="full_body" ${selected === 'full_body' ? 'selected' : ''}>${T("Full Body (جسم بالكامل)")}</option>
    <option value="custom" ${selected === 'custom' ? 'selected' : ''}>${T("Custom (مخصص)")}</option>`;
}

function dayCountOptionsHtml(value, from, to) {
  let out = '<option value="">—</option>';
  for (let n = from; n <= to; n += 1) {
    out += `<option value="${n}" ${String(value || '') === String(n) ? 'selected' : ''}>${n}</option>`;
  }
  return out;
}

function trainingDayBoxHtml(day, text, dateVal, setsVal, repsVal) {
  const selectStyle = 'padding: 4px 6px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font-size: 12px;';
  return `
    <div class="meal-card training-day-card" data-training-day="${day.key}">
      <div class="meal-card-head">
        <strong>${day.label}</strong>
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <label style="font-size: 12px; color: var(--muted);">sets</label>
          <select data-training-sets="${day.key}" style="${selectStyle}">${dayCountOptionsHtml(setsVal, 1, 4)}</select>
          <label style="font-size: 12px; color: var(--muted);">reps</label>
          <select data-training-reps="${day.key}" style="${selectStyle}">${dayCountOptionsHtml(repsVal, 6, 30)}</select>
          <label style="font-size: 12px; color: var(--muted);">${T("التاريخ")}:</label>
          <input type="date" data-training-date="${day.key}" value="${esc(dateVal || '')}" style="padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font-size: 12px;">
        </div>
      </div>
      <textarea data-training-text="${day.key}" rows="4" maxlength="5000" placeholder="${T("اكتب تفاصيل")} ${day.label}...">${esc(text || '')}</textarea>
    </div>`;
}

function trainingBoxesHtml(type, existingDays, existingDates, existingSets, existingReps) {
  const list = TRAINING_SPLIT_DAYS[type];
  if (!list) {
    return T('<div class="meal-empty">اختر النظام التدريبي لتظهر مربعات التمارين هنا.</div>');
  }
  const days = existingDays || {};
  const dates = existingDates || {};
  const sets = existingSets || {};
  const reps = existingReps || {};
  return list.map((day) => trainingDayBoxHtml(
    day,
    days[day.key] || '',
    dates[day.key + 'Date'] || '',
    sets[day.key] || '',
    reps[day.key] || '',
  )).join('');
}

function captureTrainingBoxes() {
  const out = {};
  TRAINING_DAY_KEYS.forEach((key) => {
    out[key] = '';
    out[key + 'Date'] = '';
    out[key + 'Sets'] = '';
    out[key + 'Reps'] = '';
  });
  const container = document.getElementById('plansForm') || document.getElementById('trainingBoxes');
  if (!container) return out;
  container.querySelectorAll('[data-training-text]').forEach((el) => {
    const key = el.dataset.trainingText;
    if (key in out) out[key] = el.value;
  });
  container.querySelectorAll('[data-training-date]').forEach((el) => {
    const key = el.dataset.trainingDate + 'Date';
    if (key in out) out[key] = el.value;
  });
  container.querySelectorAll('[data-training-sets]').forEach((el) => {
    const key = el.dataset.trainingSets + 'Sets';
    if (key in out) out[key] = el.value;
  });
  container.querySelectorAll('[data-training-reps]').forEach((el) => {
    const key = el.dataset.trainingReps + 'Reps';
    if (key in out) out[key] = el.value;
  });
  return out;
}

function trainingReadHtml(nt) {
  const plan = parseTrainingPlan(nt);
  const list = TRAINING_SPLIT_DAYS[plan.type];
  const cardioBox = (plan.days.cardio || plan.dates.cardioDate) ? `
      <div class="meal-card meal-read-card">
        <div class="meal-card-head">
          <strong>${T("كارديو (إضافة")})</strong>
          ${plan.dates.cardioDate ? `<span class="badge blue" style="margin-inline-start:auto;">${T("التاريخ")}: ${esc(plan.dates.cardioDate)}</span>` : ''}
        </div>
        <div class="plan-content meal-read-text">${plan.days.cardio ? esc(plan.days.cardio) : T('<span class="muted">بدون تفاصيل</span>')}</div>
      </div>` : '';
  if (list) {
    return `<div class="meal-list">${list.map((day) => {
      const meta = [];
      if (plan.dates[day.key + 'Date']) meta.push(`${T("التاريخ")}: ${esc(plan.dates[day.key + 'Date'])}`);
      if (plan.sets[day.key]) meta.push(`sets: ${esc(plan.sets[day.key])}`);
      if (plan.reps[day.key]) meta.push(`reps: ${esc(plan.reps[day.key])}`);
      const metaBadge = meta.length ? `<span class="badge blue" style="margin-inline-start:auto;">${meta.join(' · ')}</span>` : '';
      return `
      <div class="meal-card meal-read-card">
        <div class="meal-card-head">
          <strong>${day.label}</strong>
          ${metaBadge}
        </div>
        <div class="plan-content meal-read-text">${plan.days[day.key] ? esc(plan.days[day.key]) : T('<span class="muted">بدون تفاصيل</span>')}</div>
      </div>`;
    }).join('')}${cardioBox}</div>`;
  }
  const legacy = nt.training ? `<div class="plan-content">${esc(nt.training)}</div>` : null;
  return cardioBox ? `<div class="meal-list">${cardioBox}</div>` : (legacy || T('<span class="muted">لم تتم إضافة نظام تدريبي بعد.</span>'));
}

function plansHtml() {
  /* إنشاء النظام وتعديله من الكباتن فقط — المدير والريسيبشن للعرض فقط */
  const canEdit = S.me.role === 'coach';
  const isManager = S.me.role === 'manager';
  const list = clients();
  if (S.plansClientId && !list.some((c) => c.id === S.plansClientId)) S.plansClientId = '';
  const chosenId = S.plansClientId || '';
  const client = chosenId ? list.find((c) => c.id === chosenId) : null;
  const nt = (client && client.nutritionTraining) || {};
  const updated = nt.updatedAt
    ? `${T("آخر تحديث")}: ${localDateTime(nt.updatedAt)}${nt.updatedBy ? ' · ' + esc(nt.updatedBy) : ''}`
    : '';
  const parsed = parsePlanMeals(nt);
  const trainingPlan = parseTrainingPlan(nt);

  /* مربع الكابتن: اختيار الكابتن أولًا ثم عرض عملائه فقط */
  if (client && client.captainId && S.plansCaptainId !== client.captainId) S.plansCaptainId = client.captainId;
  const allCaptains = captains();
  const captainOptions = isManager ? allCaptains : allCaptains.filter((c) => c.id === S.me.refId);
  if (S.plansCaptainId && !captainOptions.some((c) => c.id === S.plansCaptainId)) S.plansCaptainId = '';
  const chosenCaptainId = S.plansCaptainId || '';
  const hasPlan = (c) => !!c.nutritionTraining;
  const captainClientsOf = (id) => list.filter((c) => c.captainId === id && (canEdit || hasPlan(c) || c.id === chosenId));
  const captainClients = chosenCaptainId ? captainClientsOf(chosenCaptainId) : [];
  const selectorHtml = `
    <div class="field" style="margin-bottom:12px">
      <label for="planCaptainSelect">${T("الكابتن")}</label>
      <select id="planCaptainSelect" class="chip-select" style="width:100%">
        <option value="">— ${T("اختر الكابتن")} —</option>
        ${captainOptions.map((c) => {
          const n = captainClientsOf(c.id).length;
          return `<option value="${esc(c.id)}" ${chosenCaptainId === c.id ? 'selected' : ''}>${esc(c.name)} (${n} ${T("عميل")})</option>`;
        }).join('')}
      </select>
    </div>
    ${chosenCaptainId ? `
    <div class="field" style="margin-bottom:12px">
      <label for="planClientSelect">${T("العميل")}</label>
      <select id="planClientSelect" class="chip-select" style="width:100%">
        <option value="">— ${T("اختر العميل")} —</option>
        ${captainClients.map((c) => `<option value="${esc(c.id)}" ${chosenId === c.id ? 'selected' : ''}>${esc(c.name)} (${esc(c.code || T('بدون كود'))})</option>`).join('')}
      </select>
      ${!canEdit && !captainClients.length
        ? `<div class="note">${T("لا يوجد عملاء لهذا الكابتن تم إنشاء نظام لهم بعد")}</div>` : ''}
    </div>` : `<div class="note">${T("اختر الكابتن أولًا لعرض عملائه")}</div>`}`;

  if (!canEdit) {
    return `
      <div class="card plans-panel">
        <div class="card-title">${T("النظام الغذائي والنظام التدريبي")}</div>
        ${selectorHtml}
        <div class="note">${isManager
          ? T("للعرض فقط — الأنظمة ينشئها الكباتن. يمكنك مشاهدة الأنظمة المعموله من كل الكباتن، أما الإنشاء والتعديل فمن الكابتن")
          : T("للعرض فقط — التعديل متاح للكباتن")}.</div>
      </div>
      ${client
        ? clientPlanHtml(client)
        : `<div class="card"><div class="empty">${T("اختر الكابتن ثم العميل لعرض نظامه الغذائي والتدريبي")}</div></div>`}`;
  }

  if (!client) {
    return `
      <div class="card plans-panel">
        <div class="card-title">${T("النظام الغذائي والنظام التدريبي")}</div>
        ${selectorHtml}
        <div class="note">${T("اختر الكابتن ثم العميل أولًا لعرض أو إضافة نظامه الغذائي والتدريبي. يتم حفظ النظام داخل ملف العميل ويظهر في صفحة العملاء")}.</div>
      </div>`;
  }

  return `
    <div class="card plans-panel">
      <div class="card-title">${T("النظام الغذائي والنظام التدريبي")}</div>
      ${selectorHtml}
      <div class="plan-client-name">
        <span class="avatar">👤</span>
        <span class="nm">${esc(client.name)}</span>
        ${client.code ? `<span class="code" dir="ltr">${esc(client.code)}</span>` : ''}
        ${client.captainId ? `<span class="cap">${T("الكابتن")}: ${esc(captainName(client.captainId))}</span>` : ''}
      </div>
      <div class="note" style="margin-bottom:12px">${T("اختر عدد الوجبات واكتب تفاصيل كل وجبة مع إمكانية إضافة صورة، واختر النظام التدريبي (push / pull / leg) ثم اكتب تفاصيل كل يوم، واضغط حفظ. يتم حفظ النظام داخل ملف العميل ويظهر لكل الحسابات فورًا")}.</div>
      <form id="plansForm">
        <div class="plans-grid">
          <section class="plan-box nutrition">
            <div class="plan-box-head"><span class="plan-ico">🥗</span><h3>${T("النظام الغذائي")}</h3></div>
            <div class="field">
              <label>${T("التاريخ")}</label><input type="date" name="nutritionDate" value="${esc(nt.nutritionDate || '')}">
            </div>
            <div class="field meal-count-field">
              <label for="mealCount">${T("عدد الوجبات")}</label>
              <select id="mealCount" name="mealCount">${mealCountOptionsHtml(parsed.mealCount)}</select>
            </div>
            <div id="mealBoxes" class="meal-list">${mealBoxesHtml(parsed.mealCount, parsed.meals)}</div>
            <div class="field"><label>${T("السعرات")}</label><input name="calories" value="${esc(nt.calories || '')}"></div>
            <div class="field"><label>${T("البروتين")}</label><input name="protein" value="${esc(nt.protein || '')}"></div>
            <div class="field"><label>${T("الكربوهيدرات")}</label><input name="carbs" value="${esc(nt.carbs || '')}"></div>
            <div class="field"><label>${T("الدهون")}</label><input name="fats" value="${esc(nt.fats || '')}"></div>
            <div class="field"><label>${T("ملاحظات الكابتن")}</label><textarea name="captainNotes">${esc(nt.captainNotes || '')}</textarea></div>
          </section>
          <section class="plan-box training">
            <div class="plan-box-head"><span class="plan-ico">🏋️</span><h3>${T("النظام التدريبي")}</h3></div>
            <div class="field meal-count-field">
              <label for="trainingType">${T("النظام التدريبي")}</label>
              <select id="trainingType" name="trainingType">${trainingTypeOptionsHtml(trainingPlan.type)}</select>
            </div>
            <div id="trainingBoxes" class="meal-list">${trainingBoxesHtml(trainingPlan.type, trainingPlan.days, trainingPlan.dates, trainingPlan.sets, trainingPlan.reps)}</div>
            <div class="field" style="margin-top:12px;">
              <label>${T("كارديو (إضافة")})</label>
              <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 6px;">
                <label style="font-size: 12px; color: var(--muted);">${T("التاريخ")}:</label>
                <input type="date" data-training-date="cardio" value="${esc(trainingPlan.dates.cardioDate || '')}" style="padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font-size: 12px;">
              </div>
              <textarea data-training-text="cardio" rows="3" maxlength="5000" placeholder="${T("اكتب تفاصيل الكارديو")}...">${esc(trainingPlan.days.cardio || '')}</textarea>
            </div>
          </section>
        </div>
        <div class="plans-grid" style="margin-top:15px">
           <section class="card plan-box">
             <div class="plan-box-head"><h3>${T("النتائج")}</h3></div>
             <div class="field">
               <label>${T("ملاحظات النتائج")}</label><textarea name="resultsNotes">${esc(nt.resultsNotes || '')}</textarea>
             </div>
             <div class="field">
               <label>inbody</label>
               <label class="btn xs outline">📷 ${T("رفع صورة")}
                 <input type="file" accept="image/*" data-result-photo="before" style="display:none">
               </label>
               <input type="hidden" name="photoBefore" value="${esc(nt.photoBefore || '')}">
               <div class="result-photo-preview" data-result-photo-preview="before">${resultPhotoPreviewHtml(nt.photoBefore || '', 'before')}</div>
             </div>
             <div class="field">
               <label>inbody</label>
               <label class="btn xs outline">📷 ${T("رفع صورة")}
                 <input type="file" accept="image/*" data-result-photo="after" style="display:none">
               </label>
               <input type="hidden" name="photoAfter" value="${esc(nt.photoAfter || '')}">
               <div class="result-photo-preview" data-result-photo-preview="after">${resultPhotoPreviewHtml(nt.photoAfter || '', 'after')}</div>
             </div>
             <div class="field">
               <label>before</label>
               <label class="btn xs outline">📷 ${T("رفع صورة")}
                 <input type="file" accept="image/*" data-result-photo="beforeNew" style="display:none">
               </label>
               <input type="hidden" name="photoBeforeNew" value="${esc(nt.photoBeforeNew || '')}">
               <div class="result-photo-preview" data-result-photo-preview="beforeNew">${resultPhotoPreviewHtml(nt.photoBeforeNew || '', 'beforeNew')}</div>
             </div>
             <div class="field">
               <label>after</label>
               <label class="btn xs outline">📷 ${T("رفع صورة")}
                 <input type="file" accept="image/*" data-result-photo="afterNew" style="display:none">
               </label>
               <input type="hidden" name="photoAfterNew" value="${esc(nt.photoAfterNew || '')}">
               <div class="result-photo-preview" data-result-photo-preview="afterNew">${resultPhotoPreviewHtml(nt.photoAfterNew || '', 'afterNew')}</div>
             </div>
             <div class="field" style="margin-top:15px;">
               <button class="btn" type="button" style="width:100%;" id="analyzeInbodyBtn">${T("تحليل الصورة بذكاء اصطناعي")}</button>
               <div id="analyzeResult" class="analyze-result" style="display:none; margin-top:10px;"></div>
             </div>
           </section>
           <section class="card plan-box">
             <div class="plan-box-head"><span class="plan-ico">📐</span><h3>${T("المقاسات")}</h3></div>
             <div class="field">
               <label>${T("السن")}</label>
               <input data-measure="age" value="${esc((nt.measurements && nt.measurements.age) || '')}" inputmode="decimal" placeholder="${T("بالسنوات")}">
             </div>
             <div style="display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-top:10px;">
               ${['before', 'after'].map((side) => `
               <div>
                 <div style="text-align:center; margin-bottom:8px;">
                   <span class="badge ${side === 'before' ? 'green' : 'blue'}" style="font-size:13px; padding:5px 16px;">${side}</span>
                 </div>
                 ${MEASUREMENT_SIDE_FIELDS.map(({ key, label }) => `
                 <div class="field">
                   <label>${label}</label>
                   <input data-measure-side="${side}" data-measure-key="${key}" value="${esc(measurementSide(nt, side)[key] || '')}" inputmode="decimal" placeholder="${T("سم")}">
                 </div>`).join('')}
               </div>`).join('')}
             </div>
           </section>
        </div>
        <div class="plans-actions">
          <button class="btn" type="submit" id="plansSaveButton">${T("حفظ النظامين")}</button>
          <button class="btn outline" type="button" data-act="send-client" data-id="${esc(client.id)}">${T("إرسال النظام وجلسات البرايفت للعميل")}</button>
          ${client.nutritionTraining ? `<button class="btn danger" type="button" data-act="delete-plan" data-id="${esc(client.id)}">${T("حذف النظام")}</button>` : ''}
          ${updated ? `<span class="muted small">${updated}</span>` : ''}
        </div>
      </form>
    </div>`;
}

function activityHtml() {
  const isStaff = (account) => account.role === 'coach' || account.role === 'reception';

  /* ملخص آخر نشاط لكل حساب */
  const accounts = (S.state.accounts || [])
    .filter(isStaff)
    .filter((account) => S.activityRole === 'all' || account.role === S.activityRole)
    .sort((a, b) => (b.lastActivityAt || '').localeCompare(a.lastActivityAt || ''));
  const rows = accounts.map((account) => `
    <div class="activity-row">
      <div class="activity-user">${esc(account.name)}<span class="badge ${account.role === 'coach' ? 'blue' : 'green'}">${roleLabel(account.role)}</span></div>
      <div><small>${T("آخر نشاط")}</small><strong>${esc(tLabel(account.lastActivityLabel || 'لم يسجل نشاطًا بعد'))}</strong><span>${localDateTime(account.lastActivityAt)}</span></div>
      <div><small>${T("آخر تسجيل")}</small><strong>${esc(tLabel(account.lastRegistrationLabel || 'لا يوجد تسجيل بعد'))}</strong><span>${localDateTime(account.lastRegistrationAt)}</span></div>
    </div>`).join('');

  /* السجل الكامل لكل عملية (دخول/خروج/إضافة/تعديل/حذف) */
  const members = (S.state.accounts || []).filter(isStaff)
    .filter((account) => S.logRole === 'all' || account.role === S.logRole);
  const logUser = members.some((account) => account.id === S.logUser) ? S.logUser : 'all';
  const typeOptions = [
    ['all', 'الكل'],
    ['login', 'تسجيل الدخول'],
    ['logout', 'تسجيل الخروج'],
    ['attendance', 'الحضور'],
    ['client', 'العملاء'],
    ['floorReport', 'تقرير الفلور'],
    ['nutritionTraining', 'النظام الغذائي والتدريبي'],
    ['account', 'تغيير الرقم السري'],
  ];
  const logs = (Array.isArray(S.state.activityLog) ? S.state.activityLog : [])
    .filter((entry) => S.logRole === 'all' || entry.role === S.logRole)
    .filter((entry) => logUser === 'all' || entry.accountId === logUser)
    .filter((entry) => S.logType === 'all' || String(entry.op || '').split('.')[0] === S.logType);
  const shown = logs.slice(0, S.logLimit);
  const logRows = shown.map((entry) => {
    const meta = [entry.detail || '', entry.count ? entry.count + ' ' + T('عميل') : '']
      .filter(Boolean).map(esc).join(' · ');
    return `
    <div class="log-row">
      <div class="log-time">${localDateTime(entry.at)}</div>
      <div class="log-user">${esc(entry.name)}<span class="badge ${entry.role === 'coach' ? 'blue' : 'green'}">${roleLabel(entry.role)}</span></div>
      <div class="log-act"><strong>${esc(tLabel(entry.label))}</strong>${meta ? `<span>${meta}</span>` : ''}</div>
    </div>`;
  }).join('');
  const moreBtn = logs.length > shown.length
    ? `<button class="btn outline" type="button" id="activityLogMore">${T("عرض المزيد")} (${logs.length - shown.length})</button>`
    : '';

  /* محاولات الدخول الفاشلة */
  const fails = (Array.isArray(S.state.loginLog) ? S.state.loginLog : []).slice(0, 50);
  const failRows = fails.map((f) => `
    <div class="log-row">
      <div class="log-time">${localDateTime(f.at)}</div>
      <div class="log-user">${esc(f.name || '—')}</div>
      <div class="log-act">
        <strong class="log-bad">${f.reason === 'wrongPin' ? T("رقم سري خاطئ") : T("اسم غير موجود")}</strong>
        <span>${T("عنوان الجهاز")}: ${esc(f.ip || '—')}</span>
      </div>
    </div>`).join('');

  return `
    <div class="card">
      <div class="card-title">${T("سجل النشاط الكامل")}</div>
      <div class="note">${T("كل عمليات الدخول والتعديل والحذف للكباتن وموظفي الريسيبشن")}.</div>
      <div class="toolbar">
        <select id="activityLogRole" class="chip-select">
          <option value="all" ${S.logRole === 'all' ? 'selected' : ''}>${T("الكل")}</option>
          <option value="coach" ${S.logRole === 'coach' ? 'selected' : ''}>${T("الكباتن")}</option>
          <option value="reception" ${S.logRole === 'reception' ? 'selected' : ''}>${T("الريسيبشن")}</option>
        </select>
        <select id="activityLogUser" class="chip-select">
          <option value="all" ${logUser === 'all' ? 'selected' : ''}>${T("كل المستخدمين")}</option>
          ${members.map((account) => `<option value="${esc(account.id)}" ${logUser === account.id ? 'selected' : ''}>${esc(account.name)}</option>`).join('')}
        </select>
        <select id="activityLogType" class="chip-select">
          ${typeOptions.map(([value, label]) => `<option value="${value}" ${S.logType === value ? 'selected' : ''}>${T(label)}</option>`).join('')}
        </select>
      </div>
      ${logRows || T('<div class="empty">لا يوجد نشاط مطابق</div>')}
      ${moreBtn ? `<div class="row-actions" style="justify-content:center;margin-top:10px">${moreBtn}</div>` : ''}
    </div>
    <div class="card">
      <div class="row-actions" style="align-items:center;margin-bottom:12px">
        <div style="flex:1"><div class="card-title" style="margin:0">${T("آخر نشاط وتسجيل")}</div><div class="muted small">${T("للكباتن وموظفي الريسيبشن")}</div></div>
        <select id="activityRoleFilter" class="chip-select">
          <option value="all" ${S.activityRole === 'all' ? 'selected' : ''}>${T("الكل")}</option>
          <option value="coach" ${S.activityRole === 'coach' ? 'selected' : ''}>${T("الكباتن")}</option>
          <option value="reception" ${S.activityRole === 'reception' ? 'selected' : ''}>${T("الريسيبشن")}</option>
        </select>
      </div>
      ${rows || T('<div class="empty">لا توجد حسابات كباتن أو ريسيبشن</div>')}
    </div>
    <div class="card">
      <div class="card-title">${T("محاولات دخول فاشلة")}</div>
      <div class="note">${T("محاولات دخول بخطأ في الاسم أو الرقم السري — لمراقبة أي محاولة اختراق")}.</div>
      ${failRows || T('<div class="empty">لا توجد محاولات دخول فاشلة</div>')}
    </div>`;
}

function rotationHtml() {
  const isManager = S.me.role === 'manager';
  const rows = (S.state.rotation || []).map((captain, index) => {
    const included = captain.included && captain.active;
    return `
    <div class="rotation-row" data-id="${esc(captain.id)}">
      <div class="rotation-summary">
        <div class="rotation-name"><span class="rotation-position">${index + 1}</span>${esc(captain.name)}
          ${captain.active ? '' : T('<span class="badge gray">الحساب موقوف</span>')}
        </div>
        <div class="mr-sub">${captain.monthlyCount !== undefined
          ? `${T("الموزّع هذا الشهر")}: <b>${captain.monthlyCount}</b> ${T("عميل")} · ${T("الإجمالي")}: <b>${captain.totalCount || 0}</b>`
          : included ? T('ضمن قائمة التوزيع') : T('مستبعد من التوزيع')}</div>
      </div>
      <label class="rotation-toggle"><input type="checkbox" data-rotation-included ${included ? 'checked' : ''} ${captain.active ? '' : 'disabled'}> ${T("ضمن التوزيع")}</label>
      <div class="rotation-order">
        <button class="btn xs outline" type="button" data-rotation-move="up" aria-label="${T("تقديم الكابتن")}" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn xs outline" type="button" data-rotation-move="down" aria-label="${T("تأخير الكابتن")}" ${index === S.state.rotation.length - 1 ? 'disabled' : ''}>↓</button>
      </div>
    </div>`;
  }).join('');
  const assignedClients = rotationClients()
    .filter((client) => isManager || client.captainId === S.me.refId)
    .sort((a, b) => String(b.distributedAt || b.createdAt || '').localeCompare(String(a.distributedAt || a.createdAt || '')));
  const visibleCaptains = (S.state.rotation || []).filter((captain) => isManager || captain.id === S.me.refId);
  const captainIds = new Set(visibleCaptains.map((captain) => captain.id));
  const captainGroups = visibleCaptains.map((captain) => {
    const captainClients = assignedClients.filter((client) => client.captainId === captain.id);
    return `
      <section class="rotation-captain-group">
        <div class="rotation-captain-group-head">
          <strong>${esc(captain.name)}</strong>
          <span class="badge">${captainClients.length} ${T("عميل")}</span>
        </div>
        <div class="rotation-client-group-list">
          ${captainClients.map((client) => rotationClientRowHtml(client, isManager)).join('') ||
            T('<div class="rotation-client-empty">لا يوجد عملاء موزّعون لك حتى الآن</div>')}
        </div>
      </section>`;
  }).join('');
  const unassignedClients = isManager
    ? assignedClients.filter((client) => !captainIds.has(client.captainId))
    : [];
  const unassignedGroup = unassignedClients.length ? `
    <section class="rotation-captain-group">
      <div class="rotation-captain-group-head">
        <strong>${T("عملاء بدون كابتن")}</strong>
        <span class="badge">${unassignedClients.length} ${T("عميل")}</span>
      </div>
      <div class="rotation-client-group-list">${unassignedClients.map((client) => rotationClientRowHtml(client, true)).join('')}</div>
    </section>` : '';

  /* مربع اختيار كابتن: عدد عملائه الموزّعين + قائمة أسمائهم */
  const pickChoices = visibleCaptains
    .map((captain) => ({
      id: captain.id,
      name: captain.name,
      count: assignedClients.filter((client) => client.captainId === captain.id).length,
    }));
  if (S.rotationPick !== 'all' && !pickChoices.some((choice) => choice.id === S.rotationPick)) {
    S.rotationPick = 'all';
  }
  const pickedChoice = pickChoices.find((choice) => choice.id === S.rotationPick) || null;
  const pickedClients = pickedChoice
    ? assignedClients.filter((client) => client.captainId === pickedChoice.id)
    : [];
  const pickOptions = [
    `<option value="all" ${S.rotationPick === 'all' ? 'selected' : ''}>${T("— اختر كابتن —")}</option>`,
    ...pickChoices.map((choice) =>
      `<option value="${esc(choice.id)}" ${S.rotationPick === choice.id ? 'selected' : ''}>${esc(choice.name)} (${choice.count})</option>`),
  ].join('');
  const pickBody = !pickedChoice
    ? `<div class="rotation-pick-hint">${T("اختر كابتنًا لعرض عدد عملائه الموزّعين وقائمتهم")}</div>`
    : `
      <div class="rotation-pick-count">
        <span class="n">${pickedClients.length}</span>
        <span class="l">${T("عميل موزّع على")} ${esc(pickedChoice.name)}</span>
      </div>
      <div class="rotation-pick-list">
        ${pickedClients.map((client, index) => {
          const sub = rotationSubscribedClient(client);
          return `
          <div class="rotation-pick-item ${sub ? 'is-subscribed' : ''}">
            <span class="idx">${index + 1}</span>
            <span class="nm">${esc(client.name)}
              ${sub ? `<span class="rotation-private"><span class="dot"></span>${T("اشترك برايفت")} · ${T("عدد الجلسات")}: ${Number(sub.sessions) || 0}</span>` : ''}
            </span>
            <span class="dt">${client.distributedAt || client.createdAt ? dateValue(fmtShort(client.distributedAt || client.createdAt)) : T('—')}</span>
          </div>`;
        }).join('') ||
          `<div class="rotation-client-empty">${T("لا يوجد عملاء موزّعون على هذا الكابتن")}</div>`}
      </div>`;
  /* ---------------------------------------------------- تحليل الروتيشن */
  const anFrom = S.analysisFrom || '';
  const anTo = S.analysisTo || '';
  if (S.analysisCap !== 'all' && !visibleCaptains.some((captain) => captain.id === S.analysisCap)) {
    S.analysisCap = 'all';
  }
  const anCaptain = visibleCaptains.find((captain) => captain.id === S.analysisCap) || null;
  const anInRange = assignedClients.filter((client) => {
    const date = client.distributedAt || client.createdAt || '';
    if (anCaptain && client.captainId !== anCaptain.id) return false;
    if (!date) return false;
    if (anFrom && date < anFrom) return false;
    if (anTo && date > anTo) return false;
    return true;
  });
  const anSubscribed = anInRange.filter((client) => rotationSubscribedClient(client));
  const anNotSubscribed = anInRange.length - anSubscribed.length;
  const anOptions = [
    `<option value="all" ${S.analysisCap === 'all' ? 'selected' : ''}>${T("كل الكباتن")}</option>`,
    ...visibleCaptains.map((captain) =>
      `<option value="${esc(captain.id)}" ${S.analysisCap === captain.id ? 'selected' : ''}>${esc(captain.name)}</option>`),
  ].join('');
  const anList = anSubscribed.map((client, index) => {
    const sub = rotationSubscribedClient(client);
    const renewed = clientRenewedInPeriod(sub, anFrom, anTo);
    return `
      <div class="analysis-row ${renewed ? '' : 'no-renew'}">
        <span class="idx">${index + 1}</span>
        <span class="nm">${esc(client.name)}</span>
        ${client.clientId ? `<span class="cd" dir="ltr">${T("ID")}: ${esc(client.clientId)}</span>` : ''}
        <span class="ss">${T("عدد الجلسات")}: <b>${Number(sub.sessions) || 0}</b></span>
        <span class="rn">${renewed ? T("جدّد خلال الفترة") : T("لم يجدّد خلال الفترة")}</span>
      </div>`;
  }).join('');
  const anBody = !anInRange.length
    ? `<div class="rotation-pick-hint">${T("لا يوجد عملاء موزّعون في هذه الفترة")}</div>`
    : `
      <div class="analysis-stats">
        <div class="stat"><span class="n">${anInRange.length}</span><span class="l">${T("إجمالي العملاء الموزّعين")}</span></div>
        <div class="stat ok"><span class="n">${anSubscribed.length}</span><span class="l">${T("اشتركوا برايفت")}</span></div>
        <div class="stat no"><span class="n">${anNotSubscribed}</span><span class="l">${T("لم يشتركوا")}</span></div>
      </div>
      ${anSubscribed.length ? `
        <div class="analysis-list-title">${T("قائمة المشتركين برايفت")} <span class="badge">${anSubscribed.length}</span></div>
        <div class="analysis-list">${anList}</div>` : ''}`;
  const analysisPanel = isManager ? `
      <section class="card rotation-analysis">
        <div class="card-title">${T("تحليل الروتيشن")}</div>
        <div class="note">${T("اختر الكابتن والفترة الزمنية لمعرفة إجمالي العملاء الموزّعين، وكم منهم اشترك برايفت وكم لم يشترك.")}</div>
        <div class="analysis-controls" id="analysisControls">
          <div class="field">
            <label for="anCaptain">${T("الكابتن")}</label>
            <select id="anCaptain">${anOptions}</select>
          </div>
          <div class="field">
            <label for="anFrom">${T("من تاريخ")}</label>
            <input id="anFrom" type="date" value="${esc(anFrom)}">
          </div>
          <div class="field">
            <label for="anTo">${T("إلى تاريخ")}</label>
            <input id="anTo" type="date" value="${esc(anTo)}">
          </div>
        </div>
        <div class="analysis-body">${anBody}</div>
      </section>` : '';

  const settingsPanel = isManager ? `
      <section class="card rotation-panel">
        <div class="card-title">${T("إعدادات روتيشن العملاء الجدد")}</div>
        <div class="note">${T("رتّب الكباتن وحدّد المشاركين في التوزيع. تُستخدم القائمة عند التوزيع التلقائي، مع استمرار إمكانية اختيار كابتن يدويًا")}.</div>
        <div class="rotation-list">${rows || T('<div class="empty">لا يوجد كباتن في القائمة</div>')}</div>
        <div class="rotation-actions">
          <button class="btn sm outline" type="button" data-act="rotation-add">＋ ${T("إضافة كابتن")}</button>
          <button class="btn sm" type="button" data-act="rotation-save">${T("حفظ إعدادات الروتيشن")}</button>
        </div>
      </section>` : '';
  return `
    <div class="rotation-view">
      ${settingsPanel}
      ${analysisPanel}

      <section class="card rotation-clients-panel">
        <div class="rotation-clients-heading">
          <div>
            <div class="card-title">${T("عملاء الروتيشن")} <span class="badge">${assignedClients.length}</span></div>
            <div class="muted small">${isManager
              ? T('سجلات الروتيشن الموزّعة، مجمّعة في مربع لكل كابتن.')
              : T('تظهر هنا سجلات الروتيشن الموزّعة لك فقط.')}</div>
          </div>
        </div>
        <div class="rotation-pick">
          <div class="rotation-pick-head">
            <label for="rotationPick">${T("عرض عملاء كابتن")}</label>
            <select id="rotationPick" class="chip-select">${pickOptions}</select>
          </div>
          <div class="rotation-pick-body">${pickBody}</div>
        </div>
        ${isManager && rotationClients().some((client) => !client.phone)
          ? `<div class="note phone-backfill-note">${rotationClients().filter((client) => !client.phone).length} ${T("عميل روتيشن بلا رقم هاتف. يمكن استكمال الأرقام المتاحة من تعديل بياناته")}.</div>` : ''}
        <div class="rotation-client-groups">
          ${captainGroups || T('<div class="empty">لا يوجد عملاء موزّعون</div>')}
          ${unassignedGroup}
        </div>
        ${isManager ? `
          <div class="rotation-actions">
            <button class="btn sm" type="button" data-act="rotation-add-client">＋ ${T("إضافة سجل روتيشن")}</button>
            ${rotationClients().length ? T('<button class="btn sm danger" type="button" data-act="rotation-clear-all">تفريغ قائمة الروتيشن</button>') : ''}
          </div>` : ''}
      </section>
    </div>`;
}

function rotationClientRowHtml(client, isManager) {
  const distributedAt = client.distributedAt || client.createdAt || '';
  const sub = rotationSubscribedClient(client);
  const subBadge = sub ? `
    <span class="rotation-private" title="${T("اشترك في قسم العملاء - برايفت")}">
      <span class="dot"></span>${T("اشترك برايفت")} · ${T("عدد الجلسات")}: ${Number(sub.sessions) || 0}
    </span>` : '';
  return `
    <div class="rotation-client-row ${sub ? 'is-subscribed' : ''}">
      <div class="rotation-client-info">
        <strong>${esc(client.name)}</strong>
        ${subBadge}
        <div class="rotation-client-meta">
          <span dir="ltr">${esc(client.phone || T('لا يوجد رقم هاتف'))}</span>
          ${client.clientId ? `<span class="rotation-client-id" dir="ltr">${T("ID")}: ${esc(client.clientId)}</span>` : ''}
        </div>
        <small>${T("تاريخ التوزيع")}: ${distributedAt ? dateValue(fmtShort(distributedAt)) : T('غير محدد')}</small>
      </div>
      ${isManager ? `<div class="rotation-client-actions">
        <button class="btn xs outline" type="button" data-act="edit-rotation-client" data-id="${esc(client.id)}">${T("تعديل")}</button>
        <button class="btn xs danger" type="button" data-act="del-rotation-client" data-id="${esc(client.id)}">${T("حذف")}</button>
      </div>` : ''}
    </div>`;
}

/* --------------------------------------------------------------- manage */
function manageHtml() {
  const tabs = [
    ['captains', T('الكباتن')],
    ['reception', T('الريسيبشن')],
    ['activity', T('النشاط والتسجيل')],
    ['accounts', T('الحسابات')],
    ['settings', T('الإعدادات')],
    ['data', T('النسخ والتصدير')],
    ['deletionLog', T('سجل الحذف')],
    ['expiring', T('الجلسات المنتهية قريبًا')],
    ['trash', T('سلة المهملات')],
  ];

  let body = '';
  if (S.mtab === 'captains') body = captainsMgrHtml();
  else if (S.mtab === 'reception') body = receptionMgrHtml();
  else if (S.mtab === 'activity') body = activityHtml();
  else if (S.mtab === 'accounts') body = accountsMgrHtml();
  else if (S.mtab === 'settings') body = settingsMgrHtml();
  else if (S.mtab === 'data') body = dataMgrHtml();
  else if (S.mtab === 'deletionLog') body = deletionLogMgrHtml();
  else if (S.mtab === 'expiring') body = expiringClientsHtml();
  else if (S.mtab === 'trash') body = trashMgrHtml();

  return `
    <div class="tabs">
      ${tabs.map(([k, l]) => `<button data-act="mtab" data-k="${k}" class="${S.mtab === k ? 'active' : ''}">${l}</button>`).join('')}
    </div>
    ${body}`;
}

/* لوحة العملاء الذين تنتهي جلساتهم قريبًا (خلال 7 أيام أو منتهية) */
function expiringClientsHtml() {
  const items = expiryAlerts();
  const expiredCount = items.filter((x) => x.days < 0).length;
  const soonCount = items.length - expiredCount;
  const noPhoneCount = items.filter((x) => !x.c.phone).length;

  const rows = items.map(({ c, days }) => {
    const chip = expiryChip(days);
    return `
      <tr>
        <td><strong>${esc(c.name)}</strong></td>
        <td>${esc(c.phone || '—')}</td>
        <td>${esc(captainName(c.captainId))}</td>
        <td>${dateValue(fmtShort(c.subEnd))}</td>
        <td><span class="badge ${chip.cls}">${chip.label} (${days} ${T('يوم')})</span></td>
        <td><button class="btn xs outline" type="button" data-act="open-client" data-id="${c.id}">${T('فتح')}</button></td>
      </tr>`;
  }).join('');

  const cards = items.map(({ c, days }) => {
    const chip = expiryChip(days);
    return `
      <div class="cmp-card">
        <div class="top"><span class="nm">${esc(c.name)}</span><span class="badge ${chip.cls}">${chip.label} (${days} ${T('يوم')})</span></div>
        <div class="row-sub">${esc(captainName(c.captainId))}${c.phone ? ' · ' + esc(c.phone) : ''}</div>
        <div class="row-sub">${T('ينتهي')}: ${dateValue(fmtShort(c.subEnd))}</div>
        <div style="margin-top:8px"><button class="btn xs outline" type="button" data-act="open-client" data-id="${c.id}">${T('فتح')}</button></div>
      </div>`;
  }).join('');

  const empty = `<div class="empty"><div class="big">✅</div>${T('لا توجد جلسات منتهية أو قريبة من الانتهاء')}</div>`;

  return `
    <div class="card">
      <div class="card-title">${T('الجلسات المنتهية أو المنتهية خلال 7 أيام')}</div>
      <div class="note">${T('يعرض العملاء الذين انتهت باقتهم أو تنتهي خلال أسبوع، مرتبين من الأقرب انتهاءً')}.</div>
      ${noPhoneCount ? `<div class="note phone-backfill-note">⚠️ ${noPhoneCount} ${T('من هؤلاء العملاء بلا رقم هاتف — لا يمكن مراسلتهم. حدّث أرقامهم من تعديل بيانات العميل')}.</div>` : ''}
      <div class="stats" style="grid-template-columns:1fr 1fr 1fr">
        <div class="stat"><div class="n">${items.length}</div><div class="l">${T('الإجمالي')}</div></div>
        <div class="stat red"><div class="n">${expiredCount}</div><div class="l">${T('منتهية')}</div></div>
        <div class="stat green"><div class="n">${soonCount}</div><div class="l">${T('تنتهي قريبًا')}</div></div>
      </div>
      ${items.length ? `
      <div class="table-wrap desk">
        <table class="cmp">
          <thead>
            <tr>
              <th>${T('العميل')}</th>
              <th>${T('الهاتف')}</th>
              <th>${T('الكابتن')}</th>
              <th>${T('تاريخ الانتهاء')}</th>
              <th>${T('الحالة')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="cmp-cards">${cards}</div>` : empty}
    </div>`;
}

/* سلة مهملات العملاء المحذوفين — متاحة للمدير، وتُحذف نهائيًا بعد 30 يومًا */
function trashMgrHtml() {
  const items = (S.state.clientTrash || []).slice().sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
  const daysLeft = (deletedAt) => {
    const t = Date.parse(deletedAt || '');
    if (!isFinite(t)) return null;
    return Math.max(0, Math.ceil((t + 30 * 86400000 - Date.now()) / 86400000));
  };

  const rows = items.map((it) => {
    const dl = daysLeft(it.deletedAt);
    return `
      <tr>
        <td><strong>${esc(it.name || '—')}</strong></td>
        <td>${esc(it.phone || '—')}</td>
        <td>${esc(captainName(it.captainId))}</td>
        <td>${it.deletedAt ? dateValue(fmtDate(it.deletedAt)) : '—'}</td>
        <td><span class="badge ${dl !== null && dl <= 3 ? 'danger' : 'amber'}">${dl !== null ? dl + ' ' + T('يوم متبقي') : '—'}</span></td>
        <td><button class="btn xs success" type="button" data-act="restore-client" data-id="${it.id}">${T('استعادة')}</button></td>
      </tr>`;
  }).join('');

  const cards = items.map((it) => {
    const dl = daysLeft(it.deletedAt);
    return `
      <div class="cmp-card">
        <div class="top"><span class="nm">${esc(it.name || '—')}</span><span class="badge ${dl !== null && dl <= 3 ? 'danger' : 'amber'}">${dl !== null ? dl + ' ' + T('يوم متبقي') : ''}</span></div>
        <div class="row-sub">${esc(captainName(it.captainId))}${it.phone ? ' · ' + esc(it.phone) : ''}</div>
        <div class="row-sub">${T('حُذف في')}: ${it.deletedAt ? dateValue(fmtDate(it.deletedAt)) : '—'}</div>
        <div style="margin-top:8px"><button class="btn xs success" type="button" data-act="restore-client" data-id="${it.id}">${T('استعادة')}</button></div>
      </div>`;
  }).join('');

  return `
    <div class="card">
      <div class="card-title">🗑️ ${T('سلة مهملات العملاء')} (${items.length})</div>
      <div class="note">${T('العملاء المحذوفون يُحتفظ بهم هنا 30 يومًا ثم يُحذفون نهائيًا. إعادة العميل تستعيده بكل بياناته وحضوره ومدفوعاته')}.</div>
      ${items.length ? `
      <div class="table-wrap desk">
        <table class="cmp">
          <thead>
            <tr>
              <th>${T('العميل')}</th>
              <th>${T('الهاتف')}</th>
              <th>${T('الكابتن')}</th>
              <th>${T('تاريخ الحذف')}</th>
              <th>${T('متبقي قبل الحذف النهائي')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="cmp-cards">${cards}</div>` : `<div class="empty"><div class="big">🗑️</div>${T('سلة المهملات فارغة')}</div>`}
    </div>`;
}

function captainsMgrHtml() {
  const month = ymOf(todayStr());
  const rows = captains().map((c) => {
    const n = clients().filter((x) => x.captainId === c.id).length;
    const monthlyCount = rotationClients().filter((x) =>
      x.captainId === c.id && ymOf(x.distributedAt || x.createdAt || '') === month
    ).length;
    const acc = (S.state.accounts || []).find((a) => a.refId === c.id && a.role === 'coach');
    return `
      <div class="manage-row">
        <div class="mr-main">
          <div class="mr-name">${esc(c.name)} ${c.active === false ? T('<span class="badge gray">موقوف</span>') : ''}</div>
          <div class="mr-sub">${T("إجمالي العملاء")}: ${n} · ${T("سجلات الروتيشن هذا الشهر")}: ${monthlyCount}</div>
          <div class="mr-sub">${acc ? T('دخول: ') + esc(acc.name) + T(' (رقم سري ****)') : T('بدون حساب دخول')}</div>
        </div>
        <button class="btn xs outline" data-act="edit-captain" data-id="${c.id}">${T("تعديل")}</button>
        <button class="btn xs danger" data-act="del-captain" data-id="${c.id}">${T("حذف")}</button>
      </div>`;
  }).join('');

  return `
    <div class="note" style="margin-bottom:12px">
      ${T("أضف أسماء الكباتن هنا — عند الإضافة يُنشأ لهم حساب دخول برقم سري مؤقت")} <b>1111</b> ${T("يمكنك تغييره من تبويب الحسابات")}.
    </div>
    ${rows || `<div class="empty"><div class="big">🏋️</div>${T("لا يوجد كباتن")}</div>`}
    <button class="btn" data-act="add-captain">＋ ${T("إضافة كابتن")}</button>`;
}

function receptionMgrHtml() {
  const rows = ((S.state.receptionists) || []).map((r) => {
    const acc = (S.state.accounts || []).find((a) => a.refId === r.id && a.role === 'reception');
    return `
      <div class="manage-row">
        <div class="mr-main">
          <div class="mr-name">${esc(r.name)} ${r.active === false ? T('<span class="badge gray">موقوف</span>') : ''}</div>
          <div class="mr-sub">${acc ? T('دخول: ') + esc(acc.name) : T('بدون حساب دخول')}</div>
        </div>
        <button class="btn xs outline" data-act="edit-rec" data-id="${r.id}">${T("تعديل")}</button>
        <button class="btn xs danger" data-act="del-rec" data-id="${r.id}">${T("حذف")}</button>
      </div>`;
  }).join('');

  return `
    <div class="note" style="margin-bottom:12px">
      ${T("أسماء موظفي الريسيبشن — يُنشأ لكل منهم حساب دخول برقم سري مؤقت")} <b>2222</b>.
    </div>
    ${rows || `<div class="empty"><div class="big">🛎️</div>${T("لا يوجد موظفو ريسيبشن")}</div>`}
    <button class="btn" data-act="add-rec">＋ ${T("إضافة موظف ريسيبشن")}</button>`;
}

function accountsMgrHtml() {
  const roleTag = (r) => `<span class="badge ${r === 'manager' ? '' : r === 'coach' ? 'blue' : 'green'}">${roleLabel(r)}</span>`;
  const rows = (S.state.accounts || []).map((a) => `
    <div class="manage-row">
      <div class="mr-main">
        <div class="mr-name">${esc(a.name)} ${a.active === false ? T('<span class="badge gray">موقوف</span>') : ''}</div>
        <div class="mr-sub">${roleTag(a.role)} · ${T("الرقم السري")}: <b>••••</b></div>
      </div>
      <button class="btn xs outline" data-act="edit-account" data-id="${a.id}">${T("تعديل")}</button>
      <button class="btn xs danger" data-act="del-account" data-id="${a.id}">${T("حذف")}</button>
    </div>`).join('');

  return `
    <div class="note" style="margin-bottom:12px">${T("الحسابات المستخدمة لتسجيل الدخول. غيّر الأرقام السرية بعد أول استخدام")}.</div>
    ${rows}
    <button class="btn" data-act="add-account">＋ ${T("إضافة حساب")}</button>`;
}

function settingsMgrHtml() {
  const s = S.state.settings;
  return `
    <form id="settingsForm" class="card">
      <div class="card-title">${T("إعدادات عامة")}</div>
      <div class="field"><label>${T("اسم النظام / النادي")}</label><input name="appName" value="${esc(s.appName || '')}"></div>
      <div class="field"><label>${T("العملة")}</label><input name="currency" value="${esc(T(s.currency || 'ج.م'))}"></div>
      <div class="field"><label>${T("سعر الجلسة (اختياري")})</label><input name="sessionPrice" type="number" min="0" step="0.5" value="${s.sessionPrice || 0}"></div>
      <div class="grid2">
        <div class="field"><label>${T("من تاريخ (للمقارنة")})</label><input name="compareFrom" type="date" value="${esc(s.compareFrom || '')}"></div>
        <div class="field"><label>${T("إلى تاريخ (للمقارنة")})</label><input name="compareTo" type="date" value="${esc(s.compareTo || '')}"></div>
      </div>
      <button class="btn" type="submit">${T("حفظ الإعدادات")}</button>
    </form>

    <form id="pinForm" class="card">
      <div class="card-title">${T("تغيير الرقم السري الخاص بي")}</div>
      <div class="field"><label>${T("الرقم السري الحالي")}</label><input name="oldPin" type="password" inputmode="numeric" required></div>
      <div class="field"><label>${T("الرقم السري الجديد")}</label><input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{4,10}" required></div>
      <div class="field"><label>${T("تأكيد الرقم الجديد")}</label><input name="confirmPin" type="password" inputmode="numeric" required></div>
      <button class="btn outline" type="submit">${T("تغيير الرقم السري")}</button>
    </form>

    <div class="card">
      <div class="card-title">${T("باركود فتح التطبيق")}</div>
      <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
        <img src="${qrImageUrl(appPublicUrl(), 180)}" alt="${T("باركود رابط التطبيق")}" style="width:180px;height:180px;border-radius:10px;border:1px solid var(--line)">
        <div>
          <div class="note" style="margin-bottom:10px">${T("امسح الباركود بكاميرا الموبايل لفتح التطبيق مباشرة من أي شبكة")}.</div>
          <a class="btn sm outline" href="${esc(appPublicUrl())}" target="_blank" rel="noopener">${T("فتح الرابط")}</a>
          <button class="btn sm" type="button" data-act="open-app-qr">${T("عرض ونسخ الباركود")}</button>
        </div>
      </div>
    </div>`;
}

function dataMgrHtml() {
  const from = S.cmpFrom || S.state.settings.compareFrom || '';
  const to = S.cmpTo || S.state.settings.compareTo || '';
  return `
    <div class="card">
      <div class="card-title">${T("تصدير ملفات")} Excel / CSV</div>
      <div class="row-actions">
        <button class="btn sm outline" data-act="export" data-what="clients">${T("كل العملاء")}</button>
        <button class="btn sm outline" data-act="export" data-what="compare">${T("تقرير المقارنة")}</button>
        <button class="btn sm outline" data-act="export" data-what="attendance">${T("سجل الحضور")}</button>
      </div>
      <div class="note" style="margin-top:10px">${T("الفترة")}: ${from ? dateValue(fmtShort(from)) : T('الكل')} → ${to ? dateValue(fmtShort(to)) : T('الكل')} (${T("تُعدّل من شاشة المقارنة")})</div>
    </div>

    <div class="card">
      <div class="card-title">${T("النسخ الاحتياطي")}</div>
      <div class="row-actions" style="margin-bottom:10px">
        <button class="btn sm" data-act="backup">⬇ ${T("تنزيل نسخة احتياطية")}</button>
        <label class="btn sm ghost" style="cursor:pointer">⬆ ${T("استعادة من ملف")}
          <input type="file" id="restoreFile" accept="application/json,.json" class="hidden">
        </label>
      </div>
      <div class="note">${T("احتفظ بنسخة احتياطية أسبوعيًا. الاستعادة تستبدل كل البيانات الحالية")}.</div>
    </div>

    <div class="card">
      <div class="card-title">${T("إحصائيات")}</div>
      <div class="kv"><span class="k">${T("عدد العملاء")}</span><span class="v">${clients().length}</span></div>
      <div class="kv"><span class="k">${T("عدد الكباتن")}</span><span class="v">${captains().length}</span></div>
      <div class="kv"><span class="k">${T("عدد الريسيبشن")}</span><span class="v">${(S.state.receptionists || []).length}</span></div>
      <div class="kv"><span class="k">${T("آخر تحديث للبيانات")}</span><span class="v">${esc((S.state.updatedAt || '').slice(0, 16).replace('T', ' '))}</span></div>
      <div class="kv"><span class="k">${T("رقم النسخة")}</span><span class="v">${S.state.version}</span></div>
    </div>`;
}

function deletionLogMgrHtml() {
  const logs = (S.state.deletionLog || []);
  const typeOptions = [T('<option value="">كل الأنواع</option>'), T('<option value="rotationClient">سجلات الروتيشن</option>')].join('');
  return `
    <div class="card">
      <div class="card-title">${T("سجل عمليات الحذف")}</div>
      <div class="note">${T("يُعرض آخر 200 عملية حذف. متاح للمدير فقط")}.</div>
      <div class="toolbar">
        <select class="chip-select" id="deletionLogType">${typeOptions}</select>
      </div>
      <div class="table-wrap desk">
        <table class="cmp">
          <thead>
            <tr>
              <th>${T("التاريخ والوقت")}</th>
              <th>${T("النوع")}</th>
              <th>${T("اسم السجل")}</th>
              <th>${T("الكابتن")}</th>
              <th>${T("الهاتف")}</th>
              <th>${T("تاريخ التوزيع")}</th>
              <th>${T("حذف بواسطة")}</th>
            </tr>
          </thead>
          <tbody>
            ${logs.map((log) => `
              <tr>
                <td>${dateValue(fmtDate(log.deletedAt))} ${log.deletedAt ? log.deletedAt.slice(11, 16) : ''}</td>
                <td>${log.type === 'rotationClient' ? T('سجل روتيشن') : esc(log.type)}</td>
                <td>${esc(log.name)}</td>
                <td>${esc(captainName(log.captainId))}</td>
                <td dir="ltr">${esc(log.phone || '—')}</td>
                <td>${log.distributedAt ? dateValue(fmtShort(log.distributedAt)) : '—'}</td>
                <td>${esc(log.deletedBy)}</td>
              </tr>
            `).join('') || T('<tr><td colspan="7" class="empty">لا توجد عمليات حذف مسجلة</td></tr>')}
          </tbody>
        </table>
      </div>
      <div class="cmp-cards">
        ${logs.map((log) => `
          <div class="cmp-card">
            <div class="top"><span class="nm">${esc(log.name) || '—'}</span><span class="badge">${log.type === 'rotationClient' ? T('سجل روتيشن') : esc(log.type)}</span></div>
            <div class="row-sub">${esc(captainName(log.captainId))} · ${esc(log.deletedBy)}</div>
            <div class="row-sub">${T("الهاتف")}: ${esc(log.phone || '—')} · ${T("التوزيع")}: ${log.distributedAt ? dateValue(fmtShort(log.distributedAt)) : '—'}</div>
            <div class="row-sub" style="color:var(--muted)">${dateValue(fmtDate(log.deletedAt))} ${log.deletedAt ? log.deletedAt.slice(11, 16) : ''}</div>
          </div>
        `).join('') || T('<div class="empty"><div class="big">🗑️</div>لا توجد عمليات حذف مسجلة</div>')}
      </div>`;
}

/* ------------------------------------------------------------------- me */
let DISCOUNT_DAY_OPTIONS = [
  { days: 0.25, label: T('ربع يوم') },
  { days: 0.5, label: T('نصف يوم') },
  { days: 0.75, label: T('3/4 يوم') },
  { days: 1, label: T('يوم') },
  { days: 2, label: T('يومين') },
  { days: 3, label: T('3 أيام') },
  { days: 4, label: T('4 أيام') },
  { days: 5, label: T('5 أيام') },
];

function discountPhotoPreviewHtml(photo) {
  if (!photo) return '';
  return `<img src="${esc(photo)}" alt="${T("صورة الخصم")}" style="max-width:100%; height:auto;">
    <button type="button" class="btn xs danger" data-act="discount-photo-remove">${T("حذف الصورة")}</button>`;
}

function discountCardHtml(d, withDelete) {
  return `
    <div class="meal-card meal-read-card">
      <div class="meal-card-head">
        <strong>${esc(d.captainName || '')}</strong>
        <span class="badge red" style="margin-inline-start:auto;">${T("خصم")}: ${esc(discountDaysLabel(d))}</span>
      </div>
      <div class="plan-content meal-read-text">
        ${d.reason ? esc(d.reason) : T('<span class="muted">بدون سبب مكتوب</span>')}
        <div style="margin-top:6px; font-size:12px; color:var(--muted);">${localDateTime(d.createdAt)}${d.createdBy ? T(' · سجله ') + esc(d.createdBy) : ''}</div>
      </div>
      ${d.photo ? `<div class="meal-photo-preview"><img class="meal-read-photo" src="${esc(d.photo)}" alt="${T("صورة الخصم")}"></div>` : ''}
      ${withDelete ? `<div style="display:flex; justify-content:flex-end; margin-top:8px;">
        <button type="button" class="btn xs danger" data-act="discount-delete" data-id="${esc(d.id)}">${T("حذف الخصم")}</button>
      </div>` : ''}
    </div>`;
}

function myDiscounts() {
  return (S.state && Array.isArray(S.state.discounts)) ? S.state.discounts : [];
}

function discountsHtml() {
  const isMgr = S.me.role === 'manager';
  const list = myDiscounts();
  const formHtml = isMgr ? (() => {
    const capOpts = captains().map((c) =>
      `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    const dayOpts = DISCOUNT_DAY_OPTIONS.map((opt) =>
      `<option value="${opt.days}">${esc(opt.label)}</option>`).join('');
    return `
    <div class="card">
      <div class="card-title">${T("إضافة خصم")}</div>
      <form id="discountsForm">
        <div class="field">
          <label>${T("الكابتن")}</label>
          <select name="captainId" required>
            <option value="">— ${T("اختر الكابتن")} —</option>
            ${capOpts}
          </select>
        </div>
        <div class="field">
          <label>${T("الخصم")}</label>
          <select name="days" required>
            <option value="">— ${T("اختر قيمة الخصم")} —</option>
            ${dayOpts}
          </select>
        </div>
        <div class="field">
          <label>${T("سبب الخصم")}</label>
          <textarea name="reason" rows="3" maxlength="500" placeholder="${T("اكتب سبب الخصم")}..."></textarea>
        </div>
        <div class="field">
          <label>${T("صورة الخصم")}</label>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <label class="btn xs outline">📷 ${T("رفع صورة")}
              <input type="file" accept="image/*" data-discount-photo style="display:none">
            </label>
            <label class="btn xs outline">📸 ${T("تصوير بالكاميرا")}
              <input type="file" accept="image/*" capture="environment" data-discount-photo style="display:none">
            </label>
          </div>
          <input type="hidden" name="photo" value="">
          <div class="result-photo-preview" data-discount-photo-preview></div>
        </div>
        <button class="btn" id="discountSaveButton" type="submit">${T("حفظ الخصم")}</button>
      </form>
    </div>`;
  })() : '';
  return `
    ${formHtml}
    <div class="card">
      <div class="card-title">${isMgr ? `${T("الخصومات المسجلة")} (${list.length})` : `${T("خصوماتي")} (${list.length})`}</div>
      ${list.length
        ? `<div class="meal-list">${list.map((d) => discountCardHtml(d, isMgr)).join('')}</div>`
        : `<div class="empty">${isMgr ? T('لا توجد خصومات مسجلة') : T('لا توجد خصومات مسجلة عليك')}</div>`}
    </div>`;
}

function meHtml() {
  const myCoach = S.me.role === 'coach';
  const mine = myCoach ? clients() : [];
  return `
    <div class="detail-head">
      <div class="dh-name">${esc(S.me.name)}</div>
      <div class="dh-sub">${roleLabel(S.me.role)}${myCoach ? ' · ' + esc(captainName(S.me.refId)) : ''}</div>
    </div>

    ${myCoach ? `
    <div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat"><div class="n">${mine.length}</div><div class="l">${T("عدد عملائك")}</div></div>
      <div class="stat blue"><div class="n">${mine.reduce((s, c) => s + coachCount(c), 0)}</div><div class="l">${T("إجمالي أيام الحضور")}</div></div>
    </div>` : ''}

    <div class="card">
      <div class="card-title">${T("الجلسة")}</div>
      <div class="kv"><span class="k">${T("الاسم")}</span><span class="v">${esc(S.me.name)}</span></div>
      <div class="kv"><span class="k">${T("الصلاحية")}</span><span class="v">${roleLabel(S.me.role)}</span></div>
      <div class="kv"><span class="k">${T("آخر مزامنة")}</span><span class="v">${S.lastSync}</span></div>
    </div>

    <div class="card">
      <div class="card-title">${T("تثبيت التطبيق على الشاشة الرئيسية")}</div>
      <div class="muted small" style="margin-bottom:12px; line-height:1.7;">
        <b>📱 iPhone (Safari):</b><br>
        1. افتح الرابط في متصفح <b>Safari</b> (لو فتحته من واتساب انسخه وافتحه في Safari).<br>
        2. اضغط زر المشاركة بالأسفل.<br>
        3. اختر <b>«إضافة إلى الشاشة الرئيسية» (Add to Home Screen)</b>.<br><br>
        <b>🤖 Android (Chrome):</b><br>
        1. افتح الرابط في متصفح <b>Google Chrome</b>.<br>
        2. اضغط قائمة الثلاث نقاط <b>(⋮)</b> بالأعلى.<br>
        3. اختر <b>«تثبيت التطبيق»</b> أو <b>«إضافة إلى الشاشة الرئيسية»</b>.
      </div>
      <button type="button" class="btn sm" data-act="share">${T("مشاركة الرابط لفتحه في المتصفح")}</button>
      <button type="button" class="btn sm outline" data-act="prepare-offline" style="margin-top:8px">${T("تجهيز العمل بدون إنترنت")}</button>
      <div class="muted small" id="offlineReadyStatus" style="margin-top:8px"></div>
    </div>

    <div class="card">
      <div class="card-title">${T("اللغة")}</div>
      <div class="row" style="gap:8px; flex-wrap:wrap;">
        <button type="button" class="btn sm ${window.PT_LANG === 'ar' ? '' : 'outline'}" data-act="lang" data-lang="ar">العربية</button>
        <button type="button" class="btn sm ${window.PT_LANG === 'en' ? '' : 'outline'}" data-act="lang" data-lang="en">English</button>
      </div>
      <div class="muted small" style="margin-top:8px">${T("اختر لغة واجهة التطبيق")}</div>
    </div>

    <form id="pinForm" class="card">
      <div class="card-title">${T("تغيير الرقم السري")}</div>
      <div class="field"><label>${T("الرقم السري الحالي")}</label><input name="oldPin" type="password" inputmode="numeric" required></div>
      <div class="field"><label>${T("الرقم السري الجديد")}</label><input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{4,10}" required></div>
      <div class="field"><label>${T("تأكيد الرقم الجديد")}</label><input name="confirmPin" type="password" inputmode="numeric" required></div>
      <button class="btn outline" type="submit">${T("تغيير الرقم السري")}</button>
    </form>

    <button class="btn danger" data-act="logout">${T("تسجيل الخروج")}</button>`;
}

/* ------------------------------------------------------------- wiring */
function wireInputs() {
  const q = document.getElementById('q');
  if (q) {
    q.addEventListener('input', () => {
      S.q = q.value;
      if (clientSearchTimer) clearTimeout(clientSearchTimer);
      clientSearchTimer = setTimeout(() => {
        clientSearchTimer = null;
        const list = document.getElementById('list');
        if (!list) return;
        if (S.view === 'home') list.innerHTML = filteredClients().map(rowHtml).join('') ||
          `<div class="empty"><div class="big">🔍</div>${T("لا يوجد عملاء مطابقون")}</div>`;
        else list.innerHTML = clients().filter((c) => {
          const term = S.q.trim().toLowerCase();
          if (S.capFilter !== 'all' && c.captainId !== S.capFilter) return false;
          if (!term) return true;
          return (c.name + ' ' + (c.code || '') + ' ' + (c.phone || '')).toLowerCase().indexOf(term) >= 0;
        }).map(clientCardHtml).join('') || `<div class="empty"><div class="big">👥</div>${T("لا يوجد عملاء")}</div>`;
      }, 120);
    });
  }

  const cap = document.getElementById('capFilter');
  if (cap) cap.addEventListener('change', () => { S.capFilter = cap.value; render(); });

  const gf = document.getElementById('groupFilter');
  if (gf) gf.addEventListener('change', () => { S.groupFilter = gf.value; render(); });

  const dm = document.getElementById('dashMonth');
  if (dm) dm.addEventListener('change', () => { S.dashMonth = dm.value || ymOf(todayStr()); render(); });

  const dp = document.getElementById('datePick');
  if (dp) dp.addEventListener('change', () => { S.date = dp.value || todayStr(); render(); });

  const rf = document.getElementById('cmpFrom');
  if (rf) rf.addEventListener('change', () => { S.cmpFrom = rf.value; render(); });
  const rt = document.getElementById('cmpTo');
  if (rt) rt.addEventListener('change', () => { S.cmpTo = rt.value; render(); });
  const rc = document.getElementById('cmpCap');
  if (rc) rc.addEventListener('change', () => { S.cmpCap = rc.value; render(); });
  const rs = document.getElementById('cmpStatus');
  if (rs) rs.addEventListener('change', () => { S.cmpStatus = rs.value; render(); });

  const planCaptainSelect = document.getElementById('planCaptainSelect');
  if (planCaptainSelect) {
    planCaptainSelect.addEventListener('change', () => {
      S.plansCaptainId = planCaptainSelect.value || '';
      S.plansClientId = '';
      render();
    });
  }

  const planClientSelect = document.getElementById('planClientSelect');
  if (planClientSelect) {
    planClientSelect.addEventListener('change', () => {
      S.plansClientId = planClientSelect.value || '';
      render();
    });
  }

  const rotationPick = document.getElementById('rotationPick');
  if (rotationPick) {
    rotationPick.addEventListener('change', () => {
      S.rotationPick = rotationPick.value || 'all';
      render();
    });
  }

  const analysisControls = document.getElementById('analysisControls');
  if (analysisControls) {
    analysisControls.addEventListener('change', (event) => {
      const t = event.target;
      if (t.id === 'anCaptain') S.analysisCap = t.value || 'all';
      else if (t.id === 'anFrom') S.analysisFrom = t.value || '';
      else if (t.id === 'anTo') S.analysisTo = t.value || '';
      else return;
      render();
    });
  }

  const plansForm = document.getElementById('plansForm');
  if (plansForm) {
    plansForm.addEventListener('change', async (event) => {
      const input = event.target.closest('input[data-result-photo]');
      if (!input) return;
      const file = input.files && input.files[0];
      if (!file) return;
      if (!file.type || file.type.indexOf('image/') !== 0) {
        toast(T('اختر ملف صورة صالحًا'), 'err');
        input.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast(T('حجم الصورة أكبر من 15 ميجابايت'), 'err');
        input.value = '';
        return;
      }
      const type = input.dataset.resultPhoto;
      input.disabled = true;
      try {
        const photo = await compressMealPhoto(file);
        const container = input.closest('.field');
        const fieldSuffix = type.charAt(0).toUpperCase() + type.slice(1);
        const hidden = container.querySelector(`input[name="photo${fieldSuffix}"]`);
        if (hidden) hidden.value = photo;
        const slot = container.querySelector(`[data-result-photo-preview="${type}"]`);
        if (slot) slot.innerHTML = resultPhotoPreviewHtml(photo, type);
        toast(T('تم رفع الصورة'), 'ok');
      } catch (e) {
        toast(T('تعذر رفع الصورة'), 'err');
        console.error(e);
      } finally {
        input.disabled = false;
        input.value = '';
      }
    });

    plansForm.addEventListener('click', async (event) => {
      const analyzeBtn = event.target.closest('#analyzeInbodyBtn');
      if (!analyzeBtn) return;
      event.preventDefault();
      const resultBox = document.getElementById('analyzeResult');
      const showResult = (text, isError) => {
        if (!resultBox) return;
        resultBox.style.display = 'block';
        resultBox.className = 'analyze-result' + (isError ? ' err' : '');
        resultBox.textContent = text;
      };
      const fileInputAfter = plansForm.querySelector('input[data-result-photo="after"]');
      const fileInputBefore = plansForm.querySelector('input[data-result-photo="before"]');
      const file = (fileInputAfter && fileInputAfter.files && fileInputAfter.files[0]) ||
        (fileInputBefore && fileInputBefore.files && fileInputBefore.files[0]);
      const storedPhoto = plansForm.querySelector('[name="photoAfter"]')?.value ||
        plansForm.querySelector('[name="photoBefore"]')?.value || '';
      if (!file && !storedPhoto) {
        toast(T('يرجى رفع صورة أولاً'), 'err');
        return;
      }
      analyzeBtn.disabled = true;
      showResult(T('جارٍ تحليل الصورة...'), false);
      try {
        let imageData = storedPhoto;
        if (file) {
          imageData = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(String(e.target.result || ''));
            reader.onerror = () => reject(new Error(T('تعذرت قراءة الصورة')));
            reader.readAsDataURL(file);
          });
        }
        const res = await fetch('/api/analyze-inbody', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64: imageData }),
        });
        let j = {};
        try { j = await res.json(); } catch (e) { j = {}; }
        if (!res.ok || j.error || !j.result) {
          throw new Error(T(j.error || 'لم يتم استخراج نتائج من الصورة'));
        }
        const notes = plansForm.querySelector('[name="resultsNotes"]');
        if (notes) notes.value = j.result;
        showResult(j.result, false);
        toast(T('تم تحليل الصورة ووضع النتيجة في ملاحظات النتائج'), 'ok');
      } catch (err) {
        console.error(err);
        showResult(T(err.message || 'حدث خطأ أثناء التحليل'), true);
        toast(T(err.message || 'حدث خطأ أثناء التحليل'), 'err');
      } finally {
        analyzeBtn.disabled = false;
      }
    });

    plansForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const btn = document.getElementById('plansSaveButton');
      const mealCountSelect = document.getElementById('mealCount');
      const mealCount = mealCountSelect
        ? Math.max(0, Math.min(8, parseInt(mealCountSelect.value, 10) || 0)) : 0;
      const meals = captureMealBoxes().slice(0, mealCount);
      const trainingTypeSelect = document.getElementById('trainingType');
      const trainingType = trainingTypeSelect ? trainingTypeSelect.value : '';
      const clientId = S.plansClientId || document.getElementById('planClientSelect')?.value || '';
      if (!clientId) {
        toast(T('اختر العميل أولاً'), 'err');
        return;
      }
      const payload = {
        clientId,
        nutritionDate: plansForm.querySelector('[name="nutritionDate"]')?.value || '',
        nutrition: '',
        mealCount,
        meals,
        calories: plansForm.querySelector('[name="calories"]')?.value || '',
        protein: plansForm.querySelector('[name="protein"]')?.value || '',
        carbs: plansForm.querySelector('[name="carbs"]')?.value || '',
        fats: plansForm.querySelector('[name="fats"]')?.value || '',
        captainNotes: plansForm.querySelector('[name="captainNotes"]')?.value || '',
        trainingType,
        resultsNotes: plansForm.querySelector('[name="resultsNotes"]')?.value || '',
        photoBefore: plansForm.querySelector('[name="photoBefore"]')?.value || '',
        photoAfter: plansForm.querySelector('[name="photoAfter"]')?.value || '',
        photoBeforeNew: plansForm.querySelector('[name="photoBeforeNew"]')?.value || '',
        photoAfterNew: plansForm.querySelector('[name="photoAfterNew"]')?.value || '',
        measurements: captureMeasurements(),
      };
      payload.trainingDays = captureTrainingBoxes();
      if (btn) btn.disabled = true;
      try {
        await api('nutritionTraining.save', payload);
        toast(T('تم حفظ النظام الغذائي والتدريبي'), 'ok');
        await refresh();
      } catch (error) {
        toast(T(error.message || 'تعذر حفظ النظام الغذائي والتدريبي'), 'err');
        if (btn) btn.disabled = false;
      }
    });
  }

  const discountsForm = document.getElementById('discountsForm');
  if (discountsForm) {
    discountsForm.addEventListener('change', async (event) => {
      const input = event.target.closest('input[data-discount-photo]');
      if (!input) return;
      const file = input.files && input.files[0];
      if (!file) return;
      if (!file.type || file.type.indexOf('image/') !== 0) {
        toast(T('اختر ملف صورة صالحًا'), 'err');
        input.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast(T('حجم الصورة أكبر من 15 ميجابايت'), 'err');
        input.value = '';
        return;
      }
      input.disabled = true;
      try {
        const photo = await compressMealPhoto(file);
        const hidden = discountsForm.querySelector('[name="photo"]');
        if (hidden) hidden.value = photo;
        const slot = discountsForm.querySelector('[data-discount-photo-preview]');
        if (slot) slot.innerHTML = discountPhotoPreviewHtml(photo);
        toast(T('تم رفع الصورة'), 'ok');
      } catch (e) {
        toast(T(e.message || 'تعذر رفع الصورة'), 'err');
        console.error(e);
      } finally {
        input.disabled = false;
        input.value = '';
      }
    });

    discountsForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const fd = new FormData(discountsForm);
      const captainId = String(fd.get('captainId') || '');
      const daysRaw = String(fd.get('days') || '');
      if (!captainId) { toast(T('اختر الكابتن من القائمة'), 'err'); return; }
      if (!daysRaw) { toast(T('اختر قيمة الخصم من القائمة'), 'err'); return; }
      const btn = document.getElementById('discountSaveButton');
      if (btn) btn.disabled = true;
      try {
        await api('discount.save', {
          captainId,
          days: Number(daysRaw),
          reason: String(fd.get('reason') || ''),
          photo: String(fd.get('photo') || ''),
        });
        toast(T('تم حفظ الخصم'), 'ok');
        await refresh();
      } catch (error) {
        toast(T(error.message || 'تعذر حفظ الخصم'), 'err');
        if (btn) btn.disabled = false;
      }
    });
  }

  const trainingTypeSelect = document.getElementById('trainingType');
  if (trainingTypeSelect) {
    trainingTypeSelect.addEventListener('change', () => {
      const boxes = document.getElementById('trainingBoxes');
      if (!boxes) return;
      const hadBoxes = boxes.querySelectorAll('.training-day-card').length > 0;
      const selectedClient = clients().find((c) => c.id === S.plansClientId);
      const savedPlan = parseTrainingPlan((selectedClient && selectedClient.nutritionTraining) || {});
      const existing = hadBoxes
        ? captureTrainingBoxes()
        : Object.assign({}, savedPlan.days, savedPlan.dates, savedPlan.sets, savedPlan.reps);
      boxes.innerHTML = trainingBoxesHtml(trainingTypeSelect.value, existing, existing, existing, existing);
    });
  }

  const mealCountSelect = document.getElementById('mealCount');
  if (mealCountSelect) {
    mealCountSelect.addEventListener('change', () => {
      const boxes = document.getElementById('mealBoxes');
      if (!boxes) return;
      const existing = captureMealBoxes();
      const count = Math.max(0, Math.min(8, parseInt(mealCountSelect.value, 10) || 0));
      boxes.innerHTML = mealBoxesHtml(count, existing);
    });
  }
  const mealBoxes = document.getElementById('mealBoxes');
  if (mealBoxes) {
    mealBoxes.addEventListener('change', async (event) => {
      const input = event.target.closest('input[data-meal-photo]');
      if (!input) return;
      const file = input.files && input.files[0];
      if (!file) return;
      if (!file.type || file.type.indexOf('image/') !== 0) {
        toast(T('اختر ملف صورة صالحًا'), 'err');
        input.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast(T('حجم الصورة أكبر من 15 ميجابايت. اختر صورة أصغر'), 'err');
        input.value = '';
        return;
      }
      const card = input.closest('.meal-card');
      const index = card ? Number(card.dataset.mealIndex) : 0;
      input.disabled = true;
      try {
        const photo = await compressMealPhoto(file);
        if (card) {
          const hidden = card.querySelector('[data-meal-photo-data]');
          if (hidden) hidden.value = photo;
          const slot = card.querySelector('.meal-photo-preview-slot');
          if (slot) slot.innerHTML = mealPhotoPreviewHtml(photo, index);
        }
        toast(T('تم إرفاق صورة الوجبة'), 'ok');
      } catch (error) {
        toast(T(error.message || 'تعذر تجهيز الصورة'), 'err');
      } finally {
        input.disabled = false;
        input.value = '';
      }
    });
  }

  const floorForm = document.getElementById('floorReportForm');
  if (floorForm) {
    const floorDate = floorForm.querySelector('#floorDate');
    const floorStart = floorForm.querySelector('#floorShiftStart');
    const floorEnd = floorForm.querySelector('#floorShiftEnd');
    const taskList = floorForm.querySelector('.floor-task-list');
    const photoInput = floorForm.querySelector('#floorPhoto');
    const saveButton = floorForm.querySelector('#floorSaveButton');
    floorDate.addEventListener('change', () => {
      if (S.floorDirty && !confirm(T('لديك تغييرات غير محفوظة. هل تريد تجاهلها وتغيير التاريخ؟'))) {
        render();
        return;
      }
      S.floorForm = { date: floorDate.value, shiftStart: '', shiftEnd: '', items: blankFloorItems(), photo: '' };
      S.floorDirty = false;
      loadFloorScreen();
    });
    floorStart.addEventListener('change', selectFloorFormReport);
    floorEnd.addEventListener('change', selectFloorFormReport);
    taskList.addEventListener('input', () => { captureFloorForm(); S.floorDirty = true; });
    taskList.addEventListener('change', () => { captureFloorForm(); S.floorDirty = true; });
    photoInput.addEventListener('change', async () => {
      const file = photoInput.files && photoInput.files[0];
      if (!file) return;
      if (!file.type || file.type.indexOf('image/') !== 0) {
        toast(T('اختر ملف صورة صالحًا'), 'err');
        photoInput.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast(T('حجم الصورة أكبر من 15 ميجابايت. اختر صورة أصغر'), 'err');
        photoInput.value = '';
        return;
      }
      captureFloorForm();
      saveButton.disabled = true;
      photoInput.disabled = true;
      try {
        S.floorForm.photo = await compressFloorPhoto(file);
        S.floorDirty = true;
        toast(T('تم تجهيز الصورة وإرفاقها بالتقرير'), 'ok');
      } catch (error) {
        photoInput.value = '';
        toast(T(error.message || 'تعذر تجهيز الصورة'), 'err');
      } finally {
        if (S.view === 'floor') render();
      }
    });
    floorForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      captureFloorForm();
      if (!S.floorForm.shiftStart || !S.floorForm.shiftEnd) {
        toast(T('اختر وقت بداية ونهاية الشيفت'), 'err');
        return;
      }
      if (S.floorForm.items.some((item) => !FLOOR_STATUSES.some((status) => status.id === item.status))) {
        toast(T('سجّل نتيجة كل مهام الفلور قبل الحفظ'), 'err');
        const missing = S.floorForm.items.findIndex((item) => !item.status);
        const row = floorForm.querySelectorAll('.floor-task')[missing];
        if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      saveButton.disabled = true;
      try {
        await api('floorReport.save', S.floorForm);
        S.floorDirty = false;
        toast(T('تم حفظ تقرير الشيفت'), 'ok');
        await loadFloorScreen();
      } catch (error) {
        toast(T(error.message || 'تعذر حفظ تقرير الشيفت'), 'err');
        saveButton.disabled = false;
      }
    });
  }

  const floorScope = document.getElementById('floorScope');
  if (floorScope) floorScope.addEventListener('change', () => {
    S.floorFilters.scope = floorScope.value;
    loadFloorScreen();
  });
  const floorMonth = document.getElementById('floorMonth');
  if (floorMonth) floorMonth.addEventListener('change', () => {
    S.floorFilters.month = floorMonth.value || ymOf(todayStr());
    loadFloorScreen();
  });
  const floorReportDate = document.getElementById('floorReportDate');
  if (floorReportDate) floorReportDate.addEventListener('change', () => {
    S.floorFilters.date = floorReportDate.value;
    loadFloorScreen();
  });
  const floorSearch = document.getElementById('floorSearch');
  if (floorSearch) floorSearch.addEventListener('input', () => {
    S.floorFilters.search = floorSearch.value;
    if (floorSearchTimer) clearTimeout(floorSearchTimer);
    floorSearchTimer = setTimeout(() => {
      floorSearchTimer = null;
      if (S.view === 'floor') render();
    }, 160);
  });
  const floorCaptainFilter = document.getElementById('floorCaptainFilter');
  if (floorCaptainFilter) floorCaptainFilter.addEventListener('change', () => {
    S.floorFilters.captainId = floorCaptainFilter.value;
    render();
  });
  const floorShiftFilter = document.getElementById('floorShiftFilter');
  if (floorShiftFilter) floorShiftFilter.addEventListener('change', () => {
    S.floorFilters.shift = floorShiftFilter.value;
    render();
  });
  const activityRole = document.getElementById('activityRoleFilter');
  if (activityRole) activityRole.addEventListener('change', () => {
    S.activityRole = activityRole.value;
    render();
  });
  const activityLogRole = document.getElementById('activityLogRole');
  if (activityLogRole) activityLogRole.addEventListener('change', () => {
    S.logRole = activityLogRole.value;
    S.logUser = 'all';
    S.logLimit = 50;
    render();
  });
  const activityLogUser = document.getElementById('activityLogUser');
  if (activityLogUser) activityLogUser.addEventListener('change', () => {
    S.logUser = activityLogUser.value;
    S.logLimit = 50;
    render();
  });
  const activityLogType = document.getElementById('activityLogType');
  if (activityLogType) activityLogType.addEventListener('change', () => {
    S.logType = activityLogType.value;
    S.logLimit = 50;
    render();
  });
  const activityLogMore = document.getElementById('activityLogMore');
  if (activityLogMore) activityLogMore.addEventListener('click', () => {
    S.logLimit += 50;
    render();
  });

  const sf = document.getElementById('settingsForm');
  if (sf) sf.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('settings.save', {
        appName: sf.appName.value,
        currency: sf.currency.value,
        sessionPrice: sf.sessionPrice.value,
        compareFrom: sf.compareFrom.value,
        compareTo: sf.compareTo.value,
      });
      await refresh();
      toast(T('تم حفظ الإعدادات'), 'ok');
    } catch (err) { toast(T(err.message), 'err'); }
  });

  const pf = document.getElementById('pinForm');
  if (pf) pf.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (pf.newPin.value !== pf.confirmPin.value) { toast(T('تأكيد الرقم غير مطابق'), 'err'); return; }
    try {
      await api('account.changePin', { oldPin: pf.oldPin.value, newPin: pf.newPin.value });
      toast(T('تم تغيير الرقم السري'), 'ok');
      pf.reset();
    } catch (err) { toast(T(err.message), 'err'); }
  });

  const restore = document.getElementById('restoreFile');
  if (restore) restore.addEventListener('change', async () => {
    const file = restore.files[0];
    if (!file) return;
    if (!confirm(T('استعادة هذه النسخة ستستبدل كل البيانات الحالية. هل أنت متأكد؟'))) { restore.value = ''; return; }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api('db.restore', { db: parsed });
      await refresh();
      toast(T('تمت الاستعادة بنجاح'), 'ok');
    } catch (err) {
      toast(T(err.message || 'ملف غير صالح'), 'err');
    }
    restore.value = '';
  });
}

/* ----------------------------------------------------------------- modal */
function openModal(title, bodyHtml, onSubmit) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal">
      <h3>${title}</h3>
      <form id="modalForm">${bodyHtml}
        <div class="m-actions">
          <button class="btn" type="submit">${T("حفظ")}</button>
          <button class="btn ghost" type="button" data-x="cancel">${T("إلغاء")}</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(back);

  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelector('[data-x="cancel"]').addEventListener('click', close);

  const form = back.querySelector('#modalForm');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const ok = await onSubmit(new FormData(form), form);
      if (ok !== false) close();
    } catch (err) {
      toast(T(err.message), 'err');
      btn.disabled = false;
    }
  });
  const first = form.querySelector('input,select,textarea');
  if (first) setTimeout(() => first.focus(), 60);
}

/* نافذة معلومات بدون نموذج (للعرض فقط) */
function openInfoModal(title, bodyHtml) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal">
      <h3>${title}</h3>
      <div class="info-body">${bodyHtml}</div>
      <div class="m-actions">
        <button class="btn ghost" type="button" data-x="close">${T("إغلاق")}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  back.querySelector('[data-x="close"]').addEventListener('click', () => back.remove());
  return back;
}

/* نافذة تنبيهات انتهاء الجلسات */
function openAlertsModal() {
  const items = expiryAlerts();
  const body = items.length ? items.map(({ c, days }) => {
    const chip = expiryChip(days);
    const waPhone = normalizeWhatsAppPhone(c.phone);
    const waUrl = waPhone ? 'https://wa.me/' + waPhone + '?text=' + encodeURIComponent(`${T("أهلاً")} ${esc(c.name)} ${T("جلستك تنتهي قريباً")}`) : '';
    return `
    <div class="alert-row" data-open-alert="${esc(c.id)}">
      <div class="alert-main">
        <div class="alert-name">${esc(c.name)}</div>
        <div class="alert-sub">${c.phone ? esc(c.phone) + ' · ' : ''}${esc(captainName(c.captainId))}</div>
      </div>
      <div class="alert-end">
        <span class="alert-chip ${chip.cls}">${chip.label}</span>
        <span class="alert-date">${dateValue(fmtShort(c.subEnd))}</span>
      </div>
      ${waUrl ? `<div class="alert-wa"><a class="btn xs" href="${waUrl}" target="_blank" rel="noopener">${T("إرسال تذكير واتساب")}</a></div>` : ''}
    </div>`;
  }).join('') : `<div class="empty">${T("لا توجد جلسات منتهية أو قريبة من الانتهاء")}</div>`;

  const back = openInfoModal(`${T("تنبيهات الجلسات")} · ${items.length}`, body);
  back.querySelectorAll('[data-open-alert]').forEach((el) => {
    el.addEventListener('click', () => {
      back.remove();
      S.calMonth = ymOf(S.date);
      go('client', { id: el.dataset.openAlert });
    });
  });
}

function clientFormBody(c, forCoach) {
  const capOpts = captains().map((x) =>
    `<option value="${x.id}" ${c && c.captainId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const isMgr = S.me.role === 'manager';
  return `
    <div class="field"><label>${T("اسم العميل")} *</label><input name="name" value="${esc(c ? c.name : '')}" required></div>
    <div class="field"><label>${T("رقم الهاتف")}${c ? '' : ' *'}</label><input name="phone" type="tel" inputmode="tel" value="${esc(c ? (c.phone || '') : '')}" ${c ? '' : 'required'}></div>
    <div class="grid2">
      <div class="field"><label>${T("الكود / الرقم")}</label><input name="code" value="${esc(c ? c.code : '')}"></div>
      ${forCoach ? `<div class="field"><label>${T("الكابتن")}</label><input value="${esc(captainName(S.me.refId))}" disabled></div>`
      : `<div class="field"><label>${T("الكابتن")}</label><select name="captainId" ${c ? '' : 'required'}><option value="" ${!c || !c.captainId ? 'selected' : ''}>${c ? T('— بدون —') : T('اختر الكابتن')}</option>${capOpts}</select></div>`}
    </div>
    ${!c && !forCoach ? T('<div class="note">اختر كابتن العميل يدويًا.</div>') : ''}
    <div class="grid2">
      <div class="field"><label>${T("تاريخ الاشتراك")}</label><input name="subStart" type="date" value="${esc(c ? c.subStart : '')}"></div>
      <div class="field"><label>${T("تاريخ الانتهاء")}</label><input name="subEnd" type="date" value="${esc(c ? c.subEnd : '')}"></div>
    </div>
    <div class="grid2">
      <div class="field"><label>${T("عدد الجلسات")}</label><input name="sessions" type="number" min="0" value="${c ? (c.sessions || 0) : 0}"></div>
      ${S.me.role === 'manager' ? `
      <div class="field"><label>${T("الإجمالي")}</label><input name="total" type="number" min="0" step="0.5" value="${c ? (c.total || 0) : 0}"></div>` : ''}
    </div>
    ${S.me.role === 'manager' ? `
    <div class="field"><label>${T("المدفوع")}</label><input name="paid" type="number" min="0" step="0.5" value="${c ? (c.paid || 0) : 0}"></div>` : ''}
    <div class="field"><label>${T("ملاحظات")}</label><textarea name="notes">${esc(c ? c.notes : '')}</textarea></div>
    ${isMgr ? `<input type="hidden" name="_hasActive" value="1">
    <div class="field"><label><input type="checkbox" name="active" style="width:auto" ${!c || c.active !== false ? 'checked' : ''}> ${T("العميل نشط")}</label></div>` : ''}`;
}

function clientPayload(fd) {
  const p = {
    name: fd.get('name'),
    phone: fd.get('phone') || '',
    code: fd.get('code') || '',
    captainId: fd.get('captainId') || undefined,
    subStart: fd.get('subStart') || '',
    subEnd: fd.get('subEnd') || '',
    sessions: fd.get('sessions') || 0,
    total: fd.get('total') !== null ? fd.get('total') : undefined,
    paid: fd.get('paid') !== null ? fd.get('paid') : undefined,
    notes: fd.get('notes') || '',
  };
  if (fd.get('_hasActive')) p.active = fd.get('active') !== null;
  return p;
}

/* --------------------------------------------------------------- events */
root.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;

  try {
    if (act === 'login-role') { S.loginRole = t.dataset.role; S.loginName = ''; renderLogin(); return; }

    if (act === 'nav') { go(t.dataset.view); return; }

    if (act === 'refresh') { await refresh(); toast(T('تم التحديث'), 'ok'); return; }

    if (act === 'logout') { await doLogout(false); return; }

    if (act === 'lang') { setPtLang(t.dataset.lang); return; }

    if (act === 'share') { await shareCurrent(); return; }

    if (act === 'alerts') { openAlertsModal(); return; }

    if (act === 'prepare-offline') {
      const btn = t;
      const status = document.getElementById('offlineReadyStatus');
      btn.disabled = true;
      if (status) status.textContent = T('جارٍ تجهيز الملفات...');
      try {
        saveStateCache();
        if ('serviceWorker' in navigator) {
          try { await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }); } catch (e) { /* ignore */ }
          const reg = await navigator.serviceWorker.ready;
          if (reg && reg.active) { try { reg.active.postMessage({ type: 'PRECACHE' }); } catch (e) {} }
        }
        // warm key assets in cache
        const urls = ['/', '/index.html', '/manifest.webmanifest', '/brand-160.jpg'];
        await Promise.all(urls.map((u) => fetch(u, { cache: 'reload' }).catch(() => null)));
        // refetch current page assets
        await new Promise((r) => setTimeout(r, 800));
        if (status) status.textContent = T('✅ تم تجهيز التطبيق. افتحه مرة والنت شغال ثم جرّب بدون نت.');
        toast(T('تم تجهيز التطبيق للعمل بدون إنترنت'), 'ok');
      } catch (e) {
        if (status) status.textContent = T('تعذر التجهيز — تأكد إن النت شغال وجرب تاني.');
        toast(T('تعذر التجهيز'), 'err');
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (act === 'side') { S.side = t.dataset.side; render(); return; }

    if (act === 'status') { S.statusFilter = t.dataset.k; render(); return; }

    if (act === 'mtab') { S.mtab = t.dataset.k; render(); return; }

    if (act === 'mtab-jump') { S.mtab = t.dataset.k; S.view = 'manage'; render(); return; }

    if (act === 'dash-month') {
      const delta = Number(t.dataset.delta) || 0;
      S.dashMonth = shiftMonth(dashMonthKey(), delta);
      render();
      return;
    }

    if (act === 'rotation-add') { openCaptainModal(null); return; }
    if (act === 'rotation-add-client') { openRotationClientModal(null); return; }
    if (act === 'edit-rotation-client') {
      const client = rotationClients().find((item) => item.id === t.dataset.id);
      if (client) openRotationClientModal(client);
      return;
    }

    if (act === 'rotation-clear-all') {
      const n = rotationClients().length;
      if (!n) return;
      if (!confirm(T('سيتم حذف كل عملاء الروتيشن (') + n + T(') نهائياً. قائمة العملاء الأساسية لن تتأثر. متابعة؟'))) return;
      await api('rotationClient.clearAll', {});
      await refresh();
      toast(T('تم تفريغ قائمة الروتيشن'), 'ok');
      return;
    }

    if (act === 'del-rotation-client') {
      const client = rotationClients().find((item) => item.id === t.dataset.id);
      if (!client) return;
      if (!confirm(T('حذف عميل الروتيشن "') + client.name + T('" نهائياً؟'))) return;
      await api('rotationClient.delete', { id: client.id });
      await refresh();
      toast(T('تم حذف عميل الروتيشن'), 'ok');
      return;
    }

    if (act === 'rotation-save') {
      const captains = Array.from(document.querySelectorAll('.rotation-row')).map((row) => ({
        id: row.dataset.id,
        included: row.querySelector('[data-rotation-included]').checked,
      }));
      await api('rotation.update', { captains });
      await refresh();
      toast(T('تم حفظ قائمة الروتيشن'), 'ok');
      return;
    }

    if (t.hasAttribute('data-rotation-move')) {
      const row = t.closest('.rotation-row');
      if (!row) return;
      if (t.dataset.rotationMove === 'up' && row.previousElementSibling) {
        row.parentNode.insertBefore(row, row.previousElementSibling);
      } else if (t.dataset.rotationMove === 'down' && row.nextElementSibling) {
        row.parentNode.insertBefore(row.nextElementSibling, row);
      }
      Array.from(document.querySelectorAll('.rotation-row')).forEach((item, index) => {
        item.querySelector('.rotation-position').textContent = String(index + 1);
      });
      document.querySelectorAll('[data-rotation-move]').forEach((button) => { button.disabled = false; });
      const rotationRows = Array.from(document.querySelectorAll('.rotation-row'));
      if (rotationRows.length) {
        rotationRows[0].querySelector('[data-rotation-move="up"]').disabled = true;
        rotationRows[rotationRows.length - 1].querySelector('[data-rotation-move="down"]').disabled = true;
      }
      return;
    }

    if (act === 'remove-meal-photo') {
      const card = t.closest('.meal-card');
      if (!card) return;
      const hidden = card.querySelector('[data-meal-photo-data]');
      if (hidden) hidden.value = '';
      const slot = card.querySelector('.meal-photo-preview-slot');
      if (slot) slot.innerHTML = '';
      return;
    }

    if (act === 'remove-result-photo') {
      const kind = t.dataset.kind || 'before';
      const field = t.closest('.field');
      if (!field) return;
      const fieldSuffix = kind.charAt(0).toUpperCase() + kind.slice(1);
      const hidden = field.querySelector(`input[name="photo${fieldSuffix}"]`);
      if (hidden) hidden.value = '';
      const slot = field.querySelector('[data-result-photo-preview]');
      if (slot) slot.innerHTML = '';
      return;
    }

    if (act === 'delete-plan-photo') {
      const clientId = t.dataset.clientId || '';
      const kind = t.dataset.photoKind || '';
      const target = clients().find((x) => x.id === clientId);
      if (!target) return;
      const label = kind === 'meal' ? T('صورة الوجبة') : T('صورة ') + resultPhotoKindLabel(kind);
      if (!confirm(T('حذف ') + label + T(' نهائيًا من نظام العميل "') + target.name + T('"؟'))) return;
      const payload = { clientId, photoType: kind };
      if (kind === 'meal') payload.mealIndex = Number(t.dataset.mealIndex);
      t.disabled = true;
      try {
        await api('nutritionTraining.deletePhoto', payload);
        await refresh();
        toast(T('تم حذف الصورة'), 'ok');
      } catch (err) {
        toast(T(err.message || 'تعذر حذف الصورة'), 'err');
        t.disabled = false;
      }
      return;
    }

    if (act === 'floor-remove-photo') {
      captureFloorForm();
      S.floorForm.photo = '';
      S.floorDirty = true;
      render();
      return;
    }

    if (act === 'open-client') {
      if (e.target.closest('[data-act="toggle"]')) return;
      S.calMonth = ymOf(S.date);
      go('client', { id: t.dataset.id });
      return;
    }

    if (act === 'toggle') {
      e.stopPropagation();
      const id = t.dataset.id;
      const c = clients().find((x) => x.id === id);
      if (!c) return;
      const present = !hasMarked(c, S.date);
      t.classList.add('on');
      const r = await api('attendance.set', { clientId: id, side: mySide(), date: S.date, present });
      await refresh(true);
      if (!r || !r.queued) toast(present ? T('تم تسجيل الحضور · ') + c.name : T('تم إلغاء الحضور · ') + c.name, present ? 'ok' : '');
      return;
    }

    if (act === 'bulk') {
      const present = t.dataset.v === '1';
      const ids = filteredClients().map((c) => c.id);
      if (!ids.length) { toast(T('لا يوجد عملاء'), 'err'); return; }
      const j = await api('attendance.bulk', { side: mySide(), date: S.date, present, clientIds: ids });
      await refresh(true);
      if (j && j.queued) return; // الرسالة ظهرت من api()
      toast((present ? T('تم تسجيل ') : T('تم إلغاء ')) + (j.changed || 0) + T(' عميل'), 'ok');
      return;
    }

    if (act === 'cal-prev') { S.calMonth = shiftMonth(S.calMonth, -1); render(); return; }
    if (act === 'cal-next') { S.calMonth = shiftMonth(S.calMonth, 1); render(); return; }

    if (act === 'cal-day') {
      const id = t.dataset.id, date = t.dataset.date;
      const c = clients().find((x) => x.id === id);
      if (!c) return;
      const present = !datesOf(c).includes(date);
      const r = await api('attendance.set', { clientId: id, side: mySide(), date, present });
      await refresh(true);
      if (!r || !r.queued) toast(present ? T('تم التسجيل ') + fmtDayMonth(date) : T('تم الحذف ') + fmtDayMonth(date), present ? 'ok' : '');
      return;
    }

    if (act === 'add-att') {
      const date = document.getElementById('attDate').value;
      if (!date) { toast(T('اختر التاريخ'), 'err'); return; }
      const r = await api('attendance.set', { clientId: t.dataset.id, side: mySide(), date, present: true });
      await refresh(true);
      if (!r || !r.queued) toast(T('تم تسجيل الحضور ') + fmtDayMonth(date), 'ok');
      return;
    }

    if (act === 'del-att') {
      e.stopPropagation();
      const r = await api('attendance.set', { clientId: t.dataset.id, side: t.dataset.side, date: t.dataset.date, present: false });
      await refresh(true);
      if (!r || !r.queued) toast(T('تم حذف التاريخ'), '');
      return;
    }

    if (act === 'open-app-qr') { openAppQrModal(); return; }

    if (act === 'open-client-qr') {
      openClientQrModal(clients().find((x) => x.id === t.dataset.id));
      return;
    }

    if (act === 'send-client') {
      openSendClientModal(clients().find((x) => x.id === t.dataset.id));
      return;
    }

    if (act === 'delete-plan') {
      const target = clients().find((x) => x.id === t.dataset.id);
      if (!target) return;
      if (!target.nutritionTraining) { toast(T('لا يوجد نظام محفوظ لهذا العميل'), 'err'); return; }
      if (!confirm(T('حذف النظام الغذائي والتدريبي الخاص بالعميل "') + target.name + T('" نهائيًا؟'))) return;
      try {
        await api('nutritionTraining.delete', { clientId: target.id });
        await refresh();
        toast(T('تم حذف النظام الغذائي والتدريبي'), 'ok');
      } catch (err) {
        toast(T(err.message || 'تعذر حذف النظام'), 'err');
      }
      return;
    }

    if (act === 'discount-delete') {
      if (!confirm(T('حذف هذا الخصم نهائيًا؟'))) return;
      try {
        await api('discount.delete', { id: t.dataset.id });
        await refresh();
        toast(T('تم حذف الخصم'), 'ok');
      } catch (err) {
        toast(T(err.message || 'تعذر حذف الخصم'), 'err');
      }
      return;
    }

    if (act === 'discount-photo-remove') {
      const dForm = document.getElementById('discountsForm');
      if (!dForm) return;
      const dHidden = dForm.querySelector('[name="photo"]');
      if (dHidden) dHidden.value = '';
      const dSlot = dForm.querySelector('[data-discount-photo-preview]');
      if (dSlot) dSlot.innerHTML = '';
      return;
    }

    if (act === 'add-client') { openClientModal(null); return; }

    if (act === 'edit-client') { openClientModal(clients().find((x) => x.id === t.dataset.id)); return; }

    if (act === 'edit-plan') {
      S.plansClientId = t.dataset.id || '';
      go('plans', { id: S.plansClientId });
      return;
    }

    if (act === 'edit-money') { openMoneyModal(clients().find((x) => x.id === t.dataset.id)); return; }

    if (act === 'del-client') {
      const c = clients().find((x) => x.id === t.dataset.id);
      if (!c) return;
      if (!confirm(T('حذف العميل "') + c.name + T('"؟ سيُنقل إلى سلة المهملات ويمكن استعادته خلال 30 يومًا'))) return;
      try {
        await api('client.delete', { id: c.id });
        await refresh();
        toast(T('تم نقل العميل إلى سلة المهملات'), 'ok');
      } catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'restore-client') {
      const item = (S.state.clientTrash || []).find((x) => x.id === t.dataset.id);
      if (!item) { toast(T('هذا العميل ليس في سلة المهملات'), 'err'); return; }
      try {
        await api('client.restore', { id: item.id });
        await refresh();
        toast(T('تم استعادة العميل'), 'ok');
      } catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'add-payment') {
      const c = clients().find((x) => x.id === t.dataset.id);
      if (!c) return;
      const amount = prompt(T('ادخل مبلغ الدفعة:'));
      if (!amount || isNaN(amount) || Number(amount) <= 0) { toast(T('مبلغ غير صحيح'), 'err'); return; }
      const reason = prompt(T('ادخل سبب الدفعة:'));
      if (!reason) { toast(T('السبب مطلوب'), 'err'); return; }
      try {
        await api('payment.save', { clientId: c.id, amount: amount, reason: reason });
        await refresh();
        toast(T('تم تسجيل الدفعة'), 'ok');
      } catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'transfer-client') {
      const c = clients().find((x) => x.id === t.dataset.id);
      if (!c) return;
      const sel = document.getElementById('transferCaptain');
      const newCaptainId = sel ? sel.value : '';
      if (!newCaptainId) { toast(T('اختر الكابتن الجديد'), 'err'); return; }
      const newName = (captains().find((x) => x.id === newCaptainId) || {}).name || '';
      if (!confirm(T('نقل') + ' ' + c.name + ' → ' + newName + '؟')) return;
      try {
        await api('client.transfer', { clientId: c.id, newCaptainId: newCaptainId });
        await refresh();
        toast(T('تم نقل العميل بنجاح'), 'ok');
      } catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'add-captain') { openCaptainModal(null); return; }
    if (act === 'edit-captain') { openCaptainModal(captains().find((x) => x.id === t.dataset.id)); return; }
    if (act === 'del-captain') {
      if (!confirm(T('حذف هذا الكابتن؟'))) return;
      try { await api('captain.delete', { id: t.dataset.id }); await refresh(); toast(T('تم الحذف'), 'ok'); }
      catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'add-rec') { openRecModal(null); return; }
    if (act === 'edit-rec') { openRecModal((S.state.receptionists || []).find((x) => x.id === t.dataset.id)); return; }
    if (act === 'del-rec') {
      if (!confirm(T('حذف هذا الموظف؟'))) return;
      try { await api('receptionist.delete', { id: t.dataset.id }); await refresh(); toast(T('تم الحذف'), 'ok'); }
      catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'add-account') { openAccountModal(null); return; }
    if (act === 'edit-account') { openAccountModal((S.state.accounts || []).find((x) => x.id === t.dataset.id)); return; }
    if (act === 'del-account') {
      if (!confirm(T('حذف هذا الحساب؟'))) return;
      try { await api('account.delete', { id: t.dataset.id }); await refresh(); toast(T('تم الحذف'), 'ok'); }
      catch (err) { toast(T(err.message), 'err'); }
      return;
    }

    if (act === 'export') {
      const what = t.dataset.what;
      const q = '?what=' + what + '&from=' + (S.cmpFrom || '') + '&to=' + (S.cmpTo || '');
      await download('/api/export' + q, what + '-' + todayStr() + '.csv');
      return;
    }

    if (act === 'export-compare') {
      await download('/api/export?what=compare&from=' + (S.cmpFrom || '') + '&to=' + (S.cmpTo || ''),
        'compare-' + todayStr() + '.csv');
      return;
    }

    if (act === 'backup') {
      await download('/api/backup', 'attendance-backup-' + todayStr() + '.json');
      return;
    }
  } catch (err) {
    toast(T(err.message || 'خطأ'), 'err');
  }
});

function setCoach(c) { return new Set(c.attCoach || []); }

/* ------------------------------------------------------------- modals */
function rotationClientFormBody(client) {
  const captainOptions = captains().map((captain) =>
    `<option value="${esc(captain.id)}" ${client && client.captainId === captain.id ? 'selected' : ''}>${esc(captain.name)}</option>`).join('');
  return `
    <div class="field"><label>${T("اسم عميل الروتيشن")} *</label><input name="name" value="${esc(client ? client.name : '')}" required></div>
    <div class="field"><label>${T("ID العميل")}</label><input name="clientId" inputmode="numeric" value="${esc(client ? (client.clientId || '') : '')}" placeholder="${T("مثال: 1116")}"></div>
    <div class="field"><label>${T("رقم الهاتف")}</label><input name="phone" type="tel" inputmode="tel" value="${esc(client ? (client.phone || '') : '')}" placeholder="${T("اختياري")}"></div>
    <div class="field"><label>${T("الكابتن")}</label>
      <select name="captainId" ${client ? '' : 'required'}>
        ${client
          ? `<option value="" ${client.captainId ? '' : 'selected'}>— ${T("بدون كابتن")} —</option>`
          : T('<option value="auto" selected>توزيع تلقائي حسب الروتيشن</option>')}
        ${captainOptions}
      </select>
    </div>
    <div class="field"><label>${T("تاريخ التوزيع")} *</label><input name="distributedAt" type="date" value="${esc(client ? (client.distributedAt || '') : todayStr())}" required></div>
    <div class="note">${client
      ? T('هذا السجل خاص بالروتيشن فقط؛ تعديله لا يؤثر على أي سجل آخر.')
      : T('سيُحفظ هذا السجل ضمن سجلات الروتيشن فقط.')}</div>`;
}

function openRotationClientModal(client) {
  if (!client && S.me.role !== 'manager') return;
  const isEdit = !!client;
  openModal(isEdit ? T('تعديل عميل الروتيشن') : T('إضافة عميل للروتيشن'),
    rotationClientFormBody(client),
    async (fd) => {
      const data = {
        name: fd.get('name'),
        clientId: (fd.get('clientId') || '').trim(),
        phone: fd.get('phone') || '',
        captainId: fd.get('captainId') === 'auto' ? '' : (fd.get('captainId') || ''),
        distributedAt: fd.get('distributedAt') || '',
      };
      if (isEdit) data.id = client.id;
      await api('rotationClient.save', data);
      await refresh();
      toast(isEdit ? T('تم تعديل سجل الروتيشن فقط') : T('تمت الإضافة إلى الروتيشن فقط'), 'ok');
      return true;
    });
}

function openClientModal(c) {
  const forCoach = S.me.role === 'coach';
  const isEdit = !!c;
  openModal(isEdit ? T('تعديل بيانات العميل') : T('إضافة عميل جديد'),
    clientFormBody(c, forCoach),
    async (fd) => {
      const data = clientPayload(fd);
      if (isEdit) data.id = c.id;
      if (forCoach) delete data.captainId;
      await api('client.save', data);
      await refresh();
      toast(isEdit ? T('تم الحفظ') : T('تمت إضافة العميل'), 'ok');
      return true;
    });
}

function openMoneyModal(c) {
  if (!c) return;
  openModal(T('المبالغ — ') + esc(c.name), `
    <div class="field"><label>${T("الإجمالي (المطلوب")})</label><input name="total" type="number" min="0" step="0.5" value="${c.total || 0}"></div>
    <div class="field"><label>${T("المدفوع")}</label><input name="paid" type="number" min="0" step="0.5" value="${c.paid || 0}"></div>
    <div class="note">${T("المتبقي يُحسب تلقائيًا: الإجمالي")} − ${T("المدفوع")}</div>`,
    async (fd) => {
      await api('client.save', {
        id: c.id, name: c.name, code: c.code, captainId: c.captainId,
        subStart: c.subStart, subEnd: c.subEnd, sessions: c.sessions,
        total: fd.get('total'), paid: fd.get('paid'), notes: c.notes, active: c.active,
        _moneyOnly: true,
      });
      await refresh();
      toast(T('تم حفظ المبالغ'), 'ok');
      return true;
    });
}

function openCaptainModal(c) {
  const isEdit = !!c;
  openModal(isEdit ? T('تعديل كابتن') : T('إضافة كابتن'), `
    <div class="field"><label>${T("الاسم")} *</label><input name="name" value="${esc(c ? c.name : '')}" required></div>
    ${isEdit ? `<div class="field"><label><input type="checkbox" name="active" style="width:auto" ${c.active !== false ? 'checked' : ''}> ${T("نشط")}</label></div>` : ''}
    ${isEdit ? '' : T('<div class="note">سيُنشأ حساب دخول تلقائيًا للكابتن برقم سري 1111 (يمكن تغييره من الحسابات)</div>')}`,
    async (fd) => {
      const data = {
        name: fd.get('name'),
        active: isEdit ? (fd.get('active') !== null) : true,
      };
      if (isEdit) data.id = c.id;
      await api('captain.save', data);
      await refresh();
      toast(T('تم الحفظ'), 'ok');
      return true;
    });
}

function openRecModal(r) {
  const isEdit = !!r;
  openModal(isEdit ? T('تعديل موظف ريسيبشن') : T('إضافة موظف ريسيبشن'), `
    <div class="field"><label>${T("الاسم")} *</label><input name="name" value="${esc(r ? r.name : '')}" required></div>
    ${isEdit ? `<div class="field"><label><input type="checkbox" name="active" style="width:auto" ${r.active !== false ? 'checked' : ''}> ${T("نشط")}</label></div>` : ''}
    ${isEdit ? '' : T('<div class="note">سيُنشأ حساب دخول تلقائيًا برقم سري 2222 (يمكن تغييره من الحسابات)</div>')}`,
    async (fd) => {
      const data = { name: fd.get('name'), active: isEdit ? (fd.get('active') !== null) : true };
      if (isEdit) data.id = r.id;
      await api('receptionist.save', data);
      await refresh();
      toast(T('تم الحفظ'), 'ok');
      return true;
    });
}

function openAccountModal(a) {
  const isEdit = !!a;
  const refList = (arr, label, sel) =>
    `<option value="">— ${T("بدون")} —</option>` + arr.map((x) =>
      `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

  openModal(isEdit ? T('تعديل حساب') : T('إضافة حساب'), `
    <div class="field"><label>${T("الاسم")} *</label><input name="name" value="${esc(a ? a.name : '')}" required></div>
    <div class="field"><label>${T("الصلاحية")} *</label>
      <select name="role" id="accRole">
        ${['manager', 'coach', 'reception'].map((r) =>
    `<option value="${r}" ${a && a.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}
      </select>
    </div>
    <div class="field"><label>${T("المرتبط بـ")}</label>
      <select name="refId" id="accRef">
        ${refList(captains(), T('كابتن'), a ? a.refId : '')}
      </select>
      <div class="hint">${T("اختر الكابتن أو موظف الريسيبشن المرتبط بهذا الحساب")}</div>
    </div>
    <div class="field"><label>${isEdit ? T('رقم سري جديد (اتركه فارغًا للإبقاء)') : T('الرقم السري *')}</label>
      <input name="pin" type="text" inputmode="numeric" ${isEdit ? '' : 'required'} placeholder="${isEdit ? '••••' : T('4-10 أرقام')}">
    </div>
    ${isEdit ? `<div class="field"><label><input type="checkbox" name="active" style="width:auto" ${a.active !== false ? 'checked' : ''}> ${T("نشط")}</label></div>` : ''}`,
    async (fd) => {
      const data = {
        name: fd.get('name'), role: fd.get('role'), refId: fd.get('refId') || '',
        pin: fd.get('pin') || '', active: isEdit ? (fd.get('active') !== null) : true,
      };
      if (isEdit) data.id = a.id;
      await api('account.save', data);
      await refresh();
      toast(T('تم الحفظ'), 'ok');
      return true;
    });

  // dynamic ref list per role
  const roleSel = document.getElementById('accRole');
  const refSel = document.getElementById('accRef');
  if (roleSel && refSel) {
    roleSel.addEventListener('change', () => {
      const r = roleSel.value;
      const cur = refSel.value;
      const arr = r === 'coach' ? captains() : r === 'reception' ? (S.state.receptionists || []) : [];
      refSel.innerHTML = `<option value="">— ${T("بدون")} —</option>` + arr.map((x) =>
        `<option value="${x.id}" ${cur === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
      refSel.disabled = r === 'manager';
    });
    roleSel.dispatchEvent(new Event('change'));
    if (a && a.refId) refSel.value = a.refId;
  }
}

/* --------------------------------------------------------------- boot */
async function boot() {
  // ابدأ طلبات بيانات الدخول بالتوازي بدل انتظارها واحدًا بعد الآخر
  const usersReady = loadUsers().catch(() => { /* server not ready */ });
  const publicReady = loadPublicClients();

  if (S.pendingClientId) {
    await Promise.all([usersReady, publicReady]);
    try {
      const r = await fetch('/api/public/client?id=' + encodeURIComponent(S.pendingClientId));
      if (!r.ok) throw new Error(T('العميل غير موجود'));
      S.publicClient = await r.json();
      S.pendingClientId = '';
      renderPublicClient();
      return;
    } catch (e) {
      S.pendingClientId = '';
      S.publicClient = null;
      root.innerHTML = `<div class="login-wrap"><div class="login-card"><div class="empty"><div class="big">😕</div>${esc(T(e.message || 'العميل غير موجود'))}</div></div></div>`;
      return;
    }
  }

  if (S.token) {
    // اعرض أسرع ما يمكن من الكاش المحلي ثم حدّث بالبيانات الحديثة في الخلفية.
    // هذا يمنع انتظار /api/state (وخادم بيبرد/بي眠) قبل رؤية التطبيق.
    const cachedEarly = loadStateCache();
    if (cachedEarly && cachedEarly.state) {
      S.state = cachedEarly.state;
      S.me = cachedEarly.me || cachedEarly.state.me;
      S.lastSync = cachedEarly.savedAt ? new Date(cachedEarly.savedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '--:--';
      S.offline = false;
      openPendingClient();
      render();
      connectSSE();
    }

    // حمّل الحالة بالتوازي مع users/public بدل 3 رحلات شبكة متتالية
    let stateError = null;
    const stateReady = loadState().catch((e) => { stateError = e; });
    await Promise.all([usersReady, publicReady, stateReady]);
    try {
      if (stateError) throw stateError;
      openPendingClient();
      render();
      connectSSE();
      flushOfflineQueue();
      return;
    } catch (e) {
      const offline = isNetworkError(e);
      const cached = loadStateCache();
      if ((offline || !(e && e.status === 401)) && cached && cached.state) {
        S.state = cached.state;
        S.me = cached.me || cached.state.me || S.me;
        S.lastSync = cached.savedAt ? new Date(cached.savedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '--:--';
        S.offline = true;
        openPendingClient();
        render();
        if (offline) toast(T('وضع أوفلاين — يتم عرض آخر بيانات محفوظة'), 'err');
        window.addEventListener('online', () => { flushOfflineQueue().then(() => { if (navigator.onLine) refresh(true); }); }, { once: false });
        return;
      }
      if (offline) {
        root.innerHTML = `
          <div class="login-wrap">
            <div class="login-card" style="text-align:center">
              <div class="brand-mark"><img src="/brand-160.jpg" alt="CrossFit Oxygen" width="160" height="160"></div>
              <div class="empty" style="margin-top:14px">
                <div class="big">📡</div>
                <div style="font-weight:700; margin-bottom:6px">${esc(T('لا يوجد اتصال بالإنترنت'))}</div>
                <div class="muted small">${esc(T('افتح التطبيق مرة واحدة والنت شغال علشان يحفظ البيانات للعرض بدون نت.'))}</div>
              </div>
              <button type="button" class="btn" style="margin-top:14px; width:100%" id="retryBootBtn">${T('إعادة المحاولة')}</button>
            </div>
          </div>`;
        const rb = document.getElementById('retryBootBtn');
        if (rb) rb.addEventListener('click', () => { location.reload(); });
        window.addEventListener('online', () => location.reload(), { once: true });
        return;
      }
      // خطأ جلسة حقيقي (401) فقط نمسح التوكن
      if (e && e.status === 401) {
        S.token = '';
        localStorage.removeItem('pt_token');
        localStorage.removeItem('pt-token');
      }
    }
  }

  // مفيش توكن — اعرض شاشة الدخول فورًا من الكاش ثم حدّث الحسابات في الخلفية
  try {
    const cu = JSON.parse(localStorage.getItem('pt_users_cache') || 'null');
    if (Array.isArray(cu) && cu.length) S.users = cu;
    const cp = JSON.parse(localStorage.getItem('pt_pubclients_cache') || 'null');
    if (Array.isArray(cp) && cp.length) S.publicClients = cp;
  } catch (e) { /* ignore */ }

  // مفيش توكن لكن فيه كاش — افتح أوفلاين بدل شاشة الدخول (فقط عند عدم وجود نت)
  if (!navigator.onLine) {
    const cachedNoToken = loadStateCache();
    if (cachedNoToken && cachedNoToken.state) {
      S.state = cachedNoToken.state;
      S.me = cachedNoToken.me || cachedNoToken.state.me;
      S.lastSync = cachedNoToken.savedAt ? new Date(cachedNoToken.savedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '--:--';
      S.offline = true;
      openPendingClient();
      render();
      toast(T('وضع أوفلاين — يتم عرض آخر بيانات محفوظة'), 'err');
      return;
    }
  }

  renderLogin(); // فوري بدون انتظار الشبكة

  // حدّث القائمة عند وصول بيانات الشبكة (بدون مقاطعة المستخدم لو بيكتب)
  Promise.all([usersReady, publicReady]).then(() => {
    if (S.state) return;
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA');
    if (!typing && !document.querySelector('.modal-back')) renderLogin();
  }).catch(() => { /* ignore */ });
}

/* ============================================================ تغيير اللغة
   النصوص المترجمة عند تحميل الصفحة (الأيام/الشهور/التسميات) تُعاد بناؤها
   فور تبديل اللغة حتى لا يبقى أي نص باللغة القديمة */
function rebuildTranslatedTexts() {
  AR_DAYS = [T('الأحد'), T('الاثنين'), T('الثلاثاء'), T('الأربعاء'), T('الخميس'), T('الجمعة'), T('السبت')];
  AR_MONTHS = [T('يناير'), T('فبراير'), T('مارس'), T('أبريل'), T('مايو'), T('يونيو'),
    T('يوليو'), T('أغسطس'), T('سبتمبر'), T('أكتوبر'), T('نوفمبر'), T('ديسمبر')];
  FLOOR_TASKS = [T('تكيفات'), T('إضاءة'), T('ستاير'), T('نظافة'), T('أرضيات'), T('مرايات'), T('أجهزة'), T('البار'), T('خشب'), T('زرع'), T('الضامبل'), T('الاكسسوارات')];
  FLOOR_STATUSES = [
    { id: 'good', label: T('سليم / تم') },
    { id: 'cleaning', label: T('يحتاج نظافة') },
    { id: 'maintenance', label: T('يحتاج صيانة') },
  ];
  VIEWS = {
    home: { label: T('الحضور'), ico: '✓' },
    dashboard: { label: T('لوحة القيادة'), ico: '📊', mgr: true },
    clients: { label: T('العملاء'), ico: '👥' },
    rotation: { label: T('روتيشن العملاء'), ico: '↻', rotation: true },
    floor: { label: T('مهام الفلور'), ico: '🧰', floor: true },
    plans: { label: T('تغذية وتدريب'), ico: '🥗' },
    discounts: { label: T('الخصومات'), ico: '📉' },
    compare: { label: T('المقارنة'), ico: '⚖', mgr: true },
    manage: { label: T('الإدارة'), ico: '⚙', mgr: true },
    me: { label: T('حسابي'), ico: '👤' },
  };
  MEASUREMENT_FIELDS = [
    { key: 'age', label: T('السن') },
    { key: 'armRight', label: T('الذراع الايمن') },
    { key: 'armLeft', label: T('الذراع الايسر') },
    { key: 'shoulder', label: T('الكتف') },
    { key: 'chest', label: T('الصدر') },
    { key: 'back', label: T('الظهر') },
    { key: 'belly', label: T('البطن') },
    { key: 'legRight', label: T('الرجل اليمنى') },
    { key: 'legLeft', label: T('الرجل اليسرى') },
    { key: 'glutes', label: T('عضلات المؤخرة') },
    { key: 'calves', label: T('السمانة') },
  ];
  MEASUREMENT_SIDE_FIELDS = MEASUREMENT_FIELDS.filter(({ key }) => key !== 'age');
  TRAINING_SPLIT_DAYS = {
    ppl: [
      { key: 'push', label: T('Push (دفع)') },
      { key: 'pull', label: T('Pull (سحب)') },
      { key: 'leg', label: T('Leg (أرجل)') },
    ],
    upper_lower: [
      { key: 'upper', label: T('Upper (علوي)') },
      { key: 'lower', label: T('Lower (سفلي)') },
    ],
    full_body: [
      { key: 'fullBody', label: T('Full Body (جسم بالكامل)') },
    ],
    custom: [
      { key: 'custom', label: T('Custom (مخصص)') },
    ],
  };
  DISCOUNT_DAY_OPTIONS = [
    { days: 0.25, label: T('ربع يوم') },
    { days: 0.5, label: T('نصف يوم') },
    { days: 0.75, label: T('3/4 يوم') },
    { days: 1, label: T('يوم') },
    { days: 2, label: T('يومين') },
    { days: 3, label: T('3 أيام') },
    { days: 4, label: T('4 أيام') },
    { days: 5, label: T('5 أيام') },
  ];
}

/* يستدعاه i18n.js فور تغيير اللغة */
window.__onLangChange = function () {
  try { rebuildTranslatedTexts(); } catch (e) { /* ignore */ }
  document.title = T('CrossFit Oxygen C2 — نظام متابعة الحضور والروتيشن');
  /* لو نافذة منبثقة مفتوحة نترك الصفحة كما هي حتى لا نضيّع ما يُكتب فيها */
  const modalOpen = !!document.querySelector('.modal-back');
  if (!modalOpen) {
    try {
      if (S.token) render();
      else renderLogin();
    } catch (e) { /* ignore */ }
  }
  toast(T('تم تغيير اللغة'), 'ok');
};

/* ============================================================ مشاركة من الموبايل */
async function shareCurrent() {
  const url = location.href;
  const payload = {
    title: document.title,
    text: T('نظام متابعة الحضور والروتيشن — CrossFit Oxygen C2'),
    url: url,
  };
  if (navigator.share) {
    try {
      await navigator.share(payload);
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return; /* المستخدم ألغى */
    }
  }
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      copied = true;
    }
  } catch (e) { /* نجرب الطريقة القديمة */ }
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) { copied = false; }
  }
  if (!copied) {
    /* آخر بديل: نعرض الرابط لينسخه يدويًا */
    try { window.prompt(T('انسخ الرابط'), url); } catch (e) { /* ignore */ }
    return;
  }
  toast(T('تم نسخ الرابط'), 'ok');
}

/* ============================================================ تحديث تلقائي
   لو نزّل السيرفر نسخة أحدث من الواجهة نعرض شريط "يتوفر تحديث جديد" */
function currentAppVersion() {
  const m = document.querySelector('meta[name="app-version"]');
  return m ? m.content : '';
}

function showUpdateBar() {
  if (document.getElementById('updateBar')) return;
  const bar = document.createElement('div');
  bar.id = 'updateBar';
  bar.className = 'update-bar';
  bar.innerHTML =
    `<span>📱 ${T('يتوفر تحديث جديد — اضغط لتحديث الصفحة وعرض آخر نسخة')}</span>` +
    `<button type="button" class="btn" id="updateNowBtn">${T('تحديث الآن')}</button>` +
    `<button type="button" class="btn ghost" id="updateLaterBtn">${T('لاحقًا')}</button>`;
  document.body.appendChild(bar);
  document.getElementById('updateNowBtn').addEventListener('click', () => location.reload());
  document.getElementById('updateLaterBtn').addEventListener('click', () => bar.remove());
}

async function checkForUpdate() {
  if (document.hidden) return;
  if (document.getElementById('updateBar')) return;
  try {
    const r = await fetch('/index.html', { cache: 'no-store' });
    const html = await r.text();
    const m = html.match(/name="app-version" content="([^"]+)"/);
    const mine = currentAppVersion();
    if (m && m[1] && mine && m[1] !== mine) showUpdateBar();
  } catch (e) { /* offline */ }
}

/* polling to stay in sync across devices (fallback for SSE) */
setInterval(syncFromServer, 20000);

/* فحص نسخة الواجهة كل دقيقة + عند العودة للصفحة */
setInterval(checkForUpdate, 60000);
setTimeout(checkForUpdate, 4000);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.token) refresh(true);
  if (!document.hidden) checkForUpdate();
});
window.addEventListener('pagehide', flushStateCache);

/* don't yank focus out of a field the user is typing in */
function typingInField() {
  const ae = document.activeElement;
  if (!ae) return false;
  const tag = (ae.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

window.addEventListener('online', async () => {
  S.offline = false;
  renderSyncBadge();
  if (!S.token) return;
  if (readOfflineQueue().length) {
    await flushOfflineQueue();
  } else {
    try { await loadState(); render(); } catch (e) { /* ignore */ }
  }
});
window.addEventListener('offline', () => {
  S.offline = true;
  renderSyncBadge();
});

boot();

/* تسجيل Service Worker: فتح فورًا من الكاش + العمل بدون إنترنت */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => { /* غير مدعوم */ });
  });
}

