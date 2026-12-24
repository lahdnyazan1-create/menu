// أدوات اختبار مشتركة: مفتاح منصة مؤقت + إعداد موقّع + مالك + جلسة
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalService } from '../../platform-service/server.mjs';
import { generatePlatformKeyPair, signTenantConfig } from '../../platform-service/config.mjs';
import { provisionOwner } from '../../platform-service/auth.mjs';
import { DEFAULT_PLANS } from '../../js/platform/plans.js';
import { createLocalTransport } from '../../js/ops/connect/local-transport.js';

export const silent = { warn() {}, error() {}, log() {} };
export const DEVICE_KEY = 'test-device-key-0123456789';

export function tenantConfig({ tenantId, plan = DEFAULT_PLANS.growth, license = {}, features = {}, limits = {}, status = 'active' } = {}) {
    return {
        version: 1,
        tenantId,
        issuedAt: new Date().toISOString(),
        plan,
        tenant: {
            id: tenantId,
            name: 'مطعم اختبار',
            status,
            license: {
                startsAt: new Date(Date.now() - 86400000).toISOString(),
                endsAt: new Date(Date.now() + 60 * 86400000).toISOString(),
                graceDays: 7,
                ...license
            },
            features,
            limits,
            storage: { mode: 'local' }
        }
    };
}

export async function bootTenant({
    tenantId = 'test-restaurant',
    config = null,
    sign = true,
    publicKey = null,
    applyConfig = true,
    dataDir: existingDir = null,
    ownerEmail = 'owner@example.com',
    ownerPassword = 'owner-test-password-123',
    cleanup = true,
    serviceOptions = {},
    host = '127.0.0.1',
    deviceKey = DEVICE_KEY
} = {}) {
    const dataDir = existingDir || mkdtempSync(path.join(tmpdir(), 'lamsa-svc-'));
    const keys = generatePlatformKeyPair();
    const baseConfig = config || tenantConfig({ tenantId });
    const signed = sign ? signTenantConfig(baseConfig, keys.privateKey) : baseConfig;

    const service = createLocalService({
        tenantId,
        dataDir,
        deviceKey,
        platformPublicKey: publicKey === null ? keys.publicKey : publicKey,
        logger: silent,
        // اختبارات التخزين القديمة تحتاج /api/commit؛ الإنتاج لا يفعّله.
        allowLegacyCommit: true,
        ...serviceOptions
    });
    const { port, protocol } = await service.listen({ port: 0, host });
    const base = `${protocol || 'http'}://${host}:${port}`;

    const rawCall = async (method, route, body, headers = {}) => {
        const response = await fetch(base + route, {
            method,
            headers: {
                'content-type': 'application/json',
                'x-device-key': deviceKey,
                'x-lamsa-client': 'ops',
                'x-app-version': '1.1.0',
                ...headers
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json().catch(() => ({})) };
    };

    if (applyConfig) {
        const applied = await rawCall('POST', '/api/platform/config', { config: signed });
        if (!applied.body.ok) {
            throw new Error(`فشل تطبيق إعداد الاختبار: ${applied.status} ${JSON.stringify(applied.body)}`);
        }
    }

    let token = null;
    let owner = { user: service.db().findUserByEmail(ownerEmail), password: ownerPassword };
    if (!owner.user) {
        owner = await provisionOwner({ db: service.db(), email: ownerEmail, name: 'مالك الاختبار', password: ownerPassword });
    }
    const login = async (email = ownerEmail, password = ownerPassword) => {
        const result = await rawCall('POST', '/api/auth/login', { email, password });
        if (result.body.token) token = result.body.token;
        return result;
    };
    await login();

    const call = (method, route, body, headers = {}) =>
        rawCall(method, route, body, { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers });

    const pushConfig = async (payload, { signIt = true } = {}) => {
        const value = signIt ? signTenantConfig(payload, keys.privateKey) : payload;
        return rawCall('POST', '/api/platform/config', { config: value });
    };

    const transport = () => createLocalTransport({
        baseUrl: base, deviceKey, tenantId,
        getToken: async () => token
    });

    return {
        service, dataDir, base, call, rawCall, login, applyConfig: pushConfig, owner, keys, transport,
        get token() { return token; },
        setToken(value) { token = value; },
        closeService: async () => { await service.close(); },
        stop: async () => {
            await service.close();
            if (cleanup) rmSync(dataDir, { recursive: true, force: true });
        }
    };
}
