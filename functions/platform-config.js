// توقيع إعداد المطعم (Ed25519) — المفتاح الخاص من Secret Manager فقط
import crypto from 'node:crypto';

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

export function canonicalPayload(config) {
    const { signature, ...rest } = config || {};
    return JSON.stringify(sortKeys(rest));
}

export function signTenantConfig(config, privateKeyPem) {
    const payload = canonicalPayload(config);
    const signature = crypto.sign(null, Buffer.from(payload), crypto.createPrivateKey(privateKeyPem));
    return { ...config, signature: signature.toString('base64') };
}
