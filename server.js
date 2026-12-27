'use strict';
/*
 * PT Attendance - shared database server (zero dependencies, Node 18+)
 * Serves the web app + a small JSON API used by phones and laptops.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const zlib = require('zlib');

process.on('uncaughtException', (err) => {
  console.error('[server] uncaughtException:', err && err.stack || err);
});
process.on('unhandledRejection', (err) => {
  console.error('[server] unhandledRejection:', err && (err.stack || err));
});

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');

/* بصمة نسخة الواجهة — تتغيّر تلقائيًا مع أي تعديل في ملفات public.
 * بيتم حقنها في روابط الملفات (?v=...) حتى يفتح أي جهاز أحدث نسخة فورًا. */
function computeAssetVersion() {
  const hash = crypto.createHash('sha1');
  for (const f of ['index.html', 'app.js', 'style.css', 'i18n.js']) {
    try { hash.update(fs.readFileSync(path.join(PUB, f))); } catch (e) { hash.update('|' + f); }
  }
  return hash.digest('hex').slice(0, 12);
}
const ASSET_VERSION = computeAssetVersion();

function renderIndexHtml(buf) {
  return String(buf)
    .replace('{{VERSION}}', ASSET_VERSION)
    .replace(
      /(href|src)="([^"]+\.(?:css|js|jpeg|jpg|png|svg|ico|webmanifest))"/g,
      (match, attr, file) => (file.indexOf('?') >= 0 ? match : attr + '="' + file + '?v=' + ASSET_VERSION + '"')
    );
}
const BACKUPS = path.join(ROOT, 'backups');
const BACKUP_KEEP = 500;           // آخر عدد النسخ الاحتياطية التلقائية (مضغوطة gzip)
const BACKUP_MAX_AGE_DAYS = 180;   // واحذف الأقدم من هذا العمر
const TRASH_KEEP_DAYS = 30;        // مدة الاحتفاظ بالعملاء المحذوفين في سلة المهملات
const DB_FILE = path.join(DATA, 'db.json');
const SEED_FILE = path.join(DATA, 'seed.json');
const PORT = Number(process.env.PORT || 3000);

/* ------------------------------------------------------------------ storage */
let db = null;
let saveTimer = null;

/* Cache for the loaded DB to avoid re-reading the file on every request */
let dbCache = null;
const CACHE_TTL = 60 * 1000; // 1 minute cache

/* تخزين خارجي اختياري (Upstash Redis REST) — للاستضافة المجانية ذات القرص المؤقت.
 * يُفعَّل تلقائيًا لو وُجد UPSTASH_REDIS_REST_URL و UPSTASH_REDIS_REST_TOKEN. */
const REMOTE_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const REMOTE_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const REMOTE_KEY = process.env.REMOTE_DB_KEY || 'pt-attendance:db';
const REMOTE_ON = !!(REMOTE_URL && REMOTE_TOKEN);

async function remoteCmd(args) {
  const r = await fetch(REMOTE_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REMOTE_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
  return j.result;
}

let remoteBusy = false;
let remoteDirty = false;
let lastRemoteVersion = 0;
async function remoteSave() {
  if (!REMOTE_ON) return;
  if (remoteBusy) { remoteDirty = true; return; }
  if ((db.version || 0) === lastRemoteVersion) return;
  remoteBusy = true;
  try {
    do {
      remoteDirty = false;
      const targetVersion = db.version || 0;
      let ok = false;
      for (let i = 0; i < 3 && !ok; i++) {
        try { await remoteCmd(['SET', REMOTE_KEY, JSON.stringify(db)]); lastRemoteVersion = targetVersion; ok = true; }
        catch (e) { console.error('[remote] فشل الحفظ الخارجي (محاولة ' + (i + 1) + '):', e.message); await new Promise((r) => setTimeout(r, 1500)); }
      }
    } while (remoteDirty);
  } finally { remoteBusy = false; }
}

async function loadDbAsync() {
  if (!REMOTE_ON) return loadDb();
  let lastErr = null;
  for (let i = 0; i < 5; i++) {
    try {
      const raw = await remoteCmd(['GET', REMOTE_KEY]);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.clients)) {
          console.log('[db] تم تحميل البيانات من التخزين الخارجي');
          dbCache = { data: parsed, savedAt: Date.now() };
          return parsed;
        }
        throw new Error('بيانات التخزين الخارجي غير صالحة');
      }
      // المفتاح غير موجود: قد يكون أول تشغيل حقيقي أو فقدان/تفريغ لقاعدة البيانات الحالية.
      // حماية من الاستبدال الصامت ببيانات seed القديمة: لا نزرع التخزين الخارجي إلا بتصريح صريح
      // (SEED_REMOTE=1 لأول تشغيل فقط) أو بوجود db.json محلي قدّمه المشغّل.
      if (process.env.SEED_REMOTE !== '1' && !fs.existsSync(DB_FILE)) {
        console.error('[remote] التخزين الخارجي فارغ ولم يُصرّح بزرع البيانات الأولية. أوقف السيرفر لحماية البيانات: اضبط SEED_REMOTE=1 لأول تشغيل فقط، أو استعد نسخة احتياطية في Upstash.');
        process.exit(1);
      }
      const first = loadDb();
      console.warn('[remote] ⚠️ زرع البيانات الأولية في التخزين الخارجي (أول تشغيل)');
      await remoteCmd(['SET', REMOTE_KEY, JSON.stringify(first)]);
      console.log('[db] أول تشغيل: تم رفع البيانات الأولية للتخزين الخارجي');
      return first;
    } catch (e) {
      lastErr = e;
      console.error('[remote] تعذر القراءة (محاولة ' + (i + 1) + '):', e.message);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  // لا نكمل أبدًا ببيانات فارغة حتى لا نمسح البيانات الحقيقية
  console.error('[remote] إيقاف التشغيل لحماية البيانات:', lastErr && lastErr.message);
  process.exit(1);
}

function emptyDb() {
  return {
    version: 1,
    settings: {
      appName: 'CrossFit Oxygen C2',
      month: 12,
      year: 2026,
      compareFrom: '',
      compareTo: '',
      sessionPrice: 0,
      currency: 'ج.م',
    },
    captains: [],
    receptionists: [],
    accounts: [
      { id: 'u1', name: 'المدير', role: 'manager', pin: '1234', refId: '', active: true },
    ],
    clients: [],
    clientTrash: [],
    payments: [],
    rotationClients: [],
    floorReports: [],
    deletionLog: [],
    activityLog: [],
    loginLog: [],
    discounts: [],
    nutritionTraining: { nutrition: '', training: '', updatedAt: '', updatedBy: '' },
    updatedAt: new Date().toISOString(),
  };
}

function loadDb() {
  // Return cached DB if still valid
  if (dbCache && Date.now() - (dbCache.savedAt || 0) < CACHE_TTL) {
    return dbCache.data;
  }

  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.clients)) {
        dbCache = { data: parsed, savedAt: Date.now() };
        return parsed;
      }
      console.warn('[db] db.json غير صالح، يتم استخدام النسخة الأولية');
    }
  } catch (e) {
    console.error('[db] تعذر قراءة db.json:', e.message);
  }
  try {
    if (fs.existsSync(SEED_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
      console.log('[db] تم تحميل البيانات الأولية من الشيت');
      dbCache = { data: parsed, savedAt: Date.now() };
      return parsed;
    }
  } catch (e) {
    console.error('[db] تعذر قراءة seed.json:', e.message);
  }
  console.log('[db] تم إنشاء قاعدة بيانات فارغة');
  const fresh = emptyDb();
  dbCache = { data: fresh, savedAt: Date.now() };
  return fresh;
}

function initializeRotationClients() {
  if (Array.isArray(db.rotationClients)) return;
  db.rotationClients = [];
  saveDb();
}

function initializeDeletionLog() {
  if (Array.isArray(db.deletionLog)) return;
  db.deletionLog = [];
  saveDb();
}

function initializeActivityLog() {
  if (Array.isArray(db.activityLog)) return;
  db.activityLog = [];
  saveDb();
}

function initializeLoginLog() {
  if (Array.isArray(db.loginLog)) return;
  db.loginLog = [];
  saveDb();
}

function initializeClientTrash() {
  let changed = false;
  if (!Array.isArray(db.clientTrash)) { db.clientTrash = []; changed = true; }
  if (!Array.isArray(db.payments)) { db.payments = []; changed = true; }
  if (pruneClientTrash()) changed = true;
  if (changed) saveDb();
}

function pruneClientTrash() {
  if (!Array.isArray(db.clientTrash) || !db.clientTrash.length) return false;
  const cutoff = Date.now() - TRASH_KEEP_DAYS * 86400000;
  const before = db.clientTrash.length;
  db.clientTrash = db.clientTrash.filter((item) => {
    if (!item || !item.client) return false;
    const t = Date.parse(item.deletedAt || '');
    return isFinite(t) ? t >= cutoff : true;
  });
  return db.clientTrash.length !== before;
}

/* تسجيل محاولة دخول فاشلة (اسم خاطئ أو رقم سري خاطئ) لمراقبتها من لوحة المدير */
function recordLoginFail(name, ip, reason) {
  if (!Array.isArray(db.loginLog)) db.loginLog = [];
  db.loginLog.unshift({
    id: uid('lf'),
    at: new Date().toISOString(),
    name: cleanStr(name, 80),
    ip: cleanStr(ip, 60),
    reason, // 'unknown' = الاسم غير موجود · 'wrongPin' = رقم سري خاطئ
  });
  if (db.loginLog.length > 300) db.loginLog.length = 300;
  saveDb();
}

function normalizeNutritionMeals(meals, count) {
  const list = Array.isArray(meals) ? meals.slice(0, 8) : [];
  const n = Math.max(0, Math.min(8, toInt(count, 0, 8) || 0));
  return {
    mealCount: n,
    meals: Array.from({ length: n }, (_, index) => {
      const item = list[index] && typeof list[index] === 'object' ? list[index] : {};
      return {
        text: typeof item.text === 'string' ? item.text : '',
        photo: typeof item.photo === 'string' ? item.photo : '',
        date: typeof item.date === 'string' ? item.date : '',
      };
    }),
  };
}

const TRAINING_DAY_KEYS = ['push', 'pull', 'leg', 'upper', 'lower', 'fullBody', 'cardio', 'custom'];

function normalizeDayCount(value, min, max) {
  if (value === undefined || value === null || value === '') return '';
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return '';
  return String(n);
}

function normalizeTrainingDays(days) {
  const src = days && typeof days === 'object' ? days : {};
  const out = {};
  TRAINING_DAY_KEYS.forEach((key) => {
    out[key] = typeof src[key] === 'string' ? src[key] : '';
    out[key + 'Date'] = typeof src[key + 'Date'] === 'string' ? src[key + 'Date'] : '';
    out[key + 'Sets'] = normalizeDayCount(src[key + 'Sets'], 1, 4);
    out[key + 'Reps'] = normalizeDayCount(src[key + 'Reps'], 6, 30);
  });
  return out;
}

const MEASUREMENT_KEYS = ['age', 'armRight', 'armLeft', 'shoulder', 'chest', 'back', 'belly', 'legRight', 'legLeft', 'glutes', 'calves'];
const MEASUREMENT_SIDE_KEYS = MEASUREMENT_KEYS.filter((key) => key !== 'age');

function normalizeMeasurementSide(src) {
  const s = src && typeof src === 'object' ? src : {};
  const out = {};
  MEASUREMENT_SIDE_KEYS.forEach((key) => {
    out[key] = typeof s[key] === 'string' ? s[key] : '';
  });
  return out;
}

function normalizeMeasurements(src) {
  const s = src && typeof src === 'object' ? src : {};
  // البيانات القديمة (مسطحة بدون before/after) تُعرض في before للمقارنة
  const before = s.before && typeof s.before === 'object'
    ? normalizeMeasurementSide(s.before)
    : normalizeMeasurementSide(s);
  const after = s.after && typeof s.after === 'object'
    ? normalizeMeasurementSide(s.after)
    : normalizeMeasurementSide(null);
  return {
    age: typeof s.age === 'string' ? s.age : '',
    before,
    after,
  };
}

