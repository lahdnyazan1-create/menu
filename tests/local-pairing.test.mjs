import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

test('إقران جهاز LAN: رمز لمرة واحدة من loopback، وجهاز بمفتاح مستقل', async () => {
    const caFingerprint = 'ab'.repeat(32);
    const t = await bootTenant({
        serviceOptions: {
            desktopMode: true, shutdownToken: 'admin-test-token',
            localCaFingerprint: caFingerprint,
            tlsFingerprint: 'cd'.repeat(32),
            caPublicKeyDer: 'dGVzdA==',
            identitySigner: () => 'dGVzdC1zaWduYXR1cmU='
        }
    });
    try {
        const forbidden = await t.rawCall('POST', '/api/local/pair', {}, { 'x-lamsa-admin': 'bad' });
        assert.equal(forbidden.status, 403);
        assert.equal(forbidden.body.error, 'PAIR_FORBIDDEN');

        const generated = await t.rawCall('POST', '/api/local/pair', {}, { 'x-lamsa-admin': 'admin-test-token' });
        assert.equal(generated.status, 200);
        assert.match(generated.body.code, /^\d{8}$/);
        assert.equal(generated.body.tenantId, 'test-restaurant');
        assert.equal(generated.body.caFingerprint, caFingerprint);
        assert.ok(generated.body.expiresIn >= 60);

        const mismatch = await t.rawCall('POST', '/api/local/pair/claim', {
            code: generated.body.code, name: 'تابلت مزيّف', caFingerprint: 'ff'.repeat(32)
        });
        assert.equal(mismatch.status, 409);
        assert.equal(mismatch.body.error, 'CA_FINGERPRINT_MISMATCH');

        const claim = await t.rawCall('POST', '/api/local/pair/claim', {
            code: generated.body.code, name: 'تابلت النادل', platform: 'tablet',
            caFingerprint
        });
        assert.equal(claim.status, 200);
        assert.ok(claim.body.deviceKey && claim.body.deviceKey.length >= 16);
        assert.equal(claim.body.tenantId, 'test-restaurant');
        assert.match(claim.body.service, /^http:\/\/127\.0\.0\.1:/);
        assert.match(claim.body.caUrl, /\/lamsa-ca\.pem$/);

        const devices = t.service.db().listDevices();
        const paired = devices.find(device => device.name === 'تابلت النادل');
        assert.ok(paired, 'الجهاز المُقرن مسجل في SQLite');
        assert.equal(paired.status, 'active');

        const replay = await t.rawCall('POST', '/api/local/pair/claim', { code: generated.body.code, caFingerprint });
        assert.equal(replay.status, 404);
        assert.equal(replay.body.error, 'PAIR_CODE_INVALID');
    } finally {
        await t.stop();
    }
});
