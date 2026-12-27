// ============================================================
//  روابط واتساب المباشرة (wa.me) — لا إرسال تلقائي ولا مزوّد
//  تُستخدم فقط عندما يضغط المستخدم، وبرقم العميل المسجّل.
// ============================================================
import { esc } from './components.js';

export function normalizedPhone(value) {
    return String(value || '').replace(/[^\d]/g, '');
}

export function invoiceWhatsAppLink(ctx, sale) {
    const state = ctx.state || ctx.app?.store?.getState?.() || {};
    const customer = (state.customers || []).find(entry => entry.id === sale.customerId);
    const phone = normalizedPhone(sale.customerPhone || customer?.phone);
    if (!phone) return null;
    const tenant = state.tenant || {};
    const branch = (state.branches || []).find(entry => entry.id === sale.branchId);
    const lines = (sale.items || []).map(item => `• ${item.name} × ${item.qty} = ${(Number(item.total || 0) / 100).toFixed(2)}`);
    const text = [
        `${tenant.name || 'المطعم'}${branch?.name ? ` — ${branch.name}` : ''}`,
        `فاتورة ${sale.number}`,
        ...lines,
        `الإجمالي: ${(Number(sale.total || 0) / 100).toFixed(2)} ${state.settings?.currency || 'ILS'}`,
        Number(sale.due) > 0 ? `المتبقي: ${(Number(sale.due) / 100).toFixed(2)}` : 'مدفوعة بالكامل',
        'شكراً لكم 🌿'
    ].join('\n');
    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

export function whatsAppButton(ctx, sale) {
    const href = invoiceWhatsAppLink(ctx, sale);
    if (!href) return '';
    return `<a class="btn ghost" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="فتح واتساب برسالة الفاتورة — الإرسال يدوي"><i class="fa-brands fa-whatsapp"></i> واتساب</a>`;
}
