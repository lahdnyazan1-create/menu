import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';
import {
    validateImport, applyImportOps, buildExport,
    IMPORT_MAX_BYTES, IMPORT_MAX_RECORDS
} from '../js/ops/domain/import-schema.js';

const baseState = {
    categories: [{ id: 'c1', name: 'تصنيف قديم' }],
    products: [{ id: 'p1', name: 'صنف قديم', cat: 'c1', prices: { 'عادي': 1000 } }]
};

const validImport = {
    schema: 'lamsa.import',
    version: 2,
    data: {
        categories: [{ id: 'c1', name: 'ساندويتش' }],
        products: [
            { id: 'p1', name: 'شاورما', cat: 'c1', prices: { 'عادي': 2500 } },
            { id: 'p2', name: 'برجر', cat: 'c1', prices: { 'عادي': 3000 } }
        ],
        items: [{ id: 'i1', name: 'لحم', unit: 'كغ', unitCost: 40 }],
        recipes: [{ productId: 'p1', lines: [{ itemId: 'i1', qty: 2 }] }]
    }
};

const codes = report => report.errors.map(error => error.code);

test('import: ملف صالح يُخطَّط بدقة دون تعديل الحالة (dry-run نقي)', () => {
    const before = JSON.parse(JSON.stringify(baseState));
    const report = validateImport(validImport, { currentState: baseState });
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.equal(report.plan.additions, 3);
    assert.equal(report.plan.updates, 2);
    assert.deepEqual(baseState, before, 'التحقق لا يعدّل الحالة');

    const next = applyImportOps(baseState, report.ops);
    assert.equal(next.products.find(p => p.id === 'p1').name, 'شاورما');
    assert.equal(next.products.find(p => p.id === 'p2').prices['عادي'], 3000);
    assert.equal(next.items.length, 1);
});

test('import: صيغة قديمة v1 تُرحَّل صراحةً وتتجاهل البيانات المالية', () => {
    const report = validateImport({ products: [{ id: 'p9', name: 'قديم', price: 750 }], sales: [{ id: 's1', total: 1 }] }, { currentState: {} });
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.equal(report.version, 1);
    assert.deepEqual(report.ops[0].payload.prices, { 'عادي': 750 });
    assert.equal(report.ops.some(op => op.store === 'sales'), false);
    assert.equal(report.skipped[0].code, 'LEGACY_STORE_SKIPPED');
    assert.ok(report.warnings.some(w => w.code === 'FIELD_IGNORED'));
});

test('import: رفض JSON تالف والحقول والمخازن والخصائص الخطرة', () => {
    assert.equal(validateImport('{oops', { currentState: {} }).ok, false);
    assert.deepEqual(codes(validateImport({ schema: 'lamsa.import', version: 2, data: { sales: [] } }, { currentState: {} })), ['UNKNOWN_STORE']);
    const unknownField = validateImport({ schema: 'lamsa.import', version: 2, data: { products: [{ id: 'p1', name: 'x', prices: {}, role: 'admin' }] } }, { currentState: {} });
    assert.ok(codes(unknownField).includes('UNKNOWN_FIELD'));
    const dangerous = validateImport('{"schema":"lamsa.import","version":2,"data":{"products":[{"id":"p1","name":"x","prices":{},"__proto__":{"admin":true}}]}}', { currentState: {} });
    assert.ok(codes(dangerous).includes('DANGEROUS_PROPERTY'));
    const deep = { schema: 'lamsa.import', version: 2, data: { products: [{ id: 'p1', name: 'x', prices: {}, extraData: {} }] } };
    let node = deep.data.products[0].extraData;
    for (let i = 0; i < 12; i += 1) { node.next = {}; node = node.next; }
    assert.ok(codes(validateImport(deep, { currentState: {} })).includes('TOO_DEEP'));
});

test('import: رفض التكرار والمراجع المعلّقة والنسخ غير المدعومة والقيم المالية', () => {
    const dup = validateImport({ schema: 'lamsa.import', version: 2, data: { products: [
        { id: 'p1', name: 'أ', prices: {} }, { id: 'p1', name: 'ب', prices: {} }
    ] } }, { currentState: {} });
    assert.ok(codes(dup).includes('DUPLICATE_ID'));

    const badRefs = validateImport({ schema: 'lamsa.import', version: 2, data: { products: [
        { id: 'p1', name: 'أ', cat: 'missing', prices: {} }
    ], recipes: [{ productId: 'ghost', lines: [{ itemId: 'missing', qty: 1 }] }] } }, { currentState: {} });
    assert.ok(codes(badRefs).includes('UNKNOWN_REFERENCE'));

    const badVersion = validateImport({ schema: 'lamsa.import', version: 99, data: {} }, { currentState: {} });
    assert.ok(codes(badVersion).includes('UNSUPPORTED_VERSION'));

    const financial = validateImport({ schema: 'lamsa.import', version: 2, data: { products: [{ id: 'p1', name: 'x', prices: { 'عادي': -5 }, balance: 9999 }] } }, { currentState: {} });
    assert.ok(codes(financial).includes('UNKNOWN_FIELD'));
    assert.ok(codes(financial).includes('INVALID_NUMBER'));
});

