// ============================================================
//  الملف المالي للموظفين — سلف، تسويات، كشف حساب، صلاحيات وتدقيق
// ============================================================
import {
    ADVANCE_STATUS, SETTLEMENT_METHODS, advanceOutstanding, advanceSettledAmount,
    advancePendingAmount, employeeAdvanceSummary, employeeStatement
} from '../../domain/employee-advances.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, emptyState, avatar, exportCsv } from '../components.js';
import { bindActs } from '../dom.js';
import { formatDate, dayKey } from '../../core/dates.js';
import { previewPayroll } from '../../domain/payroll.js';

const ROLE_LABELS = {
    owner: 'مالك', manager: 'مدير', accountant: 'محاسب', cashier: 'كاشير',
    inventory: 'أمين مخزن', kitchen: 'مطبخ', driver: 'سائق', waiter: 'نادل'
};
const ACCOUNT_LABELS = { '1000': 'النقدية', '1010': 'البنك', '1020': 'المحفظة' };
const STATUS_OPTIONS = [
    ['all', 'الكل'], ['draft', 'مسودة'], ['approved', 'معتمدة'], ['paid', 'مصروفة'],
    ['partially_settled', 'مسددة جزئياً'], ['settled', 'مسددة بالكامل'], ['cancelled', 'ملغاة']
];

function minorFromInput(value) {
    return Math.round((Number(value) || 0) * 100);
}

function moneyInput(minor) {
    return (Math.max(0, Number(minor) || 0) / 100).toFixed(2);
}

function inPeriod(advance, period) {
    const date = new Date(advance.paidAt || advance.date || advance.createdAt || 0);
    return (!period?.from || date >= period.from) && (!period?.to || date <= period.to);
}

