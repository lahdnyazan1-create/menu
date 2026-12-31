import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

async function seed(t, { price = 10, active = true, hasSizes = false, extras = [] } = {}) {
    await t.call('POST', '/api/commit', {
        idempotencyKey: 'seed-branch',
        ops: set('branches', 'b1', { name: 'الفرع الرئيسي' })
    });
    await t.call('POST', '/api/commit', {
        idempotencyKey: 'seed-settings',
        ops: set('settings', 'ops', { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 })
    });
    await t.call('POST', '/api/commit', {
        idempotencyKey: 'seed-product',
        ops: set('products', 'p1', {
            name: 'شاورما',
            hasSizes,
            prices: hasSizes ? { S: price, M: price + 2, L: price + 4 } : { 'عادي': price },
            extras,
            active
        })
    });
}

async function sale(t, body) {
    return t.call('POST', '/api/v1/sales', body);
}

test('sales v1: السيرفر يسعّر ويتجاهل أي سعر مرسل من العميل', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const response = await sale(t, {
            idempotencyKey: 'sale-key-0001',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 2, unitPrice: 0, priceOverride: 0 }],
            payments: [{ method: 'cash', amount: 2000 }]
        });
        assert.equal(response.status, 200);
        assert.equal(response.body.sale.total, 2000);
        assert.equal(response.body.sale.subtotal, 2000);
        assert.equal(response.body.sale.items[0].unitPrice, 1000);
        assert.equal(response.body.totals.total, 2000);

        const state = await t.call('GET', '/api/state?since=0');
        const journals = state.body.docs.filter(doc => doc.store === 'journals').map(doc => doc.data);
        assert.equal(journals.length, 1);
        const balance = journals[0].lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
        assert.equal(balance, 0, 'القيد الناتج متوازن');
        const sales = state.body.docs.filter(doc => doc.store === 'sales');
        assert.equal(sales.length, 1);
    } finally { await t.stop(); }
});

test('sales v1: الخصم والضريبة والدفع تُحسب على السيرفر', async () => {
    const t = await bootTenant();
    try {
        await seed(t, { price: 10 });
        await t.call('POST', '/api/commit', {
            idempotencyKey: 'seed-tax',
            ops: set('settings', 'ops', { currency: 'ILS', vatRate: 17, taxMode: 'inclusive', roundTo: 0 })
        });
        const response = await sale(t, {
            idempotencyKey: 'sale-key-0002',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 2 }],
            orderDiscountMinor: 500,
            payments: [{ method: 'cash', amount: 1500 }]
        });
        assert.equal(response.status, 200);
        assert.equal(response.body.sale.discountTotal, 500);
        assert.equal(response.body.sale.total, 1500);
        assert.equal(response.body.sale.due, 0);
        assert.ok(response.body.sale.taxTotal > 0);
    } finally { await t.stop(); }
});

test('sales v1: صنف مجهول أو غير متاح أو حجم غير صالح يُرفض', async () => {
    const t = await bootTenant();
    try {
        await seed(t, { hasSizes: true });
        const unknown = await sale(t, {
            idempotencyKey: 'sale-key-unknown',
            branchId: 'b1',
            lines: [{ productId: 'nope', qty: 1 }]
        });
        assert.equal(unknown.status, 400);
        assert.equal(unknown.body.error, 'UNKNOWN_PRODUCT');

        const badSize = await sale(t, {
            idempotencyKey: 'sale-key-size',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1, size: 'XL' }]
        });
        assert.equal(badSize.status, 400);
        assert.equal(badSize.body.error, 'INVALID_SIZE');

        await t.call('POST', '/api/commit', {
            idempotencyKey: 'disable-product',
            ops: set('products', 'p1', { name: 'شاورما', hasSizes: false, prices: { 'عادي': 10 }, active: false }, { baseVersion: 1 })
        });
        const inactive = await sale(t, {
            idempotencyKey: 'sale-key-inactive',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }]
        });
        assert.equal(inactive.status, 400);
        assert.equal(inactive.body.error, 'PRODUCT_UNAVAILABLE');
    } finally { await t.stop(); }
});

