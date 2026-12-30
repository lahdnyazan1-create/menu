import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { bootTenant, tenantConfig, DEVICE_KEY, silent } from './support/tenant-fixture.mjs';
import { DEFAULT_PLANS } from '../js/platform/plans.js';
import { hashPassword } from '../platform-service/auth.mjs';
import { SCHEMA_VERSION } from '../platform-service/db.mjs';

const ops = (store, id, payload, extra = {}) => [{ type: 'set', store, id, payload, ...extra }];

test('service: الصحة عامة، والبيانات المحمية تتطلب مفتاح جهاز وجلسة', async () => {
    const t = await bootTenant();
    try {
        const health = await fetch(`${t.base}/health`).then(r => r.json());
        assert.equal(health.ok, true);
        assert.equal(health.provisioned, true);
        assert.equal(health.storage, 'local-sqlite');

        const noDevice = await fetch(`${t.base}/api/state`).then(r => r.json());
        assert.equal(noDevice.error, 'UNAUTHORIZED');

        const noSession = await t.rawCall('GET', '/api/state');
        assert.equal(noSession.status, 401);
        assert.equal(noSession.body.error, 'UNAUTHENTICATED');

        const state = await t.call('GET', '/api/state');
        assert.equal(state.status, 200);
        assert.equal(state.body.docs.length, 0);
    } finally { await t.stop(); }
});

test('service: تسجيل الدخول بكلمة مرور خاطئة يُرفض، والصحيحة تعطي جلسة', async () => {
    const t = await bootTenant();
    try {
        const bad = await t.rawCall('POST', '/api/auth/login', { email: 'owner@example.com', password: 'wrong-password-1' });
        assert.equal(bad.status, 401);

        const good = await t.login();
        assert.equal(good.status, 200);
        assert.equal(good.body.user.role, 'owner');
        assert.ok(good.body.token.length > 40);
        assert.equal(good.body.user.passwordHash, undefined);

        const forged = await t.rawCall('GET', '/api/me', undefined, { authorization: 'Bearer abc.def' });
        assert.equal(forged.status, 401);
    } finally { await t.stop(); }
});

test('service: كتابة ذرّية + idempotency', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        const first = await t.call('POST', '/api/commit', { idempotencyKey: 'k-1', ops: ops('sales', 's1', { number: 'INV-1', total: 2800 }) });
        assert.equal(first.status, 200);
        assert.equal(first.body.applied.length, 1);

        const retry = await t.call('POST', '/api/commit', { idempotencyKey: 'k-1', ops: ops('sales', 's1', { number: 'INV-1', total: 2800 }) });
        assert.equal(retry.body.duplicates.length, 1);
        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.docs.length, 1);
        assert.equal(state.body.docs[0].version, 1);
    } finally { await t.stop(); }
});

test('service: تعارض النسخة يُرفض والبيانات الصحيحة تبقى', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/commit', { idempotencyKey: 'c1', ops: ops('branches', 'b1', { name: 'الفرع أ' }) });
        await t.call('POST', '/api/commit', { idempotencyKey: 'c2', ops: ops('branches', 'b1', { name: 'الفرع ب' }, { baseVersion: 1 }) });
        const stale = await t.call('POST', '/api/commit', { idempotencyKey: 'c3', ops: ops('branches', 'b1', { name: 'قديم' }, { baseVersion: 1 }) });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.conflicts.length, 1);
        const doc = await t.service.db().getDoc('branches', 'b1');
        assert.equal(doc.data.name, 'الفرع ب');
        assert.equal(doc.version, 2);
    } finally { await t.stop(); }
});

