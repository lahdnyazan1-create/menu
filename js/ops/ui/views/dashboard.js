// ============================================================
//  نظرة عامة — مؤشرات، اتجاهات، تنبيهات، وأفضل الأصناف
// ============================================================
import * as ops from '../../domain/operations.js';
import { kpiCard, panel, table, svgLine, svgBars, svgDonut, legend, badge, button, num, esc, emptyState } from '../components.js';
import { dailySeries, buildInsights } from '../../domain/forecast.js';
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
            const levels = (state.levels || []).filter(l => l.itemId === item.id && (scope ? l.branchId === scope : true));
            const qty = levels.reduce((total, l) => total + (Number(l.qty) || 0), 0);
            return { item, level: { ...(levels[0] || {}), qty }, hasLevel: levels.length > 0 };
        }).filter(r => r.hasLevel && r.item.reorderPoint && r.level.qty <= r.item.reorderPoint)
            .sort((a, b) => (a.level.qty / Math.max(1, a.item.reorderPoint)) - (b.level.qty / Math.max(1, b.item.reorderPoint)))
            .slice(0, 5);

        const openDeliveries = (state.deliveries || []).filter(d => ['pending', 'assigned', 'picked_up', 'on_the_way'].includes(d.status));
        const supplierDues = (state.suppliers || [])
            .map(supplier => ({ supplier, balance: ops.supplierBalance(state, supplier.id) }))
            .filter(entry => entry.balance > 0)
            .sort((a, b) => b.balance - a.balance);
        const totalSupplierDues = supplierDues.reduce((total, entry) => total + entry.balance, 0);
        const customerDueSales = (state.sales || []).filter(s => s.status !== 'void' && s.due > 0 && (!scope || s.branchId === scope));
        const totalCustomerDues = customerDueSales.reduce((total, sale) => total + (Number(sale.due) || 0), 0);
        const nowMs = Date.now();
        const overdueCustomerDues = customerDueSales
            .filter(sale => (nowMs - new Date(sale.createdAt || nowMs).getTime()) / 86400000 > 30)
            .reduce((total, sale) => total + (Number(sale.due) || 0), 0);
        const oldestCustomerDueDays = customerDueSales.reduce((days, sale) => {
            const age = Math.floor((nowMs - new Date(sale.createdAt || nowMs).getTime()) / 86400000);
            return Math.max(days, Number.isFinite(age) ? age : 0);
        }, 0);
        const recentSales = [...(state.sales || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6);
        const insights = buildInsights({ ...state, sales: state.sales.filter(s => scope ? s.branchId === scope : true) }, { now: new Date() }).slice(0, 3);

        const isLocal = ['local', 'desktop'].includes(ctx.app?.context?.edition);
        const needsMenu = isLocal && !(state.products || []).length;
        const openSession = (state.sessions || []).find(s => s.status === 'open' && (!scope || s.branchId === scope));
        const sessionTotals = openSession ? ops.shiftSummary(state, openSession, { useStored: false }) : null;

        ctx.vs.pageActions = [
            button({ label: 'بيع جديد', act: 'goto-pos', tone: 'primary', icon: 'cash-register' }),
            button({ label: 'استلام مخزون', act: 'goto-inventory', tone: 'ghost', icon: 'truck-ramp-box' }),
            button({ label: 'إغلاق الوردية', act: 'close-shift', tone: 'ghost', icon: 'clock', disabled: !openSession })
        ].join('');

        return `
        ${period.invalid ? `<div class="banner warn" style="margin-bottom:16px"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>فترة مخصصة غير صالحة</b><p>تم الرجوع إلى اليوم. اختر «من» قبل «إلى».</p></div></div>` : ''}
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
                hint: `${num(metrics.orders)} فاتورة • متوسط ${fmt(metrics.avgTicket)} • مقابل ${fmt(prev.revenue)} سابقاً`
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

        ${panel({
            className: 'mt-16',
            title: 'إجراءات سريعة',
            subtitle: 'العمليات اليومية الأكثر استخداماً — كل إجراء يمر بمحرك التشغيل نفسه',
            body: `<div class="quick-grid">
                <button class="quick-action" data-act="quick-pos"><i class="fa-solid fa-cash-register"></i><b>فاتورة جديدة</b><small>فتح نقطة البيع</small></button>
                <button class="quick-action" data-act="quick-expense"><i class="fa-solid fa-receipt"></i><b>مصروف / سداد مورد</b><small>قيد محاسبي متوازن</small></button>
                <button class="quick-action" data-act="quick-customer"><i class="fa-solid fa-user-plus"></i><b>عميل جديد</b><small>ملف ولاء ورقم هاتف</small></button>
                <button class="quick-action" data-act="quick-report"><i class="fa-solid fa-chart-pie"></i><b>تقرير اليوم</b><small>مبيعات، مصاريف، صافي</small></button>
                <button class="quick-action" data-act="quick-po"><i class="fa-solid fa-file-invoice"></i><b>أمر شراء</b><small>فتح صفحة المشتريات</small></button>
                <button class="quick-action" data-act="quick-stock"><i class="fa-solid fa-truck-ramp-box"></i><b>استلام مخزون</b><small>توريد أو استلام مباشر</small></button>
                ${recentSales[0] ? `<button class="quick-action" data-act="quick-repeat"><i class="fa-solid fa-rotate-right"></i><b>تكرار آخر فاتورة</b><small>${esc(recentSales[0].number || '')} • ${ctx.fmt(recentSales[0].total || 0)}</small></button>` : ''}
                <button class="quick-action" data-act="quick-suppliers"><i class="fa-solid fa-hand-holding-dollar"></i><b>مستحقات الموردين</b><small>${totalSupplierDues > 0 ? `${ctx.fmt(totalSupplierDues)} • ${num(supplierDues.length)} مورد` : 'لا مستحقات حالياً'}</small></button>
                <button class="quick-action" data-act="quick-receivables"><i class="fa-solid fa-clock"></i><b>ذمم العملاء</b><small>${totalCustomerDues > 0 ? `${ctx.fmt(totalCustomerDues)} • ${num(customerDueSales.length)} فاتورة${overdueCustomerDues ? ` • متأخر ${ctx.fmt(overdueCustomerDues)}` : ''}${oldestCustomerDueDays > 30 ? ` • أقدم ${num(oldestCustomerDueDays)} يوم` : ''}` : 'لا مبالغ آجلة'}</small></button>
            </div>`
        })}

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
                title: 'المخزون والمستحقات',
                subtitle: 'مواد تحت حد الطلب ومستحقات موردين تحتاج متابعة',
                actions: button({ label: 'المخزون', act: 'goto-inventory', tone: 'ghost', size: 'sm' }),
                body: `${supplierDues.length ? `<div class="seg-metric" style="margin-bottom:10px">
                        <div><b>مستحقات الموردين</b><br><span>${num(supplierDues.length)} مورد • أعلاها ${esc(supplierDues[0].supplier.name)}</span></div>
                        <button class="btn sm warn" data-act="quick-suppliers">كشف</button>
                    </div>` : ''}${lowStock.length ? lowStock.map(({ item, level }) => `
                    <div class="seg-metric">
                        <div><b>${esc(item.name)}</b><br><span>${esc(level.branchId === undefined ? '' : '')}المتوفر ${num(level.qty)} ${esc(item.unit === 'piece' ? 'حبة' : item.unit)} • حد الطلب ${num(item.reorderPoint)}</span></div>
                        ${badge(level.qty <= 0 ? 'نفد' : 'منخفض', level.qty <= 0 ? 'danger' : 'warn')}
                    </div>`).join('') : emptyState('circle-check', 'كل المواد بحالة جيدة', '')}`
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
            'goto-inventory': () => {
                ctx.app.viewState.inventory = { ...(ctx.app.viewState.inventory || {}), tab: 'items' };
                location.hash = '#/inventory';
            },
            'goto-branches': () => { location.hash = '#/branches'; },
            'goto-ai': () => { location.hash = '#/ai'; },
            'quick-pos': () => { location.hash = '#/pos'; },
            'quick-poll': () => { location.hash = '#/pos'; },
            'quick-po': () => {
                ctx.app.viewState.inventory = { ...(ctx.app.viewState.inventory || {}), tab: 'po' };
                location.hash = '#/inventory';
            },
            'quick-stock': () => {
                ctx.app.viewState.inventory = { ...(ctx.app.viewState.inventory || {}), tab: 'items' };
                location.hash = '#/inventory';
            },
            'quick-suppliers': () => {
                ctx.app.viewState.inventory = { ...(ctx.app.viewState.inventory || {}), tab: 'suppliers' };
                location.hash = '#/inventory';
            },
            'quick-receivables': () => {
                ctx.app.viewState.sales = { ...(ctx.app.viewState.sales || {}), tab: 'open' };
                location.hash = '#/sales';
            },
            'quick-expense': () => openExpenseModal(ctx),
            'quick-customer': () => openCustomerModal(ctx),
            'quick-report': () => openDailyReport(ctx),
            'quick-repeat': () => {
                const sale = [...(ctx.state.sales || [])].filter(s => s.status !== 'void')
                    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
                if (!sale) return;
                const products = new Set((ctx.state.products || []).map(p => p.id));
                const lines = (sale.items || [])
                    .filter(item => products.has(item.productId))
                    .map(item => ({
                        productId: item.productId,
                        name: item.name,
                        qty: item.qty || 1,
                        unitPrice: item.unitPrice || Math.round((item.total || 0) / Math.max(1, item.qty || 1)),
                        modifiers: [],
                        size: item.size || null,
                        note: ''
                    }));
                if (!lines.length) {
                    ctx.app.toast('أصناف الفاتورة السابقة لم تعد متاحة', 'warn');
                    return;
                }
                ctx.app.viewState.pos = {
                    cart: {
                        lines,
                        channel: sale.channel || 'dine_in',
                        customerId: sale.customerId || null,
                        customerPhone: sale.customerPhone || '',
                        customerName: sale.customerName || '',
                        couponCode: '',
                        redeemPoints: 0,
                        orderDiscountPct: 0,
                        orderDiscountMinor: 0,
                        tip: 0,
                        table: sale.table || '',
                        note: '',
                        notes: '',
                        deliveryZone: ctx.state.zones?.[0]?.id || '',
                        distanceKm: 3
                    },
                    category: 'all',
                    search: ''
                };
                location.hash = '#/pos';
                ctx.app.toast(`تم تجهيز سلة من الفاتورة ${sale.number || ''}`, 'ok');
            },
            'close-shift': () => {
                const state = ctx.state;
                const session = (state.sessions || []).find(s => s.status === 'open' && (ctx.branchId === 'all' || s.branchId === ctx.branchId));
                if (!session) return;
                const totals = ops.shiftSummary(state, session, { useStored: false });
                const { cashIn, cashOut, expectedCash: expected } = totals;
                ctx.app.openModal({
                    title: 'إقفال الوردية',
                    size: 'narrow',
                    body: `<div class="stack">
                        <dl class="kv">
                            <div><dt>الفواتير</dt><dd>${num(totals.count)}</dd></div>
                            <div><dt>إجمالي المبيعات</dt><dd>${ctx.fmt(totals.netSales)}</dd></div>
                            ${cashIn ? `<div><dt>مقبوضات نقدية أخرى</dt><dd>${ctx.fmt(cashIn)}</dd></div>` : ''}
                            <div><dt>مدفوعات نقدية من الدرج</dt><dd>${ctx.fmt(cashOut)}</dd></div>
                            <div><dt>النقد المتوقع</dt><dd>${ctx.fmt(expected)}</dd></div>
                        </dl>
                        <label class="field"><span class="field-label">النقد المعدود فعلياً</span>
                            <input name="counted" type="number" min="0" step="0.01" value="${(expected / 100).toFixed(2)}"></label>
                        <label class="field"><span class="field-label">ملاحظات</span><input name="notes" type="text" placeholder="اختياري"></label>
                        <div id="shiftVariance" class="notice">الفرق: 0.00</div>
                    </div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-close">إقفال الوردية</button>`,
                    onMount(modalRoot) {
                        const counted = modalRoot.querySelector('[name=counted]');
                        const variance = modalRoot.querySelector('#shiftVariance');
                        const updateVariance = () => {
                            const value = Math.round((Number(counted.value) || 0) * 100) - expected;
                            variance.textContent = `الفرق: ${ctx.fmt(value)}`;
                            variance.className = value === 0 ? 'notice text-ok' : 'notice text-danger';
                        };
                        counted.addEventListener('input', updateVariance);
                        updateVariance();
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

function todayRange() {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date();
    to.setHours(23, 59, 59, 999);
    return { from, to };
}

function journalDate(entry) {
    return entry?.date || entry?.at || entry?.createdAt || '';
}

function expensesTotal(state, { from, to, branchId = null } = {}) {
    let total = 0;
    for (const entry of state.journals || []) {
        if (entry.status === 'void') continue;
        if (branchId && entry.branchId && entry.branchId !== branchId) continue;
        const at = new Date(journalDate(entry));
        if (Number.isNaN(at.getTime()) || at < from || at > to) continue;
        for (const line of entry.lines || []) {
            if (!String(line.account || '').startsWith('5')) continue;
            total += (Number(line.debit) || 0) - (Number(line.credit) || 0);
        }
    }
    return total;
}

function accountLabel(state, code) {
    const account = (state.accounts || []).find(a => a.code === code);
    return account?.name || code;
}

function openExpenseModal(ctx) {
    const state = ctx.state;
    const expenseAccounts = (state.accounts || [])
        .filter(a => a.type === 'expense' || /^5/.test(String(a.code || '')))
        .sort((a, b) => String(a.code).localeCompare(String(b.code)));
    const fallbackExpenses = [
        { code: '5000', name: 'مواد غذائية' },
        { code: '5200', name: 'إيجار' },
        { code: '5250', name: 'كهرباء وماء' },
        { code: '5400', name: 'تسويق' },
        { code: '5800', name: 'مصروفات أخرى' }
    ];
    const expenses = expenseAccounts.length ? expenseAccounts : fallbackExpenses;
    const branches = state.branches || [];
    const suppliers = state.suppliers || [];
    const today = new Date().toISOString().slice(0, 10);
    const defaultBranch = ctx.branchId !== 'all' ? ctx.branchId : (branches[0]?.id || '');
    const vatRate = Number(ctx.settings.vatRate) || 0;

    ctx.app.openModal({
        title: 'تسجيل مصروف أو سداد مورد',
        size: 'narrow',
        body: `<form id="expenseForm" class="stack">
            <div class="banner info"><i class="fa-solid fa-scale-balanced"></i><div class="banner-text">
                <b>قيد محاسبي مباشر</b><p>المصروف يُسجّل على حساب 5xxx مع ضريبة مدخلات، وسداد المورد يُخصم من حساب الذمم الدائنة 2000. القيد متوازن دائماً.</p>
            </div></div>
            <div class="form-grid">
                <label class="field"><span class="field-label">النوع</span><select name="kind">
                    <option value="expense">مصروف تشغيلي</option>
                    <option value="supplier">سداد مورد</option>
                </select></label>
                <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}" required></label>
                <label class="field" data-kind="expense"><span class="field-label">حساب المصروف</span><select name="expenseAccount">
                    ${expenses.map(a => `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`).join('')}
                </select></label>
                <label class="field" data-kind="supplier" style="display:none"><span class="field-label">المورد</span><select name="supplierId">
                    ${suppliers.length ? suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('') : '<option value="">لا يوجد موردون — يُسجّل سداد عام</option>'}
                </select></label>
                <label class="field"><span class="field-label">المبلغ (شامل الضريبة)</span><input name="amount" type="number" min="0.01" step="0.01" required placeholder="0.00"></label>
                <label class="field"><span class="field-label">طريقة الدفع</span><select name="paymentAccount">
                    <option value="1000">نقداً — الصندوق</option>
                    <option value="1010">بنك</option>
                    <option value="1020">محفظة إلكترونية</option>
                </select></label>
                <label class="field"><span class="field-label">الفرع / مركز التكلفة</span><select name="branchId">
                    ${branches.map(b => `<option value="${esc(b.id)}" ${b.id === defaultBranch ? 'selected' : ''}>${esc(b.name)}</option>`).join('') || '<option value="">عام</option>'}
                </select></label>
                <label class="field"><span class="field-label">ضريبة مدخلات ${vatRate}%</span><select name="vatIncluded">
                    <option value="1">نعم — المبلغ شامل الضريبة</option>
                    <option value="0">لا — بلا ضريبة</option>
                </select></label>
                <label class="field" style="grid-column:span 2"><span class="field-label">البيان / ملاحظة</span><input name="memo" placeholder="مثال: فاتورة خضار من السوق"></label>
            </div>
            <div class="notice" id="expensePreview">—</div>
        </form>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-expense"><i class="fa-solid fa-floppy-disk"></i> ترحيل القيد</button>`,
        onMount(modalRoot) {
            const form = modalRoot.querySelector('#expenseForm');
            let journalToken = globalThis.crypto?.randomUUID?.()
                || `journal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const renewToken = () => {
                journalToken = globalThis.crypto?.randomUUID?.()
                    || `journal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            };
            form.addEventListener('input', renewToken);
            form.addEventListener('change', renewToken);
            const kind = form.querySelector('[name=kind]');
            const amount = form.querySelector('[name=amount]');
            const vat = form.querySelector('[name=vatIncluded]');
            const preview = modalRoot.querySelector('#expensePreview');
            const update = () => {
                const isSupplier = kind.value === 'supplier';
                modalRoot.querySelectorAll('[data-kind]').forEach(el => {
                    el.style.display = el.dataset.kind === (isSupplier ? 'supplier' : 'expense') ? '' : 'none';
                });
                const cents = Math.round((Number(amount.value) || 0) * 100);
                const vatCents = isSupplier || vat.value !== '1' || !vatRate
                    ? 0
                    : Math.round(cents * vatRate / (100 + vatRate));
                preview.textContent = cents > 0
                    ? `مدين: ${isSupplier ? 'ذمم دائنة 2000' : `مصروف ${Math.abs(cents - vatCents) / 100}`}${vatCents ? ` + ضريبة مدخلات ${vatCents / 100}` : ''} • دائن: ${accountLabel(state, form.querySelector('[name=paymentAccount]').value)} ${cents / 100}`
                    : 'أدخل المبلغ لعرض أثر القيد.';
            };
            kind.addEventListener('change', update);
            amount.addEventListener('input', update);
            vat.addEventListener('change', update);
            form.querySelector('[name=paymentAccount]').addEventListener('change', update);
            update();

            bindActs(modalRoot, {
                'save-expense': async () => {
                    const data = Object.fromEntries(new FormData(form).entries());
                    const cents = Math.round((Number(data.amount) || 0) * 100);
                    if (cents <= 0) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                    const isSupplier = data.kind === 'supplier';
                    const vatCents = isSupplier || data.vatIncluded !== '1' || !vatRate
                        ? 0
                        : Math.round(cents * vatRate / (100 + vatRate));
                    const net = cents - vatCents;
                    const lines = isSupplier
                        ? [
                            { account: '2000', debit: cents, credit: 0 },
                            { account: data.paymentAccount, debit: 0, credit: cents }
                        ]
                        : [
                            { account: data.expenseAccount, debit: net, credit: 0 },
                            ...(vatCents ? [{ account: '1300', debit: vatCents, credit: 0 }] : []),
                            { account: data.paymentAccount, debit: 0, credit: cents }
                        ];
                    const supplier = suppliers.find(s => s.id === data.supplierId);
                    const memo = isSupplier
                        ? `سداد مورد${supplier ? `: ${supplier.name}` : ''}${data.memo ? ` — ${data.memo}` : ''}`
                        : `مصروف: ${accountLabel(state, data.expenseAccount)}${data.memo ? ` — ${data.memo}` : ''}`;
                    const result = await ctx.actions.addJournal({
                        date: data.date,
                        memo,
                        lines,
                        branchId: data.branchId || null,
                        refType: isSupplier ? 'supplier_payment' : 'expense',
                        supplierId: isSupplier && supplier ? supplier.id : null,
                        idempotencyKey: journalToken
                    });
                    if (result) ctx.app.closeModal();
                }
            });
        }
    });
}

function openCustomerModal(ctx) {
    ctx.app.openModal({
        title: 'عميل جديد',
        size: 'narrow',
        body: `<form id="quickCustomerForm" class="stack">
            <div class="banner info"><i class="fa-solid fa-gift"></i><div class="banner-text">
                <b>ملف ولاء واحد لكل رقم هاتف</b><p>إذا كان الرقم مسجلاً سابقاً سيُحدّث الملف نفسه بدل إنشاء نسخة مكررة.</p>
            </div></div>
            <label class="field"><span class="field-label">الاسم</span><input name="name" required minlength="2" placeholder="اسم العميل"></label>
            <label class="field"><span class="field-label">رقم الهاتف</span><input name="phone" dir="ltr" inputmode="tel" placeholder="0599…"></label>
            <label class="field"><span class="field-label">البريد الإلكتروني</span><input name="email" type="email" dir="ltr" placeholder="اختياري"></label>
            <label class="field"><span class="field-label">تاريخ الميلاد</span><input name="birthday" type="date"></label>
            <label class="field"><span class="field-label">ملاحظات</span><input name="notes" placeholder="تفضيلات، عنوان، ملاحظة"></label>
        </form>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-customer"><i class="fa-solid fa-user-plus"></i> حفظ العميل</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'save-customer': async () => {
                    const form = modalRoot.querySelector('#quickCustomerForm');
                    if (!form.reportValidity()) return;
                    const data = Object.fromEntries(new FormData(form).entries());
                    const customer = await ctx.actions.saveCustomer(data);
                    if (customer) ctx.app.closeModal();
                }
            });
        }
    });
}

function openDailyReport(ctx) {
    const { from, to } = todayRange();
    const scope = ctx.branchId === 'all' ? null : ctx.branchId;
    const metrics = ops.dashboardMetrics(ctx.state, { from, to, branchId: scope });
    const expenses = expensesTotal(ctx.state, { from, to, branchId: scope });
    const net = metrics.revenue - metrics.cost - expenses;
    const sales = salesInPeriod(ctx.state, { from, to, branchId: scope });
    const mix = paymentBreakdown(sales);
    const customerDebt = new Map();
    for (const sale of sales) {
        for (const payment of sale.payments || []) {
            if (payment.method === 'credit') customerDebt.set(sale.customerName || 'بدون عميل', (customerDebt.get(sale.customerName || 'بدون عميل') || 0) + payment.amount);
        }
    }
    ctx.app.openModal({
        title: 'تقرير اليوم',
        body: `<div class="stack">
            <div class="grid grid-3">
                ${kpiCard({ label: 'المبيعات', value: ctx.fmt(metrics.revenue), icon: 'sack-dollar', tone: 'ok', hint: `${num(metrics.orders)} فاتورة` })}
                ${kpiCard({ label: 'المصروفات', value: ctx.fmt(expenses), icon: 'receipt', tone: 'warn', hint: 'قيود 5xxx' })}
                ${kpiCard({ label: 'صافي اليوم', value: ctx.fmt(net), icon: 'chart-line', tone: net >= 0 ? 'ok' : 'danger', hint: 'إيراد − تكلفة مواد − مصروفات' })}
            </div>
            <div class="grid grid-2 mt-16">
                ${panel({ title: 'تفصيل الدفع', body: mix.length ? table({
                    columns: [
                        { label: 'الطريقة', render: r => esc(r.label) },
                        { label: 'المبلغ', render: r => `<span class="mono">${ctx.fmt(r.value)}</span>` }
                    ],
                    rows: mix
                }) : '<div class="notice">لا مبيعات اليوم.</div>' })}
                ${panel({ title: 'مبيعات آجلة اليوم', body: customerDebt.size ? table({
                    columns: [
                        { label: 'العميل', render: ([name]) => esc(name) },
                        { label: 'المبلغ', render: ([, value]) => `<span class="mono">${ctx.fmt(value)}</span>` }
                    ],
                    rows: [...customerDebt.entries()]
                }) : '<div class="notice">لا مبيعات آجلة اليوم.</div>' })}
            </div>
            <div class="notice">هذه أرقام تشغيلية من الفواتير والقيود. التقارير المحاسبية الرسمية (قائمة الدخل، الميزانية) في صفحة المحاسبة.</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>
                 <button class="btn primary" data-act="open-accounting"><i class="fa-solid fa-book"></i> المحاسبة والتقارير</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'open-accounting': () => { ctx.app.closeModal(); location.hash = '#/accounting'; }
            });
        }
    });
}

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
