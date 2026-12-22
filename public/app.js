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

const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const FLOOR_TASKS = ['تكيفات', 'إضاءة', 'ستاير', 'نظافة', 'أرضيات', 'مرايات', 'أجهزة', 'البار', 'خشب', 'زرع', 'الضامبل', 'الاكسسوارات'];
const FLOOR_STATUSES = [
  { id: 'good', label: 'سليم / تم' },
  { id: 'cleaning', label: 'يحتاج نظافة' },
  { id: 'maintenance', label: 'يحتاج صيانة' },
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
function cur() { return (S.state && S.state.settings && S.state.settings.currency) || 'ج.م'; }
function money(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US') + ' ' + cur();
}
function roleLabel(r) {
  return r === 'manager' ? 'مدير' : r === 'coach' ? 'كابتن' : r === 'reception' ? 'ريسيبشن' : r;
}

/* ------------------------------------------------------------------ state */
const S = {
  token: localStorage.getItem('pt_token') || '',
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
  calMonth: ymOf(todayStr()),
  mtab: 'captains',
  activityRole: 'all',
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
  plansClientId: '',
  loginRole: 'coach',
  loginName: '',
  lastSync: '',
};

let clientSearchTimer = null;
let floorSearchTimer = null;

/* -------------------------------------------------------------------- api */
async function api(op, data) {
  const r = await fetch('/api/op', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
    body: JSON.stringify({ op, data: data || {} }),
  });
  let j = {};
  try { j = await r.json(); } catch (e) { /* ignore */ }
  if (r.status === 401) { doLogout(true); throw new Error(j.error || 'انتهت الجلسة'); }
  if (!r.ok || j.error) throw new Error(j.error || 'حدث خطأ');
  return j;
}

async function loadState() {
  const r = await fetch('/api/state', { headers: { Authorization: 'Bearer ' + S.token } });
  if (!r.ok) throw new Error('bad session');
  S.state = await r.json();
  S.me = S.state.me;
  S.lastSync = nowHM();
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
    S.floorError = e.message || 'تعذر تحميل تقارير الفحص';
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
    if (!silent || S.state.version !== prev) render();
  } catch (e) {
    if (!silent) toast(e.message, 'err');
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
  const r = await fetch('/api/users');
  if (!r.ok) throw new Error('تعذر تحميل حسابات الدخول');
  const users = await r.json();
  if (!Array.isArray(users)) throw new Error('استجابة حسابات الدخول غير صالحة');
  S.users = users;
}

async function loadPublicClients() {
  const r = await fetch('/api/public/clients');
  if (r.ok) S.publicClients = await r.json();
}

async function download(url, filename) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + S.token } });
  if (!r.ok) { toast('فشل التحميل', 'err'); return; }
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
    toast('العميل غير موجود أو خارج نطاق حسابك', 'err');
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
      <h3>باركود فتح التطبيق</h3>
      <img src="${qr}" alt="باركود التطبيق" style="width:min(300px,100%);aspect-ratio:1;border:1px solid var(--line);border-radius:12px;background:white">
      <div style="direction:ltr;word-break:break-all;margin:12px 0">${esc(url)}</div>
      <div class="m-actions" style="justify-content:center">
        <a class="btn" href="${qr}" target="_blank" rel="noopener">فتح / تنزيل الباركود</a>
        <a class="btn outline" href="${esc(url)}" target="_blank" rel="noopener">فتح التطبيق</a>
        <button class="btn ghost" type="button" data-x="cancel">إغلاق</button>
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
      <h3>باركود العميل — ${esc(c.name)}</h3>
      <img src="${qr}" alt="باركود العميل" style="width:min(300px,100%);aspect-ratio:1;border:1px solid var(--line);border-radius:12px;background:white">
      <div class="note" style="margin:12px 0">مسح الباركود يفتح صفحة عرض النظام الغذائي والتدريبي وجلسات البرايفت للعميل (للاطلاع والمشاهدة فقط).</div>
      <div class="m-actions" style="justify-content:center">
        <a class="btn" href="${qr}" target="_blank" rel="noopener">فتح / تنزيل الباركود</a>
        <button class="btn ghost" type="button" data-x="cancel">إغلاق</button>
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
  return `أهلاً ${c.name} 👋\nدي خطتك الغذائية والتدريبية وجلسات البرايفت الخاصة بيك للاطلاع والمشاهدة فقط:\n${clientPublicUrl(c.id)}`;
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
      <h3>إرسال النظام وجلسات البرايفت — ${esc(c.name)}</h3>
      <div class="note" style="margin-bottom:10px">هيتم إرسال رابط صفحة للعميل للاطلاع والمشاهدة فقط، بدون أي صلاحية تعديل.</div>
      ${c.phone
        ? `<div class="kv"><span class="k">هاتف العميل</span><span class="v" dir="ltr">${esc(c.phone)}</span></div>`
        : `<div class="note" style="margin-bottom:10px">رقم الهاتف غير مسجل؛ يمكنك نسخ الرابط أو الرسالة وإرسالها يدويًا.</div>`}
      <div class="field" style="margin-top:10px">
        <label for="sendClientMessage">نص الرسالة</label>
        <textarea id="sendClientMessage" readonly rows="4" style="min-height:110px">${esc(message)}</textarea>
      </div>
      <div class="field">
        <label for="sendClientUrl">رابط الصفحة</label>
        <input id="sendClientUrl" readonly value="${esc(url)}" style="direction:ltr">
      </div>
      <div class="m-actions" style="flex-wrap:wrap">
        <a class="btn" id="sendClientWhatsApp" href="${esc(waUrl)}" target="_blank" rel="noopener">إرسال على واتساب</a>
        <button class="btn outline" type="button" id="sendClientCopyMessage">نسخ الرسالة</button>
        <button class="btn outline" type="button" id="sendClientCopyUrl">نسخ الرابط</button>
        <a class="btn outline" href="${esc(url)}" target="_blank" rel="noopener">معاينة الصفحة</a>
        <button class="btn ghost" type="button" data-x="cancel">إغلاق</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelector('[data-x="cancel"]').addEventListener('click', close);
  back.querySelector('#sendClientCopyMessage').addEventListener('click', async () => {
    const ok = await copyToClipboard(message);
    toast(ok ? 'تم نسخ الرسالة' : 'تعذر نسخ الرسالة', ok ? 'ok' : 'err');
  });
  back.querySelector('#sendClientCopyUrl').addEventListener('click', async () => {
    const ok = await copyToClipboard(url);
    toast(ok ? 'تم نسخ الرابط' : 'تعذر نسخ الرابط', ok ? 'ok' : 'err');
  });
}

function publicPlanHtml(nt) {
  if (!nt || typeof nt !== 'object') {
    return `<div class="card"><div class="card-title">النظام الغذائي والتدريبي</div><div class="note">لم يقم الكابتن بإضافة نظام غذائي أو تدريبي بعد.</div></div>`;
  }
  const updated = nt.updatedAt ? `آخر تحديث: ${localDateTime(nt.updatedAt)}` : '';
  const macros = [
    nt.calories ? `السعرات: ${esc(nt.calories)}` : '',
    nt.protein ? `البروتين: ${esc(nt.protein)}` : '',
    nt.carbs ? `الكربوهيدرات: ${esc(nt.carbs)}` : '',
    nt.fats ? `الدهون: ${esc(nt.fats)}` : '',
  ].filter(Boolean);
  return `
    <div class="card client-plan-card">
      <div class="card-title">النظام الغذائي والتدريبي</div>
      <div class="row-sub" style="margin-bottom:10px">
        ${nt.nutritionDate ? `تاريخ النظام: ${esc(nt.nutritionDate)}` : ''}
        ${nt.nutritionDate && updated ? ' · ' : ''}${updated}
      </div>
      <div class="plans-grid">
        <section class="plan-box nutrition">
          <div class="plan-box-head"><span class="plan-ico">🥗</span><h3>النظام الغذائي</h3></div>
          ${macros.length ? `<div class="plan-badges">${macros.map((b) => `<span class="badge gray">${b}</span>`).join('')}</div>` : ''}
          ${mealsReadHtml(nt)}
          ${nt.captainNotes ? `<div class="plan-content">${esc(nt.captainNotes)}</div>` : ''}
        </section>
        <section class="plan-box training">
          <div class="plan-box-head"><span class="plan-ico">🏋️</span><h3>النظام التدريبي</h3></div>
          ${trainingReadHtml(nt)}
        </section>
      </div>
      ${planResultsReadHtml(nt)}
    </div>`;
}

