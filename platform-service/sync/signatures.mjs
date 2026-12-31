// ============================================================
//  Lamsa — تواقيع HTTP المشتركة داخل الخدمة المحلية
//  نسخة محلية مستقلة عمداً: حزمة Desktop لا تضم مجلد functions/.
// ============================================================
import crypto from 'node:crypto';

export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

function hmac(value, secret) {
    return crypto.createHmac('sha256', String(secret || '')).update(value).digest('hex');
}

export function deliverySignature(body, timestamp, secret) {
    return `sha256=${hmac(`${timestamp}\n${canonicalJson(body)}`, secret)}`;
}

export const ORDER_SIGNATURE_VERSION = 2;
export const ORDER_SIGNATURE_MAX_AGE_MS = 10 * 60 * 1000;
export const ORDER_SIGNATURE_MAX_FUTURE_MS = 2 * 60 * 1000;

export function orderSignature(tenantId, cloudId, order, secret, { timestamp = null, version = ORDER_SIGNATURE_VERSION } = {}) {
    if (!timestamp) return hmac(`${tenantId}\n${cloudId}\n${canonicalJson(order)}`, secret);
    return hmac(`${tenantId}\n${cloudId}\n${version}\n${timestamp}\n${canonicalJson(order)}`, secret);
}

export function checkOrderEntry({ entry, tenantId, secret, now = Date.now() }) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'INVALID_ORDER' };
    const cloudId = String(entry.cloudId || '').trim();
    const order = entry.order;
    if (!cloudId || !order || typeof order !== 'object') return { ok: false, error: 'INVALID_ORDER' };
    if (entry.tenantId && String(entry.tenantId) !== String(tenantId)) return { ok: false, error: 'TENANT_MISMATCH' };
    const version = Number(entry.signatureVersion);
    if (!Number.isInteger(version) || version !== ORDER_SIGNATURE_VERSION) return { ok: false, error: 'UNSUPPORTED_SIGNATURE_VERSION' };
    if (!entry.signature) return { ok: false, error: 'MISSING_ORDER_SIGNATURE' };
    const signedAt = String(entry.signedAt || '');
    const signedMs = Date.parse(signedAt);
    if (!signedAt || !Number.isFinite(signedMs)) return { ok: false, error: 'INVALID_SIGNED_AT' };
    const age = now - signedMs;
    if (age > ORDER_SIGNATURE_MAX_AGE_MS || age < -ORDER_SIGNATURE_MAX_FUTURE_MS) return { ok: false, error: 'EXPIRED_ORDER_SIGNATURE' };
    const expected = orderSignature(tenantId, cloudId, order, secret, { timestamp: signedAt, version });
    const left = Buffer.from(String(entry.signature));
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return { ok: false, error: 'BAD_ORDER_SIGNATURE' };
    return { ok: true, cloudId, order };
}

export function licenseSignature(body, timestamp, secret) {
    return `sha256=${hmac(`${timestamp}\n${canonicalJson(body)}`, secret)}`;
}

export function backupDownloadSignature({ tenantId, name }, secret) {
    return hmac(`${tenantId}\n${name}\ndownload`, secret);
}

export function monitoringSignature(payload, secret) {
    return `sha256=${hmac(canonicalJson(payload), secret)}`;
}

export function buildMonitoringPayload(input = {}) {
    const license = input.license || {};
    return {
        tenantId: String(input.tenantId || '').slice(0, 60),
        installationId: String(input.installationId || '').slice(0, 80),
        version: String(input.version || '').slice(0, 40),
        at: input.at ? String(input.at).slice(0, 40) : new Date().toISOString(),
        license: {
            state: String(license.state || 'unknown').slice(0, 20),
            writable: license.writable !== false
        },
        // حدود البيانات السحابية: لا مبيعات ولا حجم تشغيل ولا قائمة انتظار.
        // المسموح: إصدار، حالة ترخيص، حجم قاعدة (حد تخزين تجاري)، عدد أجهزة.
        health: {
            databaseBytes: Number(input.health?.databaseBytes) || 0,
            devicesActive: Number(input.health?.devicesActive) || 0
        },
        alerts: Array.isArray(input.alerts) ? input.alerts.map(alert => String(alert).slice(0, 120)).slice(0, 20) : []
    };
}
