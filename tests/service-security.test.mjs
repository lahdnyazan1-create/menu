import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootTenant, tenantConfig, DEVICE_KEY } from './support/tenant-fixture.mjs';
import { createLocalService } from '../platform-service/server.mjs';
import { generatePlatformKeyPair } from '../platform-service/config.mjs';
import { connectLocalService } from '../js/ops/connect/tenant-context.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLIENT = { 'x-lamsa-client': 'ops' };
const ops = [{ type: 'set', store: 'products', id: 'p1', payload: { name: 'صنف' } }];

function rawRequest(base, { method = 'GET', path: route = '/health', headers = {}, body = null } = {}) {
    const url = new URL(base);
    const transport = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
        const req = transport.request({
            hostname: url.hostname,
            port: url.port,
            path: route,
            method,
            headers,
            rejectUnauthorized: false
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                text: Buffer.concat(chunks).toString('utf8')
            }));
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

test('أمان: الأصل الخارجي مرفوض افتراضياً ولا توجد ترويسة CORS له', async () => {
    const t = await bootTenant();
    try {
        const login = await fetch(`${t.base}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-device-key': DEVICE_KEY, ...CLIENT, origin: 'https://evil.example' },
            body: JSON.stringify({ email: 'owner@example.com', password: 'owner-test-password-123' })
        });
        assert.equal(login.status, 403);
        assert.equal((await login.json()).error, 'ORIGIN_NOT_ALLOWED');
        assert.equal(login.headers.get('access-control-allow-origin'), null);

        // الطلب نفسه بدون Origin يعمل (تطبيق أصلي/سطر أوامر)
        const ok = await t.call('GET', '/api/me');
        assert.equal(ok.status, 200);
    } finally { await t.stop(); }
});

test('أمان: قائمة الأصول الصريحة وحدها تسمح بالـ CORS مع preflight صحيح', async () => {
    const origin = 'https://console.example.com';
    const t = await bootTenant({ serviceOptions: { allowedOrigins: origin } });
    try {
        const preflight = await fetch(`${t.base}/api/me`, {
            method: 'OPTIONS',
            headers: {
                origin,
                'access-control-request-method': 'GET',
                'access-control-request-headers': 'authorization,x-device-key,x-lamsa-client'
            }
        });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
        assert.match(preflight.headers.get('access-control-allow-headers'), /x-lamsa-client/);
        assert.equal(preflight.headers.get('vary'), 'origin');

        const denied = await fetch(`${t.base}/api/me`, {
            method: 'OPTIONS',
            headers: { origin: 'https://other.example.com', 'access-control-request-method': 'GET' }
        });
        assert.equal(denied.status, 403);
        assert.equal(denied.headers.get('access-control-allow-origin'), null);
    } finally { await t.stop(); }
});

test('أمان: CSRF — طلب تغيير بلا ترويسة العميل أو بجسم غير JSON يُرفض', async () => {
    const t = await bootTenant();
    try {
        const noHeader = await fetch(`${t.base}/api/commit`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-device-key': DEVICE_KEY },
            body: JSON.stringify({ idempotencyKey: 'x', ops })
        });
        assert.equal(noHeader.status, 403);
        assert.equal((await noHeader.json()).error, 'CSRF_HEADER_REQUIRED');

        const formPost = await fetch(`${t.base}/api/commit`, {
            method: 'POST',
            headers: { 'content-type': 'text/plain', 'x-device-key': DEVICE_KEY, ...CLIENT },
            body: JSON.stringify({ idempotencyKey: 'x', ops })
        });
        assert.equal(formPost.status, 415);

        const crossSite = await fetch(`${t.base}/api/commit`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-device-key': DEVICE_KEY, ...CLIENT, origin: 'https://evil.example' },
            body: JSON.stringify({ idempotencyKey: 'x', ops })
        });
        assert.equal(crossSite.status, 403);
        assert.equal(t.service.db().countStore('products'), 0);
    } finally { await t.stop(); }
});

test('أمان: فحص Host يمنع DNS rebinding', async () => {
    const t = await bootTenant();
    try {
        const spoofed = await rawRequest(t.base, { path: '/health', headers: { host: 'attacker.example' } });
        assert.equal(spoofed.status, 421);
        assert.match(spoofed.text, /HOST_NOT_ALLOWED/);

        const local = await rawRequest(t.base, { path: '/health', headers: { host: `localhost:${new URL(t.base).port}` } });
        assert.equal(local.status, 200);
    } finally { await t.stop(); }
});

test('أمان: القشرة تُقدَّم من نفس الخدمة مع CSP وترويسات صارمة', async () => {
    const t = await bootTenant();
    try {
        const page = await rawRequest(t.base, { path: '/ops/' });
        assert.equal(page.status, 200);
        assert.match(page.headers['content-type'], /text\/html/);
        assert.match(page.headers['content-security-policy'], /default-src 'self'/);
        assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
        assert.equal(page.headers['x-frame-options'], 'DENY');
        assert.equal(page.headers['x-content-type-options'], 'nosniff');
        assert.equal(page.headers['service-worker-allowed'], undefined);
        assert.match(page.text, /\/ops\/manifest\.json/);
        assert.equal(/https:\/\/fonts\.|cdnjs\.cloudflare/.test(page.text), false);

        const worker = await rawRequest(t.base, { path: '/ops/sw.js' });
        assert.equal(worker.status, 200);
        assert.match(worker.headers['content-type'], /javascript/);
        assert.equal(worker.headers['service-worker-allowed'], '/ops/');
        assert.equal(worker.headers['cache-control'], 'no-cache');

        const manifest = await rawRequest(t.base, { path: '/ops/manifest.json' });
        assert.equal(manifest.status, 200);
        assert.match(manifest.headers['content-type'], /application\/json/);

        const module = await rawRequest(t.base, { path: '/js/ops/ui/app.js' });
        assert.equal(module.status, 200);
        assert.match(module.headers['content-type'], /javascript/);

        const redirect = await rawRequest(t.base, { path: '/' });
        assert.equal(redirect.status, 302);
        assert.equal(redirect.headers.location, '/ops/');
    } finally { await t.stop(); }
});

test('أمان: لا يمكن الوصول لملفات خارج القشرة (path traversal)', async () => {
    const t = await bootTenant();
    try {
        for (const attack of [
            '/platform-service/db.mjs',
            '/js/../platform-service/db.mjs',
            '/ops/%2e%2e/platform-service/db.mjs',
            '/ops/..%2f..%2fetc%2fpasswd',
            '/js/%2e%2e%2fplatform-service%2fdb.mjs'
        ]) {
            const response = await rawRequest(t.base, { path: attack });
            assert.notEqual(response.status, 200, `تسريب محتمل عبر ${attack}`);
            assert.equal(/CREATE TABLE|password_hash/.test(response.text), false);
        }
    } finally { await t.stop(); }
});

test('أمان: رفض * كأصل مسموح ورفض الشبكة بدون TLS', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-sec-'));
    assert.throws(() => createLocalService({
        tenantId: 'test-restaurant', dataDir, deviceKey: DEVICE_KEY,
        allowedOrigins: '*', logger: { warn() {}, error() {} }
    }), /ALLOWED_ORIGINS/);

    const service = createLocalService({
        tenantId: 'test-restaurant', dataDir, deviceKey: DEVICE_KEY,
        logger: { warn() {}, error() {} }
    });
    await assert.rejects(service.listen({ port: 0, host: '0.0.0.0' }), /TLS/);
    await service.close();
    rmSync(dataDir, { recursive: true, force: true });
});

test('أمان TLS: نفس الأصل HTTPS يقدّم القشرة وواجهة API (حل Mixed Content)', async () => {
    const certDir = mkdtempSync(path.join(tmpdir(), 'lamsa-cert-'));
    const generated = spawnSync(process.execPath, [
        path.join(root, 'platform-service/make-cert.mjs'),
        '--dir', certDir, '--hosts', '127.0.0.1'
    ], { encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);

    const tls = {
        cert: readFileSync(path.join(certDir, 'cert.pem'), 'utf8'),
        key: readFileSync(path.join(certDir, 'key.pem'), 'utf8')
    };
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-tls-'));
    const keys = generatePlatformKeyPair();
    const service = createLocalService({
        tenantId: 'test-restaurant', dataDir, deviceKey: DEVICE_KEY,
        platformPublicKey: keys.publicKey, tls,
        logger: { warn() {}, error() {} }
    });
    const address = await service.listen({ port: 0, host: '127.0.0.1' });
    assert.equal(address.secure, true);
    assert.equal(address.protocol, 'https');
    const base = `https://127.0.0.1:${address.port}`;

    try {
        const health = await rawRequest(base, { path: '/health' });
        assert.equal(health.status, 200);
        assert.equal(JSON.parse(health.text).ok, true);

        const page = await rawRequest(base, { path: '/ops/' });
        assert.equal(page.status, 200);
        assert.match(page.headers['strict-transport-security'], /max-age/);
        // كل الأصول المستخدمة نسبية → لا طلبات HTTP من صفحة HTTPS
        const external = [...page.text.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map(match => match[1]);
        assert.deepEqual(external, []);

        const options = await rawRequest(base, {
            method: 'OPTIONS', path: '/api/me',
            headers: { origin: base, 'access-control-request-method': 'GET' }
        });
        assert.equal(options.status, 204);
    } finally {
        await service.close();
        rmSync(certDir, { recursive: true, force: true });
        rmSync(dataDir, { recursive: true, force: true });
    }
});

test('عميل التشغيل: تسجيل الدخول عبر connectLocalService يحمل ترويسة CSRF ويعمل', async () => {
    const t = await bootTenant();
    try {
        const connection = await connectLocalService({
            baseUrl: t.base,
            tenantId: 'test-restaurant',
            deviceKey: DEVICE_KEY,
            email: 'owner@example.com',
            password: 'owner-test-password-123'
        });
        assert.ok(connection.token);
        assert.equal(connection.user.role, 'owner');
        assert.equal(connection.context.permissions.includes('*'), true);
        const me = await connection.transport.me();
        assert.equal(me.ok, true);
        const devices = await connection.transport.devices();
        assert.equal(devices.devices.length, 1);
    } finally { await t.stop(); }
});

test('أمان: إعداد غير موقّع لا يُطبَّق حتى مع مفتاح جهاز صالح', async () => {
    const t = await bootTenant({ applyConfig: false });
    try {
        const config = tenantConfig({ tenantId: 'test-restaurant' });
        const response = await t.rawCall('POST', '/api/platform/config', { config });
        assert.equal(response.status, 403);
        assert.equal(response.body.error, 'BAD_SIGNATURE');
    } finally { await t.stop(); }
});

test('تشغيل الخدمة من سطر الأوامر يعمل على Windows (حارس isMain بمسارات النظام)', () => {
    const serverPath = path.join(root, 'platform-service', 'server.mjs');
    const source = readFileSync(serverPath, 'utf8');
    const guard = source.split('\n').find(line => line.startsWith('const isMain'));
    assert.ok(guard, 'يجب وجود حارس isMain');
    assert.match(guard, /fileURLToPath\(import\.meta\.url\)/);
    assert.doesNotMatch(guard, /\.pathname/);

    const result = spawnSync(process.execPath, [serverPath], { encoding: 'utf8' });
    assert.equal(result.status, 1, 'بدون --tenant يجب أن تنتهي الخدمة بالخطأ');
    assert.match(result.stderr, /--tenant/);
});