export default {
    title: 'الملف المالي للموظفين',
    subtitle: 'الرواتب، سلف الموظفين، التسويات، كشف الحساب، والقيود المحاسبية',

    render(ctx) {
        const state = ctx.state;
        const members = (state.members || []).filter(member => member.active !== false || (state.employeeAdvances || []).some(a => a.employeeId === member.id));
        const allAdvances = state.employeeAdvances || [];
        const tab = ctx.vs.tab || 'employees';
        const statusFilter = ctx.vs.statusFilter || 'all';
        const memberFilter = ctx.vs.memberFilter || 'all';
        const periodAdvances = allAdvances.filter(a => inPeriod(a, ctx.period));
        const filtered = periodAdvances.filter(a =>
            (statusFilter === 'all' || a.status === statusFilter) &&
            (memberFilter === 'all' || a.employeeId === memberFilter)
        );
        const summary = employeeAdvanceSummary(state);
        const pendingTotal = allAdvances.reduce((total, a) => total + advancePendingAmount(a), 0);
        const canCreate = ctx.app.can('staff.advances.create');
        const canReport = ctx.app.can('staff.advances.report') || ctx.app.can('reports.export');

        const canPayroll = ctx.app.can('staff.payroll.manage');
        ctx.vs.pageActions = [
            canPayroll ? button({ label: 'تشغيل الرواتب', act: 'run-payroll', tone: 'primary', icon: 'money-check-dollar' }) : '',
            canCreate ? button({ label: 'سلفة جديدة', act: 'new-advance', tone: 'ghost', icon: 'hand-holding-dollar' }) : '',
            canReport ? button({ label: 'تصدير', act: 'export-advances', tone: 'ghost', icon: 'download' }) : '',
            canReport ? button({ label: 'طباعة كشف', act: 'print-statement', tone: 'ghost', icon: 'print' }) : ''
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'إجمالي السلف المصروفة', value: ctx.fmt(summary.totalAdvanced), icon: 'hand-holding-dollar', tone: 'info', hint: `${num(summary.paidCount)} سلفة مصروفة` })}
            ${kpiCard({ label: 'المسدد', value: ctx.fmt(summary.settled), icon: 'circle-check', tone: 'ok', hint: `${num(summary.openCount)} سلفة مفتوحة` })}
            ${kpiCard({ label: 'الرصيد المتبقي', value: ctx.fmt(summary.outstanding), icon: 'scale-balanced', tone: summary.outstanding ? 'warn' : 'default', hint: 'ذمة على الموظفين' })}
            ${kpiCard({ label: 'متأخر', value: ctx.fmt(summary.overdue), icon: 'triangle-exclamation', tone: summary.overdue ? 'danger' : 'default', hint: `${num(summary.overdueCount)} سلفة تجاوزت الاستحقاق` })}
        </div>
        ${pendingTotal ? `<div class="banner warn" style="margin-top:12px"><i class="fa-solid fa-clock"></i><div class="banner-text"><b>${ctx.fmt(pendingTotal)} تسويات رواتب معلّقة</b><p>لم تُرحّل قيودها بعد. تُستبدل تلقائياً بخصم فعلي عند ترحيل كشف رواتب الشهر، أو تُلغى إذا استُبدلت بتسوية نقدية — لا خصم وهمي.</p></div></div>` : ''}

        ${panel({
            className: 'mt-16',
            title: 'مركز سلف الموظفين',
            subtitle: `الفترة: ${ctx.period.label}`,
            body: tabs({
                items: [
                    { id: 'employees', label: 'الموظفون', count: members.length, icon: 'users' },
                    { id: 'advances', label: 'السلف', count: filtered.length, icon: 'file-invoice-dollar' },
                    { id: 'payroll', label: 'الرواتب', count: (state.payrollRuns || []).length, icon: 'money-check-dollar' },
                    { id: 'settlements', label: 'التسويات', count: allAdvances.reduce((t, a) => t + (a.settlements || []).length, 0), icon: 'money-bill-transfer' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, members, advances: filtered, allAdvances, statusFilter, memberFilter })
        })}`;
    },

    mount(ctx, root) {
        const stateOf = () => ctx.app.store.getState();
        const can = permission => ctx.app.can(permission);

        root.querySelectorAll('[data-filter]').forEach(input => {
            input.addEventListener('change', () => {
                ctx.vs[input.dataset.filter] = input.value;
                ctx.app.rerender();
            });
        });
        root.querySelectorAll('[data-act="filter-status"]').forEach(chip => {
            chip.addEventListener('click', () => {
                ctx.vs.statusFilter = chip.dataset.status;
                ctx.app.rerender();
            });
        });

        bindActs(root, {
            tab: el => { ctx.vs.tab = el.dataset.tab; ctx.app.rerender(); },
            'new-advance': () => openNewAdvance(ctx, ctx.vs.memberFilter !== 'all' ? ctx.vs.memberFilter : ''),
            'run-payroll': () => openRunPayroll(ctx),
            'pay-payroll': el => openPayPayroll(ctx, el.dataset.id),
            'payroll-month': el => { ctx.vs.payrollMonth = el.value; ctx.app.rerender(); },
            'export-advances': () => exportAdvances(ctx),
            'print-statement': () => printStatement(ctx, ctx.vs.memberFilter !== 'all' ? ctx.vs.memberFilter : null),
            'open-file': el => openEmployeeFile(ctx, el.dataset.id),
            'advance-approve': el => approve(ctx, el.dataset.id),
            'advance-pay': el => openPay(ctx, el.dataset.id),
            'advance-settle': el => openSettle(ctx, el.dataset.id),
            'advance-cancel': el => openCancel(ctx, el.dataset.id),
            'advance-edit': el => openEditAdvance(ctx, el.dataset.id),
            'advance-row-file': el => openAdvance(ctx, el.dataset.id)
        });

        function approve(ctx2, id) {
            ctx2.actions.approveStaffAdvance(id);
        }

        function openPay(ctx2, id) {
            const advance = stateOf().employeeAdvances?.find(a => a.id === id);
            if (!advance) return;
            ctx2.app.openModal({
                title: `صرف سلفة ${advance.number}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>الصرف ليس مصروفاً تشغيلياً</b><p>يُسجَّل مديناً على حساب سلف الموظفين (1120) ودائناً على حساب الدفع المختار.</p></div></div>
                    <dl class="kv">
                        <div><dt>الموظف</dt><dd>${esc(advance.employeeName)}</dd></div>
                        <div><dt>القيمة</dt><dd>${ctx2.fmt(advance.amount)}</dd></div>
                    </dl>
                    <label class="field"><span class="field-label">حساب الدفع</span>
                        <select name="paymentAccount">
                            <option value="1000">النقدية في الصندوق</option>
                            <option value="1010">البنك</option>
                            <option value="1020">المحفظة الإلكترونية</option>
                        </select></label>
                    <label class="field"><span class="field-label">تاريخ الصرف</span><input type="date" name="date" value="${dayKey(new Date())}"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="pay">صرف وترحيل القيد</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        pay: async () => {
                            const paymentAccount = modalRoot.querySelector('[name=paymentAccount]').value;
                            const date = modalRoot.querySelector('[name=date]').value;
                            ctx2.app.closeModal();
                            await ctx2.actions.payStaffAdvance(advance.id, { paymentAccount, date });
                        }
                    });
                }
            });
        }

        function openSettle(ctx2, id) {
            const advance = stateOf().employeeAdvances?.find(a => a.id === id);
            if (!advance) return;
            const remaining = advanceOutstanding(advance);
            ctx2.app.openModal({
                title: `تسوية سلفة ${advance.number}`,
                size: 'narrow',
                body: `<div class="stack">
                    <dl class="kv">
                        <div><dt>الموظف</dt><dd>${esc(advance.employeeName)}</dd></div>
                        <div><dt>المتبقي</dt><dd><b>${ctx2.fmt(remaining)}</b></dd></div>
                    </dl>
                    <label class="field"><span class="field-label">المبلغ</span><input name="amount" type="number" min="0" step="0.01" max="${moneyInput(remaining)}" value="${moneyInput(remaining)}"></label>
                    <label class="field"><span class="field-label">طريقة التسوية</span>
                        <select name="method">
                            <option value="cash">سداد نقدي</option>
                            <option value="bank">سداد بنكي</option>
                            <option value="wallet">سداد محفظة</option>
                            <option value="admin">تسوية إدارية معتمدة</option>
                            <option value="payroll">خصم راتب — معلّق بانتظار كشف الرواتب</option>
                        </select></label>
                    <label class="field"><span class="field-label">تاريخ التسوية</span><input type="date" name="date" value="${dayKey(new Date())}"></label>
                    <label class="field"><span class="field-label">ملاحظات / سبب التسوية الإدارية</span><textarea name="notes" rows="2" placeholder="مطلوب للتسوية الإدارية"></textarea></label>
                    <div class="notice">خصم الراتب لا يُنشئ قيداً ولا يخفّض الرصيد حتى يوجد محرك رواتب حقيقي؛ يُسجّل كطلب معلّق فقط.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="settle">تسجيل التسوية</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        settle: async () => {
                            const method = modalRoot.querySelector('[name=method]').value;
                            const amount = minorFromInput(modalRoot.querySelector('[name=amount]').value);
                            const date = modalRoot.querySelector('[name=date]').value;
                            const notes = modalRoot.querySelector('[name=notes]').value;
                            if (!amount) return ctx2.app.toast('قيمة التسوية مطلوبة', 'warn');
                            if (method === 'payroll' && !ctx2.app.can('staff.advances.approve')) return ctx2.app.toast('طلب خصم الراتب يحتاج اعتماداً', 'danger');
                            ctx2.app.closeModal();
                            await ctx2.actions.settleStaffAdvance(advance.id, { amount, method, date, notes });
                        }
                    });
                }
            });
        }

        function openCancel(ctx2, id) {
            const advance = stateOf().employeeAdvances?.find(a => a.id === id);
            if (!advance) return;
            ctx2.app.openModal({
                title: `إلغاء سلفة ${advance.number}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>الإلغاء لا يحذف السجل</b><p>متاح فقط للمسودة أو المعتمدة وغير المصروفة. بعد الصرف استخدم تسوية موثقة.</p></div></div>
                    <label class="field"><span class="field-label">سبب الإلغاء</span><textarea name="reason" rows="2"></textarea></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">رجوع</button><button class="btn danger" data-act="cancel">إلغاء السلفة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        cancel: async () => {
                            const reason = modalRoot.querySelector('[name=reason]').value;
                            ctx2.app.closeModal();
                            await ctx2.actions.cancelStaffAdvance(advance.id, reason);
                        }
                    });
                }
            });
        }

        function openEditAdvance(ctx2, id) {
            const advance = stateOf().employeeAdvances?.find(a => a.id === id);
            if (!advance) return;
            if (!['draft', 'approved'].includes(advance.status)) return ctx2.app.toast('لا يمكن تعديل سلفة صُرفت', 'danger');
            ctx2.app.openModal({
                title: `تعديل سلفة ${advance.number}`,
                body: `<div class="stack">
                    <div class="notice">التعديل متاح للمسودة/المعتمدة فقط ويُسجل في سجل السلفة. بعد الصرف لا تعديل — قيد تصحيح موثق.</div>
                    <div class="form-grid">
                        <label class="field"><span class="field-label">المبلغ</span><input name="amount" type="number" step="0.01" min="0.01" value="${moneyInput(advance.amount)}"></label>
                        <label class="field"><span class="field-label">تاريخ السلفة</span><input type="date" name="date" value="${advance.date}"></label>
                        <label class="field"><span class="field-label">تاريخ الاستحقاق</span><input type="date" name="dueDate" value="${advance.dueDate || ''}"></label>
                        <label class="field"><span class="field-label">السبب</span><input name="reason" value="${esc(advance.reason || '')}"></label>
                    </div>
                    <label class="field"><span class="field-label">ملاحظات</span><textarea name="notes" rows="2">${esc(advance.notes || '')}</textarea></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ التعديل</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const amount = minorFromInput(modalRoot.querySelector('[name=amount]').value);
                            const date = modalRoot.querySelector('[name=date]').value;
                            const dueDate = modalRoot.querySelector('[name=dueDate]').value || null;
                            const reason = modalRoot.querySelector('[name=reason]').value;
                            const notes = modalRoot.querySelector('[name=notes]').value;
                            if (!amount) return ctx2.app.toast('المبلغ مطلوب', 'warn');
                            ctx2.app.closeModal();
                            await ctx2.actions.updateStaffAdvance(advance.id, { amount, date, dueDate, reason, notes });
                        }
                    });
                }
            });
        }

        function openAdvance(ctx2, id) {
            const advance = stateOf().employeeAdvances?.find(a => a.id === id);
            if (advance) openEmployeeFile(ctx2, advance.employeeId);
        }

        function openNewAdvance(ctx2, memberId) {
            const members = stateOf().members || [];
            ctx2.app.openModal({
                title: 'سلفة موظف جديدة',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">الموظف</span><select name="employeeId" required>
                        <option value="">اختر الموظف</option>
                        ${members.map(m => `<option value="${m.id}" ${m.id === memberId ? 'selected' : ''}>${esc(m.name)} — ${esc(ROLE_LABELS[m.role] || m.role || '')}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">المبلغ</span><input type="number" name="amount" min="0.01" step="0.01" required></label>
                    <label class="field"><span class="field-label">تاريخ السلفة</span><input type="date" name="date" value="${dayKey(new Date())}"></label>
                    <label class="field"><span class="field-label">تاريخ الاستحقاق</span><input type="date" name="dueDate"></label>
                    <label class="field"><span class="field-label">الفرع</span><select name="branchId">
                        ${(stateOf().branches || []).map(b => `<option value="${b.id}" ${ctx2.branchId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">السبب</span><input name="reason" required placeholder="سلفة شخصية، علاج، ..."></label>
                </div>
                <label class="field mt-16"><span class="field-label">ملاحظات</span><textarea name="notes" rows="2"></textarea></label>
                <div class="notice mt-16">تُنشأ كمسودة. لا يُرحّل أي قيد قبل الاعتماد ثم الصرف، والصرف مدين على 1120 وليس مصروفاً.</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ كمسودة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const employeeId = modalRoot.querySelector('[name=employeeId]').value;
                            const amount = minorFromInput(modalRoot.querySelector('[name=amount]').value);
                            const date = modalRoot.querySelector('[name=date]').value;
                            const dueDate = modalRoot.querySelector('[name=dueDate]').value;
                            const branchId = modalRoot.querySelector('[name=branchId]').value;
                            const reason = modalRoot.querySelector('[name=reason]').value;
                            const notes = modalRoot.querySelector('[name=notes]').value;
                            if (!employeeId) return ctx2.app.toast('اختر الموظف', 'warn');
                            if (!amount) return ctx2.app.toast('المبلغ مطلوب', 'warn');
                            if (String(reason).trim().length < 2) return ctx2.app.toast('سبب السلفة مطلوب', 'warn');
                            ctx2.app.closeModal();
                            await ctx2.actions.createStaffAdvance({ employeeId, amount, date, dueDate: dueDate || null, branchId, reason, notes });
                        }
                    });
                }
            });
        }

        function openEmployeeFile(ctx2, employeeId) {
            if (!employeeId) return;
            const current = stateOf();
            const statement = employeeStatement(current, employeeId, { now: new Date() });
            const employee = statement.employee;
            if (!employee) return ctx2.app.toast('الموظف غير موجود', 'danger');
            const s = statement.summary;
            const canApprove = can('staff.advances.approve');
            const canPay = can('staff.advances.pay');
            const canSettle = can('staff.advances.settle');
            const canCancel = can('staff.advances.cancel');
            const canEdit = can('staff.advances.create');
            const rows = (s.advances || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date));
            ctx2.app.openModal({
                title: `الملف المالي — ${employee.name}`,
                size: 'wide',
                body: `<div class="stack">
                    <div class="grid grid-4">
                        ${kpiCard({ label: 'إجمالي السلف', value: ctx2.fmt(s.totalAdvanced), icon: 'hand-holding-dollar' })}
                        ${kpiCard({ label: 'المسدد', value: ctx2.fmt(s.settled), icon: 'circle-check', tone: 'ok' })}
                        ${kpiCard({ label: 'المتبقي', value: ctx2.fmt(s.outstanding), icon: 'scale-balanced', tone: s.outstanding ? 'warn' : 'default' })}
                        ${kpiCard({ label: 'معلّق رواتب', value: ctx2.fmt(s.pending), icon: 'clock', tone: s.pending ? 'info' : 'default' })}
                    </div>
                    ${table({
                        columns: [
                            { label: 'السلفة', render: a => `<div class="cell-main mono">${esc(a.number)}</div><span class="cell-sub">${esc(a.reason || '')}</span>` },
                            { label: 'التاريخ', render: a => formatDate(a.date) },
                            { label: 'القيمة', render: a => `<b class="mono">${ctx2.fmt(a.amount)}</b>` },
                            { label: 'المسدد', render: a => `<span class="mono">${ctx2.fmt(advanceSettledAmount(a))}</span>` },
                            { label: 'المتبقي', render: a => `<b class="mono">${ctx2.fmt(advanceOutstanding(a))}</b>` },
                            { label: 'الحالة', render: a => badge(ADVANCE_STATUS[a.status]?.label || a.status, ADVANCE_STATUS[a.status]?.tone || 'default') },
                            { label: 'إجراء', render: a => advanceActions(ctx2, a, { canApprove, canPay, canSettle, canCancel, canEdit }) }
                        ],
                        rows,
                        emptyText: 'لا توجد سلف لهذا الموظف'
                    })}
                    <div class="row between"><b>سجل التسويات</b><button class="btn ghost sm" data-act="print">طباعة كشف الحساب</button></div>
                    ${settlementsTable(ctx2, statementsFor(s.advances))}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        print: () => printStatement(ctx2, employeeId),
                        'advance-approve': el => ctx2.actions.approveStaffAdvance(el.dataset.id),
                        'advance-pay': el => openPay(ctx2, el.dataset.id),
                        'advance-settle': el => openSettle(ctx2, el.dataset.id),
                        'advance-cancel': el => openCancel(ctx2, el.dataset.id),
                        'advance-edit': el => openEditAdvance(ctx2, el.dataset.id)
                    });
                }
            });
        }

        function statementsFor(advances) {
            return (advances || []).flatMap(a => (a.settlements || []).map(s => ({ ...s, advanceNumber: a.number, employeeName: a.employeeName })));
        }

        function printStatement(ctx2, employeeId) {
            if (!employeeId) return ctx2.app.toast('اختر موظفاً لطباعة كشفه', 'warn');
            const st = employeeStatement(stateOf(), employeeId, { now: new Date() });
            if (!st.employee) return;
            const html = `<div style="font-family:system-ui;direction:rtl;padding:24px;max-width:800px;margin:auto">
                <h2 style="margin:0">كشف حساب سلف — ${esc(st.employee.name)}</h2>
                <p style="color:#666">${esc(stateOf().tenant?.name || '')} • ${formatDate(new Date(), { withTime: true })}</p>
                <hr>
                <table style="width:100%;border-collapse:collapse;font-size:13px">
                    <thead><tr style="background:#f3f3f3"><th style="padding:6px;border:1px solid #ddd">التاريخ</th><th style="padding:6px;border:1px solid #ddd">البيان</th><th style="padding:6px;border:1px solid #ddd">مدين</th><th style="padding:6px;border:1px solid #ddd">دائن</th><th style="padding:6px;border:1px solid #ddd">الرصيد</th></tr></thead>
                    <tbody>${st.rows.map(row => `<tr>
                        <td style="padding:6px;border:1px solid #ddd">${esc(row.date)}</td>
                        <td style="padding:6px;border:1px solid #ddd">${esc(row.label)} ${row.status === 'pending' ? '(معلّق)' : ''}</td>
                        <td style="padding:6px;border:1px solid #ddd">${row.debit ? (row.debit / 100).toFixed(2) : '—'}</td>
                        <td style="padding:6px;border:1px solid #ddd">${row.credit ? (row.credit / 100).toFixed(2) : '—'}</td>
                        <td style="padding:6px;border:1px solid #ddd">${(row.balance / 100).toFixed(2)}</td>
                    </tr>`).join('')}</tbody>
                </table>
                <p style="margin-top:12px">الرصيد المتبقي: <b>${(st.summary.outstanding / 100).toFixed(2)}</b> • معلّق رواتب: <b>${(st.summary.pending / 100).toFixed(2)}</b></p>
                <p style="color:#666;font-size:11px">هذا الكشف لا يُعد صرفاً أو إقراراً بالاستلام. القيود في دفتر اليومية هي المرجع المحاسبي.</p>
            </div>`;
            ctx2.app.printReceipt(html);
        }

        function advanceActions(ctx2, advance, rights) {
            const buttons = [];
            if (['draft', 'approved'].includes(advance.status) && rights.canEdit) buttons.push(`<button class="btn sm ghost" data-act="advance-edit" data-id="${advance.id}">تعديل</button>`);
            if (advance.status === 'draft' && rights.canApprove) buttons.push(`<button class="btn sm primary" data-act="advance-approve" data-id="${advance.id}">اعتماد</button>`);
            if (advance.status === 'approved' && rights.canPay) buttons.push(`<button class="btn sm primary" data-act="advance-pay" data-id="${advance.id}">صرف</button>`);
            if (['paid', 'partially_settled'].includes(advance.status) && rights.canSettle) buttons.push(`<button class="btn sm ghost" data-act="advance-settle" data-id="${advance.id}">تسوية</button>`);
            if (['draft', 'approved'].includes(advance.status) && rights.canCancel) buttons.push(`<button class="btn sm ghost" data-act="advance-cancel" data-id="${advance.id}">إلغاء</button>`);
            return buttons.join(' ') || '<span class="cell-sub">—</span>';
        }

        if (ctx.vs.openNewAdvance) {
            delete ctx.vs.openNewAdvance;
            setTimeout(() => {
                if (ctx.app.can('staff.advances.create')) openNewAdvance(ctx, ctx.vs.memberFilter !== 'all' ? ctx.vs.memberFilter : '');
            }, 0);
        }
    }
};

