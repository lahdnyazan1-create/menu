import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { collectAssets } from '../tools/build-pwa.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = file => readFileSync(path.join(root, file), 'utf8');

const PNG_SIZES = {
    'ops/icons/icon-192.png': 192,
    'ops/icons/icon-512.png': 512,
    'ops/icons/icon-maskable-512.png': 512,
    'ops/icons/apple-touch-icon.png': 180
};

function pngWidth(file) {
    const buffer = readFileSync(path.join(root, file));
    assert.equal(buffer.toString('ascii', 1, 4), 'PNG', `${file} ليس PNG`);
    return buffer.readUInt32BE(16);
}

test('PWA: البيان (manifest) صالح وقابل للتثبيت على أندرويد و iOS', () => {
    const manifest = JSON.parse(read('ops/manifest.json'));
    assert.equal(manifest.name.includes('Lamsa'), true);
    assert.equal(manifest.lang, 'ar');
    assert.equal(manifest.dir, 'rtl');
    assert.equal(manifest.start_url.startsWith('/ops/'), true);
    assert.equal(manifest.scope, '/ops/');
    assert.equal(manifest.display, 'standalone');
    assert.ok(manifest.theme_color && manifest.background_color);

    const iconSources = manifest.icons.map(icon => new URL(icon.src, 'https://x.test').pathname);
    assert.ok(iconSources.includes('/ops/icons/icon-192.png'));
    assert.ok(iconSources.includes('/ops/icons/icon-512.png'));
    assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable' && icon.sizes === '512x512'));
    assert.ok(manifest.shortcuts.length >= 3);
    for (const shortcut of manifest.shortcuts) {
        assert.match(shortcut.url, /^\/ops\/#\//);
    }
});

test('PWA: كل الأيقونات موجودة وبالأبعاد المعلنة', () => {
    for (const [file, size] of Object.entries(PNG_SIZES)) {
        assert.ok(existsSync(path.join(root, file)), `${file} مفقود`);
        assert.equal(pngWidth(file), size, `${file} بأبعاد خاطئة`);
    }
});

test('PWA: الواجهة لا تعتمد على أي CDN أو أصل خارجي', () => {
    const html = read('ops/index.html');
    assert.equal(/https?:\/\//.test(html), false, 'يوجد رابط خارجي في ops/index.html');
    assert.match(html, /rel="manifest" href="\/ops\/manifest\.json"/);
    assert.match(html, /\/ops\/vendor\/cairo\/cairo\.css/);
    assert.match(html, /\/ops\/vendor\/fa\/all\.min\.css/);
    assert.match(html, /apple-touch-icon/);
    assert.match(html, /apple-mobile-web-app-capable/);

    for (const css of ['ops/styles.css', 'ops/vendor/cairo/cairo.css', 'ops/vendor/fa/all.min.css']) {
        const source = read(css);
        assert.equal(/url\(\s*['"]?https?:/.test(source), false, `${css} يجلب أصولاً خارجية`);
        assert.equal(/@import\s+(url\()?['"]?https?:/.test(source), false, `${css} يستورد ملفاً خارجياً`);
    }
    assert.equal(/\.ttf/.test(read('ops/vendor/fa/all.min.css')), false, 'خطوط ttf غير المخزنة ما زالت مطلوبة');
});

test('PWA: قائمة التخزين المسبق تغطي الصدفة كاملة (HTML/CSS/JS/خطوط/أيقونات)', () => {
    const assets = collectAssets();
    for (const required of [
        '/ops/',
        '/ops/boot.js',
        '/ops/theme-boot.js',
        '/ops/styles.css',
        '/ops/manifest.json',
        '/ops/vendor/cairo/cairo.css',
        '/ops/vendor/fa/all.min.css',
        '/js/ops/ui/app.js',
        '/js/ops/ui/views/pos.js',
        '/js/ops/ui/views/settings.js',
        '/js/ops/connect/service-store.js',
        '/js/ops/domain/sales.js',
        '/js/platform/sync.js'
    ]) {
        assert.ok(assets.includes(required), `ناقص من التخزين المسبق: ${required}`);
    }
    assert.ok(assets.some(asset => asset.endsWith('.woff2')), 'لا خطوط محلية');
    assert.equal(assets.some(asset => /\.ttf$/.test(asset)), false);
    // كل وحدة JS في شجرة ops يجب أن تكون مخزنة
    const opsModules = assets.filter(asset => asset.startsWith('/js/ops/'));
    assert.ok(opsModules.length >= 30, `وحدات ops المخزنة قليلة: ${opsModules.length}`);
});

test('PWA: ops/sw.js متزامن مع الأصول (لا كاش قديم أو ناقص)', () => {
    const generated = read('ops/sw.js');
    const match = generated.match(/const SHELL = (\[[\s\S]*?\]);/);
    assert.ok(match, 'SHELL غير موجود');
    assert.deepEqual(JSON.parse(match[1]), collectAssets());
    assert.match(generated, /lamsa-ops-[0-9a-f]{12}/);
    assert.match(generated, /cache\.addAll\(SHELL\)/);
    assert.match(generated, /self\.skipWaiting\(\)/);
    assert.match(generated, /caches\.delete\(key\)/);
    assert.match(generated, /isApi\(url\.pathname\)/);
});

// ------------------------------------------------------------
//  محاكاة Service Worker: تنزيل، انقطاع الشبكة، إعادة التشغيل
// ------------------------------------------------------------

class MockResponse {
    constructor(body, init = {}) {
        this.body = body;
        this.status = init.status || 200;
        this.ok = this.status >= 200 && this.status < 300;
        this.type = init.type || 'basic';
        this.headers = init.headers || {};
    }
    clone() { return new MockResponse(this.body, { status: this.status, type: this.type, headers: this.headers }); }
}

class MockCache {
    constructor() { this.entries = new Map(); }
    key(request) { return typeof request === 'string' ? request : new URL(request.url).pathname; }
    async addAll(urls) {
        for (const url of urls) {
            const response = await network(url, false);
            this.entries.set(url, response);
        }
    }
    async match(request) {
        const key = this.key(request);
        const found = this.entries.get(key);
        return found ? found.clone() : undefined;
    }
    async put(request, response) { this.entries.set(this.key(request), response); }
}

const cacheStore = new Map();
const cachesMock = {
    async open(name) {
        if (!cacheStore.has(name)) cacheStore.set(name, new MockCache());
        return cacheStore.get(name);
    },
    async keys() { return [...cacheStore.keys()]; },
    async delete(name) { return cacheStore.delete(name); }
};

let offline = false;
const fetched = [];
async function network(url) {
    if (offline) throw new TypeError('Failed to fetch (offline)');
    fetched.push(url);
    if (url.startsWith('/api/')) return new MockResponse('{"ok":true}', { headers: { 'content-type': 'application/json' } });
    const file = url === '/ops/' ? 'ops/index.html' : url.replace(/^\//, '');
    if (!existsSync(path.join(root, file)) || !readFileSync(path.join(root, file)).length) return new MockResponse('not found', { status: 404 });
    return new MockResponse(read(file), { headers: { 'content-type': 'text/html' } });
}

function loadWorker() {
    const listeners = {};
    const self = {
        location: { origin: 'https://lamsa.test' },
        addEventListener: (type, handler) => { listeners[type] = handler; },
        skipWaiting: async () => { self.__skipped = true; },
        clients: { claim: async () => { self.__claimed = true; } }
    };
    const context = vm.createContext({
        self,
        caches: cachesMock,
        fetch: url => network(typeof url === 'string' ? url : new URL(url.url).pathname),
        URL,
        Response: MockResponse,
        console
    });
    vm.runInContext(read('ops/sw.js'), context, { filename: 'ops/sw.js' });
    return { self, listeners };
}

function eventFor(request) {
    let responded = null;
    const event = {
        request,
        respondWith: promise => { responded = promise; }
    };
    return { event, response: () => responded };
}

test('PWA: التثبيت يخزّن كل الصدفة، والتحكم يعمل فوراً', async () => {
    cacheStore.clear();
    const { self, listeners } = loadWorker();
    let installPromise;
    listeners.install({ waitUntil: promise => { installPromise = promise; } });
    await installPromise;

    const cache = await cachesMock.open(self.LAMSA_CACHE_VERSION);
    assert.equal(cache.entries.size, self.LAMSA_PRECACHE.length);
    assert.ok(cache.entries.has('/ops/'));
    assert.ok(cache.entries.has('/js/ops/ui/app.js'));
    assert.equal(self.__skipped, true);
});

test('PWA: بعد إعادة تشغيل الجهاز بلا إنترنت يفتح التطبيق من الكاش', async () => {
    cacheStore.clear();
    const { self, listeners } = loadWorker();
    let installPromise;
    listeners.install({ waitUntil: promise => { installPromise = promise; } });
    await installPromise;

    offline = true;
    try {
        // فتح التطبيق: طلب تنقّل (navigation) يفشل اتصاله → الصدفة من الكاش
        const nav = eventFor({ url: 'https://lamsa.test/ops/', mode: 'navigate', method: 'GET' });
        listeners.fetch(nav.event);
        assert.ok(nav.response(), 'لم يُستجب لطلب التنقل');
        const page = await nav.response();
        assert.equal(page.status, 200);
        assert.match(page.body, /Lamsa Ops/);

        // لوحة التحكم تحتاج CSS وخطوطاً ووحدات JS — كلها من الكاش
        for (const asset of ['/ops/styles.css', '/ops/vendor/cairo/cairo.css', '/js/ops/ui/app.js', '/js/ops/domain/sales.js']) {
            const resource = eventFor({ url: `https://lamsa.test${asset}`, mode: 'no-cors', method: 'GET' });
            listeners.fetch(resource.event);
            const response = await resource.response();
            assert.equal(response.status, 200, `${asset} غير متاح أوفلاين`);
            assert.ok(response.body.length > 0);
        }
    } finally {
        offline = false;
    }
});

test('PWA: بيانات API لا تُخزَّن ولا تُخدَم من الكاش', async () => {
    cacheStore.clear();
    const { listeners } = loadWorker();
    let installPromise;
    listeners.install({ waitUntil: promise => { installPromise = promise; } });
    await installPromise;

    const api = eventFor({ url: 'https://lamsa.test/api/state', mode: 'cors', method: 'GET' });
    listeners.fetch(api.event);
    assert.equal(api.response(), null, 'تدخّل غير مسموح في طلبات API');
});

test('PWA: تفعيل إصدار جديد يحذف الكاشات القديمة', async () => {
    cacheStore.clear();
    await cachesMock.open('lamsa-ops-old');
    const { listeners } = loadWorker();
    let activatePromise;
    listeners.activate({ waitUntil: promise => { activatePromise = promise; } });
    await activatePromise;
    assert.equal(cacheStore.has('lamsa-ops-old'), false);
});

test('PWA: فشل تنزيل أي أصل يمنع تثبيت نسخة ناقصة', async () => {
    cacheStore.clear();
    const { listeners } = loadWorker();
    const broken = new Map([...cacheStore.entries()]);
    cacheStore.clear();
    const original = cachesMock.open;
    cachesMock.open = async name => {
        const cache = await original(name);
        cache.addAll = async urls => {
            for (const url of urls) {
                if (url === '/js/ops/ui/app.js') throw new TypeError('asset missing');
                cache.entries.set(url, new MockResponse('x'));
            }
        };
        return cache;
    };
    try {
        let installPromise;
        listeners.install({ waitUntil: promise => { installPromise = promise; } });
        await assert.rejects(installPromise, /asset missing/);
    } finally {
        cachesMock.open = original;
        cacheStore.clear();
        for (const [key, value] of broken) cacheStore.set(key, value);
    }
});
