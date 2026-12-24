import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

async function seed(t) {
    const calls = [
        ['inv-seed-branches', [
            { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
            { type: 'set', store: 'branches', id: 'b2', payload: { name: 'الثاني' } }
        ]],
        ['inv-seed-items', [
            { type: 'set', store: 'items', id: 'i1', payload: { name: 'لحم', unit: 'kg', unitCost: 400, reorderPoint: 3, parLevel: 10, active: true } },
            { type: 'set', store: 'items', id: 'i2', payload: { name: 'خبز', unit: 'piece', unitCost: 100, reorderPoint: 5, active: true } }
        ]],
        ['inv-seed-settings', set('settings', 'ops', { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 })]
    ];
    for (const [key, ops] of calls) assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: key, ops })).status, 200);
}

const receipt = (t, token, lines, extra = {}) =>
    t.call('POST', '/api/v1/inventory/receipts', { idempotencyKey: token, branchId: 'b1', lines, ...extra });

test('inventory v1: الأرصدة تبدأ صفراً ثم الاستلام يحسب متوسط التكلفة ويثبت مستندات السيرفر', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const empty = await t.call('GET', '/api/v1/inventory/balances?branchId=b1');
        assert.equal(empty.status, 200);
        assert.equal(empty.body.rows.find(row => row.itemId === 'i1').qty, 0);
        assert.equal(empty.body.rows.find(row => row.itemId === 'i1').status, 'out');

        const first = await receipt(t, 'inv-receipt-0001', [{ itemId: 'i1', qty: 10, unitCost: 500 }]);
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.equal(first.body.balances.rows.find(row => row.itemId === 'i1').qty, 10);
        assert.equal(first.body.balances.rows.find(row => row.itemId === 'i1').avgCost, 500);

        const second = await receipt(t, 'inv-receipt-0002', [{ itemId: 'i1', qty: 10, unitCost: 700 }]);
        assert.equal(second.status, 200);
        const row = second.body.balances.rows.find(item => item.itemId === 'i1');
        assert.equal(row.qty, 20);
        assert.equal(row.avgCost, 600, '(10*500 + 10*700)/20');

        const replay = await receipt(t, 'inv-receipt-0001', [{ itemId: 'i1', qty: 10, unitCost: 500 }]);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.balances.rows.find(item => item.itemId === 'i1').qty, 20, 'replay لا يضاعف');

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.ok(state.body.docs.some(doc => doc.store === 'levels' && doc.id === 'b1::i1' && doc.data.qty === 20));
        assert.ok(state.body.docs.some(doc => doc.store === 'stockMoves' && doc.data.type === 'receipt' && doc.data.qty === 10));
    } finally { await t.stop(); }
});

test('inventory v1: التالف لا يتجاوز المتاح ولا يكتب جزئياً', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        await receipt(t, 'inv-receipt-0101', [{ itemId: 'i1', qty: 5, unitCost: 400 }]);
        const ok = await t.call('POST', '/api/v1/inventory/waste', { idempotencyKey: 'inv-waste-0101', branchId: 'b1', itemId: 'i1', qty: 2, reason: 'تلف' });
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        assert.equal(ok.body.balances.rows.find(item => item.itemId === 'i1').qty, 3);

        const over = await t.call('POST', '/api/v1/inventory/waste', { idempotencyKey: 'inv-waste-0102', branchId: 'b1', itemId: 'i1', qty: 99, reason: 'خطأ' });
        assert.equal(over.status, 400);
        assert.equal((await t.call('GET', '/api/v1/inventory/balances?branchId=b1')).body.rows.find(item => item.itemId === 'i1').qty, 3);

        const unknown = await t.call('POST', '/api/v1/inventory/waste', { idempotencyKey: 'inv-waste-0103', branchId: 'b1', itemId: 'ghost', qty: 1 });
        assert.equal(unknown.status, 400);
        assert.equal(unknown.body.error, 'UNKNOWN_ITEM');
    } finally { await t.stop(); }
});

