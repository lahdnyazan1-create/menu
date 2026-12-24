import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { bootTenant, tenantConfig } from './support/tenant-fixture.mjs';
import {
    createLicensingService, verifyLicenseRequest, licenseSignature
} from '../functions/licensing-core.js';

const SECRET = 'license-secret-0123456789';
const TENANT = 'test-restaurant';

async function fakeLicenseCloud() {
    const tenants = new Map([[TENANT, {
        status: 'active', planId: 'growth',
        license: { startsAt: new Date(Date.now() - 86400000).toISOString(), endsAt: new Date(Date.now() + 86400000 * 30).toISOString(), graceDays: 7 }
    }]]);
    const devices = new Map();
    const service = createLicensingService({
        repo: {
            async getTenant(id) { return tenants.get(id) || null; },
            async getDevice(id, installationId) { return devices.get(`${id}/${installationId}`) || null; },
            async saveDevice(id, installationId, record) { devices.set(`${id}/${installationId}`, record); return record; },
            async touchDevice(id, installationId, patch) {
                const key = `${id}/${installationId}`;
                devices.set(key, { ...devices.get(key), ...patch });
            },
            async revokeDevice(id, installationId, { at, reason }) {
                const key = `${id}/${installationId}`;
                devices.set(key, { ...devices.get(key), status: 'revoked', revokedAt: at, revokeReason: reason });
            }
        }
    });
    let requests = 0;
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : {};
        requests += 1;
        const verdict = verifyLicenseRequest({ body, headers: req.headers, secret: SECRET });
        if (!verdict.ok) { res.writeHead(verdict.status).end(JSON.stringify({ ok: false, error: verdict.error })); return; }
        try {
            const payload = body.action === 'register'
                ? await service.register({ tenantId: body.tenantId, installationId: body.installationId, deviceId: body.deviceId, platform: body.platform, appVersion: body.appVersion })
                : await service.refresh({ tenantId: body.tenantId, installationId: body.installationId });
            const timestamp = String(Date.now());
            res.writeHead(200, {
                'content-type': 'application/json',
                'x-lamsa-timestamp': timestamp,
                'x-lamsa-signature': licenseSignature(payload, timestamp, SECRET)
            });
            res.end(JSON.stringify(payload));
        } catch (error) {
            res.writeHead(error?.status || 500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: error?.code || 'LICENSE_FAILED' }));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return {
        server, devices,
        url: `http://127.0.0.1:${server.address().port}/license`,
        revoke(installationId) {
            const key = `${TENANT}/${installationId}`;
            devices.set(key, { ...devices.get(key), status: 'revoked' });
        },
        get requests() { return requests; }
    };
}

test('licensing: توقيع الطلب والاستجابة وفترة السماح', () => {
    const body = { action: 'refresh', tenantId: TENANT, installationId: 'inst-1234' };
    const timestamp = String(Date.now());
    const headers = { 'x-lamsa-timestamp': timestamp, 'x-lamsa-signature': licenseSignature(body, timestamp, SECRET) };
    assert.equal(verifyLicenseRequest({ body, headers, secret: SECRET }).ok, true);
    assert.equal(verifyLicenseRequest({ body, headers: { ...headers, 'x-lamsa-signature': 'sha256=bad' }, secret: SECRET }).error, 'BAD_SIGNATURE');
    assert.ok(licenseSignature({ ok: true }, timestamp, SECRET).startsWith('sha256='));
});

test('licensing: التسجيل ثم التجديد ثم الإلغاء يوقف الكتابة محلياً', async () => {
    const cloud = await fakeLicenseCloud();
    const previous = { url: process.env.LAMSA_LICENSE_URL, secret: process.env.LAMSA_LICENSE_SECRET };
    process.env.LAMSA_LICENSE_URL = cloud.url;
    process.env.LAMSA_LICENSE_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false } });
    try {
        const registered = await t.call('POST', '/api/v1/licensing/register', { platform: 'windows', appVersion: '3.0.0' });
        assert.equal(registered.status, 200);
        assert.equal(registered.body.ok, true);
        assert.equal(registered.body.revoked, false);
        const installationId = t.service.db().installationId();
        assert.ok(cloud.devices.get(`${TENANT}/${installationId}`));

        const before = await t.call('GET', '/api/v1/licensing/status');
        assert.equal(before.status, 200);
        assert.equal(before.body.cloud.revoked, false);
        assert.equal(before.body.writable, true);

        const category = {
            name: 'مشروبات', active: true, order: 1,
            idempotencyKey: 'license-cat-0001'
        };
        const allowed = await t.call('POST', '/api/v1/categories', category);
        assert.equal(allowed.status, 200);

        cloud.revoke(installationId);
        const refreshed = await t.call('POST', '/api/v1/licensing/refresh', {});
        assert.equal(refreshed.status, 200);
        assert.equal(refreshed.body.revoked, true);

        const after = await t.call('GET', '/api/v1/licensing/status');
        assert.equal(after.body.cloud.revoked, true);
        assert.equal(after.body.writable, false);
        assert.equal(after.body.license.state, 'revoked');

        const blocked = await t.call('POST', '/api/v1/categories', {
            name: 'ممنوع', active: true, idempotencyKey: 'license-cat-0002'
        });
        assert.equal(blocked.status, 403);
        assert.equal(blocked.body.error, 'LICENSE_INACTIVE');

        const read = await t.call('GET', '/api/v1/categories');
        assert.equal(read.status, 200, 'القراءة تبقى متاحة بعد الإلغاء');
    } finally {
        await t.stop();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_LICENSE_URL; else process.env.LAMSA_LICENSE_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_LICENSE_SECRET; else process.env.LAMSA_LICENSE_SECRET = previous.secret;
    }
});

test('licensing: جهاز غير مسجل لا يستطيع التجديد', async () => {
    const cloud = await fakeLicenseCloud();
    const previous = { url: process.env.LAMSA_LICENSE_URL, secret: process.env.LAMSA_LICENSE_SECRET };
    process.env.LAMSA_LICENSE_URL = cloud.url;
    process.env.LAMSA_LICENSE_SECRET = SECRET;
    // بلا مسجّل تلقائي: نختبر رفض التجديد لجهاز غير مسجل قبل أي تسجيل.
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false, autoLicenseAgent: false } });
    try {
        const result = await t.call('POST', '/api/v1/licensing/refresh', {});
        assert.equal(result.status, 404);
        assert.equal(result.body.error, 'DEVICE_NOT_REGISTERED');
    } finally {
        await t.stop();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_LICENSE_URL; else process.env.LAMSA_LICENSE_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_LICENSE_SECRET; else process.env.LAMSA_LICENSE_SECRET = previous.secret;
    }
});
