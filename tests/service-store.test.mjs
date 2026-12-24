import test from 'node:test';
import assert from 'node:assert/strict';
import { stateFromDocs, diffState, createServiceStore, applyChanges } from '../js/ops/connect/service-store.js';
import { guardActions } from '../js/ops/ui/actions.js';

const docs = [
    { store: 'products', id: 'p1', data: { name: 'شاورما', price: 2800 }, version: 1 },
    { store: 'categories', id: 'c1', data: { name: 'ساندويتش' }, version: 1 },
    { store: 'sales', id: 's1', data: { total: 1000, at: '2026-01-01' }, version: 1 },
    { store: 'settings', id: 'ops', data: { currency: 'ILS', vatRate: 17 }, version: 1 },
    { store: 'auditLog', id: 'a1', data: { at: '2026-01-02', action: 'sale' }, version: 1 }
];

function fakeEngine() {
    const queue = [];
    return {
        queue,
        async enqueue(op) { queue.push(op); return op; },
        async syncNow() { return { ok: true, pushed: queue.length, remaining: 0 }; },
        async pullOnce() { return { ok: true, changes: [] }; },
        snapshot() { return { queue: [...queue], conflicts: [], dead: [], status: 'idle', cursor: 1, stats: {} }; }
    };
}

test('service-store: بناء الحالة من مستندات السيرفر', () => {
    const state = stateFromDocs(docs);
    assert.equal(state.products.length, 1);
    assert.equal(state.products[0].name, 'شاورما');
    assert.deepEqual(state.settings, { currency: 'ILS', vatRate: 17 });
    assert.equal(state.auditLog.length, 1);
    assert.deepEqual(state.items, []);
});

test('service-store: بيانات المنشأة تُحفظ كمستند وتُدمج في الحالة', () => {
    const base = stateFromDocs([...docs, { store: 'tenant', id: 'ops', data: { name: 'مطعمي' }, version: 1 }]);
    assert.deepEqual(base.tenant, { name: 'مطعمي' });
    const ops = diffState(base, { ...base, tenant: { ...base.tenant, phone: '0599' } });
    const set = ops.find(op => op.store === 'tenant');
    assert.equal(set.type, 'set');
    assert.equal(set.id, 'ops');
    assert.equal(set.payload.phone, '0599');
    assert.deepEqual(applyChanges(base, [{ store: 'tenant', id: 'ops', data: { name: 'مطعم آخر' } }]).tenant, { name: 'مطعم آخر' });
});

test('service-store: فروقات الحالة تُحوَّل لعمليات set/delete فقط', () => {
    const before = stateFromDocs(docs);
    const after = {
        ...before,
        products: [{ id: 'p1', name: 'شاورما كبيرة', price: 3200 }],
        categories: []
    };
    const ops = diffState(before, after);
    const set = ops.find(op => op.store === 'products');
    assert.equal(set.type, 'set');
    assert.equal(set.payload.price, 3200);
    const del = ops.find(op => op.store === 'categories');
    assert.equal(del.type, 'delete');
    assert.ok(!ops.some(op => op.store === 'auditLog'), 'سجل التدقيق لا يُكتب من العميل');
});

