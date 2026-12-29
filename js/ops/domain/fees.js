// ============================================================
//  محرك الرسوم الموحّد — رسوم تُحصّل من العميل + تكاليف يتحملها المطعم
//  كل رسم يُلقط (snapshot) على الفاتورة وقت البيع، فلا تؤثر تعديلات
//  الإعدادات اللاحقة على الفواتير القديمة.
// ============================================================
import { dayKey } from '../core/dates.js';
import { ACCOUNTS } from './coa.js';

export const FEE_KINDS = Object.freeze({
    collected: 'رسم يُحصّل من العميل',
    cost: 'تكلفة يتحملها المطعم'
});

export const FEE_METHODS = Object.freeze({
    fixed: 'مبلغ ثابت',
    percent: 'نسبة من صافي البضاعة',
    per_item: 'لكل صنف',
    per_unit: 'لكل وحدة'
});

export const FEE_DEFAULTS = Object.freeze({
    collectedAccount: ACCOUNTS.FEE_REVENUE,
    costAccount: ACCOUNTS.MISC,
    costOffsetAccount: ACCOUNTS.PAYABLE
});

export const FEE_TEMPLATES = Object.freeze([
    { code: 'SERVICE', name: 'رسم خدمة', kind: 'collected', method: 'percent', value: 5, account: ACCOUNTS.SERVICE_REVENUE, order: 10, taxable: true },
    { code: 'DELIVERY', name: 'رسم توصيل', kind: 'collected', method: 'fixed', value: 0, account: ACCOUNTS.DELIVERY_REVENUE, order: 20, taxable: true },
    { code: 'PACKAGING', name: 'تغليف', kind: 'collected', method: 'per_item', value: 100, account: ACCOUNTS.FEE_REVENUE, order: 30, taxable: true },
    { code: 'ONLINE', name: 'رسم طلب أونلاين', kind: 'collected', method: 'percent', value: 2, account: ACCOUNTS.FEE_REVENUE, order: 40, taxable: true },
    { code: 'PREP', name: 'تحضير الطلب', kind: 'cost', method: 'fixed', value: 50, account: ACCOUNTS.MISC, order: 50, taxable: false }
]);

function round(value) {
    return Math.round(Number(value) || 0);
}

function slug(text) {
    return String(text || '')
        .trim().toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
}

function asList(value) {
    if (Array.isArray(value)) return value.map(v => String(v)).filter(Boolean);
    if (typeof value === 'string') return value.split(',').map(v => v.trim()).filter(Boolean);
    return [];
}

function inDateRange(fee, at) {
    const day = dayKey(at || new Date());
    if (fee.startDate && day < fee.startDate) return false;
    if (fee.endDate && day > fee.endDate) return false;
    return true;
}

export function normalizeFee(input = {}, existing = null) {
    const kind = FEE_KINDS[input.kind] ? input.kind : (existing?.kind || 'collected');
    const method = FEE_METHODS[input.method] ? input.method : (existing?.method || 'fixed');
    const code = slug(input.code || existing?.code);
    const name = String(input.name ?? existing?.name ?? '').trim();
    if (!code) throw new Error('كود الرسم مطلوب');
    if (!/^[A-Z][A-Z0-9_-]{1,39}$/.test(code)) throw new Error('الكود يجب أن يبدأ بحرف إنجليزي ويحتوي حروفاً/أرقاماً فقط');
    if (name.length < 2) throw new Error('اسم الرسم مطلوب');
    let value = Number(input.value ?? existing?.value ?? 0) || 0;
    if (value < 0) throw new Error('قيمة الرسم لا تكون سالبة');
    if (method === 'percent') {
        if (value > 10000) throw new Error('نسبة الرسم غير صالحة');
    } else {
        value = round(value);
    }
    const startDate = input.startDate === '' ? null : (input.startDate ? String(input.startDate).slice(0, 10) : (existing?.startDate || null));
    const endDate = input.endDate === '' ? null : (input.endDate ? String(input.endDate).slice(0, 10) : (existing?.endDate || null));
    for (const day of [startDate, endDate]) {
        if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ صلاحية الرسم غير صالح');
    }
    if (startDate && endDate && endDate < startDate) throw new Error('نهاية الصلاحية تسبق بدايتها');
    const minAmount = input.minAmount !== undefined ? round(input.minAmount) : round(existing?.minAmount);
    const maxAmount = input.maxAmount !== undefined ? round(input.maxAmount) : round(existing?.maxAmount);
    if (minAmount < 0 || maxAmount < 0) throw new Error('حدود الرسم غير صالحة');
    if (maxAmount && minAmount && maxAmount < minAmount) throw new Error('الحد الأعلى أقل من الأدنى');
    return {
        id: existing?.id || `fee_${code.toLowerCase()}`,
        code, name, description: String(input.description ?? existing?.description ?? '').slice(0, 300),
        kind, method, value,
        active: input.active !== undefined ? Boolean(input.active) : (existing?.active !== false),
        startDate, endDate,
        account: String(input.account || existing?.account || (kind === 'collected' ? FEE_DEFAULTS.collectedAccount : FEE_DEFAULTS.costAccount)),
        offsetAccount: String(input.offsetAccount || existing?.offsetAccount || FEE_DEFAULTS.costOffsetAccount),
        branches: asList(input.branches !== undefined ? input.branches : existing?.branches),
        channels: asList(input.channels !== undefined ? input.channels : existing?.channels),
        minSubtotal: input.minSubtotal !== undefined ? round(input.minSubtotal) : round(existing?.minSubtotal),
        maxSubtotal: input.maxSubtotal !== undefined ? round(input.maxSubtotal) : round(existing?.maxSubtotal),
        minAmount, maxAmount,
        order: Number.isFinite(Number(input.order ?? existing?.order)) ? Number(input.order ?? existing?.order) : 100,
        waivable: input.waivable !== undefined ? Boolean(input.waivable) : Boolean(existing?.waivable),
        autoApply: input.autoApply !== undefined ? Boolean(input.autoApply) : (existing?.autoApply !== false),
        taxable: input.taxable !== undefined ? Boolean(input.taxable) : Boolean(existing?.taxable),
        system: Boolean(existing?.system),
        history: existing?.history ? [...existing.history] : [],
        updatedAt: new Date().toISOString()
    };
}

