import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncEngine, createMemorySyncStorage, SYNC_STATE, newKey } from '../js/platform/sync.js';
import { createSyncStore, applyPush, applyPull, getDoc } from '../js/platform/sync-server.js';

function op(over = {}) {
    return { key: newKey('op'), type: 'set', store: 'products', id: 'p1', payload: { name: 'صنف' }, baseVersion: null, ...over };
}

test('sync: الطابور يُحفظ قبل الإرسال ولا يُفقد عند إعادة التشغيل', async () => {
    const storage = createMemorySyncStorage();
    const engine = createSyncEngine({ storage, tenantId: 't1' });
    await engine.enqueue({ type: 'set', store: 'products', id: 'p1', payload: { name: 'A' } });
    await engine.enqueue({ type: 'set', store: 'products', id: 'p2', payload: { name: 'B' } });
    assert.equal(engine.snapshot().queue.length, 2);

    // محرك جديد على نفس التخزين (إعادة تشغيل التطبيق)
    const restarted = createSyncEngine({ storage, tenantId: 't1' });
    await restarted.load();
    assert.equal(restarted.snapshot().queue.length, 2);
});

test('sync: لا تكرار لنفس العملية في الطابور', async () => {
    const engine = createSyncEngine({ storage: createMemorySyncStorage(), tenantId: 't1' });
    const first = await engine.enqueue({ type: 'set', store: 'products', id: 'p1', payload: { name: 'A' } });
    const second = await engine.enqueue({ type: 'set', store: 'products', id: 'p1', payload: { name: 'A' } });
    assert.ok(first);
    assert.equal(second, null);
    assert.equal(engine.snapshot().queue.length, 1);
});

test('sync: العمل دون اتصال يحتفظ بالطابور ويعيد المحاولة لاحقاً', async () => {
    let online = false;
    const server = createSyncStore();
    const transport = {
        async push({ ops }) {
            if (!online) throw new Error('offline');
            return applyPush(server, { ops });
        },
        async pull({ cursor }) { return applyPull(server, { cursor }); }
    };
    const engine = createSyncEngine({ storage: createMemorySyncStorage(), transport, tenantId: 't1', baseDelayMs: 1, maxRetries: 3 });
    await engine.enqueue({ type: 'set', store: 'products', id: 'p1', payload: { name: 'A' } });

    const failed = await engine.pushOnce({ force: true });
    assert.equal(failed.ok, false);
    assert.equal(engine.snapshot().queue.length, 1, 'العملية بقيت في الطابور');
    assert.equal(engine.snapshot().status, SYNC_STATE.error);

    online = true;
    // نجبر المحاولة الآن رغم الباكوف
    const retried = await engine.pushOnce({ force: true });
    assert.equal(retried.ok, true);
    assert.equal(engine.snapshot().queue.length, 0);
    assert.ok(getDoc(server, 'products', 'p1'));
    assert.equal(engine.stats().pushed, 1);
});

test('sync: إعادة إرسال نفس المفتاح لا تُطبّق مرتين', async () => {
    const server = createSyncStore();
    const batch = { tenantId: 't1', ops: [op({ payload: { v: 1 } })] };
    const first = applyPush(server, batch);
    assert.equal(first.applied.length, 1);
    const second = applyPush(server, batch);
    assert.equal(second.applied.length, 0);
    assert.equal(second.duplicates.length, 1);
    assert.equal(getDoc(server, 'products', 'p1').version, 1, 'النسخة لم تتضاعف');
    assert.equal(server.changes.length, 1);
});

test('sync: السجلات المالية append-only — نفس المعرف بنفس المحتوى = نسخة مطابقة', () => {
    const server = createSyncStore();
    const sale = op({ store: 'sales', id: 's1', payload: { total: 4400, number: 'INV-1' } });
    applyPush(server, { tenantId: 't1', ops: [sale] });
    const duplicate = applyPush(server, { tenantId: 't1', ops: [{ ...sale, key: newKey('op') }] });
    assert.equal(duplicate.applied.length, 0);
    assert.equal(duplicate.duplicates.length, 1);
    assert.equal(server.docs.get('sales/s1').version, 1);

    // محتوى مختلف بنفس المعرف = تعارض مالي يجب ألا يُطبّق
    const conflicting = op({ store: 'sales', id: 's1', payload: { total: 9999 } });
    const result = applyPush(server, { tenantId: 't1', ops: [conflicting] });
    assert.equal(result.applied.length, 0);
    assert.equal(result.conflicts.length, 1);
    assert.equal(server.docs.get('sales/s1').data.total, 4400);
});

