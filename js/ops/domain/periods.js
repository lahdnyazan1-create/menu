// ============================================================
//  الفترات المالية الشهرية — إقفال/إعادة فتح فوق القيود القائمة
//  لا تصفية أرباح ولا ترحيل أرصدة: الحماية والمراجعة فقط.
// ============================================================
import { dayKey, monthKey, startOfMonth, endOfMonth } from '../core/dates.js';
import { newId } from '../core/id.js';
import { ACCOUNTS } from './coa.js';

export const PERIOD_STATUS = Object.freeze({
    open: { label: 'مفتوحة', tone: 'ok' },
    closed: { label: 'مقفلة', tone: 'danger' },
    reopened: { label: 'أعيد فتحها', tone: 'warn' }
});

export function financialPeriodsOf(state = {}) {
    return Array.isArray(state.financialPeriods) ? state.financialPeriods : [];
}

export function monthRecord(year, month) {
    const from = `${year}-${String(month).padStart(2, '0')}-01`;
    const to = dayKey(endOfMonth(new Date(`${from}T12:00:00`)));
    return {
        id: `fp_${year}_${String(month).padStart(2, '0')}`,
        year: Number(year), month: Number(month),
        from, to, status: 'open', closedAt: null, closedBy: null,
        reopenedAt: null, reopenedBy: null, reason: null,
        createdAt: new Date().toISOString()
    };
}

export function ensureFinancialPeriods(state = {}, year = new Date().getFullYear()) {
    const existing = financialPeriodsOf(state);
    const ids = new Set(existing.map(period => period.id));
    const created = [];
    for (let month = 1; month <= 12; month += 1) {
        const record = monthRecord(year, month);
        if (!ids.has(record.id)) created.push(record);
    }
    return [...existing, ...created].sort((a, b) => a.from.localeCompare(b.from));
}

export function financialPeriodFor(state = {}, date = new Date()) {
    const day = dayKey(date);
    return financialPeriodsOf(state).find(period => period.from <= day && period.to >= day) || null;
}

export function financialPeriodClosed(state = {}, date = new Date()) {
    const period = financialPeriodFor(state, date);
    return period ? period.status === 'closed' : false;
}

export function assertFinancialPeriodOpen(state = {}, date = new Date(), message = '') {
    const period = financialPeriodFor(state, date);
    if (period && period.status === 'closed') {
        const error = new Error(message || `الفترة المالية ${period.from} → ${period.to} مقفلة — لا يمكن الترحيل فيها`);
        error.code = 'FINANCIAL_PERIOD_CLOSED';
        error.period = period;
        throw error;
    }
    return true;
}

export function periodPreflight(state = {}, period = {}) {
    const from = String(period.from || '').slice(0, 10);
    const to = String(period.to || '').slice(0, 10);
    const issues = [];
    const push = (code, label, count, blocking = true, detail = '') => {
        if (count > 0) issues.push({ code, label, count, blocking, detail });
    };
    const inRange = date => String(date || '').slice(0, 10) >= from && String(date || '').slice(0, 10) <= to;
    const journals = (state.journals || []).filter(journal => inRange(journal.date));
    const drafts = journals.filter(journal => journal.status === 'draft');
    push('DRAFT_JOURNALS', 'قيود مسودة غير مرحّلة', drafts.length);
    const unbalanced = journals.filter(journal => {
        const debit = (journal.lines || []).reduce((total, line) => total + (Number(line.debit) || 0), 0);
        const credit = (journal.lines || []).reduce((total, line) => total + (Number(line.credit) || 0), 0);
        return debit !== credit;
    });
    push('UNBALANCED_JOURNALS', 'قيود غير متوازنة', unbalanced.length);
    const pendingTransfers = (state.financialTransfers || []).filter(transfer => ['pending', 'in_settlement'].includes(transfer.status) && inRange(transfer.date));
    push('PENDING_TRANSFERS', 'تحويلات مالية معلقة', pendingTransfers.length);
    const openReconciliations = (state.reconciliations || []).filter(record => record.status !== 'closed'
        && String(record.from) <= to && String(record.to) >= from);
    push('OPEN_RECONCILIATIONS', 'تسويات بنكية غير مقفلة', openReconciliations.length);
    const openShifts = (state.sessions || []).filter(session => session.status === 'open');
    push('OPEN_SHIFTS', 'ورديات مفتوحة', openShifts.length);
    const openSales = (state.sales || []).filter(sale => inRange(sale.createdAt || sale.date)
        && ['draft', 'open'].includes(sale.status) && Number(sale.due) > 0);
    push('OPEN_SALES', 'فواتير آجلة/غير مكتملة', openSales.length, false, 'لا تمنع الإقفال تلقائياً — تحتاج مراجعة');
    const orphanAccounts = (state.financialAccounts || []).filter(account => !(state.accounts || []).some(gl => gl.code === account.glAccount));
    push('ORPHAN_FINANCIAL_ACCOUNTS', 'حسابات مالية مرتبطة بحساب محاسبي مفقود', orphanAccounts.length);
    const cashMovement = (state.journals || []).reduce((total, journal) => {
        if (journal.status === 'draft' || journal.status === 'void' || !inRange(journal.date)) return total;
        for (const line of journal.lines || []) {
            if (String(line.account) === ACCOUNTS.CASH) total += (Number(line.debit) || 0) - (Number(line.credit) || 0);
        }
        return total;
    }, 0);
    push('NEGATIVE_CASH', 'رصيد الصندوق النقدي سالب — حركة نقدية غير مسجلة/مراجعة مطلوبة', cashMovement < 0 ? 1 : 0);
    return { ok: issues.filter(issue => issue.blocking).length === 0, issues, journals: journals.length };
}