test('inventory v1: الجرد يسوّي الفرق ويقيّد قيداً متوازناً', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        await receipt(t, 'inv-receipt-0201', [{ itemId: 'i2', qty: 20, unitCost: 100 }]);
        const counted = await t.call('POST', '/api/v1/inventory/count', {
            idempotencyKey: 'inv-count-0201', branchId: 'b1',
            counts: [{ itemId: 'i2', countedQty: 17 }], note: 'جرد أسبوعي'
        });
        assert.equal(counted.status, 200, JSON.stringify(counted.body));
        const row = counted.body.balances.rows.find(item => item.itemId === 'i2');
        assert.equal(row.qty, 17);
        assert.equal(row.value, 1700);

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        const journals = state.body.docs.filter(doc => doc.store === 'journals' && !doc.deleted).map(doc => doc.data);
        const countJournal = journals.find(journal => journal.refType === 'count');
        assert.ok(countJournal, 'قيد الجرد مطلوب');
        const balance = countJournal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
        assert.equal(balance, 0);
    } finally { await t.stop(); }
});

test('inventory v1: التحويل بين الفروع ينقل الكمية والتكلفة ويرفض النقص', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        await receipt(t, 'inv-receipt-0301', [{ itemId: 'i1', qty: 10, unitCost: 500 }]);
        const moved = await t.call('POST', '/api/v1/inventory/transfers', {
            idempotencyKey: 'inv-transfer-0301', fromBranchId: 'b1', toBranchId: 'b2',
            lines: [{ itemId: 'i1', qty: 4 }]
        });
        assert.equal(moved.status, 200, JSON.stringify(moved.body));
        const source = await t.call('GET', '/api/v1/inventory/balances?branchId=b1');
        const target = await t.call('GET', '/api/v1/inventory/balances?branchId=b2');
        assert.equal(source.body.rows.find(item => item.itemId === 'i1').qty, 6);
        assert.equal(target.body.rows.find(item => item.itemId === 'i1').qty, 4);
        assert.equal(target.body.rows.find(item => item.itemId === 'i1').avgCost, 500);

        const over = await t.call('POST', '/api/v1/inventory/transfers', {
            idempotencyKey: 'inv-transfer-0302', fromBranchId: 'b1', toBranchId: 'b2',
            lines: [{ itemId: 'i1', qty: 99 }]
        });
        assert.equal(over.status, 400);
        assert.equal((await t.call('GET', '/api/v1/inventory/balances?branchId=b1')).body.rows.find(item => item.itemId === 'i1').qty, 6);
    } finally { await t.stop(); }
});

test('inventory v1: إضافة صنف برصيد افتتاحي وقيد مقابل، ومنع التكرار', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await t.call('POST', '/api/v1/inventory/items', {
            idempotencyKey: 'inv-item-0401', name: 'جبن', unit: 'kg', unitCost: 300,
            branchId: 'b1', openingQty: 3
        });
        assert.equal(created.status, 200, JSON.stringify(created.body));
        assert.ok(created.body.item?.id);
        const row = created.body.balances.rows.find(item => item.itemId === created.body.item.id);
        assert.equal(row.qty, 3);
        assert.equal(row.value, 900);

        const replay = await t.call('POST', '/api/v1/inventory/items', {
            idempotencyKey: 'inv-item-0401', name: 'جبن', unit: 'kg', unitCost: 300,
            branchId: 'b1', openingQty: 3
        });
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.balances.rows.find(item => item.itemId === created.body.item.id).qty, 3);

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        const opening = state.body.docs.find(doc => doc.store === 'journals' && doc.data.refType === 'opening');
        assert.ok(opening, 'قيد الرصيد الافتتاحي مطلوب');
        assert.equal(opening.data.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0), 0);
    } finally { await t.stop(); }
});

