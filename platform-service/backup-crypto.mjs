// ============================================================
//  Lamsa — تشفير النسخ الاحتياطية AES-256-GCM (M3.1)
//  الحاوية: MAGIC(5) | salt(16) | iv(12) | tag(16) | ciphertext
//  المفتاح مشتق scrypt من سرّ التثبيت؛ لا يُخزَّن السرّ في الملف.
// ============================================================

import crypto from 'node:crypto';

export const BACKUP_MAGIC = Buffer.from('LMBK1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function normalizeSecret(secret) {
    const value = Buffer.isBuffer(secret) ? secret : Buffer.from(String(secret || ''), 'utf8');
    if (value.length < 16) {
        throw Object.assign(new Error('مفتاح النسخ الاحتياطي يجب أن يكون 16 بايت على الأقل'), {
            status: 500, code: 'BACKUP_KEY_WEAK'
        });
    }
    return value;
}

export function isEncryptedBackup(buffer) {
    return Buffer.isBuffer(buffer) && buffer.length > BACKUP_MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES
        && buffer.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC);
}

export function encryptBackup(buffer, { secret } = {}) {
    const keyMaterial = normalizeSecret(secret);
    const salt = crypto.randomBytes(SALT_BYTES);
    const iv = crypto.randomBytes(IV_BYTES);
    const key = crypto.scryptSync(keyMaterial, salt, KEY_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([BACKUP_MAGIC, salt, iv, tag, ciphertext]);
}

export function decryptBackup(buffer, { secret } = {}) {
    if (!isEncryptedBackup(buffer)) {
        throw Object.assign(new Error('الملف ليس نسخة مشفرة صالحة'), { status: 400, code: 'BACKUP_NOT_ENCRYPTED' });
    }
    const keyMaterial = normalizeSecret(secret);
    let offset = BACKUP_MAGIC.length;
    const salt = buffer.subarray(offset, offset += SALT_BYTES);
    const iv = buffer.subarray(offset, offset += IV_BYTES);
    const tag = buffer.subarray(offset, offset += TAG_BYTES);
    const ciphertext = buffer.subarray(offset);
    const key = crypto.scryptSync(keyMaterial, salt, KEY_BYTES);
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
        throw Object.assign(new Error('تعذر فك النسخة: مفتاح خاطئ أو ملف تالف'), {
            status: 409, code: 'BACKUP_DECRYPT_FAILED'
        });
    }
}
