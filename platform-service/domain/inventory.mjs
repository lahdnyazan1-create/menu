// ============================================================
//  Lamsa — قراءات المخزون الخادمية (M1.4)
//  الأرصدة والحركات تُبنى من حالة SQLite فقط، لا من أرقام العميل.
//  الكتابة تبقى في js/ops/domain/operations.js (نفس منطق العميل المختبَر).
// ============================================================

import { findLevel, stockStatus, valuation } from '../../js/ops/domain/inventory.js';

export const INVENTORY_MAX_LINES = 200;
export const INVENTORY_PAGE_MAX = 500;

export function inventoryBalances(state = {}, { branchId = null, lowOnly = false } = {}) {
    const items = state.items || [];
    const levels = state.levels || [];
    const itemsById = new Map(items.map(item => [item.id, item]));
    const rows = [];
    const push = (item, branch, level) => {
        const status = stockStatus(item, level || { qty: 0 });
        if (lowOnly && status.status === 'ok') return;
        rows.push({
            branchId: branch,
            itemId: item.id,
            name: item.name || item.id,
            unit: item.unit || '',
            qty: level ? level.qty : 0,
            avgCost: level ? level.avgCost : 0,
            value: level ? Math.round(level.qty * level.avgCost) : 0,
            reorderPoint: item.reorderPoint || 0,
            parLevel: item.parLevel || 0,
            status: status.status,
            statusLabel: status.label
        });
    };
    if (branchId) {
        for (const item of items) {
            if (item.active === false) continue;
            push(item, branchId, findLevel(levels, branchId, item.id));
        }
    } else {
        const covered = new Set();
        for (const level of levels) {
            const item = itemsById.get(level.itemId);
            if (!item || item.active === false) continue;
            covered.add(item.id);
            push(item, level.branchId, level);
        }
        for (const item of items) {
            if (item.active === false || covered.has(item.id)) continue;
            for (const branch of state.branches || []) push(item, branch.id, null);
        }
    }
    rows.sort((a, b) => a.name.localeCompare(b.name, 'ar') || String(a.branchId).localeCompare(String(b.branchId)));
    return {
        branchId,
        rows,
        totalValue: valuation(levels, items, { branchId }).total,
        lowCount: rows.filter(row => row.status !== 'ok').length
    };
}

export function inventoryMovements(state = {}, { branchId = null, itemId = null, limit = 100, cursor = 0 } = {}) {
    const size = Math.max(1, Math.min(INVENTORY_PAGE_MAX, Number(limit) || 100));
    const offset = Math.max(0, Number(cursor) || 0);
    const all = (state.stockMoves || [])
        .filter(move => (!branchId || move.branchId === branchId) && (!itemId || move.itemId === itemId))
        .slice()
        .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const page = all.slice(offset, offset + size);
    const itemsById = new Map((state.items || []).map(item => [item.id, item]));
    return {
        rows: page.map(move => ({ ...move, itemName: itemsById.get(move.itemId)?.name || move.itemId })),
        total: all.length,
        hasMore: offset + size < all.length,
        nextCursor: offset + size < all.length ? offset + size : null
    };
}

/** تحقق من سطور حركة مخزون قبل استدعاء منطق العمليات. */
export function normalizeInventoryLines(state, { branchId, lines, requireCost = false, priced = false } = {}) {
    if (!Array.isArray(lines) || !lines.length) {
        throw Object.assign(new Error('سطور الحركة مطلوبة'), { status: 400, code: 'INVALID_LINES' });
    }
    if (lines.length > INVENTORY_MAX_LINES) {
        throw Object.assign(new Error(`الحد ${INVENTORY_MAX_LINES} سطراً`), { status: 400, code: 'TOO_MANY_LINES' });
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
        const normalized = { itemId, qty: Math.round(qty * 1000) / 1000 };
        if (priced || requireCost) {
            const cost = line?.unitCost == null ? null : Number(line.unitCost);
            if (cost != null && (!Number.isInteger(cost) || cost < 0 || cost > 100_000_000)) {
                throw Object.assign(new Error(`تكلفة غير صالحة في السطر ${index + 1}`), { status: 400, code: 'INVALID_COST' });
            }
            if (priced && cost == null) {
                throw Object.assign(new Error(`تكلفة الوحدة مطلوبة في السطر ${index + 1}`), { status: 400, code: 'INVALID_COST' });
            }
            if (cost != null) normalized.unitCost = cost;
        }
        return normalized;
    });
}
