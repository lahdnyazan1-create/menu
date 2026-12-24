import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceStore, stateFromDocs } from '../js/ops/connect/service-store.js';

function fakeEngine() {
    return {
        async enqueue(op) { return op; },
        async syncNow() { return { ok: true, pushed: 0, remaining: 0 }; },
        async pullOnce() { return { ok: true, changes: [] }; },
        async resetCursor() {},
        snapshot() { return { queue: [], conflicts: [], dead: [], status: 'idle', cursor: 0, stats: {} }; },
        retryDead() { return 0; }
    };
}

function fakeTransport() {
    const calls = [];
    return {
        calls,
        async request(method, apiPath, body) {
            calls.push({ method, path: apiPath, body });
            return { ok: true, rows: [], total: 0, hasMore: false, nextCursor: null, recipe: { productId: 'p1' }, journal: { id: 'JV-1' }, period: { id: 'vat_1' } };
        },
        async pull() { return { changes: [], cursor: 0 }; },
        async backup() { return { name: 'x.db' }; },
        async backups() { return []; },
        async restore() { return { ok: true }; }
    };
}

test('cutover v1: كل كتابة تشغيلية تمر بمسارات v1 من service-store', async () => {
    const transport = fakeTransport();
    const store = createServiceStore({
        engine: fakeEngine(), transport, initialState: stateFromDocs([]), tenantId: 'rest-a'
    });
    assert.equal(store.mode, 'service');
    for (const method of [
        'commitSale', 'refundSale', 'addInventoryItem', 'quickReceive', 'recordWaste',
        'stockCount', 'transferStock', 'openShift', 'closeShift', 'zReport',
        'createPurchaseOrder', 'sendPurchaseOrder', 'receivePurchaseOrder',
        'saveRecipe', 'addJournal', 'settleVat', 'reopenFiscalPeriod'
    ]) {
        assert.equal(typeof store[method], 'function', `طريقة ناقصة: ${method}`);
    }

    await store.commitSale({ branchId: 'b1', lines: [{ productId: 'p1', qty: 1 }], payments: [{ method: 'cash', amount: 1000 }] });
    await store.quickReceive({ itemId: 'i1', qty: 1, unitCost: 100, branchId: 'b1' });
    await store.recordWaste({ itemId: 'i1', qty: 0.1, branchId: 'b1' });
    await store.stockCount([{ itemId: 'i1', countedQty: 9 }], 'b1');
    await store.transferStock({ fromBranchId: 'b1', toBranchId: 'b2', lines: [{ itemId: 'i1', qty: 1 }] });
    await store.openShift('b1', 0);
    await store.closeShift('shift_1', 1000);
    await store.refundSale('s1', 500, 'test');
    await store.createPurchaseOrder({ branchId: 'b1', supplierId: 'sup1', lines: [{ itemId: 'i1', qty: 1, unitCost: 100 }] });
    await store.sendPurchaseOrder('po1');
    await store.receivePurchaseOrder('po1');
    await store.saveRecipe('p1', { lines: [{ itemId: 'i1', qty: 1 }] });
    await store.addJournal({ date: '2026-12-01', lines: [{ account: '1000', debit: 100, credit: 0 }, { account: '4000', debit: 0, credit: 100 }] });
    await store.settleVat({ from: '2026-12-01', to: '2026-12-31' });
    await store.reopenFiscalPeriod('vat_1');

    const paths = transport.calls.map(call => `${call.method} ${call.path}`);
    for (const expected of [
        'POST /api/v1/sales',
        'POST /api/v1/inventory/receipts',
        'POST /api/v1/inventory/waste',
        'POST /api/v1/inventory/count',
        'POST /api/v1/inventory/transfers',
        'POST /api/v1/shifts',
        'POST /api/v1/shifts/shift_1/close',
        'POST /api/v1/refunds',
        'POST /api/v1/purchase-orders',
        'POST /api/v1/purchase-orders/po1/send',
        'POST /api/v1/purchase-orders/po1/receive',
        'PUT /api/v1/recipes/p1',
        'POST /api/v1/journals',
        'POST /api/v1/vat/settlements',
        'POST /api/v1/fiscal-periods/vat_1/reopen'
    ]) {
        assert.ok(paths.includes(expected), `لم يُستدعَ ${expected}`);
    }
    assert.ok(transport.calls.every(call => call.path.startsWith('/api/v1/') || call.path.startsWith('/api/')), 'لا مسارات محلية');
});

test('cutover v1: reads الخادمية تستخدم v1 ولا تعتمد على الحالة المحلية', async () => {
    const transport = fakeTransport();
    const store = createServiceStore({ engine: fakeEngine(), transport, initialState: stateFromDocs([]), tenantId: 'rest-a' });
    await store.inventoryBalances('b1');
    await store.inventoryMovements({ branchId: 'b1' });
    await store.purchaseOrders({ branchId: 'b1' });
    await store.recipes('b1');
    await store.journals({ branchId: 'b1' });
    await store.trialBalance('b1');
    await store.vatSummary({ from: '2026-12-01', to: '2026-12-31' });
    await store.fiscalPeriods();
    const paths = transport.calls.map(call => call.path.split('?')[0]);
    for (const expected of [
        '/api/v1/inventory/balances', '/api/v1/inventory/movements', '/api/v1/purchase-orders',
        '/api/v1/recipes', '/api/v1/journals', '/api/v1/accounting/trial-balance',
        '/api/v1/vat/summary', '/api/v1/fiscal-periods'
    ]) {
        assert.ok(paths.includes(expected), `قراءة ناقصة: ${expected}`);
    }
});
