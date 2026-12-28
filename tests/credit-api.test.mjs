import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const op = (store, id, payload, extra = {}) => [{ type: 'set', store, id, payload, ...extra }];

test('service: دفعة مقدمة للعميل وخصمها على فاتورة عبر API', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await t.login();
        const customer = await t.call('POST', '/api/commit', {
            idempotencyKey: 'seed-customer-1',
            ops: op('customers', 'c1', {
                name: 'عميل آجل', phone: '0599000000', creditLimit: 5000,
                paymentTermsDays: 15, creditBalance: 0
            })
        });
        assert.equal(customer.status, 200);
        const sale = await t.call('POST', '/api/commit', {
            idempotencyKey: 'seed-sale-1',
            ops: op('sales', 's1', {
                number: 'INV-1', customerId: 'c1', total: 2200, paid: 1000,
                due: 1200, status: 'open', branchId: 'br1', createdAt: new Date().toISOString()
            }, { appendOnly: true })
        });
        assert.equal(sale.status, 200);

        const advance = await t.call('POST', '/api/v1/customers/c1/advance', {
            idempotencyKey: 'advance-api-1', amount: 500, paymentAccount: '1000', date: '2026-12-01'
        });
        assert.equal(advance.status, 200);
        assert.equal(advance.body.customer.creditBalance, 500);
        assert.equal(advance.body.journal.lines.find(line => line.account === '2300').credit, 500);

        const apply = await t.call('POST', '/api/v1/customers/c1/credit-apply', {
            idempotencyKey: 'credit-apply-api-1', saleId: 's1', amount: 300, date: '2026-12-02'
        });
        assert.equal(apply.status, 200);
        assert.equal(apply.body.sale.due, 900);
        assert.equal(apply.body.customer.creditBalance, 200);
        assert.equal(apply.body.collection.source, 'customer_credit');

        const retry = await t.call('POST', '/api/v1/customers/c1/credit-apply', {
            idempotencyKey: 'credit-apply-api-1', saleId: 's1', amount: 300, date: '2026-12-02'
        });
        assert.equal(retry.status, 200);
        assert.equal(retry.body.duplicate, true);
        const state = await t.call('GET', '/api/state?since=0');
        const saleDoc = state.body.docs.find(doc => doc.store === 'sales' && doc.id === 's1');
        assert.equal(saleDoc.data.due, 900);
        assert.equal(saleDoc.data.collections.length, 1);
    } finally {
        await t.stop();
    }
});


test('service: دفعة مقدمة لمورد تُحفظ مرة واحدة مع idempotency', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await t.login();
        const supplier = await t.call('POST', '/api/commit', {
            idempotencyKey: 'seed-supplier-1',
            ops: op('suppliers', 's1', {
                name: 'مورد', phone: '0599111111', paymentTermsDays: 30,
                openingBalance: 0, balance: 0, prepaidBalance: 0
            })
        });
        assert.equal(supplier.status, 200);
        const first = await t.call('POST', '/api/v1/suppliers/s1/prepay', {
            idempotencyKey: 'supplier-prepay-api-1', amount: 1000, paymentAccount: '1010', date: '2026-12-01'
        });
        assert.equal(first.status, 200);
        assert.equal(first.body.supplier.prepaidBalance, 1000);
        assert.equal(first.body.journal.lines.find(line => line.account === '1150').debit, 1000);
        const retry = await t.call('POST', '/api/v1/suppliers/s1/prepay', {
            idempotencyKey: 'supplier-prepay-api-1', amount: 1000, paymentAccount: '1010', date: '2026-12-01'
        });
        assert.equal(retry.status, 200);
        assert.equal(retry.body.duplicate, true);
        assert.equal(retry.body.supplier.prepaidBalance, 1000);
    } finally {
        await t.stop();
    }
});
