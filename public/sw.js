'use strict';
/* ==========================================================================
   PT Attendance — Service Worker
   الهدف: فتح التطبيق فورًا (من الكاش) + العمل بدون إنترنت للصفحة.
   قواعد مهمة:
   - /api/* لا تُخزَّن أبدًا (البيانات دائمًا من السيرفر).
   - index.html يُجلب من الشبكة أولًا حتى يفتح أي جهاز أحدث نسخة.
   - الملفات ذات البصمة (?v=...) ثابتة غير قابلة للتغيير → كاش أولًا.
   ========================================================================== */

const CACHE = 'pt-static-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(['/', '/index.html']).catch(() => null))
      .then(() => self.skipWaiting())
  );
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
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* API — دائمًا من الشبكة، بلا تخزين إطلاقًا */
  if (url.pathname.startsWith('/api/')) return;

  /* طلبات no-store (مثل فحص التحديث) يجب أن تصل الشبكة بلا تدخل من الكاش */
  if (req.cache === 'no-store') return;

  /* التنقل بين الصفحات: الشبكة أولًا + بديل من الكاش عند انقطاع الإنترنت */
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/', copy)).catch(() => null);
          return res;
        })
        .catch(() => caches.match('/').then((r) => r || caches.match('/index.html')))
    );
    return;
  }

  /* ملفات محدّثة بالبصمة (?v=hash) — ثابتة للأبد: كاش أولًا ثم الشبكة */
  if (url.search && url.search.indexOf('?v=') === 0) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => null);
        }
        return res;
      }))
    );
    return;
  }

  /* باقي الملفات: من الكاش فورًا + تحديث خلفي */
  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => null);
        }
        return res;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
