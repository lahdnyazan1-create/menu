import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';
import { runMigrations, rollbackMigration, migrationStatus } from '../platform-service/migrations/index.mjs';

async function seed(t) {
    const ops = [
        { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
        { type: 'set', store: 'items', id: 'i1', payload: { name: 'لحم', unit: 'kg', unitCost: 1000, active: true } },
        { type: 'set', store: 'products', id: 'p1', payload: { name: 'طبق', prices: { 'عادي': 10 }, active: true } },
        { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 } }
    ];
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'migration-seed', ops })).status, 200);
    const receipt = await t.call('POST', '/api/v1/inventory/receipts', {
        idempotencyKey: 'migration-receipt-1', branchId: 'b1', lines: [{ itemId: 'i1', qty: 10, unitCost: 1000 }]
    });
    assert.equal(receipt.status, 200);
    const sale = await t.call('POST', '/api/v1/sales', {
        idempotencyKey: 'migration-sale-1', branchId: 'b1',
        lines: [{ productId: 'p1', qty: 2 }], payments: [{ method: 'cash', amount: 2000 }]
    });
    assert.equal(sale.status, 200);
    const journal = await t.call('POST', '/api/v1/journals', {
        idempotencyKey: 'migration-journal-1', date: '2026-12-01',
        lines: [{ account: '1000', debit: 500, credit: 0 }, { account: '4000', debit: 0, credit: 500 }]
    });
    assert.equal(journal.status, 200);
}

function count(db, table) {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

test('migration v1: فهارس docs مطابقة والسجلات الأصلية سليمة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const db = t.service.db().raw;
        assert.equal(count(db, 'sales_index'), count(db, 'docs') && Number(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE store='sales' AND deleted=0").get().n));
        assert.equal(count(db, 'journal_index'), Number(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE store='journals' AND deleted=0").get().n));
        assert.ok(count(db, 'journal_line_index') >= 2);
        assert.equal(count(db, 'stock_move_index'), Number(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE store='stockMoves' AND deleted=0").get().n));

        const balance = db.prepare('SELECT SUM(debit) AS d, SUM(credit) AS c FROM journal_line_index').get();
        assert.equal(Number(balance.d), Number(balance.c), 'فهرس القيود يبقى متوازناً');
        const salesTotal = db.prepare('SELECT SUM(total) AS total FROM sales_index').get();
        assert.equal(Number(salesTotal.total), 2000);
    } finally { await t.stop(); }
});

test('migration v1: rollback آمن يعيد التطبيق دون فقدان docs', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const handle = t.service.db();
        const db = handle.raw;
        const docsBefore = count(db, 'docs');
        const removed = rollbackMigration(db, '001-normalized-indexes');
        assert.equal(removed, '001-normalized-indexes');
        assert.throws(() => count(db, 'sales_index'), /no such table/);
        assert.equal(count(db, 'docs'), docsBefore, 'docs لم تُحذف');

        const ran = runMigrations(db);
        assert.deepEqual(ran, ['001-normalized-indexes']);
        assert.equal(count(db, 'sales_index'), Number(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE store='sales' AND deleted=0").get().n));
        assert.deepEqual(runMigrations(db), [], 'idempotent');

        const status = migrationStatus(db);
        assert.equal(status[0].applied, true);
        assert.equal(status[0].counts.sales.docs, status[0].counts.sales.index);
    } finally { await t.stop(); }
});

test('migration v1: تحديث/حذف وثيقة يحدّث الفهرس عبر Trigger', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const db = t.service.db().raw;
        const before = count(db, 'sales_index');
        db.prepare("UPDATE docs SET deleted = 1 WHERE store = 'sales'").run();
        assert.equal(count(db, 'sales_index'), before - 1);
        db.prepare("UPDATE docs SET deleted = 0 WHERE store = 'sales'").run();
        assert.equal(count(db, 'sales_index'), before);
    } finally { await t.stop(); }
});
