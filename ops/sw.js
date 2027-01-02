// ============================================================
//  Lamsa Ops — Service Worker (مولَّد آلياً بواسطة tools/build-pwa.mjs)
//  لا تُعدّل هذا الملف يدوياً: أي تعديل يُستبدل عند إعادة البناء.
//  الإصدار: 6449ad4f8164
// ============================================================

const CACHE_VERSION = 'lamsa-ops-6449ad4f8164';
const SHELL = [
    "/js/ops/connect/event-stream.js",
    "/js/ops/connect/local-transport.js",
    "/js/ops/connect/service-store.js",
    "/js/ops/connect/tenant-context.js",
    "/js/ops/core/canonical-json.js",
    "/js/ops/core/dates.js",
    "/js/ops/core/doc-id.js",
    "/js/ops/core/id.js",
    "/js/ops/core/money.js",
    "/js/ops/core/version.js",
    "/js/ops/core/xlsx.js",
    "/js/ops/domain/alerts.js",
    "/js/ops/domain/coa.js",
    "/js/ops/domain/cost-centers.js",
    "/js/ops/domain/delivery.js",
    "/js/ops/domain/employee-advances.js",
    "/js/ops/domain/fees.js",
    "/js/ops/domain/finance-reports.js",
    "/js/ops/domain/financial-accounts.js",
    "/js/ops/domain/forecast.js",
    "/js/ops/domain/import-schema.js",
    "/js/ops/domain/inventory.js",
    "/js/ops/domain/kitchen-print.js",
    "/js/ops/domain/kitchen.js",
    "/js/ops/domain/ledger.js",
    "/js/ops/domain/loyalty.js",
    "/js/ops/domain/operations.js",
    "/js/ops/domain/payments.js",
    "/js/ops/domain/payroll.js",
    "/js/ops/domain/periods.js",
    "/js/ops/domain/printers.js",
    "/js/ops/domain/recipes.js",
    "/js/ops/domain/reconciliation.js",
    "/js/ops/domain/reports.js",
    "/js/ops/domain/sales.js",
    "/js/ops/domain/subscription.js",
    "/js/ops/domain/tables.js",
    "/js/ops/ui/actions.js",
    "/js/ops/ui/app.js",
    "/js/ops/ui/collect.js",
    "/js/ops/ui/components.js",
    "/js/ops/ui/dom.js",
    "/js/ops/ui/receipt.js",
    "/js/ops/ui/views/accounting.js",
    "/js/ops/ui/views/ai.js",
    "/js/ops/ui/views/branches.js",
    "/js/ops/ui/views/dashboard.js",
    "/js/ops/ui/views/drivers.js",
    "/js/ops/ui/views/fees.js",
    "/js/ops/ui/views/finance.js",
    "/js/ops/ui/views/inventory.js",
    "/js/ops/ui/views/kitchen.js",
    "/js/ops/ui/views/loyalty.js",
    "/js/ops/ui/views/menu.js",
    "/js/ops/ui/views/pos.js",
    "/js/ops/ui/views/printers.js",
    "/js/ops/ui/views/recipes.js",
    "/js/ops/ui/views/reports.js",
    "/js/ops/ui/views/sales.js",
    "/js/ops/ui/views/settings.js",
    "/js/ops/ui/views/staff.js",
    "/js/ops/ui/views/tables.js",
    "/js/ops/ui/views/waiter.js",
    "/js/ops/ui/whatsapp.js",
    "/js/platform/sync.js",
    "/js/ui-utils.js",
    "/ops/",
    "/ops/boot.js",
    "/ops/icon.svg",
    "/ops/icons/apple-touch-icon.png",
    "/ops/icons/icon-192.png",
    "/ops/icons/icon-512.png",
    "/ops/icons/icon-maskable-512.png",
    "/ops/manifest.json",
    "/ops/styles.css",
    "/ops/theme-boot.js",
    "/ops/vendor/cairo/cairo-arabic-400-normal.woff2",
    "/ops/vendor/cairo/cairo-arabic-600-normal.woff2",
    "/ops/vendor/cairo/cairo-arabic-700-normal.woff2",
    "/ops/vendor/cairo/cairo-arabic-800-normal.woff2",
    "/ops/vendor/cairo/cairo-arabic-900-normal.woff2",
    "/ops/vendor/cairo/cairo-latin-400-normal.woff2",
    "/ops/vendor/cairo/cairo-latin-600-normal.woff2",
    "/ops/vendor/cairo/cairo-latin-700-normal.woff2",
    "/ops/vendor/cairo/cairo-latin-800-normal.woff2",
    "/ops/vendor/cairo/cairo-latin-900-normal.woff2",
    "/ops/vendor/cairo/cairo.css",
    "/ops/vendor/fa/all.min.css",
    "/ops/vendor/fa/webfonts/fa-regular-400.woff2",
    "/ops/vendor/fa/webfonts/fa-solid-900.woff2",
    "/shared/qrcode-lite.js",
    "/shared/vendor/qrcode-generator.js"
];
const SHELL_HTML = '/ops/';

// للاختبارات/التشخيص
self.LAMSA_PRECACHE = SHELL;
self.LAMSA_CACHE_VERSION = CACHE_VERSION;

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_VERSION);
        // addAll يفشل إن تعذّر جلب أي أصل — نمنع تثبيت نسخة ناقصة لا تعمل أوفلاين
        await cache.addAll(SHELL);
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key !== CACHE_VERSION).map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

function isApi(pathname) {
    return pathname.startsWith('/api/') || pathname === '/health';
}

async function cacheFirst(request) {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match(request);
    if (cached) {
        // تحديث في الخلفية دون حجب الواجهة
        fetch(request).then(response => {
            if (response && response.ok && response.type === 'basic') cache.put(request, response.clone());
        }).catch(() => {});
        return cached;
    }
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') cache.put(request, response.clone());
    return response;
}

async function navigationResponse(request) {
    const cache = await caches.open(CACHE_VERSION);
    try {
        const response = await fetch(request);
        if (response && response.ok) return response;
    } catch (error) { /* أوفلاين */ }
    const cached = await cache.match(SHELL_HTML);
    if (cached) return cached;
    return new Response('التطبيق غير مخزّن بعد. اتصل بالشبكة مرة واحدة لإكمال التثبيت.', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8' }
    });
}

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;

    let url;
    try { url = new URL(request.url); } catch (error) { return; }
    if (url.origin !== self.location.origin) return; // لا نتدخل في موارد خارجية
    if (isApi(url.pathname)) return;                 // بيانات التشغيل لا تُخزَّن أبداً

    if (request.mode === 'navigate') {
        event.respondWith(navigationResponse(request));
        return;
    }
    event.respondWith(cacheFirst(request));
});

self.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
