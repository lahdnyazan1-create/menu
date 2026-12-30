// ============================================================
//  التقارير التشغيلية — أبعاد متعددة ومقارنة فترات وتصدير XLSX
// ============================================================
import {
    kpiCard, panel, table, badge, button, esc, num, emptyState, tabs,
    chartCard, svgLine, svgBars, pctText
} from '../components.js';
import { bindActs, downloadCsv, downloadXlsx } from '../dom.js';
import { buildOperationsReport, reportSheets, reportCsvRows, REPORT_DIMENSIONS } from '../../domain/reports.js';
import { buildXlsx } from '../../core/xlsx.js';

function growthBadge(value) {
    if (value == null) return badge('جديد', 'info');
    if (Math.abs(value) < 0.05) return badge('ثابت', 'default');
    return badge(`${value > 0 ? '+' : ''}${value.toFixed(1)}%`, value > 0 ? 'ok' : 'danger');
}

function metricText(ctx, row, value) {
    if (row.kind === 'money') return ctx.fmt(value);
    if (row.kind === 'percent') return pctText(value);
    return num(value);
}

function exporting(ctx, kind) {
    if (!ctx.app.can('reports.export')) {
        ctx.app.toast('لا تملك صلاحية تصدير التقارير', 'danger');
        return false;
    }
    return true;
}

function periodLabel(report) {
    return `${report.from} → ${report.to}`;
}

