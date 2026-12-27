// ============================================================
//  نافذة تحصيل ذمم العملاء — مشتركة بين المبيعات ولوحة التشغيل
//  تُنشئ القيد عبر محرك العمليات نفسه (collectReceivable) مع
//  مفتاح idempotency يتجدد عند تعديل النموذج.
// ============================================================
import { bindActs } from './dom.js';
import { esc } from './components.js';

function newToken() {
    return globalThis.crypto?.randomUUID?.()
        || `receivable-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function openCollect(ctx, sale) {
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
        <div class="notice mt-16">العميل: <b>${esc(sale.customerName || 'عميل نقدي')}</b> • المتبقي على الفاتورة: <b>${ctx.fmt(due)}</b> • سيُنشأ قيد مدين للصندوق/البنك ودائن لذمم العملاء.</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-collect">تأكيد التحصيل</button>`,
        onMount(modalRoot) {
            const form = modalRoot.querySelector('#collectForm');
            let token = newToken();
            form.addEventListener('input', () => { token = newToken(); });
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
                    if (result) {
                        ctx.app.closeModal();
                        ctx.app.rerender();
                    }
                }
            });
        }
    });
}

/** اختيار فاتورة آجلة ثم تحصيلها — يظهر الذمم القائمة بكل الفترات. */
export function openCollectPicker(ctx) {
    const state = ctx.state;
    const branchId = ctx.branchId;
    const dueSales = [...(state.sales || [])]
        .filter(sale => sale.status !== 'void' && Number(sale.due) > 0)
        .filter(sale => branchId === 'all' || sale.branchId === branchId)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    if (!dueSales.length) return ctx.app.toast('لا توجد ذمم عملاء قائمة', 'info');
    const options = dueSales.map(sale => `<option value="${esc(sale.id)}">${esc(sale.number)} — ${esc(sale.customerName || 'عميل نقدي')} — ${ctx.fmt(sale.due)}</option>`).join('');
    ctx.app.openModal({
        title: 'تحصيل دين عميل',
        size: 'narrow',
        body: `<div class="stack">
            <label class="field"><span class="field-label">الفاتورة الآجلة</span>
                <select id="dueSaleSelect">${options}</select></label>
            <div class="notice">تُعرض الذمم القائمة في كل الفترات للفرع الحالي — وليس فقط فواتير الفترة المختارة.</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="pick-due">متابعة التحصيل</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'pick-due': () => {
                    const id = modalRoot.querySelector('#dueSaleSelect').value;
                    const sale = (ctx.app.store.getState().sales || []).find(item => item.id === id);
                    ctx.app.closeModal();
                    if (sale) openCollect(ctx, sale);
                }
            });
        }
    });
}
