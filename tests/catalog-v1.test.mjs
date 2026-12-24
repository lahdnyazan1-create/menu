import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

async function createCategory(t, name = 'ساندويتش', token = 'cat-create-0001') {
    return t.call('POST', '/api/v1/categories', { idempotencyKey: token, name, order: 1 });
}

test('catalog v1: CRUD تصنيفات وأصناف محلياً مع idempotency', async () => {
    const t = await bootTenant();
    try {
        const categoryResponse = await createCategory(t);
        assert.equal(categoryResponse.status, 200, JSON.stringify(categoryResponse.body));
        const category = categoryResponse.body.category;
        assert.equal(category.name, 'ساندويتش');
        assert.match(category.id, /^cat_/);
        assert.equal((await createCategory(t)).body.duplicate, true);

        const productResponse = await t.call('POST', '/api/v1/products', {
            idempotencyKey: 'prd-create-0001',
            name: 'شاورما', cat: category.id, prices: { 'عادي': 20 },
            desc: 'طازج', img: 'https://example.com/x.jpg', order: 1
        });
        assert.equal(productResponse.status, 200, JSON.stringify(productResponse.body));
        const product = productResponse.body.product;
        assert.match(product.id, /^prd_/);
        assert.equal(product.cat, category.id);
        assert.equal(product.categoryId, category.id);

        const list = await t.call('GET', '/api/v1/products?categoryId=' + category.id);
        assert.equal(list.status, 200);
        assert.equal(list.body.total, 1);
        assert.equal(list.body.rows[0].name, 'شاورما');

        const updated = await t.call('PATCH', `/api/v1/products/${product.id}`, {
            idempotencyKey: 'prd-update-0001', prices: { 'عادي': 25 }, active: false
        });
        assert.equal(updated.status, 200, JSON.stringify(updated.body));
        assert.equal(updated.body.product.prices['عادي'], 25);
        assert.equal(updated.body.product.active, false);
        assert.equal(updated.body.product.name, 'شاورما');

        const fetched = await t.call('GET', `/api/v1/products/${product.id}`);
        assert.equal(fetched.body.product.prices['عادي'], 25);

        const blockedDelete = await t.call('DELETE', `/api/v1/categories/${category.id}?idempotencyKey=cat-delete-0001`);
        assert.equal(blockedDelete.status, 409);
        assert.equal(blockedDelete.body.error, 'CATEGORY_NOT_EMPTY');

        const deletedProduct = await t.call('DELETE', `/api/v1/products/${product.id}?idempotencyKey=prd-delete-0001`);
        assert.equal(deletedProduct.status, 200);
        const deletedCategory = await t.call('DELETE', `/api/v1/categories/${category.id}?idempotencyKey=cat-delete-0002`);
        assert.equal(deletedCategory.status, 200);
        assert.equal((await t.call('GET', '/api/v1/products')).body.total, 0);
        assert.equal((await t.call('GET', '/api/v1/categories')).body.total, 0);
    } finally { await t.stop(); }
});

test('catalog v1: الحفظ يظهر في الحالة والبيع يستخدم السعر الجديد', async () => {
    const t = await bootTenant();
    try {
        assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'catalog-branch', ops: [
            { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
            { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 } }
        ] })).status, 200);
        const category = (await createCategory(t)).body.category;
        const product = (await t.call('POST', '/api/v1/products', {
            idempotencyKey: 'prd-sale-0001', name: 'طبق', cat: category.id, prices: { 'عادي': 15 }
        })).body.product;
        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.ok(state.body.docs.some(doc => doc.store === 'products' && doc.id === product.id));
        const sale = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'catalog-sale-0001', branchId: 'b1',
            lines: [{ productId: product.id, qty: 2 }], payments: [{ method: 'cash', amount: 3000 }]
        });
        assert.equal(sale.status, 200, JSON.stringify(sale.body));
        assert.equal(sale.body.sale.total, 3000);
    } finally { await t.stop(); }
});

test('catalog v1: رفض المدخلات والصلاحيات والتعارض', async () => {
    const t = await bootTenant();
    try {
        const category = (await createCategory(t)).body.category;
        assert.equal((await t.call('POST', '/api/v1/products', { idempotencyKey: 'prd-bad-0001', name: 'x', cat: 'ghost', prices: { 'عادي': 1 } })).body.error, 'UNKNOWN_CATEGORY');
        assert.equal((await t.call('POST', '/api/v1/products', { idempotencyKey: 'prd-bad-0002', name: 'x', prices: {} })).body.error, 'INVALID_PRICES');
        assert.equal((await t.call('POST', '/api/v1/products', { idempotencyKey: 'prd-bad-0003', name: 'x', cat: category.id, prices: { 'عادي': -1 } })).body.error, 'INVALID_PRICES');
        assert.equal((await t.call('PATCH', '/api/v1/categories/ghost', { idempotencyKey: 'cat-bad-0001', name: 'x' })).status, 404);
        const conflict = await t.call('POST', '/api/v1/categories', { idempotencyKey: 'cat-create-0001', name: 'اسم آخر' });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
        assert.equal((await t.call('POST', '/api/v1/categories', { name: 'بلا مفتاح' })).status, 400);

        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-catalog@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-catalog@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/products')).status, 403);
        assert.equal((await createCategory(t, 'x', 'cat-cashier-0001')).status, 403);
    } finally { await t.stop(); }
});

test('catalog v1: مسار /api/commit القديم مُعطّل في الإنتاج', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyCommit: false } });
    try {
        const legacy = await t.call('POST', '/api/commit', {
            idempotencyKey: 'legacy-1',
            ops: [{ type: 'set', store: 'categories', id: 'c1', payload: { name: 'قديم' } }]
        });
        assert.equal(legacy.status, 410);
        assert.equal(legacy.body.error, 'LEGACY_COMMIT_REMOVED');
        const made = await t.call('POST', '/api/v1/categories', {
            name: 'جديد', active: true, idempotencyKey: 'catalog-after-legacy'
        });
        assert.equal(made.status, 200);
    } finally { await t.stop(); }
});
