// ============================================================
//  Lamsa Ops — محرك المخزون (Inventory Engine)
//  - مستويات مخزون لكل فرع على حدة
//  - متوسط تكلفة مرجّح (Weighted Average) عند كل استلام
//  - حركات: استلام، صرف، تالف، جرد، تحويل بين الفروع، بيع
//  - تنبيهات إعادة الطلب + كمية الطلب المقترحة
//  الكميات تقبل كسور (0.250 كغ) لكن المبالغ أعداد صحيحة minor.
// ============================================================

export const UNITS = {
    kg: { id: 'kg', label: 'كغ', base: 'kg', factor: 1, decimal: true },
    g: { id: 'g', label: 'غرام', base: 'kg', factor: 0.001, decimal: true },
    l: { id: 'l', label: 'لتر', base: 'l', factor: 1, decimal: true },
    ml: { id: 'ml', label: 'مل', base: 'l', factor: 0.001, decimal: true },
    piece: { id: 'piece', label: 'حبة', base: 'piece', factor: 1, decimal: false },
    pack: { id: 'pack', label: 'عبوة', base: 'piece', factor: 1, decimal: false },
    box: { id: 'box', label: 'صندوق', base: 'piece', factor: 1, decimal: false }
};

export const MOVE_TYPES = {
    receipt: 'استلام',
    issue: 'صرف',
    sale: 'بيع (وصفة)',
    waste: 'تالف',
    count: 'جرد',
    transfer_out: 'تحويل صادر',
    transfer_in: 'تحويل وارد',
    adjustment: 'تسوية'
};

export function unitLabel(unit) {
    return UNITS[unit]?.label || unit || '';
}

export function roundQty(qty) {
    const n = Number(qty) || 0;
    return Math.round(n * 1000) / 1000;
}

/** تحويل كمية بين وحدتين متوافقتين */
export function convertQty(qty, fromUnit, toUnit) {
    const from = UNITS[fromUnit];
    const to = UNITS[toUnit];
    if (!from || !to) return roundQty(qty);
    if (from.base !== to.base) return roundQty(qty); // وحدات غير متوافقة — تُترك كما هي
    return roundQty((Number(qty) || 0) * from.factor / to.factor);
}

export function createItem(input = {}) {
    return {
        id: input.id || null,
        name: String(input.name || '').trim(),
        sku: String(input.sku || '').trim(),
        unit: UNITS[input.unit] ? input.unit : 'piece',
        category: input.category || 'عام',
        supplierId: input.supplierId || null,
        // تكلفة مرجعية للوحدة (minor units) — تُحدَّث بمتوسط مرجّح عند الاستلام
        unitCost: Math.max(0, Math.round(Number(input.unitCost) || 0)),
        reorderPoint: Number(input.reorderPoint) || 0,
        parLevel: Number(input.parLevel) || 0,
        shelfLifeDays: Math.max(0, Number(input.shelfLifeDays) || 0),
        storage: input.storage || 'dry',
        active: input.active !== false,
        notes: input.notes || ''
    };
}

/** مستوى مخزون ابتدائي لفرع */
export function newLevel(branchId, itemId, qty = 0, avgCost = 0) {
    return {
        // معرّف ثابت يسمح بحفظ المستوى كمستند سيرفر (المفتاح الفرع+الصنف).
        id: levelKey(branchId, itemId),
        branchId,
        itemId,
        qty: roundQty(qty),
        avgCost: Math.max(0, Math.round(Number(avgCost) || 0)),
        updatedAt: new Date().toISOString()
    };
}

export function findLevel(levels, branchId, itemId) {
    return (levels || []).find(l => l.branchId === branchId && l.itemId === itemId) || null;
}

export function levelKey(branchId, itemId) {
    return `${branchId}::${itemId}`;
}

function cloneLevel(level, branchId, itemId) {
    return level ? { ...level } : newLevel(branchId, itemId, 0, 0);
}

/**
 * استلام مخزون: يحدّث الكمية ومتوسط التكلفة المرجّح.
 * يعيد { level, value } حيث value = قيمة الاستلام.
 */
