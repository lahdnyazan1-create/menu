// ============================================================
//  Lamsa Ops — إدارة الوصفات والتكلفة (Recipe & Costing)
//  يحسب تكلفة الطبق من مكونات المخزون (متوسط التكلفة) + الهدر +
//  التغليف + العمالة + المصاريف غير المباشرة، ثم يقترح سعر بيع
//  يحقق هامشاً مستهدفاً مع مراعاة الضريبة.
// ============================================================
import { pct, safeRatio } from '../core/money.js';
import { convertQty, roundQty, findLevel } from './inventory.js';

export function createRecipe(input = {}) {
    return {
        id: input.id || input.productId || null,
        productId: input.productId || null,
        name: input.name || '',
        // مكونات الوصفة: كمية بوحدة الصنف نفسه (أو محوّلة)
        lines: (input.lines || []).map(l => ({
            itemId: l.itemId,
            qty: roundQty(l.qty),
            unit: l.unit || null,
            wastePct: Math.max(0, Number(l.wastePct) || 0),
            note: l.note || ''
        })),
        // حصص الوصفة الواحدة (batch): الوجبة تكفي N حصة
        yieldQty: Math.max(1, Number(input.yieldQty) || 1),
        packagingItemId: input.packagingItemId || null,
        packagingQty: roundQty(input.packagingQty || 0),
        laborMinutes: Math.max(0, Number(input.laborMinutes) || 0),
        laborRatePerHour: Math.max(0, Math.round(Number(input.laborRatePerHour) || 0)),
        overheadPct: Math.max(0, Number(input.overheadPct) || 0),
        targetMarginPct: Math.max(0, Math.min(95, Number(input.targetMarginPct) || 65)),
        active: input.active !== false,
        updatedAt: new Date().toISOString()
    };
}

/**
 * تكلفة الوصفة.
 * @param recipe
 * @param items قائمة أصناف المخزون (لأسعار الوحدة والوحدات)
 * @param levels مستويات المخزون (لتكلفة الفرع الفعلية) — اختياري
 */
export function computeRecipeCost(recipe, items, levels = [], branchId = null) {
    const itemsById = new Map((items || []).map(i => [i.id, i]));
    const lines = [];
    let ingredientCost = 0;
    let missing = 0;

    for (const line of recipe?.lines || []) {
        const item = itemsById.get(line.itemId);
        if (!item) {
            missing++;
            continue;
        }
        let qty = Number(line.qty) || 0;
        // الوحدة: إن خالفت وحدة الصنف نحوّلها
        if (line.unit && line.unit !== item.unit) qty = convertQty(qty, line.unit, item.unit);
        const level = branchId ? findLevel(levels, branchId, item.id) : (levels || []).find(l => l.itemId === item.id);
        const unitCost = level?.avgCost || item.unitCost || 0;
        const wasteFactor = 1 + Math.max(0, Number(line.wastePct) || 0) / 100;
        const grossQty = qty * wasteFactor;
        const cost = Math.round(grossQty * unitCost);

        ingredientCost += cost;
        lines.push({
            itemId: item.id,
            name: item.name,
            qty,
            unit: item.unit,
            wastePct: line.wastePct || 0,
            grossQty: roundQty(grossQty),
            unitCost,
            cost
        });
    }

    // التغليف
    let packagingCost = 0;
    if (recipe?.packagingItemId && recipe.packagingQty > 0) {
        const packItem = itemsById.get(recipe.packagingItemId);
        if (packItem) {
            const level = branchId ? findLevel(levels, branchId, packItem.id) : (levels || []).find(l => l.itemId === packItem.id);
            const unitCost = level?.avgCost || packItem.unitCost || 0;
            packagingCost = Math.round(recipe.packagingQty * unitCost);
            lines.push({
                itemId: packItem.id,
                name: `${packItem.name} (تغليف)`,
                qty: recipe.packagingQty,
                unit: packItem.unit,
                wastePct: 0,
                grossQty: recipe.packagingQty,
                unitCost,
                cost: packagingCost,
                packaging: true
            });
        }
    }

    const portions = Math.max(1, Number(recipe?.yieldQty) || 1);
    const materialPerBatch = ingredientCost + packagingCost;
    const materialPerPortion = Math.round(materialPerBatch / portions);
    const laborPerBatch = Math.round(((Number(recipe?.laborMinutes) || 0) / 60) * (Number(recipe?.laborRatePerHour) || 0));
    const laborPerPortion = Math.round(laborPerBatch / portions);
    const overheadPerBatch = pct(materialPerBatch + laborPerBatch, Number(recipe?.overheadPct) || 0);
    const overheadPerPortion = Math.round(overheadPerBatch / portions);

    const totalCostPerPortion = materialPerPortion + laborPerPortion + overheadPerPortion;

    return {
        lines,
        missingItems: missing,
        portions,
        materialPerBatch,
        materialPerPortion,
        packagingCost,
        laborPerBatch,
        laborPerPortion,
        overheadPerBatch,
        overheadPerPortion,
        totalCostPerPortion,
        foodCostPctOfPrice: null
    };
}

/**
 * تحليل هامش سعر بيع مقارنة بالتكلفة.
 * @param priceMinor سعر البيع شامل/غير شامل الضريبة حسب priceIncludesVat
 */
