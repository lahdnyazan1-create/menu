// ============================================================
//  سجل المبيعات — فواتير، استرداد، طباعة، تصدير
// ============================================================
import { kpiCard, panel, table, badge, button, esc, num, tabs } from '../components.js';
import { bindActs, downloadCsv } from '../dom.js';
import { receiptHtml } from '../receipt.js';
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
                        ? `<span class="text-danger">${ctx.fmt(s.due)}</span>`
                        : '<span class="muted">—</span>' },
                    { label: 'الحالة', align: 'center', render: s => badge(STATUS_MAP[s.status]?.label || s.status, STATUS_MAP[s.status]?.tone || 'default') },
                    { label: '', align: 'left', render: s => `<div class="actions">
                        ${s.due > 0 ? `<button class="icon-btn ghost" data-act="collect" data-id="${s.id}" title="تحصيل المتبقي"><i class="fa-solid fa-hand-holding-dollar"></i></button>` : ''}
                        <button class="icon-btn ghost" data-act="receipt" data-id="${s.id}" title="إيصال"><i class="fa-solid fa-receipt"></i></button>
                        <button class="icon-btn ghost" data-act="refund" data-id="${s.id}" title="استرداد"><i class="fa-solid fa-rotate-left"></i></button>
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
                if (!sale) return;
                const refundedSoFar = Number(sale.refundedTotal) || (sale.refunds || []).reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
                const remaining = Math.max(0, (Number(sale.total) || 0) - refundedSoFar);
                const lastCollection = (sale.collections || []).slice(-1)[0];
                const lastPayment = (sale.payments || []).filter(p => p.method !== 'credit').slice(-1)[0];
                const deliveryCash = sale.channel === 'delivery'
                    && (sale.payments || []).some(p => p.method === 'cash');
                const suggestedAccount = lastCollection?.paymentAccount
                    || (deliveryCash ? '1030'
                        : lastPayment?.method === 'cash' ? '1000'
                            : lastPayment?.method === 'wallet' ? '1020'
                                : lastPayment?.method === 'card' ? '1010' : '1000');
                ctx.app.openModal({
                    title: `استرداد ${sale.number}`,
                    body: `<div class="stack">
                        <dl class="kv">
                            <div><dt>إجمالي الفاتورة</dt><dd>${ctx.fmt(sale.total)}</dd></div>
                            <div><dt>المسترد سابقاً</dt><dd>${ctx.fmt(refundedSoFar)}</dd></div>
                            <div><dt>المتاح للاسترداد</dt><dd>${ctx.fmt(remaining)}</dd></div>
                        </dl>
                        <label class="field"><span class="field-label">المبلغ المسترد</span>
                            <input name="amount" type="number" min="0" step="0.01" value="${(remaining / 100).toFixed(2)}"></label>
                        <label class="field"><span class="field-label">وسيلة رد الجزء المدفوع</span>
                            <select name="refundAccount">
                                <option value="1000"${suggestedAccount === '1000' ? ' selected' : ''}>نقداً — الصندوق</option>
                                <option value="1010"${suggestedAccount === '1010' ? ' selected' : ''}>بنك / بطاقة</option>
                                <option value="1020"${suggestedAccount === '1020' ? ' selected' : ''}>محفظة إلكترونية</option>
                                ${sale.channel === 'delivery' ? `<option value="1030"${suggestedAccount === '1030' ? ' selected' : ''}>عهدة السائق — نقد التوصيل</option>` : ''}
                            </select></label>
                        <label class="field"><span class="field-label">سبب الاسترداد</span>
                            <select name="reason">
                                <option>طلب العميل</option>
                                <option>خطأ في التحضير</option>
                                <option>تأخر التوصيل</option>
                                <option>فاتورة مكررة</option>
                                <option>أخرى</option>
                            </select></label>
                        <div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text">
                            <b>عملية غير قابلة للتراجع</b><p>سيُعكس القيد المحاسبي، ويُعاد المخزون، وتُخصم نقاط الولاء المكتسبة. أي مبلغ مستحق على الفاتورة يُلغى من الذمم أولاً، ثم يُرد الجزء المدفوع فعلاً بالوسيلة المختارة.</p>
                        </div></div>
                    </div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">تنفيذ الاسترداد</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: async () => {
                                const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                                const reason = modalRoot.querySelector('[name=reason]').value;
                                const refundAccount = modalRoot.querySelector('[name=refundAccount]').value;
                                if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                                const result = await ctx.actions.refundSale(sale.id, amount, reason, refundAccount);
                                if (result) ctx.app.closeModal();
                            }
                        });
                    }
                });
            }
        });
    }
};

function openCollect(ctx, sale) {
    const due = Math.max(0, Math.round(Number(sale.due) || 0));
    if (due <= 0) return ctx.app.toast('لا يوجد مبلغ مستحق على هذه الفاتورة', 'info');
    const today = new Date().toISOString().slice(0, 10);
    ctx.app.openModal({
        title: `تحصيل ${sale.number}`,
        size: 'narrow',
        body: `<form id="collectForm" class="form-grid">
            <label class="field"><span class="field-label">المبلغ المحصّل</span>
                <input name="amount" type="number" min="0.01" step="0.01" max="${(due / 100).toFixed(2)}" value="${(due / 100).toFixed(2)}" required></label>
            <label class="field"><span class="field-label">وسيلة التحصيل</span>
                <select name="paymentAccount">
                    <option value="1000">نقداً — الصندوق</option>
                    <option value="1010">بنك</option>
                    <option value="1020">محفظة إلكترونية</option>
                </select></label>
            <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}" required></label>
            <label class="field"><span class="field-label">ملاحظة</span><input name="memo" placeholder="رقم حوالة / ملاحظة"></label>
        </form>
        <div class="notice mt-16">المتبقي على الفاتورة: <b>${ctx.fmt(due)}</b> • سيُنشأ قيد مدين للصندوق/البنك ودائن لذمم العملاء.</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-collect">تأكيد التحصيل</button>`,
        onMount(modalRoot) {
            const form = modalRoot.querySelector('#collectForm');
            let token = globalThis.crypto?.randomUUID?.()
                || `receivable-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            form.addEventListener('input', () => {
                token = globalThis.crypto?.randomUUID?.()
                    || `receivable-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            });
            bindActs(modalRoot, {
                'confirm-collect': async () => {
                    const data = Object.fromEntries(new FormData(form).entries());
                    const amount = Math.round((Number(data.amount) || 0) * 100);
                    if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                    if (amount > due) return ctx.app.toast('المبلغ يتجاوز المتبقي على الفاتورة', 'warn');
                    const result = await ctx.actions.collectReceivable(sale.id, {
                        amount,
                        paymentAccount: data.paymentAccount,
                        date: data.date,
                        memo: data.memo || `تحصيل فاتورة ${sale.number}`,
                        idempotencyKey: token
                    });
                    if (result) ctx.app.closeModal();
                }
            });
        }
    });
}
