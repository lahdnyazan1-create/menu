// ============================================================
//  إيصال البيع — نسخة موحّدة تُستخدم في نقطة البيع وسجل المبيعات
// ============================================================
import { esc, num } from './components.js';
import { formatDate } from '../core/dates.js';

const METHOD_AR = { cash: 'نقداً', card: 'بطاقة', wallet: 'محفظة', credit: 'آجل', online: 'أونلاين', gift_card: 'بطاقة هدايا', loyalty: 'نقاط' };
const COLLECTION_AR = { '1000': 'نقداً', '1010': 'بنك', '1020': 'محفظة إلكترونية' };

export function receiptHtml(ctx, sale, _totals, payments, branch) {
    const state = ctx.state;
    const list = payments || sale.payments || [];
    const invoice = state.settings?.invoice || {};
    const tenant = state.tenant || {};
    const title = invoice.title || 'فاتورة';
    const header = invoice.header || tenant.name || 'المطعم';
    const footer = invoice.footer || state.settings?.receipt?.footer || 'شكراً لزيارتكم';
    const showLogo = invoice.showLogo !== false && tenant.logo;
    const showQr = invoice.showQr === true;
    const showVat = invoice.showVat !== false;
    const contact = [tenant.phone, tenant.phone2].filter(Boolean).join(' • ');
    const qrPayload = receiptQrPayload(ctx, sale);
    return `<div class="receipt">
        ${showLogo ? `<div class="r-logo"><img src="${esc(tenant.logo)}" alt=""></div>` : ''}
        <h4>${esc(header)}</h4>
        <div class="r-sub">
            ${esc(branch?.name || '')}${branch?.address ? `<br>${esc(branch.address)}` : ''}
            ${contact ? `<br>${esc(contact)}` : ''}
            ${tenant.taxNumber ? `<br>الرقم الضريبي: ${esc(tenant.taxNumber)}` : ''}
        </div>
        <div class="r-title">${esc(title)}</div>
        <div class="r-line"><span>رقم</span><b>${esc(sale.number || '—')}</b></div>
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
        ${(sale.fees || []).filter(fee => !fee.builtin).map(fee => `<div class="r-line"><span>${esc(fee.name)}</span><span>${ctx.fmt(fee.amount)}</span></div>`).join('')}
        ${sale.tip ? `<div class="r-line"><span>بقشيش</span><span>${ctx.fmt(sale.tip)}</span></div>` : ''}
        ${showVat ? `<div class="r-line"><span>ضريبة (${sale.taxRate || 0}%)</span><span>${ctx.fmt(sale.taxTotal)}</span></div>` : ''}
        <div class="r-line r-total"><span>الإجمالي</span><span>${ctx.fmt(sale.total)}</span></div>
        ${list.map(p => `<div class="r-line"><span>${esc(METHOD_AR[p.method] || p.method)}</span><span>${ctx.fmt(p.amount)}</span></div>`).join('')}
        ${sale.change ? `<div class="r-line"><span>الباقي</span><span>${ctx.fmt(sale.change)}</span></div>` : ''}
        ${(sale.collections || []).map(c => `<div class="r-line"><span>تحصيل — ${esc(COLLECTION_AR[c.paymentAccount] || 'حساب')}</span><span>${ctx.fmt(c.amount)}</span></div>`).join('')}
        ${sale.due ? `<div class="r-line"><span>المتبقي (آجل)</span><span>${ctx.fmt(sale.due)}</span></div>` : ((sale.collections || []).length ? `<div class="r-line"><span>حالة الآجل</span><span>مسدد بالكامل</span></div>` : '')}
        ${sale.loyaltyEarned ? `<div class="r-line"><span>نقاط مكتسبة</span><span>+${num(sale.loyaltyEarned)}</span></div>` : ''}
        ${showQr ? `<div class="r-qr">${receiptQrSvg(qrPayload)}</div>` : ''}
        <div class="r-foot">${esc(footer)}<br>Lamsa Ops • نظام تشغيل المطاعم</div>
    </div>`;
}

export function receiptQrPayload(ctx, sale) {
    try {
        const slug = ctx.state.tenant?.slug || '';
        const origin = globalThis.location?.origin || '';
        return `${origin}/r/${encodeURIComponent(slug)}?invoice=${encodeURIComponent(sale.number || '')}`;
    } catch {
        return String(sale.number || '');
    }
}

export function receiptQrSvg(payload) {
    if (!payload || typeof globalThis.qrcode !== 'function') return '';
    try {
        const qr = globalThis.qrcode(0, 'M');
        qr.addData(String(payload));
        qr.make();
        return qr.createSvgTag({ cellSize: 2, margin: 2, scalable: true });
    } catch {
        return '';
    }
}
