// ============================================================
//  Lamsa Platform Service — إعدادات المطعم الموقّعة
//  ------------------------------------------------------------
//  الترخيص والميزات تُوقَّع بمفتاح المنصة الخاص (Ed25519) خارج جهاز
//  المطعم، وتُتحقق هنا بالمفتاح العام. لا يمكن للمطعم تعديل ترخيصه
//  أو تفعيل ميزات غير مشتراة بتعديل ملف محلي.
// ============================================================

import crypto from 'node:crypto';
import { resolveEntitlements, checkLimit, licenseState } from '../js/platform/licensing.js';
import { canonicalSystemId } from '../js/platform/catalog.js';

export function canonicalPayload(config) {
    const { signature, ...rest } = config || {};
    return JSON.stringify(sortKeys(rest));
}

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        return Object.keys(value).sort().reduce((acc, key) => {
            acc[key] = sortKeys(value[key]);
            return acc;
        }, {});
    }
    return value;
}

/** توليد زوج مفاتيح المنصة (يُشغّل مرة واحدة على جهاز المالك، لا يُحفظ في المستودع) */
export function generatePlatformKeyPair() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    };
}

export function signTenantConfig(config, privateKeyPem) {
    const payload = canonicalPayload(config);
    const signature = crypto.sign(null, Buffer.from(payload), crypto.createPrivateKey(privateKeyPem));
    return { ...config, signature: signature.toString('base64') };
}

export function verifyTenantConfigWithKeys(config, publicKeys = []) {
    const keys = (Array.isArray(publicKeys) ? publicKeys : [publicKeys]).filter(Boolean);
    if (!config?.signature) return { ok: false, reason: 'MISSING_SIGNATURE' };
    if (!keys.length) return { ok: false, reason: 'NO_PLATFORM_KEY' };
    for (const key of keys) {
        const verdict = verifyTenantConfig(config, key);
        if (verdict.ok) return { ...verdict, keyIndex: keys.indexOf(key) };
    }
    return { ok: false, reason: 'BAD_SIGNATURE' };
}

export function verifyTenantConfig(config, publicKeyPem) {
    if (!config?.signature) return { ok: false, reason: 'MISSING_SIGNATURE' };
    if (!publicKeyPem) return { ok: false, reason: 'NO_PLATFORM_KEY' };
    try {
        const payload = canonicalPayload(config);
        const ok = crypto.verify(
            null,
            Buffer.from(payload),
            crypto.createPublicKey(publicKeyPem),
            Buffer.from(config.signature, 'base64')
        );
        return ok ? { ok: true } : { ok: false, reason: 'BAD_SIGNATURE' };
    } catch (err) {
        return { ok: false, reason: 'BAD_SIGNATURE', message: err.message };
    }
}

/**
 * حالة الوصول المحسوبة من إعداد موقّع.
 * ترجع: ترخيص، ميزات مفعّلة، حدود، وحالة السماح بالكتابة.
 */
export function resolveLocalEntitlements(config) {
    const tenant = config?.tenant || {};
    const plan = config?.plan || { features: [], limits: {} };
    const ent = resolveEntitlements({ tenant, plan, now: config?.now ?? Date.now() });
    return {
        tenantId: config?.tenantId || tenant.id || null,
        status: tenant.status || 'active',
        license: ent.license,
        features: ent.features,
        limits: ent.limits,
        enabled: ent.enabled,
        writable: ent.writable && tenant.status !== 'suspended' && config?.suspended !== true
    };
}

/** هل يمكن كتابة عملية على مخزن معيّن؟ */
export function canWriteStore(entitlements, store, requiredFeature = null) {
    if (!entitlements?.writable) return { ok: false, reason: 'LICENSE_INACTIVE' };
    if (!requiredFeature) return { ok: true };
    const feature = canonicalSystemId(requiredFeature);
    if (feature && entitlements.features?.[feature] !== true) {
        return { ok: false, reason: 'FEATURE_NOT_ENTITLED', feature };
    }
    return { ok: true };
}

export function checkLocalLimit(entitlements, key, current) {
    return checkLimit(entitlements?.limits || {}, key, current);
}

export { licenseState };
