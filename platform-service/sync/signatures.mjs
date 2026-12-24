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

export function orderSignature(tenantId, cloudId, order, secret) {
    return hmac(`${tenantId}\n${cloudId}\n${canonicalJson(order)}`, secret);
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
        health: {
            databaseBytes: Number(input.health?.databaseBytes) || 0,
            pendingOps: Number(input.health?.pendingOps) || 0,
            salesToday: Number(input.health?.salesToday) || 0,
            devicesActive: Number(input.health?.devicesActive) || 0
        },
        alerts: Array.isArray(input.alerts) ? input.alerts.map(alert => String(alert).slice(0, 120)).slice(0, 20) : []
    };
}