function nutritionTrainingView(source) {
  const nt = source && typeof source === 'object' ? source : {};
  const normalized = normalizeNutritionMeals(nt.meals, nt.mealCount);
  return {
    clientId: typeof nt.clientId === 'string' ? nt.clientId : '',
    nutritionDate: typeof nt.nutritionDate === 'string' ? nt.nutritionDate : '',
    nutrition: typeof nt.nutrition === 'string' ? nt.nutrition : '',
    training: typeof nt.training === 'string' ? nt.training : '',
    calories: typeof nt.calories === 'string' ? nt.calories : '',
    protein: typeof nt.protein === 'string' ? nt.protein : '',
    carbs: typeof nt.carbs === 'string' ? nt.carbs : '',
    fats: typeof nt.fats === 'string' ? nt.fats : '',
    captainNotes: typeof nt.captainNotes === 'string' ? nt.captainNotes : '',
    resultsNotes: typeof nt.resultsNotes === 'string' ? nt.resultsNotes : '',
    photoBefore: typeof nt.photoBefore === 'string' ? nt.photoBefore : '',
    photoAfter: typeof nt.photoAfter === 'string' ? nt.photoAfter : '',
    photoBeforeNew: typeof nt.photoBeforeNew === 'string' ? nt.photoBeforeNew : '',
    photoAfterNew: typeof nt.photoAfterNew === 'string' ? nt.photoAfterNew : '',
    measurements: normalizeMeasurements(nt.measurements),
    mealCount: normalized.mealCount,
    meals: normalized.meals,
    trainingType: ['ppl', 'upper_lower', 'full_body', 'custom'].includes(nt.trainingType) ? nt.trainingType : '',
    trainingDays: normalizeTrainingDays(nt.trainingDays),
    updatedAt: typeof nt.updatedAt === 'string' ? nt.updatedAt : '',
    updatedBy: typeof nt.updatedBy === 'string' ? nt.updatedBy : '',
  };
}

function initializeNutritionTraining() {
  const current = db.nutritionTraining;
  const needsInit = !current || typeof current !== 'object' ||
    typeof current.nutrition !== 'string' || typeof current.training !== 'string' ||
    !Array.isArray(current.meals) || typeof current.mealCount !== 'number' ||
    typeof current.trainingType !== 'string' || !current.trainingDays || typeof current.trainingDays !== 'object';
  db.nutritionTraining = nutritionTrainingView(current);
  if (needsInit) saveDb();
}

function saveDb() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      db.updatedAt = new Date().toISOString();
      db.version = (db.version || 0) + 1;
      fs.mkdirSync(DATA, { recursive: true });
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, DB_FILE);
      // Update cache after save
      if (dbCache && dbCache.data === db) {
        dbCache = { data: db, savedAt: Date.now() };
      }
      backupDb();
      remoteSave();
      broadcastVersion();
    } catch (e) {
      console.error('[db] فشل الحفظ:', e.message);
    }
  }, 120);
}

