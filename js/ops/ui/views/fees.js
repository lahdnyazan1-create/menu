// ============================================================
//  مركز الرسوم والتكاليف الموحّد
//  فصل صريح: رسوم تُحصّل من العميل (تدخل الفاتورة) مقابل تكاليف
//  يتحملها المطعم (تؤثر في الربحية ولا تُحصّل تلقائياً).
// ============================================================
import {
    FEE_KINDS, FEE_METHODS, FEE_TEMPLATES, feeReport, normalizeFee
} from '../../domain/fees.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, exportCsv } from '../components.js';
import { bindActs } from '../dom.js';
import { formatDate, dayKey } from '../../core/dates.js';
import { CHANNELS } from '../../domain/sales.js';

const METHOD_VALUE_HINT = {
    fixed: 'المبلغ بالوحدة الرئيسية (مثال 2.50)',
    percent: 'النسبة المئوية (مثال 2.5)',
    per_item: 'مبلغ لكل سطر/صنف في الفاتورة',
    per_unit: 'مبلغ لكل وحدة (كمية)'
};

function minorFromInput(value) {
    return Math.round((Number(value) || 0) * 100);
}

function moneyInput(minor) {
    return (Math.max(0, Number(minor) || 0) / 100).toFixed(2);
}

function feeValueText(ctx, fee) {
    if (fee.method === 'percent') return `${num(fee.value, 2)}%`;
    if (fee.method === 'per_item') return `${ctx.fmt(fee.value)} / صنف`;
    if (fee.method === 'per_unit') return `${ctx.fmt(fee.value)} / وحدة`;
    return ctx.fmt(fee.value);
}

function accountName(state, code) {
    return (state.accounts || []).find(account => account.code === code)?.name || code;
}

