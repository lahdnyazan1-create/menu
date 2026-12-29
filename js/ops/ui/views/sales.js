// ============================================================
//  سجل المبيعات — فواتير، استرداد، طباعة، تصدير
// ============================================================
import { kpiCard, panel, table, badge, button, esc, num, tabs } from '../components.js';
import { bindActs, downloadCsv } from '../dom.js';
import { openCollect } from '../collect.js';
import { receiptHtml } from '../receipt.js';
import { whatsAppButton } from '../whatsapp.js';
import { formatDate, formatTime } from '../../core/dates.js';
import { sum } from '../../core/money.js';

const CHANNEL_LABELS = { dine_in: 'صالة', takeaway: 'سفري', delivery: 'توصيل', online: 'أونلاين' };
const STATUS_MAP = {
    paid: { label: 'مدفوعة', tone: 'ok' },
    open: { label: 'مفتوحة', tone: 'warn' },
    refunded: { label: 'مستردة', tone: 'danger' },
    partial_refund: { label: 'استرداد جزئي', tone: 'warn' },
    void: { label: 'ملغاة', tone: 'danger' }
};
const METHOD_LABELS = { cash: 'نقداً', card: 'بطاقة', wallet: 'محفظة', credit: 'آجل', online: 'أونلاين' };

function salesInPeriod(state, { from, to, branchId }) {
    return (state.sales || []).filter(s => {
        if (s.status === 'void') return false;
        if (branchId !== 'all' && s.branchId !== branchId) return false;
        const at = new Date(s.createdAt);
        return at >= from && at <= to;
    });
}

