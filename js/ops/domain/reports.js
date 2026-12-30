// ============================================================
//  تقارير التشغيل متعددة الأبعاد
//  ------------------------------------------------------------
//  * تقرأ الفواتير غير الملغاة وتستبعد الضريبة من «الصافي» (total يشملها).
//  * تقارن الفترة الحالية بفترة سابقة بنفس عدد الأيام.
//  * أبعاد: القناة، الفرع، الصنف/الوصفة، الوردية، اليوم.
//  * لا تغيّر أي حالة؛ كل الدوال نقية وقابلة للاختبار.
// ============================================================
import { CHANNELS } from './sales.js';
import { dayKey } from '../core/dates.js';
import { sum, allocate } from '../core/money.js';

export const REPORT_DIMENSIONS = Object.freeze({
    channel: 'القناة',
    branch: 'الفرع',
    product: 'الصنف / الوصفة',
    shift: 'الوردية',
    day: 'اليوم'
});

export const REPORT_METRICS = Object.freeze([
    { id: 'net', label: 'صافي المبيعات', kind: 'money' },
    { id: 'orders', label: 'عدد الفواتير', kind: 'count' },
    { id: 'cost', label: 'تكلفة المواد', kind: 'money' },
    { id: 'profit', label: 'الربح الإجمالي', kind: 'money' },
    { id: 'avgTicket', label: 'متوسط الفاتورة', kind: 'money' },
    { id: 'marginPct', label: 'هامش الربح', kind: 'percent' }
]);

function dayOf(value) {
    if (value instanceof Date) return dayKey(value);
    const text = String(value || '');
    const match = text.match(/^\d{4}-\d{2}-\d{2}/);
    return match ? match[0] : '';
}

function dayDate(key) {
    const [year, month, day] = String(key).split('-').map(Number);
    return new Date(Date.UTC(year, (month || 1) - 1, day || 1, 12));
}

export function addDays(key, amount) {
    const date = dayDate(key);
    date.setUTCDate(date.getUTCDate() + Number(amount || 0));
    return date.toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
    return Math.round((dayDate(to) - dayDate(from)) / 86400000);
}

/** نافذة الفترة الحالية والسابقة (نفس عدد الأيام مباشرة قبلها). */
export function reportWindows({ from, to } = {}) {
    const end = dayOf(to) || dayOf(new Date());
    const start = dayOf(from) || end;
    const safeStart = start <= end ? start : end;
    const safeEnd = start <= end ? end : start;
    const length = Math.max(1, daysBetween(safeStart, safeEnd) + 1);
    const previousTo = addDays(safeStart, -1);
    const previousFrom = addDays(previousTo, -(length - 1));
    return {
        from: safeStart,
        to: safeEnd,
        days: length,
        previous: { from: previousFrom, to: previousTo, days: length }
    };
}

function refundTotal(sale) {
    if (Array.isArray(sale?.refunds) && sale.refunds.length) {
        return sum(sale.refunds.map(entry => Number(entry?.amount) || 0));
    }
    return Math.max(0, Number(sale?.refund?.amount) || 0);
}

function blank() {
    return { orders: 0, items: 0, gross: 0, refunds: 0, net: 0, cost: 0, tax: 0, discount: 0 };
}

function add(acc, values) {
    acc.orders += Number(values.orders) || 0;
    acc.items += Number(values.items) || 0;
    acc.gross += Number(values.gross) || 0;
    acc.refunds += Number(values.refunds) || 0;
    acc.net += Number(values.net) || 0;
    acc.cost += Number(values.cost) || 0;
    acc.tax += Number(values.tax) || 0;
    acc.discount += Number(values.discount) || 0;
}

function finish(acc) {
    const profit = acc.net - acc.cost;
    return {
        ...acc,
        profit,
        marginPct: acc.net ? (profit / acc.net) * 100 : 0,
        avgTicket: acc.orders ? Math.round(acc.net / acc.orders) : 0
    };
}

function inRange(state, { from, to, branchId = null } = {}) {
    return (state.sales || []).filter(sale => {
        if (!sale || sale.status === 'void') return false;
        if (branchId && sale.branchId !== branchId) return false;
        const day = dayOf(sale.createdAt);
        return day && (!from || day >= from) && (!to || day <= to);
    });
}