test('sales v1: الدفع الناقص يُرفض دون كتابة أي سجل', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const response = await sale(t, {
            idempotencyKey: 'sale-key-under',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 2 }],
            payments: [{ method: 'cash', amount: 500 }]
        });
        assert.equal(response.status, 400);
        assert.equal(response.body.error, 'UNDERPAYMENT');

        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.filter(doc => doc.store === 'sales').length, 0);
        assert.equal(state.body.docs.filter(doc => doc.store === 'journals').length, 0);
    } finally { await t.stop(); }
});

test('sales v1: إعادة الإرسال لا تُنشئ فاتورة ثانية', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const body = {
            idempotencyKey: 'sale-key-replay',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }],
            payments: [{ method: 'cash', amount: 1000 }]
        };
        const first = await sale(t, body);
        assert.equal(first.status, 200);
        assert.equal(first.body.duplicate, false);
        const second = await sale(t, body);
        assert.equal(second.status, 200);
        assert.equal(second.body.duplicate, true);
        assert.equal(second.body.sale.id, first.body.sale.id);

        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.filter(doc => doc.store === 'sales').length, 1);
        assert.equal(state.body.docs.filter(doc => doc.store === 'journals').length, 1);
    } finally { await t.stop(); }
});

test('sales v1: خصم غير صالح وطريقة دفع غير مدعومة يُرفضان', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const badDiscount = await sale(t, {
            idempotencyKey: 'sale-key-discount',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }],
            orderDiscountPct: 150
        });
        assert.equal(badDiscount.status, 400);
        assert.equal(badDiscount.body.error, 'INVALID_DISCOUNT');

        const badMethod = await sale(t, {
            idempotencyKey: 'sale-key-method',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }],
            payments: [{ method: 'bitcoin', amount: 1000 }]
        });
        assert.equal(badMethod.status, 400);
        assert.equal(badMethod.body.error, 'INVALID_PAYMENT_METHOD');
    } finally { await t.stop(); }
});

test('refunds v1: السيرفر يحسب الاسترداد ويعكس القيد ويمنع التكرار', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await sale(t, {
            idempotencyKey: 'sale-refund-0001',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 2 }],
            payments: [{ method: 'cash', amount: 2000 }]
        });
        assert.equal(created.status, 200);
        const saleId = created.body.sale.id;

        const refund = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-key-0001',
            saleId,
            amount: 500,
            reason: 'طلب خاطئ'
        });
        assert.equal(refund.status, 200);
        assert.equal(refund.body.sale.status, 'partial_refund');
        assert.equal(refund.body.sale.refund.amount, 500);
        assert.ok(refund.body.journal.id);
        const balance = refund.body.journal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
        assert.equal(balance, 0, 'قيد الاسترداد متوازن');

        const replay = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-key-0001',
            saleId,
            amount: 500,
            reason: 'طلب خاطئ'
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);

        // الاستردادات الجزئية المتعددة مدعومة حتى المتبقي
        const second = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-key-0002',
            saleId,
            amount: 100
        });
        assert.equal(second.status, 200);
        assert.equal(second.body.sale.refundedTotal, 600);
        assert.equal(second.body.totals.remaining, 1400);

        const overRemaining = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-key-0003',
            saleId,
            amount: 1500
        });
        assert.equal(overRemaining.status, 400);
        assert.equal(overRemaining.body.error, 'INVALID_REFUND_AMOUNT');
    } finally { await t.stop(); }
});

