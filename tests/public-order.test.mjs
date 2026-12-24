import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizePublicOrder, pricePublicOrder, createPublicOrderService,
    createPublicOrderHandler, PublicOrderError, LIVE_CATALOG_FALLBACK_UNTIL
} from '../functions/public-orders.js';

const products = [
    {
        id: 'p1', name: 'شاورما', active: true, hasSizes: false,
        prices: { 'عادي': 25.5 },
        extras: [{ name: 'جبنة', price: 3 }, { name: 'بطاطا', price: 2.5 }]
    },
    {
        id: 'p2', name: 'بيتزا', active: true, hasSizes: true,
        prices: { S: 20, M: 30, L: 40 }, extras: []
    }
];

const order = (items, extra = {}) => ({ customerName: 'أحمد', location: 'طاولة 4', items, ...extra });

test('public order: يعيد التسعير من الكتالوج ويتجاهل الأسعار المرسلة', () => {
    const normalized = normalizePublicOrder(order([
        { productId: 'p1', qty: 2, extras: ['جبنة'], total: 1 }
    ], { total: 1 }));
    const priced = pricePublicOrder(normalized, { products, settings: { vatRate: 0 }, currency: 'ILS' });
    assert.equal(priced.lines[0].unitPriceMinor, 2850);
    assert.equal(priced.lines[0].lineTotalMinor, 5700);
    assert.equal(priced.subtotalMinor, 5700);
    assert.equal(priced.totalMinor, 5700);
    assert.equal(priced.total, 57);
    assert.equal(priced.priceMismatch, true);
});

test('public order: الأحجام والإضافات غير المتاحة تُرفض', () => {
    const sized = normalizePublicOrder(order([{ productId: 'p2', qty: 1, size: 'XL' }]));
    assert.throws(
        () => pricePublicOrder(sized, { products, settings: {} }),
        error => error instanceof PublicOrderError && error.code === 'INVALID_SIZE'
    );

    const badExtra = normalizePublicOrder(order([{ productId: 'p1', qty: 1, extras: ['ذهب'] }]));
    assert.throws(
        () => pricePublicOrder(badExtra, { products, settings: {} }),
        error => error.code === 'INVALID_EXTRA'
    );

    const unknown = normalizePublicOrder(order([{ productId: 'ghost', qty: 1 }]));
    assert.throws(
        () => pricePublicOrder(unknown, { products, settings: {} }),
        error => error.code === 'UNKNOWN_PRODUCT'
    );
});

test('public order: الضريبة الحصرية تُضاف على السيرفر', () => {
    const normalized = normalizePublicOrder(order([{ productId: 'p1', qty: 1 }]));
    const priced = pricePublicOrder(normalized, {
        products,
        settings: { vatRate: 17, taxMode: 'exclusive' },
        currency: 'ILS'
    });
    assert.equal(priced.totalMinor, 2550 + 434);
    assert.equal(priced.taxMinor, 434);
    assert.equal(priced.total, 29.84);
});

test('public order: تحقق المدخلات والحدود', () => {
    assert.throws(() => normalizePublicOrder({ customerName: 'أ', location: 'x', items: [] }), /السلة فارغة/);
    assert.throws(() => normalizePublicOrder({ customerName: 'أحمد', location: 'x', items: [{ productId: 'p1', qty: 0 }] }), /كمية غير صالحة/);
    assert.throws(() => normalizePublicOrder({ customerName: '', location: 'x', items: [{ productId: 'p1', qty: 1 }] }), /اسم العميل/);
    assert.throws(() => normalizePublicOrder({ customerName: 'أحمد', location: '', items: [{ productId: 'p1', qty: 1 }] }), /الموقع/);
});

function fakeRepo({
    rate = { allowed: true },
    tenant = { active: true, currency: 'ILS' },
    catalog = { products, source: 'published', version: 3 },
    settings = { vatRate: 0, taxMode: 'inclusive' }
} = {}) {
    const orders = new Map();
    const calls = { created: 0, rate: 0 };
    return {
        orders, calls,
        async consumeRateLimit() { calls.rate += 1; return rate; },
        async getTenant() { return tenant; },
        async getSettings() { return settings; },
        async getPublishedCatalog() { return catalog; },
        async getOrder(slug, id) { return orders.get(id) || null; },
        async createOrderIfAbsent(slug, id, record) {
            if (orders.has(id)) return { created: false, order: orders.get(id) };
            calls.created += 1;
            const stored = { ...record, createdAt: 'SERVER_TS' };
            orders.set(id, stored);
            return { created: true, order: stored };
        }
    };
}

const silent = { info() {}, error() {}, warn() {} };

test('public order: idempotency — نفس المفتاح لا يُنشئ طلبين', async () => {
    const repo = fakeRepo();
    const service = createPublicOrderService({ repo, logger: silent });
    const body = {
        idempotencyKey: 'idem-key-0001',
        order: order([{ productId: 'p1', qty: 2 }])
    };
    const first = await service.submit({ slug: 'demo-restaurant', body, ip: '1.2.3.4' });
    assert.equal(first.duplicate, false);
    assert.equal(first.order.total, 51);
    const second = await service.submit({ slug: 'demo-restaurant', body, ip: '1.2.3.4' });
    assert.equal(second.duplicate, true);
    assert.equal(second.orderId, first.orderId);
    assert.equal(repo.calls.created, 1);
    assert.equal(repo.orders.size, 1);
});