test('service: السجلات المالية لا تتكرر ولا تُعدّل', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await t.call('POST', '/api/commit', { idempotencyKey: 'sale-a', ops: ops('sales', 's1', { total: 1000 }, { appendOnly: true }) });
        const dup = await t.call('POST', '/api/commit', { idempotencyKey: 'sale-b', ops: ops('sales', 's1', { total: 1000 }, { appendOnly: true }) });
        assert.equal(dup.body.duplicates.length, 1);
        const diff = await t.call('POST', '/api/commit', { idempotencyKey: 'sale-c', ops: ops('sales', 's1', { total: 9999 }, { appendOnly: true }) });
        assert.equal(diff.body.applied.length, 0);
        const doc = await t.service.db().getDoc('sales', 's1');
        assert.equal(doc.data.total, 1000);
    } finally { await t.stop(); }
});

test('service: صلاحيات المستخدم تُفرض على السيرفر (كاشير لا يعدّل القائمة)', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        const created = await t.call('POST', '/api/users', {
            email: 'cashier@example.com', name: 'كاشير', role: 'cashier', password: 'cashier-pass-123'
        });
        assert.equal(created.status, 201);
        assert.ok(created.body.user.permissions.includes('sales.create'));
        assert.ok(!created.body.user.permissions.includes('menu.manage'));

        const cashierSession = await t.login('cashier@example.com', 'cashier-pass-123');
        assert.equal(cashierSession.status, 200);

        // الكاشير يبيع بنجاح
        const sale = await t.call('POST', '/api/commit', { idempotencyKey: 'cash-1', ops: ops('sales', 's2', { total: 500 }) });
        assert.equal(sale.status, 200);

        // لكنه لا يستطيع تعديل الأصناف أو قراءة سجل التدقيق
        const product = await t.call('POST', '/api/commit', { idempotencyKey: 'cash-2', ops: ops('products', 'p1', { name: 'شاورما' }) });
        assert.equal(product.status, 403);
        assert.equal(product.body.error, 'PERMISSION_DENIED');
        assert.equal(product.body.permission, 'menu.manage');

        const audit = await t.call('GET', '/api/audit');
        assert.equal(audit.status, 403);

        const created2 = await t.call('POST', '/api/users', { email: 'x@y.com', name: 'x', role: 'manager', password: 'password-1234' });
        assert.equal(created2.status, 403);
    } finally { await t.stop(); }
});

test('service: الميزة غير المشمولة تُرفض على السيرفر حتى لو أرسلها العميل', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', features: { inventory: false } });
    const t = await bootTenant({ config, serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        const sale = await t.call('POST', '/api/commit', { idempotencyKey: 'x1', ops: ops('sales', 's1', { total: 10 }) });
        assert.equal(sale.status, 200);

        const stock = await t.call('POST', '/api/commit', { idempotencyKey: 'x2', ops: ops('stockMoves', 'm1', { qty: 5 }) });
        assert.equal(stock.status, 403);
        assert.equal(stock.body.error, 'FEATURE_NOT_ENTITLED');

        const items = await t.call('POST', '/api/commit', { idempotencyKey: 'x3', ops: ops('items', 'i1', { name: 'دجاج' }) });
        assert.equal(items.status, 403);
    } finally { await t.stop(); }
});