export default {
    title: 'الرسوم والتكاليف',
    subtitle: 'مركز موحّد للرسوم المحصلة والتكاليف المحمّلة على المطعم',

    render(ctx) {
        const state = ctx.state;
        const fees = state.fees || [];
        const tab = ctx.vs.tab || 'definitions';
        const channel = ctx.vs.channelFilter || 'all';
        const report = feeReport(state.sales || [], {
            from: ctx.period.from, to: ctx.period.to,
            branchId: ctx.branchId === 'all' ? null : ctx.branchId,
            channel: channel === 'all' ? null : channel
        });
        const canManage = ctx.app.can('fees.manage');
        const canReport = ctx.app.can('fees.report') || ctx.app.can('reports.export');

        ctx.vs.pageActions = [
            canManage ? button({ label: 'رسم جديد', act: 'fee-new', tone: 'primary', icon: 'plus' }) : '',
            canManage ? button({ label: 'من قالب', act: 'fee-template', tone: 'ghost', icon: 'clone' }) : '',
            canReport ? button({ label: 'تصدير التقرير', act: 'fee-export', tone: 'ghost', icon: 'download' }) : ''
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'رسوم محصلة', value: ctx.fmt(report.totals.collected), icon: 'hand-holding-dollar', tone: 'ok', hint: `${num(report.totals.count)} فاتورة • مسترد ${ctx.fmt(report.totals.refunded)}${report.totals.cancelled ? ` • ملغى ${ctx.fmt(report.totals.cancelled)}` : ''}` })}
            ${kpiCard({ label: 'تكاليف محمّلة', value: ctx.fmt(report.totals.costs), icon: 'arrow-trend-down', tone: report.totals.costs ? 'warn' : 'default', hint: 'لا تُضاف تلقائياً للفاتورة' })}
            ${kpiCard({ label: 'الأثر الصافي', value: ctx.fmt(report.totals.net), icon: 'scale-balanced', tone: report.totals.net >= 0 ? 'info' : 'danger', hint: 'محصل − تكاليف' })}
            ${kpiCard({ label: 'رسوم مفعّلة', value: `${num(fees.filter(f => f.active !== false).length)} / ${num(fees.length)}`, icon: 'tags', tone: 'accent', hint: `${num(report.waived.length)} إعفاء` })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'مركز الرسوم',
            subtitle: 'الرسوم المحصلة تُضاف للفاتورة وتُرحّل لحساب إيراد مستقل — التكاليف تُرحّل كمصروف ولا تُحصّل.',
            body: tabs({
                items: [
                    { id: 'definitions', label: 'التعريفات', count: fees.length, icon: 'sliders' },
                    { id: 'report', label: 'التقرير', icon: 'chart-pie' }
                ],
                active: tab,
                act: 'tab'
            }) + (tab === 'report'
                ? renderReport(ctx, { report, channel })
                : renderDefinitions(ctx, { fees }))
        })}`;
    },

    mount(ctx, root) {
        const stateOf = () => ctx.app.store.getState();

        root.querySelectorAll('[data-filter]').forEach(input => {
            input.addEventListener('change', () => {
                ctx.vs[input.dataset.filter] = input.value;
                ctx.app.rerender();
            });
        });

        bindActs(root, {
            'fee-new': () => openFeeForm(ctx, null),
            'fee-edit': el => openFeeForm(ctx, el.dataset.id),
            'fee-toggle': el => ctx.actions.toggleFee(el.dataset.id),
            'fee-export': () => exportReport(ctx),
            'fee-template': () => openTemplates(ctx)
        });

        function openTemplates(ctx2) {
            const templates = FEE_TEMPLATES.filter(t => !['SERVICE', 'DELIVERY'].includes(t.code));
            ctx2.app.openModal({
                title: 'إضافة رسم من قالب',
                body: `<div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>الخدمة والتوصيل يُداران في إعداداتهما الحالية</b><p>لا نضيفهما كرسوم جديدة منعاً للتحصيل المزدوج. القوالب أدناه لرسوم إضافية فقط.</p></div></div>
                <div class="stack mt-16">
                    ${templates.map(t => `<div class="insight"><div style="flex:1"><b>${esc(t.name)}</b><p>${esc(FEE_KINDS[t.kind])} • ${esc(FEE_METHODS[t.method])} • ${t.method === 'percent' ? `${t.value}%` : `${(t.value / 100).toFixed(2)}`}</p></div>
                        <button class="btn sm primary" data-act="use-template" data-code="${t.code}">إضافة</button></div>`).join('')}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'use-template': el => {
                            const template = templates.find(t => t.code === el.dataset.code);
                            if (!template) return;
                            const fee = normalizeFee({
                                ...template, id: '', active: true, autoApply: true,
                                branches: [], channels: ['delivery', 'pickup', 'online']
                            });
                            if (stateOf().fees?.some(item => item.code === fee.code)) return ctx2.app.toast('هذا الرسم موجود مسبقاً', 'warn');
                            ctx2.actions.saveFee(fee);
                            ctx2.app.closeModal();
                        }
                    });
                }
            });
        }

        function openFeeForm(ctx2, feeId) {
            const state = stateOf();
            const fee = feeId ? (state.fees || []).find(item => item.id === feeId) : null;
            const branches = state.branches || [];
            const channels = Object.entries(CHANNELS);
            ctx2.app.openModal({
                title: fee ? `تعديل ${fee.name}` : 'رسم أو تكلفة جديدة',
                size: 'wide',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">الكود الداخلي</span><input name="code" dir="ltr" value="${esc(fee?.code || '')}" ${fee ? 'readonly' : ''} placeholder="PACKAGING"></label>
                    <label class="field"><span class="field-label">الاسم</span><input name="name" value="${esc(fee?.name || '')}" required></label>
                    <label class="field"><span class="field-label">النوع</span><select name="kind">
                        ${Object.entries(FEE_KINDS).map(([id, label]) => `<option value="${id}" ${fee?.kind === id ? 'selected' : ''}>${label}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">طريقة الحساب</span><select name="method">
                        ${Object.entries(FEE_METHODS).map(([id, label]) => `<option value="${id}" ${fee?.method === id ? 'selected' : ''}>${label}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">القيمة</span><input name="value" type="number" step="0.01" min="0" value="${fee ? (fee.method === 'percent' ? fee.value : fee.value / 100) : ''}"><span class="field-hint">${METHOD_VALUE_HINT[fee?.method || 'fixed']}</span></label>
                    <label class="field"><span class="field-label">ترتيب التطبيق</span><input name="order" type="number" value="${fee?.order ?? 100}"></label>
                    <label class="field"><span class="field-label">حساب الإيراد/المصروف</span><select name="account">
                        ${(state.accounts || []).filter(a => ['revenue', 'expense'].includes(a.type)).map(a => `<option value="${a.code}" ${fee?.account === a.code ? 'selected' : ''}>${esc(a.code)} — ${esc(a.name)}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">الحساب المقابل للتكلفة</span><select name="offsetAccount">
                        ${(state.accounts || []).filter(a => ['liability', 'asset'].includes(a.type)).map(a => `<option value="${a.code}" ${fee?.offsetAccount === a.code ? 'selected' : ''}>${esc(a.code)} — ${esc(a.name)}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">بداية الصلاحية</span><input type="date" name="startDate" value="${fee?.startDate || ''}"></label>
                    <label class="field"><span class="field-label">نهاية الصلاحية (اختياري)</span><input type="date" name="endDate" value="${fee?.endDate || ''}"></label>
                    <label class="field"><span class="field-label">حد أدنى للفاتورة</span><input name="minSubtotal" type="number" step="0.01" min="0" value="${fee?.minSubtotal ? moneyInput(fee.minSubtotal) : ''}"></label>
                    <label class="field"><span class="field-label">حد أعلى للفاتورة</span><input name="maxSubtotal" type="number" step="0.01" min="0" value="${fee?.maxSubtotal ? moneyInput(fee.maxSubtotal) : ''}"></label>
                    <label class="field"><span class="field-label">حد أدنى للرسم</span><input name="minAmount" type="number" step="0.01" min="0" value="${fee?.minAmount ? moneyInput(fee.minAmount) : ''}"></label>
                    <label class="field"><span class="field-label">حد أعلى للرسم</span><input name="maxAmount" type="number" step="0.01" min="0" value="${fee?.maxAmount ? moneyInput(fee.maxAmount) : ''}"></label>
                </div>
                <div class="form-grid mt-16">
                    <label class="field"><span class="field-label">الفروع (اتركه فارغاً للكل)</span><select name="branches" multiple size="4">
                        ${branches.map(b => `<option value="${b.id}" ${(fee?.branches || []).includes(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">قنوات الطلب (اتركه فارغاً للكل)</span><select name="channels" multiple size="4">
                        ${channels.map(([id, label]) => `<option value="${id}" ${(fee?.channels || []).includes(id) ? 'selected' : ''}>${esc(label)}</option>`).join('')}
                    </select></label>
                </div>
                <label class="field mt-16"><span class="field-label">الوصف</span><textarea name="description" rows="2">${esc(fee?.description || '')}</textarea></label>
                <div class="row" style="gap:16px;flex-wrap:wrap;margin-top:12px">
                    <label class="row"><input type="checkbox" name="active" ${fee?.active !== false ? 'checked' : ''}> مفعّل</label>
                    <label class="row"><input type="checkbox" name="autoApply" ${fee?.autoApply !== false ? 'checked' : ''}> يُطبّق تلقائياً</label>
                    <label class="row"><input type="checkbox" name="waivable" ${fee?.waivable ? 'checked' : ''}> قابل للإعفاء</label>
                    <label class="row"><input type="checkbox" name="taxable" ${fee?.taxable ? 'checked' : ''}> خاضع للضريبة</label>
                </div>
                <div class="notice mt-16">عند الحفظ لا تتغير الفواتير القديمة: كل فاتورة تحتفظ بلقطة الرسم وقت البيع.</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            const data = {};
                            for (const name of ['code', 'name', 'kind', 'method', 'account', 'offsetAccount', 'startDate', 'endDate', 'description']) {
                                data[name] = modalRoot.querySelector(`[name=${name}]`).value;
                            }
                            data.value = data.method === 'percent'
                                ? Number(modalRoot.querySelector('[name=value]').value)
                                : minorFromInput(modalRoot.querySelector('[name=value]').value);
                            data.order = Number(modalRoot.querySelector('[name=order]').value);
                            data.minSubtotal = minorFromInput(modalRoot.querySelector('[name=minSubtotal]').value);
                            data.maxSubtotal = minorFromInput(modalRoot.querySelector('[name=maxSubtotal]').value);
                            data.minAmount = minorFromInput(modalRoot.querySelector('[name=minAmount]').value);
                            data.maxAmount = minorFromInput(modalRoot.querySelector('[name=maxAmount]').value);
                            data.branches = [...modalRoot.querySelector('[name=branches]').selectedOptions].map(option => option.value);
                            data.channels = [...modalRoot.querySelector('[name=channels]').selectedOptions].map(option => option.value);
                            data.active = modalRoot.querySelector('[name=active]').checked;
                            data.autoApply = modalRoot.querySelector('[name=autoApply]').checked;
                            data.waivable = modalRoot.querySelector('[name=waivable]').checked;
                            data.taxable = modalRoot.querySelector('[name=taxable]').checked;
                            if (fee) data.id = fee.id;
                            const saved = ctx2.actions.saveFee(data);
                            if (saved) ctx2.app.closeModal();
                        }
                    });
                }
            });
        }

        function exportReport(ctx2) {
            const report = feeReport(stateOf().sales || [], {
                from: ctx2.period.from, to: ctx2.period.to,
                branchId: ctx2.branchId === 'all' ? null : ctx2.branchId,
                channel: ctx2.vs.channelFilter === 'all' ? null : ctx2.vs.channelFilter
            });
            const rows = [['النوع', 'الكود', 'الاسم', 'عدد الفواتير', 'المبلغ', 'الضريبة']];
            for (const row of report.rows) {
                rows.push([FEE_KINDS[row.kind] || row.kind, row.code, row.name, row.count, (row.amount / 100).toFixed(2), (row.tax / 100).toFixed(2)]);
            }
            rows.push(['الإجمالي', '', '', report.totals.count, (report.totals.collected / 100).toFixed(2), (report.totals.tax / 100).toFixed(2)]);
            rows.push(['التكاليف', '', '', '', (report.totals.costs / 100).toFixed(2), '']);
            rows.push(['الصافي', '', '', '', (report.totals.net / 100).toFixed(2), '']);
            exportCsv(`fees-report-${dayKey(new Date())}.csv`, rows);
        }
    }
};

function renderDefinitions(ctx, { fees }) {
    const state = ctx.state;
    const builtinService = Number(ctx.settings.serviceChargePct) || 0;
    const zones = state.zones || [];
    const canManage = ctx.app.can('fees.manage');
    return `<div class="stack">
        <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>الرسوم الحالية المدمجة</b><p>رسم الخدمة (${num(builtinService, 2)}%) ورسم التوصيل حسب المنطقة يبقيان ضمن مسارهما الحالي، ويظهران داخل تقرير الرسوم كلقطة فاتورة. لا تُضاف تعريفات مكررة لهما.</p></div></div>
        ${table({
            columns: [
                { label: 'الرسم', render: f => `<div class="cell-main mono">${esc(f.code)}</div><span class="cell-sub">${esc(f.name)}</span>` },
                { label: 'النوع', render: f => badge(FEE_KINDS[f.kind] || f.kind, f.kind === 'collected' ? 'ok' : 'warn') },
                { label: 'الطريقة', render: f => `${esc(FEE_METHODS[f.method] || f.method)}<span class="cell-sub">${feeValueText(ctx, f)}</span>` },
                { label: 'الحساب', render: f => `${esc(f.account)}<span class="cell-sub">${esc(accountName(state, f.account))}</span>` },
                { label: 'النطاق', render: f => `${f.branches?.length ? `${f.branches.length} فرع` : 'كل الفروع'} • ${f.channels?.length ? f.channels.map(c => CHANNELS[c] || c).join('، ') : 'كل القنوات'}` },
                { label: 'الصلاحية', render: f => `${f.startDate ? formatDate(f.startDate) : 'دائم'}${f.endDate ? ` → ${formatDate(f.endDate)}` : ''}` },
                { label: 'الحالة', render: f => badge(f.active === false ? 'موقوف' : 'مفعّل', f.active === false ? 'default' : 'ok') },
                { label: 'إجراء', render: f => canManage ? `<button class="btn sm ghost" data-act="fee-edit" data-id="${f.id}">تعديل</button> <button class="btn sm ${f.active === false ? 'primary' : 'ghost'}" data-act="fee-toggle" data-id="${f.id}">${f.active === false ? 'تفعيل' : 'إيقاف'}</button>` : '—' }
            ],
            rows: fees,
            emptyText: 'لا توجد رسوم إضافية معرّفة — الخدمة والتوصيل الحاليان يعملان كما هما'
        })}
        <div class="grid grid-3">
            <div class="insight"><b>خدمة الطاولات</b><p>${num(builtinService, 2)}% — تُدار من إعدادات التشغيل</p></div>
            <div class="insight"><b>مناطق التوصيل</b><p>${zones.length ? zones.map(z => `${esc(z.name)} ${ctx.fmt(z.fee || 0)}`).join(' • ') : 'لا مناطق معرّفة'}</p></div>
            <div class="insight"><b>منع الازدواج</b><p>كود الرسم فريد، والرسوم المدمجة لا تُرحّل مرتين في القيد.</p></div>
        </div>
    </div>`;
}

function renderReport(ctx, { report, channel }) {
    const rows = report.rows.map(row => ({ ...row }));
    return `<div class="stack">
        <div class="row between" style="flex-wrap:wrap;gap:8px">
            <div class="row" style="gap:8px">
                <select data-filter="channelFilter" class="input sm">
                    <option value="all" ${channel === 'all' ? 'selected' : ''}>كل القنوات</option>
                    ${Object.entries(CHANNELS).map(([id, label]) => `<option value="${id}" ${channel === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}
                </select>
                <span class="badge info">${esc(ctx.period.label)}</span>
            </div>
            <span class="notice">الإيراد لا يُحتسب مرتين: التقرير يقرأ لقطات الفواتير فقط، والقيود هي المرجع.</span>
        </div>
        <div class="grid grid-3">
            ${kpiCard({ label: 'محصّل', value: ctx.fmt(report.totals.collected), icon: 'arrow-up', tone: 'ok' })}
            ${kpiCard({ label: 'تكاليف', value: ctx.fmt(report.totals.costs), icon: 'arrow-down', tone: 'warn' })}
            ${kpiCard({ label: 'صافي', value: ctx.fmt(report.totals.net), icon: 'scale-balanced', tone: 'info' })}
        </div>
        ${table({
            columns: [
                { label: 'الكود', render: r => `<span class="mono">${esc(r.code)}</span>` },
                { label: 'الاسم', render: r => esc(r.name) },
                { label: 'النوع', render: r => badge(FEE_KINDS[r.kind] || r.kind, r.kind === 'collected' ? 'ok' : 'warn') },
                { label: 'عدد الفواتير', render: r => num(r.count) },
                { label: 'المبلغ', render: r => `<b class="mono">${ctx.fmt(r.amount)}</b>` },
                { label: 'الضريبة', render: r => `<span class="mono">${ctx.fmt(r.tax)}</span>` }
            ],
            rows,
            emptyText: 'لا توجد رسوم على فواتير هذه الفترة'
        })}
        <div class="grid grid-2">
            ${table({
                columns: [
                    { label: 'الفرع', render: r => esc(r.branchId) },
                    { label: 'محصّل', render: r => ctx.fmt(r.collected) },
                    { label: 'تكاليف', render: r => ctx.fmt(r.costs) }
                ],
                rows: report.branches,
                emptyText: 'لا توزيع فروع'
            })}
            ${table({
                columns: [
                    { label: 'القناة', render: r => esc(CHANNELS[r.channel] || r.channel) },
                    { label: 'محصّل', render: r => ctx.fmt(r.collected) },
                    { label: 'تكاليف', render: r => ctx.fmt(r.costs) }
                ],
                rows: report.channels,
                emptyText: 'لا توزيع قنوات'
            })}
        </div>
        ${report.waived.length ? table({
            columns: [
                { label: 'الفاتورة', render: w => `<span class="mono">${esc(w.saleNumber || '')}</span>` },
                { label: 'الرسم', render: w => esc(w.name || w.code) },
                { label: 'السبب', render: w => esc(w.reason || '') },
                { label: 'التاريخ', render: w => w.at ? formatDate(w.at) : '—' }
            ],
            rows: report.waived,
            emptyText: ''
        }) : `<div class="notice">لا إعفاءات مسجلة في هذه الفترة.</div>`}
    </div>`;
}
