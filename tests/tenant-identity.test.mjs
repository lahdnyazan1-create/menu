import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveTenantIdentity, generateTenantId } from '../desktop/tenant-identity.mjs';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { bootTenant } from './support/tenant-fixture.mjs';

function tempDir() { return mkdtempSync(path.join(tmpdir(), 'lamsa-tenant-')); }

test('tenant identity: كل تثبيت يحصل على هوية فريدة ثابتة', () => {
    const a = tempDir();
    const b = tempDir();
    try {
        const first = resolveTenantIdentity({ dataDir: a, env: {} });
        assert.match(first.tenantId, /^rest-[a-f0-9]{16}$/);
        const again = resolveTenantIdentity({ dataDir: a, env: {} });
        assert.equal(again.tenantId, first.tenantId);
        const other = resolveTenantIdentity({ dataDir: b, env: {} });
        assert.notEqual(other.tenantId, first.tenantId, 'تثبيتان لا يتشاركان الهوية');
        assert.equal(JSON.parse(readFileSync(path.join(a, 'tenant-identity.json'), 'utf8')).tenantId, first.tenantId);
    } finally {
        rmSync(a, { recursive: true, force: true });
        rmSync(b, { recursive: true, force: true });
    }
});

test('tenant identity: استعادة الهوية من SQLite بعد فقدان الملف', () => {
    const dir = tempDir();
    try {
        const identity = resolveTenantIdentity({ dataDir: dir, env: {} });
        const db = openTenantDatabase({ dataDir: dir, tenantId: identity.tenantId, deviceKey: 'k'.repeat(32) });
        db.close();
        rmSync(path.join(dir, 'tenant-identity.json'));
        const recovered = resolveTenantIdentity({ dataDir: dir, env: {} });
        assert.equal(recovered.tenantId, identity.tenantId);
        assert.equal(recovered.source, 'database-recovery');
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tenant identity: يتبنى قاعدة قديمة ولا ينشئ هوية جديدة', () => {
    const dir = tempDir();
    try {
        const legacy = openTenantDatabase({ dataDir: dir, tenantId: 'desktop', deviceKey: 'k'.repeat(32) });
        legacy.close();
        const identity = resolveTenantIdentity({ dataDir: dir, env: {} });
        assert.equal(identity.tenantId, 'desktop');
        assert.equal(identity.source, 'database-recovery');
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tenant identity: رفض التغيير إلى هوية أخرى ورفض الغموض', () => {
    const dir = tempDir();
    try {
        const identity = resolveTenantIdentity({ dataDir: dir, env: {} });
        assert.throws(
            () => resolveTenantIdentity({ dataDir: dir, env: { LAMSA_TENANT_ID: 'another-restaurant' } }),
            error => error.code === 'TENANT_ID_MISMATCH'
        );
        const second = tempDir();
        try {
            const a = openTenantDatabase({ dataDir: second, tenantId: 'rest-one', deviceKey: 'k'.repeat(32) }); a.close();
            const b = openTenantDatabase({ dataDir: second, tenantId: 'rest-two', deviceKey: 'k'.repeat(32) }); b.close();
            assert.throws(
                () => resolveTenantIdentity({ dataDir: second, env: {} }),
                error => error.code === 'AMBIGUOUS_TENANT_DATA'
            );
        } finally { rmSync(second, { recursive: true, force: true }); }
        assert.ok(identity.tenantId);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tenant isolation: بيانات مطعمين منفصلة محلياً وAPI لا يبدّل الهوية', async () => {
    const a = await bootTenant({ tenantId: 'isolation-a' });
    const b = await bootTenant({ tenantId: 'isolation-b' });
    try {
        assert.notEqual(a.service.db().tenantId, b.service.db().tenantId);
        const created = await a.call('POST', '/api/v1/categories', {
            name: 'خاص بأ', active: true, idempotencyKey: 'iso-cat-a'
        });
        assert.equal(created.status, 200);
        const other = await b.call('GET', '/api/v1/categories', undefined, { 'x-tenant-id': 'isolation-a' });
        assert.equal(other.status, 403);
        assert.equal(other.body.error, 'TENANT_MISMATCH', 'لا يمكن تبديل الهوية بترويسة');
        const health = await b.rawCall('GET', '/health', undefined, { 'x-tenant-id': 'isolation-a' });
        assert.equal(health.body.tenantId, 'isolation-b');
    } finally {
        await a.stop();
        await b.stop();
    }
});

test('tenant identity: المعرّف المولّد صالح وفريد', () => {
    const ids = new Set(Array.from({ length: 50 }, () => generateTenantId()));
    assert.equal(ids.size, 50);
    for (const id of ids) assert.match(id, /^rest-[a-f0-9]{16}$/);
});