function payrollContext(ctx) {
    const state = ctx.state;
    const month = ctx.vs.payrollMonth || new Date().toISOString().slice(0, 7);
    const branchId = ctx.branchId === 'all' ? (state.branches?.[0]?.id || null) : ctx.branchId;
    let preview = null;
    try {
        preview = previewPayroll(state, { month, branchId });
    } catch (error) {
        preview = { error: error.message, month, branchId, rows: [], totals: { gross: 0, allowances: 0, advanceDeduction: 0, net: 0 } };
    }
    const runs = (state.payrollRuns || [])
        .filter(run => run.month === month && (!branchId || run.branchId === branchId))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { month, branchId, preview, runs };
}

function payrollTab(ctx) {
    const { month, branchId, preview, runs } = payrollContext(ctx);
    if (preview.error) return `<div class="banner danger"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>تعذّر حساب الكشف</b><p>${esc(preview.error)}</p></div></div>`;
    const branch = (ctx.state.branches || []).find(entry => entry.id === branchId);
    const canManage = ctx.app.can('staff.payroll.manage');
    const rows = (preview.rows || []).map(row => ({
        ...row,
        member: (ctx.state.members || []).find(member => member.id === row.memberId)
    }));
    return `<div class="stack">
        <div class="row between" style="gap:10px;flex-wrap:wrap">
            <div class="row" style="gap:8px;align-items:center">
                <label class="field" style="margin:0"><span class="field-label">شهر الكشف</span>
                    <input type="month" name="payrollMonth" value="${esc(month)}" data-act-change="payroll-month"></label>
                <span class="badge">${esc(branch?.name || 'كل الفروع')}</span>
            </div>
            ${canManage ? `<button class="btn primary" data-act="run-payroll" ${rows.length && !preview.blockedReason ? '' : 'disabled'}><i class="fa-solid fa-money-check-dollar"></i> ترحيل الكشف</button>` : ''}
        </div>
        ${preview.blockedReason ? `<div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>الشهر مرحّل</b><p>${esc(preview.blockedReason)}</p></div></div>` : ''}
        <div class="grid grid-4">
            ${kpiCard({ label: 'إجمالي الرواتب', value: ctx.fmt(preview.totals.gross), icon: 'money-check-dollar', hint: `${num(rows.length)} موظف` })}
            ${kpiCard({ label: 'البدلات', value: ctx.fmt(preview.totals.allowances), icon: 'plus', tone: 'info' })}
            ${kpiCard({ label: 'خصم السلف', value: ctx.fmt(preview.totals.advanceDeduction), icon: 'hand-holding-dollar', tone: preview.totals.advanceDeduction ? 'warn' : 'default' })}
            ${kpiCard({ label: 'الصافي المستحق', value: ctx.fmt(preview.totals.net), icon: 'wallet', tone: 'ok' })}
        </div>
        ${rows.length ? table({
            columns: [
                { label: 'الموظف', render: row => `<div class="cell-main">${esc(row.memberName)}</div><span class="cell-sub">${esc(ROLE_LABELS[row.role] || row.role || '')}</span>` },
                { label: 'الراتب', align: 'num', render: row => `<span class="mono">${ctx.fmt(row.salary)}</span>` },
                { label: 'بدلات', align: 'num', render: row => `<span class="mono">${ctx.fmt(row.allowances)}</span>` },
                { label: 'إجمالي', align: 'num', render: row => `<b class="mono">${ctx.fmt(row.gross)}</b>` },
                { label: 'سلف مستحقة', align: 'num', render: row => row.advanceOutstanding ? badge(ctx.fmt(row.advanceOutstanding), 'info') : '—' },
                { label: 'خصم الكشف', align: 'num', render: row => row.advanceDeduction ? `<span class="mono text-warn">− ${ctx.fmt(row.advanceDeduction)}</span>` : '—' },
                { label: 'الصافي', align: 'num', render: row => `<b class="mono">${ctx.fmt(row.net)}</b>` }
            ],
            rows,
            emptyText: 'لا يوجد موظفون نشطون لهم راتب شهري — أضف الراتب من الإعدادات'
        }) : emptyState('money-check-dollar', 'لا كشف لهذا الشهر', 'أضف راتباً شهرياً لعضو فريق نشط، ثم أعد المحاولة.')}
        <div class="notice">هذا محرك رواتب أساسي: يقيّد مصروف الرواتب والبدلات ويخصم السلف المستحقة ويصرف الصافي. لا يحتسب ضرائب/تأمينات — تحتاج إعداداً واعتماداً محاسبياً.</div>
        ${runs.length ? `<div class="panel"><div class="panel-head"><h3>كشوف مرحّلة</h3></div><div class="panel-body">${table({
            columns: [
                { label: 'الكشف', render: run => `<div class="cell-main mono">${esc(run.number)}</div><span class="cell-sub">${esc(run.createdBy || '')}</span>` },
                { label: 'الإجمالي', align: 'num', render: run => ctx.fmt(run.totals?.gross || 0) },
                { label: 'الصافي', align: 'num', render: run => `<b class="mono">${ctx.fmt(run.totals?.net || 0)}</b>` },
                { label: 'المدفوع', align: 'num', render: run => ctx.fmt(run.paidAmount || 0) },
                { label: 'الحالة', render: run => badge(run.status === 'paid' ? 'مصروف' : 'مرحّل', run.status === 'paid' ? 'ok' : 'info') },
                { label: 'القيد', render: run => run.journalId ? `<span class="cell-sub mono">${esc(run.journalId)}</span>` : '—' },
                { label: 'إجراء', render: run => run.status === 'posted' && canManage ? `<button class="btn sm primary" data-act="pay-payroll" data-id="${esc(run.id)}">صرف الصافي</button>` : '—' }
            ],
            rows: runs,
            emptyText: 'لا كشوف بعد'
        })}</div></div>` : ''}
    </div>`;
}

