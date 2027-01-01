import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { rollbackMigration, runMigrations } from '../platform-service/migrations/index.mjs';
import { readDoc } from '../platform-service/relational-schema.mjs';

function buildLegacyDb(dir, { malformed = false } = {}) {
    const wallet = path.join(dir, 'legacy');
    mkdirSync(wallet, { recursive: true });
    const file = path.join(wallet, 'tenant.db');
    const db = new DatabaseSync(file);
    db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE docs (
            store TEXT NOT NULL, id TEXT NOT NULL, data TEXT,
            version INTEGER NOT NULL DEFAULT 1, seq INTEGER NOT NULL DEFAULT 0,
            deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
            PRIMARY KEY(store, id)
        );
    `);
    db.prepare("INSERT INTO meta(key,value) VALUES('schema_version','5'),('tenant_id','legacy'),('seq','0')").run();
    let seq = 0;
    const insert = db.prepare('INSERT INTO docs(store,id,data,version,seq,deleted,updated_at) VALUES(?,?,?,?,?,?,?)');
    const put = (store, id, data, { deleted = false, version = 1 } = {}) => {
        seq += 1;
        insert.run(store, id, data === null ? null : JSON.stringify(data), version, seq, deleted ? 1 : 0, '2026-12-01T10:00:00.000Z');
    };

    put('settings', 'ops', { currency: 'ILS', vatRate: 0, taxMode: 'inclusive' });
    put('branches', 'b1', { name: 'الرئيسي', code: 'MAIN', active: true });
    put('branches', 'b2', { name: 'الفرع الثاني', code: 'B2', active: true });
    for (let index = 0; index < 20; index++) {
        put('accounts', `acc${index}`, {
            code: String(1000 + index), name: `حساب ${index}`, type: index % 2 ? 'revenue' : 'asset',
            normal: index % 2 ? 'credit' : 'debit', system: false, active: true
        });
    }
    for (let index = 0; index < 120; index++) {
        put('products', `p${index}`, {
            name: `منتج ${index}`, prices: { small: 500 + index, large: 700 + index },
            extras: index % 3 ? [] : [{ name: 'إضافة', price: 100 }], active: true, cost: 300,
            note: index % 11 === 0 ? null : undefined
        });
    }
    for (let index = 0; index < 80; index++) {
        put('items', `i${index}`, { name: `مادة ${index}`, unit: 'kg', unitCost: 1000 + index, active: true });
    }
    for (let index = 0; index < 220; index++) {
        put('customers', `c${index}`, {
            name: `عميل ${index}`, phone: `059${String(index).padStart(7, '0')}`,
            email: index % 5 ? null : `c${index}@example.com`, points: index, totalSpend: index * 100,
            couponUses: index % 4 ? {} : { WELCOME: index % 3 },
            tags: index % 6 ? [] : ['vip', 'جملة'], creditLimit: index * 10,
            creditBalance: index % 2 ? 0 : index, paymentTermsDays: 30, notes: null
        });
    }
    for (let index = 0; index < 40; index++) {
        put('suppliers', `s${index}`, {
            name: `مورد ${index}`, terms: '30', balance: index * 100, openingBalance: 500,
            prepaidBalance: index % 2 ? 0 : 200, active: true, notes: '',
            prepaidLedger: index % 5 ? [] : [{
                id: `sp${index}`, token: null, fingerprint: null, type: 'advance', amount: 200,
                balance: 200, journalId: null, at: '2026-12-01T00:00:00.000Z', date: '2026-12-01', memo: 'دفعة', by: 'manager'
            }]
        });
    }
    for (let index = 0; index < 900; index++) {
        const branch = index % 2 ? 'b1' : 'b2';
        const qty = 1 + (index % 3);
        const price = 500 + (index % 100);
        const payment = qty * price;
        const sale = {
            number: `S-${String(index).padStart(5, '0')}`, branchId: branch, channel: 'pos',
            subtotal: payment, discountTotal: 0, feeTotal: 0, taxTotal: 0, total: payment,
            costTotal: qty * 300, paid: payment, due: 0, status: 'paid',
            createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
            items: [{
                productId: `p${index % 120}`, name: `منتج ${index % 120}`, qty,
                price, total: payment, cost: qty * 300,
                modifiers: index % 7 ? [] : [{ name: 'إضافة', price: 50 }]
            }],
            payments: [{ method: 'cash', amount: payment }],
            fees: [], costFees: [], waivedFees: [], discountBreakdown: index % 9 ? {} : { WELCOME: 50 },
            history: [{ action: 'created', at: '2026-12-01T10:00:00.000Z' }]
        };
        put('sales', `sale${index}`, sale);
        put('payments', `pay${index}`, {
            saleId: `sale${index}`, branchId: branch, method: 'cash', amount: payment,
            at: '2026-12-01T10:00:00.000Z', status: 'captured'
        });
    }
    for (let index = 0; index < 30; index++) {
        put('refunds', `ref${index}`, {
            saleId: `sale${index}`, branchId: 'b1', amount: 100 + index, status: 'posted',
            method: 'cash', at: '2026-12-02T10:00:00.000Z'
        });
    }
    for (let index = 0; index < 300; index++) {
        put('journals', `j${index}`, {
            date: '2026-12-01', memo: `قيد ${index}`, status: 'posted', branchId: 'b1',
            lines: [
                { account: 'acc0', debit: 1000 + index, credit: 0 },
                { account: 'acc1', debit: 0, credit: 1000 + index }
            ],
            history: [{ action: 'posted' }]
        });
    }
    for (let index = 0; index < 400; index++) {
        put('stockMoves', `m${index}`, {
            itemId: `i${index % 80}`, branchId: index % 2 ? 'b1' : 'b2', type: index % 3 ? 'receipt' : 'issue',
            qty: index % 3 ? 10 : -2, unitCost: 1000, at: '2026-12-01T09:00:00.000Z'
        });
    }
    for (let index = 0; index < 100; index++) {
        put('levels', `lvl${index}`, { branchId: index < 80 ? 'b1' : 'b2', itemId: `i${index % 80}`, qty: index, avgCost: 1000 });
    }
    // وثائق محذوفة وواحدة ببيانات null صريحة
    put('sales', 'deleted-sale-1', null, { deleted: true, version: 3 });
    put('customers', 'deleted-customer-1', { name: 'محذوف' }, { deleted: true, version: 2 });
    put('customers', 'null-customer', { name: 'صريح', phone: null, notes: null, couponUses: {}, tags: [] });
    if (malformed) put('products', 'broken', null);
    if (malformed) db.prepare("UPDATE docs SET data = '{not-json' WHERE store = 'products' AND id = 'broken'").run();
    db.close();
    return file;
}

test('migration v5→v6: آلاف الوثائق تُنقل بفدلية تامة والتحقق يمنع complete قبل المطابقة', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rel-v5-'));
    try {
        buildLegacyDb(dir);
        const handle = openTenantDatabase({ dataDir: dir, tenantId: 'legacy' });
        const db = handle.raw;
        assert.equal(handle.created, false);
        assert.ok(handle.safetyBackup?.verified, 'نسخة أمان موثقة قبل الترقية');
        assert.ok(existsSync(handle.safetyBackup.file));
        assert.ok(readdirSync(path.dirname(handle.safetyBackup.file)).some(name => name.endsWith('.meta.json')), 'ملف وصف النسخة موجود');
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name='docs'").get().type, 'view');
        const source = db.prepare("SELECT store,id,data,version,seq,deleted,updated_at FROM legacy_docs_v5").all();
        assert.equal(source.length, 3116);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM docs').get().n, source.length);
        const run = db.prepare("SELECT status,detail FROM migration_runs ORDER BY started_at DESC LIMIT 1").get();
        assert.equal(run.status, 'complete');
        const detail = JSON.parse(run.detail);
        assert.equal(detail.validation.issues, 0);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM migration_ledger').get().n, source.length);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM migration_failures').get().n, 0);
        // فروق البيانات الدقيقة: صفوف الحذف والحقول الصريحة
        assert.equal(db.prepare("SELECT data FROM docs WHERE id='deleted-sale-1'").get().data, null);
        const explicit = readDoc(db, 'customers', 'null-customer').data;
        assert.equal(explicit.phone, null);
        assert.deepEqual(explicit.couponUses, {});
        assert.deepEqual(explicit.tags, []);
        db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration v5→v6: الرجوع ثم إعادة التطبيق لا يفقد وثيقة ويحفظ الأرشيف', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rel-rb-'));
    try {
        buildLegacyDb(dir);
        const handle = openTenantDatabase({ dataDir: dir, tenantId: 'legacy' });
        const db = handle.raw;
        const before = db.prepare('SELECT COUNT(*) n FROM docs').get().n;
        rollbackMigration(db, '007-relational-core');
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name='docs'").get().type, 'table');
        assert.equal(db.prepare('SELECT COUNT(*) n FROM docs').get().n, before);
        const archives = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'legacy_docs_v5_archive_%'").all();
        assert.ok(archives.length >= 1, 'الأرشيف القديم محفوظ');
        runMigrations(db);
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name='docs'").get().type, 'view');
        assert.equal(db.prepare('SELECT COUNT(*) n FROM docs').get().n, before);
        db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration v5→v6: فشل وثيقة واحدة يوقف الترقية ويُسجّل migration_failures خارج المعاملة', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rel-fail-'));
    try {
        buildLegacyDb(dir, { malformed: true });
        assert.throws(() => openTenantDatabase({ dataDir: dir, tenantId: 'legacy' }), /MIGRATION_REJECTED|فشل الترحيل/);
        const file = path.join(dir, 'legacy', 'tenant.db');
        assert.equal(existsSync(file), true);
        const db = new DatabaseSync(file);
        assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name='docs'").get().type, 'table', 'docs القديم سليم');
        assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='legacy_docs_v5'").get().n, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='sales'").get().n, 0, 'لا جداول علائقية نصف مُنشأة');
        assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='migration_runs'").get().n, 0, 'سجل التشغيل داخل المعاملة تراجع');
        const failure = db.prepare('SELECT migration_id, code FROM migration_failures ORDER BY id DESC LIMIT 1').get();
        assert.equal(failure.migration_id, '007-relational-core');
        assert.equal(failure.code, 'MIGRATION_REJECTED');
        const backups = readdirSync(path.join(dir, 'legacy')).filter(name => name.includes('.pre-v5-') && name.endsWith('.bak'));
        assert.equal(backups.length, 1, 'النسخة موجودة حتى بعد فشل الترقية');
        db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