export function closeFinancialPeriod(state, periodId, {
    by = 'manager', reason = '', exceptionReason = '', exceptionApprovedBy = null
} = {}) {
    const period = financialPeriodsOf(state).find(item => item.id === periodId);
    if (!period) throw new Error('الفترة المالية غير موجودة');
    if (period.status === 'closed') throw new Error('الفترة مقفلة مسبقاً');
    const preflight = periodPreflight(state, period);
    if (preflight.issues.some(issue => issue.blocking) && String(exceptionReason || '').trim().length < 10) {
        const error = new Error('توجد مشاكل جوهرية تمنع الإقفال — عالجها أو سجّل استثناءً معتمداً');
        error.code = 'PERIOD_PRECHECK_FAILED';
        error.issues = preflight.issues;
        throw error;
    }
    const now = new Date().toISOString();
    const closed = {
        ...period,
        status: 'closed',
        closedAt: now,
        closedBy: by,
        reason: String(reason || '').slice(0, 240),
        exceptionReason: String(exceptionReason || '').slice(0, 500),
        exceptionApprovedBy: exceptionReason ? (exceptionApprovedBy || by) : null,
        preflight,
        history: [...(period.history || []), { id: newId('fh'), action: 'period.close', by, at: now, detail: exceptionReason || reason }]
    };
    return {
        ...state,
        financialPeriods: financialPeriodsOf(state).map(item => item.id === periodId ? closed : item)
    };
}

export function reopenFinancialPeriod(state, periodId, { by = 'manager', reason = '' } = {}) {
    if (String(reason || '').trim().length < 10) throw new Error('إعادة فتح الفترة تحتاج سبباً واضحاً (10 أحرف على الأقل)');
    const period = financialPeriodsOf(state).find(item => item.id === periodId);
    if (!period) throw new Error('الفترة المالية غير موجودة');
    if (period.status !== 'closed') throw new Error('الفترة ليست مقفلة');
    const now = new Date().toISOString();
    const reopened = {
        ...period,
        status: 'reopened',
        reopenedAt: now,
        reopenedBy: by,
        reopenReason: String(reason).slice(0, 500),
        history: [...(period.history || []), { id: newId('fh'), action: 'period.reopen', by, at: now, detail: reason }]
    };
    return {
        ...state,
        financialPeriods: financialPeriodsOf(state).map(item => item.id === periodId ? reopened : item)
    };
}

export function periodLabel(period) {
    if (!period) return '—';
    return `${period.from} → ${period.to}`;
}

export function periodCoveringMonth(state, date = new Date()) {
    const key = monthKey(date);
    return financialPeriodsOf(state).find(period => period.from.slice(0, 7) === key) || null;
}