test('import: حدود الحجم وعدد السجلات والنصوص والتفاعل', () => {
    const huge = { schema: 'lamsa.import', version: 2, data: { categories: [{ id: 'c1', name: 'x'.repeat(IMPORT_MAX_BYTES) }] } };
    assert.ok(codes(validateImport(huge, { currentState: {} })).includes('STRING_TOO_LONG') || codes(validateImport(huge, { currentState: {} })).includes('FILE_TOO_LARGE'));

    const many = { schema: 'lamsa.import', version: 2, data: { products: Array.from({ length: IMPORT_MAX_RECORDS + 1 }, (_, i) => ({ id: `p${i}`, name: 'x', prices: {} })) } };
    assert.ok(codes(validateImport(many, { currentState: {} })).includes('TOO_MANY_RECORDS'));

    const longArray = { schema: 'lamsa.import', version: 2, data: { products: [{ id: 'p1', name: 'x', prices: {}, extras: Array.from({ length: 600 }, (_, i) => ({ id: i })) }] } };
    assert.ok(codes(validateImport(longArray, { currentState: {} })).includes('ARRAY_TOO_LONG'));
});

test('import: التصدير لا يسرّب المبيعات أو الإعدادات أو الترخيص', () => {
    const exported = buildExport({
        products: baseState.products,
        sales: [{ id: 's1', total: 999 }],
        settings: { vatRate: 17 },
        tenant: { license: { endsAt: '2099-01-01' } },
        auditLog: [{ id: 'a1' }],
        devices: [{ id: 'd1', key: 'secret' }],
        meta: { importedAt: 'x' }
    });
    assert.equal(exported.schema, 'lamsa.import');
    assert.equal(exported.version, 2);
    assert.equal(exported.data.sales, undefined);
    assert.equal(exported.data.settings, undefined);
    assert.equal(exported.data.tenant, undefined);
    assert.equal(exported.data.auditLog, undefined);
    assert.equal(exported.data.devices, undefined);
    assert.equal(exported.data.products.length, 1);
});

test('import API: معاينة صالحة لا تكتب شيئاً، وملف خاطئ/كبير يُرفض كاملاً', async () => {
    const t = await bootTenant();
    try {
        const seed = await t.call('POST', '/api/commit', {
            idempotencyKey: 'import-seed',
            ops: [
                { type: 'set', store: 'categories', id: 'c1', payload: { name: 'قديم' } },
                { type: 'set', store: 'products', id: 'p1', payload: { name: 'قديم', cat: 'c1', prices: { 'عادي': 1000 } } }
            ]
        });
        assert.equal(seed.status, 200);
        const before = await t.call('GET', '/api/state?since=0&limit=1000');
        const beforeDocs = JSON.stringify(before.body.docs);

        const preview = await t.call('POST', '/api/import/preview', { json: JSON.stringify(validImport) });
        assert.equal(preview.status, 200);
        assert.equal(preview.body.dryRun, true);
        assert.equal(preview.body.plan.additions, 3);
        assert.equal((await t.call('GET', '/api/state?since=0&limit=1000')).body.docs.length, before.body.docs.length);

        const invalid = await t.call('POST', '/api/import/preview', { json: JSON.stringify({ schema: 'lamsa.import', version: 2, data: { products: [{ id: 'p1', name: 'x', prices: {}, hidden: 1 }] } }) });
        assert.equal(invalid.status, 422);
        assert.equal(invalid.body.error, 'IMPORT_INVALID');
        assert.equal(JSON.stringify((await t.call('GET', '/api/state?since=0&limit=1000')).body.docs), beforeDocs);

        const oversized = await t.call('POST', '/api/import/preview', { json: 'x'.repeat(IMPORT_MAX_BYTES + 10) });
        assert.equal(oversized.status, 413);
        assert.equal(oversized.body.error, 'FILE_TOO_LARGE');

        assert.equal((await t.call('POST', '/api/import/preview', {})).body.error, 'IMPORT_REQUIRED');
    } finally { await t.stop(); }
});

