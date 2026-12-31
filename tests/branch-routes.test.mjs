import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const ops = (store, id, payload, extra = {}) => [{ type: 'set', store, id, payload, ...extra }];

async function seedBranchesAndProduct(t) {
    const result = await t.call('POST', '/api/commit', {
        idempotencyKey: 'branch-routes-seed-0001',
        ops: [
            { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الفرع الأول', active: true } },
            { type: 'set', store: 'branches', id: 'b2', payload: { name: 'الفرع الثاني', active: true } },
            {
                type: 'set', store: 'products', id: 'p1',
                payload: { name: 'شاورما', active: true, price: 10, prices: { 'عادي': 10 } }
            }
        ]
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
}

async function createUser(t, body) {
    const created = await t.call('POST', '/api/users', body);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const login = await t.login(body.email, body.password);
    assert.equal(login.status, 200, JSON.stringify(login.body));
    return created.body.user;
}

test('branch ACL: البيع والاسترداد مقيّدان بفرع المستخدم لا بطلب العميل', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await seedBranchesAndProduct(t);
        await createUser(t, {
            email: 'cashier-branch@example.com', name: 'كاشير', role: 'cashier',
            branchIds: ['b1'], password: 'cashier-pass-1234'
        });

        const saleBody = (branchId, token) => ({
            idempotencyKey: token,
            branchId,
            lines: [{ productId: 'p1', qty: 1 }],
            payments: [{ method: 'cash', amount: 1000 }],
            date: '2026-12-20'
        });

        // فرع خارج النطاق يُرفض صراحة
        const forbidden = await t.call('POST', '/api/v1/sales', saleBody('b2', 'sale-branch-b2-0001'));
        assert.equal(forbidden.status, 403, JSON.stringify(forbidden.body));
        assert.equal(forbidden.body.error, 'BRANCH_FORBIDDEN');

        // بلا فرع: يُعيَّن الفرع الأساسي للمستخدم، لا أول فرع في المطعم.
        const allowed = await t.call('POST', '/api/v1/sales', saleBody(undefined, 'sale-branch-b1-0001'));
        assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
        assert.equal(allowed.body.sale.branchId, 'b1');

        // فاتورة فرع آخر يرفضها مسار الاسترداد قبل أي كتابة.
        await t.login();
        const ownerSale = await t.call('POST', '/api/v1/sales', saleBody('b2', 'sale-branch-b2-0002'));
        assert.equal(ownerSale.status, 200, JSON.stringify(ownerSale.body));
        const saleB2 = ownerSale.body.sale.id;

        // مدير بنطاق b1 فقط
        await t.login();
        await createUser(t, {
            email: 'manager-branch@example.com', name: 'مدير', role: 'manager',
            branchIds: ['b1'], password: 'manager-pass-1234'
        });
        const refund = await t.call('POST', '/api/v1/refunds', {
            idempotencyKey: 'refund-branch-b2-0001',
            saleId: saleB2,
            amount: 500,
            refundAccount: '1000',
            date: '2026-12-20'
        });
        assert.equal(refund.status, 403, JSON.stringify(refund.body));
        assert.equal(refund.body.error, 'BRANCH_FORBIDDEN');
    } finally {
        await t.stop();
    }
});

test('branch ACL: الصالة والمخزون وأوامر الشراء والورديات تحترم النطاق', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await seedBranchesAndProduct(t);
        await createUser(t, {
            email: 'cashier-tables@example.com', name: 'كاشير', role: 'cashier',
            branchIds: ['b1'], password: 'cashier-pass-1234'
        });

        const tablesForbidden = await t.call('GET', '/api/v1/tables?branchId=b2');
        assert.equal(tablesForbidden.status, 403, JSON.stringify(tablesForbidden.body));
        const tablesDefault = await t.call('GET', '/api/v1/tables');
        assert.equal(tablesDefault.status, 200, JSON.stringify(tablesDefault.body));
        assert.equal(tablesDefault.body.branchId, 'b1');

        const tablesAll = await t.call('GET', '/api/v1/tables?branchId=all');
        assert.equal(tablesAll.status, 403);

        // مدير الصالة بنطاق b1 يحاول إنشاء منطقة في b2
        await t.login();
        await createUser(t, {
            email: 'manager-ops@example.com', name: 'مدير عمليات', role: 'manager',
            branchIds: ['b1'], password: 'manager-pass-1234'
        });
        const zone = await t.call('POST', '/api/v1/tables/actions', {
            action: 'zone.save',
            idempotencyKey: 'zone-branch-b2-0001',
            name: 'منطقة خارج النطاق',
            branchId: 'b2'
        });
        assert.equal(zone.status, 403, JSON.stringify(zone.body));
        assert.equal(zone.body.error, 'BRANCH_FORBIDDEN');

        // محاسب بنطاق b1: قراءة وكتابة المخزون وأوامر الشراء
        await t.login();
        await createUser(t, {
            email: 'accountant-branch@example.com', name: 'محاسب', role: 'accountant',
            branchIds: ['b1'], password: 'accountant-pass-1234'
        });
        const financeForbidden = await t.call('GET', '/api/v1/finance/summary?branchId=b2');
        assert.equal(financeForbidden.status, 403, JSON.stringify(financeForbidden.body));
        const financeDefault = await t.call('GET', '/api/v1/finance/summary');
        assert.equal(financeDefault.status, 200, JSON.stringify(financeDefault.body));

        const inventoryForbidden = await t.call('GET', '/api/v1/inventory/balances?branchId=b2');
        assert.equal(inventoryForbidden.status, 403, JSON.stringify(inventoryForbidden.body));
        const inventoryDefault = await t.call('GET', '/api/v1/inventory/balances');
        assert.equal(inventoryDefault.status, 200, JSON.stringify(inventoryDefault.body));
        assert.equal(inventoryDefault.body.branchId, 'b1');

        const poForbidden = await t.call('POST', '/api/v1/purchase-orders', {
            idempotencyKey: 'po-branch-b2-0001',
            branchId: 'b2',
            supplierId: null,
            lines: []
        });
        assert.equal(poForbidden.status, 403, JSON.stringify(poForbidden.body));

        const shiftForbidden = await t.call('POST', '/api/v1/shifts', {
            idempotencyKey: 'shift-branch-b2-0001',
            branchId: 'b2',
            openingFloat: 0
        });
        // المحاسب لا يملك shift.manage، لكن يبقى الرفض ممنوعاً قبل أي كتابة.
        assert.ok([403].includes(shiftForbidden.status), JSON.stringify(shiftForbidden.body));
    } finally {
        await t.stop();
    }
});

test('branch ACL: الكتابة القديمة لا تستطيع تعديل فرع خارج النطاق', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await seedBranchesAndProduct(t);
        await createUser(t, {
            email: 'cashier-legacy@example.com', name: 'كاشير', role: 'cashier',
            branchIds: ['b1'], password: 'cashier-pass-1234'
        });
        const cross = await t.call('POST', '/api/commit', {
            idempotencyKey: 'legacy-branch-b2-0001',
            ops: ops('sales', 'x1', { branchId: 'b2', total: 100 })
        });
        assert.equal(cross.status, 403, JSON.stringify(cross.body));
        assert.equal(cross.body.error, 'BRANCH_FORBIDDEN');

        const branchWrite = await t.call('POST', '/api/commit', {
            idempotencyKey: 'legacy-branch-b2-0002',
            ops: ops('branches', 'b2', { name: 'تعديل خارج النطاق' })
        });
        assert.equal(branchWrite.status, 403, JSON.stringify(branchWrite.body));
    } finally {
        await t.stop();
    }
});
