import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { provisionOwner } from '../platform-service/auth.mjs';
import { createLocalService } from '../platform-service/server.mjs';
import { generatePlatformKeyPair, signTenantConfig } from '../platform-service/config.mjs';
import { tenantConfig } from './support/tenant-fixture.mjs';

const DEVICE_KEY = crypto.randomBytes(32).toString('base64url');

async function bootDesktop({ platformPublicKey = null, tenantId = null } = {}) {
    const id = tenantId || `rest-lic-${crypto.randomBytes(4).toString('hex')}`;
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-license-'));
    const db = openTenantDatabase({ dataDir, tenantId: id, deviceKey: DEVICE_KEY });
    await provisionOwner({ db, email: 'owner@desktop.local', name: 'Owner', password: 'DesktopPass12345' });
    db.close();
    const keys = platformPublicKey ? null : generatePlatformKeyPair();
    const publicKey = platformPublicKey || keys.publicKey;
    const service = createLocalService({
        tenantId: id, dataDir, deviceKey: DEVICE_KEY,
        desktopMode: true, desktopDeviceKey: DEVICE_KEY,
        requireConfig: true, platformPublicKey: publicKey,
        serveOps: false, staticDir: path.resolve('.'),
        allowedHosts: '127.0.0.1,localhost',
        autoStartDelivery: false, autoStartOutbox: false,
        logger: { log() {}, warn() {}, error() {} }
    });
    const address = await service.listen({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${address.port}`;
    const apply = (config) => fetch(`${base}/api/platform/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
        body: JSON.stringify({ config })
    });
    const session = () => fetch(`${base}/api/local/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
        body: '{}'
    });
    return { id, dataDir, service, base, keys, publicKey, apply, session };
}

test('desktop license: لا توجد جلسة أو كتابة بلا إعداد موقّع', async () => {
    const d = await bootDesktop();
    try {
        const health = await (await fetch(`${d.base}/health`)).json();
        assert.equal(health.provisioned, false);
        const session = await d.session();
        assert.equal(session.status, 503);
        assert.equal((await session.json()).error, 'LICENSE_REQUIRED');
    } finally {
        await d.service.close();
        rmSync(d.dataDir, { recursive: true, force: true });
    }
});

test('desktop license: يرفض غير الموقّع والمعدّل والمطعم الآخر', async () => {
    const d = await bootDesktop();
    try {
        const unsigned = tenantConfig({ tenantId: d.id });
        const unsignedResult = await d.apply(unsigned);
        assert.equal(unsignedResult.status, 403);
        assert.equal((await unsignedResult.json()).reason, 'UNSIGNED_CONFIG');

        const good = signTenantConfig(tenantConfig({ tenantId: d.id }), d.keys.privateKey);
        const tampered = { ...good, tenant: { ...good.tenant, status: 'suspended' } };
        const tamperedResult = await d.apply(tampered);
        assert.equal(tamperedResult.status, 403);
        assert.equal((await tamperedResult.json()).reason, 'BAD_SIGNATURE');

        const wrongTenant = signTenantConfig(tenantConfig({ tenantId: 'another-tenant' }), d.keys.privateKey);
        const wrongResult = await d.apply(wrongTenant);
        assert.equal(wrongResult.status, 400);
        assert.equal((await wrongResult.json()).error, 'INVALID_CONFIG');
    } finally {
        await d.service.close();
        rmSync(d.dataDir, { recursive: true, force: true });
    }
});

test('desktop license: ترخيص صحيح يفعّل الجلسة والكتابة', async () => {
    const d = await bootDesktop();
    try {
        const config = signTenantConfig(tenantConfig({ tenantId: d.id }), d.keys.privateKey);
        const applied = await d.apply(config);
        assert.equal(applied.status, 200, JSON.stringify(await applied.clone().json()));
        const health = await (await fetch(`${d.base}/health`)).json();
        assert.equal(health.provisioned, true);
        const sessionResponse = await d.session();
        assert.equal(sessionResponse.status, 200);
        const session = await sessionResponse.json();
        assert.ok(session.token);
        assert.equal(session.tenantId, d.id);
        const me = await (await fetch(`${d.base}/api/me`, {
            headers: { authorization: `Bearer ${session.token}`, 'x-device-key': DEVICE_KEY, 'x-lamsa-client': 'ops' }
        })).json();
        assert.equal(me.entitlements.writable, true);
        assert.ok(me.entitlements.features.length > 0);
    } finally {
        await d.service.close();
        rmSync(d.dataDir, { recursive: true, force: true });
    }
});

test('desktop license: المنتهي يصبح للقراءة فقط', async () => {
    const d = await bootDesktop();
    try {
        const past = new Date(Date.now() - 10 * 86400000).toISOString();
        const config = tenantConfig({
            tenantId: d.id,
            license: { startsAt: new Date(Date.now() - 60 * 86400000).toISOString(), endsAt: past, graceDays: 0 }
        });
        const applied = await d.apply(signTenantConfig(config, d.keys.privateKey));
        assert.equal(applied.status, 200);
        const session = await (await d.session()).json();
        const me = await (await fetch(`${d.base}/api/me`, {
            headers: { authorization: `Bearer ${session.token}`, 'x-device-key': DEVICE_KEY, 'x-lamsa-client': 'ops' }
        })).json();
        assert.equal(me.entitlements.writable, false);
        assert.equal(me.entitlements.license.state, 'expired');
    } finally {
        await d.service.close();
        rmSync(d.dataDir, { recursive: true, force: true });
    }
});

test('desktop license: يدعم تدوير مفتاح المنصة', async () => {
    const oldKeys = generatePlatformKeyPair();
    const newKeys = generatePlatformKeyPair();
    const d = await bootDesktop({ platformPublicKey: [oldKeys.publicKey, newKeys.publicKey] });
    try {
        const config = signTenantConfig(tenantConfig({ tenantId: d.id }), newKeys.privateKey);
        const applied = await d.apply(config);
        assert.equal(applied.status, 200);
        const health = await (await fetch(`${d.base}/health`)).json();
        assert.equal(health.provisioned, true);
    } finally {
        await d.service.close();
        rmSync(d.dataDir, { recursive: true, force: true });
    }
});