export function receive(level, { qty, unitCost, at = new Date() }) {
    const q = Math.max(0, roundQty(qty));
    const cost = Math.max(0, Math.round(Number(unitCost) || 0));
    const current = cloneLevel(level, level?.branchId, level?.itemId);
    const oldValue = current.qty * current.avgCost;
    const addedValue = q * cost;
    const newQty = roundQty(current.qty + q);
    const newAvg = newQty > 0 ? Math.round((oldValue + addedValue) / newQty) : cost;
    return {
        level: { ...current, qty: newQty, avgCost: newAvg, updatedAt: new Date(at).toISOString() },
        value: Math.round(addedValue)
    };
}

/**
 * صرف مخزون (بيع/وصفة/تالف/تحويل صادر).
 * التكلفة بسعر المتوسط المرجّح. لا يسمح بكمية سالبة (يقتطع حتى الصفر ويسجل النقص).
 */
export function issue(level, { qty, allowNegative = false, at = new Date() }) {
    const current = cloneLevel(level, level?.branchId, level?.itemId);
    const requested = Math.max(0, roundQty(qty));
    const available = current.qty;
    const taken = allowNegative ? requested : Math.min(requested, available);
    const newQty = roundQty(available - taken);
    return {
        level: { ...current, qty: newQty, updatedAt: new Date(at).toISOString() },
        value: Math.round(taken * current.avgCost),
        shortage: roundQty(requested - taken),
        unitCost: current.avgCost
    };
}

/** جرد فعلي: تسوية الكمية إلى العدّ الفعلي وحساب الفرق بقيمته */
export function adjustToCount(level, { countedQty, at = new Date() }) {
    const current = cloneLevel(level, level?.branchId, level?.itemId);
    const counted = Math.max(0, roundQty(countedQty));
    const diff = roundQty(counted - current.qty);
    return {
        level: { ...current, qty: counted, updatedAt: new Date(at).toISOString() },
        varianceQty: diff,
        varianceValue: Math.round(diff * current.avgCost),
        unitCost: current.avgCost
    };
}

/** تحويل بين فرعين (خصم من المصدر وإضافة للهدف بنفس التكلفة) */
export function transfer(fromLevel, toLevel, { qty, at = new Date() }) {
    const q = Math.max(0, roundQty(qty));
    const out = issue(fromLevel, { qty: q, at });
    const cost = out.unitCost || toLevel?.avgCost || 0;
    const inResult = receive(toLevel, { qty: out.value > 0 && q > 0 ? q : 0, unitCost: cost, at });
    return {
        from: out.level,
        to: inResult.level,
        value: out.value,
        unitCost: cost,
        shortage: out.shortage
    };
}

/**
 * إنشاء حركة مخزون قياسية (للحفظ في stockMoves)
 */
export function createMove({ itemId, branchId, type, qty, unitCost = 0, value = 0, refType = null, refId = null, note = '', by = null, at = new Date(), balanceAfter = null, id = null }) {
    if (!MOVE_TYPES[type]) throw new Error(`نوع حركة غير معروف: ${type}`);
    return {
        id: id || `${refType || 'mv'}:${refId || ''}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`,
        itemId,
        branchId,
        type,
        qty: roundQty(qty),
        unitCost: Math.round(Number(unitCost) || 0),
        value: Math.round(Number(value) || 0),
        refType,
        refId,
        note: String(note || '').slice(0, 200),
        by,
        balanceAfter: balanceAfter == null ? null : roundQty(balanceAfter),
        at: new Date(at).toISOString()
    };
}

/** حالة المخزون للعرض: نفد / منخفض / جيد */
export function stockStatus(item, level) {
    const qty = level?.qty || 0;
    const reorder = Number(item?.reorderPoint) || 0;
    if (qty <= 0) return { status: 'out', label: 'نفد', color: 'danger' };
    if (qty <= reorder) return { status: 'low', label: 'منخفض', color: 'warn' };
    return { status: 'ok', label: 'جيد', color: 'ok' };
}

