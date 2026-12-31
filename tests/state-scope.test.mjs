import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const ops = (store, id, payload, extra = {}) => [{ type: 'set', store, id, payload, ...extra }];

test('state: الكاشير يرى فروعه فقط، والمخازن غير المسموحة لا تُسرّب، والتكلفة محجوبة', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        for (const [id, name] of [['b1', 'الفرع الأول'], ['b2', 'الفرع الثاني']]) {
            const branch = await t.call('POST', '/api/commit', {
                idempotencyKey: `branch-${id}`,
                ops: ops('branches', id, { name, active: true })
            });
            assert.equal(branch.status, 200);
        }

        const writes = [
            ['sales', 's1', { number: 'INV-1', branchId: 'b1', total: 1000, costTotal: 400, items: [{ name: 'شاورما', unitPrice: 1000, cost: 400 }] }],
            ['sales', 's2', { number: 'INV-2', branchId: 'b2', total: 2000, costTotal: 900, items: [{ name: 'بيتزا', unitPrice: 2000, cost: 900 }] }],
            ['suppliers', 'sup1', { name: 'مورد سري', phone: '0599000000' }],
            ['members', 'm1', { name: 'موظف سري', branchIds: ['b1', 'b2'] }]
        ];
        for (const [store, id, payload] of writes) {
            const result = await t.call('POST', '/api/commit', {
                idempotencyKey: `seed-${store}-${id}`,
                ops: ops(store, id, payload)
            });
            assert.equal(result.status, 200, `${store}: ${JSON.stringify(result.body)}`);
        }

        const journal = await t.call('POST', '/api/v1/journals', {
            idempotencyKey: 'state-scope-journal-0001',
            date: '2026-12-01',
            memo: 'قيد سري',
            branchId: 'b1',
            lines: [
                { account: '1000', debit: 5000, credit: 0 },
                { account: '4000', debit: 0, credit: 5000 }
            ]
        });
        assert.equal(journal.status, 200, JSON.stringify(journal.body));

        const created = await t.call('POST', '/api/users', {
            email: 'cashier-state@example.com',
            name: 'كاشير',
            role: 'cashier',
            branchIds: ['b1'],
            password: 'cashier-pass-1234'
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));

        const login = await t.login('cashier-state@example.com', 'cashier-pass-1234');
        assert.equal(login.status, 200);

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(state.status, 200, JSON.stringify(state.body));
        const byStore = new Map();
        for (const doc of state.body.docs) {
            if (!byStore.has(doc.store)) byStore.set(doc.store, []);
            byStore.get(doc.store).push(doc);
        }

        assert.deepEqual((byStore.get('sales') || []).map(doc => doc.id), ['s1'], 'لا يرى مبيعات فرع آخر');
        assert.equal(byStore.has('suppliers'), false, 'الموردون ليسوا ضمن صلاحيات الكاشير');
        assert.equal(byStore.has('journals'), false, 'القيود المحاسبية ليست ضمن صلاحيات الكاشير');
        assert.equal(byStore.has('members'), false, 'ملفات الموظفين ليست ضمن صلاحيات الكاشير');
        assert.deepEqual((byStore.get('branches') || []).map(doc => doc.id), ['b1'], 'الفروع مقيّدة بالنطاق');

        const sale = byStore.get('sales')[0];
        assert.equal(sale.data.costTotal, undefined, 'التكلفة لا تُرسل بلا صلاحية تقارير');
        assert.equal(sale.data.items[0].cost, undefined, 'تكلفة السطر لا تُرسل بلا صلاحية تقارير');
        assert.equal(sale.data.total, 1000);

        assert.equal(state.body.branchScope.all, false);
        assert.deepEqual(state.body.branchScope.ids, ['b1']);
        assert.equal(state.body.nextCursor, null);
        assert.equal(state.body.hasMore, false);
    } finally {
        await t.stop();
    }
});

test('state: المالك يرى كل الفروع (السياسة لا تقيّد المالك)', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        const seeded = await t.call('POST', '/api/commit', {
            idempotencyKey: 'owner-state-sales',
            ops: [
                { type: 'set', store: 'branches', id: 'b1', payload: { name: 'أ' } },
                { type: 'set', store: 'branches', id: 'b2', payload: { name: 'ب' } },
                { type: 'set', store: 'sales', id: 's1', payload: { branchId: 'b1', total: 100 } },
                { type: 'set', store: 'sales', id: 's2', payload: { branchId: 'b2', total: 200 } }
            ]
        });
        assert.equal(seeded.status, 200, JSON.stringify(seeded.body));

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(state.status, 200);
        const sales = state.body.docs.filter(doc => doc.store === 'sales').map(doc => doc.id).sort();
        assert.deepEqual(sales, ['s1', 's2']);
        assert.equal(state.body.branchScope.all, true);
    } finally {
        await t.stop();
    }
});