export function marginAnalysis(priceMinor, costPerPortion, { vatRate = 0, priceIncludesVat = true } = {}) {
    const price = Math.max(0, Math.round(Number(priceMinor) || 0));
    const netPrice = priceIncludesVat ? price - pct(price, vatRate) : price;
    const profit = netPrice - costPerPortion;
    const marginPct = safeRatio(profit, netPrice, 0) * 100;
    const markupPct = safeRatio(profit, costPerPortion, 0) * 100;
    return {
        price,
        netPrice,
        vat: priceIncludesVat ? price - netPrice : pct(price, vatRate),
        cost: costPerPortion,
        profit,
        marginPct: Math.round(marginPct * 10) / 10,
        markupPct: Math.round(markupPct * 10) / 10,
        foodCostPct: safeRatio(costPerPortion, netPrice, 0) * 100
    };
}

/**
 * اقتراح سعر بيع لتحقيق هامش مستهدف.
 * marginPct = (price - cost) / price  →  price = cost / (1 - margin)
 */
export function suggestPrice(costPerPortion, { targetMarginPct = 65, vatRate = 0, roundTo = 25, priceIncludesVat = true } = {}) {
    const margin = Math.min(95, Math.max(0, Number(targetMarginPct) || 0)) / 100;
    const cost = Math.max(0, Math.round(Number(costPerPortion) || 0));
    const rawNet = margin >= 0.95 ? cost * 20 : cost / (1 - margin);
    const net = Math.round(rawNet);
    const gross = priceIncludesVat ? Math.round(net / (1 - vatRate / 100)) : net;
    const step = Math.max(1, Math.round(Number(roundTo) || 0));
    const rounded = Math.ceil(gross / step) * step;
    const analysis = marginAnalysis(rounded, cost, { vatRate, priceIncludesVat });
    return { suggestedPrice: rounded, netPrice: analysis.netPrice, analysis };
}

/** متوسط تكلفة المواد كنسبة من سعر بيع (مؤشر Food Cost %) */
export function foodCostPct(salesRevenue, costOfGoods) {
    return Math.round(safeRatio(costOfGoods, salesRevenue, 0) * 1000) / 10;
}

/** أين يُستخدم هذا الصنف؟ (لتقييم أثر تغيّر السعر) */
export function whereUsed(itemId, recipes, products = []) {
    const productsById = new Map((products || []).map(p => [p.id, p]));
    return (recipes || [])
        .filter(r => (r.lines || []).some(l => l.itemId === itemId) || r.packagingItemId === itemId)
        .map(r => ({
            recipe: r,
            productName: productsById.get(r.productId)?.name || r.name || r.productId
        }));
}

/**
 * أثر تغيّر تكلفة صنف على تكلفة الأطباق (تحليل حساسية).
 * @param deltaPct نسبة التغيّر (مثلاً 10 لزيادة 10%)
 */
export function costImpact(itemId, deltaPct, recipes, items, levels = [], branchId = null) {
    const before = [];
    for (const recipe of recipes || []) {
        if (!(recipe.lines || []).some(l => l.itemId === itemId) && recipe.packagingItemId !== itemId) continue;
        const cost = computeRecipeCost(recipe, items, levels, branchId);
        before.push({ productId: recipe.productId, cost: cost.totalCostPerPortion });
    }
    const itemsAfter = (items || []).map(i => i.id === itemId ? { ...i, unitCost: Math.round(i.unitCost * (1 + deltaPct / 100)) } : i);
    const levelsAfter = (levels || []).map(l => l.itemId === itemId ? { ...l, avgCost: Math.round(l.avgCost * (1 + deltaPct / 100)) } : l);
    const after = [];
    for (const recipe of recipes || []) {
        if (!(recipe.lines || []).some(l => l.itemId === itemId) && recipe.packagingItemId !== itemId) continue;
        const cost = computeRecipeCost(recipe, itemsAfter, levelsAfter, branchId);
        after.push({ productId: recipe.productId, cost: cost.totalCostPerPortion });
    }
    const rows = before.map((b, i) => ({
        productId: b.productId,
        before: b.cost,
        after: after[i]?.cost || b.cost,
        delta: (after[i]?.cost || b.cost) - b.cost
    }));
    return { rows, affected: rows.length, totalDelta: rows.reduce((a, r) => a + r.delta, 0) };
}

/** ملخص تكاليف كل الوصفات مع الهوامش (لجدول الإدارة) */
export function recipeSummary(recipes, items, products, levels, branchId, { vatRate = 0 } = {}) {
    const productsById = new Map((products || []).map(p => [p.id, p]));
    return (recipes || []).map(recipe => {
        const cost = computeRecipeCost(recipe, items, levels, branchId);
        const product = productsById.get(recipe.productId);
        const price = product ? productPrice(product) : 0;
        const margin = marginAnalysis(price, cost.totalCostPerPortion, { vatRate, priceIncludesVat: true });
        return {
            recipe,
            product,
            cost: cost.totalCostPerPortion,
            breakdown: cost,
            margin
        };
    }).filter(r => r.product);
}

/** سعر الصنف (يدعم الأحجام: نأخذ M ثم S ثم L ثم السعر العادي) */
export function productPrice(product) {
    const prices = product?.prices || {};
    if (product?.hasSizes) return Number(prices.M || prices.S || prices.L || 0);
    return Number(prices['عادي'] || prices.regular || product?.price || 0);
}
