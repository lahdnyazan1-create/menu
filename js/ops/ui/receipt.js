// ============================================================
//  إيصال البيع — نسخة موحّدة تُستخدم في نقطة البيع وسجل المبيعات
// ============================================================
import { esc, num } from './components.js';
import { formatDate } from '../core/dates.js';

const METHOD_AR = { cash: 'نقداً', card: 'بطاقة', wallet: 'محفظة', credit: 'آجل', online: 'أونلاين', gift_card: 'بطاقة هدايا', loyalty: 'نقاط' };

export function receiptHtml(ctx, sale, _totals, payments, branch) {
    const state = ctx.state;
    const list = payments || sale.payments || [];
    return `<div class="receipt">
        <h4>${esc(state.tenant?.name || 'المطعم')}</h4>
        <div class="r-sub">${esc(branch?.name || '')}<br>${esc(state.branch?.address || branch?.address || '')}</div>
        <div class="r-line"><span>فاتورة</span><b>${esc(sale.number || '—')}</b></div>
        <div class="r-line"><span>التاريخ</span><span>${formatDate(sale.createdAt, { withTime: true })}</span></div>
        ${sale.customerName ? `<div class="r-line"><span>العميل</span><span>${esc(sale.customerName)}</span></div>` : ''}
        ${sale.table ? `<div class="r-line"><span>الطاولة</span><span>${esc(sale.table)}</span></div>` : ''}
        <div style="height:8px"></div>
        ${(sale.items || []).map(it => `<div class="r-line"><span>${it.qty} × ${esc(it.name)}</span><span>${ctx.fmt(it.total)}</span></div>`).join('')}
        <div style="height:6px"></div>
        <div class="r-line"><span>المجموع</span><span>${ctx.fmt(sale.subtotal)}</span></div>
        ${sale.discountTotal ? `<div class="r-line"><span>خصم</span><span>− ${ctx.fmt(sale.discountTotal)}</span></div>` : ''}
        ${sale.serviceCharge ? `<div class="r-line"><span>خدمة</span><span>${ctx.fmt(sale.serviceCharge)}</span></div>` : ''}
        ${sale.deliveryFee ? `<div class="r-line"><span>توصيل</span><span>${ctx.fmt(sale.deliveryFee)}</span></div>` : ''}
        ${sale.tip ? `<div class="r-line"><span>بقشيش</span><span>${ctx.fmt(sale.tip)}</span></div>` : ''}
        <div class="r-line"><span>ضريبة (${sale.taxRate || 0}%)</span><span>${ctx.fmt(sale.taxTotal)}</span></div>
        <div class="r-line r-total"><span>الإجمالي</span><span>${ctx.fmt(sale.total)}</span></div>
        ${list.map(p => `<div class="r-line"><span>${esc(METHOD_AR[p.method] || p.method)}</span><span>${ctx.fmt(p.amount)}</span></div>`).join('')}
        ${sale.change ? `<div class="r-line"><span>الباقي</span><span>${ctx.fmt(sale.change)}</span></div>` : ''}
        ${sale.due ? `<div class="r-line"><span>المتبقي (آجل)</span><span>${ctx.fmt(sale.due)}</span></div>` : ''}
        ${sale.loyaltyEarned ? `<div class="r-line"><span>نقاط مكتسبة</span><span>+${num(sale.loyaltyEarned)}</span></div>` : ''}
        <div class="r-foot">${esc(state.settings?.receipt?.footer || 'شكراً لزيارتكم')}<br>Lamsa Ops • نظام تشغيل المطاعم</div>
    </div>`;
}
