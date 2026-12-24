// ============================================================
//  Cloud Licensing & Device Registration (Phase 4)
//  التسجيل/التجديد/الإلغاء + فترة سماح تُحسب محلياً من إعداد موقّع.
// ============================================================
import crypto from 'node:crypto';

const TENANT_RE = /^[a-z0-9][a-z0-9-]{1,58}$/;
const DEVICE_RE = /^[A-Za-z0-9:_.-]{4,120}$/;

export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

export function licenseSignature(body, timestamp, secret) {
    return `sha256=${crypto.createHmac('sha256', String(secret || ''))
        .update(`${timestamp}\n${canonicalJson(body)}`).digest('hex')}`;
}

export function verifyLicenseRequest({ body, headers = {}, secret, now = Date.now(), maxSkewSeconds = 300 }) {
    if (!secret) return { ok: false, status: 503, error: 'LICENSE_SECRET_MISSING' };
    const timestamp = Number(headers['x-lamsa-timestamp']);
    if (!Number.isInteger(timestamp) || Math.abs(now - timestamp) > maxSkewSeconds * 1000) {
        return { ok: false, status: 401, error: 'STALE_OR_INVALID_TIMESTAMP' };
    }
    const expected = licenseSignature(body, headers['x-lamsa-timestamp'], secret);
    const left = Buffer.from(String(headers['x-lamsa-signature'] || ''));
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
        return { ok: false, status: 401, error: 'BAD_SIGNATURE' };
    }
    if (!TENANT_RE.test(String(body?.tenantId || ''))) return { ok: false, status: 400, error: 'INVALID_TENANT' };
    if (!DEVICE_RE.test(String(body?.installationId || ''))) return { ok: false, status: 400, error: 'INVALID_INSTALLATION' };
    return { ok: true };
}

export function createLicensingService({ repo, now = () => Date.now() } = {}) {
    if (!repo) throw new Error('repo مطلوب');
    const at = () => new Date(now()).toISOString();

    async function register({ tenantId, installationId, deviceId = null, platform = null, appVersion = null } = {}) {
        const tenant = await repo.getTenant(tenantId);
        if (!tenant) throw Object.assign(new Error('TENANT_NOT_FOUND'), { status: 404, code: 'TENANT_NOT_FOUND' });
        if (tenant.status && tenant.status !== 'active') {
            return { ok: false, error: 'TENANT_INACTIVE', tenantStatus: tenant.status };
        }
        const existing = await repo.getDevice(tenantId, installationId);
        if (existing?.status === 'revoked') {
            return { ok: false, error: 'DEVICE_REVOKED', revoked: true, tenantStatus: tenant.status || 'active' };
        }
        const record = {
            installationId,
            deviceId: deviceId || existing?.deviceId || null,
            platform: platform || existing?.platform || null,
            appVersion: appVersion || existing?.appVersion || null,
            status: 'active',
            registeredAt: existing?.registeredAt || at(),
            lastSeenAt: at()
        };
        await repo.saveDevice(tenantId, installationId, record);
        return {
            ok: true,
            revoked: false,
            status: 'active',
            tenantStatus: tenant.status || 'active',
            planId: tenant.planId || tenant.plan?.id || null,
            license: tenant.license || null,
            device: { installationId, status: 'active', registeredAt: record.registeredAt }
        };
    }

    async function refresh({ tenantId, installationId } = {}) {
        const tenant = await repo.getTenant(tenantId);
        if (!tenant) throw Object.assign(new Error('TENANT_NOT_FOUND'), { status: 404, code: 'TENANT_NOT_FOUND' });
        const device = await repo.getDevice(tenantId, installationId);
        if (!device) throw Object.assign(new Error('DEVICE_NOT_REGISTERED'), { status: 404, code: 'DEVICE_NOT_REGISTERED' });
        const revoked = device.status === 'revoked';
        const tenantStatus = tenant.status || 'active';
        await repo.touchDevice?.(tenantId, installationId, { lastSeenAt: at() });
        return {
            ok: true,
            revoked,
            status: revoked ? 'revoked' : 'active',
            tenantStatus,
            writeAllowed: !revoked && tenantStatus === 'active',
            planId: tenant.planId || tenant.plan?.id || null,
            license: tenant.license || null,
            checkedAt: at()
        };
    }

    async function revoke({ tenantId, installationId, reason = '' } = {}) {
        const device = await repo.getDevice(tenantId, installationId);
        if (!device) throw Object.assign(new Error('DEVICE_NOT_FOUND'), { status: 404, code: 'DEVICE_NOT_FOUND' });
        await repo.revokeDevice(tenantId, installationId, { at: at(), reason: String(reason).slice(0, 200) });
        return { ok: true, revoked: true, installationId };
    }

    return { register, refresh, revoke };
}
