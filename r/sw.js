// Lamsa Menu — Service Worker (offline support)
const CACHE_NAME = 'lamsa-menu-v4';
const SHELL_URLS = [
  '/r/',
  '/r/index.html',
  '/r/icon.svg',
  '/r/manifest.json',
  '/js/firebase-config.js',
  '/404.html',
  // أصول محلية حتى يعمل المنيو بهويته الكاملة دون إنترنت
  '/ops/vendor/cairo/cairo.css',
  '/ops/vendor/cairo/cairo-arabic-400-normal.woff2',
  '/ops/vendor/cairo/cairo-arabic-600-normal.woff2',
  '/ops/vendor/cairo/cairo-arabic-700-normal.woff2',
  '/ops/vendor/cairo/cairo-arabic-800-normal.woff2',
  '/ops/vendor/cairo/cairo-arabic-900-normal.woff2',
  '/ops/vendor/cairo/cairo-latin-400-normal.woff2',
  '/ops/vendor/cairo/cairo-latin-600-normal.woff2',
  '/ops/vendor/cairo/cairo-latin-700-normal.woff2',
  '/ops/vendor/cairo/cairo-latin-800-normal.woff2',
  '/ops/vendor/cairo/cairo-latin-900-normal.woff2',
  '/ops/vendor/fa/all.min.css',
  '/ops/vendor/fa/webfonts/fa-solid-900.woff2',
  '/ops/vendor/fa/webfonts/fa-regular-400.woff2'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.allSettled(SHELL_URLS.map(u => cache.add(u).catch(() => null)))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method !== 'GET') return;
  if (url.hostname.includes('firestore.googleapis.com')) return;
  if (url.hostname.includes('identitytoolkit.googleapis.com')) return;
  if (url.hostname.includes('googleapis.com') && url.pathname.startsWith('/v1/')) return;

  const isFont = url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com');
  const isCdn = url.hostname.includes('cdnjs.cloudflare.com') || url.hostname.includes('jsdelivr.net') || url.hostname.includes('gstatic.com');

  if (req.destination === 'image' || isFont || isCdn) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const fetchPromise = fetch(req).then(res => {
          if (res && res.status === 200) cache.put(req, res.clone());
          return res;
        }).catch(() => cached);
        return cached || fetchPromise;
      })
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const res = await fetch(req);
          if (res && res.status === 200 && res.type === 'basic') cache.put(req, res.clone());
          return res;
        } catch (e) {
          const cached = await cache.match(req);
          if (cached) return cached;
          if (req.mode === 'navigate') return caches.match('/r/index.html');
          throw e;
        }
      })
    );
  }
});
