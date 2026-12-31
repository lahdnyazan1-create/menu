// ============================================================
//  Monitoring Heartbeat — حمولة بلا PII (M3.5)
// ============================================================
import crypto from 'node:crypto';

export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

export function monitoringSignature(payload, secret) {
    return `sha256=${crypto.createHmac('sha256', String(secret || '')).update(canonicalJson(payload)).digest('hex')}`;
}

export function verifyMonitoringSignature(payload, header, secret) {
    if (!secret || !header) return false;
    const expected = monitoringSignature(payload, secret);
    const left = Buffer.from(String(header));
    const right = Buffer.from(expected);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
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

export const FORBIDDEN_PII_FIELDS = ['email', 'phone', 'customerName', 'customerPhone', 'name', 'address', 'password'];
