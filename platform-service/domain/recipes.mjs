// ============================================================
//  Lamsa — الوصفات والتكلفة على السيرفر (M1.6)
//  التكلفة تُحسب من مواد/مستويات الفرع، لا من أرقام العميل.
// ============================================================

import {
    computeRecipeCost, marginAnalysis, suggestPrice, productPrice
} from '../../js/ops/domain/recipes.js';
import { roundQty } from '../../js/ops/domain/inventory.js';

export const RECIPE_MAX_LINES = 100;

export function recipeCostView(state, recipe, { branchId = null } = {}) {
    if (!recipe) return null;
    const settings = state.settings || {};
    const cost = computeRecipeCost(recipe, state.items || [], state.levels || [], branchId || null);
    const product = (state.products || []).find(entry => entry.id === recipe.productId) || null;
    const priceMinor = product ? Math.round(productPrice(product) * 100) : 0;
    const margin = priceMinor > 0
        ? marginAnalysis(priceMinor, cost.totalCostPerPortion, {
            vatRate: Number(settings.vatRate) || 0,
            priceIncludesVat: settings.taxMode !== 'exclusive'
        })
        : null;
    const suggestion = suggestPrice(cost.totalCostPerPortion, {
        targetMarginPct: recipe.targetMarginPct ?? 65,
        vatRate: Number(settings.vatRate) || 0,
        roundTo: 25,
        priceIncludesVat: settings.taxMode !== 'exclusive'
    });
    return {
        id: recipe.id || recipe.productId,
        productId: recipe.productId,
        productName: product?.name || recipe.name || recipe.productId,
        branchId: branchId || null,
        lines: cost.lines,
        missingItems: cost.missingItems,
        cost: {
            materialPerPortion: cost.materialPerPortion,
            laborPerPortion: cost.laborPerPortion,
            overheadPerPortion: cost.overheadPerPortion,
            totalCostPerPortion: cost.totalCostPerPortion
        },
        priceMinor,
        margin,
        suggestion,
        snapshot: recipe.costSnapshot || null,
        updatedAt: recipe.updatedAt || null
    };
}

export function normalizeRecipeLines(state, lines = []) {
    if (!Array.isArray(lines) || !lines.length) {
        throw Object.assign(new Error('مكونات الوصفة مطلوبة'), { status: 400, code: 'INVALID_LINES' });
    }
    if (lines.length > RECIPE_MAX_LINES) {
        throw Object.assign(new Error(`الحد ${RECIPE_MAX_LINES} سطراً`), { status: 400, code: 'TOO_MANY_LINES' });
    }
    const items = new Map((state.items || []).map(item => [String(item.id), item]));
    const seen = new Set();
    return lines.map((line, index) => {
        const itemId = String(line?.itemId || '').trim();
        const item = items.get(itemId);
        if (!item) throw Object.assign(new Error(`صنف غير معروف في السطر ${index + 1}`), { status: 400, code: 'UNKNOWN_ITEM' });
        if (seen.has(itemId)) throw Object.assign(new Error(`تكرار الصنف ${itemId}`), { status: 400, code: 'DUPLICATE_ITEM' });
        seen.add(itemId);
        const qty = Number(line?.qty);
        if (!Number.isFinite(qty) || qty <= 0 || qty > 1_000_000) {
            throw Object.assign(new Error(`كمية غير صالحة في السطر ${index + 1}`), { status: 400, code: 'INVALID_QTY' });
        }
        const wastePct = line?.wastePct == null ? 0 : Number(line.wastePct);
        if (!Number.isFinite(wastePct) || wastePct < 0 || wastePct > 100) {
            throw Object.assign(new Error(`نسبة هدر غير صالحة في السطر ${index + 1}`), { status: 400, code: 'INVALID_WASTE' });
        }
        return { itemId, qty: roundQty(qty), wastePct, unit: item.unit || null, note: String(line?.note || '').slice(0, 200) };
    });
}

export function normalizeRecipeInput(state, body = {}) {
    const lines = normalizeRecipeLines(state, body.lines);
    const packagingItemId = body.packagingItemId ? String(body.packagingItemId) : null;
    if (packagingItemId && !(state.items || []).some(item => item.id === packagingItemId)) {
        throw Object.assign(new Error('صنف التغليف غير معروف'), { status: 400, code: 'UNKNOWN_ITEM' });
    }
    const numeric = (value, name, { min = 0, max = 1_000_000, integer = false } = {}) => {
        const number = Number(value ?? 0);
        if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
            throw Object.assign(new Error(`${name} غير صالح`), { status: 400, code: 'INVALID_NUMBER' });
        }
        return number;
    };
    return {
        lines,
        yieldQty: Math.max(1, numeric(body.yieldQty ?? 1, 'عدد الحصص', { max: 10_000 })),
        packagingItemId,
        packagingQty: packagingItemId ? numeric(body.packagingQty ?? 0, 'كمية التغليف', { max: 100_000 }) : 0,
        laborMinutes: numeric(body.laborMinutes, 'دقائق العمالة', { max: 10_000 }),
        laborRatePerHour: Math.round(numeric(body.laborRatePerHour, 'أجر الساعة', { max: 100_000_000 })),
        overheadPct: numeric(body.overheadPct, 'المصاريف غير المباشرة', { max: 100 }),
        targetMarginPct: numeric(body.targetMarginPct ?? 65, 'الهامش المستهدف', { max: 95 })
    };
}