/** قيمة المخزون (المتوسط المرجّح) */
export function valuation(levels, items, { branchId } = {}) {
    const itemsById = new Map((items || []).map(i => [i.id, i]));
    let total = 0;
    const rows = [];
    for (const level of levels || []) {
        if (branchId && level.branchId !== branchId) continue;
        const value = Math.round(level.qty * level.avgCost);
        total += value;
        rows.push({
            branchId: level.branchId,
            itemId: level.itemId,
            name: itemsById.get(level.itemId)?.name || level.itemId,
            qty: level.qty,
            unit: itemsById.get(level.itemId)?.unit || '',
            avgCost: level.avgCost,
            value
        });
    }
    return { total, rows };
}

/** استهلاك صنف من حركاته خلال فترة (لحساب متوسط الاستهلاك اليومي) */
export function usageFromMoves(moves, itemId, { from, to, branchId } = {}) {
    let qty = 0;
    for (const m of moves || []) {
        if (m.itemId !== itemId) continue;
        if (branchId && m.branchId !== branchId) continue;
        if (!['issue', 'sale', 'waste', 'transfer_out'].includes(m.type)) continue;
        const at = new Date(m.at);
        if (from && at < new Date(from)) continue;
        if (to && at > new Date(to)) continue;
        qty += Math.abs(Number(m.qty) || 0);
    }
    return roundQty(qty);
}

export function averageDailyUsage(moves, itemId, days = 30, options = {}) {
    const d = Math.max(1, Number(days) || 30);
    return roundQty(usageFromMoves(moves, itemId, options) / d);
}

/**
 * اقتراح إعادة الطلب:
 * الطلب = تغطية فترة التوريد + مخزون أمان − المتاح (مع مراعاة عبوات الشراء)
 */
export function reorderSuggestion(item, level, { dailyUsage = 0, leadTimeDays = 3, safetyDays = 2, packSize = 0 } = {}) {
    const onHand = level?.qty || 0;
    const lead = Math.max(0, Number(leadTimeDays) || 0);
    const safety = Math.max(0, Number(safetyDays) || 0);
    const need = roundQty(dailyUsage * (lead + safety) - onHand);
    const reorderPoint = Number(item?.reorderPoint) || roundQty(dailyUsage * lead);
    if (need <= 0) {
        return { needed: false, qty: 0, reorderPoint: roundQty(reorderPoint), coverageDays: dailyUsage > 0 ? roundQty(onHand / dailyUsage) : null };
    }
    let qty = need;
    const pack = Number(packSize) || 0;
    if (pack > 0) qty = Math.ceil(need / pack) * pack;
    return {
        needed: true,
        qty: roundQty(qty),
        rawQty: need,
        reorderPoint: roundQty(reorderPoint),
        coverageDays: dailyUsage > 0 ? roundQty(onHand / dailyUsage) : null
    };
}

/** أصناف تحتاج طلباً مرتبة بالأولوية */
export function lowStockList(items, levels, moves, { branchId, leadTimeDays = 3, safetyDays = 2 } = {}) {
    const result = [];
    for (const item of items || []) {
        if (item.active === false) continue;
        const level = findLevel(levels, branchId, item.id);
        const status = stockStatus(item, level);
        if (status.status === 'ok') continue;
        const daily = averageDailyUsage(moves, item.id, 30, { branchId });
        const suggestion = reorderSuggestion(item, level, { dailyUsage: daily, leadTimeDays, safetyDays, packSize: item.packSize || 0 });
        result.push({ item, level, status, dailyUsage: daily, suggestion });
    }
    return result.sort((a, b) => (a.status.status === 'out' ? -1 : 1) - (b.status.status === 'out' ? -1 : 1));
}

/** ملخص حركة صنف (للبطاقة التفصيلية) */
export function itemHistory(moves, itemId, { branchId, limit = 50 } = {}) {
    return (moves || [])
        .filter(m => m.itemId === itemId && (!branchId || m.branchId === branchId))
        .sort((a, b) => new Date(b.at) - new Date(a.at))
        .slice(0, limit);
}
