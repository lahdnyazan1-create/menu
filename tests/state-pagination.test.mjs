import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

test('state: رفض since/cursor/limit غير الصالحة والقيم الكبيرة', async () => {
    const t = await bootTenant();
    try {
        const bad = [
            '/api/state?since=-1',
            '/api/state?since=abc',
            '/api/state?since=1.5',
            '/api/state?since=99999999999999999999',
            '/api/state?since=0&cursor=1',
            '/api/state?limit=0',
            '/api/state?limit=-5',
            '/api/state?limit=abc',
            '/api/state?limit=1001',
            '/api/state?limit=99999999999999999999'
        ];
        for (const route of bad) {
            const response = await t.call('GET', route);
            assert.equal(response.status, 400, route);
            assert.match(response.body.error, /INVALID_(CURSOR|LIMIT)/);
        }
        const ok = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(ok.status, 200);
    } finally { await t.stop(); }
});

test('state: تقدم المؤشر بلا تكرار أو فقدان، وصفحة فارغة لا ترجع للخلف', async () => {
    const t = await bootTenant();
    try {
        const ops = Array.from({ length: 12 }, (_, i) => ({
            type: 'set', store: 'customers', id: `c-${String(i).padStart(2, '0')}`, payload: { name: `عميل ${i}` }
        }));
        assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'state-seed', ops })).status, 200);

        const seen = [];
        let cursor = 0;
        for (let page = 0; page < 5; page += 1) {
            const response = await t.call('GET', `/api/state?since=${cursor}&limit=5`);
            assert.equal(response.status, 200);
            seen.push(...response.body.docs.map(doc => doc.id));
            assert.ok(response.body.cursor >= cursor, 'المؤشر لا يتراجع');
            assert.equal(new Set(seen).size, seen.length, 'لا تكرار بين الصفحات');
            cursor = response.body.cursor;
            if (!response.body.hasMore) break;
        }
        assert.equal(seen.length, 12);
        assert.equal(new Set(seen).size, 12);

        const empty = await t.call('GET', '/api/state?since=999999');
        assert.deepEqual(empty.body.docs, []);
        assert.equal(empty.body.cursor, 999999);
        assert.equal(empty.body.hasMore, false);
        assert.equal(empty.body.nextCursor, null);
    } finally { await t.stop(); }
});

test('state: السجلات المحذوفة تظهر، والكتابة أثناء التصفح لا تُفقد', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/commit', {
            idempotencyKey: 'state-a',
            ops: [
                ...set('customers', 'a1', { name: 'أ' }),
                ...set('customers', 'a2', { name: 'ب' }),
                ...set('customers', 'a3', { name: 'ج' })
            ]
        });
        const first = await t.call('GET', '/api/state?since=0&limit=2');
        assert.equal(first.body.docs.length, 2);
        assert.equal(first.body.hasMore, true);

        await t.call('POST', '/api/commit', {
            idempotencyKey: 'state-b',
            ops: [
                { type: 'delete', store: 'customers', id: 'a1' },
                ...set('customers', 'a4', { name: 'د' })
            ]
        });

        const rest = [];
        let cursor = first.body.cursor;
        for (let page = 0; page < 5; page += 1) {
            const response = await t.call('GET', `/api/state?since=${cursor}&limit=2`);
            rest.push(...response.body.docs);
            cursor = response.body.cursor;
            if (!response.body.hasMore) break;
        }
        assert.ok(rest.some(doc => doc.id === 'a4'), 'الكتابة أثناء التصفح لم تُفقد');
        const deleted = rest.find(doc => doc.id === 'a1');
        assert.ok(deleted && deleted.deleted === true, 'الحذف يظهر كسجل محذوف');
    } finally { await t.stop(); }
});

test('state: مجموعة كبيرة تُصفح بحد أقصى 1000 دون قص صامت', async () => {
    const t = await bootTenant();
    try {
        const ops = Array.from({ length: 1050 }, (_, i) => ({
            type: 'set', store: 'customers', id: `bulk-${String(i).padStart(4, '0')}`, payload: { name: `عميل ${i}` }
        }));
        const committed = await t.call('POST', '/api/commit', { idempotencyKey: 'state-bulk', ops });
        assert.equal(committed.status, 200);

        const first = await t.call('GET', '/api/state?since=0');
        assert.equal(first.body.docs.length, 1000);
        assert.equal(first.body.hasMore, true);
        const second = await t.call('GET', `/api/state?since=${first.body.cursor}`);
        assert.equal(second.body.docs.length, 50);
        assert.equal(second.body.hasMore, false);
        const ids = new Set([...first.body.docs, ...second.body.docs].map(doc => doc.id));
        assert.equal(ids.size, 1050);
    } finally { await t.stop(); }
});
