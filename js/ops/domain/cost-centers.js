// ============================================================
//  مراكز التكلفة — هيكل شجري وتحليل التكاليف دون تغيير القيد الأصلي
//  الربط عبر journal.lines[].costCenterId أو journal.costCenterId.
// ============================================================
import { newId } from '../core/id.js';

export const ALLOCATION_METHODS = Object.freeze({
    percent: 'نسبة مئوية',
    fixed: 'مبلغ ثابت',
    revenue: 'حسب الإيراد',
    quantity: 'حسب الكمية/الوزن',
    equal: 'توزيع متساوٍ',
    manual: 'يدوي'
});

function slug(text) {
    return String(text || '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
}

export function costCentersOf(state = {}) {
    return Array.isArray(state.costCenters) ? state.costCenters : [];
}

export function normalizeCostCenter(input = {}, existing = null, state = {}) {
    const name = String(input.name ?? existing?.name ?? '').trim();
    const code = slug(input.code ?? existing?.code ?? '');
    if (name.length < 2) throw new Error('اسم مركز التكلفة مطلوب');
    if (!code) throw new Error('رمز مركز التكلفة مطلوب');
    const parentId = input.parentId === undefined ? (existing?.parentId || null) : (input.parentId || null);
    if (parentId === existing?.id) throw new Error('لا يمكن أن يكون المركز أباً لنفسه');
    if (parentId && !costCentersOf(state).some(center => center.id === parentId)) throw new Error('المركز الأب غير موجود');
    if (parentId) {
        let cursor = costCentersOf(state).find(center => center.id === parentId);
        const seen = new Set([parentId]);
        while (cursor?.parentId) {
            if (cursor.parentId === existing?.id) throw new Error('هيكل مراكز التكلفة يحتوي دورة');
            if (seen.has(cursor.parentId)) throw new Error('هيكل مراكز التكلفة يحتوي دورة');
            seen.add(cursor.parentId);
            cursor = costCentersOf(state).find(center => center.id === cursor.parentId);
        }
    }
    const branchId = input.branchId === undefined ? (existing?.branchId || null) : (input.branchId || null);
    if (branchId && !(state.branches || []).some(branch => branch.id === branchId)) throw new Error('الفرع غير موجود');
    if (costCentersOf(state).some(center => center.code === code && center.id !== existing?.id)) {
        throw new Error('رمز مركز التكلفة مستخدم مسبقاً');
    }
    return {
        id: existing?.id || `cc_${code.toLowerCase()}`,
        code, name,
        description: String(input.description ?? existing?.description ?? '').slice(0, 300),
        branchId, parentId,
        active: input.active !== undefined ? Boolean(input.active) : (existing?.active !== false),
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };
}

export function saveCostCenter(state, input = {}) {
    const existing = input.id ? costCentersOf(state).find(center => center.id === input.id) : null;
    const center = normalizeCostCenter(input, existing, state);
    return {
        ...state,
        costCenters: existing
            ? costCentersOf(state).map(item => item.id === center.id ? center : item)
            : [...costCentersOf(state), center]
    };
}

export function toggleCostCenter(state, id) {
    const center = costCentersOf(state).find(item => item.id === id);
    if (!center) throw new Error('مركز التكلفة غير موجود');
    return {
        ...state,
        costCenters: costCentersOf(state).map(item => item.id === id ? { ...item, active: item.active === false, updatedAt: new Date().toISOString() } : item)
    };
}

export function costCenterTree(state = {}) {
    const centers = costCentersOf(state);
    const byParent = new Map();
    for (const center of centers) {
        const key = center.parentId || null;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(center);
    }
    const walk = (parentId, depth = 0) => (byParent.get(parentId) || [])
        .sort((a, b) => a.code.localeCompare(b.code))
        .flatMap(center => [{ ...center, depth }, ...walk(center.id, depth + 1)]);
    return walk(null);
}

export function costCenterPath(state, id) {
    const map = new Map(costCentersOf(state).map(center => [center.id, center]));
    const parts = [];
    let cursor = map.get(id);
    const seen = new Set();
    while (cursor && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        parts.unshift(cursor.name);
        cursor = cursor.parentId ? map.get(cursor.parentId) : null;
    }
    return parts.join(' / ') || '—';
}

function lineCenter(line, journal) {
    return line.costCenterId || journal.costCenterId || null;
}

export function costCenterDirectTotals(state = {}, { from = null, to = null, branchId = null } = {}) {
    const accounts = new Map((state.accounts || []).map(account => [account.code, account]));
    const rows = new Map();
    const ensure = id => {
        const key = id || null;
        if (!rows.has(key)) rows.set(key, { costCenterId: key, revenue: 0, expenses: 0, cogs: 0, lines: 0 });
        return rows.get(key);
    };
    for (const journal of state.journals || []) {
        if (journal.status === 'draft' || journal.status === 'void') continue;
        const day = String(journal.date || '').slice(0, 10);
        if (from && day < String(from).slice(0, 10)) continue;
        if (to && day > String(to).slice(0, 10)) continue;
        if (branchId && journal.branchId !== branchId) continue;
        for (const line of journal.lines || []) {
            const centerId = lineCenter(line, journal);
            const account = accounts.get(String(line.account)) || { type: String(line.account).startsWith('4') ? 'revenue' : 'expense' };
            const row = ensure(centerId);
            row.lines += 1;
            if (account.type === 'revenue') {
                const value = (Number(line.credit) || 0) - (Number(line.debit) || 0);
                row.revenue += account.contra ? -value : value;
            } else if (account.type === 'expense') {
                const value = (Number(line.debit) || 0) - (Number(line.credit) || 0);
                row.expenses += value;
                if (['5000', '5010'].includes(String(line.account))) row.cogs += value;
            }
        }
    }
    return rows;
}

export function allocationsOf(state = {}) {
    return Array.isArray(state.costAllocations) ? state.costAllocations : [];
}

export function saveAllocation(state, input = {}) {
    const sourceCenterId = String(input.sourceCenterId || '');
    if (!costCentersOf(state).some(center => center.id === sourceCenterId)) throw new Error('مركز التكلفة المصدر غير موجود');
    const method = ALLOCATION_METHODS[input.method] ? input.method : 'percent';
    const targets = (input.targets || []).map(target => ({
        costCenterId: String(target.costCenterId || ''),
        value: Math.max(0, Math.round(Number(target.value) || 0)),
        weight: Math.max(0, Number(target.weight) || 1)
    })).filter(target => target.costCenterId && costCentersOf(state).some(center => center.id === target.costCenterId));
    if (!targets.length) throw new Error('حدد مركز تكلفة مستهدفاً واحداً على الأقل');
    if (method === 'percent') {
        const total = targets.reduce((sum, target) => sum + target.value, 0);
        if (total === 100) {
            // واجهات/تكاملات قد ترسل 60 و40 بدل أساس 10000؛ نحوّلها مرة واحدة.
            targets.forEach(target => { target.value *= 100; });
        } else if (total !== 10000) {
            throw new Error('مجموع نسب التوزيع يجب أن يساوي 100%');
        }
    }
    if (method === 'fixed' && !targets.some(target => target.value > 0)) throw new Error('أدخل مبلغاً ثابتاً للتوزيع');
    if (method === 'quantity' && !targets.some(target => target.weight > 0)) throw new Error('أدخل أوزان التوزيع');
    if (String(input.from || '') > String(input.to || '')) throw new Error('بداية التوزيع بعد نهايته');
    const allocation = {
        id: newId('alloc'), sourceCenterId, method,
        from: input.from ? String(input.from).slice(0, 10) : null,
        to: input.to ? String(input.to).slice(0, 10) : null,
        targets, notes: String(input.notes || '').slice(0, 300),
        createdAt: new Date().toISOString(), createdBy: input.by || 'manager'
    };
    return { ...state, costAllocations: [...allocationsOf(state), allocation] };
}

export function costCenterReport(state = {}, { from = null, to = null, branchId = null } = {}) {
    const direct = costCenterDirectTotals(state, { from, to, branchId });
    const rows = new Map();
    for (const center of costCentersOf(state)) {
        rows.set(center.id, {
            costCenterId: center.id, code: center.code, name: center.name,
            path: costCenterPath(state, center.id), branchId: center.branchId || null,
            active: center.active !== false,
            revenue: direct.get(center.id)?.revenue || 0,
            directExpenses: direct.get(center.id)?.expenses || 0,
            cogs: direct.get(center.id)?.cogs || 0,
            allocatedExpenses: 0, allocationNote: ''
        });
    }
    const unassigned = direct.get(null);
    if (unassigned) {
        rows.set('__unassigned', {
            costCenterId: null, code: 'UNASSIGNED', name: 'غير موزع', path: '—',
            branchId: null, active: true, revenue: unassigned.revenue,
            directExpenses: unassigned.expenses, cogs: unassigned.cogs,
            allocatedExpenses: 0, allocationNote: 'حركات بلا مركز تكلفة'
        });
    }
    const allocations = allocationsOf(state).filter(allocation => {
        if (from && allocation.to && allocation.to < String(from).slice(0, 10)) return false;
        if (to && allocation.from && allocation.from > String(to).slice(0, 10)) return false;
        return true;
    });
    for (const allocation of allocations) {
        const source = rows.get(allocation.sourceCenterId);
        if (!source) continue;
        const base = Math.max(0, source.directExpenses);
        const targets = allocation.targets.filter(target => rows.has(target.costCenterId));
        const totalValue = targets.reduce((sum, target) => sum + target.value, 0);
        const totalWeight = targets.reduce((sum, target) => sum + (target.weight || 0), 0);
        const revenueBasis = targets.reduce((sum, target) => sum + Math.max(0, rows.get(target.costCenterId).revenue), 0);
        for (const target of targets) {
            let amount = 0;
            if (allocation.method === 'percent') amount = Math.round(base * (target.value / 10000));
            else if (allocation.method === 'fixed' || allocation.method === 'manual') amount = target.value;
            else if (allocation.method === 'equal') amount = Math.round(base / Math.max(1, targets.length));
            else if (allocation.method === 'revenue') amount = revenueBasis > 0 ? Math.round(base * (rows.get(target.costCenterId).revenue / revenueBasis)) : 0;
            else if (allocation.method === 'quantity') amount = totalWeight > 0 ? Math.round(base * ((target.weight || 0) / totalWeight)) : 0;
            const row = rows.get(target.costCenterId);
            row.allocatedExpenses += amount;
            if ((allocation.method === 'revenue' && revenueBasis === 0) || (allocation.method === 'quantity' && totalWeight === 0)) {
                row.allocationNote = 'أساس التوزيع غير مكتمل';
            }
        }
        if (allocation.method === 'percent' && totalValue !== 10000) source.allocationNote = 'نسب التوزيع لا تساوي 100%';
    }
    const list = [...rows.values()].map(row => ({
        ...row,
        totalExpenses: row.directExpenses + row.allocatedExpenses,
        net: row.revenue - row.directExpenses - row.allocatedExpenses,
        marginPct: row.revenue ? ((row.revenue - row.directExpenses - row.allocatedExpenses) / row.revenue) * 100 : 0
    })).sort((a, b) => a.code.localeCompare(b.code));
    return {
        rows: list,
        totals: {
            revenue: list.reduce((sum, row) => sum + row.revenue, 0),
            directExpenses: list.reduce((sum, row) => sum + row.directExpenses, 0),
            allocatedExpenses: list.reduce((sum, row) => sum + row.allocatedExpenses, 0),
            net: list.reduce((sum, row) => sum + row.net, 0)
        },
        allocations,
        basisIncomplete: list.some(row => row.allocationNote)
    };
}