export function feeApplies(fee, context = {}) {
    if (!fee || fee.active === false) return false;
    const at = context.at || new Date();
    if (!inDateRange(fee, at)) return false;
    if (context.branchId && fee.branches?.length && !fee.branches.includes(context.branchId)) return false;
    if (context.channel && fee.channels?.length && !fee.channels.includes(context.channel)) return false;
    const subtotal = Math.max(0, round(context.netSubtotal));
    if (fee.minSubtotal && subtotal < fee.minSubtotal) return false;
    if (fee.maxSubtotal && subtotal > fee.maxSubtotal) return false;
    return true;
}

/**
 * حساب الرسوم على سلة/مسودة.
 * context: {branchId, channel, at, netSubtotal, subtotal, itemCount, unitCount, waivedCodes, selectedCodes}
 * يعيد {collected, costs, waived, total, taxableTotal, costTotal}
 */
export function calculateFees(definitions = [], context = {}) {
    const selected = new Set(asList(context.selectedCodes));
    const waived = new Set(asList(context.waivedCodes));
    const collected = [];
    const costs = [];
    const waivedRows = [];
    const seen = new Set();
    const list = (definitions || [])
        .filter(fee => fee && fee.active !== false && !seen.has(fee.code) && seen.add(fee.code))
        .filter(fee => fee.autoApply !== false || selected.has(fee.code))
        .filter(fee => feeApplies(fee, context))
        .sort((a, b) => (Number(a.order) || 100) - (Number(b.order) || 100) || String(a.code).localeCompare(String(b.code)));

    for (const fee of list) {
        if (waived.has(fee.code)) {
            if (fee.waivable) {
                waivedRows.push({ code: fee.code, name: fee.name, kind: fee.kind, reason: 'إعفاء موثق' });
                continue;
            }
            throw new Error(`الرسم ${fee.name} غير قابل للإعفاء`);
        }
        const base = Math.max(0, round(context.netSubtotal));
        let amount = 0;
        if (fee.method === 'fixed') amount = round(fee.value);
        else if (fee.method === 'percent') amount = round((base * (Number(fee.value) || 0)) / 100);
        else if (fee.method === 'per_item') amount = round((Number(fee.value) || 0) * Math.max(0, Number(context.itemCount) || 0));
        else if (fee.method === 'per_unit') amount = round((Number(fee.value) || 0) * Math.max(0, Number(context.unitCount) || 0));
        if (fee.minAmount) amount = Math.max(amount, fee.minAmount);
        if (fee.maxAmount) amount = Math.min(amount, fee.maxAmount);
        if (amount <= 0) continue;
        const row = {
            id: fee.id, code: fee.code, name: fee.name, kind: fee.kind, method: fee.method,
            value: fee.value, amount, taxable: Boolean(fee.taxable), waivable: Boolean(fee.waivable),
            account: fee.account, offsetAccount: fee.offsetAccount,
            order: Number(fee.order) || 100, snapshotAt: new Date().toISOString()
        };
        if (fee.kind === 'cost') costs.push(row);
        else collected.push(row);
    }
    const total = collected.reduce((sum, row) => sum + row.amount, 0);
    const costTotal = costs.reduce((sum, row) => sum + row.amount, 0);
    const taxableTotal = collected.filter(row => row.taxable).reduce((sum, row) => sum + row.amount, 0);
    return { collected, costs, waived: waivedRows, total, costTotal, taxableTotal };
}