export default {
    title: 'المبيعات والفواتير',
    subtitle: 'كل فاتورة مرتبطة بمخزونها وقيدها المحاسبي — مع استرداد كامل أو جزئي',
    needsPeriod: true,

    render(ctx) {
        const state = ctx.state;
        const branchId = ctx.branchId;
        const all = salesInPeriod(state, { from: ctx.period.from, to: ctx.period.to, branchId });
        const sorted = [...all].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        // الذمم القائمة تُعرض بكل الفترات: فاتورة آجلة قديمة لا يجوز أن تختفي
        // من شاشة التحصيل لمجرد أن الفترة المختارة حديثة.
        const dueSales = [...(state.sales || [])]
            .filter(s => s.status !== 'void' && s.due > 0)
            .filter(s => branchId === 'all' || s.branchId === branchId)
            .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        const activeTab = ctx.vs.tab || 'all';
        const filtered = activeTab === 'all' ? sorted
            : activeTab === 'refunded' ? sorted.filter(s => s.status === 'refunded' || s.status === 'partial_refund')
            : activeTab === 'open' ? dueSales
            : sorted.filter(s => s.channel === activeTab);

        const revenue = sum(all.map(s => s.total));
        const refunds = sum(all.map(s => s.refund?.amount || 0));
        const openDue = sum(dueSales.map(s => s.due || 0));

        ctx.vs.pageActions = [
            button({ label: 'بيع جديد', act: 'goto-pos', tone: 'primary', icon: 'cash-register' }),
            button({ label: 'تصدير CSV', act: 'export', tone: 'ghost', icon: 'file-csv' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: `مبيعات ${ctx.period.label}`, value: ctx.fmt(revenue), icon: 'receipt', hint: `${num(all.length)} فاتورة` })}
            ${kpiCard({ label: 'متوسط الفاتورة', value: ctx.fmt(all.length ? Math.round(revenue / all.length) : 0), icon: 'calculator', tone: 'info', hint: 'صافي الإيراد لكل فاتورة' })}
            ${kpiCard({ label: 'ذمم آجلة قائمة', value: ctx.fmt(openDue), icon: 'clock', tone: openDue ? 'warn' : 'default', hint: `${num(dueSales.length)} فاتورة بكل الفترات — اضغط «آجلة» للتحصيل` })}
            ${kpiCard({ label: 'مرتجع/مسترد', value: ctx.fmt(refunds), icon: 'rotate-left', tone: refunds ? 'danger' : 'default', hint: 'معكوس محاسبياً ومخزونياً' })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'الفواتير',
            subtitle: 'الإيصال، تحصيل الآجل، أو استرداد — كل إجراء يمر بمحرك التشغيل نفسه',
            actions: `<div class="search-box" style="min-width:220px">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="رقم الفاتورة أو العميل…" data-filter-scope="#salesTable">
            </div>`,
            body: tabs({
                items: [
                    { id: 'all', label: 'الكل', count: sorted.length },
                    { id: 'dine_in', label: 'صالة', count: sorted.filter(s => s.channel === 'dine_in').length },
                    { id: 'takeaway', label: 'سفري', count: sorted.filter(s => s.channel === 'takeaway').length },
                    { id: 'delivery', label: 'توصيل', count: sorted.filter(s => s.channel === 'delivery').length },
                    { id: 'open', label: 'آجلة', count: dueSales.length },
                    { id: 'refunded', label: 'مستردة', count: sorted.filter(s => s.status === 'refunded' || s.status === 'partial_refund').length }
                ],
                active: activeTab,
                act: 'tab'
            }) + `<div id="salesTable">${table({
                columns: [
                    { label: 'الفاتورة', render: s => `<div class="cell-main">${esc(s.number)}</div><span class="cell-sub">${formatTime(s.createdAt)} • ${esc(CHANNEL_LABELS[s.channel] || s.channel)}</span>` },
                    { label: 'التاريخ', render: s => `<span class="small">${formatDate(s.createdAt)}</span>` },
                    { label: 'العميل', render: s => `${esc(s.customerName || 'عميل نقدي')}${s.customerPhone ? `<span class="cell-sub">${esc(s.customerPhone)}</span>` : ''}` },
                    { label: 'الأصناف', align: 'center', render: s => num((s.items || []).reduce((a, i) => a + i.qty, 0)) },
                    { label: 'الدفع', render: s => (s.payments || []).map(p => `<span class="badge">${esc(METHOD_LABELS[p.method] || p.method)}</span>`).join(' ') || '—' },
                    { label: 'الإجمالي', align: 'num', render: s => `<b>${ctx.fmt(s.total)}</b>` },
                    { label: 'المتبقي', align: 'num', render: s => s.due > 0
                        ? `<span class="text-danger">${ctx.fmt(s.due)}</span>${s.dueDate ? `<span class="cell-sub">استحقاق ${formatDate(s.dueDate)}</span>` : ''}`
                        : '<span class="muted">—</span>' },
                    { label: 'الحالة', align: 'center', render: s => badge(STATUS_MAP[s.status]?.label || s.status, STATUS_MAP[s.status]?.tone || 'default') },
                    { label: '', align: 'left', render: s => `<div class="actions">
                        <button class="icon-btn ghost" data-act="detail" data-id="${s.id}" title="تفاصيل الطلب وسجل التغييرات"><i class="fa-solid fa-eye"></i></button>
                        ${s.due > 0 ? `<button class="icon-btn ghost" data-act="collect" data-id="${s.id}" title="تحصيل المتبقي"><i class="fa-solid fa-hand-holding-dollar"></i></button>` : ''}
                        <button class="icon-btn ghost" data-act="receipt" data-id="${s.id}" title="إيصال"><i class="fa-solid fa-receipt"></i></button>
                        <button class="icon-btn ghost" data-act="refund" data-id="${s.id}" title="استرداد/إلغاء"><i class="fa-solid fa-rotate-left"></i></button>
                    </div>` }
                ],
                rows: filtered.slice(0, 150),
                emptyText: 'لا فواتير في هذه الفترة',
                rowAttrs: s => `data-filter-item data-filter-text="${esc(s.number)} ${esc(s.customerName || '')} ${esc(s.customerPhone || '')}"`
            })}
            <div class="row between mt-16"><span class="notice">${filtered.length > 150 ? `يُعرض 150 من ${num(filtered.length)} — التصدير يشمل فواتير الفترة` : `${num(filtered.length)} فاتورة`}</span>
            <span class="notice">إجمالي المعروض ${ctx.fmt(sum(filtered.slice(0, 150).map(s => s.total)))}</span></div>
            <div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>`
        })}`;
    },

    mount(ctx, root) {
        bindActs(root, {
            tab: el => {
                ctx.vs.tab = el.dataset.tab;
                ctx.app.rerender();
            },
            'goto-pos': () => { location.hash = '#/pos'; },
            export: () => {
                const rows = [['رقم الفاتورة', 'التاريخ', 'الفرع', 'القناة', 'العميل', 'الإجمالي', 'المدفوع', 'المتبقي', 'الضريبة', 'التكلفة', 'الحالة']];
                const state = ctx.state;
                // التصدير يحترم الفترة والفرع المعروضين، لا كل تاريخ المطعم.
                const periodSales = salesInPeriod(state, { from: ctx.period.from, to: ctx.period.to, branchId: ctx.branchId });
                for (const s of periodSales) {
                    const branch = state.branches.find(b => b.id === s.branchId);
                    rows.push([s.number, s.createdAt, branch?.name || s.branchId, CHANNEL_LABELS[s.channel] || s.channel, s.customerName || '', (s.total / 100).toFixed(2), ((s.paid || 0) / 100).toFixed(2), ((s.due || 0) / 100).toFixed(2), (s.taxTotal / 100).toFixed(2), ((s.costTotal || 0) / 100).toFixed(2), STATUS_MAP[s.status]?.label || s.status]);
                }
                downloadCsv(`sales-${new Date().toISOString().slice(0, 10)}.csv`, rows);
                ctx.app.toast(`تم تصدير ${periodSales.length} فاتورة ضمن ${ctx.period.label}`, 'ok');
            },
            receipt: el => {
                const sale = ctx.state.sales.find(s => s.id === el.dataset.id);
                if (!sale) return;
                const branch = ctx.state.branches.find(b => b.id === sale.branchId);
                const html = receiptHtml(ctx, sale, null, sale.payments, branch);
                ctx.app.openModal({
                    title: `إيصال ${sale.number}`,
                    body: html,
                    footer: `<button class="btn ghost" data-act="print-modal"><i class="fa-solid fa-print"></i> طباعة</button>
                             ${whatsAppButton(ctx, sale)}
                             <button class="btn primary" data-act="close-modal">إغلاق</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, { 'print-modal': () => ctx.app.printReceipt(html) });
                    }
                });
            },
            collect: el => {
                const sale = ctx.state.sales.find(s => s.id === el.dataset.id);
                if (sale) openCollect(ctx, sale);
            },
            refund: el => {
                const sale = ctx.state.sales.find(s => s.id === el.dataset.id);
                if (sale) openRefund(ctx, sale);
            },
            detail: el => {
                const sale = ctx.state.sales.find(s => s.id === el.dataset.id);
                if (sale) openSaleDetail(ctx, sale);
            }
        });
    }
};