/* نسخ احتياطي تلقائي: يُنفَّذ مع كل عملية حفظ، مع الاحتفاظ بآخر BACKUP_KEEP نسخة */
function backupDb() {
  if (REMOTE_ON) return; // القرص مؤقت على الاستضافة؛ النسخ الاحتياطي من شاشة الإدارة
  try {
    fs.mkdirSync(BACKUPS, { recursive: true });
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${String(d.getMilliseconds()).padStart(3, '0')}`;
    const dest = path.join(BACKUPS, `db-${stamp}.json`);
    if (fs.existsSync(dest)) return;
    fs.copyFileSync(DB_FILE, dest);
    pruneBackups();
  } catch (e) {
    console.error('[db] فشل النسخ الاحتياطي التلقائي:', e.message);
  }
}

function pruneBackups() {
  try {
    const files = fs.readdirSync(BACKUPS).filter((f) => /^db-\d{8}-\d{8,9}\.json$/.test(f)).sort();
    const cutoff = Date.now() - BACKUP_MAX_AGE_DAYS * 86400000;
    const keep = [];
    const drop = [];
    for (const f of files) {
      const m = f.match(/^db-(\d{4})(\d{2})(\d{2})-/);
      const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0;
      if (t < cutoff) drop.push(f); else keep.push(f);
    }
    const excess = keep.length - BACKUP_KEEP;
    if (excess > 0) drop.push(...keep.slice(0, excess));
    for (const f of drop) {
      try { fs.unlinkSync(path.join(BACKUPS, f)); } catch (e) { /* ignore */ }
    }
  } catch (e) {
    console.error('[db] فشل تنظيف النسخ الاحتياطية:', e.message);
  }
}

/* ------------------------------------------------- نسخ احتياطي خارجي
   يرفع لقطة كاملة للبيانات إلى webhook خارجي (مثل Discord) كل عدة ساعات،
   فتصبح لديك نسخة خارج عن الاستضافة وقاعدة البيانات.
   يُفعَّل بضبط البيئة: BACKUP_WEBHOOK_URL (ومعه BACKUP_PUSH_HOURS اختياريًا). */
const BACKUP_PUSH_HOURS = Math.max(1, Number(process.env.BACKUP_PUSH_HOURS) || 6);
let lastPushedVersion = 0;

async function pushRemoteBackup(force) {
  const url = process.env.BACKUP_WEBHOOK_URL;
  if (!url) return;
  if (!force && (db.version || 0) === lastPushedVersion) return; // لا رفع إذا لم تتغير البيانات
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const payload = JSON.stringify(db);
    const mode = process.env.BACKUP_WEBHOOK_MODE === 'raw' ? 'raw' : 'discord';
    let res;
    if (mode === 'raw') {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stamp, clients: (db.clients || []).length, db: JSON.parse(payload) }),
      });
    } else {
      const form = new FormData();
      form.append('content', `نسخة احتياطية · ${stamp} · ${(db.clients || []).length} عميل`);
      form.append('files[0]', new Blob([payload], { type: 'application/json' }), `pt-backup-${stamp}.json`);
      res = await fetch(url, { method: 'POST', body: form });
    }
    if (res.ok) {
      lastPushedVersion = db.version || 0;
      console.log('[backup] تم رفع نسخة احتياطية خارجية:', res.status);
    } else {
      console.error('[backup] فشل الرفع الخارجي:', res.status);
    }
  } catch (e) {
    console.error('[backup] فشل الرفع الخارجي:', e.message);
  }
}

function scheduleRemoteBackup() {
  if (!process.env.BACKUP_WEBHOOK_URL) return;
  console.log(`[backup] النسخ الاحتياطي الخارجي مفعّل كل ${BACKUP_PUSH_HOURS} ساعة`);
  setTimeout(() => pushRemoteBackup(true), 45 * 1000); // أول رفع بعد إقلاع قصير
  setInterval(() => pushRemoteBackup(false), BACKUP_PUSH_HOURS * 3600 * 1000);
}

/* ------------------------------------------------------------------- helpers */
function uid(prefix) {
  return prefix + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/* تشفير الأرقام السرية: لا نخزنها كنص صريح بعد الآن.
   الصيغة: scrypt$<salt>$<hash> — تُتحقق بمقارنة موقّعة زمنيًا */
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + hash;
}

function verifyPin(pin, stored) {
  try {
    if (!stored) return false;
    const raw = String(stored);
    if (!raw.startsWith('scrypt$')) return raw === String(pin); // نسخة قديمة غير مشفّرة
    const parts = raw.split('$');
    if (parts.length !== 3) return false;
    const computed = crypto.scryptSync(String(pin), parts[1], 32);
    const expected = Buffer.from(parts[2], 'hex');
    return computed.length === expected.length && crypto.timingSafeEqual(computed, expected);
  } catch (e) {
    return false;
  }
}

/* ترحيل الأرقام السرية القديمة (نص صريح) إلى صيغة مشفّرة عند الإقلاع */
function migratePins() {
  let changed = false;
  for (const a of db.accounts || []) {
    if (a.pin && !String(a.pin).startsWith('scrypt$')) {
      a.pin = hashPin(a.pin);
      changed = true;
    }
  }
  if (changed) {
    saveDb();
    console.log('[auth] تم تشفير الأرقام السرية المخزنة');
  }
}

function isIsoDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function cleanStr(v, max) {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, max || 200);
}

function toInt(v, min, max) {
  const n = Number(v);
  if (!isFinite(n)) return null;
  const i = Math.round(n);
  if (min !== undefined && i < min) return null;
  if (max !== undefined && i > max) return null;
  return i;
}

function toMoney(v) {
  const n = Number(v);
  if (!isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

function pushDate(arr, d) {
  if (!isIsoDate(d)) return false;
  if (!arr.includes(d)) {
    arr.push(d);
    arr.sort();
    return true;
  }
  return false;
}

function removeDate(arr, d) {
  const i = arr.indexOf(d);
  if (i >= 0) {
    arr.splice(i, 1);
    return true;
  }
  return false;
}

/* --------------------------------------------------------------------- auth */
/* توكنات موقّعة (HMAC) بدل الذاكرة: تبقى صالحة حتى لو السيرفر نام وصحي من جديد */
const loginFails = new Map(); // key -> { count, until }
const TOKEN_TTL = 12 * 3600 * 1000;

function tokenSecret() {
  if (process.env.TOKEN_SECRET) return process.env.TOKEN_SECRET;
  if (!db.secret) { db.secret = crypto.randomBytes(32).toString('hex'); saveDb(); }
  return db.secret;
}

function sign(payload) {
  return crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
}

function issueToken(acc) {
  const payload = acc.id + '.' + (Date.now() + TOKEN_TTL);
  return Buffer.from(payload).toString('base64url') + '.' + sign(payload);
}

function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const i = token.indexOf('.');
  if (i < 0) return null;
  let payload;
  try { payload = Buffer.from(token.slice(0, i), 'base64url').toString('utf8'); } catch (e) { return null; }
  const a = Buffer.from(token.slice(i + 1));
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const j = payload.lastIndexOf('.');
  const accId = payload.slice(0, j);
  const exp = Number(payload.slice(j + 1));
  if (!isFinite(exp) || exp < Date.now()) return null;
  const acc = db.accounts.find((x) => x.id === accId && x.active !== false);
  return acc ? { token, acc } : null;
}

function auth(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? verifyToken(m[1]) : null;
}

function authQuery(url) {
  return verifyToken(url.searchParams.get('token'));
}

/* ------------------------------------- SSE: إشعار فوري بكل تغيير لكل الأجهزة */
const sseClients = new Set();

function broadcastVersion() {
  if (!sseClients.size) return;
  const msg = 'data: ' + JSON.stringify({ version: db.version || 1, updatedAt: db.updatedAt || '' }) + '\n\n';
  for (const res of sseClients) {
    try { res.write(msg); } catch (e) { sseClients.delete(res); }
  }
}

function handleEvents(req, res, url) {
  const a = auth(req) || authQuery(url);
  if (!a) { sendJson(res, 401, { error: 'انتهت الجلسة' }); return; }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n');
  res.write('data: ' + JSON.stringify({ version: db.version || 1, updatedAt: db.updatedAt || '' }) + '\n\n');
  sseClients.add(res);
  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (e) { /* ignore */ }
  }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
}

/* -------------------------------------------------------------- state views */
function visibleClients(acc) {
  if (acc.role === 'coach') {
    return db.clients.filter((c) => c.captainId === acc.refId);
  }
  return db.clients;
}

function visibleRotationClients(acc) {
  const rotationClients = Array.isArray(db.rotationClients) ? db.rotationClients : [];
  if (acc.role === 'coach') {
    return rotationClients.filter((client) => client.captainId === acc.refId);
  }
  return rotationClients;
}

function clientView(c, acc) {
  if (acc.role === 'reception') {
    return {
      id: c.id,
      name: c.name,
      code: c.code || '',
      captainId: c.captainId || '',
      sessions: c.sessions || 0,
      active: c.active !== false,
      attRec: c.attRec || [],
    };
  }
  const out = {
    id: c.id,
    name: c.name,
    code: c.code || '',
    phone: c.phone || '',
    captainId: c.captainId || '',
    subStart: c.subStart || '',
    subEnd: c.subEnd || '',
    sessions: c.sessions || 0,
    attLegacy: c.attLegacy || 0,
    notes: c.notes || '',
    active: c.active !== false,
    createdAt: c.createdAt || '',
  };
  if (acc.role === 'manager' || acc.role === 'coach') {
    out.distributedAt = c.distributedAt || c.createdAt || '';
  }
  if (acc.role === 'manager') {
    out.total = c.total || 0;
    out.paid = c.paid || 0;
    out.attCoach = c.attCoach || [];
    out.attRec = c.attRec || [];
    out.payments = (db.payments || []).filter((p) => p && p.clientId === c.id);
  } else if (acc.role === 'coach') {
    out.total = c.total || 0;
    out.paid = c.paid || 0;
    out.attCoach = c.attCoach || [];
  } else {
    out.attRec = c.attRec || [];
  }
  out.nutritionTraining = c.nutritionTraining ? nutritionTrainingView(c.nutritionTraining) : null;
  return out;
}

function publicClientView(c) {
  const coachAtt = Array.isArray(c.attCoach) ? c.attCoach.filter(isIsoDate) : [];
  const recAtt = Array.isArray(c.attRec) ? c.attRec.filter(isIsoDate) : [];
  const attended = Math.max(coachAtt.length, recAtt.length);
  const sessions = toInt(c.sessions, 0, 5000) || 0;
  return {
    id: c.id,
    name: c.name,
    code: c.code || '',
    captainName: captainName(c.captainId),
    subStart: c.subStart || '',
    subEnd: c.subEnd || '',
    sessions,
    attended,
    remaining: Math.max(0, sessions - attended),
    active: c.active !== false,
    attDates: Array.from(new Set(coachAtt.concat(recAtt))).sort().reverse(),
    nutritionTraining: c.nutritionTraining ? nutritionTrainingView(c.nutritionTraining) : null,
  };
}

function rotationClientView(client) {
  return {
    id: client.id,
    clientId: client.clientId || '',
    name: client.name || '',
    phone: client.phone || '',
    captainId: client.captainId || '',
    distributedAt: client.distributedAt || client.createdAt || '',
  };
}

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

function discountView(d) {
  return {
    id: d.id,
    captainId: d.captainId || '',
    captainName: d.captainName || '',
    days: typeof d.days === 'number' ? d.days : 0,
    daysLabel: d.daysLabel || '',
    reason: d.reason || '',
    photo: d.photo || '',
    createdAt: d.createdAt || '',
    createdBy: d.createdBy || '',
  };
}

function discountDayOption(days) {
  return DISCOUNT_DAY_OPTIONS.find((opt) => opt.days === days) || null;
}

function stateFor(acc) {
  const state = {
    me: { id: acc.id, name: acc.name, role: acc.role, refId: acc.refId || '' },
    version: db.version || 1,
    updatedAt: db.updatedAt || '',
    settings: db.settings,
    captains: db.captains.map((c) => ({ id: c.id, name: c.name, active: c.active !== false })),
    receptionists: db.receptionists.map((r) => ({ id: r.id, name: r.name, active: r.active !== false })),
    clients: visibleClients(acc).map((c) => clientView(c, acc)),
  };
  // Optimize: only compute rotation/discounts/nutrition for relevant roles
  const isManagerOrCoach = acc.role === 'manager' || acc.role === 'coach';
  
  if (isManagerOrCoach) {
    state.nutritionTraining = nutritionTrainingView(db.nutritionTraining);
  }
  
  if (isManagerOrCoach) {
    state.rotation = db.captains
      .map((captain, index) => ({
        id: captain.id,
        name: captain.name,
        active: captain.active !== false,
        included: captain.rotationEnabled !== false,
        order: toInt(captain.rotationOrder !== undefined ? captain.rotationOrder : captain.order, 0, 5000) ?? index,
      }))
      .sort((a, b) => a.order - b.order)
      .map((captain) => {
        const row = { ...captain };
        if (acc.role === 'manager' || captain.id === acc.refId) {
          row.monthlyCount = monthlyRotationClientCount(captain.id, currentMonthKey());
          row.totalCount = (db.rotationClients || []).filter((client) => client.captainId === captain.id).length;
        }
        return row;
      })
      .filter((captain) => acc.role === 'manager' || captain.id === acc.refId);
    state.rotationClients = visibleRotationClients(acc).map(rotationClientView);
  }
  
  if (isManagerOrCoach) {
    const allDiscounts = Array.isArray(db.discounts) ? db.discounts : [];
    state.discounts = (acc.role === 'manager'
      ? allDiscounts
      : allDiscounts.filter((d) => d && d.captainId === acc.refId)
    ).map(discountView);
  }
  
  if (acc.role === 'manager') {
    state.accounts = db.accounts.map((a) => ({
      id: a.id, name: a.name, role: a.role, refId: a.refId || '', active: a.active !== false,
      lastActivityAt: a.lastActivityAt || '', lastActivityLabel: a.lastActivityLabel || '',
      lastRegistrationAt: a.lastRegistrationAt || '', lastRegistrationLabel: a.lastRegistrationLabel || '',
    }));
    state.deletionLog = (db.deletionLog || []).slice(0, 200); // آخر 200 عملية حذف
    state.activityLog = (db.activityLog || []).slice(0, 300); // آخر 300 عملية نشاط
    state.loginLog = (db.loginLog || []).slice(0, 100); // آخر 100 محاولة دخول فاشلة
    state.payments = Array.isArray(db.payments) ? db.payments.slice(0, 5000) : []; // سجل المدفوعات للوحة القيادة
    state.clientTrash = (db.clientTrash || [])
      .filter((item) => item && item.client)
      .map((item) => ({
        id: item.client.id,
        name: item.client.name || '',
        code: item.client.code || '',
        phone: item.client.phone || '',
        captainId: item.client.captainId || '',
        subEnd: item.client.subEnd || '',
        deletedAt: item.deletedAt || '',
      })); // سلة مهملات العملاء (للاستعادة من الإدارة)
  }
  return state;
}

/* ---------------------------------------------------------------- operations */
const FLOOR_TASKS = ['تكيفات', 'إضاءة', 'ستاير', 'نظافة', 'أرضيات', 'مرايات', 'أجهزة', 'البار', 'خشب', 'زرع', 'الضامبل', 'الاكسسوارات'];
const FLOOR_STATUSES = new Set(['good', 'cleaning', 'maintenance']);

function requireManager(acc) {
  if (acc.role !== 'manager') throw new HttpError(403, 'هذه العملية للمدير فقط');
}

function findClient(id) {
  const c = db.clients.find((x) => x.id === id);
  if (!c) throw new HttpError(404, 'العميل غير موجود');
  return c;
}

function canTouchClient(acc, c) {
  if (acc.role === 'manager') return;
  if (acc.role === 'reception') return;
  if (acc.role === 'coach' && c.captainId === acc.refId) return;
  throw new HttpError(403, 'غير مصرح لك بتعديل هذا العميل');
}

function sideField(role, side) {
  if (role === 'manager') {
    if (side === 'coach') return 'attCoach';
    if (side === 'reception') return 'attRec';
    throw new HttpError(400, 'جهة غير صالحة');
  }
  if (role === 'coach') {
    if (side !== 'coach') throw new HttpError(403, 'لك تسجيل جانب الكابتن فقط');
    return 'attCoach';
  }
  if (role === 'reception') {
    if (side !== 'reception') throw new HttpError(403, 'لك تسجيل جانب الريسيبشن فقط');
    return 'attRec';
  }
  throw new HttpError(403, 'غير مصرح');
}

function normalizePhone(value) {
  return cleanStr(value, 30)
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
}

function validatePhone(phone, required) {
  if (required && !phone) throw new HttpError(400, 'رقم هاتف العميل مطلوب');
  if (!phone) return;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    throw new HttpError(400, 'رقم الهاتف يجب أن يحتوي من 7 إلى 15 رقمًا');
  }
}

function normalizeClientInput(data, existing, acc) {
  const c = existing || {};
  const isMgr = !!acc && acc.role === 'manager';
  const isCoach = !!acc && acc.role === 'coach';
  const canEditMoney = isMgr || (isCoach && !!existing && existing.captainId === acc.refId);
  if (isCoach && existing && data._moneyOnly === true) {
    return Object.assign({}, c, {
      total: toMoney(data.total),
      paid: toMoney(data.paid),
    });
  }
  const out = {
    name: cleanStr(data.name, 120),
    code: cleanStr(data.code, 40),
    phone: data.phone === undefined ? (c.phone || '') : normalizePhone(data.phone),
    // عدم إرسال الكابتن (كما في نموذج الكابتن) لا يغيّر إسناد العميل الحالي
    captainId: data.captainId === undefined ? (c.captainId || '') : cleanStr(data.captainId, 40),
    subStart: isIsoDate(data.subStart) ? data.subStart : '',
    subEnd: isIsoDate(data.subEnd) ? data.subEnd : '',
    sessions: toInt(data.sessions, 0, 5000) || 0,
    // المبلغ متاح للمدير ولكل كابتن على عملائه المربوطين فقط
    // (غياب الحقل في النموذج يعني الإبقاء على القيمة الحالية لا تصفيرها)
    total: canEditMoney ? (data.total === undefined ? (c.total || 0) : toMoney(data.total)) : (c.total || 0),
    paid: canEditMoney ? (data.paid === undefined ? (c.paid || 0) : toMoney(data.paid)) : (c.paid || 0),
    notes: cleanStr(data.notes, 500),
    active: data.active === undefined ? (c.active !== false) : !!data.active,
  };
  if (!out.name) throw new HttpError(400, 'اسم العميل مطلوب');
  validatePhone(out.phone, !existing || !!c.phone);
  if (out.captainId && !db.captains.some((x) => x.id === out.captainId)) {
    throw new HttpError(400, 'الكابتن غير موجود');
  }
  if (out.subStart && out.subEnd && out.subEnd < out.subStart) {
    throw new HttpError(400, 'تاريخ الانتهاء قبل تاريخ الاشتراك');
  }
  return out;
}

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

function monthlyRotationClientCount(captainId, month) {
  return (db.rotationClients || []).filter((client) =>
    client.captainId === captainId &&
    typeof (client.distributedAt || client.createdAt) === 'string' &&
    (client.distributedAt || client.createdAt).startsWith(month)
  ).length;
}

function nextRotationCaptainId() {
  const month = currentMonthKey();
  let selected = null;
  let selectedScore = Infinity;
  const orderedCaptains = db.captains.slice().sort((a, b) => {
    const aOrder = toInt(a.rotationOrder !== undefined ? a.rotationOrder : a.order, 0, 5000) || 0;
    const bOrder = toInt(b.rotationOrder !== undefined ? b.rotationOrder : b.order, 0, 5000) || 0;
    return aOrder - bOrder;
  });
  for (const captain of orderedCaptains) {
    if (captain.active === false || captain.rotationEnabled === false) continue;
    const score = monthlyRotationClientCount(captain.id, month);
    if (score < selectedScore) {
      selected = captain;
      selectedScore = score;
    }
  }
  return selected ? selected.id : '';
}

const ops = {
  /* ---------------------------------------------------------- clients */
  'client.save'(acc, data) {
    if (acc.role === 'reception') {
      throw new HttpError(403, 'حساب الريسيبشن مخصص لتسجيل الحضور فقط');
    }
    const id = data && data.id;
    if (id) {
      const c = findClient(id);
      canTouchClient(acc, c); // المدير/الريسيبشن: الكل — الكابتن: عملاؤه فقط
      if (acc.role !== 'manager' && acc.role !== 'reception' && acc.role !== 'coach') {
        throw new HttpError(403, 'غير مصرح لك بتعديل بيانات العميل');
      }
      // الكابتن يعدّل عميله فقط ولا ينقله لكابتن آخر
      const input = acc.role === 'coach'
        ? Object.assign({}, data, { captainId: c.captainId })
        : data;
      const fields = normalizeClientInput(input, c, acc);
      const previousCaptainId = c.captainId;
      Object.assign(c, fields);
      if (fields.captainId !== previousCaptainId) {
        c.distributedAt = fields.captainId ? new Date().toISOString().slice(0, 10) : '';
      }
      saveDb();
      return { id: c.id };
    }
    // create
    if (acc.role !== 'manager' && acc.role !== 'reception' && acc.role !== 'coach') {
      throw new HttpError(403, 'غير مصرح');
    }
    // الكابتن يضيف عميلًا جديدًا يُسند إليه تلقائيًا
    if (acc.role === 'coach' && !acc.refId) {
      throw new HttpError(403, 'حسابك غير مرتبط بكابتن نشط');
    }
    const input = acc.role === 'coach'
      ? Object.assign({}, data, { captainId: acc.refId || '' })
      : data;
    if (!cleanStr(input.captainId, 40)) throw new HttpError(400, 'اختر كابتن العميل من قائمة العملاء');
    const fields = normalizeClientInput(input, null, acc);
    const distributedAt = new Date().toISOString().slice(0, 10);
    const c = Object.assign({
      id: uid('c'),
      attLegacy: 0,
      attCoach: [],
      attRec: [],
      createdAt: distributedAt,
      distributedAt,
      source: '',
    }, fields);
    db.clients.push(c);
    saveDb();
    return { id: c.id };
  },

  'payment.save'(acc, data) {
    requireManager(acc);
    const clientId = cleanStr(data.clientId, 40);
    if (!clientId) throw new HttpError(400, 'اختر العميل أولاً');
    const client = findClient(clientId);
    const amount = toMoney(data.amount);
    if (!amount) throw new HttpError(400, 'مبلغ الدفعة مطلوب');
    const reason = cleanStr(data.reason, 200);
    if (!reason) throw new HttpError(400, 'سبب الدفعة مطلوب');
    const payment = {
      id: uid('pay'),
      clientId: client.id,
      amount: amount,
      date: new Date().toISOString().slice(0, 10),
      reason,
      addedBy: acc.name,
    };
    if (!Array.isArray(db.payments)) db.payments = [];
    db.payments.unshift(payment);
    // Update client's paid amount
    client.paid = toMoney(Number(client.paid) + amount);
    // Mirror into the client record so the detail view can render the history
    if (!Array.isArray(client.payments)) client.payments = [];
    client.payments.unshift(payment);
    saveDb();
    return { payment, clientPaid: client.paid };
  },

  'payment.list'(acc, data) {
    requireManager(acc);
    const clientId = data && data.clientId ? cleanStr(data.clientId, 40) : '';
    const payments = Array.isArray(db.payments) ? db.payments : [];
    let clientPayments = payments;
    if (clientId) {
      clientPayments = payments.filter((p) => p.clientId === clientId);
    }
    return { payments: clientPayments };
  },

  'client.transfer'(acc, data) {
    requireManager(acc);
    const clientId = cleanStr(data.clientId, 40);
    const newCaptainId = cleanStr(data.newCaptainId, 40);
    if (!clientId) throw new HttpError(400, 'اختر العميل أولاً');
    if (!newCaptainId) throw new HttpError(400, 'اختر الكابتن الجديد');
    const client = findClient(clientId);
    const captain = db.captains.find((x) => x.id === newCaptainId);
    if (!captain) throw new HttpError(404, 'الكابتن غير موجود');
    if (client.captainId === newCaptainId) throw new HttpError(400, 'العميل مُسند لهذا الكابتن بالفعل');
    const oldCaptainId = client.captainId;
    client.captainId = newCaptainId;
    client.distributedAt = new Date().toISOString().slice(0, 10);
    saveDb();
    return { id: client.id, oldCaptainId, newCaptainId };
  },

  'rotationClient.save'(acc, data) {
    requireManager(acc);
    const id = cleanStr(data.id, 40);
    const existing = id ? db.rotationClients.find((client) => client.id === id) : null;
    if (id && !existing) throw new HttpError(404, 'عميل الروتيشن غير موجود');

    const name = cleanStr(data.name, 120);
    const phone = data.phone === undefined ? (existing ? existing.phone || '' : '') : normalizePhone(data.phone);
    const clientId = data.clientId === undefined ? (existing ? existing.clientId || '' : '') : cleanStr(data.clientId, 60);
    const captainId = cleanStr(data.captainId, 40);
    const today = new Date().toISOString().slice(0, 10);
    const distributedAt = data.distributedAt === undefined
      ? existing ? existing.distributedAt || existing.createdAt || today : today
      : cleanStr(data.distributedAt, 10);

    if (!name) throw new HttpError(400, 'اسم عميل الروتيشن مطلوب');
    validatePhone(phone, false);
    if (captainId && !db.captains.some((captain) => captain.id === captainId)) {
      throw new HttpError(400, 'الكابتن غير موجود');
    }
    if (!isIsoDate(distributedAt)) throw new HttpError(400, 'تاريخ التوزيع غير صالح');

    let assignedCaptainId = captainId;
    if (!existing && !assignedCaptainId) {
      assignedCaptainId = nextRotationCaptainId();
      if (!assignedCaptainId) throw new HttpError(400, 'لا يوجد كابتن نشط للتوزيع التلقائي');
    }
    const fields = { name, phone, clientId, captainId: assignedCaptainId, distributedAt };
    if (existing) {
      Object.assign(existing, fields);
    } else {
      const client = Object.assign({ id: uid('rc'), createdAt: distributedAt }, fields);
      db.rotationClients.push(client);
      saveDb();
      return { id: client.id };
    }
    saveDb();
    return { id: existing.id };
  },

  'rotationClient.delete'(acc, data) {
    requireManager(acc);
    const index = db.rotationClients.findIndex((client) => client.id === data.id);
    if (index < 0) throw new HttpError(404, 'عميل الروتيشن غير موجود');
    const [removed] = db.rotationClients.splice(index, 1);
    // سجل الحذف
    if (!Array.isArray(db.deletionLog)) db.deletionLog = [];
    db.deletionLog.unshift({
      id: uid('del'),
      type: 'rotationClient',
      deletedId: removed.id,
      name: removed.name || '',
      captainId: removed.captainId || '',
      phone: removed.phone || '',
      distributedAt: removed.distributedAt || removed.createdAt || '',
      deletedBy: acc.name,
      deletedById: acc.id,
      deletedAt: new Date().toISOString(),
    });
    saveDb();
    return { id: removed.id };
  },

  'rotationClient.clearAll'(acc) {
    requireManager(acc);
    if (!Array.isArray(db.deletionLog)) db.deletionLog = [];
    const now = new Date().toISOString();
    for (const client of db.rotationClients) {
      db.deletionLog.unshift({
        id: uid('del'),
        type: 'rotationClient',
        deletedId: client.id,
        name: client.name || '',
        captainId: client.captainId || '',
        phone: client.phone || '',
        distributedAt: client.distributedAt || client.createdAt || '',
        deletedBy: acc.name,
        deletedById: acc.id,
        deletedAt: now,
      });
    }
    const removed = db.rotationClients.length;
    db.rotationClients = [];
    saveDb();
    return { removed };
  },

  'deletionLog.list'(acc, data) {
    requireManager(acc);
    const logs = Array.isArray(db.deletionLog) ? db.deletionLog : [];
    const type = data && data.type ? data.type : '';
    const filtered = type ? logs.filter((l) => l.type === type) : logs;
    return { logs: filtered };
  },

  'client.delete'(acc, data) {
    const i = db.clients.findIndex((x) => x.id === data.id);
    if (i < 0) throw new HttpError(404, 'العميل غير موجود');
    // المدير يحذف أي عميل — الكابتن يحذف عملاءه فقط
    if (acc.role !== 'manager') {
      if (acc.role !== 'coach' || db.clients[i].captainId !== acc.refId) {
        throw new HttpError(403, 'غير مصرح لك بحذف هذا العميل');
      }
    }
    const [removed] = db.clients.splice(i, 1);
    // سجل الحذف في deletionLog
    if (!Array.isArray(db.deletionLog)) db.deletionLog = [];
    db.deletionLog.unshift({
      id: uid('del'),
      type: 'client',
      deletedId: removed.id,
      name: removed.name || '',
      captainId: removed.captainId || '',
      phone: removed.phone || '',
      deletedBy: acc.name,
      deletedById: acc.id,
      deletedAt: new Date().toISOString(),
    });
    // Move to client trash with deletion date
    db.clientTrash.push({
      client: removed,
      deletedAt: new Date().toISOString(),
    });
    // Prune old trash entries
    pruneClientTrash();
    saveDb();
    return { id: removed.id };
  },

  'client.restore'(acc, data) {
    requireManager(acc);
    const id = cleanStr(data.id, 40);
    const trashItem = db.clientTrash.find((item) => item && item.client && item.client.id === id);
    if (!trashItem) throw new HttpError(404, 'العميل غير موجود في سلة المهملات');
    const client = trashItem.client;
    // Remove from trash
    db.clientTrash = db.clientTrash.filter((item) => item.client.id !== id);
    // Restore client to active list
    client.active = true;
    client.deletedAt = '';
    // Add back to clients array (at the beginning to maintain order)
    db.clients.unshift(client);
    saveDb();
    return { id: client.id, restored: true };
  },

  /* ------------------------------------------------------- attendance */
  'attendance.set'(acc, data) {
    const c = findClient(data.clientId);
    canTouchClient(acc, c);
    const field = sideField(acc.role, data.side);
    if (!isIsoDate(data.date)) throw new HttpError(400, 'تاريخ غير صالح');
    if (data.present) pushDate(c[field], data.date);
    else removeDate(c[field], data.date);
    saveDb();
    return { id: c.id, dates: c[field] };
  },

  'attendance.bulk'(acc, data) {
    const field = sideField(acc.role, data.side);
    if (!isIsoDate(data.date)) throw new HttpError(400, 'تاريخ غير صالح');
    const pool = visibleClients(acc);
    const ids = Array.isArray(data.clientIds) && data.clientIds.length ? data.clientIds : null;
    let changed = 0;
    for (const c of pool) {
      if (ids && !ids.includes(c.id)) continue;
      if (data.present) { if (pushDate(c[field], data.date)) changed++; }
      else if (removeDate(c[field], data.date)) changed++;
    }
    saveDb();
    return { changed };
  },

  'floorReport.list'(acc, data) {
    if (acc.role !== 'manager' && acc.role !== 'coach') {
      throw new HttpError(403, 'تقارير فحص الفلور متاحة للكباتن والإدارة فقط');
    }
    const date = isIsoDate(data.date) ? data.date : '';
    const month = typeof data.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(data.month)
      ? data.month : '';
    const scope = data.scope === 'all' ? 'all' : 'month';
    const reports = (Array.isArray(db.floorReports) ? db.floorReports : [])
      .filter((report) => {
        if (!report || typeof report !== 'object') return false;
        if (acc.role === 'coach' && report.captainId !== acc.refId) return false;
        if (date && report.date !== date) return false;
        if (scope === 'month' && month && !(typeof report.date === 'string' && report.date.startsWith(month))) return false;
        return true;
      })
      .sort((a, b) => String(b.date || '').concat(b.updatedAt || '').localeCompare(String(a.date || '').concat(a.updatedAt || '')));
    return { reports };
  },

  'floorReport.save'(acc, data) {
    if (acc.role !== 'coach') throw new HttpError(403, 'تسجيل مهام الفلور للكباتن فقط');
    if (!isIsoDate(data.date)) throw new HttpError(400, 'تاريخ التقرير غير صالح');
    const validTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    if (!validTime(data.shiftStart) || !validTime(data.shiftEnd)) {
      throw new HttpError(400, 'وقت بداية ونهاية الشيفت مطلوبان');
    }
    if (!Array.isArray(data.items) || data.items.length !== FLOOR_TASKS.length) {
      throw new HttpError(400, 'يجب تسجيل نتيجة جميع مهام الفلور');
    }
    const items = data.items.map((item, index) => {
      if (!item || !FLOOR_STATUSES.has(item.status)) {
        throw new HttpError(400, 'اختر نتيجة صالحة لكل مهمة');
      }
      return {
        task: FLOOR_TASKS[index],
        status: item.status,
        note: cleanStr(item.note, 300),
      };
    });
    if (typeof data.photo === 'string' && data.photo.length > 900000) {
      throw new HttpError(413, 'حجم صورة التقرير كبير جدًا');
    }
    const photo = cleanStr(data.photo, 900000);
    if (photo && !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)) {
      throw new HttpError(400, 'صورة التقرير غير صالحة');
    }
    const captain = db.captains.find((item) => item.id === acc.refId);
    if (!captain || captain.active === false) throw new HttpError(403, 'حساب الكابتن غير مرتبط بكابتن نشط');
    if (!Array.isArray(db.floorReports)) db.floorReports = [];
    const key = [data.date, acc.refId, data.shiftStart, data.shiftEnd].join('|');
    const existing = db.floorReports.find((report) => report.key === key);
    const now = new Date().toISOString();
    const report = {
      key,
      date: data.date,
      captainId: acc.refId,
      captainName: captain.name,
      shiftStart: data.shiftStart,
      shiftEnd: data.shiftEnd,
      items,
      photo,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    if (existing) Object.assign(existing, report);
    else db.floorReports.unshift(report);
    saveDb();
    return { id: key, updatedAt: now };
  },

  /* ---------------------------------------------------- captain / rec */
  'captain.save'(acc, data) {
    requireManager(acc);
    const name = cleanStr(data.name, 80);
    if (!name) throw new HttpError(400, 'اسم الكابتن مطلوب');
    if (data.id) {
      const c = db.captains.find((x) => x.id === data.id);
      if (!c) throw new HttpError(404, 'الكابتن غير موجود');
      c.name = name;
      c.active = data.active === undefined ? c.active !== false : !!data.active;
      const linked = db.accounts.find((a) => a.refId === c.id && a.role === 'coach');
      if (linked) linked.name = name;
    } else {
      const lastOrder = db.captains.reduce((last, captain, index) =>
        Math.max(last, toInt(captain.rotationOrder !== undefined ? captain.rotationOrder : captain.order, 0, 5000) ?? index), -1);
      db.captains.push({
        id: uid('cap'), name, active: true,
        rotationEnabled: true, rotationOrder: lastOrder + 1,
      });
      const nid = db.captains[db.captains.length - 1].id;
      db.accounts.push({ id: uid('u'), name, role: 'coach', pin: '1111', refId: nid, active: true });
    }
    saveDb();
    return { ok: true };
  },

  'rotation.update'(acc, data) {
    requireManager(acc);
    if (!Array.isArray(data.captains) || data.captains.length !== db.captains.length) {
      throw new HttpError(400, 'قائمة الروتيشن غير مكتملة');
    }
    const seen = new Set();
    const updates = data.captains.map((item, index) => {
      if (!item || typeof item.id !== 'string' || seen.has(item.id)) {
        throw new HttpError(400, 'قائمة الروتيشن تحتوي بيانات غير صالحة');
      }
      const captain = db.captains.find((entry) => entry.id === item.id);
      if (!captain) throw new HttpError(400, 'يوجد كابتن غير موجود في القائمة');
      if (typeof item.included !== 'boolean') {
        throw new HttpError(400, 'تحقق من مشاركة كل كابتن في الروتيشن');
      }
      seen.add(item.id);
      return { captain, included: item.included, order: index };
    });
    for (const update of updates) {
      update.captain.rotationEnabled = update.included;
      update.captain.rotationOrder = update.order;
    }
    saveDb();
    return { ok: true };
  },

  'captain.delete'(acc, data) {
    requireManager(acc);
    const used = db.clients.some((c) => c.captainId === data.id) ||
      db.rotationClients.some((client) => client.captainId === data.id);
    if (used) throw new HttpError(400, 'لا يمكن حذف كابتن لديه عملاء — انقل العملاء أولاً');
    const acc2 = db.accounts.find((a) => a.refId === data.id && a.role === 'coach');
    db.captains = db.captains.filter((c) => c.id !== data.id);
    if (acc2) db.accounts = db.accounts.filter((a) => a.id !== acc2.id);
    saveDb();
    return { ok: true };
  },

  'receptionist.save'(acc, data) {
    requireManager(acc);
    const name = cleanStr(data.name, 80);
    if (!name) throw new HttpError(400, 'اسم موظف الريسيبشن مطلوب');
    if (data.id) {
      const r = db.receptionists.find((x) => x.id === data.id);
      if (!r) throw new HttpError(404, 'غير موجود');
      r.name = name;
      r.active = data.active === undefined ? r.active !== false : !!data.active;
      const linked = db.accounts.find((a) => a.refId === r.id && a.role === 'reception');
      if (linked) linked.name = name;
    } else {
      db.receptionists.push({ id: uid('rec'), name, active: true });
      const nid = db.receptionists[db.receptionists.length - 1].id;
      db.accounts.push({ id: uid('u'), name, role: 'reception', pin: '2222', refId: nid, active: true });
    }
    saveDb();
    return { ok: true };
  },

  'receptionist.delete'(acc, data) {
    requireManager(acc);
    const a = db.accounts.find((x) => x.refId === data.id && x.role === 'reception');
    db.receptionists = db.receptionists.filter((r) => r.id !== data.id);
    if (a) db.accounts = db.accounts.filter((x) => x.id !== a.id);
    saveDb();
    return { ok: true };
  },

  /* --------------------------------------------------------- accounts */
  'account.save'(acc, data) {
    requireManager(acc);
    const name = cleanStr(data.name, 80);
    const role = ['manager', 'coach', 'reception'].includes(data.role) ? data.role : '';
    const pin = cleanStr(data.pin, 12);
    if (!name || !role) throw new HttpError(400, 'الاسم والصلاحية مطلوبان');
    if (pin && !/^\d{4,10}$/.test(pin)) throw new HttpError(400, 'الرقم السري أرقام فقط (4-10 خانات)');
    if (data.id) {
      const a = db.accounts.find((x) => x.id === data.id);
      if (!a) throw new HttpError(404, 'الحساب غير موجود');
      a.name = name; a.role = role;
      a.refId = cleanStr(data.refId, 40);
      if (pin) a.pin = hashPin(pin);
      a.active = data.active === undefined ? a.active !== false : !!data.active;
    } else {
      if (!pin) throw new HttpError(400, 'الرقم السري مطلوب للحساب الجديد');
      db.accounts.push({ id: uid('u'), name, role, pin: hashPin(pin), refId: cleanStr(data.refId, 40), active: true });
    }
    saveDb();
    return { ok: true };
  },

  'account.delete'(acc, data) {
    requireManager(acc);
    if (data.id === acc.id) throw new HttpError(400, 'لا يمكنك حذف حسابك الحالي');
    const target = db.accounts.find((a) => a.id === data.id);
    if (!target) throw new HttpError(404, 'الحساب غير موجود');
    if (target.role === 'manager' && db.accounts.filter((a) => a.role === 'manager').length <= 1) {
      throw new HttpError(400, 'يجب أن يبقى مدير واحد على الأقل');
    }
    db.accounts = db.accounts.filter((a) => a.id !== data.id);
    saveDb();
    return { ok: true };
  },

  'account.changePin'(acc, data) {
    const oldPin = cleanStr(data.oldPin, 12);
    const newPin = cleanStr(data.newPin, 12);
    if (!verifyPin(oldPin, acc.pin)) throw new HttpError(400, 'الرقم السري الحالي غير صحيح');
    if (!/^\d{4,10}$/.test(newPin)) throw new HttpError(400, 'الرقم السري الجديد أرقام فقط (4-10 خانات)');
    acc.pin = hashPin(newPin);
    saveDb();
    return { ok: true };
  },

  /* ------------------------------------------------------------ discounts */
  'discount.save'(acc, data) {
    requireManager(acc);
    if (!Array.isArray(db.discounts)) db.discounts = [];
    const captainId = cleanStr(data.captainId, 40);
    const captain = db.captains.find((c) => c.id === captainId);
    if (!captain) throw new HttpError(400, 'اختر الكابتن من القائمة');
    const option = discountDayOption(Number(data.days));
    if (!option) throw new HttpError(400, 'اختر قيمة الخصم من القائمة');
    const reason = cleanStr(data.reason, 500);
    let photo = '';
    if (data.photo !== undefined && data.photo !== null && data.photo !== '') {
      const p = typeof data.photo === 'string' ? data.photo : '';
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(p)) throw new HttpError(400, 'صورة الخصم غير صالحة');
      if (p.length > 120000) throw new HttpError(413, 'حجم صورة الخصم كبير جدًا');
      photo = p;
    }
    const now = new Date().toISOString();
    const discount = {
      id: uid('disc'),
      captainId,
      captainName: captain.name,
      days: option.days,
      daysLabel: option.label,
      reason,
      photo,
      createdAt: now,
      createdBy: acc.name,
    };
    db.discounts.unshift(discount);
    saveDb();
    return { discount: discountView(discount) };
  },

  'discount.delete'(acc, data) {
    requireManager(acc);
    const list = Array.isArray(db.discounts) ? db.discounts : [];
    const index = list.findIndex((d) => d && d.id === cleanStr(data.id, 40));
    if (index < 0) throw new HttpError(404, 'الخصم غير موجود');
    list.splice(index, 1);
    db.discounts = list;
    saveDb();
    return { ok: true };
  },

  /* ------------------------------------------------- nutrition & training */
  'nutritionTraining.save'(acc, data) {
    if (acc.role !== 'coach') {
      throw new HttpError(403, 'إنشاء النظام الغذائي والتدريبي وتعديله متاح للكباتن فقط — المدير للعرض فقط');
    }
    const targetClientId = cleanStr(data.clientId, 40);
    if (!targetClientId) throw new HttpError(400, 'اختر العميل أولاً');
    const targetClient = findClient(targetClientId);
    if (acc.role === 'coach' && targetClient.captainId !== acc.refId) {
      throw new HttpError(403, 'غير مصرح لك بحفظ نظام لعميل غير تابع لك');
    }
    const current = nutritionTrainingView(targetClient.nutritionTraining || {});
    let nutrition = data.nutrition === undefined ? current.nutrition : cleanStr(data.nutrition, 20000);
    let training = data.training === undefined ? current.training : cleanStr(data.training, 20000);
    let calories = data.calories === undefined ? current.calories : cleanStr(data.calories, 100);
    let protein = data.protein === undefined ? current.protein : cleanStr(data.protein, 100);
    let carbs = data.carbs === undefined ? current.carbs : cleanStr(data.carbs, 100);
    let fats = data.fats === undefined ? current.fats : cleanStr(data.fats, 100);
    let captainNotes = data.captainNotes === undefined ? current.captainNotes : cleanStr(data.captainNotes, 2000);
    let nutritionDate = data.nutritionDate === undefined
      ? current.nutritionDate
      : (isIsoDate(data.nutritionDate) ? data.nutritionDate : '');
    let resultsNotes = data.resultsNotes === undefined ? current.resultsNotes : cleanStr(data.resultsNotes, 5000);
    let photoBefore = current.photoBefore;
    let photoAfter = current.photoAfter;
    let photoBeforeNew = current.photoBeforeNew;
    let photoAfterNew = current.photoAfterNew;
    if (data.photoBefore !== undefined) {
      const p = typeof data.photoBefore === 'string' ? data.photoBefore : '';
      if (p) {
        if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(p)) throw new HttpError(400, 'صورة before غير صالحة');
        if (p.length > 120000) throw new HttpError(413, 'حجم صورة before كبير جدًا');
      }
      photoBefore = p;
    }
    if (data.photoAfter !== undefined) {
      const p = typeof data.photoAfter === 'string' ? data.photoAfter : '';
      if (p) {
        if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(p)) throw new HttpError(400, 'صورة after غير صالحة');
        if (p.length > 120000) throw new HttpError(413, 'حجم صورة after كبير جدًا');
      }
      photoAfter = p;
    }
    if (data.photoBeforeNew !== undefined) {
      const p = typeof data.photoBeforeNew === 'string' ? data.photoBeforeNew : '';
      if (p) {
        if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(p)) throw new HttpError(400, 'صورة before غير صالحة');
        if (p.length > 120000) throw new HttpError(413, 'حجم صورة before كبير جدًا');
      }
      photoBeforeNew = p;
    }
    if (data.photoAfterNew !== undefined) {
      const p = typeof data.photoAfterNew === 'string' ? data.photoAfterNew : '';
      if (p) {
        if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(p)) throw new HttpError(400, 'صورة after غير صالحة');
        if (p.length > 120000) throw new HttpError(413, 'حجم صورة after كبير جدًا');
      }
      photoAfterNew = p;
    }

    let measurements = current.measurements;
    if (data.measurements !== undefined) {
      if (!data.measurements || typeof data.measurements !== 'object') {
        throw new HttpError(400, 'بيانات المقاسات غير صالحة');
      }
      const dm = data.measurements;
      const cur = current.measurements && typeof current.measurements === 'object' ? current.measurements : {};
      const next = {};
      next.age = dm.age === undefined
        ? (typeof cur.age === 'string' ? cur.age : '')
        : cleanStr(dm.age, 50);
      ['before', 'after'].forEach((side) => {
        const srcSide = dm[side] && typeof dm[side] === 'object' ? dm[side] : {};
        const curSide = cur[side] && typeof cur[side] === 'object' ? cur[side] : {};
        const outSide = {};
        MEASUREMENT_SIDE_KEYS.forEach((key) => {
          outSide[key] = srcSide[key] === undefined
            ? (typeof curSide[key] === 'string' ? curSide[key] : '')
            : cleanStr(srcSide[key], 50);
        });
        next[side] = outSide;
      });
      measurements = normalizeMeasurements(next);
    }

    let mealCount = current.mealCount;
    let meals = current.meals;
    if (data.mealCount !== undefined) {
      const n = toInt(data.mealCount, 0, 8);
      if (n === null) throw new HttpError(400, 'عدد الوجبات يجب أن يكون من 1 إلى 8');
      mealCount = n;
    }
    if (data.meals !== undefined) {
      if (!Array.isArray(data.meals) || data.meals.length > 8) {
        throw new HttpError(400, 'بيانات الوجبات غير صالحة');
      }
      let totalPhotoChars = 0;
      meals = data.meals.map((item) => {
        const src = item && typeof item === 'object' ? item : {};
        const text = cleanStr(src.text, 3000);
        const photo = typeof src.photo === 'string' ? src.photo : '';
        // احتفظ بتاريخ الوجبة إن وجد
        const date = src.date !== undefined ? src.date : (item && item.date !== undefined ? item.date : '');
        if (photo) {
          if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)) {
            throw new HttpError(400, 'صورة الوجبة غير صالحة');
          }
          if (photo.length > 120000) throw new HttpError(413, 'حجم صورة الوجبة كبير جدًا');
        }
        return { text, photo, date };
      });
      if (totalPhotoChars > 700000) throw new HttpError(413, 'الحجم الإجمالي لصور الوجبات كبير جدًا');
      if (data.mealCount === undefined) mealCount = Math.min(8, meals.length);
      nutrition = data.nutrition === undefined ? '' : nutrition;
    }
    // احتفظ بتاريخ الوجبات إن وجدت
    const existingDates = meals && meals.length ? meals.map((m) => m.date || '').filter(Boolean) : [];
    // التأكد من أن الوجبات الجديدة تحفظ تواريخها
    if (meals && meals.length) {
      meals.forEach((m, idx) => {
        if (!m.date && existingDates[idx]) m.date = existingDates[idx];
      });
    }
    const normalized = normalizeNutritionMeals(meals, mealCount);
    let trainingType = current.trainingType;
    let trainingDays = current.trainingDays;
    if (data.trainingType !== undefined) {
      const tt = cleanStr(data.trainingType, 20);
      if (tt !== '' && !['ppl', 'upper_lower', 'full_body', 'custom'].includes(tt)) {
        throw new HttpError(400, 'نوع النظام التدريبي غير صالح');
      }
      trainingType = tt;
    }
    if (data.trainingDays !== undefined) {
      if (!data.trainingDays || typeof data.trainingDays !== 'object') {
        throw new HttpError(400, 'بيانات النظام التدريبي غير صالحة');
      }
      const nextDays = {};
      TRAINING_DAY_KEYS.forEach((key) => {
        nextDays[key] = data.trainingDays[key] === undefined
          ? (current.trainingDays[key] || '')
          : cleanStr(data.trainingDays[key], 5000);
        nextDays[key + 'Date'] = data.trainingDays[key + 'Date'] === undefined
          ? (current.trainingDays[key + 'Date'] || '')
          : (isIsoDate(data.trainingDays[key + 'Date']) ? data.trainingDays[key + 'Date'] : '');
        nextDays[key + 'Sets'] = data.trainingDays[key + 'Sets'] === undefined
          ? (current.trainingDays[key + 'Sets'] || '')
          : normalizeDayCount(data.trainingDays[key + 'Sets'], 1, 4);
        nextDays[key + 'Reps'] = data.trainingDays[key + 'Reps'] === undefined
          ? (current.trainingDays[key + 'Reps'] || '')
          : normalizeDayCount(data.trainingDays[key + 'Reps'], 6, 30);
      });
      trainingDays = nextDays;
    }
    if (!trainingType) {
      // بدون نظام مختار: نحتفظ بإضافة الكارديو فقط ونمسح أيام النظام
      trainingDays = normalizeTrainingDays({
        cardio: trainingDays.cardio || '',
        cardioDate: trainingDays.cardioDate || '',
      });
    }
    const plan = {
      clientId: targetClient.id,
      nutritionDate,
      nutrition,
      training,
      calories,
      protein,
      carbs,
      fats,
      captainNotes,
      resultsNotes,
      photoBefore,
      photoAfter,
      photoBeforeNew,
      photoAfterNew,
      measurements: normalizeMeasurements(measurements),
      mealCount: normalized.mealCount,
      meals: normalized.meals,
      trainingType,
      trainingDays: normalizeTrainingDays(trainingDays),
      updatedAt: new Date().toISOString(),
      updatedBy: acc.name,
    };
    targetClient.nutritionTraining = plan;
    saveDb();
    return { ...plan };
  },

  'nutritionTraining.delete'(acc, data) {
    if (acc.role !== 'coach') {
      throw new HttpError(403, 'حذف النظام الغذائي والتدريبي متاح للكباتن فقط — المدير للعرض فقط');
    }
    const clientId = cleanStr(data && (data.clientId || data.id), 40);
    if (!clientId) throw new HttpError(400, 'اختر العميل أولاً');
    const targetClient = findClient(clientId);
    if (acc.role === 'coach' && targetClient.captainId !== acc.refId) {
      throw new HttpError(403, 'غير مصرح لك بحذف نظام عميل غير تابع لك');
    }
    if (!targetClient.nutritionTraining) {
      throw new HttpError(404, 'لا يوجد نظام محفوظ لهذا العميل');
    }
    delete targetClient.nutritionTraining;
    saveDb();
    return { ok: true, clientId: targetClient.id };
  },

  'nutritionTraining.deletePhoto'(acc, data) {
    if (acc.role !== 'coach') {
      throw new HttpError(403, 'حذف صور النظام متاح للكباتن فقط — المدير للعرض فقط');
    }
    const clientId = cleanStr(data && (data.clientId || data.id), 40);
    if (!clientId) throw new HttpError(400, 'اختر العميل أولاً');
    const targetClient = findClient(clientId);
    if (acc.role === 'coach' && targetClient.captainId !== acc.refId) {
      throw new HttpError(403, 'غير مصرح لك بحذف صور نظام عميل غير تابع لك');
    }
    if (!targetClient.nutritionTraining) {
      throw new HttpError(404, 'لا يوجد نظام محفوظ لهذا العميل');
    }
    const plan = nutritionTrainingView(targetClient.nutritionTraining);
    const kind = cleanStr(data && (data.photoType || data.kind), 20);
    if (kind === 'before') {
      if (!plan.photoBefore) throw new HttpError(404, 'لا توجد صورة inbody محفوظة');
      plan.photoBefore = '';
    } else if (kind === 'after') {
      if (!plan.photoAfter) throw new HttpError(404, 'لا توجد صورة inbody محفوظة');
      plan.photoAfter = '';
    } else if (kind === 'beforeNew') {
      if (!plan.photoBeforeNew) throw new HttpError(404, 'لا توجد صورة before محفوظة');
      plan.photoBeforeNew = '';
    } else if (kind === 'afterNew') {
      if (!plan.photoAfterNew) throw new HttpError(404, 'لا توجد صورة after محفوظة');
      plan.photoAfterNew = '';
    } else if (kind === 'meal') {
      const index = toInt(data && data.mealIndex, 0, 7);
      if (index === null) throw new HttpError(400, 'رقم الوجبة غير صالح');
      if (!plan.meals[index] || !plan.meals[index].photo) {
        throw new HttpError(404, 'لا توجد صورة محفوظة لهذه الوجبة');
      }
      plan.meals[index].photo = '';
    } else {
      throw new HttpError(400, 'نوع الصورة غير صالح');
    }
    plan.clientId = targetClient.id;
    plan.updatedAt = new Date().toISOString();
    plan.updatedBy = acc.name;
    targetClient.nutritionTraining = plan;
    saveDb();
    return { ok: true, clientId: targetClient.id };
  },

  /* --------------------------------------------------------- settings */
  'settings.save'(acc, data) {
    requireManager(acc);
    const s = db.settings;
    if (data.appName !== undefined) s.appName = cleanStr(data.appName, 80) || s.appName;
    if (data.currency !== undefined) s.currency = cleanStr(data.currency, 12) || s.currency;
    if (data.compareFrom !== undefined) s.compareFrom = isIsoDate(data.compareFrom) ? data.compareFrom : '';
    if (data.compareTo !== undefined) s.compareTo = isIsoDate(data.compareTo) ? data.compareTo : '';
    if (data.sessionPrice !== undefined) s.sessionPrice = toMoney(data.sessionPrice);
    if (data.month !== undefined) s.month = toInt(data.month, 1, 12) || s.month;
    if (data.year !== undefined) s.year = toInt(data.year, 2020, 2100) || s.year;
    saveDb();
    return { ok: true };
  },

  /* ---------------------------------------------------------- backup */
  'db.restore'(acc, data) {
    requireManager(acc);
    const d = data.db;
    if (!d || !Array.isArray(d.clients) || !Array.isArray(d.accounts)) {
      throw new HttpError(400, 'ملف النسخة الاحتياطية غير صالح');
    }
    db = Object.assign(emptyDb(), d);
    // قائمة الروتيشن مستقلة تمامًا عن قائمة العملاء: لا يتم نسخ أي شيء من العملاء إليها.
    if (!Array.isArray(d.rotationClients)) {
      db.rotationClients = [];
    }
    db.version = (db.version || 0) + 1;
    db.updatedAt = new Date().toISOString();
    saveDb();
    return { ok: true, clients: db.clients.length };
  },
};

/* -------------------------------------------------------------- http utils */
function HttpError(status, message) {
  this.status = status;
  this.message = message;
}
HttpError.prototype = Object.create(Error.prototype);

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  const req = res.req;
  const accepts = req ? String(req.headers['accept-encoding'] || '') : '';
  // ضغط الردود الكبيرة (مثل /api/state) يقلّل حجم النقل عبر الشبكة بشكل كبير
  if (body.length > 1024 && /gzip/i.test(accepts)) {
    zlib.gzip(body, { level: 6 }, (err, gz) => {
      if (err || !gz) {
        headers['Content-Length'] = body.length;
        res.writeHead(status, headers);
        res.end(body);
        return;
      }
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      headers['Content-Length'] = gz.length;
      res.writeHead(status, headers);
      res.end(gz);
    });
    return;
  }
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}

function parseJsonBody(text) {
  try {
    return JSON.parse(text || '{}');
  } catch (e) {
    throw new HttpError(400, 'محتوى الطلب غير صالح');
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 12 * 1024 * 1024) {
        reject(new HttpError(413, 'الحجم كبير جداً'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/* أنواع تُضغط مع gzip — يقلّل حجم التحميل إلى الثلث تقريبًا (سرعة فتح أعلى) */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.webmanifest', '.txt']);

/* كاش الملفات الثابتة في الذاكرة: يمنع إعادة قراءة الملف وحساب البصمة والضغط في كل طلب */
const staticCache = new Map(); // fullPath -> { mtime, size, buf, etag, gz }

function sendStatic(req, res, buf, ext, cacheControl, mtime, entry) {
  if (!entry || entry.buf !== buf) entry = { buf, etag: null, gz: null };
  if (!entry.etag) {
    entry.etag = '"' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + '"';
  }
  const etag = entry.etag;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
    'ETag': etag,
  };
  if (mtime) headers['Last-Modified'] = new Date(mtime).toUTCString();

  /* لو النسخة عند العميل نفسها → 304 بلا محتوى (أسرع بكتير) */
  const inm = String(req.headers['if-none-match'] || '');
  const tags = [etag, etag + '-gzip'];
  if (inm && inm.split(',').some((t) => tags.indexOf(t.trim()) >= 0)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  const accepts = String(req.headers['accept-encoding'] || '');
  if (COMPRESSIBLE.has(ext) && buf.length > 1024 && /gzip/i.test(accepts)) {
    headers['Vary'] = 'Accept-Encoding';
    const finish = (gz) => {
      if (!gz) { res.writeHead(200, headers); res.end(buf); return; }
      headers['Content-Encoding'] = 'gzip';
      headers['ETag'] = etag + '-gzip';
      headers['Content-Length'] = gz.length;
      res.writeHead(200, headers);
      res.end(gz);
    };
    if (entry.gz) { finish(entry.gz); return; }
    zlib.gzip(buf, { level: 6 }, (err, gz) => {
      if (err || !gz) { finish(null); return; }
      entry.gz = gz;
      finish(gz);
    });
    return;
  }
  res.writeHead(200, headers);
  res.end(buf);
}

function serveStatic(req, res, urlPath, search) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.normalize(path.join(PUB, rel));
  if (!full.startsWith(PUB)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  const isIndex = rel === '/index.html';
  /* الملفات المحدّثة بالبصمة (?v=hash) لا تتغيّر أبدًا → كاش دائم للأسرع */
  const versioned = /(?:^|\?)v=/.test(String(search || ''));
  const ext = path.extname(full).toLowerCase() || '.html';
  const isSw = rel === '/sw.js';
  const cache = (isIndex || isSw)
    ? 'no-store, no-cache, must-revalidate'
    : (versioned ? 'public, max-age=31536000, immutable' : 'no-cache');

  /* index.html لا يُخزَّن (بصمته تتغيّر مع كل نشر) — الباقي من الكاش بالبصمة الزمنية */
  if (!isIndex) {
    const hit = staticCache.get(full);
    if (hit) {
      fs.stat(full, (se, st) => {
        if (!se && hit.mtime === st.mtimeMs && hit.size === st.size) {
          sendStatic(req, res, hit.buf, ext, cache, hit.mtime, hit);
          return;
        }
        readAndSend();
      });
      return;
    }
  }

  function readAndSend() {
    fs.stat(full, (se, st) => {
      const mtime = se ? 0 : st.mtimeMs;
      const size = se ? -1 : st.size;
      fs.readFile(full, (err, buf) => {
        if (err) {
          // SPA fallback
          fs.readFile(path.join(PUB, 'index.html'), (e2, b2) => {
            if (e2) { res.writeHead(404); res.end('Not found'); return; }
            sendStatic(req, res, Buffer.from(renderIndexHtml(b2)), '.html', 'no-store, no-cache, must-revalidate', 0);
          });
          return;
        }
        if (isIndex) {
          /* الصفحة الرئيسية تُقدَّم دائمًا بلا كاش حتى يفتح أي جهاز أحدث نسخة */
          sendStatic(req, res, Buffer.from(renderIndexHtml(buf)), '.html', cache, 0);
          return;
        }
        const entry = { mtime, size, buf, etag: null, gz: null };
        staticCache.set(full, entry);
        sendStatic(req, res, buf, ext, cache, mtime, entry);
      });
    });
  }
  readAndSend();
}

/* ------------------------------------------------------------------- export */
function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(rows) {
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function captainName(id) {
  const c = db.captains.find((x) => x.id === id);
  return c ? c.name : '';
}

function handleExport(req, res, url) {
  const a = auth(req);
  if (!a || a.acc.role !== 'manager') { sendJson(res, 403, { error: 'للمدير فقط' }); return; }
  const what = url.searchParams.get('what') || 'clients';
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  let rows;

  if (what === 'compare') {
    rows = [['العميل', 'الكابتن', 'عدد الحضور (كابتن)', 'عدد الحضور (ريسيبشن)', 'أيام ناقصة عند الريسيبشن', 'أيام ناقصة عند الكابتن', 'الحالة', 'المدفوع', 'المتبقي']];
    for (const c of db.clients) {
      const a = filterDates(c.attCoach || [], from, to);
      const b = filterDates(c.attRec || [], from, to);
      const missRec = a.filter((d) => !b.includes(d));
      const missCoach = b.filter((d) => !a.includes(d));
      const status = missRec.length && missCoach.length ? 'اختلاف'
        : missRec.length ? 'ريسيبشن مقصّر'
        : missCoach.length ? 'كابتن مقصّر' : 'متطابق';
      rows.push([c.name, captainName(c.captainId), a.length, b.length, missRec.join(' '), missCoach.join(' '), status,
        c.total || 0, Math.max(0, (c.total || 0) - (c.paid || 0))]);
    }
  } else if (what === 'attendance') {
    rows = [['التاريخ', 'العميل', 'الكابتن', 'الجهة', 'مصدر']];
    for (const c of db.clients) {
      for (const d of filterDates(c.attCoach || [], from, to)) rows.push([d, c.name, captainName(c.captainId), 'كابتن', c.source || '']);
      for (const d of filterDates(c.attRec || [], from, to)) rows.push([d, c.name, captainName(c.captainId), 'ريسيبشن', c.source || '']);
    }
  } else {
    rows = [['م', 'الاسم', 'الكود', 'الهاتف', 'الكابتن', 'تاريخ التوزيع', 'تاريخ الاشتراك', 'تاريخ الانتهاء', 'عدد الجلسات', 'حضور (كابتن)', 'حضور (ريسيبشن)',
      'المتبقي (جلسات)', 'الإجمالي', 'المدفوع', 'المتبقي (مبلغ)', 'الحالة', 'ملاحظات']];
    db.clients.forEach((c, i) => {
      const coach = (c.attCoach || []).length;
      const rec = (c.attRec || []).length;
      rows.push([i + 1, c.name, c.code || '', c.phone || '', captainName(c.captainId), c.distributedAt || c.createdAt || '', c.subStart || '', c.subEnd || '', c.sessions || 0,
        coach, rec, Math.max(0, (c.sessions || 0) - Math.max(coach, rec)),
        c.total || 0, c.paid || 0, Math.max(0, (c.total || 0) - (c.paid || 0)),
        c.active === false ? 'ملغي' : 'ساري', c.notes || '']);
    });
  }
  const name = what + '-' + new Date().toISOString().slice(0, 10) + '.csv';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + name + '"',
    'Cache-Control': 'no-store',
  });
  res.end(toCsv(rows));
}

function filterDates(arr, from, to) {
  return arr.filter((d) => (!from || d >= from) && (!to || d <= to));
}

/* تفاصيل اختيارية تُخزن مع كل عملية في سجل النشاط */
function activityExtra(op, data, result) {
  const parts = [];
  let count = 0;
  try {
    if (op === 'attendance.set') {
      if (data.date) parts.push(data.date);
      const c = db.clients.find((item) => item.id === data.clientId);
      if (c && c.name) parts.push(c.name);
    } else if (op === 'attendance.bulk') {
      if (data.date) parts.push(data.date);
      count = Array.isArray(data.clientIds) ? data.clientIds.length : 0;
    } else if (op === 'client.save') {
      const id = data.id || (result && result.id) || '';
      const c = db.clients.find((item) => item.id === id);
      const name = (c && c.name) || data.name || '';
      if (name) parts.push(name);
    } else if (op === 'client.delete') {
      const removed = (db.clientTrash || []).find((item) => item && item.client && item.client.id === data.id);
      const name = (removed && removed.client && removed.client.name) || '';
      if (name) parts.push(name);
    } else if (op === 'floorReport.save') {
      if (data.date) parts.push(data.date);
    }
  } catch (e) { /* التفاصيل اختيارية، لا نفشل بسببها */ }
  return { detail: parts.join(' · '), count };
}

function recordAccountActivity(acc, op, data, result) {
  if (!acc || !['coach', 'reception'].includes(acc.role)) return;
  const account = db.accounts.find((item) => item.id === acc.id);
  if (!account) return;
  const now = new Date().toISOString();
  const labels = {
    login: 'تسجيل الدخول',
    logout: 'تسجيل الخروج',
    'attendance.set': data.present ? 'تسجيل حضور' : 'تعديل / إلغاء حضور',
    'attendance.bulk': data.present ? 'تسجيل حضور جماعي' : 'إلغاء حضور جماعي',
    'client.save': data.id ? 'تعديل بيانات عميل' : 'إضافة عميل',
    'client.delete': 'حذف عميل',
    'floorReport.save': 'تسليم قائمة فحص الفلور',
    'nutritionTraining.save': 'تحديث النظام الغذائي والتدريبي',
    'nutritionTraining.delete': 'حذف النظام الغذائي والتدريبي',
    'nutritionTraining.deletePhoto': 'حذف صورة من النظام الغذائي والتدريبي',
    'account.changePin': 'تغيير الرقم السري',
  };
  if (!labels[op]) return;
  account.lastActivityAt = now;
  account.lastActivityLabel = labels[op];
  if (op === 'attendance.set') {
    account.lastRegistrationAt = now;
    account.lastRegistrationLabel = (data.present ? 'تسجيل حضور' : 'إلغاء حضور') +
      (data.date ? ' · ' + data.date : '');
  } else if (op === 'attendance.bulk' && result && result.changed > 0) {
    account.lastRegistrationAt = now;
    account.lastRegistrationLabel = (data.present ? 'تسجيل حضور جماعي' : 'إلغاء حضور جماعي') +
      (data.date ? ' · ' + data.date : '');
  } else if (op === 'client.save' && !data.id) {
    account.lastRegistrationAt = now;
    account.lastRegistrationLabel = 'إضافة عميل جديد';
  } else if (op === 'floorReport.save') {
    account.lastRegistrationAt = now;
    account.lastRegistrationLabel = 'تقرير فحص المعدات والنظافة · ' + data.date;
  }
  // سجل كامل مرتّب زمنيًا لكل عملية (دخول/خروج/إضافة/تعديل/حذف)
  const extra = activityExtra(op, data, result);
  if (!Array.isArray(db.activityLog)) db.activityLog = [];
  db.activityLog.unshift({
    id: uid('act'),
    at: now,
    accountId: account.id,
    name: account.name,
    role: account.role,
    op,
    label: labels[op],
    detail: extra.detail,
    count: extra.count,
  });
  if (db.activityLog.length > 500) db.activityLog.length = 500; // نحتفظ بآخر 500 عملية
  saveDb();
}

/* ------------------------------------------------------------ ai analysis */
function geminiModelId(name) {
  return String(name || '').trim().replace(/^models\//, '');
}

function geminiPreferredModels(availableModels) {
  const available = Array.isArray(availableModels) ? availableModels : null;
  const names = available
    ? Array.from(new Set(available
      .filter((m) => m && typeof m.name === 'string')
      .filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => geminiModelId(m.name))))
    : [];
  const preferred = [];
  if (process.env.GEMINI_MODEL) preferred.push(geminiModelId(process.env.GEMINI_MODEL));
  ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite',
    'gemini-flash-latest', 'gemini-1.5-flash', 'gemini-2.5-pro', 'gemini-pro-latest'].forEach((m) => preferred.push(m));

  const out = [];
  const add = (name) => { if (name && !out.includes(name)) out.push(name); };
  if (process.env.GEMINI_MODEL) add(geminiModelId(process.env.GEMINI_MODEL));
  if (available) {
    preferred.forEach((name) => { if (names.includes(name)) add(name); });
    names
      .filter((name) => /flash/i.test(name) && !/image|tts|audio|embedding|learn/i.test(name))
      .sort((a, b) => String(b).localeCompare(String(a)))
      .forEach(add);
    names
      .filter((name) => !/embedding|aqa|imagen|veo|tts|image/i.test(name))
      .forEach(add);
  } else {
    preferred.forEach(add);
  }
  return out;
}

async function geminiListModels(key) {
  let lastError = '';
  for (const version of ['v1beta', 'v1']) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/${version}/models?key=${encodeURIComponent(key)}&pageSize=1000`);
      let j = {};
      try { j = await r.json(); } catch (e) { j = {}; }
      if (r.ok && Array.isArray(j.models)) return { version, models: j.models };
      lastError = (j.error && j.error.message) || ('تعذر جلب قائمة الموديلات (' + r.status + ')');
    } catch (e) {
      lastError = e && e.message ? e.message : 'تعذر الاتصال بخدمة التحليل';
    }
  }
  return { version: 'v1beta', models: null, error: lastError };
}

