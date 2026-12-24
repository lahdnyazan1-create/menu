// ============================================================
//  الملف العام للمطعم — قائمة حقول مسموحة فقط (لا ترخيص/اشتراك)
//  هذا الملف نقي بلا اعتماد على Firebase كي يُختبر مباشرة.
// ============================================================

export const PUBLIC_TENANT_FIELDS = Object.freeze([
    'name',
    'tagline',
    'logo',
    'loadingIcon',
    'headerImage',
    'phone',
    'whatsapp',
    'address',
    'currency',
    'mapsUrl',
    'active'
]);

const STRING_LIMITS = {
    name: 120,
    tagline: 200,
    logo: 800,
    loadingIcon: 800,
    headerImage: 800,
    phone: 40,
    whatsapp: 40,
    address: 240,
    currency: 8,
    mapsUrl: 800
};

function safeString(value, max) {
    if (value == null) return null;
    const text = String(value).trim();
    if (!text) return null;
    return text.slice(0, max);
}

function safeMedia(value, max) {
    const text = safeString(value, max);
    if (!text) return null;
    if (/^https?:\/\//i.test(text)) return text;
    if (text.startsWith('/') && !text.startsWith('//')) return text;
    return null;
}

/**
 * تحويل وثيقة المطعم إلى وثيقة عامة صريحة.
 * أي حقل غير مسموح (plan/license/subscription/features/limits/provisioning…)
 * لا يُنسخ إطلاقاً، حتى لو أضافه كاتب الوثيقة لاحقاً.
 */
export function buildPublicProfile(tenant = {}) {
    const slug = safeString(tenant.slug || tenant.id, 60);
    if (!slug || !/^[a-z0-9][a-z0-9-]{1,58}$/.test(slug)) {
        throw Object.assign(new Error('معرّف مطعم غير صالح'), { code: 'INVALID_SLUG', status: 400 });
    }

    const profile = {
        schema: 1,
        slug,
        name: safeString(tenant.name, STRING_LIMITS.name) || slug,
        tagline: safeString(tenant.tagline, STRING_LIMITS.tagline),
        logo: safeMedia(tenant.logo, STRING_LIMITS.logo),
        loadingIcon: safeMedia(tenant.loadingIcon, STRING_LIMITS.loadingIcon),
        headerImage: safeMedia(tenant.headerImage, STRING_LIMITS.headerImage),
        phone: safeString(tenant.phone, STRING_LIMITS.phone),
        whatsapp: safeString(tenant.whatsapp, STRING_LIMITS.whatsapp),
        address: safeString(tenant.address, STRING_LIMITS.address),
        currency: safeString(tenant.currency, STRING_LIMITS.currency) || 'ILS',
        mapsUrl: safeMedia(tenant.mapsUrl, STRING_LIMITS.mapsUrl),
        active: tenant.active !== false
    };

    for (const key of Object.keys(profile)) {
        if (profile[key] === null) delete profile[key];
    }
    return profile;
}

/** تحقق أن وثيقة عامة لا تحتوي أي حقل حساس (يستخدم في الاختبارات والتدقيق) */
export function findSensitiveFields(profile = {}) {
    const forbidden = [
        'plan', 'planId', 'license', 'subscription', 'features', 'limits',
        'storage', 'provisioning', 'counters', 'createdAt', 'ownerEmail',
        'ownerUid', 'billing', 'vatNumber', 'internalNotes'
    ];
    return forbidden.filter(key => Object.prototype.hasOwnProperty.call(profile, key));
}