function shiftForSale(sale, shifts) {
    const at = sale?.createdAt ? new Date(sale.createdAt).getTime() : NaN;
    if (!Number.isFinite(at)) return null;
    const candidates = shifts.filter(shift => {
        if (!shift || shift.branchId !== sale.branchId) return false;
        const opened = new Date(shift.openedAt || 0).getTime();
        const closed = shift.closedAt ? new Date(shift.closedAt).getTime() : Infinity;
        return Number.isFinite(opened) && at >= opened && at <= closed;
    }).sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt));
    return candidates[0] || null;
}

function shiftLabel(shift) {
    if (!shift) return 'غير مرتبطة بوردية';
    const cashier = shift.cashier || 'كاشير';
    return `${cashier} • ${dayOf(shift.openedAt)}`;
}

function channelLabel(channel) {
    return CHANNELS[channel] || channel || 'غير محدد';
}

function branchLabel(state, branchId) {
    return (state.branches || []).find(branch => branch.id === branchId)?.name || branchId || 'غير محدد';
}

function accumulatorMap() {
    return new Map();
}

function ensure(map, id, label) {
    if (!map.has(id)) map.set(id, { id, label, ...blank() });
    return map.get(id);
}

function aggregate(state, sales, { from, to, shifts }) {
    const summary = blank();
    const dims = {
        channel: accumulatorMap(),
        branch: accumulatorMap(),
        product: accumulatorMap(),
        shift: accumulatorMap(),
        day: accumulatorMap()
    };
    const invoices = [];
    for (const sale of sales) {
        const refunds = refundTotal(sale);
        const tax = Math.max(0, Number(sale.taxTotal) || 0);
        // صافي التشغيل يستبعد الضريبة (ليست إيراداً) والمرتجع.
        const net = Math.max(0, (Number(sale.total) || 0) - tax - refunds);
        const cost = Math.max(0, Number(sale.costTotal) || 0);
        const items = sum((sale.items || []).map(item => Number(item.qty) || 0));
        const values = {
            orders: 1, items, gross: Number(sale.total) || 0, refunds, net, cost,
            tax, discount: Number(sale.discountTotal) || 0
        };
        add(summary, values);
        add(ensure(dims.channel, sale.channel || 'unknown', channelLabel(sale.channel)), values);
        add(ensure(dims.branch, sale.branchId || 'unknown', branchLabel(state, sale.branchId)), values);
        const day = dayOf(sale.createdAt);
        add(ensure(dims.day, day, day), values);
        const shift = shiftForSale(sale, shifts);
        const shiftId = shift?.id || 'unassigned';
        const shiftEntry = ensure(dims.shift, shiftId, shiftLabel(shift));
        shiftEntry.openedAt = shift?.openedAt || shiftEntry.openedAt || null;
        shiftEntry.branchId = sale.branchId || null;
        add(shiftEntry, values);

        // نجمّع سطور نفس الصنف داخل الفاتورة كي يُحتسب «عدد الفواتير» مرة واحدة.
        const productLines = new Map();
        for (const item of sale.items || []) {
            const key = item.productId || item.name || 'unknown';
            const entry = productLines.get(key) || {
                name: item.name || item.productId || 'غير محدد', qty: 0, total: 0, cost: 0, gross: 0, discount: 0
            };
            entry.qty += Number(item.qty) || 0;
            entry.total += Number(item.total) || 0;
            entry.cost += Number(item.cost) || 0;
            // gross قبل خصم السطر؛ total بعده. لا نستخدم total كـ gross.
            entry.gross += Number(item.gross) || Number(item.total) || 0;
            entry.discount += Math.max(0, (Number(item.gross) || Number(item.total) || 0) - (Number(item.total) || 0));
            productLines.set(key, entry);
        }
        const entries = [...productLines.entries()];
        if (!entries.length) {
            // فاتورة بلا تفاصيل أصناف: كتلة «غير موزع» تحفظ تطابق الصافي.
            if (net || cost) {
                const product = ensure(dims.product, '__unallocated__', 'غير موزّع');
                add(product, { orders: 1, items: 0, gross: 0, refunds: 0, net, cost, tax: 0, discount: 0 });
            }
        } else {
            // التوزيع بوحدات النقد الصغرى (هللة/قرش) مع أكبر الكسور؛
            // مجموعه يساوي صافي/تكلفة الفاتورة بالضبط، بلا Math.round مستقل.
            const weights = entries.map(([, entry]) => Math.max(0, entry.total));
            const weightSum = sum(weights);
            const netShares = allocate(net, weightSum > 0 ? weights : entries.map(() => 1));
            const costWeights = entries.map(([, entry]) => Math.max(0, entry.cost));
            const costShares = allocate(cost, sum(costWeights) > 0 ? costWeights : (weightSum > 0 ? weights : entries.map(() => 1)));
            entries.forEach(([key, entry], index) => {
                const product = ensure(dims.product, key, entry.name);
                add(product, {
                    orders: 1, items: entry.qty,
                    gross: entry.gross, refunds: 0,
                    net: netShares[index] || 0,
                    cost: costShares[index] || 0,
                    tax: 0, discount: entry.discount
                });
            });
        }
        invoices.push({
            id: sale.id,
            number: sale.number,
            at: sale.createdAt,
            day,
            branchId: sale.branchId || null,
            branchName: branchLabel(state, sale.branchId),
            channel: sale.channel || null,
            channelLabel: channelLabel(sale.channel),
            customer: sale.customerName || 'عميل نقدي',
            status: sale.status || 'paid',
            gross: Number(sale.total) || 0,
            refunds,
            net,
            cost,
            profit: net - cost,
            tax,
            items
        });
    }
    const finished = finish(summary);
    const dimensions = {};
    for (const [name, map] of Object.entries(dims)) {
        dimensions[name] = [...map.values()].map(row => finish(row));
    }
    for (const name of ['channel', 'branch', 'product']) {
        dimensions[name].sort((a, b) => b.net - a.net);
    }
    dimensions.day.sort((a, b) => a.id.localeCompare(b.id));
    dimensions.shift.sort((a, b) => String(b.openedAt || '').localeCompare(String(a.openedAt || '')));
    if (!dimensions.shift.some(row => row.id === 'unassigned')) {
        dimensions.shift.push(finish({ id: 'unassigned', label: shiftLabel(null), ...blank() }));
    }
    return { summary: finished, dimensions, invoices };
}

