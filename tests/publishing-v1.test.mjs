import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { bootTenant } from './support/tenant-fixture.mjs';
import { canonicalJson, catalogHash, buildPublicCatalog } from '../platform-service/sync/publishing-agent.mjs';

const SECRET = 'publish-secret-0123456789';

async function fakeCloud(handler = null) {
    const requests = [];
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : {};
        requests.push({ headers: req.headers, body });
        if (handler) return handler({ req, res, body, requests });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, id: `menu_${body.version}`, version: body.version }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { server, requests, url: `http://127.0.0.1:${server.address().port}/publish` };
}

async function seed(t) {
    const ops = [
        { type: 'set', store: 'tenant', id: 'ops', payload: { id: 'test-restaurant', name: 'مطعم الاختبار', phone: '0599', address: 'رام الله' } },
        { type: 'set', store: 'categories', id: 'c1', payload: { name: 'ساندويتش', active: true, sort: 1 } },
        { type: 'set', store: 'categories', id: 'c2', payload: { name: 'مخفي', active: false } },
        { type: 'set', store: 'items', id: 'i1', payload: { name: 'لحم', unitCost: 50000, active: true } },
        { type: 'set', store: 'products', id: 'p1', payload: {
            name: 'شاورما', prices: { 'عادي': 20 }, price: 20, categoryId: 'c1', description: 'طازج',
            active: true, cost: 999, hasRecipe: true, recipeCost: 700, stock: 5, unitCost: 12345
        } },
        { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 17, taxMode: 'inclusive' } }
    ];
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'publishing-seed', ops })).status, 200);
}

test('publishing v1: الكتالوج العام لا يسرّب التكلفة/المخزون/PII', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const preview = await t.call('GET', '/api/v1/publishing/preview');
        assert.equal(preview.status, 200);
        assert.equal(preview.body.catalog.products.length, 1);
        const product = preview.body.catalog.products[0];
        assert.equal(product.name, 'شاورما');
        assert.equal(product.cost, undefined);
        assert.equal(product.hasRecipe, undefined);
        assert.equal(product.recipeCost, undefined);
        assert.equal(product.stock, undefined);
        assert.equal(product.unitCost, undefined);
        assert.equal(product.id, 'p1');
        assert.equal(preview.body.catalog.categories.length, 1, 'المخفي لا يُنشر');
        assert.equal(preview.body.catalog.tenant.name, 'مطعم الاختبار');
        assert.equal(preview.body.hash, catalogHash(preview.body.catalog));
        const again = await t.call('GET', '/api/v1/publishing/preview');
        assert.equal(again.body.hash, preview.body.hash, 'بصمة مستقرة');
    } finally { await t.stop(); }
});

test('publishing v1: Agent يوقّع HMAC ولا يكرر النشر بنفس البصمة', async () => {
    const cloud = await fakeCloud();
    process.env.LAMSA_PUBLISH_URL = cloud.url;
    process.env.LAMSA_PUBLISH_SECRET = SECRET;
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await t.call('POST', '/api/v1/publishing/menu', {});
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.equal(first.body.unchanged, false);
        assert.equal(first.body.version, 1);
        assert.equal(cloud.requests.length, 1);
        const sent = cloud.requests[0];
        const expected = crypto.createHmac('sha256', SECRET).update(canonicalJson(sent.body)).digest('hex');
        assert.equal(sent.headers['x-lamsa-signature'], `sha256=${expected}`);
        assert.equal(sent.headers['x-lamsa-tenant'], 'test-restaurant');
        assert.match(sent.headers['x-lamsa-idempotency-key'], /^publish:test-restaurant:[a-f0-9]{64}$/);

        const second = await t.call('POST', '/api/v1/publishing/menu', {});
        assert.equal(second.body.unchanged, true);
        assert.equal(cloud.requests.length, 1, 'لا طلب مكرر');

        const forced = await t.call('POST', '/api/v1/publishing/menu', { force: true });
        assert.equal(forced.status, 200);
        assert.equal(forced.body.version, 2);
        assert.equal(cloud.requests.length, 2);

        const status = await t.call('GET', '/api/v1/publishing/status');
        assert.equal(status.body.last.ok, true);
        assert.equal(status.body.last.version, 2);
        assert.equal(status.body.last.products, 1);
    } finally {
        await t.stop();
        cloud.server.close();
        delete process.env.LAMSA_PUBLISH_URL;
        delete process.env.LAMSA_PUBLISH_SECRET;
    }
});

test('publishing v1: فشل السحابة يُسجل ولا يُعلن نجاحاً', async () => {
    const cloud = await fakeCloud(({ res }) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'DOWN' }));
    });
    process.env.LAMSA_PUBLISH_URL = cloud.url;
    process.env.LAMSA_PUBLISH_SECRET = SECRET;
    const t = await bootTenant();
    try {
        await seed(t);
        const failed = await t.call('POST', '/api/v1/publishing/menu', {});
        assert.equal(failed.status, 502);
        assert.equal(cloud.requests.length, 3, 'ثلاث محاولات');
        const status = await t.call('GET', '/api/v1/publishing/status');
        assert.equal(status.body.last.ok, false);
    } finally {
        await t.stop();
        cloud.server.close();
        delete process.env.LAMSA_PUBLISH_URL;
        delete process.env.LAMSA_PUBLISH_SECRET;
    }
});

