import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant, tenantConfig } from './support/tenant-fixture.mjs';

test('config: لا يُقبل أي إعداد بلا مفتاح منصة في وضع الإنتاج', async () => {
    const t = await bootTenant({ publicKey: '', applyConfig: false });
    try {
        const config = tenantConfig({ tenantId: 'test-restaurant' });
        const unsigned = await t.rawCall('POST', '/api/platform/config', { config });
        assert.equal(unsigned.status, 503);
        assert.equal(unsigned.body.error, 'SIGNING_KEY_REQUIRED');

        const signedLooking = await t.rawCall('POST', '/api/platform/config', {
            config: { ...config, signature: 'not-a-real-signature' }
        });
        assert.equal(signedLooking.status, 503);
        assert.equal(signedLooking.body.error, 'SIGNING_KEY_REQUIRED');
    } finally { await t.stop(); }
});

test('config: الإعداد غير الموقّع يُرفض عند وجود مفتاح المنصة', async () => {
    const t = await bootTenant({ applyConfig: false });
    try {
        const config = tenantConfig({ tenantId: 'test-restaurant' });
        const response = await t.rawCall('POST', '/api/platform/config', { config });
        assert.equal(response.status, 403);
        assert.equal(response.body.error, 'BAD_SIGNATURE');
        assert.equal(response.body.reason, 'UNSIGNED_CONFIG');
    } finally { await t.stop(); }
});

test('config: وضع التطوير الصريح فقط يسمح بإعداد غير موقّع', async () => {
    const t = await bootTenant({
        publicKey: '',
        sign: false,
        applyConfig: true,
        serviceOptions: { allowUnsignedConfig: true }
    });
    try {
        const me = await t.call('GET', '/api/me');
        assert.equal(me.status, 200);
        assert.equal(me.body.user.role, 'owner');

        // بعد الإقلاع، يظل الإعداد قابلاً للتحديث في وضع التطوير
        const updated = tenantConfig({ tenantId: 'test-restaurant' });
        updated.issuedAt = new Date(Date.now() + 60000).toISOString();
        const applied = await t.rawCall('POST', '/api/platform/config', { config: updated });
        assert.equal(applied.status, 200);
        assert.equal(applied.body.ok, true);
    } finally { await t.stop(); }
});