function percentChange(current, previous) {
    if (!previous) return current ? null : 0;
    return ((current - previous) / Math.abs(previous)) * 100;
}

function dimensionRows(current, previous) {
    const prevMap = new Map(previous.map(row => [row.id, row]));
    return current.map(row => {
        const prev = prevMap.get(row.id) || { ...blank(), profit: 0, marginPct: 0, avgTicket: 0 };
        const finished = finish(row);
        return {
            ...finished,
            prevNet: prev.net || 0,
            prevOrders: prev.orders || 0,
            sharePct: 0,
            growthPct: percentChange(finished.net, prev.net || 0)
        };
    });
}

/** التقرير الكامل للفترة + مقارنة بالفترة السابقة. */
export function buildOperationsReport(state = {}, { from = null, to = null, branchId = null } = {}) {
    const windows = reportWindows({ from, to });
    const shifts = (state.sessions || []).filter(shift => shift && shift.status !== 'void');
    const currentSales = inRange(state, { from: windows.from, to: windows.to, branchId });
    const previousSales = inRange(state, { from: windows.previous.from, to: windows.previous.to, branchId });
    const current = aggregate(state, currentSales, { from: windows.from, to: windows.to, shifts });
    const previous = aggregate(state, previousSales, { from: windows.previous.from, to: windows.previous.to, shifts });
    const dimensions = {};
    for (const name of Object.keys(REPORT_DIMENSIONS)) {
        const rows = dimensionRows(current.dimensions[name] || [], previous.dimensions[name] || []);
        for (const row of rows) row.sharePct = current.summary.net ? (row.net / current.summary.net) * 100 : 0;
        dimensions[name] = rows;
    }
    const comparison = REPORT_METRICS.map(metric => {
        const currentValue = current.summary[metric.id] || 0;
        const previousValue = previous.summary[metric.id] || 0;
        return {
            ...metric,
            current: currentValue,
            previous: previousValue,
            delta: currentValue - previousValue,
            deltaPct: percentChange(currentValue, previousValue)
        };
    });
    return {
        from: windows.from,
        to: windows.to,
        days: windows.days,
        branchId: branchId || null,
        branchName: branchId ? branchLabel(state, branchId) : 'كل الفروع',
        previous: windows.previous,
        summary: current.summary,
        previousSummary: previous.summary,
        comparison,
        dimensions,
        invoices: current.invoices.sort((a, b) => String(b.at).localeCompare(String(a.at))),
        generatedAt: new Date().toISOString()
    };
}

