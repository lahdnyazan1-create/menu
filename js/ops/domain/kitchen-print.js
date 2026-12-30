// ============================================================
//  Lamsa Ops — قالب تذكرة المطبخ (نص حراري + HTML للمتصفح)
//  لا يحتوي أي مبالغ أو بيانات دفع؛ فقط ما يحتاجه المطبخ.
// ============================================================
import { KITCHEN_SOURCES } from './kitchen.js';

function pad(value, width, align = 'right') {
    const text = String(value ?? '');
    if (text.length >= width) return text;
    const spaces = ' '.repeat(width - text.length);
    return align === 'left' ? text + spaces : spaces + text;
}

function center(value, width) {
    const text = String(value ?? '');
    if (text.length >= width) return text.slice(0, width);
    const total = width - text.length;
    const right = Math.floor(total / 2);
    return ' '.repeat(right) + text + ' '.repeat(total - right);
}

function wrap(value, width) {
    const words = String(value ?? '').split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    for (const word of words) {
        if (!current) current = word;
        else if (`${current} ${word}`.length <= width) current += ` ${word}`;
        else { lines.push(current); current = word; }
    }
    if (current) lines.push(current);
    return lines.length ? lines : [''];
}

function stamp(ticket) {
    const value = ticket.createdAt || new Date().toISOString();
    return new Date(value).toLocaleString('ar-PS', { hour12: false });
}

export function kitchenTicketText(ticket = {}, {
    tenantName = '', branchName = '', width = 42
} = {}) {
    const columns = Math.max(32, Math.min(64, Number(width) || 42));
    const lines = [];
    const rule = '-'.repeat(columns);
    if (tenantName) lines.push(center(tenantName, columns));
    if (branchName) lines.push(center(branchName, columns));
    lines.push(center('تذكرة مطبخ', columns));
    lines.push(center(ticket.number || ticket.id || '', columns));
    lines.push(rule);
    lines.push(`${pad('المحطة', Math.floor(columns / 2))} ${pad(ticket.station || '-', Math.ceil(columns / 2), 'left')}`);
    const source = KITCHEN_SOURCES[ticket.source] || ticket.source || '-';
    lines.push(`${pad('المصدر', Math.floor(columns / 2))} ${pad(source, Math.ceil(columns / 2), 'left')}`);
    const reference = ticket.tableName || ticket.tableNumber || ticket.orderId || ticket.saleId || '-';
    lines.push(`${pad('المرجع', Math.floor(columns / 2))} ${pad(reference, Math.ceil(columns / 2), 'left')}`);
    if (ticket.waiter) lines.push(`${pad('المسؤول', Math.floor(columns / 2))} ${pad(ticket.waiter, Math.ceil(columns / 2), 'left')}`);
    lines.push(`${pad('الوقت', Math.floor(columns / 2))} ${pad(stamp(ticket), Math.ceil(columns / 2), 'left')}`);
    lines.push(rule);
    for (const item of ticket.items || []) {
        const flag = item.cancelled || item.change === 'cancelled' ? ' [ملغى]'
            : item.change === 'updated' ? ' [معدل]' : '';
        lines.push(`${pad(`${item.qty}× ${item.name}${flag}`, columns, 'left')}`);
        if (item.note) {
            for (const row of wrap(`ملاحظة: ${item.note}`, columns - 2)) lines.push(`  ${row}`);
        }
    }
    if (ticket.notes) {
        lines.push(rule);
        for (const row of wrap(`ملاحظات: ${ticket.notes}`, columns)) lines.push(row);
    }
    lines.push(rule);
    if (ticket.reopenedAt) lines.push(center('*** معاد فتحها ***', columns));
    lines.push(center(`مرجع: ${ticket.id || '-'}`, columns));
    lines.push('', '', '');
    return lines.join('\n');
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

export function kitchenTicketHtml(ticket = {}, { tenantName = '', branchName = '' } = {}) {
    const items = (ticket.items || []).map(item => {
        const flag = item.cancelled || item.change === 'cancelled' ? ' <b>[ملغى]</b>'
            : item.change === 'updated' ? ' <b>[معدل]</b>' : '';
        const note = item.note ? `<div class="note">ملاحظة: ${escapeHtml(item.note)}</div>` : '';
        return `<li><span class="qty">${Number(item.qty) || 0}×</span> <span>${escapeHtml(item.name)}${flag}</span>${note}</li>`;
    }).join('');
    return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8">
<title>${escapeHtml(ticket.number || ticket.id || 'تذكرة مطبخ')}</title>
<style>
  @page { size: 80mm auto; margin: 3mm; }
  body { font-family: Tahoma, Arial, sans-serif; color:#000; margin:0; font-size:13px; }
  h1 { font-size:17px; margin:0 0 2px; text-align:center; }
  h2 { font-size:14px; margin:0; text-align:center; }
  .meta { display:grid; grid-template-columns:1fr 1fr; gap:2px 8px; margin:6px 0; font-size:12px; }
  .meta b { font-weight:700; }
  hr { border:0; border-top:1px dashed #000; margin:6px 0; }
  ul { list-style:none; padding:0; margin:4px 0; }
  li { padding:3px 0; border-bottom:1px dotted #999; }
  .qty { font-weight:700; }
  .note { font-size:11px; margin-top:2px; }
  .foot { text-align:center; font-size:10px; margin-top:8px; }
</style></head><body>
<h1>${escapeHtml(tenantName || '')}</h1>
${branchName ? `<h2>${escapeHtml(branchName)}</h2>` : ''}
<h2>تذكرة مطبخ ${escapeHtml(ticket.number || '')}</h2>
<div class="meta">
  <div><b>المحطة:</b> ${escapeHtml(ticket.station || '-')}</div>
  <div><b>المصدر:</b> ${escapeHtml(KITCHEN_SOURCES[ticket.source] || ticket.source || '-')}</div>
  <div><b>المرجع:</b> ${escapeHtml(ticket.tableName || ticket.tableNumber || ticket.orderId || ticket.saleId || '-')}</div>
  <div><b>المسؤول:</b> ${escapeHtml(ticket.waiter || '-')}</div>
  <div><b>الوقت:</b> ${escapeHtml(stamp(ticket))}</div>
</div>
<hr><ul>${items}</ul>
${ticket.notes ? `<div class="note">ملاحظات: ${escapeHtml(ticket.notes)}</div>` : ''}
<hr>
${ticket.reopenedAt ? '<div class="foot"><b>*** معاد فتحها ***</b></div>' : ''}
<div class="foot">مرجع: ${escapeHtml(ticket.id || '-')}</div>
</body></html>`;
}