/* ------------------------------------------------------------------ routing */
async function handleApi(req, res, url) {
  if (url.pathname === '/api/analyze-inbody') {
    try {
      const key = process.env.GEMINI_API_KEY;
      if (!key) return sendJson(res, 500, { error: 'API Key غير مهيأ' });
      const body = parseJsonBody(await readBody(req));
      let raw = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      let mime = 'image/jpeg';
      const dataUrl = /^data:([^;,]+);base64,(.*)$/s.exec(raw);
      if (dataUrl) {
        mime = dataUrl[1] || mime;
        raw = dataUrl[2] || '';
      }
      if (!raw) return sendJson(res, 400, { error: 'الصورة مطلوبة' });

      const listed = await geminiListModels(key);
      const models = geminiPreferredModels(listed.models).slice(0, 8);
      if (!models.length) {
        return sendJson(res, 502, { error: listed.error || 'لا توجد موديلات متاحة للتحليل' });
      }
      const versions = listed.models ? [listed.version] : ['v1beta', 'v1'];
      let lastError = listed.error || 'فشل تحليل الصورة';
      for (const model of models) {
        for (const version of versions) {
          try {
            const r = await fetch(`https://generativelanguage.googleapis.com/${version}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{
                  parts: [
                    { text: 'قم بتحليل صورة الـ InBody هذه واستخرج النتائج التالية: الوزن، نسبة الدهون، الكتلة العضلية، وأي ملاحظات أخرى مهمة. أجب باللغة العربية.' },
                    { inline_data: { mime_type: mime, data: raw } },
                  ],
                }],
              }),
            });
            let j = {};
            try { j = await r.json(); } catch (e) { j = {}; }
            if (!r.ok) {
              lastError = (j.error && j.error.message) || ('خطأ من خدمة التحليل (' + r.status + ')');
              continue;
            }
            const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
            const text = parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n').trim();
            if (!text) {
              lastError = 'لم يتم استخراج نتائج من الصورة';
              continue;
            }
            return sendJson(res, 200, { result: text });
          } catch (err) {
            lastError = err && err.message ? err.message : 'فشل تحليل الصورة';
          }
        }
      }
      return sendJson(res, 502, { error: lastError });
    } catch (err) {
      return sendJson(res, err && err.status ? err.status : 500, { error: (err && err.message) || 'حدث خطأ أثناء التحليل' });
    }
  }

  // Existing handleApi code...
  const seg = url.pathname.split('/').filter(Boolean); // api, action...

  if (req.method === 'GET' && seg[1] === 'public' && seg[2] === 'clients') {
    // لعرض العملاء المربوطين لهذا المستخدم (كابتن/ريسيبشن) أو الكل للمدير
    const a = auth(req);
    if (!a) return sendJson(res, 401, { error: 'انتهت الجلسة' });
    if (a.acc.role === 'manager') {
      return sendJson(res, 200, db.clients
        .filter((c) => c.active !== false)
        .map((c) => ({ name: c.name, id: c.id })));
    }
    // coach أو reception: عرض عملاء الكابتن المحدد فقط
    const captainId = a.acc.refId || '';
    const clients = captainId
      ? db.clients.filter((c) => c.active !== false && c.captainId === captainId)
      : [];
    return sendJson(res, 200, clients.map((c) => ({ name: c.name, id: c.id })));
  }

  if (req.method === 'POST' && seg[1] === 'public' && seg[2] === 'client-login') {
    const body = parseJsonBody(await readBody(req));
    const name = cleanStr(body.name, 120);
    const code = cleanStr(body.code, 40);
    const c = db.clients.find((x) => x.active !== false &&
      x.name === name && (x.code || '') === code);
    if (!c) return sendJson(res, 401, { error: 'اسم العميل أو الكود غير صحيح' });
    // حد أقصى 5 محاولات خلال دقيقة لمنع التكهن بالكود
    const ip = cleanStr((req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0], 60);
    const key = 'cl:' + name + ':' + ip;
    const f = loginFails.get(key);
    if (f && f.until > Date.now()) {
      return sendJson(res, 429, { error: 'محاولات كثيرة، حاول بعد دقيقة' });
    }
    if (f) {
      f.count++;
      if (f.count >= 5) { f.count = 0; f.until = Date.now() + 60 * 1000; }
      loginFails.set(key, f);
    } else {
      loginFails.set(key, { count: 1, until: Date.now() + 60 * 1000 });
    }
    return sendJson(res, 200, publicClientView(c));
  }

  if (req.method === 'GET' && seg[1] === 'public' && seg[2] === 'client') {
    // لعرض بيانات العميل (يحتمل وجود صورة ومقاسات) بشروط
    const a = auth(req);
    if (!a) return sendJson(res, 401, { error: 'انتهت الجلسة' });
    // للمدير أو كابتن العميل نفسه
    const id = cleanStr(url.searchParams.get('id'), 40);
    const c = db.clients.find((x) => x.id === id && x.active !== false);
    if (!c) return sendJson(res, 404, { error: 'العميل غير موجود' });
    if (a.acc.role === 'manager' || a.acc.refId === c.captainId) {
      return sendJson(res, 200, publicClientView(c));
    }
    return sendJson(res, 403, { error: 'غير مصرح بعرض هذا العميل' });
  }

  if (req.method === 'GET' && seg[1] === 'state') {
    const a = auth(req);
    if (!a) return sendJson(res, 401, { error: 'انتهت الجلسة' });
    return sendJson(res, 200, stateFor(a.acc));
  }

  if (req.method === 'GET' && seg[1] === 'version') {
    if (!auth(req)) return sendJson(res, 401, { error: 'انتهت الجلسة' });
    return sendJson(res, 200, { version: db.version || 1 });
  }

  if (req.method === 'GET' && seg[1] === 'events') return handleEvents(req, res, url);

  if (req.method === 'GET' && seg[1] === 'users') {
    // public: names only (no pins) used to build the login dropdown
    return sendJson(res, 200, db.accounts
      .filter((a) => a.active !== false)
      .map((a) => ({ name: a.name, role: a.role })));
  }

  if (req.method === 'GET' && seg[1] === 'backup') {
    const a = auth(req);
    if (!a || a.acc.role !== 'manager') return sendJson(res, 403, { error: 'للمدير فقط' });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="attendance-backup-' + new Date().toISOString().slice(0, 10) + '.json"',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(db, null, 2));
    return;
  }

  if (req.method === 'GET' && seg[1] === 'export') return handleExport(req, res, url);

  if (req.method === 'POST' && seg[1] === 'login') {
    const body = parseJsonBody(await readBody(req));
    const name = cleanStr(body.name, 80);
    const pin = cleanStr(body.pin, 12);
    // حد المحاولات حسب الاسم وحسب عنوان الـ IP (خلف البروكسي نقرأ X-Forwarded-For)
    const ip = cleanStr((req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0], 60);
    const keys = ['n:' + name, 'i:' + ip];
    for (const k of keys) {
      const f = loginFails.get(k);
      if (f && f.until > Date.now()) {
        return sendJson(res, 429, { error: 'محاولات كثيرة، حاول بعد قليل' });
      }
    }
    const acc = db.accounts.find((a) => a.name === name && a.active !== false);
    if (!acc || !verifyPin(pin, acc.pin)) {
      for (const k of keys) {
        const cur = loginFails.get(k) || { count: 0, until: 0 };
        cur.count++;
        if (cur.count >= (k[0] === 'i' ? 20 : 5)) { cur.count = 0; cur.until = Date.now() + 5 * 60 * 1000; }
        loginFails.set(k, cur);
      }
      recordLoginFail(name, ip, acc ? 'wrongPin' : 'unknown');
      return sendJson(res, 401, { error: 'اسم المستخدم أو الرقم السري غير صحيح' });
    }
    loginFails.delete('n:' + name);
    const token = issueToken(acc);
    recordAccountActivity(acc, 'login', {}, {});
    return sendJson(res, 200, { token, me: { id: acc.id, name: acc.name, role: acc.role, refId: acc.refId || '' } });
  }

  if (req.method === 'POST' && seg[1] === 'logout') {
    const a = auth(req);
    if (a) recordAccountActivity(a.acc, 'logout', {}, {});
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && seg[1] === 'op') {
    const a = auth(req);
    if (!a) return sendJson(res, 401, { error: 'انتهت الجلسة' });
    const body = parseJsonBody(await readBody(req));
    const fn = ops[body.op];
    if (!fn) return sendJson(res, 400, { error: 'عملية غير معروفة' });
    try {
      const data = body.data || {};
      const result = fn(a.acc, data);
      recordAccountActivity(a.acc, body.op, data, result);
      return sendJson(res, 200, Object.assign({ ok: true, version: db.version }, result));
    } catch (e) {
      if (e instanceof HttpError || (e && e.status)) {
        return sendJson(res, e.status || 400, { error: e.message || 'خطأ' });
      }
      console.error('[op]', body.op, e);
      return sendJson(res, 500, { error: 'خطأ داخلي في الخادم' });
    }
  }

  return sendJson(res, 404, { error: 'غير موجود' });
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (e) {
    res.writeHead(400); res.end(); return;
  }
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405); res.end(); return;
    }
    serveStatic(req, res, url.pathname, url.search);
  } catch (e) {
    if (e && e.status) sendJson(res, e.status, { error: e.message });
    else {
      console.error(e);
      sendJson(res, 500, { error: 'خطأ داخلي' });
    }
  }
});

/* ------------------------------------------------------------------ startup */
function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

(async () => {
db = await loadDbAsync();
if (!Array.isArray(db.floorReports)) db.floorReports = [];
initializeRotationClients();
initializeDeletionLog();
initializeActivityLog();
initializeLoginLog();
migratePins();
initializeClientTrash();
scheduleRemoteBackup();
initializeNutritionTraining();
server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ================================================');
  console.log('  ' + (db.settings.appName || 'PT Attendance'));
  console.log('  ================================================');
  console.log('  على هذا الجهاز : http://localhost:' + PORT);
  for (const ip of lanAddresses()) {
    console.log('  على نفس الواي فاي : http://' + ip + ':' + PORT);
  }
  console.log('');
  console.log('  اترك هذه النافذة مفتوحة لكي يبقى التطبيق يعمل.');
  console.log('  للإيقاف اضغط Ctrl+C ثم أعد التشغيل بـ start.bat');
  console.log('');
});
})();

async function shutdown() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; try { saveDbSync(); } catch (e) {} }
  if (REMOTE_ON) { try { await remoteCmd(['SET', REMOTE_KEY, JSON.stringify(db)]); } catch (e) { console.error('[remote]', e.message); } }
  console.log('\nتم إيقاف الخادم.');
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function saveDbSync() {
  db.updatedAt = new Date().toISOString();
  db.version = (db.version || 0) + 1;
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
  backupDb();
  remoteSave();
  broadcastVersion();
}