/** صفوف جاهزة للتصدير؛ المبالغ بالشيكل (قسمة 100) لا بوحدات صغرى. */
export function reportSheets(report) {
    const money = value => Math.round((Number(value) || 0)) / 100;
    const pct = value => Math.round((Number(value) || 0) * 10) / 10;
    const summaryRows = [
        ['البند', 'الفترة الحالية', 'الفترة السابقة', 'الفرق', 'التغير %'],
        ['من', report.from, report.previous.from, '', ''],
        ['إلى', report.to, report.previous.to, '', ''],
        ...report.comparison.map(row => [
            row.label,
            row.kind === 'money' ? money(row.current) : row.kind === 'percent' ? pct(row.current) : row.current,
            row.kind === 'money' ? money(row.previous) : row.kind === 'percent' ? pct(row.previous) : row.previous,
            row.kind === 'money' ? money(row.delta) : row.kind === 'percent' ? pct(row.delta) : row.delta,
            row.deltaPct == null ? '' : `${pct(row.deltaPct)}%`
        ]),
        [],
        ['فرع التقرير', report.branchName],
        ['أُنشئ في', report.generatedAt]
    ];
    const dimRows = [['البعد', 'المعرّف', 'الاسم', 'الفواتير', 'الكمية', 'صافي المبيعات', 'التكلفة', 'الربح', 'الهامش %', 'الحصة %', 'الفترة السابقة', 'النمو %']];
    for (const [name, rows] of Object.entries(report.dimensions)) {
        for (const row of rows) {
            dimRows.push([
                REPORT_DIMENSIONS[name], row.id, row.label, row.orders, row.items,
                money(row.net), money(row.cost), money(row.profit), pct(row.marginPct),
                pct(row.sharePct), money(row.prevNet),
                row.growthPct == null ? '' : pct(row.growthPct)
            ]);
        }
    }
    const dayRows = [
        ['اليوم', 'الفواتير', 'صافي المبيعات', 'التكلفة', 'الربح', 'الهامش %'],
        ...(report.dimensions.day || []).map(row => [row.id, row.orders, money(row.net), money(row.cost), money(row.profit), pct(row.marginPct)])
    ];
    const invoiceRows = [
        ['الفاتورة', 'التاريخ', 'اليوم', 'الفرع', 'القناة', 'العميل', 'الإجمالي', 'المرتجع', 'الصافي', 'التكلفة', 'الربح', 'الضريبة', 'الحالة'],
        ...report.invoices.map(row => [
            row.number, row.at, row.day, row.branchName, row.channelLabel, row.customer,
            money(row.gross), money(row.refunds), money(row.net), money(row.cost),
            money(row.profit), money(row.tax), row.status
        ])
    ];
    return [
        { name: 'الملخص', rows: summaryRows },
        { name: 'الأبعاد', rows: dimRows },
        { name: 'الأيام', rows: dayRows },
        { name: 'الفواتير', rows: invoiceRows }
    ];
}

export function reportCsvRows(report) {
    const rows = [['section', 'dimension', 'id', 'label', 'orders', 'items', 'net_minor', 'cost_minor', 'profit_minor', 'margin_pct', 'share_pct', 'prev_net_minor', 'growth_pct']];
    rows.push(['summary', '', '', 'net', report.summary.orders, report.summary.items, report.summary.net, report.summary.cost, report.summary.profit, report.summary.marginPct, 100, report.previousSummary.net, '']);
    for (const [name, list] of Object.entries(report.dimensions)) {
        for (const row of list) {
            rows.push(['dimension', name, row.id, row.label, row.orders, row.items, row.net, row.cost, row.profit, row.marginPct, row.sharePct, row.prevNet, row.growthPct ?? '']);
        }
    }
    return rows;
}