test('inventory v1: البيع يخصم المخزون ويثبت الحركة والمستوى', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        await receipt(t, 'inv-receipt-0501', [{ itemId: 'i1', qty: 10, unitCost: 500 }]);
        await t.call('POST', '/api/commit', { idempotencyKey: 'inv-seed-product', ops: set('products', 'p1', { name: 'شاورما', prices: { 'عادي': 10 }, active: true }) });
        await t.call('POST', '/api/commit', { idempotencyKey: 'inv-seed-recipe', ops: set('recipes', 'p1', { productId: 'p1', lines: [{ itemId: 'i1', qty: 2 }] }) });
        const sold = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'inv-sale-0501', branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }], payments: [{ method: 'cash', amount: 1000 }]
        });
        assert.equal(sold.status, 200, JSON.stringify(sold.body));
        const balance = await t.call('GET', '/api/v1/inventory/balances?branchId=b1');
        assert.equal(balance.body.rows.find(item => item.itemId === 'i1').qty, 8);
        const moves = await t.call('GET', '/api/v1/inventory/movements?branchId=b1&itemId=i1');
        assert.ok(moves.body.rows.some(move => move.type === 'sale' && move.qty === -2));
    } finally { await t.stop(); }
});

test('inventory v1: الصلاحيات والمدخلات والصفحات', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-inv@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-inv@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/inventory/balances?branchId=b1')).status, 403);
        assert.equal((await receipt(t, 'inv-cashier-0001', [{ itemId: 'i1', qty: 1, unitCost: 100 }])).status, 403);
    } finally { await t.stop(); }

    const owner = await bootTenant();
    try {
        await seed(owner);
        const noToken = await owner.call('POST', '/api/v1/inventory/receipts', { branchId: 'b1', lines: [{ itemId: 'i1', qty: 1, unitCost: 1 }] });
        assert.equal(noToken.status, 400);
        assert.equal(noToken.body.error, 'IDEMPOTENCY_KEY_REQUIRED');
        const badQty = await receipt(owner, 'inv-bad-0001', [{ itemId: 'i1', qty: 0, unitCost: 100 }]);
        assert.equal(badQty.status, 400);
        assert.equal(badQty.body.error, 'INVALID_QTY');
        const duplicateLine = await receipt(owner, 'inv-bad-0002', [{ itemId: 'i1', qty: 1, unitCost: 100 }, { itemId: 'i1', qty: 2, unitCost: 100 }]);
        assert.equal(duplicateLine.status, 400);
        assert.equal(duplicateLine.body.error, 'DUPLICATE_ITEM');
        const first = await receipt(owner, 'inv-conflict-0001', [{ itemId: 'i1', qty: 1, unitCost: 100 }]);
        assert.equal(first.status, 200);
        const conflict = await receipt(owner, 'inv-conflict-0001', [{ itemId: 'i1', qty: 2, unitCost: 100 }]);
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
        assert.equal((await owner.call('GET', '/api/v1/inventory/movements?limit=0')).status, 400);
        assert.equal((await owner.call('GET', '/api/v1/inventory/movements?cursor=-1')).status, 400);
        assert.equal((await owner.call('GET', '/api/v1/inventory/movements?branchId=ghost')).status, 400);
    } finally { await owner.stop(); }
});

test('inventory v1: صفحات الحركات لا تكرر أو تفقد', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        for (let i = 0; i < 6; i += 1) {
            assert.equal((await receipt(t, `inv-page-${String(i).padStart(4, '0')}`, [{ itemId: 'i2', qty: 1, unitCost: 100 }])).status, 200);
        }
        const seen = [];
        let cursor = 0;
        for (let page = 0; page < 10; page += 1) {
            const response = await t.call('GET', `/api/v1/inventory/movements?branchId=b1&limit=2&cursor=${cursor}`);
            assert.equal(response.status, 200);
            seen.push(...response.body.rows.map(row => row.id));
            cursor = response.body.nextCursor;
            if (!response.body.hasMore) break;
        }
        assert.equal(seen.length, 6);
        assert.equal(new Set(seen).size, 6);
    } finally { await t.stop(); }
});
