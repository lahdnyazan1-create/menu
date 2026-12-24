import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant, tenantConfig } from './support/tenant-fixture.mjs';

const DAY = 86400000;

test('heartbeat v1: حالة الترخيص والـ heartbeat تُسجل على الخدمة', async () => {
    const t = await bootTenant({ config: tenantConfig({ tenantId: 'test-restaurant', license: { endsAt: new Date(Date.now() + 5 * DAY).toISOString(), graceDays: 7 } }) });
    try {
        const before = await t.call('GET', '/api/v1/licensing/status');
        assert.equal(before.status, 200);
        assert.equal(before.body.license.state, 'active');
        assert.equal(before.body.writable, true);
        assert.equal(before.body.lastHeartbeatAt, null);

        const beat = await t.call('POST', '/api/v1/licensing/heartbeat', {
            appVersion: '1.1.0', platform: 'win32', clock: new Date(Date.now() - 120000).toISOString()
        });
        assert.equal(beat.status, 200, JSON.stringify(beat.body));
        assert.equal(beat.body.ok, true);
        assert.ok(beat.body.clockSkewSeconds >= 100);
        assert.equal(beat.body.clockSkewSuspicious, false);
        assert.equal(beat.body.writable, true);

        const after = await t.call('GET', '/api/v1/licensing/status');
        assert.equal(after.body.lastHeartbeatAt, beat.body.at);
        const meta = t.service.db().raw.prepare("SELECT value FROM meta WHERE key = 'last_heartbeat_meta'").get();
        assert.equal(JSON.parse(meta.value).appVersion, '1.1.0');
        assert.ok(t.service.db().raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'license.heartbeat'").get().n >= 1);
    } finally { await t.stop(); }
});

test('heartbeat v1: grace يسمح بالكتابة، وانتهاء المهلة يمنعها', async () => {
    const grace = await bootTenant({ config: tenantConfig({ tenantId: 'test-restaurant', license: { endsAt: new Date(Date.now() - 1 * DAY).toISOString(), graceDays: 7 } }) });
    try {
        const status = await grace.call('GET', '/api/v1/licensing/status');
        assert.equal(status.body.license.state, 'grace');
        assert.equal(status.body.writable, true);
        const beat = await grace.call('POST', '/api/v1/licensing/heartbeat', { clock: new Date(Date.now() + 20 * 60000).toISOString() });
        assert.equal(beat.body.clockSkewSuspicious, true);
        const write = await grace.call('POST', '/api/commit', { idempotencyKey: 'grace-write', ops: [{ type: 'set', store: 'branches', id: 'b1', payload: { name: 'x' } }] });
        assert.equal(write.status, 200);
    } finally { await grace.stop(); }

    const expired = await bootTenant({ config: tenantConfig({ tenantId: 'test-restaurant', license: { endsAt: new Date(Date.now() - 30 * DAY).toISOString(), graceDays: 3 } }) });
    try {
        const status = await expired.call('GET', '/api/v1/licensing/status');
        assert.equal(status.body.license.state, 'expired');
        assert.equal(status.body.writable, false);
        const write = await expired.call('POST', '/api/commit', { idempotencyKey: 'expired-write', ops: [{ type: 'set', store: 'branches', id: 'b1', payload: { name: 'x' } }] });
        assert.equal(write.status, 403);
        assert.equal(write.body.error, 'LICENSE_INACTIVE');
        const batch = await expired.call('POST', '/api/v1/categories', { name: 'x', active: true, idempotencyKey: 'expired-cat' });
        assert.equal(batch.status, 403);
        const imported = await expired.call('POST', '/api/import/apply', {});
        assert.equal(imported.status, 403);
        assert.equal(imported.body.error, 'LICENSE_INACTIVE', 'لا يوجد مسار استيراد يتجاوز الترخيص');
        const preview = await expired.call('POST', '/api/import/preview', { json: '{}' });
        assert.ok(preview.status < 500, 'معاينة الاستيراد للقراءة تبقى متاحة');
        assert.notEqual(preview.body.error, 'LICENSE_INACTIVE');
        const read = await expired.call('GET', '/api/v1/categories');
        assert.equal(read.status, 200, 'القراءة تبقى متاحة');
        const backup = await expired.call('POST', '/api/backup', { encrypt: false });
        assert.equal(backup.status, 200, 'النسخ الاحتياطي المحلي يبقى متاحاً');
    } finally { await expired.stop(); }
});
