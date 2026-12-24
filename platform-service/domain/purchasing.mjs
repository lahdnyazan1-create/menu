// ============================================================
//  Lamsa — قراءات المشتريات الخادمية (M1.5)
//  أوامر الشراء والاستلام الجزئي تُحسب على السيرفر فقط؛
//  الحركات والمستويات تُكتب عبر operations.js.
// ============================================================

export const PURCHASE_PAGE_MAX = 200;
export const PURCHASE_MAX_LINES = 100;

export function purchaseOrders(state = {}, { branchId = null, status = null, supplierId = null, limit = 50, cursor = 0 } = {}) {
    const size = Math.max(1, Math.min(PURCHASE_PAGE_MAX, Number(limit) || 50));
    const offset = Math.max(0, Number(cursor) || 0);
    const all = (state.purchaseOrders || [])
        .filter(order => (!branchId || order.branchId === branchId)
            && (!status || order.status === status)
            && (!supplierId || order.supplierId === supplierId))
        .slice()
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const suppliers = new Map((state.suppliers || []).map(supplier => [supplier.id, supplier.name]));
    const page = all.slice(offset, offset + size).map(order => ({
        ...order,
        supplierName: order.supplierId ? suppliers.get(order.supplierId) || order.supplierId : null,
        remainingLines: (order.lines || []).map(line => ({
            itemId: line.itemId,
            ordered: line.qty,
            received: Number(line.receivedQty) || 0,
            remaining: Math.max(0, Math.round(((Number(line.qty) || 0) - (Number(line.receivedQty) || 0)) * 1000) / 1000)
        }))
    }));
    return {
        rows: page,
        total: all.length,
        hasMore: offset + size < all.length,
        nextCursor: offset + size < all.length ? offset + size : null
    };
}

export function normalizePurchaseLines(state, { lines, branchId } = {}) {
    if (!Array.isArray(lines) || !lines.length) {
        throw Object.assign(new Error('سطور أمر الشراء مطلوبة'), { status: 400, code: 'INVALID_LINES' });
    }
    if (lines.length > PURCHASE_MAX_LINES) {
        throw Object.assign(new Error(`الحد ${PURCHASE_MAX_LINES} سطراً`), { status: 400, code: 'TOO_MANY_LINES' });
    }
    const items = new Set((state.items || []).map(item => String(item.id)));
    const seen = new Set();
    return lines.map((line, index) => {
        const itemId = String(line?.itemId || '').trim();
        if (!items.has(itemId)) {
            throw Object.assign(new Error(`صنف غير معروف في السطر ${index + 1}`), { status: 400, code: 'UNKNOWN_ITEM' });
        }
        if (seen.has(itemId)) {
            throw Object.assign(new Error(`تكرار الصنف ${itemId}`), { status: 400, code: 'DUPLICATE_ITEM' });
        }
        seen.add(itemId);
        const qty = Number(line?.qty);
        if (!Number.isFinite(qty) || qty <= 0 || qty > 1_000_000) {
            throw Object.assign(new Error(`كمية غير صالحة في السطر ${index + 1}`), { status: 400, code: 'INVALID_QTY' });
        }
        const unitCost = Number(line?.unitCost);
        if (!Number.isInteger(unitCost) || unitCost < 0 || unitCost > 100_000_000) {
            throw Object.assign(new Error(`تكلفة غير صالحة في السطر ${index + 1}`), { status: 400, code: 'INVALID_COST' });
        }
        return { itemId, qty: Math.round(qty * 1000) / 1000, unitCost };
    });
}

export function normalizeReceiptLines(order, { lines } = {}) {
    if (!Array.isArray(lines) || !lines.length) {
        throw Object.assign(new Error('سطور الاستلام مطلوبة'), { status: 400, code: 'INVALID_LINES' });
    }
    if (lines.length > PURCHASE_MAX_LINES) {
        throw Object.assign(new Error('عدد سطور الاستلام كبير'), { status: 400, code: 'TOO_MANY_LINES' });
    }
    const seen = new Set();
    return lines.map((line, index) => {
        const itemId = String(line?.itemId || '').trim();
        const poLine = (order.lines || []).find(entry => entry.itemId === itemId);
        if (!poLine) {
            throw Object.assign(new Error(`سطر لا يخص أمر الشراء: ${index + 1}`), { status: 400, code: 'UNKNOWN_ITEM' });
        }
        if (seen.has(itemId)) {
            throw Object.assign(new Error(`تكرار الصنف ${itemId}`), { status: 400, code: 'DUPLICATE_ITEM' });
        }
        seen.add(itemId);
        const qty = Number(line?.qty);
        const remaining = Math.round(((Number(poLine.qty) || 0) - (Number(poLine.receivedQty) || 0)) * 1000) / 1000;
        if (!Number.isFinite(qty) || qty <= 0 || qty > remaining) {
            throw Object.assign(new Error(`كمية غير صالحة أو تتجاوز المتبقي: ${itemId}`), { status: 400, code: 'INVALID_QTY' });
        }
        const unitCost = line?.unitCost == null ? poLine.unitCost : Number(line.unitCost);
        if (!Number.isInteger(unitCost) || unitCost < 0 || unitCost > 100_000_000) {
            throw Object.assign(new Error(`تكلفة غير صالحة: ${itemId}`), { status: 400, code: 'INVALID_COST' });
        }
        return { itemId, qty: Math.round(qty * 1000) / 1000, unitCost };
    });
}
