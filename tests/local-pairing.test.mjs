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
        assert.match(generated.body.caKeyFingerprint, /^[a-f0-9]{64}$/);
        assert.ok(generated.body.expiresIn >= 60);

        const mismatch = await t.rawCall('POST', '/api/local/pair/claim', {
            code: generated.body.code, name: 'تابلت مزيّف', caFingerprint: 'ff'.repeat(32)
        });
        assert.equal(mismatch.status, 409);
        assert.equal(mismatch.body.error, 'CA_FINGERPRINT_MISMATCH');

        const keyOnlyMismatch = await t.rawCall('POST', '/api/local/pair', {}, { 'x-lamsa-admin': 'admin-test-token' });
        const keyMismatch = await t.rawCall('POST', '/api/local/pair/claim', {
            code: keyOnlyMismatch.body.code, caFingerprint, caKeyFingerprint: 'ff'.repeat(32)
        });
        assert.equal(keyMismatch.status, 409);
        assert.equal(keyMismatch.body.error, 'CA_KEY_FINGERPRINT_MISMATCH');

        const claim = await t.rawCall('POST', '/api/local/pair/claim', {
            code: generated.body.code, name: 'تابلت النادل', platform: 'tablet',
            caFingerprint, caKeyFingerprint: generated.body.caKeyFingerprint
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

        const replay = await t.rawCall('POST', '/api/local/pair/claim', {
            code: generated.body.code, caFingerprint,
            caKeyFingerprint: generated.body.caKeyFingerprint
        });
        assert.equal(replay.status, 404);
        assert.equal(replay.body.error, 'PAIR_CODE_INVALID');

        const identity = await t.rawCall('GET', '/api/local/identity');
        assert.equal(identity.status, 200);
        assert.equal(identity.body.caFingerprint, caFingerprint);
        assert.equal(identity.body.caKeyFingerprint, generated.body.caKeyFingerprint);
        assert.equal(identity.body.edition, 'desktop');

        const challenge = 'c0ffee1234567890';
        const proof = await t.rawCall('POST', '/api/local/identity', { challenge });
        assert.equal(proof.status, 200);
        assert.equal(proof.body.challenge, challenge);
        assert.equal(proof.body.algorithm, 'RSASSA-PKCS1-v1_5-SHA256');
        assert.ok(proof.body.signature);

        t.service.updateIdentity({ localCaFingerprint: 'ef'.repeat(32), tlsFingerprint: '12'.repeat(32) });
        const rotated = await t.rawCall('GET', '/api/local/identity');
        assert.equal(rotated.body.caFingerprint, 'ef'.repeat(32));
        assert.equal(rotated.body.tlsFingerprint, '12'.repeat(32));

        const invalid = await t.rawCall('POST', '/api/local/identity', { challenge: 'short' });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.body.error, 'INVALID_CHALLENGE');
    } finally {
        await t.stop();
    }
});

test('إقران آمن: لا يُصدر رمزاً إذا تعذّر إثبات هوية الخادم', async () => {
    const t = await bootTenant({
        tenantId: 'no-ca-identity',
        serviceOptions: {
            desktopMode: true, shutdownToken: 'admin-test-token',
            localCaFingerprint: 'ab'.repeat(32),
            identitySigner: null,
            caPublicKeyDer: null
        }
    });
    try {
        const generated = await t.rawCall('POST', '/api/local/pair', {}, { 'x-lamsa-admin': 'admin-test-token' });
        assert.equal(generated.status, 503);
        assert.equal(generated.body.error, 'CA_IDENTITY_UNAVAILABLE');
    } finally {
        await t.stop();
    }
});
