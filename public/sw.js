'use strict';
/* ==========================================================================
   PT Attendance — Service Worker
   الهدف: فتح التطبيق فورًا (من الكاش) + العمل بدون إنترنت للصفحة.
   قواعد مهمة:
   - /api/* لا تُخزَّن أبدًا (البيانات دائمًا من السيرفر).
   - التنقل بين الصفحات: الكاش أولًا (فتح فوري) ثم تحديث بالخلفية.
   - الملفات ذات البصمة (?v=...) ثابتة غير قابلة للتغيير → كاش أولًا.
   ========================================================================== */

const CACHE = 'pt-static-v4';

function offlinePage() {
  return new Response(
    '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0b1220"><title>PT Attendance</title>' +
    '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1220;color:#e5e7eb;font-family:Tahoma,Arial,sans-serif;padding:24px}' +
    '.card{max-width:420px;width:100%;background:#111a2e;border:1px solid #22314f;border-radius:18px;padding:28px;text-align:center}' +
    '.ico{font-size:44px;margin-bottom:10px}.t{font-size:20px;font-weight:700;margin-bottom:8px}.m{color:#9ca3af;line-height:1.7;font-size:14px}' +
    '.btn{margin-top:18px;display:inline-block;background:#2563eb;color:#fff;border:0;border-radius:12px;padding:12px 18px;font-size:15px;font-weight:700;cursor:pointer}</style></head>' +
    '<body><div class="card"><div class="ico">📡</div><div class="t">لا يوجد اتصال بالإنترنت</div>' +
    '<div class="m">التطبيق محفوظ على جهازك، لكن عرض البيانات وتسجيل الحضور يحتاج اتصالاً بالإنترنت.</div>' +
    '<button class="btn" onclick="location.reload()">إعادة المحاولة</button></div></body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

/* جلب بمهلة: يمنع تعلّق الصفحة لو السيرفر بطيء أو نايم */
function fetchWithTimeout(req, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 6000);
  return fetch(req, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

async function precacheCore() {
  const c = await caches.open(CACHE);
  // اجلب الصفحة الرئيسية ثم خزّن كل الملفات التي تشير إليها (JS/CSS/أيقونات)
  let html = '';
  try {
    const res = await fetch('/', { cache: 'reload' });
    if (res && res.ok) {
      html = await res.clone().text();
      await c.put('/', res.clone());
      await c.put('/index.html', res.clone());
    }
  } catch (e) { /* ignore */ }

  // لا نُخزّن الأيقونات الكبيرة (icon-512 ~219KB وicon-192 ~37KB) لأنها مش لازمة للعمل أوفلاين
  // وكانت بتستهلك بيانات وبطارية الموبايل عند كل تثبيت/تحديث
  const urls = new Set(['/manifest.webmanifest', '/brand-160.jpg', '/favicon.png', '/apple-touch-icon.png']);
  const re = /(?:href|src)="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1];
    if (!/\.(?:css|js|png|jpg|jpeg|webmanifest|svg|ico)(?:\?|$)/i.test(raw)) continue;
    const clean = raw.startsWith('/') ? raw : '/' + raw.replace(/^\.\//, '');
    if (clean.indexOf('/api/') !== 0) urls.add(clean);
  }

  await Promise.all(Array.from(urls).map(async (u) => {
    try {
      // بدون cache:'reload' حتى يستفيد التثبيت من ملفات سبق تحميلها بدون تنزيلها مرتين
      const r = await fetch(u);
      if (r && r.ok) await c.put(u, r.clone());
    } catch (e) { /* ignore */ }
  }));

  // احذف نسخ الملفات القديمة (?v=...) اللي لم تعد مستخدمة عشان الكاش ما يتضخمش على الموبايل
  try {
    const keep = new Set(Array.from(urls));
    const keys = await c.keys();
    await Promise.all(keys.map((req) => {
      const u = new URL(req.url);
      if (u.searchParams.has('v') && !keep.has(u.pathname + u.search)) return c.delete(req);
      return null;
    }));
  } catch (e) { /* ignore */ }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheCore().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'PRECACHE') {
    event.waitUntil(precacheCore());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* API — دائمًا من الشبكة، بلا تخزين إطلاقًا */
  if (url.pathname.startsWith('/api/')) return;

  /* ملف الـ Service Worker نفسه: من الشبكة دائمًا حتى تصل التحديثات */
  if (url.pathname === '/sw.js') return;

  /* طلبات no-store (مثل فحص التحديث) يجب أن تصل الشبكة بلا تدخل من الكاش */
  if (req.cache === 'no-store') return;

  /* التنقل بين الصفحات: الكاش أولًا (فتح فوري) + تحديث بالخلفية.
     الشبكة-أولًا كانت تجعل كل فتحة ينتظر الخادم (وهو بطيء/بي眠) قبل أي عرض. */
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match(req, { ignoreSearch: true }) || await caches.match('/') || await caches.match('/index.html');

      /* تحديث بالخلفية: يجلب أحدث نسخة ويخزنها دون تأخير العرض الحالي */
      const revalidate = (async () => {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 8000);
          const res = await fetch(req, { signal: ctrl.signal, cache: 'no-cache' });
          clearTimeout(timer);
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => { c.put('/', copy.clone()).catch(() => null); c.put(req, copy).catch(() => null); }).catch(() => null);
          }
        } catch (e) { /* تحديث اختياري فقط */ }
      })();

      if (cached) {
        event.waitUntil(revalidate);
        return cached;
      }

      /* أول فتحة (لا كاش بعد): اجلب من الشبكة مع مهلة حتى لا تعلّق الصفحة */
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(req, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => { c.put('/', copy.clone()).catch(() => null); c.put(req, copy).catch(() => null); }).catch(() => null);
        }
        return res;
      } catch (e) {
        return offlinePage();
      }
    })());
    return;
  }

  /* ملفات محدّثة بالبصمة (?v=hash) — ثابتة للأبد: كاش أولًا ثم الشبكة (بمهلة حتى لا تعلّق) */
  if (url.search && url.search.indexOf('?v=') === 0) {
    event.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      try {
        const res = await fetchWithTimeout(req, 6000);
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => null);
        }
        return res;
      } catch (e) {
        // جرّب بدون البصمة (نفس الملف قد يكون مخزّنًا باسم قديم)
        const byPath = await caches.match(url.pathname, { ignoreSearch: true });
        if (byPath) return byPath;
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })());
    return;
  }

  /* باقي الملفات: من الكاش فورًا + تحديث خلفي */
  event.respondWith((async () => {
    const hit = await caches.match(req);
    const network = fetchWithTimeout(req, 6000).then((res) => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => null);
      }
      return res;
    }).catch(() => null);
    if (hit) { network.catch(() => null); return hit; }
    const res = await network;
    if (res) return res;
    return caches.match(url.pathname, { ignoreSearch: true }) || new Response('', { status: 504, statusText: 'Offline' });
  })());
});
