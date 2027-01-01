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

test('migration 007: docs أصبح view علائقياً والجداول تحمل السجلات نفسها', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const db = t.service.db().raw;
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name = 'docs'").get().type, 'view');
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name = 'legacy_docs_v5'").get().type, 'table');
        assert.equal(count(db, 'sales'), Number(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE store='sales' AND deleted=0").get().n));
        assert.equal(count(db, 'sale_lines'), 1);
        assert.equal(count(db, 'sale_payments'), 1);
        assert.ok(count(db, 'journal_lines') >= 2);
        assert.equal(count(db, 'stock_moves'), 1);
        const balance = db.prepare('SELECT SUM(debit) AS d, SUM(credit) AS c FROM journal_lines').get();
        assert.equal(Number(balance.d), Number(balance.c), 'سطور القيود متوازنة');
        const salesTotal = db.prepare('SELECT SUM(total) AS total FROM sales').get();
        assert.equal(Number(salesTotal.total), 2000);
        const run = db.prepare("SELECT status FROM migration_runs ORDER BY started_at DESC LIMIT 1").get();
        assert.equal(run.status, 'complete');
        assert.equal(count(db, 'migration_ledger'), 0, 'قاعدة جديدة: الترحيل مختصر ولا توجد وثائق قديمة في السجل');
    } finally { await t.stop(); }
});

test('migration 007: rollback يستعيد docs الأصلي ثم يعيد التطبيق دون فقدان', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const handle = t.service.db();
        const db = handle.raw;
        const docsBefore = count(db, 'docs');
        const removed = rollbackMigration(db, '007-relational-core');
        assert.equal(removed, '007-relational-core');
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name = 'docs'").get().type, 'table');
        assert.equal(count(db, 'docs'), docsBefore, 'كل الوثائق صُدّرت إلى docs بعد الرجوع');

        const ran = runMigrations(db);
        assert.deepEqual(ran, ['007-relational-core']);
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name = 'docs'").get().type, 'view');
        assert.deepEqual(runMigrations(db), [], 'idempotent');
        assert.equal(count(db, 'sales'), 1);
    } finally { await t.stop(); }
});

test('migration 007: التغييرات تمر عبر الجداول وview يعكسها', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const db = t.service.db().raw;
        db.prepare("UPDATE sales SET record_deleted = 1 WHERE doc_id <> ''").run();
        assert.equal(count(db, "docs WHERE store = 'sales' AND deleted = 0"), 0);
        const status = migrationStatus(db).find(entry => entry.id === '007-relational-core');
        assert.equal(status.applied, true);
        assert.ok(status.counts.stores.sales >= 0);
    } finally { await t.stop(); }
});