test('service: الترخيص المنتهي يوقف الكتابة ويسمح بالقراءة', async () => {
    const config = tenantConfig({
        tenantId: 'test-restaurant',
        license: {
            startsAt: new Date(Date.now() - 400 * 86400000).toISOString(),
            endsAt: new Date(Date.now() - 10 * 86400000).toISOString(),
            graceDays: 0
        }
    });
    const t = await bootTenant({ config, serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        const write = await t.call('POST', '/api/commit', { idempotencyKey: 'e1', ops: ops('sales', 's1', { total: 10 }) });
        assert.equal(write.status, 403);
        assert.equal(write.body.error, 'LICENSE_INACTIVE');

        const read = await t.call('GET', '/api/state');
        assert.equal(read.status, 200, 'القراءة والتصدير يبقيان متاحين');

        const health = await fetch(`${t.base}/health`).then(r => r.json());
        assert.equal(health.license, 'expired');
    } finally { await t.stop(); }
});

test('service: إيقاف المطعم من المنصة يمنع الكتابة فوراً', async () => {
    const t = await bootTenant();
    try {
        const suspended = await t.applyConfig(tenantConfig({ tenantId: 'test-restaurant', status: 'suspended' }));
        assert.equal(suspended.status, 200);
        const write = await t.call('POST', '/api/commit', { idempotencyKey: 's1', ops: ops('sales', 's1', { total: 10 }) });
        assert.equal(write.status, 403);
        assert.equal(write.body.error, 'TENANT_INACTIVE');
    } finally { await t.stop(); }
});

test('service: إعداد غير موقّع أو بمفتاح آخر يُرفض', async () => {
    const t = await bootTenant();
    try {
        const unsigned = await t.applyConfig(tenantConfig({ tenantId: 'test-restaurant' }), { signIt: false });
        assert.equal(unsigned.status, 403);
        assert.equal(unsigned.body.error, 'BAD_SIGNATURE');

        const { generatePlatformKeyPair, signTenantConfig } = await import('../platform-service/config.mjs');
        const evil = generatePlatformKeyPair();
        const forged = signTenantConfig(tenantConfig({ tenantId: 'test-restaurant', features: { aiAssistant: true } }), evil.privateKey);
        const rejected = await t.rawCall('POST', '/api/platform/config', { config: forged });
        assert.equal(rejected.status, 403);

        const wrongTenant = signTenantConfig(tenantConfig({ tenantId: 'other-restaurant' }), t.keys.privateKey);
        const wrong = await t.rawCall('POST', '/api/platform/config', { config: wrongTenant });
        assert.equal(wrong.status, 400);
    } finally { await t.stop(); }
});

test('service: لا يمكن التراجع إلى إعداد أقدم (replay)', async () => {
    const t = await bootTenant();
    try {
        const newer = tenantConfig({ tenantId: 'test-restaurant' });
        newer.issuedAt = new Date(Date.now() + 60000).toISOString();
        const applied = await t.applyConfig(newer);
        assert.equal(applied.status, 200);
        const stale = await t.applyConfig(tenantConfig({ tenantId: 'test-restaurant' }));
        assert.equal(stale.status, 409);
        assert.equal(stale.body.error, 'STALE_CONFIG');
    } finally { await t.stop(); }
});

test('service: الخدمة غير المجهّزة ترفض الكتابة', async () => {
    const t = await bootTenant({ applyConfig: false });
    // لم نطبّق إعداداً: نتحقق أن الوضع واضح
    const health = await fetch(`${t.base}/health`).then(r => r.json());
    assert.equal(health.provisioned, false);
    const write = await t.call('POST', '/api/commit', { idempotencyKey: 'n1', ops: ops('sales', 's1', { total: 1 }) });
    assert.equal(write.status, 403);
    assert.equal(write.body.error, 'CONFIG_REQUIRED');
    await t.stop();
});

test('service: حدود المستخدمين والأصناف تُفرض على السيرفر', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { users: 2, products: 2 } });
    const t = await bootTenant({ config });
    try {
        const h = await hashPassword('password-1234');
        t.service.db().createUser({ email: 'u1@example.com', name: 'u1', role: 'cashier', permissions: ['pos.use', 'sales.create'], passwordHash: h.hash, salt: h.salt });
        const over = await t.call('POST', '/api/users', { email: 'u2@example.com', name: 'u2', role: 'cashier', password: 'password-1234' });
        assert.equal(over.status, 409, 'مالك + مستخدم = الحد');

        await t.call('POST', '/api/commit', { idempotencyKey: 'p1', ops: ops('products', 'p1', { name: 'أ' }) });
        await t.call('POST', '/api/commit', { idempotencyKey: 'p2', ops: ops('products', 'p2', { name: 'ب' }) });
        const third = await t.call('POST', '/api/commit', { idempotencyKey: 'p3', ops: ops('products', 'p3', { name: 'ج' }) });
        assert.equal(third.status, 409);
        assert.equal(third.body.error, 'LIMIT_EXCEEDED');
    } finally { await t.stop(); }
});

