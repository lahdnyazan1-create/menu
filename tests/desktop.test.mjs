import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { provisionOwner } from '../platform-service/auth.mjs';
import { createLocalService } from '../platform-service/server.mjs';

const DEVICE_KEY = crypto.randomBytes(32).toString('base64url');

async function bootDesktop() {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-desktop-'));
    const db = openTenantDatabase({ dataDir, tenantId: 'desktop', deviceKey: DEVICE_KEY });
    await provisionOwner({ db, email: 'owner@desktop.local', name: 'Owner', password: 'DesktopPass12345' });
    db.applyCommit({
        idempotencyKey: 'desktop-seed-v1',
        actor: 'desktop',
        ops: [
            { type: 'set', store: 'tenant', id: 'ops', payload: { name: 'مطعمي', slug: 'desktop', currency: 'ILS', plan: 'pro' } },
            { type: 'set', store: 'categories', id: 'cat_main', payload: { name: 'الأطباق الرئيسية', order: 1 } },
            { type: 'set', store: 'branches', id: 'br_main', payload: { name: 'الفرع الرئيسي', code: 'MAIN', active: true } }
        ]
    });
    db.close();
    const service = createLocalService({
        tenantId: 'desktop', dataDir, deviceKey: DEVICE_KEY,
        desktopMode: true, desktopDeviceKey: DEVICE_KEY,
        requireConfig: false, serveOps: true, staticDir: path.resolve('.'),
        allowedHosts: '127.0.0.1,localhost',
        logger: { log() {}, warn() {}, error() {} }
    });
    const address = await service.listen({ port: 0, host: '127.0.0.1' });
    return { dataDir, service, base: `http://127.0.0.1:${address.port}` };
}

test('سطح المكتب: جلسة تلقائية من loopback وكل الميزات مفعّلة', async () => {
    const desktop = await bootDesktop();
    try {
        const health = await (await fetch(`${desktop.base}/health`)).json();
        assert.equal(health.edition, 'desktop');
        assert.equal(health.provisioned, true);

        const sessionResponse = await fetch(`${desktop.base}/api/local/session`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
            body: '{}'
        });
        const session = await sessionResponse.json();
        assert.equal(sessionResponse.status, 200);
        assert.ok(session.token);
        assert.equal(session.tenantId, 'desktop');
        assert.equal(session.deviceKey, DEVICE_KEY);

        const headers = {
            authorization: `Bearer ${session.token}`,
            'x-device-key': DEVICE_KEY,
            'x-lamsa-client': 'ops'
        };
        const me = await (await fetch(`${desktop.base}/api/me`, { headers })).json();
        assert.equal(me.entitlements.writable, true);
        assert.ok(me.entitlements.features.length >= 12);
        assert.equal(me.entitlements.license.label, 'نسخة سطح المكتب');

        const state = await (await fetch(`${desktop.base}/api/state?since=0`, { headers })).json();
        const stores = state.docs.map(doc => `${doc.store}:${doc.id}`);
        assert.ok(stores.includes('tenant:ops'));
        assert.ok(stores.includes('branches:br_main'));

        const ops = await fetch(`${desktop.base}/ops/`);
        assert.equal(ops.status, 200);
        assert.match(await ops.text(), /Lamsa Ops/);
    } finally {
        await desktop.service.close();
        rmSync(desktop.dataDir, { recursive: true, force: true });
    }
});