function refundedSoFar(sale) {
    return Number(sale.refundedTotal)
        || (sale.refunds || []).reduce((total, refund) => total + (Number(refund.amount) || 0), 0);
}

function suggestedRefundAccount(sale) {
    const lastCollection = (sale.collections || []).slice(-1)[0];
    const lastPayment = (sale.payments || []).filter(payment => payment.method !== 'credit').slice(-1)[0];
    const deliveryCash = sale.channel === 'delivery' && (sale.payments || []).some(payment => payment.method === 'cash');
    return lastCollection?.paymentAccount
        || (deliveryCash ? '1030'
            : lastPayment?.method === 'cash' ? '1000'
                : lastPayment?.method === 'wallet' ? '1020'
                    : lastPayment?.method === 'card' ? '1010' : '1000');
}

function openRefund(ctx, sale, { cancel = false } = {}) {
    const refunded = refundedSoFar(sale);
    const remaining = Math.max(0, (Number(sale.total) || 0) - refunded);
    if (remaining <= 0) return ctx.app.toast('الفاتورة مستردة بالكامل', 'info');
    const account = suggestedRefundAccount(sale);
    const isCancel = cancel === true;
    ctx.app.openModal({
        title: isCancel ? `إلغاء ${sale.number}` : `استرداد ${sale.number}`,
        body: `<div class="stack">
            <dl class="kv">
                <div><dt>إجمالي الفاتورة</dt><dd>${ctx.fmt(sale.total)}</dd></div>
                <div><dt>المسترد سابقاً</dt><dd>${ctx.fmt(refunded)}</dd></div>
                <div><dt>المتاح للاسترداد</dt><dd>${ctx.fmt(remaining)}</dd></div>
            </dl>
            ${isCancel ? `<input type="hidden" name="amount" value="${(remaining / 100).toFixed(2)}">` : `<label class="field"><span class="field-label">المبلغ المسترد</span>
                <input name="amount" type="number" min="0" step="0.01" value="${(remaining / 100).toFixed(2)}"></label>`}
            <label class="field"><span class="field-label">وسيلة رد الجزء المدفوع</span>
                <select name="refundAccount">
                    <option value="1000"${account === '1000' ? ' selected' : ''}>نقداً — الصندوق</option>
                    <option value="1010"${account === '1010' ? ' selected' : ''}>بنك / بطاقة</option>
                    <option value="1020"${account === '1020' ? ' selected' : ''}>محفظة إلكترونية</option>
                    ${sale.channel === 'delivery' ? `<option value="1030"${account === '1030' ? ' selected' : ''}>عهدة السائق — نقد التوصيل</option>` : ''}
                </select></label>
            <label class="field"><span class="field-label">${isCancel ? 'سبب الإلغاء' : 'سبب الاسترداد'}</span>
                ${isCancel
                    ? '<input name="reason" required placeholder="سبب إلغاء الطلب — يُحفظ في سجل التدقيق" minlength="3">'
                    : `<select name="reason">
                        <option>طلب العميل</option>
                        <option>خطأ في التحضير</option>
                        <option>تأخر التوصيل</option>
                        <option>فاتورة مكررة</option>
                        <option>أخرى</option>
                    </select>`}</label>
            <div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text">
                <b>عملية غير قابلة للتراجع</b><p>${isCancel
                    ? 'الإلغاء يُنفّذ كاسترداد كامل للمتبقي: يُعكس القيد المحاسبي، ويُعاد المخزون، وتُلغى الذمم، وتُخصم نقاط الولاء. لا تُحذف الفاتورة من السجل.'
                    : 'سيُعكس القيد المحاسبي، ويُعاد المخزون، وتُخصم نقاط الولاء المكتسبة. أي مبلغ مستحق على الفاتورة يُلغى من الذمم أولاً، ثم يُرد الجزء المدفوع فعلاً بالوسيلة المختارة.'}</p>
            </div></div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">${isCancel ? 'تأكيد إلغاء الطلب' : 'تنفيذ الاسترداد'}</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                confirm: async () => {
                    const amountValue = modalRoot.querySelector('[name=amount]')?.value;
                    const amount = isCancel ? remaining : Math.round((Number(amountValue) || 0) * 100);
                    const reason = String(modalRoot.querySelector('[name=reason]').value || '').trim();
                    const refundAccount = modalRoot.querySelector('[name=refundAccount]').value;
                    if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                    if (amount > remaining) return ctx.app.toast('المبلغ يتجاوز المتبقي القابل للاسترداد', 'warn');
                    if (isCancel && reason.length < 3) return ctx.app.toast('اكتب سبب الإلغاء (3 أحرف على الأقل)', 'warn');
                    const result = await ctx.actions.refundSale(
                        sale.id,
                        amount,
                        isCancel ? `إلغاء الطلب: ${reason}` : reason,
                        refundAccount
                    );
                    if (result) {
                        ctx.app.closeModal();
                        ctx.app.rerender();
                    }
                }
            });
        }
    });
}

function orderStates(ctx, sale) {
    const total = Math.max(0, Number(sale.total) || 0);
    const paid = Math.max(0, Number(sale.paid) || 0);
    const due = Math.max(0, Number(sale.due) || 0);
    const refunded = refundedSoFar(sale);
    const payment = sale.status === 'refunded' ? { label: 'مستردة', tone: 'danger' }
        : due <= 0 && paid >= total ? { label: 'مدفوعة', tone: 'ok' }
            : paid > 0 ? { label: 'مدفوعة جزئياً', tone: 'warn' }
                : { label: 'غير مدفوعة', tone: 'danger' };
    const invoice = ['void', 'refunded'].includes(sale.status)
        ? { label: STATUS_MAP[sale.status]?.label || sale.status, tone: 'danger' }
        : refunded > 0 ? { label: 'استرداد جزئي', tone: 'warn' }
            : { label: 'صادرة', tone: 'ok' };
    const delivery = (ctx.state.deliveries || []).find(entry => entry.id === sale.deliveryId);
    const fulfilment = delivery
        ? { label: { pending: 'بانتظار الإسناد', assigned: 'مُسند', picked_up: 'استُلم', on_the_way: 'في الطريق', delivered: 'سُلّم', failed: 'فشل', cancelled: 'ملغى' }[delivery.status] || delivery.status, tone: delivery.status === 'delivered' ? 'ok' : delivery.status === 'failed' || delivery.status === 'cancelled' ? 'danger' : 'warn' }
        : { label: CHANNEL_LABELS[sale.channel] || sale.channel || '—', tone: 'default' };
    return { payment, invoice, fulfilment, delivery };
}

function openSaleDetail(ctx, sale) {
    const state = ctx.state;
    const branch = (state.branches || []).find(entry => entry.id === sale.branchId);
    const status = orderStates(ctx, sale);
    const refunded = refundedSoFar(sale);
    const remaining = Math.max(0, (Number(sale.total) || 0) - refunded);
    const journals = (state.journals || []).filter(journal => journal.refId === sale.id);
    const logs = (state.auditLog || []).filter(log => log.entity === 'sale' && log.entityId === sale.id && log.action !== 'sale');
    const timeline = [
        { at: sale.createdAt, label: 'إنشاء الفاتورة', detail: `${sale.number} • ${ctx.fmt(sale.total)}`, icon: 'receipt' },
        ...(sale.collections || []).map(entry => ({ at: entry.at, label: 'تحصيل ذمة', detail: `${ctx.fmt(entry.amount)} • ${entry.memo || ''}`, icon: 'hand-holding-dollar' })),
        ...(sale.refunds || []).map(entry => ({ at: entry.at, label: 'استرداد', detail: `${ctx.fmt(entry.amount)} • ${entry.reason || ''}`, icon: 'rotate-left' })),
        ...logs.map(log => ({ at: log.at, label: log.action === 'sale' ? 'ترحيل الفاتورة' : log.action === 'refund' ? 'ترحيل الاسترداد' : log.action, detail: log.detail || '', icon: 'clock-rotate-left' }))
    ].filter(entry => entry.at).sort((a, b) => new Date(b.at) - new Date(a.at));

    ctx.app.openModal({
        title: `تفاصيل الطلب ${sale.number}`,
        size: 'wide',
        body: `<div class="stack">
            <div class="row" style="gap:8px;flex-wrap:wrap">
                <span class="badge ${status.invoice.tone}">الفاتورة: ${esc(status.invoice.label)}</span>
                <span class="badge ${status.payment.tone}">الدفع: ${esc(status.payment.label)}</span>
                <span class="badge ${status.fulfilment.tone}">${status.delivery ? 'التوصيل' : 'التنفيذ'}: ${esc(status.fulfilment.label)}</span>
                <span class="badge">${formatDate(sale.createdAt)} • ${formatTime(sale.createdAt)}</span>
                <span class="badge">${esc(branch?.name || sale.branchId || '—')}</span>
            </div>
            <dl class="kv">
                <div><dt>العميل</dt><dd>${esc(sale.customerName || 'عميل نقدي')}${sale.customerPhone ? ` • ${esc(sale.customerPhone)}` : ''}</dd></div>
                <div><dt>القناة</dt><dd>${esc(CHANNEL_LABELS[sale.channel] || sale.channel || '—')}${sale.table ? ` • طاولة ${esc(sale.table)}` : ''}${sale.guestCount ? ` • ${num(sale.guestCount)} ضيوف` : ''}</dd></div>
                ${sale.tableSessionId ? `<div><dt>جلسة الصالة</dt><dd class="mono">${esc(sale.tableSessionId)}</dd></div>` : ''}
                <div><dt>الإجمالي / المدفوع / المتبقي</dt><dd>${ctx.fmt(sale.total)} • ${ctx.fmt(sale.paid || 0)} • ${ctx.fmt(sale.due || 0)}</dd></div>
                ${sale.deliveryId ? `<div><dt>رقم التوصيل</dt><dd class="mono">${esc(sale.deliveryId)}</dd></div>` : ''}
            </dl>
            <div class="table-wrap"><table class="tbl">
                <thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
                <tbody>${(sale.items || []).map(item => `<tr>
                    <td>${esc(item.name)}${item.note ? `<span class="cell-sub">${esc(item.note)}</span>` : ''}</td>
                    <td class="center">${num(item.qty)}</td>
                    <td class="num">${ctx.fmt(item.unitPrice)}</td>
                    <td class="num"><b>${ctx.fmt(item.total)}</b></td>
                </tr>`).join('') || '<tr><td colspan="4" class="muted">لا أصناف</td></tr>'}</tbody>
            </table></div>
            <div class="grid grid-2">
                <div class="panel"><div class="panel-body">
                    <b style="font-size:0.82rem">الدفعات والتحصيلات</b>
                    <div class="stack" style="gap:5px;margin-top:8px">
                        ${(sale.payments || []).map(payment => `<div class="seg-metric"><span>${esc(METHOD_LABELS[payment.method] || payment.method)}</span><b class="mono">${ctx.fmt(payment.amount)}</b></div>`).join('') || '<span class="notice">لا دفعات نقدية (آجل).</span>'}
                        ${(sale.collections || []).map(entry => `<div class="seg-metric"><span>تحصيل • ${esc(entry.date || '')}</span><b class="mono">${ctx.fmt(entry.amount)}</b></div>`).join('')}
                        ${(sale.refunds || []).length ? `<div class="notice">المسترد: ${ctx.fmt(refunded)}</div>` : ''}
                    </div>
                </div></div>
                <div class="panel"><div class="panel-body">
                    <b style="font-size:0.82rem">القيد المحاسبي</b>
                    <div class="stack" style="gap:5px;margin-top:8px">
                        ${journals.length ? journals.map(journal => `<div class="seg-metric"><span class="mono">${esc(journal.id)}</span><b>${ctx.fmt((journal.lines || []).reduce((total, line) => total + (Number(line.debit) || 0), 0))}</b></div>`).join('') : '<span class="notice">لا قيد مرحّل — راجع المحاسبة.</span>'}
                    </div>
                </div></div>
            </div>
            <div>
                <b style="font-size:0.82rem">سجل التغييرات</b>
                <div class="stack" style="gap:5px;margin-top:8px">
                    ${timeline.length ? timeline.map(entry => `<div class="seg-metric">
                        <div><b>${esc(entry.label)}</b><br><span>${esc(entry.detail)}</span></div>
                        <span class="small muted">${formatDate(entry.at)} ${formatTime(entry.at)}</span>
                    </div>`).join('') : '<span class="notice">لا سجل بعد.</span>'}
                </div>
            </div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>
            <button class="btn ghost" data-act="print"><i class="fa-solid fa-print"></i> إعادة طباعة</button>
            ${whatsAppButton(ctx, sale)}
            ${sale.due > 0 ? '<button class="btn ghost" data-act="collect"><i class="fa-solid fa-hand-holding-dollar"></i> تحصيل</button>' : ''}
            ${remaining > 0 && !['void'].includes(sale.status) ? '<button class="btn ghost" data-act="refund"><i class="fa-solid fa-rotate-left"></i> استرداد</button>' : ''}
            ${sale.status !== 'void' && remaining > 0 ? '<button class="btn danger" data-act="cancel"><i class="fa-solid fa-ban"></i> إلغاء الطلب</button>' : ''}`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                print: () => {
                    const html = receiptHtml(ctx, sale, null, sale.payments, branch);
                    ctx.app.printReceipt(html);
                },
                collect: () => { ctx.app.closeModal(); openCollect(ctx, sale); },
                refund: () => { ctx.app.closeModal(); openRefund(ctx, sale); },
                cancel: () => { ctx.app.closeModal(); openRefund(ctx, sale, { cancel: true }); }
            });
        }
    });
}