function openRunPayroll(ctx) {
    const { month, branchId, preview } = payrollContext(ctx);
    if (preview.error) return ctx.app.toast(preview.error, 'danger');
    if (preview.blockedReason) return ctx.app.toast(preview.blockedReason, 'warn');
    if (!preview.rows.length) return ctx.app.toast('لا يوجد موظفون لهم راتب شهري', 'warn');
    const idempotencyKey = globalThis.crypto?.randomUUID?.()
        || `payroll-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    ctx.app.openModal({
        title: `ترحيل رواتب ${month}`,
        body: `<div class="stack">
            <div class="notice">سيُنشأ قيد واحد: مدين رواتب وأجور ${ctx.fmt(preview.totals.gross)}، دائن سلف الموظفين ${ctx.fmt(preview.totals.advanceDeduction)}، ودائن رواتب مستحقة ${ctx.fmt(preview.totals.net)}. لا يُصرف نقداً في هذه الخطوة.</div>
            <dl class="kv">
                <div><dt>الموظفون</dt><dd>${num(preview.rows.length)}</dd></div>
                <div><dt>إجمالي الرواتب</dt><dd>${ctx.fmt(preview.totals.gross)}</dd></div>
                <div><dt>خصم السلف</dt><dd>${ctx.fmt(preview.totals.advanceDeduction)}</dd></div>
                <div><dt>الصافي المستحق</dt><dd><b>${ctx.fmt(preview.totals.net)}</b></dd></div>
            </dl>
            <div class="notice">لا يمكن التراجع بحذف القيد؛ التصحيح بقيد عكسي. التأكد من صحة الرواتب مسؤولية المستخدم.</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">ترحيل الكشف</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                confirm: async () => {
                    const result = await ctx.actions.runPayroll({ month, branchId, idempotencyKey });
                    if (!result) return;
                    ctx.app.closeModal();
                }
            });
        }
    });
}

