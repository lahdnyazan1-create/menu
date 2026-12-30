// ============================================================
//  الولاء والعملاء — نقاط، مستويات، كوبونات، شرائح، وحملات
// ============================================================
import {
    normalizeLoyalty, tierFor, nextTier, pointsValue,
    segmentCustomer, segmentCustomers, SEGMENT_LABELS, suggestedCampaign, generateCouponCode,
    loyaltyLedger
} from '../../domain/loyalty.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, emptyState, avatar, progressBar } from '../components.js';
import { bindActs, downloadCsv } from '../dom.js';
import { formatDate, relativeTime } from '../../core/dates.js';
import { sum } from '../../core/money.js';
import { customerStatement } from '../../domain/sales.js';
import { customerCreditSummary } from '../../domain/operations.js';

const TIER_TONE = { bronze: 'bronze', silver: 'silver', gold: 'gold' };
const SEGMENT_TONE = { vip: 'accent', loyal: 'ok', active: 'info', at_risk: 'warn', dormant: 'danger', new: 'default' };

export default {
    title: 'الولاء والعملاء',
    subtitle: 'نقاط ومستويات وكوبونات وحملات موجهة لشرائح العملاء',

    render(ctx) {
        const state = ctx.state;
        const settings = normalizeLoyalty(ctx.settings.loyalty);
        const customers = state.customers || [];
        const couponRows = state.coupons || [];
        const totalPoints = sum(customers.map(c => c.points || 0));
        const liability = pointsValue(totalPoints, settings);
        const avgVisits = customers.length ? (sum(customers.map(c => c.visits || 0)) / customers.length) : 0;
        const segments = segmentCustomers(customers, { settings });
        const tierCounts = customers.reduce((acc, c) => {
            const t = tierFor(c.totalSpend || 0, settings);
            acc[t.id] = (acc[t.id] || 0) + 1;
            return acc;
        }, {});
        const tab = ctx.vs.tab || 'customers';

        ctx.vs.pageActions = [
            button({ label: 'كوبون جديد', act: 'new-coupon', tone: 'primary', icon: 'ticket' }),
            button({ label: 'تصدير العملاء', act: 'export-customers', tone: 'ghost', icon: 'file-csv' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'أعضاء الولاء', value: num(customers.length), icon: 'users', hint: `${num(customers.filter(c => (c.visits || 0) > 1).length)} عميل متكرر` })}
            ${kpiCard({ label: 'نقاط قائمة', value: num(totalPoints), icon: 'star', tone: 'info', hint: `التزام مالي ${ctx.fmt(liability)}` })}
            ${kpiCard({ label: 'متوسط الزيارات', value: avgVisits.toFixed(1), icon: 'repeat', hint: 'لكل عميل منذ الانضمام' })}
            ${kpiCard({ label: 'كوبونات نشطة', value: num(couponRows.filter(c => c.active).length), icon: 'ticket', tone: 'ok', hint: `${num(sum(couponRows.map(c => c.uses || 0)))} استخدام` })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'إدارة الولاء',
            body: tabs({
                items: [
                    { id: 'customers', label: 'العملاء', count: customers.length, icon: 'users' },
                    { id: 'coupons', label: 'الكوبونات', count: couponRows.length, icon: 'ticket' },
                    { id: 'segments', label: 'الشرائح والحملات', count: Object.keys(segments).length, icon: 'bullseye' },
                    { id: 'settings', label: 'إعدادات البرنامج', icon: 'gear' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, customers, couponRows, settings, segments, tierCounts, liability })
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();

        function openCustomer(customerId) {
            const st = state();
            const customer = st.customers.find(c => c.id === customerId);
            if (!customer) return;
            const settings = normalizeLoyalty(ctx.settings.loyalty);
            const info = segmentCustomer(customer, { settings });
            const progress = nextTier(customer.totalSpend || 0, settings);
            const orders = st.sales.filter(s => s.customerId === customer.id).slice(-10).reverse();
            const customerSales = st.sales.filter(s => s.customerId === customer.id && s.status !== 'void');
            const creditSales = customerSales.filter(s => (s.payments || []).some(p => p.method === 'credit'));
            const creditTotal = creditSales.reduce((total, sale) => total + (sale.payments || []).filter(p => p.method === 'credit').reduce((sum, p) => sum + (p.amount || 0), 0), 0);
            const dueTotal = customerSales.reduce((total, sale) => total + (sale.due || 0), 0);
            ctx.app.openModal({
                title: customer.name,
                size: 'wide',
                body: `<div class="stack">
                    <div class="row between">
                        <div class="row">
                            ${avatar(customer.name, { size: 46 })}
                            <div><b style="font-size:1rem">${esc(customer.name)}</b><br><span class="notice" dir="ltr">${esc(customer.phone || '')}</span></div>
                        </div>
                        <div class="row">${badge(SEGMENT_LABELS[info.segment], SEGMENT_TONE[info.segment])}<span class="tier ${customer.tier || 'bronze'}">${esc(settings.tiers.find(t => t.id === customer.tier)?.name || 'فضي')}</span></div>
                    </div>
                    <dl class="kv">
                        <div><dt>النقاط</dt><dd>${num(customer.points)}</dd></div>
                        <div><dt>قيمتها</dt><dd>${ctx.fmt(pointsValue(customer.points, settings))}</dd></div>
                        <div><dt>إجمالي الإنفاق</dt><dd>${ctx.fmt(customer.totalSpend || 0)}</dd></div>
                        <div><dt>الزيارات</dt><dd>${num(customer.visits || 0)}</dd></div>
                        <div><dt>آخر زيارة</dt><dd>${customer.lastVisitAt ? relativeTime(customer.lastVisitAt) : '—'}</dd></div>
                        <div><dt>متوسط الفاتورة</dt><dd>${ctx.fmt(info.avgTicket)}</dd></div>
                        ${creditTotal ? `<div><dt>إجمالي الآجل</dt><dd class="text-danger">${ctx.fmt(creditTotal)}</dd></div>
                        <div><dt>المتبقي</dt><dd class="${dueTotal > 0 ? 'text-danger' : 'text-ok'}">${ctx.fmt(dueTotal)}</dd></div>` : ''}
                    </dl>
                    ${customer.email || customer.birthday ? `<div class="row small muted">
                        ${customer.email ? `<span dir="ltr">${esc(customer.email)}</span>` : ''}
                        ${customer.birthday ? `<span>• عيد الميلاد ${esc(customer.birthday)}</span>` : ''}
                    </div>` : ''}
                    ${progress.next ? `<div>${progressBar(progress.progressPct, { tone: 'accent', label: `${ctx.fmt(progress.remaining)} للوصول إلى ${progress.next.name}` })}</div>` : ''}
                    <div class="row">
                        <label class="field" style="flex:1"><span class="field-label">إضافة / خصم نقاط</span>
                            <input name="points" type="number" step="10" value="100"></label>
                        <label class="field" style="flex:1"><span class="field-label">سبب التعديل</span>
                            <input name="pointsReason" placeholder="تصحيح جرد / مكافأة…" minlength="2"></label>
                        <button class="btn primary" data-act="adjust" style="align-self:flex-end">تطبيق</button>
                    </div>
                    <div class="row between" style="margin-top:12px">
                        <h4 style="font-size:0.84rem">أحدث الطلبات</h4>
                        <button class="btn sm ghost" data-act="points-ledger"><i class="fa-solid fa-clock-rotate-left"></i> سجل النقاط</button>
                    </div>
                    ${table({
                        columns: [
                            { label: 'الفاتورة', render: s => esc(s.number) },
                            { label: 'التاريخ', render: s => formatDate(s.createdAt) },
                            { label: 'الإجمالي', align: 'num', render: s => ctx.fmt(s.total) },
                            { label: 'النقاط', align: 'center', render: s => (s.loyaltyEarned ? `+${num(s.loyaltyEarned)}` : '—') }
                        ],
                        rows: orders,
                        emptyText: 'لا طلبات مرتبطة'
                    })}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button><button class="btn ghost" data-act="statement"><i class="fa-solid fa-file-invoice-dollar"></i> كشف حساب</button><button class="btn primary" data-act="edit-customer"><i class="fa-solid fa-user-pen"></i> تعديل الملف</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        adjust: () => {
                            const points = Number(modalRoot.querySelector('[name=points]').value) || 0;
                            const reason = String(modalRoot.querySelector('[name=pointsReason]').value || '').trim();
                            if (!points) return ctx.app.toast('أدخل عدد نقاط غير صفري', 'warn');
                            if (reason.length < 2) return ctx.app.toast('اكتب سبب تعديل النقاط', 'warn');
                            ctx.actions.adjustPoints(customer.id, points, reason);
                            ctx.app.closeModal();
                        },
                        'points-ledger': () => openPointsLedger(customer),
                        statement: () => openStatement(customer),
                        'edit-customer': () => openCustomerForm(customer)
                    });
                }
            });
        }

        function openPointsLedger(customer) {
            const ledger = loyaltyLedger(state(), customer.id);
            const typeLabel = { sale: 'فاتورة', refund: 'استرداد', adjustment: 'تعديل إداري', opening: 'رصيد سابق' };
            ctx.app.openModal({
                title: `سجل نقاط — ${customer.name}`,
                body: `<div class="stack">
                    <div class="grid grid-3">
                        ${kpiCard({ label: 'الرصيد الحالي', value: num(ledger.stored), icon: 'star', tone: 'info' })}
                        ${kpiCard({ label: 'قيمة النقاط', value: ctx.fmt(pointsValue(ledger.stored, settings)), icon: 'coins', tone: 'ok' })}
                        ${kpiCard({ label: 'مجموع الحركة', value: num(ledger.computed), icon: 'clock-rotate-left', tone: ledger.mismatch ? 'warn' : 'default', hint: ledger.mismatch ? `فرق تاريخي ${num(ledger.mismatch)}` : 'مطابق للرصيد' })}
                    </div>
                    ${ledger.mismatch ? `<div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>فرق تاريخي غير مسجّل</b><p>يُعرض كسطر «رصيد سابق» ولا يُعدّل تلقائياً. التعديلات الجديدة تُسجّل بالسبب والمستخدم.</p></div></div>` : ''}
                    ${table({
                        columns: [
                            { label: 'التاريخ', render: entry => entry.at ? formatDate(entry.at) : '—' },
                            { label: 'الحركة', render: entry => badge(typeLabel[entry.type] || entry.type, entry.type === 'refund' ? 'warn' : entry.type === 'adjustment' ? 'info' : entry.type === 'opening' ? 'default' : 'ok') },
                            { label: 'المرجع', render: entry => `<b>${esc(entry.label)}</b><span class="cell-sub">${esc(entry.detail || '')}</span>` },
                            { label: 'التغيير', align: 'center', render: entry => `<b class="${entry.delta >= 0 ? 'text-ok' : 'text-danger'}">${entry.delta >= 0 ? '+' : ''}${num(entry.delta)}</b>` },
                            { label: 'الرصيد', align: 'num', render: entry => `<b>${num(entry.balance)}</b>` }
                        ],
                        rows: ledger.entries,
                        emptyText: 'لا حركة نقاط مسجلة'
                    })}
                </div>`,
                footer: '<button class="btn ghost" data-act="close-modal">إغلاق</button>'
            });
        }

        function openStatement(customer) {
            const st = state();
            const statement = customerStatement(st.sales || [], customer.id);
            const credit = customerCreditSummary(st, customer.id);
            const aging = statement.aging;
            const dueRows = statement.dueSales;
            const lineRows = statement.lines;
            const typeLabel = { invoice: 'فاتورة', payment: 'سداد', collection: 'تحصيل', credit: 'خصم رصيد', refund: 'مرتجع' };
            const typeTone = { invoice: 'info', payment: 'ok', collection: 'ok', credit: 'accent', refund: 'warn' };
            const mismatch = statement.totals.mismatch;
            ctx.app.openModal({
                title: `كشف حساب — ${customer.name}`,
                size: 'wide',
                body: `<div class="stack">
                    <div class="grid grid-4">
                        ${kpiCard({ label: 'الرصيد القائم', value: ctx.fmt(statement.totals.outstanding), icon: 'clock', tone: statement.totals.outstanding ? 'warn' : 'ok', hint: dueRows.length ? `${num(dueRows.length)} فاتورة — أقدمها ${num(statement.oldestDays)} يوم` : 'لا ذمم قائمة' })}
                        ${kpiCard({ label: 'إجمالي الفواتير', value: ctx.fmt(statement.totals.invoiced), icon: 'receipt', hint: `${num(statement.totals.invoices)} فاتورة` })}
                        ${kpiCard({ label: 'المحصّل', value: ctx.fmt(statement.totals.paidAtSale + statement.totals.collections), icon: 'hand-holding-dollar', tone: 'ok', hint: `منها ${ctx.fmt(statement.totals.collections)} تحصيل آجل` })}
                        ${kpiCard({ label: 'المرتجعات', value: ctx.fmt(statement.totals.refunds), icon: 'rotate-left', tone: statement.totals.refunds ? 'danger' : 'default', hint: `نقدي ${ctx.fmt(statement.totals.cashRefunds)} • ألغى ذمم ${ctx.fmt(statement.totals.receivableRefunds)}` })}
                    </div>
                    <div class="grid grid-4">
                        ${kpiCard({ label: 'المتأخر السداد', value: ctx.fmt(statement.totals.overdue), icon: 'triangle-exclamation', tone: statement.totals.overdue ? 'danger' : 'ok', hint: `${num(dueRows.filter(row => row.isOverdue).length)} فاتورة متأخرة` })}
                        ${kpiCard({ label: 'حد الائتمان', value: credit.limited ? ctx.fmt(credit.limit) : 'غير محدود', icon: 'shield-halved', hint: credit.limited ? `المتاح ${ctx.fmt(credit.available)}` : 'يمكن ضبطه من تعديل العميل' })}
                        ${kpiCard({ label: 'صافي التعرض', value: ctx.fmt(credit.exposure), icon: 'scale-balanced', tone: credit.overLimit ? 'danger' : 'default', hint: credit.overLimit ? 'تجاوز الحد الائتماني' : 'بعد الرصيد الدائن' })}
                        ${kpiCard({ label: 'رصيد دائن/دفعات مقدمة', value: ctx.fmt(credit.creditBalance), icon: 'wallet', tone: credit.creditBalance ? 'ok' : 'default', hint: credit.creditBalance ? 'يُخصم من التعرض' : 'لا رصيد دائن' })}
                    </div>
                    ${mismatch ? `<div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text">
                        <b>فرق بين الرصيد المشتق والذمم المخزّنة</b>
                        <p>الفرق ${ctx.fmt(Math.abs(mismatch))} — قد تكون بيانات تاريخية بلا تفصيل تحصيل/استرداد. لا يتم تعديلها تلقائياً.</p>
                    </div></div>` : ''}
                    <h4 style="font-size:0.84rem">أعمار الذمم القائمة</h4>
                    <div class="grid grid-4">
                        ${kpiCard({ label: '0–30 يوم', value: ctx.fmt(aging.d0_30), tone: aging.d0_30 ? 'info' : 'default' })}
                        ${kpiCard({ label: '31–60 يوم', value: ctx.fmt(aging.d31_60), tone: aging.d31_60 ? 'warn' : 'default' })}
                        ${kpiCard({ label: '61–90 يوم', value: ctx.fmt(aging.d61_90), tone: aging.d61_90 ? 'warn' : 'default' })}
                        ${kpiCard({ label: 'أكثر من 90', value: ctx.fmt(aging.d90_plus), tone: aging.d90_plus ? 'danger' : 'default' })}
                    </div>
                    <h4 style="font-size:0.84rem">حركة الحساب</h4>
                    ${table({
                        columns: [
                            { label: 'التاريخ', render: line => `<span class="small">${formatDate(line.date)}</span>` },
                            { label: 'الحركة', render: line => badge(typeLabel[line.type] || line.type, typeTone[line.type] || 'default') },
                            { label: 'المرجع', render: line => `<span class="small">${esc(line.label)} • ${esc(line.ref || '')}</span>` },
                            { label: 'مدين', align: 'num', render: line => line.debit ? ctx.fmt(line.debit) : '—' },
                            { label: 'دائن', align: 'num', render: line => line.credit ? ctx.fmt(line.credit) : '—' },
                            { label: 'الرصيد', align: 'num', render: line => `<b>${ctx.fmt(line.balance)}</b>` }
                        ],
                        rows: lineRows,
                        emptyText: 'لا حركة على هذا الحساب'
                    })}
                    <h4 style="font-size:0.84rem">الفواتير القائمة والتحصيل</h4>
                    ${table({
                        columns: [
                            { label: 'الفاتورة', render: sale => esc(sale.number || sale.saleId) },
                            { label: 'التاريخ', render: sale => formatDate(sale.createdAt) },
                            { label: 'الاستحقاق', align: 'center', render: sale => sale.dueDate ? `<span class="small">${formatDate(sale.dueDate)}</span>` : '<span class="muted">—</span>' },
                            { label: 'التقادم', align: 'center', render: sale => sale.isOverdue ? badge(`متأخر ${num(sale.overdueDays)} يوم`, 'danger') : badge('ضمن المهلة', 'ok') },
                            { label: 'المتبقي', align: 'num', render: sale => `<span class="text-danger">${ctx.fmt(sale.due)}</span>` }
                        ],
                        rows: dueRows,
                        emptyText: 'لا ذمم قائمة — يمكن إغلاق الكشف'
                    })}
                    <div class="notice">التحصيل المفرد من «المبيعات» ← «آجلة» أو دفعة موزعة هنا. كل تخصيص يمر عبر محرك التحصيل نفسه ويقيّد النقد في الوردية.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>
                    ${dueRows.length ? '<button class="btn primary" data-act="bulk-collect"><i class="fa-solid fa-hand-holding-dollar"></i> توزيع دفعة</button>' : ''}
                    ${dueRows.length && credit.creditBalance > 0 ? '<button class="btn ghost" data-act="apply-credit"><i class="fa-solid fa-wallet"></i> خصم رصيد دائن</button>' : ''}
                    <button class="btn ghost" data-act="advance"><i class="fa-solid fa-circle-plus"></i> دفعة مقدمة</button>
                    <button class="btn ghost" data-act="print-statement"><i class="fa-solid fa-print"></i> طباعة الكشف</button>
                    <button class="btn ghost" data-act="export-statement"><i class="fa-solid fa-file-csv"></i> تصدير الكشف</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'bulk-collect': () => openBulkCollect(customer, dueRows),
                        'apply-credit': () => openApplyCredit(customer, dueRows, credit),
                        advance: () => openAdvance(customer),
                        'print-statement': () => {
                            ctx.app.printReceipt(statementPrintHtml(ctx, customer, statement, typeLabel));
                        },
                        'export-statement': () => {
                            const rows = [['التاريخ', 'الحركة', 'المرجع', 'مدين', 'دائن', 'الرصيد']];
                            for (const line of lineRows) {
                                rows.push([
                                    String(line.date || '').slice(0, 10),
                                    typeLabel[line.type] || line.type,
                                    `${line.label} • ${line.ref || ''}`,
                                    (line.debit / 100).toFixed(2),
                                    (line.credit / 100).toFixed(2),
                                    (line.balance / 100).toFixed(2)
                                ]);
                            }
                            rows.push([]);
                            rows.push(['الإجمالي', '', '', (statement.totals.invoiced / 100).toFixed(2), ((statement.totals.paidAtSale + statement.totals.collections + statement.totals.receivableRefunds) / 100).toFixed(2), (statement.totals.balance / 100).toFixed(2)]);
                            rows.push(['الذمم القائمة', '', '', '', '', (statement.totals.outstanding / 100).toFixed(2)]);
                            downloadCsv(`statement-${customer.name}-${new Date().toISOString().slice(0, 10)}.csv`, rows);
                        }
                    });
                }
            });
        }

        function openAdvance(customer) {
            const today = new Date().toISOString().slice(0, 10);
            ctx.app.openModal({
                title: `دفعة مقدمة — ${customer.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">تُقيَّد الدفعة كالتزام على المطعم (حساب 2300)، لا كإيراد. تُخصم لاحقاً من فاتورة آجلة.</div>
                    <label class="field"><span class="field-label">المبلغ (${esc(ctx.state.settings?.currency || 'ILS')})</span><input name="amount" type="number" min="0.01" step="0.01" required></label>
                    <label class="field"><span class="field-label">حساب الاستلام</span>
                        <select name="paymentAccount"><option value="1000">نقدية الصندوق</option><option value="1010">البنك</option><option value="1020">محفظة إلكترونية</option></select></label>
                    <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}"></label>
                    <label class="field"><span class="field-label">ملاحظة</span><input name="memo" maxlength="200" placeholder="دفعة مقدمة / عربون"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save"><i class="fa-solid fa-check"></i> ترحيل الدفعة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                            if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صالحاً', 'warn');
                            const result = await ctx.actions.recordCustomerAdvance(customer.id, {
                                amount,
                                paymentAccount: modalRoot.querySelector('[name=paymentAccount]').value,
                                date: modalRoot.querySelector('[name=date]').value || null,
                                memo: modalRoot.querySelector('[name=memo]').value.trim(),
                                branchId: ctx.branchId && ctx.branchId !== 'all' ? ctx.branchId : null,
                                idempotencyKey: `advance-${customer.id}-${Date.now().toString(36)}`
                            });
                            if (!result) return;
                            ctx.app.closeModal();
                            const fresh = state().customers.find(entry => entry.id === customer.id) || customer;
                            openStatement(fresh);
                        }
                    });
                }
            });
        }

        function openApplyCredit(customer, dueRows, credit) {
            const rows = (dueRows || []).filter(row => row.due > 0);
            if (!rows.length || credit.creditBalance <= 0) return ctx.app.toast('لا يوجد رصيد أو ذمة قابلة للخصم', 'warn');
            const today = new Date().toISOString().slice(0, 10);
            ctx.app.openModal({
                title: `خصم رصيد دائن — ${customer.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">الرصيد المتاح ${ctx.fmt(credit.creditBalance)}. الخصم لا يحرّك النقد؛ يُخفض التزام العميل وذمته.</div>
                    <label class="field"><span class="field-label">الفاتورة</span>
                        <select name="saleId">${rows.map(row => `<option value="${esc(row.saleId)}" data-due="${row.due}">${esc(row.number || row.saleId)} — متبقٍ ${ctx.fmt(row.due)}</option>`).join('')}</select></label>
                    <label class="field"><span class="field-label">المبلغ (${esc(ctx.state.settings?.currency || 'ILS')})</span><input name="amount" type="number" min="0.01" step="0.01" value="${(Math.min(credit.creditBalance, rows[0].due) / 100).toFixed(2)}"></label>
                    <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}"></label>
                    <label class="field"><span class="field-label">ملاحظة</span><input name="memo" maxlength="200" placeholder="خصم رصيد دائن"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save"><i class="fa-solid fa-check"></i> ترحيل الخصم</button>`,
                onMount(modalRoot) {
                    const select = modalRoot.querySelector('[name=saleId]');
                    const amountEl = modalRoot.querySelector('[name=amount]');
                    select?.addEventListener('change', () => {
                        const due = Number(select.selectedOptions[0]?.dataset.due) || 0;
                        amountEl.value = (Math.min(credit.creditBalance, due) / 100).toFixed(2);
                        amountEl.max = (Math.min(credit.creditBalance, due) / 100).toFixed(2);
                    });
                    bindActs(modalRoot, {
                        save: async () => {
                            const amount = Math.round((Number(amountEl.value) || 0) * 100);
                            if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صالحاً', 'warn');
                            if (amount > credit.creditBalance) return ctx.app.toast('المبلغ يتجاوز الرصيد الدائن', 'warn');
                            const result = await ctx.actions.applyCustomerCredit(customer.id, select.value, {
                                amount,
                                date: modalRoot.querySelector('[name=date]').value || null,
                                memo: modalRoot.querySelector('[name=memo]').value.trim(),
                                idempotencyKey: `credit-${customer.id}-${select.value}-${Date.now().toString(36)}`
                            });
                            if (!result) return;
                            ctx.app.closeModal();
                            const fresh = state().customers.find(entry => entry.id === customer.id) || customer;
                            openStatement(fresh);
                        }
                    });
                }
            });
        }

        function openBulkCollect(customer, dueRows) {
            const rows = (dueRows || []).filter(row => row.due > 0);
            if (!rows.length) return ctx.app.toast('لا ذمم قائمة على العميل', 'warn');
            const today = new Date().toISOString().slice(0, 10);
            ctx.app.openModal({
                title: `توزيع دفعة — ${customer.name}`,
                size: 'wide',
                body: `<div class="stack">
                    <div class="grid grid-3">
                        <label class="field"><span class="field-label">حساب التحصيل</span>
                            <select name="paymentAccount">
                                <option value="1000">نقدية الصندوق</option>
                                <option value="1010">البنك</option>
                                <option value="1020">محفظة إلكترونية</option>
                            </select></label>
                        <label class="field"><span class="field-label">تاريخ التحصيل</span><input name="date" type="date" value="${today}"></label>
                        <label class="field"><span class="field-label">مرجع/ملاحظة</span><input name="memo" placeholder="دفعة موزعة على عدة فواتير" maxlength="200"></label>
                    </div>
                    <div class="notice">عدّل المبلغ المخصص لكل فاتورة. مجموع التخصيصات يجب ألا يتجاوز المتبقي، ولا يمكن أن يتجاوز أي سطر متبقيه.</div>
                    <table class="table">
                        <thead><tr><th>تخصيص</th><th>الفاتورة</th><th>الاستحقاق</th><th>المتبقي</th><th>المبلغ المخصص</th></tr></thead>
                        <tbody>${rows.map(row => `<tr>
                            <td><input type="checkbox" data-pick="${esc(row.saleId)}" checked></td>
                            <td><b>${esc(row.number || row.saleId)}</b><span class="cell-sub">${formatDate(row.createdAt)}</span></td>
                            <td>${row.dueDate ? formatDate(row.dueDate) : '—'}${row.isOverdue ? `<span class="cell-sub text-danger">متأخر ${num(row.overdueDays)} يوم</span>` : ''}</td>
                            <td class="num">${ctx.fmt(row.due)}</td>
                            <td><input type="number" min="0" step="0.01" max="${(row.due / 100).toFixed(2)}" value="${(row.due / 100).toFixed(2)}" data-amount="${esc(row.saleId)}" style="max-width:140px"></td>
                        </tr>`).join('')}</tbody>
                    </table>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="apply"><i class="fa-solid fa-check"></i> ترحيل الدفعة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        apply: async () => {
                            const account = modalRoot.querySelector('[name=paymentAccount]').value;
                            const date = modalRoot.querySelector('[name=date]').value || null;
                            const memo = modalRoot.querySelector('[name=memo]').value.trim();
                            const batchId = `bulk-${Date.now().toString(36)}`;
                            let overLimit = null;
                            const allocations = rows.map(row => {
                                const pick = modalRoot.querySelector(`[data-pick="${row.saleId}"]`);
                                const amountEl = modalRoot.querySelector(`[data-amount="${row.saleId}"]`);
                                const amount = Math.max(0, Math.round((Number(amountEl?.value) || 0) * 100));
                                if (!pick?.checked || !amount) return null;
                                if (amount > row.due) {
                                    overLimit = row;
                                    return null;
                                }
                                return { saleId: row.saleId, amount };
                            }).filter(Boolean);
                            if (overLimit) {
                                return ctx.app.toast(`المبلغ المخصص للفاتورة ${overLimit.number || overLimit.saleId} يتجاوز المتبقي`, 'warn');
                            }
                            const total = allocations.reduce((sumValue, entry) => sumValue + entry.amount, 0);
                            if (!total) return ctx.app.toast('أدخل تخصيصاً واحداً على الأقل', 'warn');
                            let done = 0;
                            for (const allocation of allocations) {
                                const result = await ctx.actions.collectReceivable(allocation.saleId, {
                                    amount: allocation.amount,
                                    paymentAccount: account,
                                    date,
                                    memo: `${memo ? `${memo} — ` : ''}دفعة موزعة ${batchId}`,
                                    idempotencyKey: `${batchId}-${allocation.saleId}`
                                });
                                if (result) done += 1;
                            }
                            ctx.app.closeModal();
                            const fresh = state().customers.find(entry => entry.id === customer.id) || customer;
                            if (done === allocations.length) {
                                ctx.app.toast(`تم توزيع ${ctx.fmt(total)} على ${num(done)} فاتورة`, 'ok');
                            } else {
                                ctx.app.toast(`تم تحصيل ${num(done)} من ${num(allocations.length)} فواتير — راجع الكشف وأعد المحاولة`, 'warn');
                            }
                            openStatement(fresh);
                        }
                    });
                }
            });
        }

        function openCustomerForm(customer) {
            ctx.app.openModal({
                title: `تعديل ${customer.name}`,
                size: 'narrow',
                body: `<form id="customerForm" class="stack">
                    <label class="field"><span class="field-label">الاسم</span><input name="name" value="${esc(customer.name || '')}" required minlength="2"></label>
                    <label class="field"><span class="field-label">الهاتف</span><input name="phone" dir="ltr" value="${esc(customer.phone || '')}" placeholder="0599…"></label>
                    <label class="field"><span class="field-label">البريد الإلكتروني</span><input name="email" type="email" dir="ltr" value="${esc(customer.email || '')}"></label>
                    <label class="field"><span class="field-label">تاريخ الميلاد</span><input name="birthday" type="date" value="${esc(customer.birthday || '')}"></label>
                    <label class="field"><span class="field-label">حد الائتمان (${esc(ctx.state.settings?.currency || 'ILS')})</span><input name="creditLimit" type="number" min="0" step="0.01" value="${((Number(customer.creditLimit) || 0) / 100).toFixed(2)}"><span class="field-hint">0 = غير محدود. يُمنع البيع الآجل فوق الحد.</span></label>
                    <label class="field"><span class="field-label">مهلة السداد (أيام)</span><input name="paymentTermsDays" type="number" min="0" max="365" step="1" value="${Number(customer.paymentTermsDays ?? 30)}"><span class="field-hint">تُحسب منها تواريخ استحقاق الفواتير الآجلة.</span></label>
                    <label class="field"><span class="field-label">ملاحظات</span><input name="notes" value="${esc(customer.notes || '')}"></label>
                </form>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-customer"><i class="fa-solid fa-floppy-disk"></i> حفظ</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'save-customer': async () => {
                            const form = modalRoot.querySelector('#customerForm');
                            if (!form.reportValidity()) return;
                            const data = Object.fromEntries(new FormData(form).entries());
                            const saved = await ctx.actions.saveCustomer({
                                ...customer,
                                ...data,
                                creditLimit: Math.max(0, Math.round((Number(data.creditLimit) || 0) * 100)),
                                paymentTermsDays: Math.max(0, Math.min(365, Math.round(Number(data.paymentTermsDays) || 0)))
                            });
                            if (saved) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openCouponForm(prefill = {}) {
            const stateNow = state();
            const products = stateNow.products || [];
            ctx.app.openModal({
                title: prefill.code ? `تعديل ${prefill.code}` : 'كوبون جديد',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">الكود</span><input name="code" dir="ltr" value="${esc(prefill.code || generateCouponCode())}"></label>
                    <label class="field"><span class="field-label">النوع</span>
                        <select name="type">
                            <option value="percent" ${prefill.type === 'percent' ? 'selected' : ''}>نسبة مئوية</option>
                            <option value="amount" ${prefill.type === 'amount' ? 'selected' : ''}>مبلغ ثابت</option>
                            <option value="free_delivery" ${prefill.type === 'free_delivery' ? 'selected' : ''}>توصيل مجاني</option>
                        </select></label>
                    <label class="field"><span class="field-label">القيمة (٪ أو مبلغ)</span><input name="value" type="number" min="0" step="0.01" value="${prefill.value ?? 10}"></label>
                    <label class="field"><span class="field-label">أدنى قيمة للفاتورة</span><input name="minSubtotal" type="number" min="0" step="0.01" value="0"></label>
                    <label class="field"><span class="field-label">أقصى خصم (للنسبة)</span><input name="maxDiscount" type="number" min="0" step="0.01" value=""></label>
                    <label class="field"><span class="field-label">أقصى استخدامات</span><input name="maxUses" type="number" min="0" step="1" value="100"></label>
                    <label class="field"><span class="field-label">لكل عميل</span><input name="perCustomerLimit" type="number" min="0" step="1" value="1"></label>
                    <label class="field"><span class="field-label">ينتهي في</span><input name="expiresAt" type="date" value="${new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)}"></label>
                    <label class="field"><span class="field-label">الوصف</span><input name="description" value="${esc(prefill.description || '')}"></label>
                </div>
                <div class="notice mt-16">الكوبون يُتحقق منه آلياً عند البيع: الصلاحية، الحد الأدنى، مرات الاستخدام، والفرع/القناة.</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ الكوبون</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            const el = modalRoot;
                            const data = {
                                code: el.querySelector('[name=code]').value.toUpperCase().trim(),
                                type: el.querySelector('[name=type]').value,
                                value: Number(el.querySelector('[name=value]').value) || 0,
                                minSubtotal: Number(el.querySelector('[name=minSubtotal]').value) || 0,
                                maxDiscount: el.querySelector('[name=maxDiscount]').value || null,
                                maxUses: Number(el.querySelector('[name=maxUses]').value) || null,
                                perCustomerLimit: Number(el.querySelector('[name=perCustomerLimit]').value) || null,
                                expiresAt: el.querySelector('[name=expiresAt]').value || null,
                                description: el.querySelector('[name=description]').value
                            };
                            if (!data.code) return ctx.app.toast('الكود مطلوب', 'warn');
                            ctx.actions.saveCoupon(data);
                            ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openCampaign(segment) {
            const st = state();
            const customers = st.customers || [];
            const settings = normalizeLoyalty(ctx.settings.loyalty);
            const group = segmentCustomers(customers, { settings })[segment] || [];
            const campaign = suggestedCampaign(segment, group, settings);
            if (!campaign) return ctx.app.toast('لا عملاء في هذه الشريحة', 'warn');
            openCouponForm({
                code: generateCouponCode(segment.toUpperCase().slice(0, 4).toUpperCase()),
                type: campaign.type,
                value: campaign.type === 'amount' ? (campaign.value / 100).toFixed(2) : campaign.value,
                description: campaign.title
            });
        }

        bindActs(root, {
            tab: el => {
                ctx.vs.tab = el.dataset.tab;
                ctx.app.rerender();
            },
            customer: el => openCustomer(el.dataset.id),
            'new-coupon': () => openCouponForm(),
            'toggle-coupon': el => ctx.actions.toggleCoupon(el.dataset.code),
            campaign: el => openCampaign(el.dataset.segment),
            'save-loyalty': () => {
                const form = root.querySelector('#loyaltyForm');
                if (!form) return;
                const data = Object.fromEntries(new FormData(form).entries());
                const patch = {
                    enabled: data.enabled !== 'false',
                    birthdayRewardEnabled: data.birthdayRewardEnabled === 'true',
                    birthdayRewardPoints: Number(data.birthdayRewardPoints) || 0,
                    birthdayRewardWindowDays: Number(data.birthdayRewardWindowDays) || 0,
                    pointsPerCurrency: Number(data.pointsPerCurrency) || 1,
                    pointsPerCurrencyValue: Number(data.pointsPerCurrencyValue) || 100,
                    minRedeemPoints: Number(data.minRedeemPoints) || 0,
                    maxRedeemPctOfBill: Number(data.maxRedeemPctOfBill) || 50,
                    expiryDays: Number(data.expiryDays) || 0,
                    referralPoints: Number(data.referralPoints) || 0,
                    welcomePoints: Number(data.welcomePoints) || 0,
                    tiers: [
                        { id: 'bronze', name: 'فضي', minSpend: 0, multiplier: 1, perks: ['نقطة على كل شيكل'] },
                        { id: 'silver', name: 'ذهبي', minSpend: Math.round((Number(data.silverAt) || 500) * 100), multiplier: Number(data.silverMultiplier) || 1.25, perks: ['نقاط مضاعفة', 'هدية عيد ميلاد'] },
                        { id: 'gold', name: 'بلاتيني', minSpend: Math.round((Number(data.goldAt) || 2000) * 100), multiplier: Number(data.goldMultiplier) || 1.5, perks: ['توصيل مجاني', 'أولوية تحضير'] }
                    ]
                };
                ctx.actions.saveLoyaltySettings(patch);
            },
            'export-customers': () => {
                const st = state();
                const settings = normalizeLoyalty(ctx.settings.loyalty);
                const rows = [['الاسم', 'الهاتف', 'المستوى', 'النقاط', 'قيمة النقاط', 'إجمالي الإنفاق', 'الزيارات', 'آخر زيارة']];
                for (const c of st.customers) {
                    const tier = tierFor(c.totalSpend || 0, settings);
                    rows.push([c.name, c.phone || '', tier.name, c.points || 0, (pointsValue(c.points || 0, settings) / 100).toFixed(2), ((c.totalSpend || 0) / 100).toFixed(2), c.visits || 0, c.lastVisitAt || '']);
                }
                downloadCsv(`customers-${new Date().toISOString().slice(0, 10)}.csv`, rows);
            }
        });
    }
};

function renderTab(ctx, { tab, customers, couponRows, settings, segments, tierCounts, liability }) {
    if (tab === 'coupons') {
        return table({
            columns: [
                { label: 'الكود', render: c => `<div class="cell-main mono">${esc(c.code)}</div><span class="cell-sub">${esc(c.description || '')}</span>` },
                { label: 'الخصم', render: c => c.type === 'percent' ? `${c.value}%` : c.type === 'amount' ? ctx.fmt(c.value) : 'توصيل مجاني' },
                { label: 'الاستخدام', render: c => `${progressBar(c.maxUses ? ((c.uses || 0) / c.maxUses) * 100 : 0, { tone: 'accent' })}<span class="cell-sub">${num(c.uses || 0)} / ${c.maxUses ? num(c.maxUses) : '∞'}</span>` },
                { label: 'ينتهي', render: c => c.expiresAt ? formatDate(c.expiresAt) : 'بدون' },
                { label: 'الحالة', align: 'center', render: c => badge(c.active ? 'نشط' : 'موقوف', c.active ? 'ok' : 'default') },
                { label: '', align: 'left', render: c => `<button class="btn sm ghost" data-act="toggle-coupon" data-code="${esc(c.code)}">${c.active ? 'إيقاف' : 'تفعيل'}</button>` }
            ],
            rows: couponRows,
            emptyText: 'لا كوبونات — أنشئ واحداً'
        });
    }

    if (tab === 'segments') {
        return `<div class="cards-2">
            ${Object.entries(SEGMENT_LABELS).map(([id, label]) => {
                const group = segments[id] || [];
                if (!group.length) return '';
                const campaign = suggestedCampaign(id, group, settings);
                return `<div class="panel"><div class="panel-body">
                    <div class="row between">
                        <div class="row">${badge(label, SEGMENT_TONE[id])}<b>${num(group.length)} عميل</b></div>
                        <span class="notice">${ctx.fmt(sum(group.map(c => c.totalSpend || 0)))} إنفاق</span>
                    </div>
                    ${campaign ? `<div class="seg-metric"><div><b>${esc(campaign.title)}</b><br><span>تكلفة تقديرية ${ctx.fmt(campaign.estimatedCost)}</span></div>
                        <button class="btn sm primary" data-act="campaign" data-segment="${id}">إنشاء حملة</button></div>` : ''}
                    ${group.slice(0, 3).map(c => `<div class="seg-metric"><div><b>${esc(c.name)}</b><br><span>${c.daysSinceVisit} يوم منذ آخر زيارة</span></div><span class="small mono">${ctx.fmt(c.totalSpend || 0)}</span></div>`).join('')}
                </div></div>`;
            }).join('') || emptyState('bullseye', 'لا شرائح بعد', 'سجّل عملاء لبدء التحليل')}
        </div>
        <div class="banner info mt-16"><i class="fa-solid fa-lightbulb"></i><div class="banner-text">
            <b>التزام نقاط الولاء ${ctx.fmt(liability)}</b><p>يُسجّل كالتزام في الميزانية عند الاستحقاق ويُخفَّض عند الاستبدال.</p>
        </div></div>`;
    }

    if (tab === 'settings') {
        const silver = settings.tiers.find(t => t.id === 'silver') || { minSpend: 50000, multiplier: 1.25 };
        const gold = settings.tiers.find(t => t.id === 'gold') || { minSpend: 200000, multiplier: 1.5 };
        return `<form id="loyaltyForm">
            <div class="grid grid-2">
                <div class="stack">
                    ${panel({
                        title: 'كسب النقاط',
                        body: `<div class="form-grid">
                            <label class="field"><span class="field-label">نظام الولاء</span><select name="enabled">
                                <option value="true" ${settings.enabled !== false ? 'selected' : ''}>مفعّل — يكسب العملاء نقاطاً</option>
                                <option value="false" ${settings.enabled === false ? 'selected' : ''}>موقوف — لا تُحتسب نقاط جديدة</option>
                            </select></label>
                            <label class="field"><span class="field-label">نقاط لكل 1 عملة</span><input name="pointsPerCurrency" type="number" min="0" step="0.1" value="${settings.pointsPerCurrency}"></label>
                            <label class="field"><span class="field-label">نقاط مقابل 1 عملة خصم</span><input name="pointsPerCurrencyValue" type="number" min="1" step="1" value="${settings.pointsPerCurrencyValue}"><span class="field-hint">كم نقطة تساوي وحدة عملة واحدة</span></label>
                            <label class="field"><span class="field-label">أقل نقاط للاستبدال</span><input name="minRedeemPoints" type="number" min="0" step="1" value="${settings.minRedeemPoints}"></label>
                            <label class="field"><span class="field-label">أقصى نسبة من الفاتورة ٪</span><input name="maxRedeemPctOfBill" type="number" min="0" max="100" step="1" value="${settings.maxRedeemPctOfBill}"></label>
                            <label class="field"><span class="field-label">انتهاء النقاط (أيام)</span><input name="expiryDays" type="number" min="0" step="30" value="${settings.expiryDays}"></label>
                            <label class="field"><span class="field-label">نقاط الإحالة</span><input name="referralPoints" type="number" min="0" step="50" value="${settings.referralPoints}"></label>
                            <label class="field"><span class="field-label">نقاط الترحيب</span><input name="welcomePoints" type="number" min="0" step="25" value="${settings.welcomePoints || 0}"></label>
                        </div>`
                    })}
                    ${panel({
                        title: 'مكافأة عيد الميلاد',
                        subtitle: 'تُمنح مرة واحدة في السنة عند أول فاتورة داخل نافذة عيد الميلاد',
                        body: `<div class="form-grid">
                            <label class="field"><span class="field-label">الحالة</span><select name="birthdayRewardEnabled">
                                <option value="true" ${settings.birthdayRewardEnabled ? 'selected' : ''}>مفعّلة</option>
                                <option value="false" ${!settings.birthdayRewardEnabled ? 'selected' : ''}>متوقفة</option>
                            </select></label>
                            <label class="field"><span class="field-label">عدد النقاط</span><input name="birthdayRewardPoints" type="number" min="0" step="25" value="${settings.birthdayRewardPoints || 0}"></label>
                            <label class="field"><span class="field-label">أيام الاستحقاق بعد الميلاد</span><input name="birthdayRewardWindowDays" type="number" min="0" max="60" step="1" value="${settings.birthdayRewardWindowDays ?? 7}"></label>
                        </div>
                        <div class="notice mt-16">تُضاف النقاط تلقائياً مع أول فاتورة داخل النافذة (يوم الميلاد + الأيام التالية)، مرة واحدة لكل سنة ميلاد.</div>`
                    })}
                </div>
                <div class="stack">
                    ${panel({
                        title: 'المستويات',
                        subtitle: 'ترتفع تلقائياً حسب إجمالي الإنفاق',
                        body: `<div class="form-grid">
                            <label class="field"><span class="field-label">حد المستوى الذهبي (عملة)</span><input name="silverAt" type="number" min="0" step="50" value="${(silver.minSpend / 100).toFixed(0)}"></label>
                            <label class="field"><span class="field-label">مضاعف نقاط الذهبي</span><input name="silverMultiplier" type="number" min="1" step="0.05" value="${silver.multiplier}"></label>
                            <label class="field"><span class="field-label">حد البلاتيني (عملة)</span><input name="goldAt" type="number" min="0" step="100" value="${(gold.minSpend / 100).toFixed(0)}"></label>
                            <label class="field"><span class="field-label">مضاعف نقاط البلاتيني</span><input name="goldMultiplier" type="number" min="1" step="0.05" value="${gold.multiplier}"></label>
                        </div>
                        <div class="pill-list mt-16">
                            ${Object.entries(tierCounts).map(([id, count]) => `<span class="tier ${TIER_TONE[id] || 'bronze'}">${esc(settings.tiers.find(t => t.id === id)?.name || id)}: ${num(count)}</span>`).join('')}
                        </div>`
                    })}
                    ${panel({
                        title: 'ملخص الالتزام',
                        body: `<dl class="kv">
                            <div><dt>إجمالي الأعضاء</dt><dd>${num(customers.length)}</dd></div>
                            <div><dt>نقاط قائمة</dt><dd>${num(sum(customers.map(c => c.points || 0)))}</dd></div>
                            <div><dt>قيمة الالتزام</dt><dd>${ctx.fmt(liability)}</dd></div>
                        </dl>`
                    })}
                </div>
            </div>
            <div class="row mt-16"><button type="button" class="btn primary" data-act="save-loyalty"><i class="fa-solid fa-floppy-disk"></i> حفظ إعدادات الولاء</button></div>
        </form>`;
    }

    // customers
    return `<div class="toolbar">
            <div class="search-box" style="max-width:320px"><i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="ابحث بالاسم أو الهاتف…" data-filter-scope="#customersTable"></div>
            <span class="notice" style="margin-inline-start:auto">${num(customers.length)} عضو • اضغط على العميل لعرض الملف</span>
        </div>
        <div id="customersTable">${table({
            columns: [
                { label: 'العميل', render: c => `<div class="cell-main">${avatar(c.name, { size: 30 })} ${esc(c.name)}</div><span class="cell-sub" dir="ltr">${esc(c.phone || '')}</span>` },
                { label: 'المستوى', align: 'center', render: c => `<span class="tier ${TIER_TONE[tierFor(c.totalSpend || 0, settings).id] || 'bronze'}">${esc(tierFor(c.totalSpend || 0, settings).name)}</span>` },
                { label: 'النقاط', align: 'center', render: c => `<b>${num(c.points || 0)}</b><span class="cell-sub">${ctx.fmt(pointsValue(c.points || 0, settings))}</span>` },
                { label: 'الإنفاق', align: 'num', render: c => ctx.fmt(c.totalSpend || 0) },
                { label: 'الزيارات', align: 'center', render: c => num(c.visits || 0) },
                { label: 'آخر زيارة', render: c => c.lastVisitAt ? relativeTime(c.lastVisitAt) : '—' },
                { label: 'الشريحة', align: 'center', render: c => { const s = segmentCustomer(c, { settings }); return badge(SEGMENT_LABELS[s.segment], SEGMENT_TONE[s.segment]); } },
                { label: '', align: 'left', render: c => `<button class="icon-btn ghost" data-act="customer" data-id="${c.id}" title="الملف"><i class="fa-solid fa-eye"></i></button>` }
            ],
            rows: customers.slice().sort((a, b) => (b.totalSpend || 0) - (a.totalSpend || 0)),
            emptyText: 'لا عملاء ولاء بعد',
            rowAttrs: c => `data-filter-item data-filter-text="${esc(c.name)} ${esc(c.phone || '')}"`
        })}<div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>`;
}

function statementPrintHtml(ctx, customer, statement, typeLabel) {
    const tenant = ctx.state.tenant || {};
    const generated = new Date().toLocaleString('ar-EG');
    const money = value => `${(Number(value || 0) / 100).toFixed(2)} ${ctx.state.settings?.currency || 'ILS'}`;
    const row = cells => `<tr>${cells.map(cell => `<td style="padding:6px 8px;border-bottom:1px solid #e5e0d6">${esc(cell)}</td>`).join('')}</tr>`;
    return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;color:#121a21;max-width:190mm;margin:0 auto">
        <div style="display:flex;justify-content:space-between;border-bottom:2px solid #b08d4f;padding-bottom:10px;margin-bottom:12px">
            <div><h1 style="margin:0;font-size:19px">${esc(tenant.name || 'المطعم')}</h1>
                <div style="font-size:12px;color:#6f7b86">كشف حساب عميل — ${esc(customer.name)}${customer.phone ? ` • ${esc(customer.phone)}` : ''}</div></div>
            <div style="text-align:left;font-size:11px;color:#6f7b86">${esc(generated)}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px">
            ${row(['الرصيد القائم', money(statement.totals.outstanding)])}
            ${row(['إجمالي الفواتير', money(statement.totals.invoiced)])}
            ${row(['المحصّل', money(statement.totals.paidAtSale + statement.totals.collections)])}
            ${row(['المرتجعات', money(statement.totals.refunds)])}
            ${row(['المتأخر السداد', money(statement.totals.overdue)])}
            ${row(['حد الائتمان', customer.creditLimit ? money(customer.creditLimit) : 'غير محدود'])}
            ${row(['0–30 / 31–60 / 61–90 / +90', `${money(statement.aging.d0_30)} / ${money(statement.aging.d31_60)} / ${money(statement.aging.d61_90)} / ${money(statement.aging.d90_plus)}`])}
        </table>
        <h2 style="font-size:13px;margin:10px 0 5px">حركة الحساب</h2>
        <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr>${['التاريخ', 'الحركة', 'المرجع', 'مدين', 'دائن', 'الرصيد'].map(h => `<th style="text-align:right;padding:6px 8px;background:#f4f1eb">${h}</th>`).join('')}</tr></thead>
            <tbody>${(statement.lines || []).map(line => row([
                String(line.date || '').slice(0, 10), typeLabel[line.type] || line.type,
                `${line.label} ${line.ref || ''}`, money(line.debit), money(line.credit), money(line.balance)
            ])).join('') || '<tr><td colspan="6" style="padding:8px;color:#6f7b86">لا حركة</td></tr>'}</tbody>
        </table>
        <h2 style="font-size:13px;margin:12px 0 5px">الفواتير القائمة</h2>
        <table style="width:100%;border-collapse:collapse;font-size:11px">
            <tbody>${(statement.dueSales || []).map(sale => row([sale.number || sale.saleId, sale.dueDate ? `استحقاق ${sale.dueDate}` : '—', sale.isOverdue ? `متأخر ${sale.overdueDays} يوم` : 'ضمن المهلة', money(sale.due)])).join('') || '<tr><td colspan="4" style="padding:8px;color:#6f7b86">لا ذمم قائمة</td></tr>'}</tbody>
        </table>
        <div style="margin-top:14px;padding-top:6px;border-top:1px solid #e5e0d6;font-size:10px;color:#6f7b86">كشف تشغيلي مبني على الفواتير والتحصيلات والاستردادات — لا يُعدّل الأرصدة التاريخية.</div>
    </div>`;
}
