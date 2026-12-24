// اختبار تكامل حقيقي: محرك المزامنة ↔ خدمة SQLite على القرص
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant, tenantConfig } from './support/tenant-fixture.mjs';
import { createSyncEngine, createMemorySyncStorage } from '../js/platform/sync.js';

async function startDoctor(opts = {}) {
    return bootTenant({
        tenantId: 'dar-alsham',
        config: tenantConfig({ tenantId: 'dar-alsham' }),
        serviceOptions: { allowLegacyFinancialWrites: true },
        ...opts
    });
}

function engineFor(t, deviceId, storage = createMemorySyncStorage()) {
    return createSyncEngine({
        storage,
        transport: t.transport(),
        tenantId: 'dar-alsham',
        deviceId,
        maxRetries: 3,
        baseDelayMs: 1
    });
}

test('e2e: بيع أوفلاين ثم مزامنة عند عودة الخدمة دون تكرار', async () => {
    const first = await startDoctor();
    const dataDir = first.dataDir;
    const storage = createMemorySyncStorage();
    const offlineEngine = engineFor(first, 'pos-1', storage);

    // الجهاز يعمل بينما الخدمة متوقفة
    await first.closeService();
    await offlineEngine.enqueue({
        type: 'set', store: 'sales', id: 'sale-1',
        payload: { number: 'INV-1001', total: 4400, lines: [{ sku: 'p1', qty: 2, price: 2200 }] }
    });
    const offline = await offlineEngine.syncNow();
    assert.equal(offline.ok, false, 'الفشل لا يرمي استثناء');
    assert.equal(offlineEngine.snapshot().queue.length, 1);
    assert.equal(offlineEngine.snapshot().status, 'error');

    // إعادة تشغيل الخدمة على نفس مجلد البيانات
    const second = await startDoctor({ dataDir, cleanup: true });
    const onlineEngine = engineFor(second, 'pos-1', storage);
    const synced = await onlineEngine.syncNow({ pullFirst: false });
    assert.equal(synced.ok, true);
    assert.equal(synced.pushed, 1);
    assert.equal(onlineEngine.snapshot().queue.length, 0);

    const docs = await second.service.db().state({ since: 0 });
    assert.equal(docs.docs.length, 1);
    assert.equal(docs.docs[0].data.number, 'INV-1001');
    await second.stop();
});

test('e2e: إعادة إرسال نفس البيع بعد انقطاع الرد لا تنشئ بيعاً مكرراً', async () => {
    const t = await startDoctor();
    try {
        const transport = t.transport();
        const ops = [{
            key: 'op_fixed_1', type: 'set', store: 'sales', id: 'sale-9',
            payload: { number: 'INV-9', total: 1000 }, appendOnly: true
        }];
        const first = await transport.push({ ops, deviceId: 'pos-1' });
        assert.deepEqual(first.applied, ['op_fixed_1']);

        const retry = await transport.push({ ops, deviceId: 'pos-1' });
        assert.deepEqual(retry.duplicates, ['op_fixed_1'], 'الخادم يعرف أنها مكرّرة');

        const state = await transport.pull({ cursor: 0 });
        assert.equal(state.changes.length, 1, 'بيع واحد فقط');
        assert.equal(state.changes[0].data.total, 1000);
    } finally { await t.stop(); }
});

test('e2e: جهاز ثانٍ يسحب تغييرات الجهاز الأول', async () => {
    const t = await startDoctor();
    try {
        const pos = engineFor(t, 'pos-1');
        await pos.enqueue({ type: 'set', store: 'products', id: 'p1', payload: { name: 'شاورما', price: 2800 } });
        await pos.syncNow({ pullFirst: false });

        const manager = engineFor(t, 'manager-1');
        const pulled = await manager.syncNow({ pullFirst: true });
        assert.equal(pulled.pulled, 1);

        const changes = [];
        const watcher = createSyncEngine({
            storage: createMemorySyncStorage(),
            transport: t.transport(),
            tenantId: 'dar-alsham',
            deviceId: 'kitchen-1',
            onChanges: list => changes.push(...list)
        });
        await watcher.pullOnce();
        assert.equal(changes.length, 1);
        assert.equal(changes[0].store, 'products');
        assert.equal(changes[0].data.name, 'شاورما');
    } finally { await t.stop(); }
});

test('e2e: تعارض النسخ يُكتشف ويُعرض ولا يفسد بيانات السيرفر', async () => {
    const t = await startDoctor();
    try {
        const a = engineFor(t, 'pos-a');
        const b = engineFor(t, 'pos-b');

        await a.enqueue({ type: 'set', store: 'branches', id: 'main', payload: { name: 'الفرع أ', phone: '111' } });
        await a.syncNow({ pullFirst: false });

        await b.pullOnce();
        assert.equal(b.snapshot().cursor > 0, true);

        await a.enqueue({ type: 'set', store: 'branches', id: 'main', payload: { name: 'الفرع أ', phone: '222' }, baseVersion: 1 });
        await a.syncNow({ pullFirst: false });

        await b.enqueue({ type: 'set', store: 'branches', id: 'main', payload: { name: 'الفرع أ', phone: '333' }, baseVersion: 1 });
        const result = await b.syncNow({ pullFirst: false });
        assert.equal(result.conflicts.length, 1);
        assert.equal(b.snapshot().conflicts.length, 1);
        assert.equal(b.snapshot().conflicts[0].id, 'main');

        const doc = await t.service.db().getDoc('branches', 'main');
        assert.equal(doc.data.phone, '222', 'البيانات الحديثة لم تُستبدل');
        assert.equal(doc.version, 2);
    } finally { await t.stop(); }
});

