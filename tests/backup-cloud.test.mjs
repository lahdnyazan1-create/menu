import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { bootTenant } from './support/tenant-fixture.mjs';
import { verifyAndValidateUpload, backupSignature, backupStoragePath, verifyDownloadRequest } from '../functions/backups-core.js';
import { uploadBackupFile } from '../platform-service/sync/backup-agent.mjs';

const SECRET = 'cloud-backup-secret-0123456789';
const KEY = 'encryption-key-0123456789';

async function cloudReceiver(handler = null) {
    const received = [];
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        received.push({ headers: req.headers, body });
        if (handler) return handler({ req, res, body, received });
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

test('backup cloud: التحقق من HMAC/البصمة/الحجم', () => {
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

test('backup cloud: رفع النسخة المشفرة من الخدمة إلى السحابة', async () => {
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
        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
        assert.equal(uploaded.body.uploaded.checksum.length, 64);
        assert.equal(cloud.received.length, 1);
        assert.equal(cloud.received[0].headers['x-lamsa-tenant'], 'test-restaurant');
        assert.equal(cloud.received[0].body.length, made.body.backup.encrypted.size);

        const status = await t.call('GET', '/api/backups');
        assert.equal(status.body.cloud.configured, true);
        assert.equal(status.body.cloud.last.ok, true);
        assert.equal(status.body.cloud.last.name, encName);
    } finally {
        await t.stop();
        cloud.server.close();
        delete process.env.LAMSA_BACKUP_KEY;
        delete process.env.LAMSA_CLOUD_BACKUP;
        delete process.env.LAMSA_CLOUD_BACKUP_URL;
        delete process.env.LAMSA_BACKUP_UPLOAD_SECRET;
    }
});

test('backup cloud: معطّل افتراضياً ← 410، وفشل السحابة ← 502', async () => {
    delete process.env.LAMSA_CLOUD_BACKUP;
    delete process.env.LAMSA_CLOUD_BACKUP_URL;
    delete process.env.LAMSA_BACKUP_UPLOAD_SECRET;
    const t = await bootTenant();
    try {
        const disabled = await t.call('POST', '/api/backups/upload', { name: 'x.enc' });
        assert.equal(disabled.status, 410);
        assert.equal(disabled.body.error, 'CLOUD_BACKUP_DISABLED');
    } finally { await t.stop(); }

    const cloud = await cloudReceiver(({ res }) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'DOWN' }));
    });
    const previousKey = process.env.LAMSA_BACKUP_KEY;
    process.env.LAMSA_BACKUP_KEY = KEY;
    process.env.LAMSA_CLOUD_BACKUP = '1';
    process.env.LAMSA_CLOUD_BACKUP_URL = cloud.url;
    process.env.LAMSA_BACKUP_UPLOAD_SECRET = SECRET;
    const second = await bootTenant();
    try {
        const made = await second.call('POST', '/api/backup', { encrypt: true });
        const failed = await second.call('POST', '/api/backups/upload', { name: made.body.backup.encrypted.name });
        assert.equal(failed.status, 500, 'خطأ السحابة يظهر كما هو لا كنجاح');
    } finally {
        await second.stop();
        cloud.server.close();
        if (previousKey === undefined) delete process.env.LAMSA_BACKUP_KEY;
        else process.env.LAMSA_BACKUP_KEY = previousKey;
        delete process.env.LAMSA_CLOUD_BACKUP;
        delete process.env.LAMSA_CLOUD_BACKUP_URL;
        delete process.env.LAMSA_BACKUP_UPLOAD_SECRET;
    }
});

test('backup cloud: uploadBackupFile يرفع الملف الصحيح', async () => {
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


test('backup cloud: تنزيل النسخة المشفرة واستعادتها بأمان', async () => {
    const stored = new Map();
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        if (req.method === 'GET') {
            const verdict = verifyDownloadRequest({ headers: req.headers, secret: SECRET });
            if (!verdict.ok) { res.writeHead(verdict.status).end(JSON.stringify({ ok: false, error: verdict.error })); return; }
            const buffer = stored.get(verdict.name);
            if (!buffer) { res.writeHead(404).end(JSON.stringify({ ok: false, error: 'BACKUP_NOT_FOUND' })); return; }
            res.writeHead(200, {
                'content-type': 'application/octet-stream',
                'x-lamsa-checksum': crypto.createHash('sha256').update(buffer).digest('hex'),
                'x-lamsa-backup-size': String(buffer.length)
            });
            res.end(buffer);
            return;
        }
        const verdict = verifyAndValidateUpload({ headers: req.headers, body, secret: SECRET });
        if (!verdict.ok) { res.writeHead(verdict.status).end(JSON.stringify({ ok: false, error: verdict.error })); return; }
        stored.set(verdict.name, body);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, id: verdict.name }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/backup`;
    const previous = {
        key: process.env.LAMSA_BACKUP_KEY,
        flag: process.env.LAMSA_CLOUD_BACKUP,
        url: process.env.LAMSA_CLOUD_BACKUP_URL,
        secret: process.env.LAMSA_BACKUP_UPLOAD_SECRET
    };
    process.env.LAMSA_BACKUP_KEY = KEY;
    process.env.LAMSA_CLOUD_BACKUP = '1';
    process.env.LAMSA_CLOUD_BACKUP_URL = url;
    process.env.LAMSA_BACKUP_UPLOAD_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false, autoStartOutbox: false } });
    try {
        const created = await t.call('POST', '/api/v1/categories', {
            name: 'قبل النسخة', active: true, idempotencyKey: 'backup-restore-1'
        });
        assert.equal(created.status, 200);
        const made = await t.call('POST', '/api/backup', { encrypt: true });
        assert.equal(made.status, 200);
        const targetName = 'cloud-restore.enc';
        const path = await import('node:path');
        const fs = await import('node:fs');
        const targetFile = path.join(t.dataDir, 'test-restaurant', 'backups', targetName);
        const source = path.join(t.dataDir, 'test-restaurant', 'backups', made.body.backup.encrypted.name);
        fs.copyFileSync(source, targetFile);
        const uploaded = await t.call('POST', '/api/backups/upload', { name: targetName });
        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
        assert.ok(stored.has(targetName));

        const after = await t.call('POST', '/api/v1/categories', {
            name: 'بعد النسخة', active: true, idempotencyKey: 'backup-restore-2'
        });
        assert.equal(after.status, 200);

        const downloaded = await t.call('POST', '/api/backups/download', { name: targetName });
        assert.equal(downloaded.status, 200, JSON.stringify(downloaded.body));
        assert.equal(downloaded.body.downloaded.checksum.length, 64);

        const restored = await t.call('POST', '/api/backups/download', { name: targetName, restore: true });
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.equal(restored.body.restored, targetName);
        const categories = await t.call('GET', '/api/v1/categories');
        assert.equal(categories.body.rows.length, 1);
        assert.equal(categories.body.rows[0].name, 'قبل النسخة');
    } finally {
        await t.stop();
        server.close();
        if (previous.key === undefined) delete process.env.LAMSA_BACKUP_KEY; else process.env.LAMSA_BACKUP_KEY = previous.key;
        if (previous.flag === undefined) delete process.env.LAMSA_CLOUD_BACKUP; else process.env.LAMSA_CLOUD_BACKUP = previous.flag;
        if (previous.url === undefined) delete process.env.LAMSA_CLOUD_BACKUP_URL; else process.env.LAMSA_CLOUD_BACKUP_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_BACKUP_UPLOAD_SECRET; else process.env.LAMSA_BACKUP_UPLOAD_SECRET = previous.secret;
    }
});
