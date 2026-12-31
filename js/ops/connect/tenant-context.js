// ============================================================
//  Lamsa Ops — سياق المطعم (هوية + ميزات + صلاحيات + تخزين)
//  لا يثق بأي قيمة من الواجهة: كل ما هنا جاء من خدمة المطعم أو من
//  Cloud Function بعد التحقق من الجلسة والترخيص.
// ============================================================

import { createLocalTransport } from './local-transport.js';
import { OPS_APP_VERSION } from '../core/version.js';

export function permissionSet(context) {
    const permissions = context?.permissions;
    return Array.isArray(permissions) ? permissions : [];
}

export function can(context, permission) {
    if (!permission) return true;
    const list = permissionSet(context);
    return list.includes('*') || list.includes(permission);
}

export function hasFeature(context, feature) {
    if (!feature) return true;
    const features = context?.features || [];
    return Array.isArray(features) && features.includes(feature);
}

export function writable(context) {
    return context?.writable !== false;
}

/** تطبيق هوية المطعم على الصفحة (نفس الكود لكل المطاعم) */
export function applyBranding(branding = {}, { title = null } = {}) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (branding.primaryColor) root.style.setProperty('--gold', branding.primaryColor);
    if (branding.accentColor) root.style.setProperty('--dark', branding.accentColor);
    if (title || branding.name) document.title = `${title || branding.name} — Lamsa`;
    if (branding.logoUrl) {
        const link = document.querySelector('link[rel="icon"]') || document.createElement('link');
        link.rel = 'icon';
        link.href = branding.logoUrl;
        document.head.appendChild(link);
    }
    root.lang = branding.language === 'en' ? 'en' : 'ar';
    root.dir = branding.language === 'en' ? 'ltr' : 'rtl';
}

/**
 * تسجيل الدخول إلى خدمة المطعم المحلية (LAN).
 * مفتاح الجهاز يُدخل مرة واحدة عند تركيب الجهاز ويُحفظ في sessionStorage
 * (اعتماد جهاز، وليس بيانات تشغيل).
 */
function normalizeFingerprint(value) {
    return String(value || '').replace(/:/g, '').replace(/\s+/g, '').toLowerCase();
}

function base64Bytes(value) {
    const binary = atob(String(value || ''));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

/**
 * يثبت أن الخادم يملك مفتاح CA المتوقع (وليس مجرد نسخة من الشهادة العامة).
 * يجب أن تُستدعى قبل إرسال كلمة المرور على أجهزة LAN.
 */
export async function verifyServerIdentity({ baseUrl, expectedFingerprint, expectedKey = null, fetchImpl = globalThis.fetch }) {
    const root = String(baseUrl || '').replace(/\/+$/, '');
    const expected = normalizeFingerprint(expectedFingerprint);
    if (!root) throw new Error('عنوان خدمة المطعم مطلوب');
    if (!expected) {
        // توافق الخادم الشبكي القديم (بدون Desktop pairing): نسمح فقط إذا
        // أكد الخادم أنه لا يملك نقطة هوية Desktop. الأجهزة المقرونة تمر
        // دائماً بالتحقق الكامل أدناه.
        try {
            const probe = await fetchImpl(`${root}/api/local/identity`, { cache: 'no-store' });
            if (probe.status === 404) return { tenantId: null, caFingerprint: null, legacy: true };
        } catch { /* fall through */ }
        throw new Error('هذا الجهاز غير مقرون بأمان. افتح صفحة الإقران من QR على الخادم أولاً.');
    }
    if (!expectedKey) {
        throw new Error('اعتماد الجهاز قديم (بلا مفتاح هوية مثبّت). افتح QR إقران جديداً وأعد الإقران.');
    }
    if (!globalThis.crypto?.subtle) throw new Error('المتصفح لا يدعم التحقق من هوية الخادم');
    const challengeBytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
    const challenge = Array.from(challengeBytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
    const response = await fetchImpl(`${root}/api/local/identity`, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
        body: JSON.stringify({ challenge })
    });
    const identity = await response.json().catch(() => ({}));
    if (!response.ok || !identity.signature || !identity.caPublicKey) {
        throw new Error(identity.message || 'تعذّر التحقق من هوية خدمة المطعم');
    }
    if (normalizeFingerprint(identity.caFingerprint) !== expected) {
        throw new Error('بصمة شهادة الخادم لا تطابق البصمة المحفوظة. لا تُدخل كلمة المرور.');
    }
    if (identity.algorithm !== 'RSASSA-PKCS1-v1_5-SHA256') {
        throw new Error('خوارزمية إثبات الهوية غير مدعومة');
    }
    const trustedKey = String(expectedKey || '').replace(/\s+/g, '');
    const presentedKey = String(identity.caPublicKey || '').replace(/\s+/g, '');
    if (!trustedKey || presentedKey !== trustedKey) {
        throw new Error('مفتاح توقيع الخادم لا يطابق المفتاح المثبّت أثناء الإقران. لا تُدخل كلمة المرور.');
    }
    const keyBytes = base64Bytes(presentedKey);
    const presentedKeyFingerprint = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', keyBytes)))
        .map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (normalizeFingerprint(identity.caKeyFingerprint) !== presentedKeyFingerprint) {
        throw new Error('بصمة مفتاح هوية الخادم غير متسقة. لا تُدخل كلمة المرور.');
    }
    const key = await globalThis.crypto.subtle.importKey(
        'spki', keyBytes,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
    );
    const valid = await globalThis.crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5', key, base64Bytes(identity.signature),
        new TextEncoder().encode(challenge)
    );
    if (!valid) throw new Error('توقيع هوية الخادم غير صالح. لا تُدخل كلمة المرور.');
    return { tenantId: identity.tenantId, caFingerprint: expected, tlsFingerprint: identity.tlsFingerprint || null };
}

