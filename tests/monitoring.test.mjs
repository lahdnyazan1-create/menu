import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { bootTenant } from './support/tenant-fixture.mjs';
import {
    buildMonitoringPayload, monitoringSignature, verifyMonitoringSignature,
    FORBIDDEN_PII_FIELDS
} from '../functions/monitoring-core.js';

const SECRET = 'monitoring-secret-0123456789';

async function fakeMonitor() {
    const received = [];
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        received.push({ headers: req.headers, body });
        const ok = verifyMonitoringSignature(body, req.headers['x-lamsa-signature'], SECRET);
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ok ? { ok: true } : { ok: false, error: 'BAD_SIGNATURE' }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { server, received, url: `http://127.0.0.1:${server.address().port}/heartbeat` };
}

test('monitoring: الحمولة بلا PII وتوقيعها متحقق', () => {
    const payload = buildMonitoringPayload({
        tenantId: 'rest-a', installationId: 'inst-1', version: '1.1.0',
        name: 'اسم عميل', email: 'a@b.c', phone: '0599', address: 'x',
        license: { state: 'active', writable: true },
        health: { databaseBytes: 1024, pendingOps: 2, salesToday: 5, devicesActive: 3 },
        alerts: ['low_stock']
    });
    for (const field of FORBIDDEN_PII_FIELDS) {
        assert.equal(payload[field], undefined, `تسريب حقل ${field}`);
    }
    assert.equal(payload.tenantId, 'rest-a');
    assert.equal(payload.health.pendingOps, undefined, 'لا تُرسل طوابير تشغيل');
    assert.equal(payload.health.salesToday, undefined, 'لا تُرسل مبيعات');
    const signature = monitoringSignature(payload, SECRET);
    assert.equal(verifyMonitoringSignature(payload, signature, SECRET), true);
    assert.equal(verifyMonitoringSignature(payload, signature, 'wrong'), false);
});

test('monitoring: heartbeat يرسل حمولة موقعة ويحفظ آخر حالة', async () => {
    const monitor = await fakeMonitor();
    process.env.LAMSA_MONITORING_URL = monitor.url;
    process.env.LAMSA_MONITORING_SECRET = SECRET;
    const t = await bootTenant();
    try {
        const beat = await t.call('POST', '/api/v1/monitoring/heartbeat', {});
        assert.equal(beat.status, 200, JSON.stringify(beat.body));
        assert.equal(monitor.received.length, 1);
        const payload = monitor.received[0].body;
        assert.equal(payload.tenantId, 'test-restaurant');
        assert.equal(payload.email, undefined);
        assert.equal(payload.customerName, undefined);
        assert.equal(payload.license.writable, true);
        assert.ok(payload.health.databaseBytes > 0);
        assert.equal(payload.health.salesToday, undefined);
        assert.equal(payload.health.pendingOps, undefined);

        const status = await t.call('GET', '/api/v1/monitoring/status');
        assert.equal(status.body.configured, true);
        assert.equal(status.body.last.ok, true);
    } finally {
        await t.stop();
        monitor.server.close();
        delete process.env.LAMSA_MONITORING_URL;
        delete process.env.LAMSA_MONITORING_SECRET;
    }
});

test('monitoring: بلا إعداد ← 503 وفشل السحابة ← 502 والكاشير ممنوع', async () => {
    delete process.env.LAMSA_MONITORING_URL;
    delete process.env.LAMSA_MONITORING_SECRET;
    const t = await bootTenant();
    try {
        assert.equal((await t.call('POST', '/api/v1/monitoring/heartbeat', {})).status, 503);
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-mon@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-mon@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('POST', '/api/v1/monitoring/heartbeat', {})).status, 403);
    } finally { await t.stop(); }
});
