// ============================================================
//  نظرة عامة — مؤشرات، اتجاهات، تنبيهات، وأفضل الأصناف
// ============================================================
import * as ops from '../../domain/operations.js';
import { kpiCard, panel, table, svgLine, svgBars, svgDonut, legend, badge, button, num, esc, emptyState } from '../components.js';
import { dailySeries, buildInsights } from '../../domain/forecast.js';
import { shiftTotals } from '../../domain/sales.js';
import { diffDays, formatTime, formatDate } from '../../core/dates.js';
import { bindActs } from '../dom.js';

function salesInPeriod(state, { from, to, branchId }) {
    return (state.sales || []).filter(s => s.status !== 'void')
        .filter(s => branchId === 'all' || !branchId || s.branchId === branchId)
        .filter(s => {
            const at = new Date(s.createdAt);
            return at >= from && at <= to;
        });
}

export default {
    title: 'نظرة عامة',
    subtitle: 'صورة لحظية لأداء المطعم: المبيعات، الهوامش، المخزون، والتوصيل',
    needsPeriod: true,

    render(ctx) {
        const { state, period, fmt, branchId, actions } = ctx;
        const scope = branchId === 'all' ? null : branchId;
        const metrics = ops.dashboardMetrics(state, { from: period.from, to: period.to, branchId: scope });

        // فترة المقارنة (نفس الطول قبل الفترة الحالية)
        const lengthDays = Math.max(1, diffDays(period.from, period.to) + 1);
        const prevTo = new Date(period.from.getTime() - 1);
        const prevFrom = new Date(period.from.getTime() - lengthDays * 86400000);
        const prev = ops.dashboardMetrics(state, { from: prevFrom, to: prevTo, branchId: scope });
        const growth = prev.revenue > 0 ? ((metrics.revenue - prev.revenue) / prev.revenue) * 100 : null;

        const periodSales = salesInPeriod(state, { from: period.from, to: period.to, branchId: scope });
        const series = dailySeries(periodSales, { field: 'total', from: period.from, to: period.to });
        const chartValues = series.map(p => p.value);
        const bestDay = series.slice().sort((a, b) => b.value - a.value)[0];

        const top = ops.dashboardMetrics && (state.sales || []).length
            ? topProductsOf(periodSales)
            : [];

        const paymentMix = paymentBreakdown(periodSales);
        const branchPerf = ops.branchPerformance(state, { from: period.from, to: period.to }).slice(0, 4);

        const lowStock = (state.items || []).map(item => {
            const level = (state.levels || []).find(l => l.itemId === item.id && (scope ? l.branchId === scope : true));
            return { item, level };
        }).filter(r => r.level && r.item.reorderPoint && r.level.qty <= r.item.reorderPoint)
            .sort((a, b) => (a.level.qty / Math.max(1, a.item.reorderPoint)) - (b.level.qty / Math.max(1, b.item.reorderPoint)))
            .slice(0, 5);

        const openDeliveries = (state.deliveries || []).filter(d => ['pending', 'assigned', 'picked_up', 'on_the_way'].includes(d.status));
        const recentSales = [...(state.sales || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6);
        const insights = buildInsights({ ...state, sales: state.sales.filter(s => scope ? s.branchId === scope : true) }, { now: new Date() }).slice(0, 3);

        const isLocal = ['local', 'desktop'].includes(ctx.app?.context?.edition);
        const needsMenu = isLocal && !(state.products || []).length;
        const openSession = (state.sessions || []).find(s => s.status === 'open' && (!scope || s.branchId === scope));
        const sessionTotals = openSession ? shiftTotals((state.sales || []).filter(s => s.sessionId === openSession.id), { openingFloat: openSession.openingFloat }) : null;

        ctx.vs.pageActions = [
            button({ label: 'بيع جديد', act: 'goto-pos', tone: 'primary', icon: 'cash-register' }),
            button({ label: 'استلام مخزون', act: 'goto-inventory', tone: 'ghost', icon: 'truck-ramp-box' }),
            button({ label: 'إغلاق الوردية', act: 'close-shift', tone: 'ghost', icon: 'clock', disabled: !openSession })
        ].join('');

        return `
        ${needsMenu ? `<div class="banner info" style="margin-bottom:16px"><i class="fa-solid fa-circle-play"></i><div class="banner-text">
            <b>ابدأ من المنيو</b>
            <p>أضف تصنيفاً ثم أول صنف وسعره، وبعدها ستجد الأصناف جاهزة في نقطة البيع. كل شيء محفوظ على هذا الجهاز فقط.</p>
            <div class="row" style="margin-top:10px">
                <button class="btn sm primary" data-act="goto-menu"><i class="fa-solid fa-plus"></i> إضافة أول صنف</button>
                <button class="btn sm ghost" data-act="goto-settings"><i class="fa-solid fa-gear"></i> إعدادات المطعم</button>
            </div>
        </div></div>` : ''}
        <div class="grid grid-4">
            ${kpiCard({
                label: `إيراد ${period.label}`,
                value: fmt(metrics.revenue),
                icon: 'sack-dollar',
                delta: growth,
                hint: `${num(metrics.orders)} فاتورة • متوسط ${fmt(metrics.avgTicket)}`
            })}
            ${kpiCard({
                label: 'الربح الإجمالي',
                value: fmt(metrics.grossProfit),
                icon: 'chart-line',
                tone: 'ok',
                hint: `هامش ${metrics.marginPct.toFixed(1)}% • تكلفة المواد ${fmt(metrics.cost)}`
            })}
            ${kpiCard({
                label: 'قيمة المخزون',
                value: fmt(metrics.stockValue),
                icon: 'boxes-stacked',
                tone: 'info',
                hint: metrics.lowStock ? `${metrics.lowStock} مادة تحت حد الطلب` : 'كل المواد بمستويات جيدة'
            })}
            ${kpiCard({
                label: 'توصيلات نشطة',
                value: num(metrics.openDeliveries),
                icon: 'truck-fast',
                tone: metrics.openDeliveries ? 'warn' : 'default',
                hint: openSession ? `وردية مفتوحة • نقد متوقع ${fmt(sessionTotals.expectedCash)}` : 'لا وردية مفتوحة'
            })}
        </div>

        ${openSession ? `<div class="pos-shiftbar mt-16">
            <span><i class="fa-solid fa-clock" style="color:var(--ok)"></i> وردية مفتوحة منذ ${formatTime(openSession.openedAt)} • ${esc(openSession.cashier)}</span>
            <span class="notice">${num(sessionTotals.count)} فاتورة • نقد متوقع ${fmt(sessionTotals.expectedCash)}</span>
            <button class="btn sm warn" data-act="goto-pos">متابعة البيع</button>
        </div>` : ''}

        <div class="grid grid-2 mt-16">
            ${panel({
                title: 'اتجاه الإيراد',
                subtitle: `${period.label} • أعلى يوم ${bestDay ? `${formatDate(bestDay.date)} (${fmt(bestDay.value)})` : '—'}`,
                actions: `<span class="badge accent">${growth == null ? 'لا مقارنة' : `${growth >= 0 ? '+' : ''}${growth.toFixed(1)}% عن الفترة السابقة`}</span>`,
                body: `<div style="padding:0 4px">${svgLine(chartValues, { height: 150 })}</div>
                    <div class="row between notice" style="padding:0 4px"><span>${series.length ? formatDate(series[0].date) : ''}</span><span>${series.length ? formatDate(series[series.length - 1].date) : ''}</span></div>`
            })}
            ${panel({
                title: 'أفضل الأصناف مبيعاً',
                subtitle: 'حسب الإيراد خلال الفترة',
                actions: button({ label: 'كل المبيعات', act: 'goto-sales', tone: 'ghost', size: 'sm' }),
                body: top.length ? `<div class="table-wrap"><table class="tbl"><tbody>
                    ${top.map(p => `<tr>
                        <td><div class="cell-main">${esc(p.name)}</div><span class="cell-sub">${num(p.qty)} وحدة</span></td>
                        <td class="num">${fmt(p.revenue)}</td>
                        <td class="center">${badge(`${p.marginPct.toFixed(0)}%`, p.marginPct >= 60 ? 'ok' : p.marginPct >= 40 ? 'warn' : 'danger')}</td>
                    </tr>`).join('')}
                </tbody></table></div>` : emptyState('utensils', 'لا مبيعات بعد', 'سجّل أول فاتورة من نقطة البيع')
            })}
        </div>

        <div class="grid grid-3 mt-16">
            ${panel({
                title: 'توزيع طرق الدفع',
                subtitle: 'من الفواتير المدفوعة',
                body: paymentMix.length ? `<div class="row" style="gap:18px">
                    ${svgDonut(paymentMix.map(p => ({ value: p.value, color: p.color })), { size: 110 })}
                    <div style="flex:1">
                        ${paymentMix.map(p => `<div class="seg-metric"><div><b>${esc(p.label)}</b><br><span>${num(p.count)} فاتورة</span></div><span class="mono">${fmt(p.value)}</span></div>`).join('')}
                    </div>
                </div>` : emptyState('credit-card', 'لا مدفوعات', '')
            })}
            ${panel({
                title: 'أداء الفروع',
                subtitle: 'الإيراد والهامش لكل فرع',
                actions: button({ label: 'الفروع', act: 'goto-branches', tone: 'ghost', size: 'sm' }),
                body: branchPerf.length ? svgBars(branchPerf.map(b => ({
                    label: b.branch.code || b.branch.name.slice(0, 8),
                    value: b.revenue,
                    color: b.profit > 0 ? '#0f7a5a' : '#bf3b31'
                })), { currencyCode: ctx.currency, height: 130 }) +
                    `<div class="legend" style="margin-top:8px">${branchPerf.map(b => `<span class="legend-item">${esc(b.branch.name)}: <b>${fmt(b.revenue)}</b></span>`).join('')}</div>`
                    : emptyState('code-branch', 'لا فروع', '')
            })}
            ${panel({
                title: 'تنبيهات المخزون',
                subtitle: 'مواد تحت حد إعادة الطلب',
                actions: button({ label: 'المخزون', act: 'goto-inventory', tone: 'ghost', size: 'sm' }),
                body: lowStock.length ? lowStock.map(({ item, level }) => `
                    <div class="seg-metric">
                        <div><b>${esc(item.name)}</b><br><span>${esc(level.branchId === undefined ? '' : '')}المتوفر ${num(level.qty)} ${esc(item.unit === 'piece' ? 'حبة' : item.unit)} • حد الطلب ${num(item.reorderPoint)}</span></div>
                        ${badge(level.qty <= 0 ? 'نفد' : 'منخفض', level.qty <= 0 ? 'danger' : 'warn')}
                    </div>`).join('') : emptyState('circle-check', 'كل المواد بحالة جيدة', '')
            })}
        </div>

        <div class="grid grid-2 mt-16">
            ${panel({
                title: 'أحدث الفواتير',
                actions: button({ label: 'عرض الكل', act: 'goto-sales', tone: 'ghost', size: 'sm' }),
                body: table({
                    columns: [
                        { label: 'الفاتورة', render: s => `<div class="cell-main">${esc(s.number)}</div><span class="cell-sub">${formatTime(s.createdAt)} • ${esc(channelLabel(s.channel))}</span>` },
                        { label: 'العميل', render: s => esc(s.customerName || 'عميل نقدي') },
                        { label: 'الإجمالي', align: 'num', render: s => `<b>${fmt(s.total)}</b>` },
                        { label: 'الحالة', align: 'center', render: s => badge(s.status === 'paid' ? 'مدفوعة' : s.status === 'refunded' ? 'مستردة' : s.status === 'open' ? 'آجلة' : 'مفتوحة', s.status === 'paid' ? 'ok' : s.status === 'refunded' ? 'danger' : 'warn') }
                    ],
                    rows: recentSales,
                    emptyText: 'لا فواتير بعد'
                })
            })}
            ${panel({
                title: 'توصيات تشغيلية',
                subtitle: 'مولّدة من بياناتك — قابلة للتنفيذ',
                actions: button({ label: 'المساعد الذكي', act: 'goto-ai', tone: 'ghost', size: 'sm', icon: 'wand-magic-sparkles' }),
                body: insights.length ? `<div class="stack">
                    ${insights.map(i => `<div class="insight ${i.severity}">
                        <div class="insight-icon"><i class="fa-solid fa-${i.icon || 'lightbulb'}"></i></div>
                        <div><b>${esc(i.title)}</b><p>${esc(i.detail)}</p><span class="insight-action">← ${esc(i.action)}</span></div>
                    </div>`).join('')}
                </div>` : `<p class="notice">لا توجد توصيات حالياً — كل شيء يعمل بشكل طبيعي.</p>`
            })}
        </div>`;
    },

    mount(ctx, root) {
        bindActs(root, {
            'goto-menu': () => { location.hash = '#/menu'; },
            'goto-settings': () => { location.hash = '#/settings'; },
            'goto-pos': () => { location.hash = '#/pos'; },
            'goto-sales': () => { location.hash = '#/sales'; },
            'goto-inventory': () => { location.hash = '#/inventory'; },
            'goto-branches': () => { location.hash = '#/branches'; },
            'goto-ai': () => { location.hash = '#/ai'; },
            'close-shift': () => {
                const state = ctx.state;
                const session = (state.sessions || []).find(s => s.status === 'open' && (ctx.branchId === 'all' || s.branchId === ctx.branchId));
                if (!session) return;
                const totals = shiftTotals(state.sales.filter(s => s.sessionId === session.id), { openingFloat: session.openingFloat });
                ctx.app.openModal({
                    title: 'إقفال الوردية',
                    size: 'narrow',
                    body: `<div class="stack">
                        <dl class="kv">
                            <div><dt>الفواتير</dt><dd>${num(totals.count)}</dd></div>
                            <div><dt>إجمالي المبيعات</dt><dd>${ctx.fmt(totals.netSales)}</dd></div>
                            <div><dt>النقد المتوقع</dt><dd>${ctx.fmt(totals.expectedCash)}</dd></div>
                        </dl>
                        <label class="field"><span class="field-label">النقد المعدود فعلياً</span>
                            <input name="counted" type="number" min="0" step="0.01" value="${(totals.expectedCash / 100).toFixed(2)}"></label>
                        <label class="field"><span class="field-label">ملاحظات</span><input name="notes" type="text" placeholder="اختياري"></label>
                        <div id="shiftVariance" class="notice">الفرق: 0.00</div>
                    </div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-close">إقفال الوردية</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            'confirm-close': () => {
                                const counted = Math.round(Number(modalRoot.querySelector('[name=counted]').value) * 100);
                                const notes = modalRoot.querySelector('[name=notes]').value;
                                ctx.actions.closeShift(session.id, counted, notes);
                                ctx.app.closeModal();
                            }
                        });
                    }
                });
            }
        });
    }
};

function channelLabel(channel) {
    return { dine_in: 'صالة', takeaway: 'سفري', delivery: 'توصيل', online: 'أونلاين' }[channel] || channel || '—';
}

function topProductsOf(sales) {
    const map = new Map();
    for (const sale of sales) {
        for (const it of sale.items || []) {
            const row = map.get(it.productId) || { name: it.name, qty: 0, revenue: 0, cost: 0 };
            row.qty += it.qty || 0;
            row.revenue += it.total || 0;
            row.cost += it.cost || 0;
            map.set(it.productId, row);
        }
    }
    return [...map.values()]
        .map(r => ({ ...r, marginPct: r.revenue ? ((r.revenue - r.cost) / r.revenue) * 100 : 0 }))
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 5);
}

function paymentBreakdown(sales) {
    const colors = { cash: '#0f7a5a', card: '#2b6cb0', wallet: '#b08d4f', credit: '#bf3b31', online: '#7a5c9e' };
    const labels = { cash: 'نقداً', card: 'بطاقة', wallet: 'محفظة', credit: 'آجل', online: 'أونلاين' };
    const map = new Map();
    for (const sale of sales) {
        for (const p of sale.payments || []) {
            const row = map.get(p.method) || { label: labels[p.method] || p.method, value: 0, count: 0, color: colors[p.method] || '#6b7684' };
            row.value += p.amount || 0;
            row.count += 1;
            map.set(p.method, row);
        }
    }
    return [...map.values()].sort((a, b) => b.value - a.value);
}