export function feeLabel(fee) {
    if (!fee) return '';
    if (fee.method === 'percent') return `${fee.name} (${Number(fee.value) || 0}%)`;
    return fee.name;
}

/** تقرير من لقطات الفواتير فقط — لا يعيد احتساب التعريفات ولا يضاعف الإيراد */
export function feeReport(sales = [], { from = null, to = null, branchId = null, channel = null } = {}) {
    const rows = new Map();
    const branches = new Map();
    const channels = new Map();
    const waived = [];
    const dayOf = value => value instanceof Date ? dayKey(value) : String(value || '').slice(0, 10);
    const fromDay = from ? dayOf(from) : null;
    const toDay = to ? dayOf(to) : null;
    let collected = 0;
    let costs = 0;
    let tax = 0;
    let refunded = 0;
    let cancelled = 0;
    let count = 0;
    for (const sale of sales || []) {
        if (sale.status === 'void' || sale.status === 'cancelled') {
            cancelled += [...(sale.fees || []), ...(sale.costFees || [])].reduce((sum, fee) => sum + Math.max(0, round(fee.amount)), 0);
            continue;
        }
        const day = String(sale.createdAt || sale.date || '').slice(0, 10);
        if (fromDay && day < fromDay) continue;
        if (toDay && day > toDay) continue;
        if (branchId && sale.branchId !== branchId) continue;
        if (channel && sale.channel !== channel) continue;
        const saleFees = Array.isArray(sale.fees) ? sale.fees : [];
        const saleCosts = Array.isArray(sale.costFees) ? sale.costFees : [];
        if (saleFees.length || saleCosts.length) count += 1;
        const refundRatio = sale.status === 'refunded'
            ? 1
            : sale.status === 'partial_refund'
                ? Math.min(1, Math.max(0, Number(sale.refund?.amount || 0) / Math.max(1, Number(sale.total) || 1)))
                : 0;
        const addBranch = (amount, kind) => {
            const key = sale.branchId || '—';
            const b = branches.get(key) || { branchId: key, collected: 0, costs: 0, refunded: 0 };
            if (kind === 'cost') b.costs += amount; else b.collected += amount;
            b.refunded += Math.round(amount * refundRatio);
            branches.set(key, b);
            const c = channels.get(sale.channel || '—') || { channel: sale.channel || '—', collected: 0, costs: 0, refunded: 0 };
            if (kind === 'cost') c.costs += amount; else c.collected += amount;
            c.refunded += Math.round(amount * refundRatio);
            channels.set(sale.channel || '—', c);
        };
        for (const fee of saleFees) {
            const gross = Math.max(0, round(fee.amount));
            const net = Math.max(0, gross - Math.round(gross * refundRatio));
            refunded += gross - net;
            if (!net) continue;
            const row = rows.get(fee.code) || { code: fee.code, name: fee.name, kind: 'collected', amount: 0, tax: 0, count: 0, refunded: 0 };
            row.amount += net;
            row.refunded += gross - net;
            row.count += 1;
            row.tax += Math.max(0, round(fee.taxAmount));
            rows.set(fee.code, row);
            collected += net;
            tax += Math.max(0, round(fee.taxAmount));
            addBranch(net, 'collected');
        }
        for (const fee of saleCosts) {
            const gross = Math.max(0, round(fee.amount));
            const net = Math.max(0, gross - Math.round(gross * refundRatio));
            refunded += gross - net;
            if (!net) continue;
            const row = rows.get(fee.code) || { code: fee.code, name: fee.name, kind: 'cost', amount: 0, tax: 0, count: 0, refunded: 0 };
            row.amount += net;
            row.refunded += gross - net;
            row.count += 1;
            rows.set(fee.code, row);
            costs += net;
            addBranch(net, 'cost');
        }
        for (const row of sale.waivedFees || []) waived.push({ ...row, saleNumber: sale.number, branchId: sale.branchId, channel: sale.channel, at: sale.createdAt });
    }
    const table = Array.from(rows.values()).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return {
        rows: table,
        branches: Array.from(branches.values()),
        channels: Array.from(channels.values()),
        waived,
        totals: { collected, costs, tax, refunded, cancelled, net: collected - costs, count }
    };
}

/** لا نُنشئ رسوماً افتراضية كي لا نضاعف خدمة/توصيلاً قائمين.
 *  القوالب متاحة للإضافة اليدوية من مدير الرسوم. */
export function defaultFees() {
    return [];
}
