// ============================================================
//  Lamsa — وكيل الترخيص السحابي (Phase 4)
//  يسجّل التثبيت، يجدّد الحالة، ويطبّق الإلغاء محلياً (read-only).
// ============================================================
import {
    canonicalJson, licenseSignature, verifyLicenseRequest
} from '../../functions/licensing-core.js';

function readMeta(db, key) {
    try { return JSON.parse(db.raw.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value || 'null'); } catch { return null; }
}

function writeMeta(db, key, value) {
    db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, JSON.stringify(value));
}

export function createLicenseAgent({
    db,
    endpoint = null,
    secret = null,
    tenantId = null,
    fetchImpl = globalThis.fetch,
    now = () => Date.now()
} = {}) {
    const tenant = tenantId || db?.tenantId;

    function state() {
        const cloud = readMeta(db, 'license_cloud');
        return {
            configured: Boolean(endpoint && secret),
            tenantId: tenant,
            installationId: db.installationId(),
            cloud: cloud || null,
            revoked: cloud?.revoked === true,
            writeAllowed: cloud?.writeAllowed !== false
        };
    }

    async function call(action, extra = {}) {
        if (!endpoint || !secret) {
            throw Object.assign(new Error('LICENSE_NOT_CONFIGURED'), { status: 503, code: 'LICENSE_NOT_CONFIGURED' });
        }
        const body = {
            action,
            tenantId: tenant,
            installationId: db.installationId(),
            nonce: Math.random().toString(36).slice(2),
            ...extra
        };
        const timestamp = String(now());
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
            const response = await fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-lamsa-timestamp': timestamp,
                    'x-lamsa-signature': licenseSignature(body, timestamp, secret)
                },
                body: JSON.stringify(body),
                signal: controller.signal
            });
            const raw = await response.text();
            let payload = {};
            try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
            if (!response.ok) {
                throw Object.assign(new Error(payload.error || `HTTP ${response.status}`), {
                    status: response.status, code: payload.error || 'LICENSE_CHECK_FAILED'
                });
            }
            const responseTimestamp = String(response.headers.get('x-lamsa-timestamp') || '');
            const signature = response.headers.get('x-lamsa-signature') || '';
            const expected = licenseSignature(payload, responseTimestamp, secret);
            if (!responseTimestamp || signature !== expected) {
                throw Object.assign(new Error('BAD_LICENSE_RESPONSE_SIGNATURE'), { status: 502, code: 'BAD_LICENSE_RESPONSE_SIGNATURE' });
            }
            return payload;
        } finally {
            clearTimeout(timeout);
        }
    }

    async function register(extra = {}) {
        const payload = await call('register', extra);
        writeMeta(db, 'license_cloud', {
            ...payload,
            at: new Date(now()).toISOString(),
            action: 'register'
        });
        db.audit({ actor: 'license-agent', action: 'license.register', detail: payload.status || payload.error || '' });
        return payload;
    }

    async function refresh() {
        const payload = await call('refresh');
        const merged = {
            ...payload,
            at: new Date(now()).toISOString(),
            action: 'refresh'
        };
        writeMeta(db, 'license_cloud', merged);
        db.audit({ actor: 'license-agent', action: 'license.refresh', detail: payload.revoked ? 'revoked' : (payload.status || '') });
        return merged;
    }

    return { state, register, refresh, verifyRequest: verifyLicenseRequest, canonicalJson };
}
