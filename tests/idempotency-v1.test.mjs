import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

async function seed(t) {
    await t.call('POST', '/api/commit', { idempotencyKey: 'idem-branch', ops: set('branches', 'b1', { name: 'الفرع' }) });
    await t.call('POST', '/api/commit', {
        idempotencyKey: 'idem-settings',
        ops: set('settings', 'ops', { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 })
    });
    await t.call('POST', '/api/commit', {
        idempotencyKey: 'idem-product',
        ops: set('products', 'p1', { name: 'شاورما', prices: { 'عادي': 10 }, active: true })
    });
}

function saleBody(key, over = {}) {
    return {
        idempotencyKey: key,
        branchId: 'b1',
        lines: [{ productId: 'p1', qty: 2 }],
        payments: [{ method: 'cash', amount: 2000 }],
        ...over
    };
}

test('idempotency: نفس مفتاح البيع ونفس النية يعيد الفاتورة الأصلية', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await t.call('POST', '/api/v1/sales', saleBody('sale-idem-same'));
        const replay = await t.call('POST', '/api/v1/sales', saleBody('sale-idem-same'));
        assert.equal(first.status, 200);
        assert.equal(first.body.duplicate, false);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.sale.id, first.body.sale.id);
        assert.equal(replay.body.sale.saleFingerprint, first.body.sale.saleFingerprint);

        // ترتيب السطور/الدفعات ليس تغييراً في النية
        const reordered = await t.call('POST', '/api/v1/sales', {
            ...saleBody('sale-idem-same'),
            payments: [{ amount: 2000, method: 'cash' }]
        });
        assert.equal(reordered.status, 200);
        assert.equal(reordered.body.duplicate, true);
        assert.equal(reordered.body.sale.id, first.body.sale.id);

        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.filter(doc => doc.store === 'sales').length, 1);
    } finally { await t.stop(); }
});

test('idempotency: نفس مفتاح البيع بنية مختلفة يُرفض صراحة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await t.call('POST', '/api/v1/sales', saleBody('sale-idem-diff'));
        assert.equal(first.status, 200);
        const conflict = await t.call('POST', '/api/v1/sales', saleBody('sale-idem-diff', {
            lines: [{ productId: 'p1', qty: 1 }],
            payments: [{ method: 'cash', amount: 1000 }]
        }));
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.filter(doc => doc.store === 'sales').length, 1);
    } finally { await t.stop(); }
});

test('idempotency: طلبات بيع متزامنة بنفس المفتاح لا تنشئ فاتورتين', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const responses = await Promise.all([
            t.call('POST', '/api/v1/sales', saleBody('sale-idem-concurrent')),
            t.call('POST', '/api/v1/sales', saleBody('sale-idem-concurrent')),
            t.call('POST', '/api/v1/sales', saleBody('sale-idem-concurrent'))
        ]);
        assert.deepEqual(responses.map(r => r.status), [200, 200, 200]);
        assert.equal(responses.filter(r => r.body.duplicate === false).length, 1);
        assert.equal(new Set(responses.map(r => r.body.sale.id)).size, 1);
        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.filter(doc => doc.store === 'sales').length, 1);
    } finally { await t.stop(); }
});

test('idempotency: مفتاح الاسترداد لا يُعاد استخدامه لفاتورة أخرى', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const one = await t.call('POST', '/api/v1/sales', saleBody('sale-refund-a'));
        const two = await t.call('POST', '/api/v1/sales', saleBody('sale-refund-b'));
        const refund = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-cross-0001',
            saleId: one.body.sale.id,
            amount: 300
        });
        assert.equal(refund.status, 200);

        const cross = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-cross-0001',
            saleId: two.body.sale.id,
            amount: 300
        });
        assert.equal(cross.status, 409);
        assert.equal(cross.body.error, 'IDEMPOTENCY_CONFLICT');

        const changed = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-cross-0001',
            saleId: one.body.sale.id,
            amount: 400
        });
        assert.equal(changed.status, 409);
        assert.equal(changed.body.error, 'IDEMPOTENCY_CONFLICT');
    } finally { await t.stop(); }
});

test('idempotency: استردادات متزامنة بمفاتيح مختلفة تتراكم دون فقدان أو تجاوز', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await t.call('POST', '/api/v1/sales', saleBody('sale-refund-parallel'));
        const saleId = created.body.sale.id;
        const responses = await Promise.all([
            t.call('POST', '/api/v1/refunds', { idempotencyKey: 'refund-par-0001', saleId, amount: 500 }),
            t.call('POST', '/api/v1/refunds', { idempotencyKey: 'refund-par-0002', saleId, amount: 500 })
        ]);
        assert.deepEqual(responses.map(r => r.status), [200, 200]);
        const state = await t.call('GET', '/api/state?since=0');
        const stored = state.body.docs.find(doc => doc.store === 'sales' && doc.id === saleId);
        assert.equal(stored.data.refundedTotal, 1000);
        assert.equal(stored.data.refunds.length, 2);
        const journals = state.body.docs.filter(doc => doc.store === 'journals');
        for (const journal of journals) {
            const balance = journal.data.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
            assert.equal(balance, 0);
        }
    } finally { await t.stop(); }
});
