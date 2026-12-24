import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

test('api: /api/state يدعم صفحات محدودة دون فقدان أو تكرار', async () => {
    const t = await bootTenant();
    try {
        const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
        for (const id of ids) {
            const result = await t.call('POST', '/api/commit', {
                idempotencyKey: `page-${id}`,
                ops: [{ type: 'set', store: 'products', id, payload: { name: id } }]
            });
            assert.equal(result.status, 200);
        }

        const seen = [];
        let cursor = 0;
        let pages = 0;
        for (;;) {
            const page = await t.call('GET', `/api/state?since=${cursor}&limit=2`);
            assert.equal(page.status, 200);
            assert.ok(page.body.docs.length <= 2);
            seen.push(...page.body.docs.map(doc => doc.id));
            pages += 1;
            if (!page.body.hasMore) break;
            assert.equal(page.body.nextCursor, page.body.cursor);
            assert.ok(page.body.cursor > cursor);
            cursor = page.body.cursor;
            assert.ok(pages < 10, 'حلقة صفحات لا تنتهي');
        }

        assert.equal(pages, 3);
        assert.deepEqual(seen, ids);
        assert.equal(new Set(seen).size, ids.length);
    } finally { await t.stop(); }
});

test('api: حد صفحة غير صالح يُرفض', async () => {
    const t = await bootTenant();
    try {
        const zero = await t.call('GET', '/api/state?since=0&limit=0');
        assert.equal(zero.status, 400);
        assert.equal(zero.body.error, 'INVALID_LIMIT');

        const negative = await t.call('GET', '/api/state?since=0&limit=-5');
        assert.equal(negative.status, 400);
        assert.equal(negative.body.error, 'INVALID_LIMIT');

        const huge = await t.call('GET', '/api/state?since=0&limit=999999');
        assert.equal(huge.status, 400);
        assert.equal(huge.body.error, 'INVALID_LIMIT');
    } finally { await t.stop(); }
});
