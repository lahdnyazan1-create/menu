import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant, tenantConfig } from './support/tenant-fixture.mjs';

const ops = (store, id, payload, extra = {}) => [{ type: 'set', store, id, payload, ...extra }];
const commit = (t, key, opList) => t.call('POST', '/api/commit', { idempotencyKey: key, ops: opList });

test('حدود: الفروع تُفرض على كل إنشاء وتُرفض الدفعة الزائدة ذرّياً', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { branches: 2 } });
    const t = await bootTenant({ config });
    try {
        assert.equal((await commit(t, 'br1', ops('branches', 'b1', { name: 'الفرع الأول' }))).status, 200);
        assert.equal((await commit(t, 'br2', ops('branches', 'b2', { name: 'الفرع الثاني' }))).status, 200);

        const over = await commit(t, 'br3', ops('branches', 'b3', { name: 'فرع ثالث' }));
        assert.equal(over.status, 409);
        assert.equal(over.body.error, 'LIMIT_EXCEEDED');
        assert.equal(over.body.resource, 'branches');
        assert.equal(over.body.current, 2);
        assert.equal(over.body.requested, 1);
        assert.equal(t.service.db().countStore('branches'), 2, 'لا يجوز كتابة أي فرع إضافي');

        // دفعة كاملة تتجاوز الحد: تُرفض كلها، لا نصفها
        const batch = await commit(t, 'br-batch', [
            { type: 'set', store: 'branches', id: 'b3', payload: { name: 'ثالث' } },
            { type: 'set', store: 'branches', id: 'b4', payload: { name: 'رابع' } }
        ]);
        assert.equal(batch.status, 409);
        assert.equal(batch.body.requested, 2);
        assert.equal(t.service.db().countStore('branches'), 2);
    } finally { await t.stop(); }
});

test('حدود: الأصناف تُفرض مع حساب الدفعة كاملة قبل الكتابة', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { products: 3 } });
    const t = await bootTenant({ config });
    try {
        await commit(t, 'p1', ops('products', 'p1', { name: 'صنف 1' }));
        const batch = await commit(t, 'p-batch', [
            { type: 'set', store: 'products', id: 'p2', payload: { name: 'صنف 2' } },
            { type: 'set', store: 'products', id: 'p3', payload: { name: 'صنف 3' } },
            { type: 'set', store: 'products', id: 'p4', payload: { name: 'صنف 4' } }
        ]);
        assert.equal(batch.status, 409);
        assert.equal(batch.body.current, 1);
        assert.equal(batch.body.requested, 3);
        assert.equal(t.service.db().countStore('products'), 1);

        const allowed = await commit(t, 'p2-3', [
            { type: 'set', store: 'products', id: 'p2', payload: { name: 'صنف 2' } },
            { type: 'set', store: 'products', id: 'p3', payload: { name: 'صنف 3' } }
        ]);
        assert.equal(allowed.status, 200);
        assert.equal(t.service.db().countStore('products'), 3);

        // تعديل صنف قائم لا يستهلك حداً إضافياً
        const edit = await commit(t, 'p-edit', ops('products', 'p3', { name: 'صنف 3 محدّث' }, { baseVersion: 1 }));
        assert.equal(edit.status, 200);
    } finally { await t.stop(); }
});

test('حدود: الطلبات الشهرية تُحسب من بيانات البيع الفعلية', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { monthlyOrders: 2, products: 100 } });
    const t = await bootTenant({ config, serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        const month = new Date().toISOString().slice(0, 7);
        const now = new Date().toISOString();
        assert.equal((await commit(t, 's1', ops('sales', 's1', { number: 'INV-1', total: 1000, createdAt: now }))).status, 200);
        assert.equal((await commit(t, 's2', ops('sales', 's2', { number: 'INV-2', total: 2000, createdAt: now }))).status, 200);

        const third = await commit(t, 's3', ops('sales', 's3', { number: 'INV-3', total: 3000, createdAt: now }));
        assert.equal(third.status, 409);
        assert.equal(third.body.resource, 'monthlyOrders');
        assert.equal(third.body.limit, 2);
        assert.equal(t.service.db().countMonthlySales({ month }), 2);
        assert.equal(t.service.db().countStore('sales'), 2);

        // فاتورة قديمة (شهر سابق) لا تستهلك حد الشهر الحالي
        const old = await commit(t, 's-old', ops('sales', 's-old', { number: 'INV-OLD', total: 500, createdAt: '2023-01-15T10:00:00.000Z' }));
        assert.equal(old.status, 200);
        assert.equal(t.service.db().countMonthlySales({ month }), 2);
    } finally { await t.stop(); }
});

test('حدود: التخزين يُفرض قبل الكتابة وعلى مستوى SQLite أيضاً', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { storageMb: 3, products: 100 } });
    const t = await bootTenant({ config });
    try {
        const before = t.service.db().databaseBytes();
        assert.ok(before > 0);
        const huge = 'x'.repeat(1_300_000);
        const denied = await commit(t, 'big', ops('products', 'big', { name: 'ضخم', blob: huge }));
        assert.equal(denied.status, 409);
        assert.equal(denied.body.error, 'LIMIT_EXCEEDED');
        assert.equal(denied.body.resource, 'storageMb');
        assert.equal(t.service.db().getDoc('products', 'big'), null, 'لم تُكتب البيانات المتجاوزة');

        const small = await commit(t, 'small', ops('products', 'small', { name: 'صغير' }));
        assert.equal(small.status, 200);
        const after = t.service.db().databaseBytes();
        assert.ok(after < 3 * 1024 * 1024, `تجاوز التخزين الحد: ${after}`);
    } finally { await t.stop(); }
});

test('حدود: قيم null تعني بلا حد (الباقة المؤسسية)', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { products: null, monthlyOrders: null, branches: null } });
    const t = await bootTenant({ config });
    try {
        const many = Array.from({ length: 25 }, (_, index) => ({
            type: 'set', store: 'products', id: `p${index}`, payload: { name: `صنف ${index}` }
        }));
        const result = await commit(t, 'unlimited', many);
        assert.equal(result.status, 200);
        assert.equal(result.body.applied.length, 25);
    } finally { await t.stop(); }
});
