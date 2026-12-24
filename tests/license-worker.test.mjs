import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { createOutbox } from '../platform-service/sync/outbox.mjs';
import { createLicenseAgent } from '../platform-service/sync/license-agent.mjs';
import { licenseSignature } from '../functions/licensing-core.js';

const SECRET = 'worker-license-secret-0123456789';
const TENANT = 'license-worker-tenant';

function signedResponse(payload) {
    const timestamp = String(Date.now());
    return {
        ok: true,
        text: async () => JSON.stringify(payload),
        headers: { get: name => name === 'x-lamsa-timestamp' ? timestamp : name === 'x-lamsa-signature' ? licenseSignature(payload, timestamp, SECRET) : null }
    };
}

async function withDb(run) {
    const dir = mkdtempSync(path.join(tmpdir(), 'lamsa-license-worker-'));
    const db = openTenantDatabase({ dataDir: dir, tenantId: TENANT, deviceKey: 'device-key-0123456789' });
    try { return await run(db); } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('license worker: تسجيل مرة واحدة وتجديد يومي بلا مهام مكررة', async () => await withDb(async db => {
    const calls = [];
    const fetchImpl = async (url, options) => {
        const body = JSON.parse(options.body);
        calls.push(body.action);
        if (body.action === 'register') {
            return signedResponse({
                ok: true, revoked: false, status: 'active', tenantStatus: 'active',
                device: { installationId: body.installationId, status: 'active' }
            });
        }
        return signedResponse({ ok: true, revoked: false, status: 'active', writeAllowed: true, checkedAt: new Date().toISOString() });
    };
    const agent = createLicenseAgent({ db, endpoint: 'https://license.test', secret: SECRET, tenantId: TENANT, fetchImpl });
    const outbox = createOutbox({ db });

    const first = agent.enqueueDue(outbox);
    assert.equal(first.length, 1);
    assert.equal(first[0].job.type, 'license.register');
    assert.match(first[0].job.idempotencyKey, /^license\.register:/);
    const duplicate = agent.enqueueDue(outbox);
    assert.equal(duplicate[0].job.id, first[0].job.id, 'لا مهمة تسجيل ثانية');

    const results = await outbox.drainOnce({
        handlers: {
            'license.register': async payload => {
                const result = await agent.register(payload);
                agent.enqueueDue(outbox);
                return result;
            },
            'license.refresh': async () => agent.refresh()
        }
    });
    assert.equal(results[0].ok, true);
    assert.equal(calls[0], 'register');
    const jobs = outbox.list();
    const refresh = jobs.filter(job => job.type === 'license.refresh');
    assert.equal(refresh.length, 1, 'تجديد واحد لليوم');
    assert.match(refresh[0].idempotencyKey, /^license\.refresh:/);

    const refreshAgain = agent.enqueueDue(outbox);
    assert.equal(refreshAgain[0].job.id, refresh[0].id, 'لا تجديد مكرر في اليوم نفسه');
    agent.stop();
}));

test('license worker: استجابة الإلغاء توقف الكتابة محلياً', async () => await withDb(async db => {
    const agent = createLicenseAgent({
        db, endpoint: 'https://license.test', secret: SECRET, tenantId: TENANT,
        fetchImpl: async (url, options) => {
            const body = JSON.parse(options.body);
            return signedResponse(body.action === 'register'
                ? { ok: true, status: 'active', device: { installationId: body.installationId, status: 'active' } }
                : { ok: true, revoked: true, status: 'revoked', writeAllowed: false, checkedAt: new Date().toISOString() });
        }
    });
    await agent.register();
    assert.equal(agent.state().revoked, false);
    const refreshed = await agent.refresh();
    assert.equal(refreshed.revoked, true);
    assert.equal(agent.state().revoked, true);
    assert.equal(agent.state().writeAllowed, false);
}));

test('license worker: المجدول لا يُنشئ مهام عند غياب الإعداد', () => withDb(async db => {
    const agent = createLicenseAgent({ db, endpoint: null, secret: null, tenantId: TENANT });
    const outbox = createOutbox({ db });
    assert.equal(agent.schedule(outbox, { intervalMs: 60000 }), false);
    assert.equal(outbox.stats().total, 0);
    assert.equal(agent.running, false);
}));
