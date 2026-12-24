import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTenantDatabase, SCHEMA_VERSION } from '../platform-service/db.mjs';
import { CLOUD_STORE_STATUS } from '../js/ops/data/cloud-store.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('M0.5: cloud-store معطّل وموثّق وغير مستورد في الإقلاع', () => {
    assert.equal(CLOUD_STORE_STATUS, 'legacy-disabled');
    const boot = readFileSync(path.join(root, 'js/ops/ui/app.js'), 'utf8');
    assert.equal(boot.includes('cloud-store'), false, 'لا مسار سحابي صامت في الإقلاع');
    const header = readFileSync(path.join(root, 'js/ops/data/cloud-store.js'), 'utf8').slice(0, 500);
    assert.match(header, /M0\.5/);
    assert.match(header, /غير مستورد/);
});

test('M0.6: Installation ID ثابت في SQLite meta عبر إعادة الفتح', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lamsa-m06-'));
    try {
        const first = openTenantDatabase({ dataDir: dir, tenantId: 'm06-restaurant' });
        const id = first.installationId();
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
        assert.equal(first.raw.prepare("SELECT value FROM meta WHERE key = 'installation_id'").get().value, id);
        assert.equal(Number(first.raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), SCHEMA_VERSION);
        first.close();

        const second = openTenantDatabase({ dataDir: dir, tenantId: 'm06-restaurant' });
        assert.equal(second.installationId(), id, 'لا يتغيّر بعد إعادة التشغيل');
        second.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