test('service-store: التعديل المحلي يضع العمليات في طابور المزامنة', async () => {
    const engine = fakeEngine();
    const store = createServiceStore({
        engine,
        initialState: stateFromDocs(docs),
        tenantId: 'rest-a',
        debounceMs: 1
    });
    const seen = [];
    store.subscribe(state => seen.push(state.products.length));

    store.setState(state => ({ ...state, products: [...state.products, { id: 'p2', name: 'برجر', price: 3500 }] }));
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.equal(store.getState().products.length, 2, 'التحديث يظهر فوراً');
    assert.ok(engine.queue.some(op => op.store === 'products' && op.id === 'p2' && op.type === 'set'));
    assert.ok(seen.length >= 1);

    store.setState(state => ({ ...state, sales: [] }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(engine.queue.some(op => op.store === 'sales' && op.type === 'delete'));
});

test('service-store: تغييرات الأجهزة الأخرى تُدمج في العرض', () => {
    const state = stateFromDocs(docs);
    const merged = applyChanges(state, [
        { store: 'products', id: 'p1', data: { name: 'شاورما', price: 3000 }, version: 2, seq: 2 },
        { store: 'sales', id: 's2', data: { total: 500 }, version: 1, seq: 3 },
        { store: 'products', id: 'p9', data: { name: 'قديم' }, version: 1, seq: 4 },
        { store: 'products', id: 'p9', deleted: true, seq: 5 }
    ]);
    assert.equal(merged.products.find(p => p.id === 'p1').price, 3000);
    assert.ok(merged.sales.some(s => s.id === 's2'));
    assert.ok(!merged.products.some(p => p.id === 'p9'), 'المحذوف لا يظهر');
});

test('service-store: بوابة الصلاحيات تمنع الإجراء قبل تنفيذه', () => {
    const calls = [];
    const actions = {
        commitSale: () => calls.push('sale'),
        refundSale: () => calls.push('refund'),
        runInsights: () => calls.push('insights')
    };
    const toasts = [];
    const app = {
        writable: true,
        canWrite: permission => permission === 'sales.create',
        toast: message => toasts.push(message)
    };
    const guarded = guardActions(actions, app);

    guarded.commitSale();
    assert.deepEqual(calls, ['sale']);
    assert.equal(guarded.refundSale(), null);
    assert.deepEqual(calls, ['sale'], 'الاسترداد لم يُنفّذ');
    assert.ok(toasts[0].includes('صلاحية'));

    const expired = { writable: false, canWrite: () => false, toast: message => toasts.push(message) };
    const blocked = guardActions(actions, expired);
    assert.equal(blocked.commitSale(), null);
    assert.ok(toasts.at(-1).includes('الترخيص'));

    // دوال القراءة/المساعدة لا تُحجب
    guarded.runInsights();
    assert.deepEqual(calls, ['sale', 'insights']);
});

test('service-store: الاستيراد يمر كعمليات مدقّقة لا كتابة مباشرة', async () => {
    const engine = fakeEngine();
    const store = createServiceStore({ engine, initialState: stateFromDocs(docs), tenantId: 'rest-a', debounceMs: 1 });
    store.importJson(JSON.stringify({ products: [{ id: 'pX', name: 'مستورد', price: 900 }], categories: [], sales: [] }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(engine.queue.some(op => op.store === 'products' && op.id === 'pX'));
});

test('service-store: الاستعادة تعيد بناء الحالة كاملة وتصفّر مؤشر المزامنة', async () => {
    const engine = fakeEngine();
    let resetTo = null;
    engine.resetCursor = async value => { resetTo = value; return value; };
    const transport = {
        async restore(name) { return { ok: true, restored: name, cursor: 7 }; },
        async pull({ cursor }) {
            assert.equal(cursor, 0, 'الاستعادة تسحب من الصفر لا من مؤشر قديم');
            return {
                changes: [
                    { store: 'products', id: 'p9', data: { name: 'بعد الاستعادة' }, version: 1 },
                    { store: 'settings', id: 'ops', data: { currency: 'ILS' }, version: 1 }
                ],
                cursor: 7
            };
        }
    };
    const store = createServiceStore({
        engine,
        transport,
        initialState: stateFromDocs(docs),
        tenantId: 'rest-a',
        debounceMs: 1
    });

    const result = await store.restoreBackup('backup-1.db');
    assert.equal(result.restored, 'backup-1.db');
    assert.equal(resetTo, 7);
    assert.equal(store.getState().products.length, 1);
    assert.equal(store.getState().products[0].id, 'p9');
    assert.equal(store.getState().products[0].name, 'بعد الاستعادة');
});

test('service-store: الاستعادة تُرفض عند وجود عمليات غير مثبتة', async () => {
    const engine = fakeEngine();
    engine.queue.push({ key: 'pending-op' });
    const transport = { async restore() { throw new Error('must not run'); } };
    const store = createServiceStore({ engine, transport, initialState: stateFromDocs(docs), tenantId: 'rest-a', debounceMs: 1 });
    await assert.rejects(() => store.restoreBackup('backup-1.db'), /عملية غير مثبتة/);
});