export async function connectLocalService({ baseUrl, tenantId, deviceKey, email, password, expectedFingerprint = null, expectedKey = null, fetchImpl = globalThis.fetch }) {
    const root = String(baseUrl || '').replace(/\/+$/, '');
    if (!root) throw new Error('عنوان خدمة المطعم مطلوب');
    const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|$)/i.test(root);
    if (!isLoopback) await verifyServerIdentity({ baseUrl: root, expectedFingerprint, expectedKey, fetchImpl });
    // منع Mixed Content: صفحة HTTPS لا تستطيع الاتصال بخدمة HTTP (Chrome/Safari)
    if (typeof location !== 'undefined' && location.protocol === 'https:' && /^http:\/\//i.test(root)) {
        throw new Error('الصفحة مفتوحة عبر HTTPS ولا يمكنها الاتصال بخدمة HTTP. افتح لوحة التشغيل من خدمة المطعم نفسها عبر HTTPS.');
    }
    const response = await fetchImpl(`${root}/api/auth/login`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-device-key': deviceKey,
            'x-lamsa-client': 'ops',
            'x-app-version': OPS_APP_VERSION
        },
        body: JSON.stringify({ email, password })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.token) {
        throw new Error(payload.message || payload.error || 'فشل تسجيل الدخول إلى خدمة المطعم');
    }
    const transport = createLocalTransport({ baseUrl: root, deviceKey, tenantId, token: payload.token });
    const me = await transport.request('GET', '/api/me');
    return {
        mode: 'local',
        transport,
        token: payload.token,
        user: payload.user,
        context: {
            tenantId,
            name: me?.entitlements?.storage?.name || null,
            branding: me?.entitlements?.storage?.branding || {},
            features: me?.entitlements?.features || [],
            limits: me?.entitlements?.limits || {},
            license: me?.entitlements?.license || null,
            writable: me?.entitlements?.writable !== false,
            permissions: payload.user?.permissions || [],
            role: payload.user?.role || null,
            branchAccess: payload.user?.branchAccess || null,
            user: {
                uid: payload.user?.id, name: payload.user?.name, email: payload.user?.email,
                branchAccess: payload.user?.branchAccess || null
            }
        }
    };
}

/** تحميل حالة التشغيل من خدمة المطعم (مصدر الحقيقة) */
export async function loadServiceState(transport, { since = 0 } = {}) {
    const result = await transport.pull({ cursor: since });
    return result;
}

/** سياق سحابي عبر Cloud Function tenantResolve (بعد تسجيل دخول Firebase) */
export async function resolveCloudTenant({ callable, tenantId }) {
    const result = await callable('tenantResolve', { tenantId });
    const context = {
        tenantId,
        name: result?.name || tenantId,
        branding: result?.branding || {},
        features: result?.features || [],
        limits: result?.limits || {},
        license: result?.license || null,
        writable: result?.writable !== false,
        permissions: result?.permissions || [],
        role: result?.role || null,
        storage: result?.storage || { mode: 'cloud' },
        user: result?.user || null
    };
    return context;
}
