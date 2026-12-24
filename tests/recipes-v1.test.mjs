import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

async function seed(t) {
    const ops = [
        { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
        { type: 'set', store: 'items', id: 'i1', payload: { name: 'لحم', unit: 'kg', unitCost: 400, active: true } },
        { type: 'set', store: 'items', id: 'i2', payload: { name: 'خبز', unit: 'piece', unitCost: 100, active: true } },
        { type: 'set', store: 'products', id: 'p1', payload: { name: 'شاورما', prices: { 'عادي': 20 }, active: true } },
        { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 } }
    ];
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'recipe-seed-all', ops })).status, 200);
    const receipt = await t.call('POST', '/api/v1/inventory/receipts', {
        idempotencyKey: 'recipe-receipt-0001', branchId: 'b1',
        lines: [{ itemId: 'i1', qty: 10, unitCost: 500 }, { itemId: 'i2', qty: 100, unitCost: 100 }]
    });
    assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
}

async function save(t, productId = 'p1', body = {}, token = 'recipe-save-token-1') {
    return t.call('PUT', `/api/v1/recipes/${productId}`, {
        idempotencyKey: token,
        lines: [{ itemId: 'i1', qty: 0.2, wastePct: 10 }],
        targetMarginPct: 65,
        ...body
    });
}

test('recipes v1: حفظ وصفة بتكلفة من مستوى الفرع + snapshot', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const saved = await save(t);
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        assert.equal(saved.body.recipe.cost.materialPerPortion, 110, '0.2 * 500 * 1.10');
        assert.equal(saved.body.recipe.cost.totalCostPerPortion, 110);
        assert.equal(saved.body.recipe.productName, 'شاورما');
        assert.ok(saved.body.recipe.suggestion.suggestedPrice > 0);
        assert.equal(saved.body.costSnapshot.totalCostPerPortion, 110);

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.ok(state.body.docs.some(doc => doc.store === 'recipes' && doc.id === 'p1' && doc.data.costSnapshot));
        assert.equal(state.body.docs.find(doc => doc.store === 'products' && doc.id === 'p1').data.hasRecipe, true);
    } finally { await t.stop(); }
});

test('recipes v1: تعديل سعر المادة لا يغيّر snapshot لكن التكلفة الحية تتغير', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        await save(t, 'p1', { lines: [{ itemId: 'i1', qty: 0.2 }] }, 'recipe-save-0101');
        const before = await t.call('GET', '/api/v1/recipes/p1?branchId=b1');
        assert.equal(before.body.recipe.cost.materialPerPortion, 100);
        assert.equal(before.body.recipe.snapshot.totalCostPerPortion, 100);

        const receipt = await t.call('POST', '/api/v1/inventory/receipts', {
            idempotencyKey: 'recipe-receipt-0101', branchId: 'b1',
            lines: [{ itemId: 'i1', qty: 10, unitCost: 700 }]
        });
        assert.equal(receipt.status, 200);
        const after = await t.call('GET', '/api/v1/recipes/p1?branchId=b1');
        assert.equal(after.body.recipe.cost.materialPerPortion, 120, '0.2 * 600 متوسط جديد');
        assert.equal(after.body.recipe.snapshot.totalCostPerPortion, 100, 'snapshot تاريخي لا يتغير');
    } finally { await t.stop(); }
});

test('recipes v1: البيع يستخدم الوصفة الخادمية ويخصم المخزون', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        assert.equal((await save(t, 'p1', { lines: [{ itemId: 'i1', qty: 0.2 }] }, 'recipe-save-0201')).status, 200);
        const sale = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'recipe-sale-0201', branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }], payments: [{ method: 'cash', amount: 2000 }]
        });
        assert.equal(sale.status, 200, JSON.stringify(sale.body));
        const balances = await t.call('GET', '/api/v1/inventory/balances?branchId=b1');
        assert.equal(balances.body.rows.find(row => row.itemId === 'i1').qty, 9.8);
    } finally { await t.stop(); }
});

test('recipes v1: replay idempotent وتعارض المفتاح', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await save(t, 'p1', {}, 'recipe-save-0301');
        assert.equal(first.status, 200);
        const replay = await save(t, 'p1', {}, 'recipe-save-0301');
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        const conflict = await save(t, 'p1', { lines: [{ itemId: 'i1', qty: 9 }] }, 'recipe-save-0301');
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
    } finally { await t.stop(); }
});

test('recipes v1: رفض المراجع والمدخلات والصلاحيات', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const unknown = await save(t, 'p1', { lines: [{ itemId: 'ghost', qty: 1 }] }, 'recipe-bad-0001');
        assert.equal(unknown.status, 400);
        assert.equal(unknown.body.error, 'UNKNOWN_ITEM');
        const duplicate = await save(t, 'p1', { lines: [{ itemId: 'i1', qty: 1 }, { itemId: 'i1', qty: 2 }] }, 'recipe-bad-0002');
        assert.equal(duplicate.status, 400);
        assert.equal(duplicate.body.error, 'DUPLICATE_ITEM');
        const badQty = await save(t, 'p1', { lines: [{ itemId: 'i1', qty: 0 }] }, 'recipe-bad-0003');
        assert.equal(badQty.status, 400);
        assert.equal(badQty.body.error, 'INVALID_QTY');
        const badProduct = await save(t, 'ghost', {}, 'recipe-bad-0004');
        assert.equal(badProduct.status, 404);
        assert.equal((await t.call('GET', '/api/v1/recipes/ghost')).status, 404);

        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-recipe@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-recipe@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/recipes')).status, 403);
        assert.equal((await save(t, 'p1', {}, 'recipe-bad-0005')).status, 403);
    } finally { await t.stop(); }
});