test('refunds v1: مبلغ أكبر من الفاتورة أو فاتورة مجهولة يُرفض دون كتابة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await sale(t, {
            idempotencyKey: 'sale-refund-0002',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }],
            payments: [{ method: 'cash', amount: 1000 }]
        });
        const saleId = created.body.sale.id;
        const over = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-key-over',
            saleId,
            amount: 60000
        });
        assert.equal(over.status, 400);
        assert.equal(over.body.error, 'INVALID_REFUND_AMOUNT');

        const missing = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-key-missing',
            saleId: 'sale_nope'
        });
        assert.equal(missing.status, 404);
        assert.equal(missing.body.error, 'SALE_NOT_FOUND');

        const state = await t.call('GET', '/api/state?since=0');
        const journalCount = state.body.docs.filter(doc => doc.store === 'journals').length;
        assert.equal(journalCount, 1, 'لا قيود استرداد جديدة');
        const stored = state.body.docs.find(doc => doc.store === 'sales' && doc.id === saleId);
        assert.equal(stored.data.refund, undefined);
    } finally { await t.stop(); }
});

test('sales v1: البيع الآجل صلاحية إدارية والكتابة المالية المباشرة ممنوعة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const credit = await sale(t, {
            idempotencyKey: 'sale-credit-0001',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1 }],
            payments: [],
            allowCredit: true
        });
        assert.equal(credit.status, 200);
        assert.equal(credit.body.sale.status, 'open');
        assert.equal(credit.body.sale.due, 1000);

        const forged = await t.call('POST', '/api/commit', {
            idempotencyKey: 'forged-sale-0001',
            ops: [{ type: 'set', store: 'sales', id: 'sale_forged', payload: { total: 1 } }]
        });
        assert.equal(forged.status, 403);
        assert.equal(forged.body.error, 'SERVER_AUTHORITY_REQUIRED');
        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.some(doc => doc.id === 'sale_forged'), false);
    } finally { await t.stop(); }
});

test('commit: القيود غير المتوازنة تُرفض قبل الكتابة', async () => {
    const t = await bootTenant();
    try {
        const bad = await t.call('POST', '/api/commit', {
            idempotencyKey: 'journal-bad-0001',
            ops: [{
                type: 'set', store: 'journals', id: 'jv_bad',
                payload: { lines: [
                    { account: 'cash', debit: 100, credit: 0 },
                    { account: 'sales', debit: 0, credit: 90 }
                ] }
            }]
        });
        assert.equal(bad.status, 400);
        assert.equal(bad.body.error, 'UNBALANCED_JOURNAL');

        const good = await t.call('POST', '/api/commit', {
            idempotencyKey: 'journal-good-0001',
            ops: [{
                type: 'set', store: 'journals', id: 'jv_good',
                payload: { lines: [
                    { account: 'cash', debit: 100, credit: 0 },
                    { account: 'sales', debit: 0, credit: 100 }
                ] }
            }]
        });
        assert.equal(good.status, 200);
        assert.equal(good.body.applied.length, 1);
    } finally { await t.stop(); }
});

test('sales v1: الحجم والإضافات تُسعّر من الكتالوج لا من العميل', async () => {
    const t = await bootTenant();
    try {
        await seed(t, { price: 10, hasSizes: true, extras: [{ name: 'جبن', price: 2 }] });
        const response = await sale(t, {
            idempotencyKey: 'sale-key-options-1',
            branchId: 'b1',
            lines: [{
                productId: 'p1', qty: 1, size: 'M', extras: ['جبن'],
                unitPrice: 1, modifiers: [{ name: 'جبن', price: 1 }], priceOverride: 1
            }]
        });
        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.equal(response.body.sale.items[0].unitPrice, 1200, 'سعر الحجم M من الكتالوج');
        assert.equal(response.body.sale.items[0].modifiers[0].price, 200, 'سعر الإضافة من الكتالوج');
        assert.equal(response.body.sale.total, 1400);
        assert.equal(response.body.sale.subtotal, 1400);

        const fakeExtra = await sale(t, {
            idempotencyKey: 'sale-key-options-2',
            branchId: 'b1',
            lines: [{ productId: 'p1', qty: 1, size: 'M', extras: ['ذهب'] }]
        });
        assert.equal(fakeExtra.status, 400);
        assert.equal(fakeExtra.body.error, 'INVALID_EXTRA');
    } finally { await t.stop(); }
});
