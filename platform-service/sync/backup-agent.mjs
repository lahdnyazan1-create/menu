// ============================================================
//  Lamsa — رفع النسخة المشفرة إلى السحابة (M3.4)
//  يرسل الملف المشفر فقط، ويوقّع البيانات الوصفية بـ HMAC.
// ============================================================

import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { backupDownloadSignature } from '../../functions/backups-core.js';

export function backupSignature({ tenantId, name, checksum, size }, secret) {
    const payload = `${tenantId}\n${name}\n${checksum}\n${size}`;
    return crypto.createHmac('sha256', String(secret || '')).update(payload).digest('hex');
}

export function verifyBackupSignature(meta, header, secret) {
    if (!secret || !header) return false;
    const expected = backupSignature(meta, secret);
    const left = Buffer.from(String(header));
    const right = Buffer.from(expected);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export async function uploadBackupFile({
    file, endpoint, secret, tenantId, fetchImpl = globalThis.fetch, timeoutMs = 30000
}) {
    if (!endpoint || !secret) {
        throw Object.assign(new Error('رفع النسخ السحابي غير مهيأ'), { status: 503, code: 'CLOUD_BACKUP_NOT_CONFIGURED' });
    }
    const buffer = readFileSync(file);
    const name = path.basename(file);
    const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
    const meta = { tenantId, name, checksum, size: buffer.length };
    const signature = backupSignature(meta, secret);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
                'content-type': 'application/octet-stream',
                'x-lamsa-tenant': tenantId,
                'x-lamsa-backup-name': name,
                'x-lamsa-backup-checksum': checksum,
                'x-lamsa-backup-size': String(buffer.length),
                'x-lamsa-signature': signature,
                'x-lamsa-idempotency-key': `backup:${tenantId}:${checksum}`
            },
            body: buffer,
            signal: controller.signal
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw Object.assign(new Error(body.message || `فشل رفع النسخة (${response.status})`), {
                status: response.status, code: body.error || 'CLOUD_BACKUP_FAILED'
            });
        }
        return { ok: true, ...meta, remoteId: body.id || null, duplicate: body.duplicate === true, at: new Date().toISOString() };
    } finally {
        clearTimeout(timer);
    }
}

export async function downloadBackupFile({
    name, endpoint, secret, tenantId, destDir, fetchImpl = globalThis.fetch, timeoutMs = 60000
}) {
    if (!endpoint || !secret) {
        throw Object.assign(new Error('تنزيل النسخ السحابي غير مهيأ'), { status: 503, code: 'CLOUD_BACKUP_NOT_CONFIGURED' });
    }
    if (!/^[A-Za-z0-9._-]{1,160}\.enc$/.test(String(name || ''))) {
        throw Object.assign(new Error('اسم نسخة غير صالح'), { status: 400, code: 'INVALID_BACKUP_NAME' });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(endpoint, {
            method: 'GET',
            headers: {
                'x-lamsa-tenant': tenantId,
                'x-lamsa-backup-name': name,
                'x-lamsa-signature': backupDownloadSignature({ tenantId, name }, secret)
            },
            signal: controller.signal
        });
        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw Object.assign(new Error(body.message || `فشل تنزيل النسخة (${response.status})`), {
                status: response.status, code: body.error || 'CLOUD_BACKUP_DOWNLOAD_FAILED'
            });
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length || buffer.length > 64 * 1024 * 1024) {
            throw Object.assign(new Error('حجم النسخة غير صالح'), { status: 413, code: 'INVALID_BACKUP_SIZE' });
        }
        const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
        const declared = response.headers.get('x-lamsa-checksum');
        if (declared && declared !== checksum) {
            throw Object.assign(new Error('بصمة النسخة لا تطابق'), { status: 409, code: 'BACKUP_CHECKSUM_MISMATCH' });
        }
        const dir = destDir || process.cwd();
        mkdirSync(dir, { recursive: true });
        const file = path.join(dir, name);
        writeFileSync(file, buffer, { mode: 0o600 });
        return { ok: true, name, file, size: buffer.length, checksum, at: new Date().toISOString() };
    } finally {
        clearTimeout(timer);
    }
}

export function createBackupAgent({ db, endpoint, secret, fetchImpl = globalThis.fetch } = {}) {
    const metaGet = key => db.raw.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value || null;
    const metaSet = (key, value) => db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
    return {
        configured: Boolean(endpoint && secret),
        last() {
            try { return JSON.parse(metaGet('cloud_backup_last') || 'null'); } catch { return null; }
        },
        async download(name, { destDir = null } = {}) {
            const dir = destDir || path.join(db.dir, 'backups');
            const result = await downloadBackupFile({
                name, endpoint, secret, tenantId: db.tenantId, destDir: dir, fetchImpl
            });
            db.audit({ actor: 'system', action: 'backup.download', detail: `${result.name} • ${result.checksum.slice(0, 12)}` });
            return result;
        },
        async upload(name) {
            const backups = db.listEncryptedBackups();
            const target = backups.find(entry => entry.name === name) || backups[0];
            if (!target) {
                throw Object.assign(new Error('لا توجد نسخة مشفرة لرفعها'), { status: 404, code: 'ENCRYPTED_BACKUP_NOT_FOUND' });
            }
            const result = await uploadBackupFile({
                file: target.file, endpoint, secret, tenantId: db.tenantId, fetchImpl
            });
            const record = { ...result, name: target.name, uploadedAt: result.at };
            metaSet('cloud_backup_last', JSON.stringify(record));
            db.audit({ actor: 'system', action: 'backup.upload', detail: `${target.name} • ${result.checksum.slice(0, 12)}` });
            return record;
        }
    };
}