function openPayPayroll(ctx, runId) {
    const run = (ctx.state.payrollRuns || []).find(entry => entry.id === runId);
    if (!run) return ctx.app.toast('كشف الرواتب غير موجود', 'danger');
    const remaining = Math.max(0, Number(run.remaining ?? run.totals?.net) || 0);
    if (remaining <= 0) return ctx.app.toast('لا يوجد صافٍ للصرف', 'warn');
    const idempotencyKey = globalThis.crypto?.randomUUID?.()
        || `payroll-pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    ctx.app.openModal({
        title: `صرف رواتب ${run.number}`,
        size: 'narrow',
        body: `<div class="stack">
            <dl class="kv">
                <div><dt>الصافي المستحق</dt><dd><b>${ctx.fmt(remaining)}</b></dd></div>
                <div><dt>الشهر</dt><dd>${esc(run.month)}</dd></div>
            </dl>
            <label class="field"><span class="field-label">حساب الصرف</span>
                <select name="paymentAccount">
                    <option value="1000">النقدية في الصندوق</option>
                    <option value="1010" selected>البنك</option>
                    <option value="1020">محافظ الدفع الإلكتروني</option>
                </select></label>
            <label class="field"><span class="field-label">تاريخ الصرف</span><input type="date" name="payDate" value="${new Date().toISOString().slice(0, 10)}"></label>
            <div class="notice">قيد الصرف: مدين رواتب مستحقة / دائن حساب الصرف. لا يُعاد الاعتراف بالمصروف.</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">تأكيد الصرف</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                confirm: async () => {
                    const paymentAccount = modalRoot.querySelector('[name=paymentAccount]').value;
                    const date = modalRoot.querySelector('[name=payDate]').value || null;
                    const result = await ctx.actions.payPayroll(run.id, { paymentAccount, date, idempotencyKey });
                    if (!result) return;
                    ctx.app.closeModal();
                }
            });
        }
    });
}