test('sync: كشف التعارض في الكيانات القابلة للتعديل', () => {
    const server = createSyncStore();
    const created = applyPush(server, { tenantId: 't1', ops: [op({ id: 'p9', payload: { name: 'أ' } })] });
    const version = created.results[0].version;

    const stale = applyPush(server, {
        tenantId: 't1',
        ops: [op({ id: 'p9', payload: { name: 'ب' }, baseVersion: version - 1 })]
    });
    assert.equal(stale.applied.length, 0);
    assert.equal(stale.conflicts.length, 1);
    assert.equal(getDoc(server, 'products', 'p9').data.name, 'أ');

    const fresh = applyPush(server, {
        tenantId: 't1',
        ops: [op({ id: 'p9', payload: { name: 'ج' }, baseVersion: version })]
    });
    assert.equal(fresh.applied.length, 1);
    assert.equal(getDoc(server, 'products', 'p9').data.name, 'ج');
    assert.equal(getDoc(server, 'products', 'p9').version, version + 1);
});

test('sync: محرك كامل — سحب ودفع ودورة تنظيف', async () => {
    const server = createSyncStore();
    const transport = {
        async push({ ops }) { return applyPush(server, { ops }); },
        async pull({ cursor }) { return applyPull(server, { cursor }); }
    };
    const storage = createMemorySyncStorage();
    const engine = createSyncEngine({ storage, transport, tenantId: 't1' });

    await engine.enqueue({ type: 'set', store: 'customers', id: 'c1', payload: { name: 'س' } });
    await engine.enqueue({ type: 'set', store: 'customers', id: 'c2', payload: { name: 'ص' } });
    const result = await engine.syncNow();
    assert.equal(result.ok, true);
    assert.equal(engine.snapshot().queue.length, 0);
    assert.ok(engine.snapshot().cursor >= 2);

    // جهاز ثانٍ يسحب نفس التغييرات عبر المؤشر
    const second = createSyncEngine({
        storage: createMemorySyncStorage(),
        transport,
        tenantId: 't1'
    });
    const pulled = await second.syncNow({ pullFirst: true });
    assert.equal(pulled.pulled, 2);
    assert.equal(second.snapshot().cursor, engine.snapshot().cursor);
});

test('sync: التغيير البعيد يُمرر إلى onChanges', async () => {
    const server = createSyncStore();
    applyPush(server, { tenantId: 't1', ops: [op({ store: 'branches', id: 'b1', payload: { name: 'فرع' } })] });
    const received = [];
    const engine = createSyncEngine({
        storage: createMemorySyncStorage(),
        tenantId: 't1',
        transport: {
            async push({ ops }) { return applyPush(server, { ops }); },
            async pull({ cursor }) { return applyPull(server, { cursor }); }
        },
        onChanges: changes => received.push(...changes)
    });
    await engine.syncNow({ pullFirst: true });
    assert.equal(received.length, 1);
    assert.equal(received[0].id, 'b1');
});

test('sync: المهام الميتة تُنقل وتُعاد يدوياً', async () => {
    const transport = { async push() { throw new Error('boom'); }, async pull() { return { changes: [], cursor: null }; } };
    const engine = createSyncEngine({
        storage: createMemorySyncStorage(), transport, tenantId: 't1', baseDelayMs: 1, maxRetries: 1
    });
    await engine.enqueue({ type: 'set', store: 'products', id: 'p1', payload: { a: 1 } });
    await engine.pushOnce({ force: true });
    await engine.pushOnce({ force: true });
    const snapshot = engine.snapshot();
    assert.equal(snapshot.queue.length, 0);
    assert.equal(snapshot.dead.length, 1);
    assert.equal(snapshot.dead[0].reason, 'تجاوز عدد المحاولات');

    const revived = await engine.retryDead();
    assert.equal(revived, 1);
    assert.equal(engine.snapshot().queue.length, 1);
    assert.equal(engine.snapshot().dead.length, 0);
});

test('sync: المؤشر تصاعدي ولا يعيد نفس التغييرات', () => {
    const server = createSyncStore();
    applyPush(server, { tenantId: 't1', ops: [op({ id: 'a' }), op({ id: 'b' })] });
    const first = applyPull(server, { cursor: 0 });
    assert.equal(first.changes.length, 2);
    const none = applyPull(server, { cursor: first.cursor });
    assert.equal(none.changes.length, 0);
    applyPush(server, { tenantId: 't1', ops: [op({ id: 'c' })] });
    const more = applyPull(server, { cursor: first.cursor });
    assert.equal(more.changes.length, 1);
    assert.equal(more.changes[0].id, 'c');
});
