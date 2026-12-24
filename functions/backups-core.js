// ============================================================
//  رفع النسخ المشفرة — نواة نقية (M3.4)
// ============================================================

import crypto from 'node:crypto';

export function backupDownloadSignature({ tenantId, name }, secret) {
    return crypto.createHmac('sha256', String(secret || ''))
        .update(`${tenantId}\n${name}\ndownload`).digest('hex');
}

export function verifyDownloadRequest({ headers = {}, secret } = {}) {
    if (!secret) return { ok: false, status: 503, error: 'BACKUP_UPLOAD_SECRET_MISSING' };
    const tenantId = String(headers['x-lamsa-tenant'] || '').toLowerCase();
    const name = String(headers['x-lamsa-backup-name'] || '');
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(tenantId)) return { ok: false, status: 400, error: 'INVALID_TENANT' };
    if (!/^[A-Za-z0-9._-]{1,160}\.enc$/.test(name)) return { ok: false, status: 400, error: 'INVALID_NAME' };
    const expected = backupDownloadSignature({ tenantId, name }, secret);
    const left = Buffer.from(String(headers['x-lamsa-signature'] || ''));
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
        return { ok: false, status: 401, error: 'BAD_SIGNATURE' };
    }
    return { ok: true, tenantId, name };
}

export function backupSignature({ tenantId, name, checksum, size }, secret) {
    return crypto.createHmac('sha256', String(secret || ''))
        .update(`${tenantId}\n${name}\n${checksum}\n${size}`).digest('hex');
}

export function verifyAndValidateUpload({ headers = {}, body, secret } = {}) {
    if (!secret) return { ok: false, status: 503, error: 'BACKUP_UPLOAD_SECRET_MISSING' };
    const tenantId = String(headers['x-lamsa-tenant'] || '').toLowerCase();
    const name = String(headers['x-lamsa-backup-name'] || '');
    const checksum = String(headers['x-lamsa-backup-checksum'] || '');
    const size = Number(headers['x-lamsa-backup-size']);
    const signature = String(headers['x-lamsa-signature'] || '');
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(tenantId)) return { ok: false, status: 400, error: 'INVALID_TENANT' };
    if (!/^[A-Za-z0-9._-]{1,160}\.enc$/.test(name)) return { ok: false, status: 400, error: 'INVALID_NAME' };
    if (!/^[a-f0-9]{64}$/.test(checksum)) return { ok: false, status: 400, error: 'INVALID_CHECKSUM' };
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > 64 * 1024 * 1024) {
        return { ok: false, status: 413, error: 'INVALID_BODY' };
    }
    if (size !== body.length) return { ok: false, status: 400, error: 'SIZE_MISMATCH' };
    const actual = crypto.createHash('sha256').update(body).digest('hex');
    if (actual !== checksum) return { ok: false, status: 400, error: 'CHECKSUM_MISMATCH' };
    const expected = backupSignature({ tenantId, name, checksum, size }, secret);
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
        return { ok: false, status: 401, error: 'BAD_SIGNATURE' };
    }
    return { ok: true, tenantId, name, checksum, size };
}

export function backupStoragePath(tenantId, name) {
    return `backups/${tenantId}/${name}`;
}