function renderPublicClient() {
  const c = S.publicClient;
  if (!c) {
    root.innerHTML = `<div class="login-wrap"><div class="login-card"><div class="empty"><div class="big">😕</div>العميل غير موجود</div></div></div>`;
    return;
  }
  const progress = c.sessions ? Math.min(100, Math.round((c.attended / c.sessions) * 100)) : 0;
  const attDates = Array.isArray(c.attDates) ? c.attDates : [];
  const attendanceHtml = attDates.length
    ? `<div class="chips">${attDates.map((d) => `<span class="chip">${dateValue(fmtShort(d))}</span>`).join('')}</div>`
    : `<div class="note">لا يوجد حضور مسجل حتى الآن.</div>`;
  root.innerHTML = `
    <div class="login-wrap">
      <div class="login-card" style="max-width:760px;text-align:right">
        <div style="text-align:center">
          <div class="brand-mark"><img src="/crossfit-oxygen.jpeg" alt="CrossFit Oxygen"></div>
          <h1>${esc(c.name)}</h1>
          <div class="sub">${esc(c.captainName || '—')} · كود ${esc(c.code || '—')}</div>
        </div>
        <div class="stats" style="grid-template-columns:repeat(3,1fr)">
          <div class="stat"><div class="n">${c.sessions || 0}</div><div class="l">جلسات البرايفت</div></div>
          <div class="stat blue"><div class="n">${c.attended || 0}</div><div class="l">عدد الحضور</div></div>
          <div class="stat ${c.remaining > 0 ? 'red' : ''}"><div class="n">${c.remaining || 0}</div><div class="l">المتبقي</div></div>
        </div>
        <div class="card">
          <div class="card-title">بيانات الاشتراك</div>
          <div class="kv"><span class="k">الكابتن</span><span class="v">${esc(c.captainName || '—')}</span></div>
          <div class="kv"><span class="k">الكود / الرقم</span><span class="v">${esc(c.code || '—')}</span></div>
          <div class="kv"><span class="k">تاريخ الاشتراك</span><span class="v">${c.subStart ? dateValue(fmtShort(c.subStart)) : '—'}</span></div>
          <div class="kv"><span class="k">تاريخ الانتهاء</span><span class="v">${c.subEnd ? dateValue(fmtShort(c.subEnd)) : '—'}</span></div>
          <div class="kv"><span class="k">الحالة</span><span class="v">${c.active ? (c.subEnd && c.subEnd < todayStr() ? 'منتهي' : 'نشط') : 'ملغي'}</span></div>
          ${c.sessions ? `<div class="bar" style="margin-top:14px"><i class="${c.remaining === 0 ? 'over' : progress > 85 ? 'warn' : ''}" style="width:${progress}%"></i></div>` : ''}
        </div>
        <div class="card">
          <div class="card-title">جلسات البرايفت</div>
          <div class="row-sub" style="margin-bottom:10px">إجمالي الجلسات: <strong>${c.sessions || 0}</strong> · الحضور: <strong>${c.attended || 0}</strong> · المتبقي: <strong>${c.remaining || 0}</strong></div>
          ${attendanceHtml}
        </div>
        ${publicPlanHtml(c.nutritionTraining)}
        <div class="note" style="text-align:center">هذه الصفحة للاطلاع والمشاهدة فقط ولا يمكن تعديل أي بيانات منها.</div>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ login */
function renderLogin() {
  const roles = [
    { id: 'manager', label: 'المديرون' },
    { id: 'coach', label: 'الكباتن' },
    { id: 'reception', label: 'الريسيبشن' },
    { id: 'client', label: 'العملاء' },
  ].filter((r) => S.users.some((u) => u.role === r.id));
  if (!roles.some((r) => r.id === 'client') && S.publicClients.length) {
    roles.push({ id: 'client', label: 'العملاء' });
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
        <div class="brand-mark"><img src="/crossfit-oxygen.jpeg" alt="CrossFit Oxygen"></div>
        <h1>CROSSFIT OXYGEN C2</h1>
        <div class="sub">سجّل الدخول للمتابعة بين الكباتن والريسيبشن</div>

        <div class="role-tabs">
          ${roles.map((r) => `<button data-act="login-role" data-role="${r.id}" class="${r.id === S.loginRole ? 'active' : ''}">${r.label}</button>`).join('')}
        </div>

        <form id="loginForm">
          <div class="field">
            <label>الاسم</label>
            <select name="name">
              ${names.map((n) => `<option value="${esc(n.name)}" ${n.name === S.loginName ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>${S.loginRole === 'client' ? 'الكود / الرقم السري' : 'الرقم السري'}</label>
            <input name="pin" type="${S.loginRole === 'client' ? 'password' : 'password'}" inputmode="text" autocomplete="${S.loginRole === 'client' ? 'off' : 'current-password'}" placeholder="${S.loginRole === 'client' ? 'كود العميل' : '••••'}" required>
          </div>
          <button class="btn" type="submit" id="loginBtn">دخول</button>
        </form>
        <div class="note" style="margin-top:14px;text-align:center">
          البيانات محفوظة على خادم المنشأة ومتزامنة بين جميع الأجهزة
        </div>
        <div style="margin-top:16px;text-align:center">
          <img src="${qrImageUrl(appPublicUrl(), 150)}" alt="باركود رابط التطبيق" style="width:150px;height:150px;border:1px solid var(--line);border-radius:10px;padding:6px;background:white">
          <div class="sub" style="margin:8px 0 0">امسح الباركود لفتح التطبيق على الموبايل</div>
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
        if (!r.ok) throw new Error(j.error || 'بيانات الدخول غير صحيحة');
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
      if (!r.ok) throw new Error(j.error || 'خطأ في الدخول');
      S.token = j.token;
      localStorage.setItem('pt_token', j.token);
      await loadState();
      S.view = 'home';
      openPendingClient();
      render();
      connectSSE();
      toast('أهلاً ' + j.me.name, 'ok');
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.textContent = 'دخول';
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
  try {
    await loadUsers();
  } catch (e) {
    toast(e.message || 'تعذر تحديث حسابات الدخول', 'err');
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

function filteredClients() {
  const q = S.q.trim().toLowerCase();
  return clients().filter((c) => {
    if (c.active === false) return false;
    if (S.capFilter !== 'all' && c.captainId !== S.capFilter) return false;
    if (q) {
      const hay = (c.name + ' ' + (c.code || '') + ' ' + (c.phone || '')).toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    if (S.statusFilter === 'in' && isExpired(c)) return false;
    if (S.statusFilter === 'out' && !isExpired(c)) return false;
    if (S.statusFilter === 'here' && !hasMarked(c, S.date)) return false;
    if (S.statusFilter === 'miss' && hasMarked(c, S.date)) return false;
    if (S.statusFilter === 'due' && dueOf(c) <= 0) return false;
    return true;
  });
}

/* ------------------------------------------------------------- navigation */
const VIEWS = {
  home: { label: 'الحضور', ico: '✓' },
  clients: { label: 'العملاء', ico: '👥' },
  rotation: { label: 'روتيشن العملاء', ico: '↻', rotation: true },
  floor: { label: 'مهام الفلور', ico: '🧰', floor: true },
  plans: { label: 'تغذية وتدريب', ico: '🥗' },
  discounts: { label: 'الخصومات', ico: '📉' },
  compare: { label: 'المقارنة', ico: '⚖', mgr: true },
  manage: { label: 'الإدارة', ico: '⚙', mgr: true },
  me: { label: 'حسابي', ico: '👤' },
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
    ? (S.me.role === 'reception' ? 'حضور العميل' : 'تفاصيل العميل')
    : (VIEWS[S.view] ? VIEWS[S.view].label : '');

  root.innerHTML = `
    <div class="app">
      <header class="topbar">
        <div class="tb-title">
          ${esc(title)}
          <small>${esc(S.me.name)} · ${roleLabel(S.me.role)} · <span class="sync-dot" id="syncDot"></span> <span id="syncTxt">${S.lastSync}</span></small>
        </div>
        <button class="tb-btn" data-act="refresh">تحديث</button>
      </header>
      <nav class="bottom-nav">${nav}</nav>
      <main class="main">${viewHtml()}</main>
    </div>
    ${S.view === 'clients' && S.me.role !== 'coach' ? fabHtml() : ''}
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
  return `<button class="fab" data-act="add-client" title="إضافة عميل">＋</button>`;
}

function viewHtml() {
  if (S.me.role === 'reception' && !['home', 'client', 'me'].includes(S.view)) return homeHtml();
  switch (S.view) {
    case 'home': return homeHtml();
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

/* ------------------------------------------------------------------ home */
function homeHtml() {
  const list = filteredClients();
  const here = list.filter((c) => hasMarked(c, S.date)).length;
  const side = mySide();
  const sideLabel = side === 'coach' ? 'الكابتن' : 'الريسيبشن';

  const seg = S.me.role === 'manager' ? `
    <div class="seg ${S.side === 'coach' ? 'coach' : 'rec'}">
      <button data-act="side" data-side="coach" class="${S.side === 'coach' ? 'active' : ''}">الكباتن</button>
      <button data-act="side" data-side="reception" class="${S.side === 'reception' ? 'active' : ''}">الريسيبشن</button>
    </div>` : `
    <span class="badge ${side === 'coach' ? 'blue' : 'green'}">تسجيل: ${sideLabel}</span>`;

  const capOptions = ['<option value="all">كل الكباتن</option>']
    .concat(captains().map((c) => `<option value="${c.id}" ${S.capFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`))
    .join('');

  const rows = list.map((c) => rowHtml(c)).join('');

  return `
    <div class="toolbar">
      <div class="grow"><input class="search" id="q" placeholder="🔍 بحث بالاسم أو الكود أو الهاتف..." value="${esc(S.q)}"></div>
      ${S.me.role !== 'coach' ? `<select class="chip-select" id="capFilter">${capOptions}</select>` : ''}
    </div>

    <div class="toolbar">
      <input type="date" class="chip-select" id="datePick" value="${S.date}">
      ${seg}
    </div>

    <div class="pill-row" style="margin-bottom:12px">
      ${[['all', 'الكل'], ['miss', 'لم يحضروا'], ['here', 'حضروا'], ['due', 'عليهم مبلغ'], ['out', 'منتهين']]
      .filter(([k]) => S.me.role !== 'reception' || k === 'all' || k === 'miss' || k === 'here')
      .map(([k, l]) => `<button class="pill ${S.statusFilter === k ? 'active' : ''}" data-act="status" data-k="${k}">${l}</button>`).join('')}
    </div>

    <div class="stats">
      <div class="stat"><div class="n">${list.length}</div><div class="l">إجمالي العملاء</div></div>
      <div class="stat green"><div class="n">${here}</div><div class="l">حضروا ${dateValue(fmtDayMonth(S.date))}</div></div>
      <div class="stat red"><div class="n">${list.length - here}</div><div class="l">لم يحضروا</div></div>
    </div>

    <div class="card" style="padding:11px 13px">
      <div class="row-actions">
        <button class="btn sm" data-act="bulk" data-v="1">تسجيل الكل حاضر</button>
        <button class="btn sm ghost" data-act="bulk" data-v="0">إلغاء الكل</button>
        <span style="flex:1"></span>
        <span class="badge ${side === 'coach' ? 'blue' : 'green'}">${sideLabel}</span>
      </div>
    </div>

    <div class="list" id="list">
      ${rows || `<div class="empty"><div class="big">🔍</div>لا يوجد عملاء مطابقون</div>`}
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

  const attendanceOnly = S.me.role === 'reception';
  return `
    <div class="row open" data-act="open-client" data-id="${c.id}">
      <div class="row-main">
        <div class="row-title">
          ${esc(c.name)}
          ${expired && !attendanceOnly ? '<span class="badge red">منتهي</span>' : ''}
          ${c.sessions ? `<span class="badge gray">${att}/${total} جلسة</span>` : ''}
          ${S.me.role === 'manager' && due > 0 ? `<span class="badge amber">مستحق ${money(due)}</span>` : ''}
        </div>
        <div class="row-sub">${esc(captainName(c.captainId))}${!attendanceOnly && c.phone ? ' · هاتف ' + esc(c.phone) : ''}${!attendanceOnly && c.subEnd ? ' · ينتهي ' + dateValue(fmtShort(c.subEnd)) : ''}</div>
        ${total ? `<div class="bar"><i class="${barClass}" style="width:${pct}%"></i></div>` : ''}
      </div>
      <button class="att-btn ${marked ? (side === 'coach' ? 'on-coach' : 'on-rec') : ''}"
              data-act="toggle" data-id="${c.id}"
              aria-label="${marked ? 'إلغاء الحضور' : 'تسجيل حضور'}">${marked ? '✓' : ''}</button>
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

  const capOptions = ['<option value="all">كل الكباتن</option>']
    .concat(captains().map((c) => `<option value="${c.id}" ${S.capFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`))
    .join('');

  const canSeeMoney = S.me.role === 'manager' || S.me.role === 'coach';
  const totalDue = canSeeMoney
    ? list.reduce((s, c) => s + dueOf(c), 0) : 0;

  return `
    <div class="toolbar">
      <div class="grow"><input class="search" id="q" placeholder="🔍 بحث بالاسم أو الكود أو الهاتف..." value="${esc(S.q)}"></div>
      ${S.me.role !== 'coach' ? `<select class="chip-select" id="capFilter">${capOptions}</select>` : ''}
    </div>

    ${S.me.role === 'manager' && list.filter((client) => !client.phone).length
      ? `<div class="note phone-backfill-note">${list.filter((client) => !client.phone).length} عميل بلا رقم هاتف. حدّث بياناتهم من زر التعديل لإكمال الأرقام المتاحة.</div>` : ''}

    ${totalDue > 0 ? `<div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat"><div class="n">${list.length}</div><div class="l">عدد العملاء</div></div>
      <div class="stat red"><div class="n">${money(totalDue)}</div><div class="l">إجمالي المستحق</div></div>
    </div>` : ''}

    <div class="list" id="list">
      ${list.map((c) => clientCardHtml(c)).join('') || `<div class="empty"><div class="big">👥</div>لا يوجد عملاء</div>`}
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
          ${c.active === false ? '<span class="badge gray">ملغي</span>' : ''}
          ${isExpired(c) ? '<span class="badge red">منتهي</span>' : ''}
        </div>
        <div class="row-sub">
          ${esc(captainName(c.captainId))} · كود ${esc(c.code || '—')}
          ${c.phone ? ' · هاتف ' + esc(c.phone) : ''}
          ${c.subStart ? ' · اشترك ' + dateValue(fmtShort(c.subStart)) : ''}
          ${c.subEnd ? ' · ينتهي ' + dateValue(fmtShort(c.subEnd)) : ''}
        </div>
        ${plan ? `<div class="plan-badges">${planBadgesHtml(plan)}</div>` : ''}
        ${total ? `<div class="bar"><i class="${att > total ? 'over' : att / total > 0.85 ? 'warn' : ''}" style="width:${pct}%"></i></div>` : ''}
        <div class="row-sub" style="margin-top:4px">
          ${total ? `جلسات: ${att} من ${total} · متبقى ${remainingSessions(c)}` : 'بدون تحديد جلسات'}
        </div>
        ${canSeeMoney ? `<div class="row-money">
            ${c.total ? `إجمالي ${money(c.total)} · <span class="paid">مدفوع ${money(c.paid)}</span>` : ''}
            ${due > 0 ? ` · <span class="due">متبقى ${money(due)}</span>` : ''}
          </div>` : ''}
      </div>
      <span style="color:var(--muted)">‹</span>
    </div>`;
}

/* ---------------------------------------------------------- client detail */
function clientHtml() {
  const c = clients().find((x) => x.id === S.params.id);
  if (!c) return `<div class="empty"><div class="big">😕</div>العميل غير موجود</div>`;
  if (S.me.role === 'reception') return receptionAttendanceHtml(c);

  const att = attendedOf(c);
  const total = c.sessions || 0;
  const due = dueOf(c);
  const canEditMoney = S.me.role === 'manager' || S.me.role === 'coach';
  const canEditInfo = S.me.role === 'manager' || S.me.role === 'reception';
  const showMoney = S.me.role === 'manager' || S.me.role === 'coach';

  return `
    <button class="btn ghost sm" data-act="nav" data-view="clients" style="margin-bottom:12px">› رجوع للعملاء</button>

    <div class="detail-head">
      <div class="dh-name">${esc(c.name)}</div>
      <div class="dh-sub">${esc(captainName(c.captainId))} · كود ${esc(c.code || '—')}</div>
      <div class="dh-tags">
        ${c.subStart ? `<span class="badge">اشترك ${dateValue(fmtShort(c.subStart))}</span>` : ''}
        ${c.subEnd ? `<span class="badge">ينتهي ${dateValue(fmtShort(c.subEnd))}</span>` : ''}
        ${isExpired(c) ? '<span class="badge" style="background:#fecaca;color:#b91c1c">منتهي الصلاحية</span>' : ''}
        ${c.active === false ? '<span class="badge" style="background:#e2e8f0;color:#475569">ملغي</span>' : ''}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <button class="btn xs outline" data-act="open-client-qr" data-id="${c.id}">باركود العميل</button>
        <button class="btn xs outline" data-act="send-client" data-id="${c.id}">إرسال النظام وجلسات البرايفت</button>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><div class="n">${att}</div><div class="l">حضر من ${total || '—'}</div></div>
      <div class="stat blue"><div class="n">${remainingSessions(c)}</div><div class="l">جلسات متبقية</div></div>
      <div class="stat ${showMoney && due > 0 ? 'red' : ''}"><div class="n">${showMoney ? (due > 0 ? money(due) : '0') : '—'}</div><div class="l">${showMoney ? 'متبقى مبلغ' : 'المبلغ للإدارة'}</div></div>
    </div>

    ${clientPlanHtml(c)}

    <div class="card">
      <div class="card-title">الاشتراك والجلسات <span class="spacer"></span>
        ${canEditInfo ? `<button class="btn xs outline" data-act="edit-client" data-id="${c.id}">تعديل</button>` : ''}
      </div>
      <div class="kv"><span class="k">تاريخ الاشتراك</span><span class="v">${dateValue(fmtDate(c.subStart))}</span></div>
      <div class="kv"><span class="k">تاريخ الانتهاء</span><span class="v">${dateValue(fmtDate(c.subEnd))}</span></div>
      <div class="kv"><span class="k">رقم الهاتف</span><span class="v" dir="ltr">${c.phone ? esc(c.phone) : 'غير مسجل'}</span></div>
      <div class="kv"><span class="k">عدد الجلسات</span><span class="v">${total || '—'}</span></div>
      ${S.me.role === 'manager' ? `<div class="kv"><span class="k">حضور الكابتن</span><span class="v">${coachCount(c)}</span></div>
      <div class="kv"><span class="k">حضور الريسيبشن</span><span class="v">${recCount(c)}</span></div>` : ''}
      <div class="kv"><span class="k">حضور (احسب جهة)</span><span class="v">${att}</span></div>
      ${S.me.role === 'manager' && c.attLegacy ? `<div class="kv"><span class="k">المسجل بالشيت القديم</span><span class="v">${c.attLegacy}</span></div>` : ''}
    </div>

    ${canEditMoney ? `
    <div class="card">
      <div class="card-title">المبالغ <span class="spacer"></span>
        <button class="btn xs outline" data-act="edit-money" data-id="${c.id}">تعديل</button>
      </div>
      <div class="kv"><span class="k">إجمالي المبلغ</span><span class="v">${money(c.total)}</span></div>
      <div class="kv"><span class="k">المدفوع</span><span class="v ok">${money(c.paid)}</span></div>
      <div class="kv"><span class="k">المتبقي</span><span class="v ${due > 0 ? 'due' : ''}">${money(due)}</span></div>
    </div>` : ''}

    <div class="card">
      <div class="card-title">الحضور
        <span class="spacer"></span>
        ${S.me.role === 'manager' ? `
          <div class="seg ${S.side === 'coach' ? 'coach' : 'rec'}" style="transform:scale(.9);transform-origin:right center">
            <button data-act="side" data-side="coach" class="${S.side === 'coach' ? 'active' : ''}">كابتن</button>
            <button data-act="side" data-side="reception" class="${S.side === 'reception' ? 'active' : ''}">ريسيبشن</button>
          </div>` : `<span class="badge ${mySide() === 'coach' ? 'blue' : 'green'}">${mySide() === 'coach' ? 'الكابتن' : 'الريسيبشن'}</span>`}
      </div>
      ${S.me.role === 'manager' ? `<div class="note" style="margin-bottom:10px">اضغط على أي يوم لتسجيله للجهة المحددة (${S.side === 'coach' ? 'الكابتن' : 'الريسيبشن'})</div>` : ''}
      ${calendarHtml(c)}
      <div class="legend">
        <span><i style="background:var(--coach)"></i> الكابتن</span>
        <span><i style="background:var(--rec)"></i> الريسيبشن</span>
        <span><i style="background:var(--brand-2)"></i> الطرفان</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">إضافة حضور يدوي</div>
      <div class="row-actions">
        <input type="date" class="chip-select" id="attDate" value="${S.date}">
        <button class="btn sm" data-act="add-att" data-id="${c.id}">تسجيل حضور</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">سجل التواريخ</div>
      ${attendanceChipsHtml(c)}
    </div>

    ${c.notes ? `<div class="card"><div class="card-title">ملاحظات</div><div class="note">${esc(c.notes)}</div></div>` : ''}

    ${S.me.role === 'manager' ? `
    <div class="row-actions" style="margin-top:6px">
      <button class="btn sm outline" data-act="edit-client" data-id="${c.id}">تعديل بيانات العميل</button>
      <button class="btn sm danger" data-act="del-client" data-id="${c.id}">حذف</button>
    </div>` : ''}`;
}

function receptionAttendanceHtml(c) {
  const att = attendedOf(c);
  const total = c.sessions || 0;
  return `
    <button class="btn ghost sm" data-act="nav" data-view="home" style="margin-bottom:12px">› رجوع للحضور</button>

    <div class="detail-head">
      <div class="dh-name">${esc(c.name)}</div>
      <div class="dh-sub">${esc(captainName(c.captainId))} · كود ${esc(c.code || '—')}</div>
    </div>

    <div class="stats">
      <div class="stat"><div class="n">${att}</div><div class="l">حضر من ${total || '—'}</div></div>
      <div class="stat blue"><div class="n">${remainingSessions(c)}</div><div class="l">جلسات متبقية</div></div>
    </div>

    <div class="card">
      <div class="card-title">الحضور <span class="spacer"></span><span class="badge green">الريسيبشن</span></div>
      <div class="note" style="margin-bottom:10px">اضغط على أي يوم لتسجيله أو إلغائه.</div>
      ${calendarHtml(c)}
      <div class="legend">
        <span><i style="background:var(--rec)"></i> الريسيبشن</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">إضافة حضور يدوي</div>
      <div class="row-actions">
        <input type="date" class="chip-select" id="attDate" value="${S.date}">
        <button class="btn sm" data-act="add-att" data-id="${c.id}">تسجيل حضور</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">سجل التواريخ</div>
      ${attendanceChipsHtml(c)}
    </div>`;
}

function attendanceChipsHtml(c) {
  const groups = {};
  const src = S.me.role === 'manager'
    ? (c.attCoach || []).map((d) => ({ d, s: 'c' })).concat((c.attRec || []).map((d) => ({ d, s: 'r' })))
    : datesOf(c).map((d) => ({ d, s: mySide() === 'coach' ? 'c' : 'r' }));

  if (!src.length) return `<div class="note">لا توجد تواريخ حضور مسجلة بعد.</div>`;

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
          <button data-act="del-att" data-id="${c.id}" data-date="${x.d}" data-side="${x.s === 'c' ? 'coach' : 'reception'}" title="حذف">×</button>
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

  const dow = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة']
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
    const status = missRec.length && missCoach.length ? 'اختلاف'
      : missRec.length ? 'ريسيبشن مقصّر'
      : missCoach.length ? 'كابتن مقصّر' : 'متطابق';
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
  const diffClients = rows.filter((r) => r.status !== 'متطابق').length;

  let verdict = 'الجهتان متطابقتان ✔';
  let verdictCls = 'green';
  if (missRec > missCoach) { verdict = 'التقصير أكبر عند الريسيبشن (' + missRec + ' يوم)'; verdictCls = 'red'; }
  else if (missCoach > missRec) { verdict = 'التقصير أكبر عند الكباتن (' + missCoach + ' يوم)'; verdictCls = 'blue'; }
  else if (missRec > 0) { verdict = 'التقصير متساوٍ بين الجهتين (' + missRec + ' يوم)'; verdictCls = 'amber'; }

  const capOptions = ['<option value="all">كل الكباتن</option>']
    .concat(captains().map((c) => `<option value="${c.id}" ${S.cmpCap === c.id ? 'selected' : ''}>${esc(c.name)}</option>`))
    .join('');

  const statusBadge = (s) => {
    const cls = s === 'متطابق' ? 'green' : s === 'ريسيبشن مقصّر' ? 'red' : s === 'كابتن مقصّر' ? 'blue' : 'amber';
    return `<span class="badge ${cls}">${s}</span>`;
  };

  const tableRows = rows.map((r) => `
    <tr class="${r.status !== 'متطابق' ? 'bad' : ''}">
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
        <div><div class="n" style="color:var(--coach)">${r.a.length}</div><div class="l">كابتن</div></div>
        <div><div class="n" style="color:var(--rec)">${r.b.length}</div><div class="l">ريسيبشن</div></div>
        <div><div class="n">${r.c.sessions || '—'}</div><div class="l">الجلسات</div></div>
      </div>
      ${r.missRec.length || r.missCoach.length ? `<div class="miss">
        ${r.missRec.length ? `<div class="m-row"><span class="tag" style="color:var(--danger)">ناقص عند الريسيبشن:</span><span>${r.missRec.map((date) => dateValue(fmtDayMonth(date))).join('، ')}</span></div>` : ''}
        ${r.missCoach.length ? `<div class="m-row"><span class="tag" style="color:var(--coach)">ناقص عند الكابتن:</span><span>${r.missCoach.map((date) => dateValue(fmtDayMonth(date))).join('، ')}</span></div>` : ''}
      </div>` : ''}
    </div>`).join('');

  return `
    <div class="card" style="background:linear-gradient(135deg,var(--brand),var(--brand-2));color:#fff">
      <div style="font-size:17px;font-weight:800">⚖ تقرير المقارنة بين الجهتين</div>
      <div style="opacity:.9;font-size:13px;margin-top:4px">من ${dateValue(fmtShort(S.cmpFrom))} إلى ${dateValue(fmtShort(S.cmpTo))}</div>
    </div>

    <div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat blue"><div class="n">${totCoach}</div><div class="l">أيام تسجيل الكباتن</div></div>
      <div class="stat green"><div class="n">${totRec}</div><div class="l">أيام تسجيل الريسيبشن</div></div>
    </div>
    <div class="stats" style="grid-template-columns:1fr 1fr">
      <div class="stat red"><div class="n">${missRec}</div><div class="l">أيام ناقصة عند الريسيبشن</div></div>
      <div class="stat blue"><div class="n">${missCoach}</div><div class="l">أيام ناقصة عند الكباتن</div></div>
    </div>

    <div class="card">
      <div class="kv"><span class="k">الطرف الأكبر نقصًا</span><span class="v" style="color:${verdictCls === 'red' ? 'var(--danger)' : verdictCls === 'blue' ? 'var(--coach)' : 'var(--ok)'}">${verdict}</span></div>
      <div class="kv"><span class="k">عدد العملاء المختلفين</span><span class="v">${diffClients} من ${rows.length}</span></div>
    </div>

    <div class="toolbar">
      <input type="date" class="chip-select" id="cmpFrom" value="${S.cmpFrom}">
      <input type="date" class="chip-select" id="cmpTo" value="${S.cmpTo}">
      <select class="chip-select" id="cmpCap">${capOptions}</select>
      <select class="chip-select" id="cmpStatus">
        ${['all', 'متطابق', 'ريسيبشن مقصّر', 'كابتن مقصّر', 'اختلاف'].map((s) =>
    `<option value="${s}" ${S.cmpStatus === s ? 'selected' : ''}>${s === 'all' ? 'كل الحالات' : s}</option>`).join('')}
      </select>
      <button class="btn sm outline" data-act="export-compare">⬇ تصدير CSV</button>
    </div>

    <div class="table-wrap desk card" style="padding:6px">
      <table class="cmp">
        <thead><tr>
          <th>العميل</th><th>الكابتن</th><th>كابتن</th><th>ريسيبشن</th>
          <th>ناقص ريسيبشن</th><th>ناقص كابتن</th><th>الحالة</th>
        </tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>

    <div class="cmp-cards">${cards}</div>
    ${!rows.length ? `<div class="empty"><div class="big">⚖</div>لا توجد نتائج في هذه الفترة</div>` : ''}`;
}

function floorTimeLabel(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  if (!match) return '';
  const hour = Number(match[1]);
  return (hour % 12 || 12) + ':' + match[2] + (hour < 12 ? ' صباحًا' : ' مساءً');
}

function floorTimeOptions(value) {
  let options = '<option value="">اختر الوقت</option>';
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
    reader.onerror = () => reject(new Error('تعذرت قراءة الصورة من الجهاز'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('تعذر فتح الصورة المختارة'));
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) { reject(new Error('تعذر تجهيز الصورة في هذا المتصفح')); return; }
        try {
          for (const [maxSide, quality] of [[1280, 0.74], [1024, 0.64], [800, 0.54]]) {
            const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const photo = canvas.toDataURL('image/jpeg', quality);
            if (photo.length <= 850000) { resolve(photo); return; }
          }
          reject(new Error('تعذر ضغط الصورة إلى الحجم المطلوب؛ اختر صورة أصغر'));
        } catch (error) {
          reject(new Error('تعذر ضغط الصورة؛ جرّب صورة أخرى'));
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
    reader.onerror = () => reject(new Error('تعذرت قراءة الصورة من الجهاز'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('تعذر فتح الصورة المختارة'));
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) { reject(new Error('تعذر تجهيز الصورة في هذا المتصفح')); return; }
        try {
          for (const [maxSide, quality] of [[520, 0.68], [440, 0.58], [360, 0.5], [300, 0.45], [260, 0.4]]) {
            const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const photo = canvas.toDataURL('image/jpeg', quality);
            if (photo.length <= 75000) { resolve(photo); return; }
          }
          reject(new Error('حجم الصورة كبير جدًا؛ اختر صورة أصغر'));
        } catch (error) {
          reject(new Error('تعذر ضغط الصورة؛ جرّب صورة أخرى'));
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
  if (S.floorDirty && !confirm('لديك تغييرات غير محفوظة. هل تريد تجاهلها واختيار شيفت آخر؟')) {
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
  if (!value) return 'لا يوجد تسجيل';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const isoDate = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  const hour = date.getHours();
  return dateValue(fmtShort(isoDate)) + ' · ' + (hour % 12 || 12) + ':' + pad(date.getMinutes()) +
    (hour < 12 ? ' صباحًا' : ' مساءً');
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
          <div class="muted small">${dateValue(fmtDate(report.date))} · الشيفت من ${floorTimeLabel(report.shiftStart)} إلى ${floorTimeLabel(report.shiftEnd)}</div>
        </div>
        <span class="badge">${report.items ? report.items.length : 0} / ${Math.max(FLOOR_TASKS.length, report.items ? report.items.length : 0)} مهام</span>
      </div>
      <div class="floor-counts">
        <span class="badge green">سليم: ${counts.good}</span>
        <span class="badge amber">نظافة: ${counts.cleaning}</span>
        <span class="badge red">صيانة: ${counts.maintenance}</span>
      </div>
      ${issues ? `<details class="floor-issues"><summary>عرض الملاحظات (${counts.cleaning + counts.maintenance})</summary><ul>${issues}</ul></details>` :
        '<div class="muted small" style="margin-top:10px">جميع البنود سليمة ولا توجد ملاحظات.</div>'}
      ${floorPhotoHtml(report.photo, 'صورة مرفقة بتقرير ' + (report.captainName || 'الكابتن'))}
      <div class="muted small" style="margin-top:8px">آخر حفظ: ${localDateTime(report.updatedAt)}</div>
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
        <textarea data-floor-note="${index}" rows="1" maxlength="300" placeholder="ملاحظة أو وصف المشكلة">${esc(item.note)}</textarea>
      </div>`;
  }).join('');
  return `
    <div class="card floor-panel">
      <div class="card-title">قائمة فحص الفلور اليومية</div>
      <div class="note" style="margin-bottom:13px">سجّل حالة المعدات والنظافة والصيانة لكل بند. التقرير خاص بحسابك ويظهر للإدارة فقط.</div>
      ${S.floorError ? `<div class="badge red" style="margin-bottom:12px">${esc(S.floorError)}</div>` : ''}
      <form id="floorReportForm">
        <div class="grid2 floor-fields">
          <div class="field"><label for="floorDate">التاريخ</label><input id="floorDate" type="date" value="${esc(form.date)}" required></div>
          <div class="field"><label for="floorShiftStart">بداية الشيفت</label><select id="floorShiftStart" required>${floorTimeOptions(form.shiftStart)}</select></div>
          <div class="field"><label for="floorShiftEnd">نهاية الشيفت</label><select id="floorShiftEnd" required>${floorTimeOptions(form.shiftEnd)}</select></div>
        </div>
        <div class="floor-task-list">${rows}</div>
        <div class="field floor-camera">
          <label for="floorPhoto">صورة توثيق للتقرير (اختياري)</label>
          <input id="floorPhoto" type="file" accept="image/*" capture="environment">
          <div class="hint">على الهاتف يمكنك التقاط صورة بالكاميرا الخلفية. سيتم ضغط الصورة قبل إرسالها.</div>
          ${form.photo ? `<div class="floor-photo-preview"><img src="${form.photo}" alt="معاينة صورة التقرير"><button type="button" class="btn xs danger" data-act="floor-remove-photo">إزالة الصورة</button></div>` : ''}
        </div>
        <button id="floorSaveButton" class="btn" type="submit" ${S.floorLoading ? 'disabled' : ''}>حفظ تقرير الشيفت</button>
      </form>
      ${S.floorLoading ? '<div class="muted small" style="margin-top:10px">جارٍ تحميل تقارير هذا اليوم...</div>' : ''}
      <div class="note" style="margin-top:12px">يمكنك تحديث تقريرك لنفس التاريخ والشيفت؛ سيُعرض آخر حفظ للإدارة.</div>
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
  const captainOptions = ['<option value="all">كل الكباتن</option>']
    .concat(captains().map((captain) =>
      `<option value="${esc(captain.id)}" ${filters.captainId === captain.id ? 'selected' : ''}>${esc(captain.name)}</option>`
    )).join('');
  const shiftOptions = ['<option value="all">كل الشيفتات</option>']
    .concat(shifts.map((key) => {
      const parts = key.split('|');
      return `<option value="${esc(key)}" ${filters.shift === key ? 'selected' : ''}>${floorTimeLabel(parts[0])} - ${floorTimeLabel(parts[1])}</option>`;
    })).join('');
  const flagged = reports.reduce((sum, report) =>
    sum + (report.items || []).filter((item) => item.status === 'cleaning' || item.status === 'maintenance').length, 0);
  return `
    <div class="card floor-panel">
      <div class="card-title">تقارير فحص الفلور · للإدارة</div>
      <div class="grid2 floor-filters">
        <div class="field"><label for="floorScope">نطاق البحث</label>
          <select id="floorScope"><option value="month" ${filters.scope === 'month' ? 'selected' : ''}>الشهر المحدد</option><option value="all" ${filters.scope === 'all' ? 'selected' : ''}>كل الأشهر</option></select>
        </div>
        <div class="field"><label for="floorMonth">الشهر</label><input id="floorMonth" type="month" value="${esc(filters.month)}" ${filters.scope === 'all' ? 'disabled' : ''}></div>
        <div class="field"><label for="floorReportDate">يوم محدد (اختياري)</label><input id="floorReportDate" type="date" value="${esc(filters.date)}"></div>
        <div class="field"><label for="floorSearch">بحث في التقارير</label><input id="floorSearch" type="search" value="${esc(filters.search)}" placeholder="كابتن أو مهمة أو ملاحظة"></div>
        <div class="field"><label for="floorCaptainFilter">الكابتن</label><select id="floorCaptainFilter">${captainOptions}</select></div>
        <div class="field"><label for="floorShiftFilter">الشيفت</label><select id="floorShiftFilter">${shiftOptions}</select></div>
      </div>
      <div class="stats">
        <div class="stat"><div class="n">${reports.length}</div><div class="l">التقارير في الفترة</div></div>
        <div class="stat amber"><div class="n">${flagged}</div><div class="l">بنود تحتاج متابعة</div></div>
        <div class="stat"><div class="n">${new Set(reports.map((report) => report.captainId)).size}</div><div class="l">كباتن سجلوا</div></div>
      </div>
      ${S.floorLoading ? '<div class="empty"><span class="spin"></span><br>جارٍ تحميل التقارير...</div>' : ''}
      ${S.floorError ? `<div class="note" style="margin-bottom:12px">${esc(S.floorError)}</div>` : ''}
      <div class="floor-report-list">
        ${reports.map(floorReportCardHtml).join('') || (!S.floorLoading ? '<div class="empty">لا توجد تقارير في الفترة المحددة</div>' : '')}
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
  const labels = ['', 'وجبة واحدة', 'وجبتان', '3 وجبات', '4 وجبات', '5 وجبات', '6 وجبات', '7 وجبات', '8 وجبات'];
  let out = '<option value="">اختر عدد الوجبات</option>';
  for (let i = 1; i <= 8; i++) {
    out += `<option value="${i}" ${selected === i ? 'selected' : ''}>${labels[i]}</option>`;
  }
  return out;
}

function mealPhotoPreviewHtml(photo, index) {
  if (!photo) return '';
  return `<div class="meal-photo-preview"><img src="${esc(photo)}" alt="صورة وجبة ${index + 1}"><button type="button" class="btn xs danger" data-act="remove-meal-photo">حذف الصورة</button></div>`;
}

function resultPhotoKindLabel(kind) {
  if (kind === 'beforeNew') return 'before';
  if (kind === 'afterNew') return 'after';
  return 'inbody';
}

function resultPhotoPreviewHtml(photo, kind) {
  if (!photo) return '';
  const label = resultPhotoKindLabel(kind);
  return `<img src="${esc(photo)}" alt="${label}" style="max-width:100%; height:auto;"><button type="button" class="btn xs danger" data-act="remove-result-photo" data-kind="${kind}">حذف الصورة</button>`;
}

function planPhotoDeleteBtn(clientId, kind, mealIndex) {
  if (!clientId) return '';
  const indexAttr = mealIndex === undefined ? '' : ` data-meal-index="${mealIndex}"`;
  const label = kind === 'meal' ? 'صورة الوجبة' : resultPhotoKindLabel(kind);
  return `<button type="button" class="btn xs danger" data-act="delete-plan-photo" data-client-id="${esc(clientId)}" data-photo-kind="${kind}"${indexAttr} aria-label="حذف ${label}">حذف الصورة</button>`;
}

const MEASUREMENT_FIELDS = [
  { key: 'age', label: 'السن' },
  { key: 'armRight', label: 'الذراع الايمن' },
  { key: 'armLeft', label: 'الذراع الايسر' },
  { key: 'shoulder', label: 'الكتف' },
  { key: 'chest', label: 'الصدر' },
  { key: 'back', label: 'الظهر' },
  { key: 'belly', label: 'البطن' },
  { key: 'legRight', label: 'الرجل اليمنى' },
  { key: 'legLeft', label: 'الرجل اليسرى' },
  { key: 'glutes', label: 'عضلات المؤخرة' },
  { key: 'calves', label: 'السمانة' },
];
const MEASUREMENT_SIDE_FIELDS = MEASUREMENT_FIELDS.filter(({ key }) => key !== 'age');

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
        <td style="text-align:right; padding:7px 4px; color:var(--muted);">${label}</td>
        <td style="text-align:center; padding:7px 4px; font-weight:700;">${before[key] ? esc(before[key]) : '—'}</td>
        <td style="text-align:center; padding:7px 4px; font-weight:700; color:var(--brand);">${after[key] ? esc(after[key]) : '—'}</td>
      </tr>`)
    .join('');
  if (!rows && !age) return '';
  return `
    <div class="plan-box" style="margin-top:12px">
      <div class="plan-box-head"><span class="plan-ico">📐</span><h3>المقاسات</h3></div>
      ${age ? `<div class="kv"><span class="k">السن</span><span class="v">${esc(age)}</span></div>` : ''}
      ${rows ? `
      <div style="overflow-x:auto; margin-top:4px;">
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
          <thead>
            <tr style="border-bottom:1px solid var(--line);">
              <th style="text-align:right; padding:7px 4px; color:var(--muted); font-size:12px;">المقاس</th>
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
  if (hasNutrition) badges.push('<span class="badge green">🥗 نظام غذائي</span>');
  if (hasTraining) badges.push('<span class="badge blue">🏋️ نظام تدريبي</span>');
  if (hasResults) badges.push('<span class="badge amber">📊 نتائج</span>');
  if (!badges.length) badges.push('<span class="badge gray">📋 نظام محفوظ</span>');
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
      <div class="plan-box-head" style="margin-top:14px"><span class="plan-ico">📊</span><h3>النتائج</h3></div>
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
  const canEdit = S.me.role === 'manager' || S.me.role === 'coach';
  const editBtn = canEdit
    ? `<button class="btn xs outline" data-act="edit-plan" data-id="${esc(c.id)}">${nt ? 'تعديل النظام' : 'إضافة نظام'}</button>`
    : '';
  const deleteBtn = canEdit && nt
    ? `<button class="btn xs danger" data-act="delete-plan" data-id="${esc(c.id)}">حذف النظام</button>`
    : '';
  const sendBtn = `<button class="btn xs outline" data-act="send-client" data-id="${esc(c.id)}">إرسال للعميل</button>`;
  const headActions = `<span style="display:inline-flex;gap:6px;flex-wrap:wrap">${editBtn}${deleteBtn}${sendBtn}</span>`;
  if (!nt) {
    return `
      <div class="card client-plan-card">
        <div class="card-title">النظام الغذائي والتدريبي <span class="spacer"></span>${headActions}</div>
        <div class="note">لم يتم حفظ نظام غذائي أو تدريبي لهذا العميل بعد.</div>
      </div>`;
  }
  const updated = nt.updatedAt
    ? `آخر تحديث: ${localDateTime(nt.updatedAt)}${nt.updatedBy ? ' · ' + esc(nt.updatedBy) : ''}`
    : '';
  const macros = [
    nt.calories ? `السعرات: ${esc(nt.calories)}` : '',
    nt.protein ? `البروتين: ${esc(nt.protein)}` : '',
    nt.carbs ? `الكربوهيدرات: ${esc(nt.carbs)}` : '',
    nt.fats ? `الدهون: ${esc(nt.fats)}` : '',
  ].filter(Boolean);
  return `
    <div class="card client-plan-card">
      <div class="card-title">النظام الغذائي والتدريبي <span class="spacer"></span>${headActions}</div>
      <div class="row-sub" style="margin-bottom:10px">
        ${nt.nutritionDate ? `تاريخ النظام: ${esc(nt.nutritionDate)}` : ''}
        ${nt.nutritionDate && updated ? ' · ' : ''}
        ${updated}
      </div>
      <div class="plans-grid">
        <section class="plan-box nutrition">
          <div class="plan-box-head"><span class="plan-ico">🥗</span><h3>النظام الغذائي</h3></div>
          ${macros.length ? `<div class="plan-badges">${macros.map((b) => `<span class="badge gray">${b}</span>`).join('')}</div>` : ''}
          ${mealsReadHtml(nt, canEdit ? c.id : '')}
          ${nt.captainNotes ? `<div class="plan-content">${esc(nt.captainNotes)}</div>` : ''}
        </section>
        <section class="plan-box training">
          <div class="plan-box-head"><span class="plan-ico">🏋️</span><h3>النظام التدريبي</h3></div>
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
        <strong>وجبة ${index + 1}</strong>
        <label class="btn xs outline meal-photo-add">📷 إضافة صورة<input type="file" accept="image/*" data-meal-photo="${index}"></label>
      </div>
      <textarea data-meal-text="${index}" rows="3" maxlength="3000" placeholder="اكتب تفاصيل الوجبة: المكونات، الكميات، البدائل...">${esc(text)}</textarea>
      <input type="hidden" data-meal-photo-data="${index}" value="${esc(photo)}">
      <div class="meal-photo-preview-slot">${mealPhotoPreviewHtml(photo, index)}</div>
    </div>`;
}

function mealBoxesHtml(count, existing) {
  if (!count) return '<div class="meal-empty">اختر عدد الوجبات أولًا لتظهر مربعات الوجبات هنا.</div>';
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
  if (!parsed.mealCount) return '<span class="muted">لم تتم إضافة وجبات بعد.</span>';
  return `<div class="meal-list">${Array.from({ length: parsed.mealCount }, (_, index) => {
    const meal = parsed.meals[index] || { text: '', photo: '' };
    return `
      <div class="meal-card meal-read-card">
        <div class="meal-card-head"><strong>وجبة ${index + 1}</strong></div>
        ${meal.photo ? `<div class="meal-photo-preview"><img class="meal-read-photo" src="${esc(meal.photo)}" alt="صورة وجبة ${index + 1}">${planPhotoDeleteBtn(deleteClientId, 'meal', index)}</div>` : ''}
        <div class="plan-content meal-read-text">${meal.text ? esc(meal.text) : '<span class="muted">بدون تفاصيل</span>'}</div>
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

const TRAINING_SPLIT_DAYS = {
  ppl: [
    { key: 'push', label: 'Push (دفع)' },
    { key: 'pull', label: 'Pull (سحب)' },
    { key: 'leg', label: 'Leg (أرجل)' },
  ],
  upper_lower: [
    { key: 'upper', label: 'Upper (علوي)' },
    { key: 'lower', label: 'Lower (سفلي)' },
  ],
  full_body: [
    { key: 'fullBody', label: 'Full Body (جسم بالكامل)' },
  ],
  custom: [
    { key: 'custom', label: 'Custom (مخصص)' },
  ],
};

function trainingTypeOptionsHtml(selected) {
  return `<option value="">اختر النظام التدريبي</option>
    <option value="ppl" ${selected === 'ppl' ? 'selected' : ''}>Push / Pull / Leg</option>
    <option value="upper_lower" ${selected === 'upper_lower' ? 'selected' : ''}>Upper / Lower (علوي / سفلي)</option>
    <option value="full_body" ${selected === 'full_body' ? 'selected' : ''}>Full Body (جسم بالكامل)</option>
    <option value="custom" ${selected === 'custom' ? 'selected' : ''}>Custom (مخصص)</option>`;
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
          <label style="font-size: 12px; color: var(--muted);">التاريخ:</label>
          <input type="date" data-training-date="${day.key}" value="${esc(dateVal || '')}" style="padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font-size: 12px;">
        </div>
      </div>
      <textarea data-training-text="${day.key}" rows="4" maxlength="5000" placeholder="اكتب تفاصيل ${day.label}...">${esc(text || '')}</textarea>
    </div>`;
}

function trainingBoxesHtml(type, existingDays, existingDates, existingSets, existingReps) {
  const list = TRAINING_SPLIT_DAYS[type];
  if (!list) {
    return '<div class="meal-empty">اختر النظام التدريبي لتظهر مربعات التمارين هنا.</div>';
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
          <strong>كارديو (إضافة)</strong>
          ${plan.dates.cardioDate ? `<span class="badge blue" style="margin-right:auto;">التاريخ: ${esc(plan.dates.cardioDate)}</span>` : ''}
        </div>
        <div class="plan-content meal-read-text">${plan.days.cardio ? esc(plan.days.cardio) : '<span class="muted">بدون تفاصيل</span>'}</div>
      </div>` : '';
  if (list) {
    return `<div class="meal-list">${list.map((day) => {
      const meta = [];
      if (plan.dates[day.key + 'Date']) meta.push(`التاريخ: ${esc(plan.dates[day.key + 'Date'])}`);
      if (plan.sets[day.key]) meta.push(`sets: ${esc(plan.sets[day.key])}`);
      if (plan.reps[day.key]) meta.push(`reps: ${esc(plan.reps[day.key])}`);
      const metaBadge = meta.length ? `<span class="badge blue" style="margin-right:auto;">${meta.join(' · ')}</span>` : '';
      return `
      <div class="meal-card meal-read-card">
        <div class="meal-card-head">
          <strong>${day.label}</strong>
          ${metaBadge}
        </div>
        <div class="plan-content meal-read-text">${plan.days[day.key] ? esc(plan.days[day.key]) : '<span class="muted">بدون تفاصيل</span>'}</div>
      </div>`;
    }).join('')}${cardioBox}</div>`;
  }
  const legacy = nt.training ? `<div class="plan-content">${esc(nt.training)}</div>` : null;
  return cardioBox ? `<div class="meal-list">${cardioBox}</div>` : (legacy || '<span class="muted">لم تتم إضافة نظام تدريبي بعد.</span>');
}

function plansHtml() {
  const canEdit = S.me.role === 'manager' || S.me.role === 'coach';
  const list = clients();
  if (S.plansClientId && !list.some((c) => c.id === S.plansClientId)) S.plansClientId = '';
  const chosenId = S.plansClientId || '';
  const client = chosenId ? list.find((c) => c.id === chosenId) : null;
  const nt = (client && client.nutritionTraining) || {};
  const updated = nt.updatedAt
    ? `آخر تحديث: ${localDateTime(nt.updatedAt)}${nt.updatedBy ? ' · ' + esc(nt.updatedBy) : ''}`
    : '';
  const parsed = parsePlanMeals(nt);
  const trainingPlan = parseTrainingPlan(nt);
  const selectorHtml = `
    <div class="field" style="margin-bottom:12px">
      <label for="planClientSelect">العميل</label>
      <select id="planClientSelect" class="chip-select" style="width:100%">
        <option value="">— اختر العميل —</option>
        ${list.map((c) => `<option value="${esc(c.id)}" ${chosenId === c.id ? 'selected' : ''}>${esc(c.name)} (${esc(c.code || 'بدون كود')})</option>`).join('')}
      </select>
    </div>`;

  if (!canEdit) {
    return `
      <div class="card plans-panel">
        <div class="card-title">النظام الغذائي والنظام التدريبي</div>
        ${selectorHtml}
        <div class="note">للعرض فقط — التعديل متاح للمدير والكباتن.</div>
      </div>
      ${client
        ? clientPlanHtml(client)
        : `<div class="card"><div class="empty">اختر عميلًا لعرض نظامه الغذائي والتدريبي</div></div>`}`;
  }

  if (!client) {
    return `
      <div class="card plans-panel">
        <div class="card-title">النظام الغذائي والنظام التدريبي</div>
        ${selectorHtml}
        <div class="note">اختر العميل أولًا لعرض أو إضافة نظامه الغذائي والتدريبي. يتم حفظ النظام داخل ملف العميل ويظهر في صفحة العملاء.</div>
      </div>`;
  }

  return `
    <div class="card plans-panel">
      <div class="card-title">النظام الغذائي والنظام التدريبي</div>
      ${selectorHtml}
      <div class="row-sub" style="margin-bottom:10px">العميل المحدد: <strong>${esc(client.name)}</strong> (${esc(client.code || '—')})</div>
      <div class="note" style="margin-bottom:12px">اختر عدد الوجبات واكتب تفاصيل كل وجبة مع إمكانية إضافة صورة، واختر النظام التدريبي (push / pull / leg) ثم اكتب تفاصيل كل يوم، واضغط حفظ. يتم حفظ النظام داخل ملف العميل ويظهر لكل الحسابات فورًا.</div>
      <form id="plansForm">
        <div class="plans-grid">
          <section class="plan-box nutrition">
            <div class="plan-box-head"><span class="plan-ico">🥗</span><h3>النظام الغذائي</h3></div>
            <div class="field">
              <label>التاريخ</label><input type="date" name="nutritionDate" value="${esc(nt.nutritionDate || '')}">
            </div>
            <div class="field meal-count-field">
              <label for="mealCount">عدد الوجبات</label>
              <select id="mealCount" name="mealCount">${mealCountOptionsHtml(parsed.mealCount)}</select>
            </div>
            <div id="mealBoxes" class="meal-list">${mealBoxesHtml(parsed.mealCount, parsed.meals)}</div>
            <div class="field"><label>السعرات</label><input name="calories" value="${esc(nt.calories || '')}"></div>
            <div class="field"><label>البروتين</label><input name="protein" value="${esc(nt.protein || '')}"></div>
            <div class="field"><label>الكربوهيدرات</label><input name="carbs" value="${esc(nt.carbs || '')}"></div>
            <div class="field"><label>الدهون</label><input name="fats" value="${esc(nt.fats || '')}"></div>
            <div class="field"><label>ملاحظات الكابتن</label><textarea name="captainNotes">${esc(nt.captainNotes || '')}</textarea></div>
          </section>
          <section class="plan-box training">
            <div class="plan-box-head"><span class="plan-ico">🏋️</span><h3>النظام التدريبي</h3></div>
            <div class="field meal-count-field">
              <label for="trainingType">النظام التدريبي</label>
              <select id="trainingType" name="trainingType">${trainingTypeOptionsHtml(trainingPlan.type)}</select>
            </div>
            <div id="trainingBoxes" class="meal-list">${trainingBoxesHtml(trainingPlan.type, trainingPlan.days, trainingPlan.dates, trainingPlan.sets, trainingPlan.reps)}</div>
            <div class="field" style="margin-top:12px;">
              <label>كارديو (إضافة)</label>
              <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 6px;">
                <label style="font-size: 12px; color: var(--muted);">التاريخ:</label>
                <input type="date" data-training-date="cardio" value="${esc(trainingPlan.dates.cardioDate || '')}" style="padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); font-size: 12px;">
              </div>
              <textarea data-training-text="cardio" rows="3" maxlength="5000" placeholder="اكتب تفاصيل الكارديو...">${esc(trainingPlan.days.cardio || '')}</textarea>
            </div>
          </section>
        </div>
        <div class="plans-grid" style="margin-top:15px">
           <section class="card plan-box">
             <div class="plan-box-head"><h3>النتائج</h3></div>
             <div class="field">
               <label>ملاحظات النتائج</label><textarea name="resultsNotes">${esc(nt.resultsNotes || '')}</textarea>
             </div>
             <div class="field">
               <label>inbody</label>
               <label class="btn xs outline">📷 رفع صورة
                 <input type="file" accept="image/*" data-result-photo="before" style="display:none">
               </label>
               <input type="hidden" name="photoBefore" value="${esc(nt.photoBefore || '')}">
               <div class="result-photo-preview" data-result-photo-preview="before">${resultPhotoPreviewHtml(nt.photoBefore || '', 'before')}</div>
             </div>
             <div class="field">
               <label>inbody</label>
               <label class="btn xs outline">📷 رفع صورة
                 <input type="file" accept="image/*" data-result-photo="after" style="display:none">
               </label>
               <input type="hidden" name="photoAfter" value="${esc(nt.photoAfter || '')}">
               <div class="result-photo-preview" data-result-photo-preview="after">${resultPhotoPreviewHtml(nt.photoAfter || '', 'after')}</div>
             </div>
             <div class="field">
               <label>before</label>
               <label class="btn xs outline">📷 رفع صورة
                 <input type="file" accept="image/*" data-result-photo="beforeNew" style="display:none">
               </label>
               <input type="hidden" name="photoBeforeNew" value="${esc(nt.photoBeforeNew || '')}">
               <div class="result-photo-preview" data-result-photo-preview="beforeNew">${resultPhotoPreviewHtml(nt.photoBeforeNew || '', 'beforeNew')}</div>
             </div>
             <div class="field">
               <label>after</label>
               <label class="btn xs outline">📷 رفع صورة
                 <input type="file" accept="image/*" data-result-photo="afterNew" style="display:none">
               </label>
               <input type="hidden" name="photoAfterNew" value="${esc(nt.photoAfterNew || '')}">
               <div class="result-photo-preview" data-result-photo-preview="afterNew">${resultPhotoPreviewHtml(nt.photoAfterNew || '', 'afterNew')}</div>
             </div>
             <div class="field" style="margin-top:15px;">
               <button class="btn" type="button" style="width:100%;" id="analyzeInbodyBtn">تحليل الصورة بذكاء اصطناعي</button>
               <div id="analyzeResult" class="analyze-result" style="display:none; margin-top:10px;"></div>
             </div>
           </section>
           <section class="card plan-box">
             <div class="plan-box-head"><span class="plan-ico">📐</span><h3>المقاسات</h3></div>
             <div class="field">
               <label>السن</label>
               <input data-measure="age" value="${esc((nt.measurements && nt.measurements.age) || '')}" inputmode="decimal" placeholder="بالسنوات">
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
                   <input data-measure-side="${side}" data-measure-key="${key}" value="${esc(measurementSide(nt, side)[key] || '')}" inputmode="decimal" placeholder="سم">
                 </div>`).join('')}
               </div>`).join('')}
             </div>
           </section>
        </div>
        <div class="plans-actions">
          <button class="btn" type="submit" id="plansSaveButton">حفظ النظامين</button>
          <button class="btn outline" type="button" data-act="send-client" data-id="${esc(client.id)}">إرسال النظام وجلسات البرايفت للعميل</button>
          ${client.nutritionTraining ? `<button class="btn danger" type="button" data-act="delete-plan" data-id="${esc(client.id)}">حذف النظام</button>` : ''}
          ${updated ? `<span class="muted small">${updated}</span>` : ''}
        </div>
      </form>
    </div>`;
}

function activityHtml() {
  const accounts = (S.state.accounts || [])
    .filter((account) => account.role === 'coach' || account.role === 'reception')
    .filter((account) => S.activityRole === 'all' || account.role === S.activityRole)
    .sort((a, b) => (b.lastActivityAt || '').localeCompare(a.lastActivityAt || ''));
  const rows = accounts.map((account) => `
    <div class="activity-row">
      <div class="activity-user">${esc(account.name)}<span class="badge ${account.role === 'coach' ? 'blue' : 'green'}">${roleLabel(account.role)}</span></div>
      <div><small>آخر نشاط</small><strong>${esc(account.lastActivityLabel || 'لم يسجل نشاطًا بعد')}</strong><span>${localDateTime(account.lastActivityAt)}</span></div>
      <div><small>آخر تسجيل</small><strong>${esc(account.lastRegistrationLabel || 'لا يوجد تسجيل بعد')}</strong><span>${localDateTime(account.lastRegistrationAt)}</span></div>
    </div>`).join('');
  return `
    <div class="card">
      <div class="row-actions" style="align-items:center;margin-bottom:12px">
        <div style="flex:1"><div class="card-title" style="margin:0">آخر نشاط وتسجيل</div><div class="muted small">للكباتن وموظفي الريسيبشن</div></div>
        <select id="activityRoleFilter" class="chip-select">
          <option value="all" ${S.activityRole === 'all' ? 'selected' : ''}>الكل</option>
          <option value="coach" ${S.activityRole === 'coach' ? 'selected' : ''}>الكباتن</option>
          <option value="reception" ${S.activityRole === 'reception' ? 'selected' : ''}>الريسيبشن</option>
        </select>
      </div>
      ${rows || '<div class="empty">لا توجد حسابات كباتن أو ريسيبشن</div>'}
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
          ${captain.active ? '' : '<span class="badge gray">الحساب موقوف</span>'}
        </div>
        <div class="mr-sub">${captain.monthlyCount !== undefined
          ? `الموزّع هذا الشهر: <b>${captain.monthlyCount}</b> عميل · الإجمالي: <b>${captain.totalCount || 0}</b>`
          : included ? 'ضمن قائمة التوزيع' : 'مستبعد من التوزيع'}</div>
      </div>
      <label class="rotation-toggle"><input type="checkbox" data-rotation-included ${included ? 'checked' : ''} ${captain.active ? '' : 'disabled'}> ضمن التوزيع</label>
      <div class="rotation-order">
        <button class="btn xs outline" type="button" data-rotation-move="up" aria-label="تقديم الكابتن" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn xs outline" type="button" data-rotation-move="down" aria-label="تأخير الكابتن" ${index === S.state.rotation.length - 1 ? 'disabled' : ''}>↓</button>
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
          <span class="badge">${captainClients.length} عميل</span>
        </div>
        <div class="rotation-client-group-list">
          ${captainClients.map((client) => rotationClientRowHtml(client, isManager)).join('') ||
            '<div class="rotation-client-empty">لا يوجد عملاء موزّعون لك حتى الآن</div>'}
        </div>
      </section>`;
  }).join('');
  const unassignedClients = isManager
    ? assignedClients.filter((client) => !captainIds.has(client.captainId))
    : [];
  const unassignedGroup = unassignedClients.length ? `
    <section class="rotation-captain-group">
      <div class="rotation-captain-group-head">
        <strong>عملاء بدون كابتن</strong>
        <span class="badge">${unassignedClients.length} عميل</span>
      </div>
      <div class="rotation-client-group-list">${unassignedClients.map((client) => rotationClientRowHtml(client, true)).join('')}</div>
    </section>` : '';
  const settingsPanel = isManager ? `
      <section class="card rotation-panel">
        <div class="card-title">إعدادات روتيشن العملاء الجدد</div>
        <div class="note">رتّب الكباتن وحدّد المشاركين في التوزيع. تُستخدم القائمة عند التوزيع التلقائي، مع استمرار إمكانية اختيار كابتن يدويًا.</div>
        <div class="rotation-list">${rows || '<div class="empty">لا يوجد كباتن في القائمة</div>'}</div>
        <div class="rotation-actions">
          <button class="btn sm outline" type="button" data-act="rotation-add">＋ إضافة كابتن</button>
          <button class="btn sm" type="button" data-act="rotation-save">حفظ إعدادات الروتيشن</button>
        </div>
      </section>` : '';
  return `
    <div class="rotation-view">
      ${settingsPanel}

      <section class="card rotation-clients-panel">
        <div class="rotation-clients-heading">
          <div>
            <div class="card-title">عملاء الروتيشن <span class="badge">${assignedClients.length}</span></div>
            <div class="muted small">${isManager
              ? 'سجلات الروتيشن الموزّعة، مجمّعة في مربع لكل كابتن.'
              : 'تظهر هنا سجلات الروتيشن الموزّعة لك فقط.'}</div>
          </div>
        </div>
        ${isManager && rotationClients().some((client) => !client.phone)
          ? `<div class="note phone-backfill-note">${rotationClients().filter((client) => !client.phone).length} عميل روتيشن بلا رقم هاتف. يمكن استكمال الأرقام المتاحة من تعديل بياناته.</div>` : ''}
        <div class="rotation-client-groups">
          ${captainGroups || '<div class="empty">لا يوجد عملاء موزّعون</div>'}
          ${unassignedGroup}
        </div>
        ${isManager ? `
          <div class="rotation-actions">
            <button class="btn sm" type="button" data-act="rotation-add-client">＋ إضافة سجل روتيشن</button>
            ${rotationClients().length ? '<button class="btn sm danger" type="button" data-act="rotation-clear-all">تفريغ قائمة الروتيشن</button>' : ''}
          </div>` : ''}
      </section>
    </div>`;
}

function rotationClientRowHtml(client, isManager) {
  const distributedAt = client.distributedAt || client.createdAt || '';
  return `
    <div class="rotation-client-row">
      <div class="rotation-client-info">
        <strong>${esc(client.name)}</strong>
        <span dir="ltr">${esc(client.phone || 'لا يوجد رقم هاتف')}</span>
        <small>تاريخ التوزيع: ${distributedAt ? dateValue(fmtShort(distributedAt)) : 'غير محدد'}</small>
      </div>
      ${isManager ? `<div class="rotation-client-actions">
        <button class="btn xs outline" type="button" data-act="edit-rotation-client" data-id="${esc(client.id)}">تعديل</button>
        <button class="btn xs danger" type="button" data-act="del-rotation-client" data-id="${esc(client.id)}">حذف</button>
      </div>` : ''}
    </div>`;
}

/* --------------------------------------------------------------- manage */
function manageHtml() {
  const tabs = [
    ['captains', 'الكباتن'],
    ['reception', 'الريسيبشن'],
    ['activity', 'النشاط والتسجيل'],
    ['accounts', 'الحسابات'],
    ['settings', 'الإعدادات'],
    ['data', 'النسخ والتصدير'],
    ['deletionLog', 'سجل الحذف'],
  ];

  let body = '';
  if (S.mtab === 'captains') body = captainsMgrHtml();
  else if (S.mtab === 'reception') body = receptionMgrHtml();
  else if (S.mtab === 'activity') body = activityHtml();
  else if (S.mtab === 'accounts') body = accountsMgrHtml();
  else if (S.mtab === 'settings') body = settingsMgrHtml();
  else if (S.mtab === 'data') body = dataMgrHtml();
  else body = deletionLogMgrHtml();

  return `
    <div class="tabs">
      ${tabs.map(([k, l]) => `<button data-act="mtab" data-k="${k}" class="${S.mtab === k ? 'active' : ''}">${l}</button>`).join('')}
    </div>
    ${body}`;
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
          <div class="mr-name">${esc(c.name)} ${c.active === false ? '<span class="badge gray">موقوف</span>' : ''}</div>
          <div class="mr-sub">إجمالي العملاء: ${n} · سجلات الروتيشن هذا الشهر: ${monthlyCount}</div>
          <div class="mr-sub">${acc ? 'دخول: ' + esc(acc.name) + ' (رقم سري ****)' : 'بدون حساب دخول'}</div>
        </div>
        <button class="btn xs outline" data-act="edit-captain" data-id="${c.id}">تعديل</button>
        <button class="btn xs danger" data-act="del-captain" data-id="${c.id}">حذف</button>
      </div>`;
  }).join('');

  return `
    <div class="note" style="margin-bottom:12px">
      أضف أسماء الكباتن هنا — عند الإضافة يُنشأ لهم حساب دخول برقم سري مؤقت <b>1111</b> يمكنك تغييره من تبويب الحسابات.
    </div>
    ${rows || `<div class="empty"><div class="big">🏋️</div>لا يوجد كباتن</div>`}
    <button class="btn" data-act="add-captain">＋ إضافة كابتن</button>`;
}

function receptionMgrHtml() {
  const rows = ((S.state.receptionists) || []).map((r) => {
    const acc = (S.state.accounts || []).find((a) => a.refId === r.id && a.role === 'reception');
    return `
      <div class="manage-row">
        <div class="mr-main">
          <div class="mr-name">${esc(r.name)} ${r.active === false ? '<span class="badge gray">موقوف</span>' : ''}</div>
          <div class="mr-sub">${acc ? 'دخول: ' + esc(acc.name) : 'بدون حساب دخول'}</div>
        </div>
        <button class="btn xs outline" data-act="edit-rec" data-id="${r.id}">تعديل</button>
        <button class="btn xs danger" data-act="del-rec" data-id="${r.id}">حذف</button>
      </div>`;
  }).join('');

  return `
    <div class="note" style="margin-bottom:12px">
      أسماء موظفي الريسيبشن — يُنشأ لكل منهم حساب دخول برقم سري مؤقت <b>2222</b>.
    </div>
    ${rows || `<div class="empty"><div class="big">🛎️</div>لا يوجد موظفو ريسيبشن</div>`}
    <button class="btn" data-act="add-rec">＋ إضافة موظف ريسيبشن</button>`;
}

function accountsMgrHtml() {
  const roleTag = (r) => `<span class="badge ${r === 'manager' ? '' : r === 'coach' ? 'blue' : 'green'}">${roleLabel(r)}</span>`;
  const rows = (S.state.accounts || []).map((a) => `
    <div class="manage-row">
      <div class="mr-main">
        <div class="mr-name">${esc(a.name)} ${a.active === false ? '<span class="badge gray">موقوف</span>' : ''}</div>
        <div class="mr-sub">${roleTag(a.role)} · الرقم السري: <b>${esc(a.pin)}</b></div>
      </div>
      <button class="btn xs outline" data-act="edit-account" data-id="${a.id}">تعديل</button>
      <button class="btn xs danger" data-act="del-account" data-id="${a.id}">حذف</button>
    </div>`).join('');

  return `
    <div class="note" style="margin-bottom:12px">الحسابات المستخدمة لتسجيل الدخول. غيّر الأرقام السرية بعد أول استخدام.</div>
    ${rows}
    <button class="btn" data-act="add-account">＋ إضافة حساب</button>`;
}

function settingsMgrHtml() {
  const s = S.state.settings;
  return `
    <form id="settingsForm" class="card">
      <div class="card-title">إعدادات عامة</div>
      <div class="field"><label>اسم النظام / النادي</label><input name="appName" value="${esc(s.appName || '')}"></div>
      <div class="field"><label>العملة</label><input name="currency" value="${esc(s.currency || 'ج.م')}"></div>
      <div class="field"><label>سعر الجلسة (اختياري)</label><input name="sessionPrice" type="number" min="0" step="0.5" value="${s.sessionPrice || 0}"></div>
      <div class="grid2">
        <div class="field"><label>من تاريخ (للمقارنة)</label><input name="compareFrom" type="date" value="${esc(s.compareFrom || '')}"></div>
        <div class="field"><label>إلى تاريخ (للمقارنة)</label><input name="compareTo" type="date" value="${esc(s.compareTo || '')}"></div>
      </div>
      <button class="btn" type="submit">حفظ الإعدادات</button>
    </form>

    <form id="pinForm" class="card">
      <div class="card-title">تغيير الرقم السري الخاص بي</div>
      <div class="field"><label>الرقم السري الحالي</label><input name="oldPin" type="password" inputmode="numeric" required></div>
      <div class="field"><label>الرقم السري الجديد</label><input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{4,10}" required></div>
      <div class="field"><label>تأكيد الرقم الجديد</label><input name="confirmPin" type="password" inputmode="numeric" required></div>
      <button class="btn outline" type="submit">تغيير الرقم السري</button>
    </form>

    <div class="card">
      <div class="card-title">باركود فتح التطبيق</div>
      <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
        <img src="${qrImageUrl(appPublicUrl(), 180)}" alt="باركود رابط التطبيق" style="width:180px;height:180px;border-radius:10px;border:1px solid var(--line)">
        <div>
          <div class="note" style="margin-bottom:10px">امسح الباركود بكاميرا الموبايل لفتح التطبيق مباشرة من أي شبكة.</div>
          <a class="btn sm outline" href="${esc(appPublicUrl())}" target="_blank" rel="noopener">فتح الرابط</a>
          <button class="btn sm" type="button" data-act="open-app-qr">عرض ونسخ الباركود</button>
        </div>
      </div>
    </div>`;
}

function dataMgrHtml() {
  const from = S.cmpFrom || S.state.settings.compareFrom || '';
  const to = S.cmpTo || S.state.settings.compareTo || '';
  return `
    <div class="card">
      <div class="card-title">تصدير ملفات Excel / CSV</div>
      <div class="row-actions">
        <button class="btn sm outline" data-act="export" data-what="clients">كل العملاء</button>
        <button class="btn sm outline" data-act="export" data-what="compare">تقرير المقارنة</button>
        <button class="btn sm outline" data-act="export" data-what="attendance">سجل الحضور</button>
      </div>
      <div class="note" style="margin-top:10px">الفترة: ${from ? dateValue(fmtShort(from)) : 'الكل'} → ${to ? dateValue(fmtShort(to)) : 'الكل'} (تُعدّل من شاشة المقارنة)</div>
    </div>

    <div class="card">
      <div class="card-title">النسخ الاحتياطي</div>
      <div class="row-actions" style="margin-bottom:10px">
        <button class="btn sm" data-act="backup">⬇ تنزيل نسخة احتياطية</button>
        <label class="btn sm ghost" style="cursor:pointer">⬆ استعادة من ملف
          <input type="file" id="restoreFile" accept="application/json,.json" class="hidden">
        </label>
      </div>
      <div class="note">احتفظ بنسخة احتياطية أسبوعيًا. الاستعادة تستبدل كل البيانات الحالية.</div>
    </div>

    <div class="card">
      <div class="card-title">إحصائيات</div>
      <div class="kv"><span class="k">عدد العملاء</span><span class="v">${clients().length}</span></div>
      <div class="kv"><span class="k">عدد الكباتن</span><span class="v">${captains().length}</span></div>
      <div class="kv"><span class="k">عدد الريسيبشن</span><span class="v">${(S.state.receptionists || []).length}</span></div>
      <div class="kv"><span class="k">آخر تحديث للبيانات</span><span class="v">${esc((S.state.updatedAt || '').slice(0, 16).replace('T', ' '))}</span></div>
      <div class="kv"><span class="k">رقم النسخة</span><span class="v">${S.state.version}</span></div>
    </div>`;
}

function deletionLogMgrHtml() {
  const logs = (S.state.deletionLog || []);
  const typeOptions = ['<option value="">كل الأنواع</option>', '<option value="rotationClient">سجلات الروتيشن</option>'].join('');
  return `
    <div class="card">
      <div class="card-title">سجل عمليات الحذف</div>
      <div class="note">يُعرض آخر 200 عملية حذف. متاح للمدير فقط.</div>
      <div class="toolbar">
        <select class="chip-select" id="deletionLogType">${typeOptions}</select>
      </div>
      <div class="table-wrap desk">
        <table class="cmp">
          <thead>
            <tr>
              <th>التاريخ والوقت</th>
              <th>النوع</th>
              <th>اسم السجل</th>
              <th>الكابتن</th>
              <th>الهاتف</th>
              <th>تاريخ التوزيع</th>
              <th>حذف بواسطة</th>
            </tr>
          </thead>
          <tbody>
            ${logs.map((log) => `
              <tr>
                <td>${dateValue(fmtDate(log.deletedAt))} ${log.deletedAt ? log.deletedAt.slice(11, 16) : ''}</td>
                <td>${log.type === 'rotationClient' ? 'سجل روتيشن' : esc(log.type)}</td>
                <td>${esc(log.name)}</td>
                <td>${esc(captainName(log.captainId))}</td>
                <td dir="ltr">${esc(log.phone || '—')}</td>
                <td>${log.distributedAt ? dateValue(fmtShort(log.distributedAt)) : '—'}</td>
                <td>${esc(log.deletedBy)}</td>
              </tr>
            `).join('') || '<tr><td colspan="7" class="empty">لا توجد عمليات حذف مسجلة</td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="cmp-cards">
        ${logs.map((log) => `
          <div class="cmp-card">
            <div class="top"><span class="nm">${esc(log.name) || '—'}</span><span class="badge">${log.type === 'rotationClient' ? 'سجل روتيشن' : esc(log.type)}</span></div>
            <div class="row-sub">${esc(captainName(log.captainId))} · ${esc(log.deletedBy)}</div>
            <div class="row-sub">الهاتف: ${esc(log.phone || '—')} · التوزيع: ${log.distributedAt ? dateValue(fmtShort(log.distributedAt)) : '—'}</div>
            <div class="row-sub" style="color:var(--muted)">${dateValue(fmtDate(log.deletedAt))} ${log.deletedAt ? log.deletedAt.slice(11, 16) : ''}</div>
          </div>
        `).join('') || '<div class="empty"><div class="big">🗑️</div>لا توجد عمليات حذف مسجلة</div>'}
      </div>`;
}

/* ------------------------------------------------------------------- me */
const DISCOUNT_DAY_OPTIONS = [
  { days: 0.25, label: 'ربع يوم' },
  { days: 0.5, label: 'نصف يوم' },
  { days: 0.75, label: '3/4 يوم' },
  { days: 1, label: 'يوم' },
  { days: 2, label: 'يومين' },
  { days: 3, label: '3 أيام' },
  { days: 4, label: '4 أيام' },
  { days: 5, label: '5 أيام' },
];

function discountPhotoPreviewHtml(photo) {
  if (!photo) return '';
  return `<img src="${esc(photo)}" alt="صورة الخصم" style="max-width:100%; height:auto;">
    <button type="button" class="btn xs danger" data-act="discount-photo-remove">حذف الصورة</button>`;
}

function discountCardHtml(d, withDelete) {
  return `
    <div class="meal-card meal-read-card">
      <div class="meal-card-head">
        <strong>${esc(d.captainName || '')}</strong>
        <span class="badge red" style="margin-right:auto;">خصم: ${esc(d.daysLabel || '')}</span>
      </div>
      <div class="plan-content meal-read-text">
        ${d.reason ? esc(d.reason) : '<span class="muted">بدون سبب مكتوب</span>'}
        <div style="margin-top:6px; font-size:12px; color:var(--muted);">${localDateTime(d.createdAt)}${d.createdBy ? ' · سجله ' + esc(d.createdBy) : ''}</div>
      </div>
      ${d.photo ? `<div class="meal-photo-preview"><img class="meal-read-photo" src="${esc(d.photo)}" alt="صورة الخصم"></div>` : ''}
      ${withDelete ? `<div style="display:flex; justify-content:flex-end; margin-top:8px;">
        <button type="button" class="btn xs danger" data-act="discount-delete" data-id="${esc(d.id)}">حذف الخصم</button>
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
      <div class="card-title">إضافة خصم</div>
      <form id="discountsForm">
        <div class="field">
          <label>الكابتن</label>
          <select name="captainId" required>
            <option value="">— اختر الكابتن —</option>
            ${capOpts}
          </select>
        </div>
        <div class="field">
          <label>الخصم</label>
          <select name="days" required>
            <option value="">— اختر قيمة الخصم —</option>
            ${dayOpts}
          </select>
        </div>
        <div class="field">
          <label>سبب الخصم</label>
          <textarea name="reason" rows="3" maxlength="500" placeholder="اكتب سبب الخصم..."></textarea>
        </div>
        <div class="field">
          <label>صورة الخصم</label>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <label class="btn xs outline">📷 رفع صورة
              <input type="file" accept="image/*" data-discount-photo style="display:none">
            </label>
            <label class="btn xs outline">📸 تصوير بالكاميرا
              <input type="file" accept="image/*" capture="environment" data-discount-photo style="display:none">
            </label>
          </div>
          <input type="hidden" name="photo" value="">
          <div class="result-photo-preview" data-discount-photo-preview></div>
        </div>
        <button class="btn" id="discountSaveButton" type="submit">حفظ الخصم</button>
      </form>
    </div>`;
  })() : '';
  return `
    ${formHtml}
    <div class="card">
      <div class="card-title">${isMgr ? `الخصومات المسجلة (${list.length})` : `خصوماتي (${list.length})`}</div>
      ${list.length
        ? `<div class="meal-list">${list.map((d) => discountCardHtml(d, isMgr)).join('')}</div>`
        : `<div class="empty">${isMgr ? 'لا توجد خصومات مسجلة' : 'لا توجد خصومات مسجلة عليك'}</div>`}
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
      <div class="stat"><div class="n">${mine.length}</div><div class="l">عدد عملائك</div></div>
      <div class="stat blue"><div class="n">${mine.reduce((s, c) => s + coachCount(c), 0)}</div><div class="l">إجمالي أيام الحضور</div></div>
    </div>` : ''}

    <div class="card">
      <div class="card-title">الجلسة</div>
      <div class="kv"><span class="k">الاسم</span><span class="v">${esc(S.me.name)}</span></div>
      <div class="kv"><span class="k">الصلاحية</span><span class="v">${roleLabel(S.me.role)}</span></div>
      <div class="kv"><span class="k">آخر مزامنة</span><span class="v">${S.lastSync}</span></div>
    </div>

    <form id="pinForm" class="card">
      <div class="card-title">تغيير الرقم السري</div>
      <div class="field"><label>الرقم السري الحالي</label><input name="oldPin" type="password" inputmode="numeric" required></div>
      <div class="field"><label>الرقم السري الجديد</label><input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{4,10}" required></div>
      <div class="field"><label>تأكيد الرقم الجديد</label><input name="confirmPin" type="password" inputmode="numeric" required></div>
      <button class="btn outline" type="submit">تغيير الرقم السري</button>
    </form>

    <button class="btn danger" data-act="logout">تسجيل الخروج</button>`;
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
          `<div class="empty"><div class="big">🔍</div>لا يوجد عملاء مطابقون</div>`;
        else list.innerHTML = clients().filter((c) => {
          const term = S.q.trim().toLowerCase();
          if (S.capFilter !== 'all' && c.captainId !== S.capFilter) return false;
          if (!term) return true;
          return (c.name + ' ' + (c.code || '') + ' ' + (c.phone || '')).toLowerCase().indexOf(term) >= 0;
        }).map(clientCardHtml).join('') || `<div class="empty"><div class="big">👥</div>لا يوجد عملاء</div>`;
      }, 120);
    });
  }

  const cap = document.getElementById('capFilter');
  if (cap) cap.addEventListener('change', () => { S.capFilter = cap.value; render(); });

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

  const planClientSelect = document.getElementById('planClientSelect');
  if (planClientSelect) {
    planClientSelect.addEventListener('change', () => {
      S.plansClientId = planClientSelect.value || '';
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
        toast('اختر ملف صورة صالحًا', 'err');
        input.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast('حجم الصورة أكبر من 15 ميجابايت', 'err');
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
        toast('تم رفع الصورة', 'ok');
      } catch (e) {
        toast('تعذر رفع الصورة', 'err');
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
        toast('يرجى رفع صورة أولاً', 'err');
        return;
      }
      analyzeBtn.disabled = true;
      showResult('جارٍ تحليل الصورة...', false);
      try {
        let imageData = storedPhoto;
        if (file) {
          imageData = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(String(e.target.result || ''));
            reader.onerror = () => reject(new Error('تعذرت قراءة الصورة'));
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
          throw new Error(j.error || 'لم يتم استخراج نتائج من الصورة');
        }
        const notes = plansForm.querySelector('[name="resultsNotes"]');
        if (notes) notes.value = j.result;
        showResult(j.result, false);
        toast('تم تحليل الصورة ووضع النتيجة في ملاحظات النتائج', 'ok');
      } catch (err) {
        console.error(err);
        showResult(err.message || 'حدث خطأ أثناء التحليل', true);
        toast(err.message || 'حدث خطأ أثناء التحليل', 'err');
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
        toast('اختر العميل أولاً', 'err');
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
        toast('تم حفظ النظام الغذائي والتدريبي', 'ok');
        await refresh();
      } catch (error) {
        toast(error.message || 'تعذر حفظ النظام الغذائي والتدريبي', 'err');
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
        toast('اختر ملف صورة صالحًا', 'err');
        input.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast('حجم الصورة أكبر من 15 ميجابايت', 'err');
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
        toast('تم رفع الصورة', 'ok');
      } catch (e) {
        toast(e.message || 'تعذر رفع الصورة', 'err');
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
      if (!captainId) { toast('اختر الكابتن من القائمة', 'err'); return; }
      if (!daysRaw) { toast('اختر قيمة الخصم من القائمة', 'err'); return; }
      const btn = document.getElementById('discountSaveButton');
      if (btn) btn.disabled = true;
      try {
        await api('discount.save', {
          captainId,
          days: Number(daysRaw),
          reason: String(fd.get('reason') || ''),
          photo: String(fd.get('photo') || ''),
        });
        toast('تم حفظ الخصم', 'ok');
        await refresh();
      } catch (error) {
        toast(error.message || 'تعذر حفظ الخصم', 'err');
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
        toast('اختر ملف صورة صالحًا', 'err');
        input.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast('حجم الصورة أكبر من 15 ميجابايت. اختر صورة أصغر', 'err');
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
        toast('تم إرفاق صورة الوجبة', 'ok');
      } catch (error) {
        toast(error.message || 'تعذر تجهيز الصورة', 'err');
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
      if (S.floorDirty && !confirm('لديك تغييرات غير محفوظة. هل تريد تجاهلها وتغيير التاريخ؟')) {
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
        toast('اختر ملف صورة صالحًا', 'err');
        photoInput.value = '';
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast('حجم الصورة أكبر من 15 ميجابايت. اختر صورة أصغر', 'err');
        photoInput.value = '';
        return;
      }
      captureFloorForm();
      saveButton.disabled = true;
      photoInput.disabled = true;
      try {
        S.floorForm.photo = await compressFloorPhoto(file);
        S.floorDirty = true;
        toast('تم تجهيز الصورة وإرفاقها بالتقرير', 'ok');
      } catch (error) {
        photoInput.value = '';
        toast(error.message || 'تعذر تجهيز الصورة', 'err');
      } finally {
        if (S.view === 'floor') render();
      }
    });
    floorForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      captureFloorForm();
      if (!S.floorForm.shiftStart || !S.floorForm.shiftEnd) {
        toast('اختر وقت بداية ونهاية الشيفت', 'err');
        return;
      }
      if (S.floorForm.items.some((item) => !FLOOR_STATUSES.some((status) => status.id === item.status))) {
        toast('سجّل نتيجة كل مهام الفلور قبل الحفظ', 'err');
        const missing = S.floorForm.items.findIndex((item) => !item.status);
        const row = floorForm.querySelectorAll('.floor-task')[missing];
        if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      saveButton.disabled = true;
      try {
        await api('floorReport.save', S.floorForm);
        S.floorDirty = false;
        toast('تم حفظ تقرير الشيفت', 'ok');
        await loadFloorScreen();
      } catch (error) {
        toast(error.message || 'تعذر حفظ تقرير الشيفت', 'err');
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
      toast('تم حفظ الإعدادات', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  const pf = document.getElementById('pinForm');
  if (pf) pf.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (pf.newPin.value !== pf.confirmPin.value) { toast('تأكيد الرقم غير مطابق', 'err'); return; }
    try {
      await api('account.changePin', { oldPin: pf.oldPin.value, newPin: pf.newPin.value });
      toast('تم تغيير الرقم السري', 'ok');
      pf.reset();
    } catch (err) { toast(err.message, 'err'); }
  });

  const restore = document.getElementById('restoreFile');
  if (restore) restore.addEventListener('change', async () => {
    const file = restore.files[0];
    if (!file) return;
    if (!confirm('استعادة هذه النسخة ستستبدل كل البيانات الحالية. هل أنت متأكد؟')) { restore.value = ''; return; }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api('db.restore', { db: parsed });
      await refresh();
      toast('تمت الاستعادة بنجاح', 'ok');
    } catch (err) {
      toast(err.message || 'ملف غير صالح', 'err');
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
          <button class="btn" type="submit">حفظ</button>
          <button class="btn ghost" type="button" data-x="cancel">إلغاء</button>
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
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });
  const first = form.querySelector('input,select,textarea');
  if (first) setTimeout(() => first.focus(), 60);
}

function clientFormBody(c, forCoach) {
  const capOpts = captains().map((x) =>
    `<option value="${x.id}" ${c && c.captainId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const isMgr = S.me.role === 'manager';
  return `
    <div class="field"><label>اسم العميل *</label><input name="name" value="${esc(c ? c.name : '')}" required></div>
    <div class="field"><label>رقم الهاتف${c ? '' : ' *'}</label><input name="phone" type="tel" inputmode="tel" value="${esc(c ? (c.phone || '') : '')}" ${c ? '' : 'required'}></div>
    <div class="grid2">
      <div class="field"><label>الكود / الرقم</label><input name="code" value="${esc(c ? c.code : '')}"></div>
      ${forCoach ? `<div class="field"><label>الكابتن</label><input value="${esc(captainName(S.me.refId))}" disabled></div>`
      : `<div class="field"><label>الكابتن</label><select name="captainId" ${c ? '' : 'required'}><option value="" ${!c || !c.captainId ? 'selected' : ''}>${c ? '— بدون —' : 'اختر الكابتن'}</option>${capOpts}</select></div>`}
    </div>
    ${!c && !forCoach ? '<div class="note">اختر كابتن العميل يدويًا.</div>' : ''}
    <div class="grid2">
      <div class="field"><label>تاريخ الاشتراك</label><input name="subStart" type="date" value="${esc(c ? c.subStart : '')}"></div>
      <div class="field"><label>تاريخ الانتهاء</label><input name="subEnd" type="date" value="${esc(c ? c.subEnd : '')}"></div>
    </div>
    <div class="grid2">
      <div class="field"><label>عدد الجلسات</label><input name="sessions" type="number" min="0" value="${c ? (c.sessions || 0) : 0}"></div>
      ${S.me.role === 'manager' ? `
      <div class="field"><label>الإجمالي</label><input name="total" type="number" min="0" step="0.5" value="${c ? (c.total || 0) : 0}"></div>` : ''}
    </div>
    ${S.me.role === 'manager' ? `
    <div class="field"><label>المدفوع</label><input name="paid" type="number" min="0" step="0.5" value="${c ? (c.paid || 0) : 0}"></div>` : ''}
    <div class="field"><label>ملاحظات</label><textarea name="notes">${esc(c ? c.notes : '')}</textarea></div>
    ${isMgr ? `<input type="hidden" name="_hasActive" value="1">
    <div class="field"><label><input type="checkbox" name="active" style="width:auto" ${!c || c.active !== false ? 'checked' : ''}> العميل نشط</label></div>` : ''}`;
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

    if (act === 'refresh') { await refresh(); toast('تم التحديث', 'ok'); return; }

    if (act === 'logout') { await doLogout(false); return; }

    if (act === 'side') { S.side = t.dataset.side; render(); return; }

    if (act === 'status') { S.statusFilter = t.dataset.k; render(); return; }

    if (act === 'mtab') { S.mtab = t.dataset.k; render(); return; }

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
      if (!confirm('سيتم حذف كل عملاء الروتيشن (' + n + ') نهائياً. قائمة العملاء الأساسية لن تتأثر. متابعة؟')) return;
      await api('rotationClient.clearAll', {});
      await refresh();
      toast('تم تفريغ قائمة الروتيشن', 'ok');
      return;
    }

    if (act === 'del-rotation-client') {
      const client = rotationClients().find((item) => item.id === t.dataset.id);
      if (!client) return;
      if (!confirm('حذف عميل الروتيشن "' + client.name + '" نهائياً؟')) return;
      await api('rotationClient.delete', { id: client.id });
      await refresh();
      toast('تم حذف عميل الروتيشن', 'ok');
      return;
    }

    if (act === 'rotation-save') {
      const captains = Array.from(document.querySelectorAll('.rotation-row')).map((row) => ({
        id: row.dataset.id,
        included: row.querySelector('[data-rotation-included]').checked,
      }));
      await api('rotation.update', { captains });
      await refresh();
      toast('تم حفظ قائمة الروتيشن', 'ok');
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
      const label = kind === 'meal' ? 'صورة الوجبة' : 'صورة ' + resultPhotoKindLabel(kind);
      if (!confirm('حذف ' + label + ' نهائيًا من نظام العميل "' + target.name + '"؟')) return;
      const payload = { clientId, photoType: kind };
      if (kind === 'meal') payload.mealIndex = Number(t.dataset.mealIndex);
      t.disabled = true;
      try {
        await api('nutritionTraining.deletePhoto', payload);
        await refresh();
        toast('تم حذف الصورة', 'ok');
      } catch (err) {
        toast(err.message || 'تعذر حذف الصورة', 'err');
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
      await api('attendance.set', { clientId: id, side: mySide(), date: S.date, present });
      await refresh(true);
      toast(present ? 'تم تسجيل الحضور · ' + c.name : 'تم إلغاء الحضور · ' + c.name, present ? 'ok' : '');
      return;
    }

    if (act === 'bulk') {
      const present = t.dataset.v === '1';
      const ids = filteredClients().map((c) => c.id);
      if (!ids.length) { toast('لا يوجد عملاء', 'err'); return; }
      const j = await api('attendance.bulk', { side: mySide(), date: S.date, present, clientIds: ids });
      await refresh(true);
      toast((present ? 'تم تسجيل ' : 'تم إلغاء ') + j.changed + ' عميل', 'ok');
      return;
    }

    if (act === 'cal-prev') { S.calMonth = shiftMonth(S.calMonth, -1); render(); return; }
    if (act === 'cal-next') { S.calMonth = shiftMonth(S.calMonth, 1); render(); return; }

    if (act === 'cal-day') {
      const id = t.dataset.id, date = t.dataset.date;
      const c = clients().find((x) => x.id === id);
      if (!c) return;
      const present = !datesOf(c).includes(date);
      await api('attendance.set', { clientId: id, side: mySide(), date, present });
      await refresh(true);
      toast(present ? 'تم التسجيل ' + fmtDayMonth(date) : 'تم الحذف ' + fmtDayMonth(date), present ? 'ok' : '');
      return;
    }

    if (act === 'add-att') {
      const date = document.getElementById('attDate').value;
      if (!date) { toast('اختر التاريخ', 'err'); return; }
      await api('attendance.set', { clientId: t.dataset.id, side: mySide(), date, present: true });
      await refresh(true);
      toast('تم تسجيل الحضور ' + fmtDayMonth(date), 'ok');
      return;
    }

    if (act === 'del-att') {
      e.stopPropagation();
      await api('attendance.set', { clientId: t.dataset.id, side: t.dataset.side, date: t.dataset.date, present: false });
      await refresh(true);
      toast('تم حذف التاريخ', '');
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
      if (!target.nutritionTraining) { toast('لا يوجد نظام محفوظ لهذا العميل', 'err'); return; }
      if (!confirm('حذف النظام الغذائي والتدريبي الخاص بالعميل "' + target.name + '" نهائيًا؟')) return;
      try {
        await api('nutritionTraining.delete', { clientId: target.id });
        await refresh();
        toast('تم حذف النظام الغذائي والتدريبي', 'ok');
      } catch (err) {
        toast(err.message || 'تعذر حذف النظام', 'err');
      }
      return;
    }

    if (act === 'discount-delete') {
      if (!confirm('حذف هذا الخصم نهائيًا؟')) return;
      try {
        await api('discount.delete', { id: t.dataset.id });
        await refresh();
        toast('تم حذف الخصم', 'ok');
      } catch (err) {
        toast(err.message || 'تعذر حذف الخصم', 'err');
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
      if (!confirm('حذف العميل "' + c.name + '" نهائياً؟')) return;
      await api('client.delete', { id: c.id });
      await refresh();
      toast('تم الحذف', 'ok');
      return;
    }

    if (act === 'add-captain') { openCaptainModal(null); return; }
    if (act === 'edit-captain') { openCaptainModal(captains().find((x) => x.id === t.dataset.id)); return; }
    if (act === 'del-captain') {
      if (!confirm('حذف هذا الكابتن؟')) return;
      try { await api('captain.delete', { id: t.dataset.id }); await refresh(); toast('تم الحذف', 'ok'); }
      catch (err) { toast(err.message, 'err'); }
      return;
    }

    if (act === 'add-rec') { openRecModal(null); return; }
    if (act === 'edit-rec') { openRecModal((S.state.receptionists || []).find((x) => x.id === t.dataset.id)); return; }
    if (act === 'del-rec') {
      if (!confirm('حذف هذا الموظف؟')) return;
      try { await api('receptionist.delete', { id: t.dataset.id }); await refresh(); toast('تم الحذف', 'ok'); }
      catch (err) { toast(err.message, 'err'); }
      return;
    }

    if (act === 'add-account') { openAccountModal(null); return; }
    if (act === 'edit-account') { openAccountModal((S.state.accounts || []).find((x) => x.id === t.dataset.id)); return; }
    if (act === 'del-account') {
      if (!confirm('حذف هذا الحساب؟')) return;
      try { await api('account.delete', { id: t.dataset.id }); await refresh(); toast('تم الحذف', 'ok'); }
      catch (err) { toast(err.message, 'err'); }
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
    toast(err.message || 'خطأ', 'err');
  }
});

function setCoach(c) { return new Set(c.attCoach || []); }

/* ------------------------------------------------------------- modals */
function rotationClientFormBody(client) {
  const captainOptions = captains().map((captain) =>
    `<option value="${esc(captain.id)}" ${client && client.captainId === captain.id ? 'selected' : ''}>${esc(captain.name)}</option>`).join('');
  return `
    <div class="field"><label>اسم عميل الروتيشن *</label><input name="name" value="${esc(client ? client.name : '')}" required></div>
    <div class="field"><label>رقم الهاتف${!client || client.phone ? ' *' : ''}</label><input name="phone" type="tel" inputmode="tel" value="${esc(client ? (client.phone || '') : '')}" ${!client || client.phone ? 'required' : ''}></div>
    <div class="field"><label>الكابتن</label>
      <select name="captainId" ${client ? '' : 'required'}>
        ${client
          ? `<option value="" ${client.captainId ? '' : 'selected'}>— بدون كابتن —</option>`
          : '<option value="auto" selected>توزيع تلقائي حسب الروتيشن</option>'}
        ${captainOptions}
      </select>
    </div>
    <div class="field"><label>تاريخ التوزيع *</label><input name="distributedAt" type="date" value="${esc(client ? (client.distributedAt || '') : todayStr())}" required></div>
    <div class="note">${client
      ? 'هذا السجل خاص بالروتيشن فقط؛ تعديله لا يؤثر على أي سجل آخر.'
      : 'سيُحفظ هذا السجل ضمن سجلات الروتيشن فقط.'}</div>`;
}

function openRotationClientModal(client) {
  if (!client && S.me.role !== 'manager') return;
  const isEdit = !!client;
  openModal(isEdit ? 'تعديل عميل الروتيشن' : 'إضافة عميل للروتيشن',
    rotationClientFormBody(client),
    async (fd) => {
      const data = {
        name: fd.get('name'),
        phone: fd.get('phone') || '',
        captainId: fd.get('captainId') === 'auto' ? '' : (fd.get('captainId') || ''),
        distributedAt: fd.get('distributedAt') || '',
      };
      if (isEdit) data.id = client.id;
      await api('rotationClient.save', data);
      await refresh();
      toast(isEdit ? 'تم تعديل سجل الروتيشن فقط' : 'تمت الإضافة إلى الروتيشن فقط', 'ok');
      return true;
    });
}

function openClientModal(c) {
  const forCoach = S.me.role === 'coach';
  const isEdit = !!c;
  openModal(isEdit ? 'تعديل بيانات العميل' : 'إضافة عميل جديد',
    clientFormBody(c, forCoach),
    async (fd) => {
      const data = clientPayload(fd);
      if (isEdit) data.id = c.id;
      if (forCoach) delete data.captainId;
      await api('client.save', data);
      await refresh();
      toast(isEdit ? 'تم الحفظ' : 'تمت إضافة العميل', 'ok');
      return true;
    });
}

function openMoneyModal(c) {
  if (!c) return;
  openModal('المبالغ — ' + esc(c.name), `
    <div class="field"><label>الإجمالي (المطلوب)</label><input name="total" type="number" min="0" step="0.5" value="${c.total || 0}"></div>
    <div class="field"><label>المدفوع</label><input name="paid" type="number" min="0" step="0.5" value="${c.paid || 0}"></div>
    <div class="note">المتبقي يُحسب تلقائيًا: الإجمالي − المدفوع</div>`,
    async (fd) => {
      await api('client.save', {
        id: c.id, name: c.name, code: c.code, captainId: c.captainId,
        subStart: c.subStart, subEnd: c.subEnd, sessions: c.sessions,
        total: fd.get('total'), paid: fd.get('paid'), notes: c.notes, active: c.active,
        _moneyOnly: true,
      });
      await refresh();
      toast('تم حفظ المبالغ', 'ok');
      return true;
    });
}

function openCaptainModal(c) {
  const isEdit = !!c;
  openModal(isEdit ? 'تعديل كابتن' : 'إضافة كابتن', `
    <div class="field"><label>الاسم *</label><input name="name" value="${esc(c ? c.name : '')}" required></div>
    ${isEdit ? `<div class="field"><label><input type="checkbox" name="active" style="width:auto" ${c.active !== false ? 'checked' : ''}> نشط</label></div>` : ''}
    ${isEdit ? '' : '<div class="note">سيُنشأ حساب دخول تلقائيًا للكابتن برقم سري 1111 (يمكن تغييره من الحسابات)</div>'}`,
    async (fd) => {
      const data = {
        name: fd.get('name'),
        active: isEdit ? (fd.get('active') !== null) : true,
      };
      if (isEdit) data.id = c.id;
      await api('captain.save', data);
      await refresh();
      toast('تم الحفظ', 'ok');
      return true;
    });
}

function openRecModal(r) {
  const isEdit = !!r;
  openModal(isEdit ? 'تعديل موظف ريسيبشن' : 'إضافة موظف ريسيبشن', `
    <div class="field"><label>الاسم *</label><input name="name" value="${esc(r ? r.name : '')}" required></div>
    ${isEdit ? `<div class="field"><label><input type="checkbox" name="active" style="width:auto" ${r.active !== false ? 'checked' : ''}> نشط</label></div>` : ''}
    ${isEdit ? '' : '<div class="note">سيُنشأ حساب دخول تلقائيًا برقم سري 2222 (يمكن تغييره من الحسابات)</div>'}`,
    async (fd) => {
      const data = { name: fd.get('name'), active: isEdit ? (fd.get('active') !== null) : true };
      if (isEdit) data.id = r.id;
      await api('receptionist.save', data);
      await refresh();
      toast('تم الحفظ', 'ok');
      return true;
    });
}

function openAccountModal(a) {
  const isEdit = !!a;
  const refList = (arr, label, sel) =>
    `<option value="">— بدون —</option>` + arr.map((x) =>
      `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

  openModal(isEdit ? 'تعديل حساب' : 'إضافة حساب', `
    <div class="field"><label>الاسم *</label><input name="name" value="${esc(a ? a.name : '')}" required></div>
    <div class="field"><label>الصلاحية *</label>
      <select name="role" id="accRole">
        ${['manager', 'coach', 'reception'].map((r) =>
    `<option value="${r}" ${a && a.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}
      </select>
    </div>
    <div class="field"><label>المرتبط بـ</label>
      <select name="refId" id="accRef">
        ${refList(captains(), 'كابتن', a ? a.refId : '')}
      </select>
      <div class="hint">اختر الكابتن أو موظف الريسيبشن المرتبط بهذا الحساب</div>
    </div>
    <div class="field"><label>${isEdit ? 'رقم سري جديد (اتركه فارغًا للإبقاء)' : 'الرقم السري *'}</label>
      <input name="pin" type="text" inputmode="numeric" ${isEdit ? '' : 'required'} placeholder="${isEdit ? '••••' : '4-10 أرقام'}">
    </div>
    ${isEdit ? `<div class="field"><label><input type="checkbox" name="active" style="width:auto" ${a.active !== false ? 'checked' : ''}> نشط</label></div>` : ''}`,
    async (fd) => {
      const data = {
        name: fd.get('name'), role: fd.get('role'), refId: fd.get('refId') || '',
        pin: fd.get('pin') || '', active: isEdit ? (fd.get('active') !== null) : true,
      };
      if (isEdit) data.id = a.id;
      await api('account.save', data);
      await refresh();
      toast('تم الحفظ', 'ok');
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
      refSel.innerHTML = `<option value="">— بدون —</option>` + arr.map((x) =>
        `<option value="${x.id}" ${cur === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
      refSel.disabled = r === 'manager';
    });
    roleSel.dispatchEvent(new Event('change'));
    if (a && a.refId) refSel.value = a.refId;
  }
}

/* --------------------------------------------------------------- boot */
async function boot() {
  try {
    await loadUsers();
  } catch (e) { /* server not ready */ }
  try {
    await loadPublicClients();
  } catch (e) { /* public client list unavailable */ }

  if (S.pendingClientId) {
    try {
      const r = await fetch('/api/public/client?id=' + encodeURIComponent(S.pendingClientId));
      if (!r.ok) throw new Error('العميل غير موجود');
      S.publicClient = await r.json();
      S.pendingClientId = '';
      renderPublicClient();
      return;
    } catch (e) {
      S.pendingClientId = '';
      S.publicClient = null;
      root.innerHTML = `<div class="login-wrap"><div class="login-card"><div class="empty"><div class="big">😕</div>${esc(e.message || 'العميل غير موجود')}</div></div></div>`;
      return;
    }
  }

  if (S.token) {
    try {
      await loadState();
      openPendingClient();
      render();
      connectSSE();
      return;
    } catch (e) {
      S.token = '';
      localStorage.removeItem('pt_token');
    }
  }
  renderLogin();
}

/* polling to stay in sync across devices (fallback for SSE) */
setInterval(syncFromServer, 20000);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.token) refresh(true);
});

/* don't yank focus out of a field the user is typing in */
function typingInField() {
  const ae = document.activeElement;
  if (!ae) return false;
  const tag = (ae.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

boot();