test('e2e: بقاء البيانات بعد إعادة التشغيل والنسخ الاحتياطي', async () => {
    const first = await startDoctor();
    const dataDir = first.dataDir;
    const engine = engineFor(first, 'pos-1');
    await engine.enqueue({ type: 'set', store: 'items', id: 'i1', payload: { name: 'دجاج', qty: 12 } });
    await engine.syncNow({ pullFirst: false });
    const backup = await first.transport().backup();
    assert.equal(backup.backup.integrity, 'ok');
    assert.match(backup.backup.checksum, /^[a-f0-9]{64}$/);
    await first.closeService();

    const second = await startDoctor({ dataDir });
    try {
        const doc = await second.service.db().getDoc('items', 'i1');
        assert.equal(doc.data.qty, 12);

        const transport = second.transport();
        const before = await transport.pull({ cursor: 0 });
        assert.equal(before.changes.length, 1);
        const restored = await transport.restore(backup.backup.name);
        assert.equal(restored.integrity, 'ok');
        assert.ok(restored.safety?.name?.startsWith('safety-'));
        const after = await transport.pull({ cursor: 0 });
        assert.equal(after.changes.length, 1);
        assert.equal(after.changes[0].data.qty, 12);
    } finally { await second.stop(); }
});

test('e2e: مفتاح جهاز خاطئ أو مستأجر آخر أو جلسة منتهية لا يصل للبيانات', async () => {
    const t = await startDoctor();
    try {
        const { createLocalTransport } = await import('../js/ops/connect/local-transport.js');
        const wrongKey = createLocalTransport({ baseUrl: t.base, deviceKey: 'wrong-key', tenantId: 'dar-alsham', token: t.token });
        await assert.rejects(() => wrongKey.pull({ cursor: 0 }), err => err.status === 401);

        const wrongTenant = createLocalTransport({ baseUrl: t.base, deviceKey: 'test-device-key-0123456789', tenantId: 'restaurant-b', token: t.token });
        await assert.rejects(() => wrongTenant.pull({ cursor: 0 }), err => err.status === 403 && err.code === 'TENANT_MISMATCH');

        const noSession = createLocalTransport({ baseUrl: t.base, deviceKey: 'test-device-key-0123456789', tenantId: 'dar-alsham' });
        await assert.rejects(() => noSession.pull({ cursor: 0 }), err => err.status === 401);
    } finally { await t.stop(); }
});

test('e2e: مزامنة دفعة كبيرة (55 عملية) على دفعات', async () => {
    const t = await startDoctor();
    try {
        const engine = engineFor(t, 'pos-1');
        for (let i = 0; i < 55; i += 1) {
            await engine.enqueue({ type: 'set', store: 'sales', id: `sale-${i}`, payload: { number: `INV-${i}`, total: 100 + i } });
        }
        const result = await engine.syncNow({ pullFirst: false });
        assert.equal(result.ok, true);
        assert.equal(engine.snapshot().queue.length, 0);
        const docs = await t.service.db().state({ since: 0 });
        assert.equal(docs.docs.length, 55);
    } finally { await t.stop(); }
});

test('e2e: الترخيص المنتهي يمنع مزامنة البيع على السيرفر (لا يُقبل محلياً)', async () => {
    const expired = tenantConfig({
        tenantId: 'dar-alsham',
        license: {
            startsAt: new Date(Date.now() - 400 * 86400000).toISOString(),
            endsAt: new Date(Date.now() - 5 * 86400000).toISOString(),
            graceDays: 0
        }
    });
    const t = await bootTenant({
        tenantId: 'dar-alsham',
        config: expired,
        serviceOptions: { allowLegacyFinancialWrites: true }
    });
    try {
        const engine = engineFor(t, 'pos-1');
        await engine.enqueue({ type: 'set', store: 'sales', id: 's1', payload: { total: 100 } });
        const result = await engine.syncNow({ pullFirst: false });
        assert.equal(result.ok, false);
        const docs = await t.service.db().state({ since: 0 });
        assert.equal(docs.docs.length, 0, 'لم يُكتب أي بيع');
        // الطابور محفوظ للتنفيذ بعد تجديد الترخيص
        const renewed = await t.applyConfig(tenantConfig({ tenantId: 'dar-alsham' }));
        assert.equal(renewed.status, 200);
        const again = await engine.syncNow({ pullFirst: false });
        assert.equal(again.ok, true);
        assert.equal((await t.service.db().state({ since: 0 })).docs.length, 1);
    } finally { await t.stop(); }
});
