// ============================================================
//  هوية المطعم المستقلة لكل تثبيت (Tenant Isolation)
//  لا تُشتق من اسم الجهاز أو MAC/IP. تُحفظ في ملف داخل مجلد البيانات
//  وتُستعاد من SQLite عند فقدان الملف أو استعادة نسخة احتياطية.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const TENANT_RE = /^[a-z0-9][a-z0-9-]{2,58}$/;
const IDENTITY_FILE = 'tenant-identity.json';

export function isValidTenantId(value) {
    return TENANT_RE.test(String(value || ''));
}

export function generateTenantId() {
    return `rest-${crypto.randomBytes(8).toString('hex')}`;
}

function identityPath(dataDir) {
    return path.join(dataDir, IDENTITY_FILE);
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeIdentity(dataDir, identity) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = identityPath(dataDir);
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
    return identity;
}

function tenantIdFromDatabase(file) {
    let db = null;
    try {
        db = new DatabaseSync(file, { readOnly: true });
        const row = db.prepare("SELECT value FROM meta WHERE key = 'tenant_id'").get();
        return row?.value || null;
    } catch {
        return null;
    } finally {
        try { db?.close(); } catch { /* ignore */ }
    }
}

function discoverDatabases(dataDir) {
    if (!fs.existsSync(dataDir)) return [];
    const found = [];
    for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dbFile = path.join(dataDir, entry.name, 'tenant.db');
        if (!fs.existsSync(dbFile)) continue;
        found.push({ dirName: entry.name, tenantId: tenantIdFromDatabase(dbFile) || entry.name });
    }
    return found;
}

/**
 * يعيد هوية المطعم الثابتة لهذا التثبيت.
 * - ملف الهوية هو المصدر الأول.
 * - إن فُقد، تُستعاد من قاعدة SQLite الموجودة (إعادة تثبيت/استعادة نسخة).
 * - عند تعدد قواعد البيانات يجب تحديد الهوية صراحةً.
 */
export function resolveTenantIdentity({
    dataDir,
    requestedTenantId = null,
    env = process.env
} = {}) {
    if (!dataDir) throw new Error('dataDir مطلوب لهوية المطعم');
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = identityPath(dataDir);
    const existing = readJson(file);
    if (existing) {
        if (!isValidTenantId(existing.tenantId)) {
            throw Object.assign(new Error('ملف هوية المطعم تالف — لا تُنشأ هوية جديدة تلقائياً'), {
                code: 'INVALID_TENANT_IDENTITY'
            });
        }
        const requested = requestedTenantId || env.LAMSA_TENANT_ID || null;
        if (requested && requested !== existing.tenantId) {
            throw Object.assign(new Error('هوية المطعم المحفوظة تخالف الهوية المطلوبة'), {
                code: 'TENANT_ID_MISMATCH',
                storedTenantId: existing.tenantId,
                requestedTenantId: requested
            });
        }
        return { ...existing, source: 'identity-file', file };
    }

    const requested = requestedTenantId || env.LAMSA_TENANT_ID || null;
    const discovered = discoverDatabases(dataDir);
    if (discovered.length > 1) {
        throw Object.assign(new Error('توجد قواعد بيانات لعدة مطاعم — حدّد الهوية صراحةً قبل التشغيل'), {
            code: 'AMBIGUOUS_TENANT_DATA',
            candidates: discovered
        });
    }
    const recovered = discovered[0] || null;

    if (requested && !isValidTenantId(requested)) {
        throw Object.assign(new Error('معرّف مطعم غير صالح (a-z0-9- فقط، 3–59 حرفاً)'), {
            code: 'INVALID_TENANT_ID'
        });
    }
    if (recovered && requested && recovered.tenantId !== requested) {
        throw Object.assign(new Error('المعرّف المطلوب لا يطابق قاعدة البيانات الموجودة'), {
            code: 'TENANT_ID_MISMATCH',
            storedTenantId: recovered.tenantId,
            requestedTenantId: requested
        });
    }
    const tenantId = recovered?.tenantId || requested || generateTenantId();
    if (!isValidTenantId(tenantId)) {
        throw Object.assign(new Error('تعذّر توليد هوية مطعم صالحة'), { code: 'INVALID_TENANT_ID' });
    }
    const identity = {
        version: 1,
        tenantId,
        createdAt: new Date().toISOString(),
        source: recovered ? (requested ? 'explicit' : 'database-recovery') : (requested ? 'explicit' : 'generated')
    };
    return { ...writeIdentity(dataDir, identity), source: identity.source, file };
}

export function readTenantIdentity(dataDir) {
    return readJson(identityPath(dataDir));
}