export default {
    title: 'التقارير التشغيلية',
    subtitle: 'مبيعات وتكلفة وربح حسب القناة والفرع والصنف والوردية واليوم — مع مقارنة الفترة السابقة',
    needsPeriod: true,

    render(ctx) {
        if (!ctx.app.can('reports.view')) {
            return emptyState('lock', 'لا تملك صلاحية التقارير', 'اطلب من المالك أو المدير منحك صلاحية عرض التقارير.');
        }
        const report = buildOperationsReport(ctx.state, {
            from: ctx.period.from, to: ctx.period.to,
            branchId: ctx.branchId === 'all' ? null : ctx.branchId
        });
        const dimension = ctx.vs.reportDim && REPORT_DIMENSIONS[ctx.vs.reportDim] ? ctx.vs.reportDim : 'channel';
        const dimensionRows = report.dimensions[dimension] || [];
        const visibleRows = dimensionRows.slice(0, 80);
        const netMetric = report.comparison.find(row => row.id === 'net');
        const ordersMetric = report.comparison.find(row => row.id === 'orders');
        const avgMetric = report.comparison.find(row => row.id === 'avgTicket');
        const profitMetric = report.comparison.find(row => row.id === 'profit');
        const daily = report.dimensions.day || [];
        const top = dimensionRows.filter(row => row.id !== 'unassigned').slice(0, 8);

        ctx.vs.pageActions = [
            button({ label: 'تصدير XLSX', act: 'export-xlsx', tone: 'primary', icon: 'file-excel' }),
            button({ label: 'تصدير CSV', act: 'export-csv', tone: 'ghost', icon: 'file-csv' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({
                label: `صافي ${periodLabel(report)}`, value: ctx.fmt(report.summary.net),
                icon: 'chart-line', delta: netMetric?.deltaPct ?? null,
                hint: `${num(report.summary.orders)} فاتورة • ${num(report.summary.items)} صنف`
            })}
            ${kpiCard({
                label: 'الربح الإجمالي', value: ctx.fmt(report.summary.profit),
                icon: 'sack-dollar', tone: report.summary.profit >= 0 ? 'ok' : 'danger',
                delta: profitMetric?.deltaPct ?? null,
                hint: `تكلفة ${ctx.fmt(report.summary.cost)} • هامش ${pctText(report.summary.marginPct)}`
            })}
            ${kpiCard({
                label: 'متوسط الفاتورة', value: ctx.fmt(report.summary.avgTicket),
                icon: 'calculator', tone: 'info', delta: avgMetric?.deltaPct ?? null,
                hint: `${num(report.summary.orders)} فاتورة`
            })}
            ${kpiCard({
                label: 'عدد الفواتير', value: num(report.summary.orders),
                icon: 'receipt', delta: ordersMetric?.deltaPct ?? null,
                hint: `مقارنة ${report.previous.from} → ${report.previous.to}`
            })}
        </div>

        <div class="grid grid-2 mt-16">
            ${chartCard({
                title: 'الصافي اليومي', value: ctx.fmt(report.summary.net),
                hint: `${report.days} يوماً • ${report.from} → ${report.to}`,
                chart: daily.length > 1
                    ? svgLine(daily.map(row => row.net), { height: 150 })
                    : svgBars(daily.map(row => ({ label: row.id.slice(5), value: row.net })), { height: 150, currencyCode: 'ILS' })
            })}
            ${chartCard({
                title: `أعلى ${REPORT_DIMENSIONS[dimension]}`, value: ctx.fmt(top.reduce((sum, row) => sum + row.net, 0)),
                hint: 'أعلى 8 بحسب صافي المبيعات',
                chart: svgBars(top.map(row => ({ label: row.label, value: row.net })), { height: 150, currencyCode: 'ILS' })
            })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'مقارنة الفترة السابقة',
            subtitle: `الفترة الحالية ${report.from} → ${report.to} مقابل ${report.previous.from} → ${report.previous.to}`,
            icon: 'scale-balanced',
            body: table({
                columns: [
                    { label: 'المؤشر', render: row => `<b>${esc(row.label)}</b>` },
                    { label: 'الحالية', align: 'num', render: row => metricText(ctx, row, row.current) },
                    { label: 'السابقة', align: 'num', render: row => metricText(ctx, row, row.previous) },
                    { label: 'الفرق', align: 'num', render: row => row.kind === 'percent' ? pctText(row.delta) : row.kind === 'money' ? ctx.fmt(row.delta) : num(row.delta) },
                    { label: 'التغير', align: 'center', render: row => growthBadge(row.deltaPct) }
                ],
                rows: report.comparison
            })
        })}

        ${panel({
            className: 'mt-16',
            title: 'تحليل الأبعاد',
            subtitle: 'اختر البعد لعرض المساهمة والهامش والنمو مقابل الفترة السابقة',
            icon: 'chart-pie',
            body: `${tabs({
                items: Object.entries(REPORT_DIMENSIONS).map(([id, label]) => ({ id, label, count: (report.dimensions[id] || []).length })),
                active: dimension,
                act: 'report-dim'
            })}
            ${table({
                columns: [
                    { label: REPORT_DIMENSIONS[dimension], render: row => `<div class="cell-main">${esc(row.label)}</div>${row.id !== row.label ? `<span class="cell-sub" dir="ltr">${esc(row.id)}</span>` : ''}` },
                    { label: 'الفواتير', align: 'center', render: row => num(row.orders) },
                    { label: 'الكمية', align: 'center', render: row => num(row.items) },
                    { label: 'الصافي', align: 'num', render: row => `<b>${ctx.fmt(row.net)}</b>` },
                    { label: 'التكلفة', align: 'num', render: row => ctx.fmt(row.cost) },
                    { label: 'الربح', align: 'num', render: row => `<span class="${row.profit < 0 ? 'text-danger' : ''}">${ctx.fmt(row.profit)}</span>` },
                    { label: 'الهامش', align: 'num', render: row => pctText(row.marginPct) },
                    { label: 'الحصة', align: 'num', render: row => pctText(row.sharePct) },
                    { label: 'السابقة', align: 'num', render: row => ctx.fmt(row.prevNet) },
                    { label: 'النمو', align: 'center', render: row => growthBadge(row.growthPct) }
                ],
                rows: visibleRows,
                emptyText: 'لا مبيعات في هذه الفترة'
            })}
            ${dimensionRows.length > visibleRows.length ? `<div class="notice mt-16">يُعرض ${num(visibleRows.length)} من ${num(dimensionRows.length)} — التصدير يشمل الكل.</div>` : ''}
            <div class="notice mt-16">الصافي = الإجمالي − المرتجع. التكلفة من الفاتورة/الوصفة، والضريبة غير محتسبة في الربح.</div>`
        })}`;
    },

    mount(ctx, root) {
        bindActs(root, {
            'report-dim': el => {
                ctx.vs.reportDim = el.dataset.tab;
                ctx.app.rerender();
            },
            'export-xlsx': () => {
                if (!exporting(ctx, 'xlsx')) return;
                const report = buildOperationsReport(ctx.state, {
                    from: ctx.period.from, to: ctx.period.to,
                    branchId: ctx.branchId === 'all' ? null : ctx.branchId
                });
                const bytes = buildXlsx(reportSheets(report));
                downloadXlsx(`lamsa-report-${report.from}-${report.to}.xlsx`, bytes);
                ctx.app.toast(`تم تصدير ${num(report.summary.orders)} فاتورة إلى XLSX`, 'ok');
            },
            'export-csv': () => {
                if (!exporting(ctx, 'csv')) return;
                const report = buildOperationsReport(ctx.state, {
                    from: ctx.period.from, to: ctx.period.to,
                    branchId: ctx.branchId === 'all' ? null : ctx.branchId
                });
                downloadCsv(`lamsa-report-${report.from}-${report.to}.csv`, reportCsvRows(report));
                ctx.app.toast('تم تصدير ملخص التقرير CSV', 'ok');
            }
        });
    }
};
