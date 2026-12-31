// ============================================================
//  نشر المنيو — نواة نقية قابلة للاختبار (M2.1/M2.2)
//  تتحقق من HMAC والحمولة، وتزيل أي حقول غير عامة قبل الكتابة.
// ============================================================

import crypto from 'node:crypto';

const MAX_PRODUCTS = 3000;
const MAX_CATEGORIES = 200;
const PUBLIC_PRODUCT_FIELDS = [
    'id', 'name', 'names', 'nameEn', 'cat', 'categoryId', 'category', 'desc', 'description',
    'descEn', 'badge', 'img', 'image', 'images', 'active', 'available', 'soldOut',
    'prices', 'price', 'hasSizes', 'sizes', 'hasExtras', 'extraData', 'extras',
    'options', 'optionGroups', 'modifiers', 'tags', 'order', 'unit', 'calories',
    'prepMinutes', 'allergens'
];

export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

export function signPublishPayload(payload, secret) {
    return `sha256=${crypto.createHmac('sha256', String(secret || '')).update(canonicalJson(payload)).digest('hex')}`;
}

export function verifyPublishSignature(payload, header, secret) {
    if (!secret || !header) return false;
    const expected = signPublishPayload(payload, secret);
    const left = Buffer.from(String(header));
    const right = Buffer.from(expected);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function sanitizePublicProduct(product = {}) {
    const clean = {};
    for (const field of PUBLIC_PRODUCT_FIELDS) {
        if (product[field] !== undefined) clean[field] = product[field];
    }
    return clean;
}

export function normalizePublishPayload(input = {}) {
    const tenantId = String(input.tenantId || '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(tenantId)) {
        throw Object.assign(new Error('معرّف مطعم غير صالح'), { status: 400, code: 'INVALID_TENANT' });
    }
    const catalog = input.catalog && typeof input.catalog === 'object' ? input.catalog : {};
    const products = Array.isArray(catalog.products) ? catalog.products : [];
    const categories = Array.isArray(catalog.categories) ? catalog.categories : [];
    if (products.length > MAX_PRODUCTS || categories.length > MAX_CATEGORIES) {
        throw Object.assign(new Error('حجم المنيو كبير'), { status: 413, code: 'CATALOG_TOO_LARGE' });
    }
    const hash = String(input.hash || '');
    if (!/^[a-f0-9]{64}$/.test(hash)) {
        throw Object.assign(new Error('بصمة الكتالوج غير صالحة'), { status: 400, code: 'INVALID_HASH' });
    }
    const version = Number(input.version);
    if (!Number.isInteger(version) || version < 1 || version > 1_000_000) {
        throw Object.assign(new Error('رقم الإصدار غير صالح'), { status: 400, code: 'INVALID_VERSION' });
    }
    return {
        tenantId,
        version,
        hash,
        publishedAt: input.publishedAt ? String(input.publishedAt).slice(0, 40) : new Date().toISOString(),
        catalog: {
            tenant: catalog.tenant && typeof catalog.tenant === 'object' ? catalog.tenant : {},
            settings: catalog.settings && typeof catalog.settings === 'object' ? catalog.settings : {},
            categories: categories.slice(0, MAX_CATEGORIES).map(category => ({
                id: String(category?.id || '').slice(0, 120),
                name: String(category?.name || '').slice(0, 120),
                nameEn: category?.nameEn ? String(category.nameEn).slice(0, 120) : null,
                description: category?.description ? String(category.description).slice(0, 300) : null,
                image: category?.image ? String(category.image).slice(0, 500) : null,
                order: Number(category?.order ?? category?.sort) || 0,
                sort: Number(category?.sort ?? category?.order) || 0,
                active: category?.active !== false,
                badge: category?.badge ? String(category.badge).slice(0, 20) : null
            })).filter(category => category.id),
            products: products.slice(0, MAX_PRODUCTS).map(sanitizePublicProduct).filter(product => product.id)
        }
    };
}

export function publishedDoc(payload) {
    return {
        version: payload.version,
        versionNo: payload.version,
        hash: payload.hash,
        status: 'published',
        active: true,
        unpublished: false,
        stale: false,
        catalog: payload.catalog,
        publishedAt: payload.publishedAt,
        productCount: payload.catalog.products.length
    };
}
