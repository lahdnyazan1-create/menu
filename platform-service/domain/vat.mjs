// ============================================================
//  Lamsa — ضريبة القيمة المضافة والفترات المالية (M1.8)
//  الإقفال على السيرفر: يحسب من القيود، يقفل فترة، ويُنشئ قيداً متوازناً.
// ============================================================

import { ACCOUNTS } from '../../js/ops/domain/coa.js';

export function vatSummary(state = {}, { from = null, to = null, branchId = null } = {}) {
    let outputVat = 0;
    let inputVat = 0;
    const rows = [];
    for (const journal of state.journals || []) {
        if (journal.refType === 'vat_settlement') continue;
        if (branchId && journal.branchId !== branchId) continue;
        const date = String(journal.date || '').slice(0, 10);
        if (from && date < from) continue;
        if (to && date > to) continue;
        for (const line of journal.lines || []) {
            if (String(line.account) === ACCOUNTS.VAT_OUTPUT) {
                const value = (Number(line.credit) || 0) - (Number(line.debit) || 0);
                outputVat += value;
                rows.push({ journalId: journal.id, date, type: 'output', value });
            } else if (String(line.account) === ACCOUNTS.VAT_INPUT) {
                const value = (Number(line.debit) || 0) - (Number(line.credit) || 0);
                inputVat += value;
                rows.push({ journalId: journal.id, date, type: 'input', value });
            }
        }
    }
    return {
        from, to, branchId,
        outputVat,
        inputVat,
        due: outputVat - inputVat,
        rows
    };
}

export function fiscalPeriods(state = {}) {
    return Array.isArray(state.settings?.fiscalPeriods) ? state.settings.fiscalPeriods : [];
}

export function periodOverlap(periods, { from, to, branchId = null }) {
    return (periods || []).find(period => period.status === 'closed'
        && (period.branchId || null) === (branchId || null)
        && String(period.from) <= String(to)
        && String(period.to) >= String(from)) || null;
}

export function validatePeriod({ from, to } = {}) {
    const fromDate = String(from || '').slice(0, 10);
    const toDate = String(to || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
        throw Object.assign(new Error('تاريخ الفترة غير صالح'), { status: 400, code: 'INVALID_PERIOD' });
    }
    if (fromDate > toDate) {
        throw Object.assign(new Error('بداية الفترة بعد نهايتها'), { status: 400, code: 'INVALID_PERIOD' });
    }
    return { from: fromDate, to: toDate };
}
