import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

async function seed(t) {
    const ops = [
        { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
        { type: 'set', store: 'suppliers', id: 's1', payload: { name: 'مورد اللحوم', phone: '0599' } },
        { type: 'set', store: 'items', id: 'i1', payload: { name: 'لحم', unit: 'kg', unitCost: 400, active: true } },
        { type: 'set', store: 'items', id: 'i2', payload: { name: 'خبز', unit: 'piece', unitCost: 100, active: true } },
        { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 } }
    ];
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'po-seed-all', ops })).status, 200);
}

async function createPO(t, token = 'po-create-token-1', lines = [{ itemId: 'i1', qty: 10, unitCost: 500 }]) {
    return t.call('POST', '/api/v1/purchase-orders', {
        idempotencyKey: token, branchId: 'b1', supplierId: 's1', lines
    });
}

async function receive(t, id, token, body = {}) {
    return t.call('POST', `/api/v1/purchase-orders/${id}/receive`, {
        idempotencyKey: token,
        receivedLines: [{ itemId: 'i1', qty: 4 }],
        paid: 2000,
        ...body
    });
}

test('purchasing v1: إنشاء أمر شراء وحساب الإجمالي على السيرفر', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await createPO(t, 'po-create-0001', [
            { itemId: 'i1', qty: 10, unitCost: 500 },
            { itemId: 'i2', qty: 20, unitCost: 100 }
        ]);
        assert.equal(created.status, 200, JSON.stringify(created.body));
        const po = created.body.purchaseOrder;
        assert.equal(po.status, 'draft');
        assert.equal(po.subtotal, 7000);
        assert.equal(po.total, 7000);
        assert.equal(po.lines.find(line => line.itemId === 'i1').receivedQty, 0);
        assert.equal(po.createdBy, 'owner@example.com');

        const replay = await createPO(t, 'po-create-0001', [
            { itemId: 'i1', qty: 10, unitCost: 500 },
            { itemId: 'i2', qty: 20, unitCost: 100 }
        ]);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);

        const conflict = await createPO(t, 'po-create-0001', [{ itemId: 'i1', qty: 1, unitCost: 500 }]);
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');

        const list = await t.call('GET', '/api/v1/purchase-orders?branchId=b1');
        assert.equal(list.status, 200);
        assert.equal(list.body.total, 1);
        assert.equal(list.body.rows[0].remainingLines.find(line => line.itemId === 'i1').remaining, 10);
    } finally { await t.stop(); }
});

test('purchasing v1: استلام جزئي ثم كامل مع GRN وأرصدة صحيحة بلا ازدواج', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const id = (await createPO(t, 'po-create-0101')).body.purchaseOrder.id;
        const first = await receive(t, id, 'po-recv-0101', { receivedLines: [{ itemId: 'i1', qty: 4 }], paid: 2000 });
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.equal(first.body.purchaseOrder.status, 'partially_received');
        assert.equal(first.body.receipt.fullyReceived, false);
        assert.equal(first.body.receipt.subtotal, 2000);
        assert.equal(first.body.balances.rows.find(row => row.itemId === 'i1').qty, 4);

        const replay = await receive(t, id, 'po-recv-0101', { receivedLines: [{ itemId: 'i1', qty: 4 }], paid: 2000 });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        assert.equal((await t.call('GET', '/api/v1/inventory/balances?branchId=b1')).body.rows.find(row => row.itemId === 'i1').qty, 4);

        const second = await receive(t, id, 'po-recv-0102', { receivedLines: [{ itemId: 'i1', qty: 6 }], paid: 3000 });
        assert.equal(second.status, 200, JSON.stringify(second.body));
        assert.equal(second.body.purchaseOrder.status, 'received');
        assert.equal(second.body.receipt.fullyReceived, true);
        assert.equal(second.body.purchaseOrder.lines[0].receivedQty, 10);
        assert.equal(second.body.balances.rows.find(row => row.itemId === 'i1').qty, 10);

        const third = await receive(t, id, 'po-recv-0103', { receivedLines: [{ itemId: 'i1', qty: 1 }] });
        assert.equal(third.status, 400, 'لا استلام بعد اكتمال الكمية');
    } finally { await t.stop(); }
});

test('purchasing v1: منع الاستلام الزائد والكتابة الجزئية، وقيد متوازن', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const id = (await createPO(t, 'po-create-0201', [{ itemId: 'i1', qty: 5, unitCost: 500 }])).body.purchaseOrder.id;
        const over = await receive(t, id, 'po-recv-0201', { receivedLines: [{ itemId: 'i1', qty: 6 }] });
        assert.equal(over.status, 400);
        assert.equal(over.body.error, 'INVALID_QTY');
        const list = await t.call('GET', '/api/v1/purchase-orders?branchId=b1');
        assert.equal(list.body.rows[0].lines[0].receivedQty, 0);
        assert.equal((await t.call('GET', '/api/v1/inventory/balances?branchId=b1')).body.rows.find(row => row.itemId === 'i1').qty, 0);

        const ok = await receive(t, id, 'po-recv-0202', { receivedLines: [{ itemId: 'i1', qty: 5 }], paid: 2500 });
        assert.equal(ok.status, 200);
        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        const journal = state.body.docs.filter(doc => doc.store === 'journals').map(doc => doc.data).find(entry => entry.refType === 'purchase');
        assert.ok(journal);
        assert.equal(journal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0), 0);
        assert.equal(state.body.docs.filter(doc => doc.store === 'stockMoves' && doc.data.type === 'receipt').length, 1);
    } finally { await t.stop(); }
});

test('purchasing v1: إرسال الأمر، الصلاحيات، والتحقق من السطور', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const id = (await createPO(t, 'po-create-0301')).body.purchaseOrder.id;
        const sent = await t.call('POST', `/api/v1/purchase-orders/${id}/send`, {});
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        assert.equal(sent.body.purchaseOrder.status, 'sent');
        const again = await t.call('POST', `/api/v1/purchase-orders/${id}/send`, {});
        assert.equal(again.body.duplicate, true);

        const duplicateLine = await createPO(t, 'po-create-0302', [
            { itemId: 'i1', qty: 1, unitCost: 1 }, { itemId: 'i1', qty: 2, unitCost: 1 }
        ]);
        assert.equal(duplicateLine.status, 400);
        assert.equal(duplicateLine.body.error, 'DUPLICATE_ITEM');
        const unknown = await createPO(t, 'po-create-0303', [{ itemId: 'ghost', qty: 1, unitCost: 1 }]);
        assert.equal(unknown.status, 400);
        assert.equal(unknown.body.error, 'UNKNOWN_ITEM');
        assert.equal((await t.call('GET', '/api/v1/purchase-orders?limit=0')).status, 400);

        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-po@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-po@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/purchase-orders')).status, 403);
        assert.equal((await createPO(t, 'po-create-0304')).status, 403);
    } finally { await t.stop(); }
});

test('purchasing v1: صفحات الأوامر بلا تكرار', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await createPO(t, `po-page-${String(i).padStart(4, '0')}`)).status, 200);
        }
        const seen = [];
        let cursor = 0;
        for (let page = 0; page < 10; page += 1) {
            const response = await t.call('GET', `/api/v1/purchase-orders?branchId=b1&limit=2&cursor=${cursor}`);
            assert.equal(response.status, 200);
            seen.push(...response.body.rows.map(row => row.id));
            cursor = response.body.nextCursor;
            if (!response.body.hasMore) break;
        }
        assert.equal(seen.length, 5);
        assert.equal(new Set(seen).size, 5);
    } finally { await t.stop(); }
});
