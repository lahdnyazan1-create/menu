import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

test('outbox: المهام متينة، idempotent، وتُستأنف بعد إعادة التشغيل', async () => {
    const t = await bootTenant({ serviceOptions: { autoStartOutbox: false, autoStartDelivery: false } });
    const dataDir = t.dataDir;
    try {
        const bad = await t.call('POST', '/api/v1/outbox', { type: 'unknown.job' });
        assert.equal(bad.status, 400);
        assert.equal(bad.body.error, 'UNKNOWN_JOB_TYPE');

        const queued = await t.call('POST', '/api/v1/outbox', {
            type: 'license.refresh',
            payload: {},
            idempotencyKey: 'outbox-test-1'
        });
        assert.equal(queued.status, 200);
        assert.equal(queued.body.job.status, 'pending');
        const id = queued.body.job.id;

        const duplicate = await t.call('POST', '/api/v1/outbox', {
            type: 'license.refresh', payload: {}, idempotencyKey: 'outbox-test-1'
        });
        assert.equal(duplicate.body.duplicate, true);
        assert.equal(duplicate.body.job.id, id);
        assert.match(duplicate.body.job.payloadFingerprint, /^[a-f0-9]{64}$/);

        const conflict = await t.call('POST', '/api/v1/outbox', {
            type: 'license.refresh', payload: { force: true }, idempotencyKey: 'outbox-test-1'
        });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');

        const typeConflict = await t.call('POST', '/api/v1/outbox', {
            type: 'backup.upload', payload: {}, idempotencyKey: 'outbox-test-1'
        });
        assert.equal(typeConflict.status, 409);
        assert.equal(typeConflict.body.error, 'IDEMPOTENCY_CONFLICT');

        const drained = await t.call('POST', '/api/v1/outbox/drain', {});
        assert.equal(drained.status, 200);
        assert.equal(drained.body.results.length, 1);
        assert.equal(drained.body.results[0].ok, false);
        const failedJob = drained.body.results[0].job;
        assert.equal(failedJob.status, 'pending');
        assert.equal(failedJob.attempts, 1);
        assert.match(failedJob.lastError, /LICENSE_NOT_CONFIGURED/);

        const retried = await t.call('POST', `/api/v1/outbox/${id}/retry`, {});
        assert.equal(retried.status, 200);
        assert.equal(retried.body.job.status, 'pending');

        const list = await t.call('GET', '/api/v1/outbox');
        assert.equal(list.status, 200);
        assert.equal(list.body.jobs.length, 1);
        assert.equal(list.body.stats.counts.pending, 1);

        await t.closeService();
        const restarted = await bootTenant({ dataDir, serviceOptions: { autoStartOutbox: false, autoStartDelivery: false } });
        try {
            const after = await restarted.call('GET', `/api/v1/outbox/${id}`);
            assert.equal(after.status, 200);
            assert.equal(after.body.job.id, id, 'المهمة باقية بعد إعادة التشغيل');
            assert.equal(after.body.job.type, 'license.refresh');
        } finally {
            await restarted.stop();
        }
    } finally {
        try { await t.stop(); } catch { /* closed already */ }
    }
});

test('outbox: المهام المكتملة والمكررة لا تُنفّذ مرتين', async () => {
    const { createOutbox } = await import('../platform-service/sync/outbox.mjs');
    const { openTenantDatabase } = await import('../platform-service/db.mjs');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'lamsa-outbox-'));
    const db = openTenantDatabase({ dataDir: dir, tenantId: 'outbox-unit' });
    try {
        const outbox = createOutbox({ db });
        const first = outbox.enqueue('menu.publish', { force: true }, { idempotencyKey: 'same-key' });
        const second = outbox.enqueue('menu.publish', { force: true }, { idempotencyKey: 'same-key' });
        assert.equal(second.duplicate, true);
        assert.equal(second.job.id, first.job.id);
        const reordered = outbox.enqueue('menu.publish', { force: true }, { idempotencyKey: 'same-key' });
        assert.equal(reordered.job.id, first.job.id);
        assert.throws(
            () => outbox.enqueue('menu.publish', { force: false }, { idempotencyKey: 'same-key' }),
            error => error.code === 'IDEMPOTENCY_CONFLICT' && error.status === 409
        );
        assert.equal(outbox.stats().total, 1, 'لا مهمة ثانية للمفتاح نفسه');
        let calls = 0;
        const results = await outbox.drainOnce({
            handlers: { 'menu.publish': async () => { calls += 1; return { published: 3 }; } }
        });
        assert.equal(calls, 1);
        assert.equal(results[0].ok, true);
        assert.equal(results[0].job.status, 'done');
        assert.deepEqual(results[0].job.result, { published: 3 });
        const again = await outbox.drainOnce({
            handlers: { 'menu.publish': async () => { calls += 1; } }
        });
        assert.equal(again.length, 0);
        assert.equal(calls, 1);
    } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test('outbox: استعادة المهام العالقة (stale lease) دون تكرار', async () => {
    const { createOutbox } = await import('../platform-service/sync/outbox.mjs');
    const { openTenantDatabase } = await import('../platform-service/db.mjs');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'lamsa-outbox-stale-'));
    const db = openTenantDatabase({ dataDir: dir, tenantId: 'outbox-stale' });
    try {
        const outbox = createOutbox({ db });
        const { job } = outbox.enqueue('backup.upload', { name: 'x.enc' }, { idempotencyKey: 'stale-1' });
        const claimed = outbox.claim(1);
        assert.equal(claimed.length, 1);
        db.raw.prepare('UPDATE outbox_jobs SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), job.id);
        const recovered = outbox.recoverStale({ olderThanMs: 5 * 60 * 1000 });
        assert.equal(recovered, 1);
        const after = outbox.get(job.id);
        assert.equal(after.status, 'pending');
        assert.equal(after.attempts, 1);
        assert.equal(outbox.list().length, 1);
    } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
