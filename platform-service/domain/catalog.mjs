// ============================================================
//  Lamsa — كتالوج المنيو المحلي (منتجات/تصنيفات) — سلطة v1
//  كل التعديلات تُحفظ في SQLite أولاً؛ لا كتابة تشغيلية سحابية.
// ============================================================

import { newId } from '../../js/ops/core/id.js';

export const CATALOG_PAGE_MAX = 500;

const bad = (message, code, status = 400) => Object.assign(new Error(message), { status, code });

export function normalizeCategoryInput(input = {}, existing = null) {
    const name = String(input.name ?? existing?.name ?? '').trim();
    if (name.length < 1 || name.length > 80) throw bad('اسم التصنيف مطلوب (1–80)', 'INVALID_NAME');
    const order = Number(input.order ?? existing?.order ?? 0);
    if (!Number.isFinite(order) || order < 0 || order > 1_000_000) throw bad('ترتيب التصنيف غير صالح', 'INVALID_ORDER');
    return {
        ...(existing || {}),
        id: existing?.id || null,
        name,
        order: Math.round(order),
        active: input.active === undefined ? (existing?.active !== false) : input.active !== false,
        updatedAt: new Date().toISOString()
    };
}

export function normalizeProductInput(input = {}, existing = null, state = {}) {
    const name = String(input.name ?? existing?.name ?? '').trim();
    if (name.length < 1 || name.length > 120) throw bad('اسم الصنف مطلوب (1–120)', 'INVALID_NAME');
    const catRaw = input.cat ?? input.categoryId ?? existing?.cat ?? existing?.categoryId ?? null;
    const cat = catRaw == null ? null : String(catRaw).trim();
    if (cat && !(state.categories || []).some(category => category.id === cat)) {
        throw bad('التصنيف غير موجود', 'UNKNOWN_CATEGORY');
    }
    const pricesRaw = input.prices ?? existing?.prices;
    if (!pricesRaw || typeof pricesRaw !== 'object' || Array.isArray(pricesRaw) || !Object.keys(pricesRaw).length) {
        throw bad('أسعار الصنف مطلوبة', 'INVALID_PRICES');
    }
    const prices = {};
    for (const [size, value] of Object.entries(pricesRaw)) {
        const key = String(size).trim().slice(0, 40);
        const price = Number(value);
        if (!key || !Number.isFinite(price) || price < 0 || price > 1_000_000) {
            throw bad(`سعر غير صالح للحجم ${key || '?'}`, 'INVALID_PRICES');
        }
        prices[key] = price;
    }
    const order = Number(input.order ?? existing?.order ?? 0);
    if (!Number.isFinite(order) || order < 0 || order > 1_000_000) throw bad('ترتيب الصنف غير صالح', 'INVALID_ORDER');
    const extras = input.extras === undefined ? (existing?.extras || []) : input.extras;
    if (!Array.isArray(extras) || extras.length > 30) throw bad('الإضافات غير صالحة', 'INVALID_EXTRAS');
    const cleanExtras = extras.map(extra => {
        const extraName = String(extra?.name || '').trim().slice(0, 60);
        const price = Number(extra?.price) || 0;
        if (!Number.isFinite(price) || price < 0) throw bad('سعر إضافة غير صالح', 'INVALID_EXTRAS');
        return extraName ? { name: extraName, price } : null;
    }).filter(Boolean);
    return {
        ...(existing || {}),
        id: existing?.id || null,
        name,
        cat,
        categoryId: cat,
        prices,
        desc: String(input.desc ?? existing?.desc ?? '').slice(0, 500),
        img: String(input.img ?? existing?.img ?? '').slice(0, 1000),
        badge: String(input.badge ?? existing?.badge ?? '').slice(0, 40),
        station: String(input.station ?? existing?.station ?? '').slice(0, 30),
        hasSizes: input.hasSizes === undefined ? Boolean(existing?.hasSizes) : input.hasSizes === true,
        extras: cleanExtras,
        hasExtras: cleanExtras.length > 0,
        active: input.active === undefined ? (existing?.active !== false) : input.active !== false,
        available: input.available === undefined ? (existing?.available !== false) : input.available !== false,
        order: Math.round(order),
        updatedAt: new Date().toISOString()
    };
}

export function listCategories(state = {}) {
    return (state.categories || []).slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name).localeCompare(String(b.name)));
}

export function listProducts(state = {}, { categoryId = null, active = null, limit = CATALOG_PAGE_MAX, cursor = 0 } = {}) {
    const all = (state.products || [])
        .filter(product => !categoryId || product.cat === categoryId || product.categoryId === categoryId)
        .filter(product => active === null || (active ? product.active !== false : product.active === false))
        .slice()
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name).localeCompare(String(b.name)));
    const offset = Math.max(0, Number(cursor) || 0);
    const size = Math.max(1, Math.min(CATALOG_PAGE_MAX, Number(limit) || CATALOG_PAGE_MAX));
    return {
        rows: all.slice(offset, offset + size),
        total: all.length,
        hasMore: offset + size < all.length,
        nextCursor: offset + size < all.length ? offset + size : null
    };
}

export function createCategory(state, input) {
    const category = normalizeCategoryInput(input);
    category.id = `cat_${newId('')}`;
    return {
        category,
        next: { ...state, categories: [...(state.categories || []), category] }
    };
}

export function updateCategory(state, id, input) {
    const existing = (state.categories || []).find(category => category.id === id);
    if (!existing) throw bad('التصنيف غير موجود', 'CATEGORY_NOT_FOUND', 404);
    const category = normalizeCategoryInput(input, existing);
    category.id = id;
    return {
        category,
        next: { ...state, categories: (state.categories || []).map(entry => entry.id === id ? category : entry) }
    };
}

export function deleteCategory(state, id) {
    const existing = (state.categories || []).find(category => category.id === id);
    if (!existing) throw bad('التصنيف غير موجود', 'CATEGORY_NOT_FOUND', 404);
    if ((state.products || []).some(product => product.cat === id || product.categoryId === id)) {
        throw bad('لا يمكن حذف تصنيف يحتوي أصنافاً', 'CATEGORY_NOT_EMPTY', 409);
    }
    return { category: existing, next: { ...state, categories: (state.categories || []).filter(entry => entry.id !== id) } };
}

export function createProduct(state, input) {
    const product = normalizeProductInput(input, null, state);
    product.id = `prd_${newId('')}`;
    return {
        product,
        next: { ...state, products: [...(state.products || []), product] }
    };
}

export function updateProduct(state, id, input) {
    const existing = (state.products || []).find(product => product.id === id);
    if (!existing) throw bad('الصنف غير موجود', 'PRODUCT_NOT_FOUND', 404);
    const product = normalizeProductInput(input, existing, state);
    product.id = id;
    return {
        product,
        next: { ...state, products: (state.products || []).map(entry => entry.id === id ? product : entry) }
    };
}

export function deleteProduct(state, id) {
    const existing = (state.products || []).find(product => product.id === id);
    if (!existing) throw bad('الصنف غير موجود', 'PRODUCT_NOT_FOUND', 404);
    return {
        product: existing,
        next: {
            ...state,
            products: (state.products || []).filter(entry => entry.id !== id),
            recipes: (state.recipes || []).filter(entry => entry.productId !== id)
        }
    };
}
