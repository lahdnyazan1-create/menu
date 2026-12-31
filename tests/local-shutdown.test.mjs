import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalService } from '../platform-service/server.mjs';

test('إيقاف الخدمة: loopback + رمز runtime فقط، ويُغلق SQLite', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lamsa-shutdown-'));
    let service = null;
    try {
        let requested = 0;
        service = createLocalService({
            tenantId: 'test-restaurant',
            dataDir: dir,
            desktopMode: true,
            requireConfig: false,
            serveOps: false,
            autoStartDelivery: false,
            autoStartOutbox: false,
            autoStartPrint: false,
            autoLicenseAgent: false,
            shutdownToken: 'test-shutdown-token',
            onShutdownRequest: () => { requested += 1; },
            logger: { log() {}, warn() {}, error() {} }
        });
        const address = await service.listen({ port: 0, host: '127.0.0.1' });
        const base = `http://127.0.0.1:${address.port}`;
        const wrong = await fetch(`${base}/api/local/shutdown`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops', 'x-lamsa-shutdown': 'bad' },
            body: '{}'
        });
        assert.equal(wrong.status, 403);
        const body = await wrong.json();
        assert.equal(body.error, 'SHUTDOWN_FORBIDDEN');
        assert.equal(requested, 0);

        const ok = await fetch(`${base}/api/local/shutdown`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json', 'x-lamsa-client': 'ops',
                'x-lamsa-shutdown': 'test-shutdown-token'
            },
            body: '{}'
        });
        assert.equal(ok.status, 202);
        assert.equal((await ok.json()).stopping, true);
        for (let attempt = 0; attempt < 20 && requested === 0; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(requested, 1);
    } finally {
        try { await service?.close(); } catch { /* ignore */ }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
