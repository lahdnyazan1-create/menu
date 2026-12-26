#!/usr/bin/env node
// ============================================================
//  بناء Service Worker لتطبيق التشغيل (/ops)
//  ------------------------------------------------------------
//  * يحسب قائمة كل الأصول اللازمة للعمل دون إنترنت: HTML، CSS،
//    الخطوط المحلية، الأيقونات، وكل وحدات JS عبر شجرة الاستيراد.
//  * يولّد ops/sw.js مع بصمة إصدار (hash) تتغير مع أي تعديل.
//  * الاستخدام:
//      node tools/build-pwa.mjs           # توليد
//      node tools/build-pwa.mjs --check   # التحقق من التزامن (للاختبارات)
// ============================================================

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const swFile = path.join(root, 'ops', 'sw.js');

// index.html يُقرأ لاستخراج الأصول لكن لا يُخزَّن باسمه: Firebase Hosting
// مع cleanUrls يعيد توجيه /ops/index.html إلى /ops/.
const PRECACHE_EXCLUDE = new Set(['/ops/index.html']);
const ENTRIES = [
    '/ops/index.html',
    '/ops/boot.js',
    '/ops/theme-boot.js',
    '/ops/styles.css',
    '/ops/manifest.json',
    '/ops/icon.svg',
    '/ops/icons/icon-192.png',
    '/ops/icons/icon-512.png',
    '/ops/icons/icon-maskable-512.png',
    '/ops/icons/apple-touch-icon.png',
    '/ops/vendor/cairo/cairo.css',
    '/ops/vendor/fa/all.min.css'
];

function toFile(urlPath) {
    return path.join(root, urlPath.replace(/^\//, ''));
}

function parseImports(source) {
    const specifiers = new Set();
    const patterns = [
        /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
        /export\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
    ];
    for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(source)) !== null) specifiers.add(match[1]);
    }
    return [...specifiers];
}

function resolveSpecifier(specifier, fromUrl) {
    if (!specifier.startsWith('/') && !specifier.startsWith('./') && !specifier.startsWith('../')) return null;
    const base = specifier.startsWith('/') ? specifier : path.posix.join(path.posix.dirname(fromUrl), specifier);
    return base.split('?')[0].split('#')[0];
}

function parseCssUrls(source, cssUrl) {
    const urls = new Set();
    const pattern = /url\(([^)]+)\)/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
        const raw = match[1].trim().replace(/^['"]|['"]$/g, '');
        if (!raw || raw.startsWith('data:') || raw.startsWith('http')) continue;
        urls.add(path.posix.join(path.posix.dirname(cssUrl), raw));
    }
    return [...urls];
}

export function collectAssets() {
    const assets = new Set(['/ops/']);
    const queue = [...ENTRIES];
    const seen = new Set();

    while (queue.length) {
        const url = queue.shift();
        if (seen.has(url)) continue;
        seen.add(url);
        const file = toFile(url);
        if (!existsSync(file) || !statSync(file).isFile()) {
            throw new Error(`أصل مفقود في قائمة PWA: ${url}`);
        }
        if (!PRECACHE_EXCLUDE.has(url)) assets.add(url);
        if (url.endsWith('.js')) {
            const source = readFileSync(file, 'utf8');
            for (const specifier of parseImports(source)) {
                const resolved = resolveSpecifier(specifier, url);
                if (resolved) queue.push(resolved);
            }
        } else if (url.endsWith('.css')) {
            const source = readFileSync(file, 'utf8');
            const urls = parseCssUrls(source, url);
            for (const resolved of urls) queue.push(resolved);
            for (const specifier of source.matchAll(/@import\s+['"]([^'"]+)['"]/g)) {
                const resolved = resolveSpecifier(specifier[1], url);
                if (resolved) queue.push(resolved);
            }
        } else if (url.endsWith('.html')) {
            const source = readFileSync(file, 'utf8');
            for (const match of source.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
                const value = match[1].split('?')[0].split('#')[0];
                if (value.startsWith('/ops/') || value.startsWith('/shared/')) queue.push(value);
            }
        }
    }

    return [...assets].sort();
}

function hashAssets(assets) {
    const hash = crypto.createHash('sha256');
    for (const url of assets) {
        hash.update(url);
        if (url !== '/ops/') hash.update(readFileSync(toFile(url)));
    }
    return hash.digest('hex').slice(0, 12);
}

function renderWorker(assets, version) {
    return `// ============================================================
//  Lamsa Ops — Service Worker (مولَّد آلياً بواسطة tools/build-pwa.mjs)
//  لا تُعدّل هذا الملف يدوياً: أي تعديل يُستبدل عند إعادة البناء.
//  الإصدار: ${version}
// ============================================================

const CACHE_VERSION = 'lamsa-ops-${version}';
const SHELL = ${JSON.stringify(assets, null, 4)};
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
`;
}

function main() {
    const check = process.argv.includes('--check');
    const assets = collectAssets();
    const version = hashAssets(assets);
    const worker = renderWorker(assets, version);

    if (check) {
        if (!existsSync(swFile)) {
            console.error('ops/sw.js غير موجود — شغّل node tools/build-pwa.mjs');
            process.exit(1);
        }
        const current = readFileSync(swFile, 'utf8');
        if (current !== worker) {
            console.error('ops/sw.js غير متزامن مع الأصول — شغّل node tools/build-pwa.mjs');
            process.exit(1);
        }
        console.log(`PWA متزامن: ${assets.length} أصلاً • إصدار ${version}`);
        return;
    }

    writeFileSync(swFile, worker);
    console.log(`تم توليد ops/sw.js — ${assets.length} أصلاً • إصدار ${version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    main();
}
