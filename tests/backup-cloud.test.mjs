import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { bootTenant } from './support/tenant-fixture.mjs';
import { verifyAndValidateUpload, backupSignature, backupStoragePath } from '../functions/backups-core.js';
import { uploadBackupFile } from '../platform-service/sync/backup-agent.mjs';

const SECRET = 'cloud-backup-secret-0123456789';
const KEY = 'encryption-key-0123456789';

async function cloudReceiver() {
    const received = [];
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        received.push({ headers: req.headers, body });
        const verdict = verifyAndValidateUpload({ headers: req.headers, body, secret: SECRET });
        res.writeHead(verdict.ok ? 200 : verdict.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(verdict.ok
            ? { ok: true, id: backupStoragePath(verdict.tenantId, verdict.name), checksum: verdict.checksum, duplicate: false }
            : { ok: false, error: verdict.error }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { server, received, url: `http://127.0.0.1:${server.address().port}/upload` };
}

test('backup cloud: التحقق من HMAC/البصمة/الحجم (دالة مساعدة غير موصولة بالخدمة)', () => {
    const body = Buffer.from('encrypted bytes');
    const checksum = crypto.createHash('sha256').update(body).digest('hex');
    const meta = { tenantId: 'rest-a', name: 'backup.db.enc', checksum, size: body.length };
    const headers = {
        'x-lamsa-tenant': meta.tenantId, 'x-lamsa-backup-name': meta.name,
        'x-lamsa-backup-checksum': checksum, 'x-lamsa-backup-size': String(body.length),
        'x-lamsa-signature': backupSignature(meta, SECRET)
    };
    assert.equal(verifyAndValidateUpload({ headers, body, secret: SECRET }).ok, true);
    assert.equal(verifyAndValidateUpload({ headers, body, secret: 'wrong' }).error, 'BAD_SIGNATURE');
    assert.equal(verifyAndValidateUpload({ headers: { ...headers, 'x-lamsa-backup-size': '1' }, body, secret: SECRET }).error, 'SIZE_MISMATCH');
    assert.equal(verifyAndValidateUpload({ headers: { ...headers, 'x-lamsa-backup-checksum': 'b'.repeat(64) }, body, secret: SECRET }).error, 'CHECKSUM_MISMATCH');
    assert.equal(verifyAndValidateUpload({ headers, body, secret: null }).error, 'BACKUP_UPLOAD_SECRET_MISSING');
    assert.equal(backupStoragePath('rest-a', 'x.enc'), 'backups/rest-a/x.enc');
});

test('backup cloud: مرفوض دائماً حتى مع متغيرات البيئة (قرار منتج)', async () => {
    const cloud = await cloudReceiver();
    process.env.LAMSA_BACKUP_KEY = KEY;
    process.env.LAMSA_CLOUD_BACKUP = '1';
    process.env.LAMSA_CLOUD_BACKUP_URL = cloud.url;
    process.env.LAMSA_BACKUP_UPLOAD_SECRET = SECRET;
    const t = await bootTenant();
    try {
        const made = await t.call('POST', '/api/backup', { encrypt: true });
        assert.equal(made.status, 200);
        const encName = made.body.backup.encrypted.name;

        const uploaded = await t.call('POST', '/api/backups/upload', { name: encName });
        assert.equal(uploaded.status, 410, JSON.stringify(uploaded.body));
        assert.equal(uploaded.body.error, 'CLOUD_BACKUP_DISABLED');
        assert.equal(cloud.received.length, 0, 'لا يخرج أي بايت من بيانات المطعم');

        const status = await t.call('GET', '/api/backups');
        assert.equal(status.body.cloud.enabled, false);
        assert.equal(status.body.cloud.configured, false);
        assert.equal(status.body.cloud.last, null);

        const downloaded = await t.call('POST', '/api/backups/download', { name: encName });
        assert.equal(downloaded.status, 410);
        assert.equal(downloaded.body.error, 'CLOUD_BACKUP_DISABLED');
    } finally {
        await t.stop();
        cloud.server.close();
        delete process.env.LAMSA_BACKUP_KEY;
        delete process.env.LAMSA_CLOUD_BACKUP;
        delete process.env.LAMSA_CLOUD_BACKUP_URL;
        delete process.env.LAMSA_BACKUP_UPLOAD_SECRET;
    }
});

test('backup cloud: uploadBackupFile helper يظل صحيحاً كوحدة لكنه غير موصول بأي مسار', async () => {
    const cloud = await cloudReceiver();
    const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'lamsa-cloud-'));
    try {
        const file = path.join(dir, 'tenant.db.enc');
        writeFileSync(file, Buffer.from('sealed-backup'));
        const result = await uploadBackupFile({ file, endpoint: cloud.url, secret: SECRET, tenantId: 'rest-a' });
        assert.equal(result.ok, true);
        assert.equal(result.name, 'tenant.db.enc');
        assert.equal(result.size, Buffer.byteLength('sealed-backup'));
        assert.equal(cloud.received.length, 1);
    } finally {
        rmSync(dir, { recursive: true, force: true });
        cloud.server.close();
    }
});