test('import API: لا تطبيق بلا نسخة أمان موثقة', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/commit', { idempotencyKey: 'import-nobackup', ops: [
            { type: 'set', store: 'products', id: 'p1', payload: { name: 'قبل', prices: { 'عادي': 1 } } }
        ] });
        const none = await t.call('POST', '/api/import/apply', { json: JSON.stringify(validImport) });
        assert.equal(none.status, 400);
        assert.equal(none.body.error, 'BACKUP_REQUIRED');

        const bogus = await t.call('POST', '/api/import/apply', { json: JSON.stringify(validImport), backupName: 'not-a-backup.sqlite' });
        assert.equal(bogus.status, 400);
        assert.equal((await t.call('GET', '/api/state?since=0&limit=1000')).body.docs.find(d => d.id === 'p1').data.name, 'قبل');
    } finally { await t.stop(); }
});

test('import API: نسخة موثقة + تطبيق ذرّي + تدقيق + إعادة الإرسال idempotent', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/commit', { idempotencyKey: 'import-apply-seed', ops: [
            { type: 'set', store: 'categories', id: 'c1', payload: { name: 'قديم' } },
            { type: 'set', store: 'products', id: 'p1', payload: { name: 'قديم', cat: 'c1', prices: { 'عادي': 1000 } } }
        ] });
        const created = await t.call('POST', '/api/backup', {});
        assert.equal(created.status, 200);
        const backupName = created.body.backup.name;
        const verified = await t.call('POST', '/api/backups/verify', { name: backupName });
        assert.equal(verified.body.ok, true);

        const json = JSON.stringify(validImport);
        const applied = await t.call('POST', '/api/import/apply', { json, backupName });
        assert.equal(applied.status, 200, JSON.stringify(applied.body));
        assert.equal(applied.body.applied, true);
        assert.equal(applied.body.plan.additions + applied.body.plan.updates > 0, true);

        const after = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(after.body.docs.find(d => d.id === 'p1').data.name, 'شاورما');
        assert.ok(after.body.docs.find(d => d.id === 'p2'));
        assert.ok(after.body.docs.find(d => d.id === 'i1'));

        const replay = await t.call('POST', '/api/import/apply', { json, backupName });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);

        const audit = t.service.db().listAudit({ limit: 20 });
        const entry = audit.find(item => item.action === 'import.apply');
        assert.ok(entry, 'يجب تسجيل تدقيق الاستيراد');
        assert.equal(entry.meta.backup, backupName);
    } finally { await t.stop(); }
});

test('import: فشل التطبيق الذرّي لا يترك كتابة جزئية (rollback)', async () => {
    const t = await bootTenant();
    try {
        const db = t.service.db();
        await t.call('POST', '/api/commit', { idempotencyKey: 'rollback-seed', ops: [
            { type: 'set', store: 'products', id: 'p1', payload: { name: 'قبل', prices: { 'عادي': 1 } } },
            { type: 'set', store: 'products', id: 'p2', payload: { name: 'قبل', prices: { 'عادي': 1 } } }
        ] });
        const p1 = db.getDoc('products', 'p1');
        const p2 = db.getDoc('products', 'p2');
        const result = db.applyCommit({
            idempotencyKey: 'rollback-test',
            ops: [
                { type: 'set', store: 'products', id: 'p1', payload: { name: 'بعد', prices: { 'عادي': 2 } }, baseVersion: p1.version },
                { type: 'set', store: 'products', id: 'p2', payload: { name: 'بعد', prices: { 'عادي': 2 } }, baseVersion: p2.version + 5 }
            ],
            atomic: true
        });
        assert.ok(result.conflicts.length > 0);
        assert.equal(db.getDoc('products', 'p1').data.name, 'قبل', 'لا كتابة جزئية للسجل الأول');
    } finally { await t.stop(); }
});

test('import API: المستخدم بلا صلاحية settings.manage لا يقرأ ولا يطبّق', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/users', {
            name: 'كاشير', email: 'cashier-import@example.com', password: 'cashier-pass-123', role: 'cashier'
        });
        assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));
        const ownerToken = t.token;
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-import@example.com', password: 'cashier-pass-123' });
        assert.ok(login.body.token, JSON.stringify(login.body));
        t.setToken(login.body.token);
        const deniedPreview = await t.call('POST', '/api/import/preview', { json: JSON.stringify(validImport) });
        assert.equal(deniedPreview.status, 403);
        const deniedApply = await t.call('POST', '/api/import/apply', { json: JSON.stringify(validImport) });
        assert.equal(deniedApply.status, 403);
        t.setToken(ownerToken);
    } finally { await t.stop(); }
});
