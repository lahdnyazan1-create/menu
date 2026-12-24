// ============================================================
//  بناء كتالوج المنيو المنشور من وثائق Firestore القديمة
// ------------------------------------------------------------
//  V3 يفصل المنيو التشغيلي (SQLite محلي) عن النسخة العامة. بعض
//  المطاعم القديمة لديها categories/products تحت tenants/{slug}
//  لكن بلا menu_versions/published. هذه النواة تحوّل تلك الوثائق
//  إلى كتالوج عام مطابق لعقد publishing-core، بلا تكلفة/مخزون/PII.
//
//  الدوال نقية كي تُختبر دون Firebase.
// ============================================================

import crypto from 'node:crypto';
import { canonicalJson, sanitizePublicProduct } from './publishing-core.js';

const FALLBACK_CATEGORY_ID = 'other';
const FALLBACK_CATEGORY_NAME = 'أصناف أخرى';

function text(value, max = 160) {
    if (value == null) return '';
    return String(value).trim().slice(0, max);
}

// بعض الوثائق القديمة تحتوي آثار نسخ من محرر خارجي مثل
// [span_3](start_span) / [span_3](end_span). نزيلها من النص العام.
function cleanCopy(value, max = 500) {
    return text(value, max)
        .replace(/\[\s*span[^\]]*\]\((?:start|end)_span\)/gi, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([،.,!؟:;])/g, '$1')
        .trim();
}

const PUBLIC_TEXT_FIELDS = ['name', 'desc', 'description', 'badge'];
function cleanPublicProduct(product) {
    for (const field of PUBLIC_TEXT_FIELDS) {
        if (typeof product[field] === 'string') product[field] = cleanCopy(product[field], field === 'name' ? 120 : 500);
    }
    return product;
}

function numberOr(value, fallback) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function cleanId(value, fallback) {
    const id = text(value, 120).replace(/[^\w\u0600-\u06FF-]+/g, '-');
    return id || fallback;
}

/**
 * يحوّل وثائق المطعم إلى كتالوج عام.
 * - يتجاهل الأقسام/الأصناف المعطّلة.
 * - يربط الصنف بقسمه عبر cat / categoryId / category أو اسم القسم.
 * - يحوّل الأصناف اليتيمة إلى قسم «أصناف أخرى» بدل إخفائها.
 */
export function buildCatalogFromDocs({ slug, tenant = {}, categories = [], products = [] } = {}) {
    const tenantId = text(slug || tenant.slug || tenant.id, 60).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(tenantId)) {
        throw Object.assign(new Error('معرّف مطعم غير صالح'), { code: 'INVALID_SLUG' });
    }

    const seen = new Set();
    const normalizedCategories = [];
    categories.forEach((raw, index) => {
        if (!raw || raw.active === false) return;
        const id = cleanId(raw.id, `cat-${index + 1}`);
        if (seen.has(id)) return;
        seen.add(id);
        normalizedCategories.push({
            id,
            name: cleanCopy(raw.name, 120) || `قسم ${index + 1}`,
            order: numberOr(raw.order ?? raw.sort, index),
            sort: numberOr(raw.sort ?? raw.order, index),
            badge: text(raw.badge, 20) || null,
            active: true,
            __index: index
        });
    });

    const categoryIds = new Set(normalizedCategories.map(category => category.id));
    const categoryByName = new Map(normalizedCategories.map(category => [category.name, category.id]));
    const normalizedProducts = [];
    let orphans = 0;

    products.forEach((raw, index) => {
        if (!raw || raw.active === false || raw.available === false) return;
        const id = cleanId(raw.id, `product-${index + 1}`);
        let cat = raw.cat ?? raw.categoryId ?? raw.category ?? null;
        if (typeof cat === 'string') {
            cat = categoryIds.has(cat) ? cat : (categoryByName.get(cat.trim()) || null);
        } else {
            cat = null;
        }
        if (!cat) {
            orphans += 1;
            cat = FALLBACK_CATEGORY_ID;
        }
        const clean = sanitizePublicProduct({
            ...raw,
            id,
            cat,
            categoryId: cat,
            prices: raw.prices,
            price: raw.price,
            order: numberOr(raw.order ?? raw.sort, index)
        });
        clean.id = id;
        clean.cat = cat;
        clean.categoryId = cat;
        normalizedProducts.push(cleanPublicProduct(clean));
    });

    if (orphans > 0 && !categoryIds.has(FALLBACK_CATEGORY_ID)) {
        const order = normalizedCategories.length;
        normalizedCategories.push({
            id: FALLBACK_CATEGORY_ID,
            name: FALLBACK_CATEGORY_NAME,
            order,
            sort: order,
            badge: null,
            active: true,
            __index: order
        });
    }

    normalizedCategories.sort((a, b) => (a.order - b.order) || (a.__index - b.__index));
    normalizedProducts.sort((a, b) => (numberOr(a.order, 0) - numberOr(b.order, 0)));

    const tenantData = {
        id: tenantId,
        name: text(tenant.name, 120),
        phone: text(tenant.phone, 40),
        address: text(tenant.address, 240),
        logo: typeof tenant.logo === 'string' ? tenant.logo : null
    };

    return {
        tenant: tenantData,
        settings: {
            currency: text(tenant.currency, 8) || 'ILS',
            vatRate: numberOr(tenant.vatRate, 0),
            taxMode: text(tenant.taxMode, 20) || 'inclusive',
            orderModes: tenant.orderModes ?? null,
            deliveryFee: tenant.deliveryFee ?? null,
            minOrder: tenant.minOrder ?? null
        },
        categories: normalizedCategories.map(({ __index, ...category }) => category),
        products: normalizedProducts
    };
}

export function catalogHash(catalog) {
    return crypto.createHash('sha256').update(canonicalJson(catalog)).digest('hex');
}

export const CATALOG_FALLBACK_CATEGORY_ID = FALLBACK_CATEGORY_ID;

/** حقول تشخيصية فقط — لا تُطبع أي قيم قد تكون شخصية. */
export function describeCatalog(catalog) {
    return {
        categories: catalog.categories.length,
        products: catalog.products.length,
        fallbackCategory: catalog.categories.some(category => category.id === FALLBACK_CATEGORY_ID),
        categoriesWithoutProducts: catalog.categories.filter(category =>
            !catalog.products.some(product => product.cat === category.id)).length
    };
}
