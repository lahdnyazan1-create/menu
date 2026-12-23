// Lamsa Local — Service Worker بسيط للعمل دون إنترنت بعد أول تحميل
const CACHE = 'lamsa-local-v1';
const SHELL = ['/local/', '/ops/styles.css', '/ops/vendor/cairo/cairo.css', '/ops/vendor/fa/all.min.css'];

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith('lamsa-local-') && key !== CACHE).map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== location.origin) return;

    if (request.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const response = await fetch(request);
                const cache = await caches.open(CACHE);
                if (response.ok) cache.put('/local/', response.clone());
                return response;
            } catch {
                return (await caches.match('/local/')) || new Response('غير متاح دون إنترنت — افتح الصفحة مرة واحدة أونلاين.', { status: 503 });
            }
        })());
        return;
    }

    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request);
        const network = fetch(request).then(response => {
            if (response.ok && response.type === 'basic') cache.put(request, response.clone());
            return response;
        }).catch(() => cached);
        return cached || network;
    })());
});