test('service: النسخ الاحتياطي والتحقق والبصمة والاستعادة الآمنة', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/commit', { idempotencyKey: 'b1', ops: ops('items', 'i1', { name: 'دجاج', qty: 10 }) });
        const backup = await t.call('POST', '/api/backup');
        assert.equal(backup.status, 200);
        assert.equal(backup.body.backup.integrity, 'ok');
        assert.match(backup.body.backup.checksum, /^[a-f0-9]{64}$/);
        assert.equal(backup.body.backup.schemaVersion, SCHEMA_VERSION);

        const listed = await t.call('GET', '/api/backups');
        assert.equal(listed.status, 200);
        assert.equal(listed.body.backups[0].checksum, backup.body.backup.checksum);
        assert.equal(listed.body.backups[0].integrity, 'ok');

        const verified = await t.call('POST', '/api/backups/verify', { name: backup.body.backup.name });
        assert.equal(verified.status, 200);
        assert.equal(verified.body.ok, true);
        assert.equal(verified.body.checksum, backup.body.backup.checksum);

        await t.call('POST', '/api/commit', { idempotencyKey: 'b2', ops: ops('items', 'i1', { name: 'دجاج', qty: 0 }, { baseVersion: 1 }) });
        const restore = await t.call('POST', '/api/restore', { name: backup.body.backup.name });
        assert.equal(restore.status, 200);
        assert.equal(restore.body.integrity, 'ok');
        assert.ok(restore.body.safety?.name?.startsWith('safety-'));
        const doc = await t.service.db().getDoc('items', 'i1');
        assert.equal(doc.data.qty, 10);

        const audit = await t.call('GET', '/api/audit');
        assert.ok(audit.body.entries.length >= 4);
    } finally { await t.stop(); }
});

test('service: نسخة معدّلة تُرفض ولا تُستعاد', async () => {
    const t = await bootTenant();
    try {
        const backup = await t.call('POST', '/api/backup');
        const file = backup.body.backup.file;
        appendFileSync(file, Buffer.from('tampered'));
        const restore = await t.call('POST', '/api/restore', { name: backup.body.backup.name });
        assert.equal(restore.status, 409);
        assert.equal(restore.body.error, 'BACKUP_CHECKSUM_MISMATCH');
    } finally { await t.stop(); }
});

test('service: عزل المستأجرين ومفتاح الجهاز', async () => {
    const a = await bootTenant({ tenantId: 'restaurant-a' });
    const b = await bootTenant({ tenantId: 'restaurant-b' });
    try {
        await a.call('POST', '/api/commit', { idempotencyKey: 'a1', ops: ops('products', 'p1', { name: 'خاص بأ' }) });
        const cross = await a.call('GET', '/api/state', undefined, { 'x-tenant-id': 'restaurant-b' });
        assert.equal(cross.status, 403);
        assert.equal(cross.body.error, 'TENANT_MISMATCH');

        const bState = await b.call('GET', '/api/state');
        assert.equal(bState.body.docs.length, 0);

        const wrongKey = await fetch(`${a.base}/api/state`, { headers: { 'x-device-key': 'wrong-key', authorization: `Bearer ${a.token}` } });
        assert.equal(wrongKey.status, 401);
    } finally { await a.stop(); await b.stop(); }
});

test('service: 20 كتابة متوازية لا تفقد شيئاً', async () => {
    const t = await bootTenant();
    try {
        const results = await Promise.all(Array.from({ length: 20 }, (_, i) => t.call('POST', '/api/commit', {
            idempotencyKey: `par-${i}`,
            ops: ops('customers', 'shared', { seq: i })
        })));
        assert.ok(results.every(r => r.status === 200));
        const doc = await t.service.db().getDoc('customers', 'shared');
        assert.equal(doc.version, 20);
        const state = await t.call('GET', '/api/state?since=0');
        assert.equal(state.body.cursor, 20);
    } finally { await t.stop(); }
});