function renderTab(ctx, { tab, members, advances, allAdvances, statusFilter, memberFilter }) {
    if (tab === 'payroll') {
        return payrollTab(ctx);
    }

    if (tab === 'employees') {
        const rows = members.map(member => {
            const summary = employeeAdvanceSummary(ctx.state, member.id);
            return { member, summary };
        }).sort((a, b) => b.summary.outstanding - a.summary.outstanding);
        return table({
            columns: [
                { label: 'الموظف', render: row => `<div class="row" style="gap:8px">${avatar(row.member.name, { size: 32 })}<div><div class="cell-main">${esc(row.member.name)}</div><span class="cell-sub">${esc(ROLE_LABELS[row.member.role] || row.member.role || '')}</span></div></div>` },
                { label: 'السلف المفتوحة', render: row => num(row.summary.openCount) },
                { label: 'إجمالي السلف', render: row => `<span class="mono">${ctx.fmt(row.summary.totalAdvanced)}</span>` },
                { label: 'المسدد', render: row => `<span class="mono">${ctx.fmt(row.summary.settled)}</span>` },
                { label: 'المتبقي', render: row => `<b class="mono" style="color:${row.summary.outstanding ? 'var(--warn)' : 'inherit'}">${ctx.fmt(row.summary.outstanding)}</b>` },
                { label: 'متأخر', render: row => row.summary.overdue ? badge(ctx.fmt(row.summary.overdue), 'danger') : badge('لا', 'ok') },
                { label: 'إجراء', render: row => `<button class="btn sm ghost" data-act="open-file" data-id="${row.member.id}">الملف المالي</button>` }
            ],
            rows,
            emptyText: 'لا يوجد موظفون بعد — أضفهم من الإعدادات'
        });
    }

    if (tab === 'advances') {
        const statusChips = `<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">
            ${STATUS_OPTIONS.map(([id, label]) => `<button class="btn sm ${statusFilter === id ? 'primary' : 'ghost'}" data-act="filter-status" data-status="${id}">${label}</button>`).join('')}
            <select data-filter="memberFilter" class="input sm" style="max-width:220px">
                <option value="all">كل الموظفين</option>
                ${(ctx.state.members || []).map(m => `<option value="${m.id}" ${memberFilter === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
            </select>
        </div>`;
        return statusChips + table({
            columns: [
                { label: 'السلفة', render: a => `<div class="cell-main mono">${esc(a.number)}</div><span class="cell-sub">${esc(a.employeeName)}</span>` },
                { label: 'التاريخ', render: a => `${formatDate(a.date)}${a.dueDate ? `<span class="cell-sub">استحقاق ${formatDate(a.dueDate)}</span>` : ''}` },
                { label: 'القيمة', render: a => `<b class="mono">${ctx.fmt(a.amount)}</b>` },
                { label: 'المسدد', render: a => `<span class="mono">${ctx.fmt(advanceSettledAmount(a))}</span>` },
                { label: 'المتبقي', render: a => `<b class="mono">${ctx.fmt(advanceOutstanding(a))}</b>` },
                { label: 'معلّق', render: a => a.pendingAmount || advancePendingAmount(a) ? badge(ctx.fmt(advancePendingAmount(a)), 'info') : '—' },
                { label: 'الحالة', render: a => badge(ADVANCE_STATUS[a.status]?.label || a.status, ADVANCE_STATUS[a.status]?.tone || 'default') },
                { label: 'المسار', render: a => a.journalId ? `<span class="cell-sub mono">${esc(a.journalId)}${a.paymentAccount ? ` • ${esc(ACCOUNT_LABELS[a.paymentAccount] || a.paymentAccount)}` : ''}</span>` : '—' },
                { label: 'إجراء', render: a => `<button class="btn sm ghost" data-act="advance-row-file" data-id="${a.id}">تفاصيل</button>` }
            ],
            rows: advances,
            emptyText: 'لا توجد سلف مطابقة للفلاتر'
        });
    }

    const settlements = allAdvances.flatMap(advance => (advance.settlements || []).map(entry => ({ ...entry, advanceNumber: advance.number, employeeName: advance.employeeName })))
        .sort((a, b) => new Date(b.at || b.date) - new Date(a.at || a.date));
    return table({
        columns: [
            { label: 'التسوية', render: s => `<div class="cell-main mono">${esc(s.number)}</div><span class="cell-sub">${esc(s.advanceNumber)}</span>` },
            { label: 'الموظف', render: s => esc(s.employeeName || '') },
            { label: 'التاريخ', render: s => formatDate(s.date) },
            { label: 'المبلغ', render: s => `<b class="mono">${ctx.fmt(s.amount)}</b>` },
            { label: 'الطريقة', render: s => esc(s.methodLabel || SETTLEMENT_METHODS[s.method]?.label || s.method) },
            { label: 'الحالة', render: s => settlementBadge(s) },
            { label: 'القيد', render: s => s.journalId ? `<span class="cell-sub mono">${esc(s.journalId)}</span>` : '—' },
            { label: 'ملاحظات', render: s => `<span class="cell-sub">${esc(s.notes || '')}</span>` }
        ],
        rows: settlements,
        emptyText: 'لا توجد تسويات بعد'
    });
}

function settlementBadge(settlement) {
    if (settlement.status === 'pending') return badge('معلّق رواتب', 'info');
    if (settlement.status === 'cancelled') return badge('طلب ملغى', 'default');
    return badge('مرحّل', 'ok');
}

function settlementsTable(ctx, settlements) {
    return table({
        columns: [
            { label: 'التسوية', render: s => `<span class="mono">${esc(s.number)}</span>` },
            { label: 'التاريخ', render: s => formatDate(s.date) },
            { label: 'المبلغ', render: s => `<b class="mono">${ctx.fmt(s.amount)}</b>` },
            { label: 'الطريقة', render: s => esc(s.methodLabel || SETTLEMENT_METHODS[s.method]?.label || s.method) },
            { label: 'الحالة', render: s => settlementBadge(s) },
            { label: 'المنفّذ', render: s => esc(s.by || '—') }
        ],
        rows: settlements,
        emptyText: 'لا توجد تسويات'
    });
}

function exportAdvances(ctx) {
    const rows = [['رقم السلفة', 'الموظف', 'التاريخ', 'القيمة', 'المسدد', 'المتبقي', 'الحالة', 'السبب']];
    for (const advance of ctx.state.employeeAdvances || []) {
        rows.push([
            advance.number, advance.employeeName, advance.date,
            (advance.amount / 100).toFixed(2), (advanceSettledAmount(advance) / 100).toFixed(2),
            (advanceOutstanding(advance) / 100).toFixed(2),
            ADVANCE_STATUS[advance.status]?.label || advance.status, advance.reason || ''
        ]);
    }
    exportCsv(`staff-advances-${dayKey(new Date())}.csv`, rows);
}