test('public order: المطعم المتوقف والحد الأقصى للطلبات', async () => {
    const stopped = createPublicOrderService({
        repo: fakeRepo({ tenant: { active: false } }),
        logger: silent
    });
    await assert.rejects(
        () => stopped.submit({ slug: 'demo-restaurant', body: { idempotencyKey: 'idem-key-0002', order: order([{ productId: 'p1', qty: 1 }]) } }),
        error => error.code === 'TENANT_INACTIVE' && error.status === 409
    );

    const limited = createPublicOrderService({
        repo: fakeRepo({ rate: { allowed: false } }),
        logger: silent
    });
    await assert.rejects(
        () => limited.submit({ slug: 'demo-restaurant', body: { idempotencyKey: 'idem-key-0003', order: order([{ productId: 'p1', qty: 1 }]) } }),
        error => error.code === 'RATE_LIMITED' && error.status === 429
    );
});

test('public order: غلاف HTTP يرجع الإجمالي المحسوب لا إجمالي العميل', async () => {
    const repo = fakeRepo();
    const service = createPublicOrderService({ repo, logger: silent });
    const handler = createPublicOrderHandler({ service, logger: silent });
    const sent = [];
    const res = {
        status(code) { this.code = code; return this; },
        json(payload) { sent.push({ code: this.code, payload }); return this; }
    };
    await handler({
        method: 'POST',
        query: { slug: 'demo-restaurant' },
        headers: { 'content-length': '300' },
        body: {
            idempotencyKey: 'idem-key-0004',
            order: order([{ productId: 'p1', qty: 2 }], { total: 0 })
        },
        ip: '9.9.9.9'
    }, res);
    assert.equal(sent[0].code, 201);
    assert.equal(sent[0].payload.total, 51);
    assert.equal(sent[0].payload.totalMinor, 5100);
    assert.equal(sent[0].payload.duplicate, false);
});


test('public catalog: مفقود/غير منشور/قديم/موقوف لا يتحول بصمت إلى الحي', async () => {
    const submit = (catalog, settings = { vatRate: 0 }, now = () => new Date()) => createPublicOrderService({
        repo: fakeRepo({ catalog, settings }), now, logger: silent
    }).submit({
        slug: 'demo-restaurant',
        body: { idempotencyKey: 'catalog-key-0001', order: order([{ productId: 'p1', qty: 1 }]) }
    });

    await assert.rejects(() => submit(null), error => error.code === 'MENU_UNAVAILABLE');
    await assert.rejects(() => submit({ products, source: 'published', status: 'draft' }), error => error.code === 'CATALOG_NOT_PUBLISHED');
    await assert.rejects(() => submit({ products, source: 'published', stale: true }), error => error.code === 'CATALOG_STALE');
    await assert.rejects(() => submit({ products, source: 'published', active: false }), error => error.code === 'CATALOG_INACTIVE');
    await assert.rejects(
        () => submit({ products: [{ ...products[0], active: false }], source: 'published' }),
        error => error.code === 'PRODUCT_UNAVAILABLE'
    );
});

test('public catalog: البديل الحي مؤقت ومُسجَّل، وبعد السقف يلزم تفعيل صريح', async () => {
    const live = { products, source: 'live_fallback', version: null };
    const before = await createPublicOrderService({
        repo: fakeRepo({ catalog: live }), logger: silent
    }).submit({
        slug: 'demo-restaurant',
        body: { idempotencyKey: 'catalog-live-0001', order: order([{ productId: 'p1', qty: 1 }]) }
    });
    assert.equal(before.order.catalogSource, 'live_fallback');
    assert.equal(before.order.catalogVersion, null);

    const future = () => new Date(LIVE_CATALOG_FALLBACK_UNTIL + 1000);
    await assert.rejects(
        () => createPublicOrderService({
            repo: fakeRepo({ catalog: live }), now: future, logger: silent
        }).submit({
            slug: 'demo-restaurant',
            body: { idempotencyKey: 'catalog-live-0002', order: order([{ productId: 'p1', qty: 1 }]) }
        }),
        error => error.code === 'CATALOG_NOT_PUBLISHED'
    );

    const explicit = await createPublicOrderService({
        repo: fakeRepo({ catalog: live, settings: { vatRate: 0, publicMenu: { allowLiveCatalogFallback: true } } }),
        now: future,
        logger: silent
    }).submit({
        slug: 'demo-restaurant',
        body: { idempotencyKey: 'catalog-live-0003', order: order([{ productId: 'p1', qty: 1 }]) }
    });
    assert.equal(explicit.order.catalogSource, 'live_fallback');

    const published = await createPublicOrderService({
        repo: fakeRepo({ catalog: { products, source: 'published', version: 7 } }), logger: silent
    }).submit({
        slug: 'demo-restaurant',
        body: { idempotencyKey: 'catalog-live-0004', order: order([{ productId: 'p1', qty: 1 }]) }
    });
    assert.equal(published.order.catalogSource, 'published');
    assert.equal(published.order.catalogVersion, 7);
});