test('publishing v1: بلا إعداد ← 503، والكاشير ممنوع', async () => {
    delete process.env.LAMSA_PUBLISH_URL;
    delete process.env.LAMSA_PUBLISH_SECRET;
    const t = await bootTenant();
    try {
        await seed(t);
        const missing = await t.call('POST', '/api/v1/publishing/menu', {});
        assert.equal(missing.status, 503);
        assert.equal(missing.body.error, 'PUBLISH_NOT_CONFIGURED');
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-pub@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-pub@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/publishing/preview')).status, 403);
        assert.equal((await t.call('POST', '/api/v1/publishing/menu', {})).status, 403);
    } finally { await t.stop(); }
});

test('publishing v1: بناء الكتالوج نقي ويستبعد غير النشط', () => {
    const catalog = buildPublicCatalog({
        tenant: { name: 'x' },
        categories: [{ id: 'c1', name: 'a' }, { id: 'c2', name: 'b', active: false }],
        products: [{ id: 'p1', name: 'a', active: true, cost: 1 }, { id: 'p2', name: 'b', active: false }],
        settings: { currency: 'ILS' }
    });
    assert.equal(catalog.products.length, 1);
    assert.equal(catalog.categories.length, 1);
    assert.equal(catalog.products[0].cost, undefined);
});

test('publishing v1: سجل الإصدارات والتراجع إلى إصدار منشور سابق', async () => {
    const cloud = await fakeCloud();
    process.env.LAMSA_PUBLISH_URL = cloud.url;
    process.env.LAMSA_PUBLISH_SECRET = SECRET;
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await t.call('POST', '/api/v1/publishing/menu', {});
        assert.equal(first.status, 200);
        const history1 = await t.call('GET', '/api/v1/publishing/history');
        assert.equal(history1.body.history.length, 1);
        assert.equal(history1.body.history[0].version, 1);
        const originalHash = history1.body.history[0].hash;

        const product = (await t.call('GET', '/api/v1/products')).body.rows[0];
        const changed = await t.call('PATCH', `/api/v1/products/${product.id}`, {
            idempotencyKey: 'publishing-price-change', prices: { 'عادي': 25 }
        });
        assert.equal(changed.status, 200);
        const second = await t.call('POST', '/api/v1/publishing/menu', {});
        assert.equal(second.status, 200);
        assert.equal(second.body.version, 2);
        assert.notEqual(second.body.hash, originalHash);

        const rollback = await t.call('POST', '/api/v1/publishing/rollback', { version: 1 });
        assert.equal(rollback.status, 200, JSON.stringify(rollback.body));
        assert.equal(rollback.body.version, 3);
        assert.equal(rollback.body.hash, originalHash);
        assert.equal(rollback.body.rolledBackFrom, 1);
        assert.equal(cloud.requests.length, 3);
        assert.equal(cloud.requests[2].body.catalog.products[0].prices['عادي'], 20);

        const history = await t.call('GET', '/api/v1/publishing/history');
        assert.equal(history.body.history.length, 3);
        assert.equal(history.body.history[0].version, 3);

        const missing = await t.call('POST', '/api/v1/publishing/rollback', { version: 99 });
        assert.equal(missing.status, 404);
        assert.equal(missing.body.error, 'PUBLISH_VERSION_NOT_FOUND');
    } finally {
        await t.stop();
        cloud.server.close();
        delete process.env.LAMSA_PUBLISH_URL;
        delete process.env.LAMSA_PUBLISH_SECRET;
    }
});

test('publishing v1: النشر عبر الصادر المتين يعمل ويُستأنف', async () => {
    const cloud = await fakeCloud();
    process.env.LAMSA_PUBLISH_URL = cloud.url;
    process.env.LAMSA_PUBLISH_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartOutbox: false, autoStartDelivery: false } });
    try {
        await seed(t);
        const queued = await t.call('POST', '/api/v1/publishing/menu', { queue: true, idempotencyKey: 'publish-queue-1' });
        assert.equal(queued.status, 202, JSON.stringify(queued.body));
        assert.equal(queued.body.job.type, 'menu.publish');
        const drained = await t.call('POST', '/api/v1/outbox/drain', {});
        assert.equal(drained.status, 200);
        assert.equal(drained.body.results[0].ok, true, JSON.stringify(drained.body.results[0]));
        assert.equal(drained.body.results[0].job.status, 'done');
        assert.equal(cloud.requests.length, 1);
        const history = await t.call('GET', '/api/v1/publishing/history');
        assert.equal(history.body.history.length, 1);
    } finally {
        await t.stop();
        cloud.server.close();
        delete process.env.LAMSA_PUBLISH_URL;
        delete process.env.LAMSA_PUBLISH_SECRET;
    }
});
