// ============================================================
//  سلف الموظفين — دفتر مستقل مربوط بالمحاسبة
//  الصرف أصل/ذمة على الموظف (1150) وليس مصروفاً تشغيلياً.
//  التسويات: نقد/بنك/محفظة/إداري، وراتب يبقى معلقاً بلا قيد وهمي.
// ============================================================
import { dayKey } from '../core/dates.js';
import { newId, sequenceRef } from '../core/id.js';
import { ACCOUNTS } from './coa.js';
import { createJournal } from './ledger.js';

export const ADVANCE_STATUS = Object.freeze({
    draft: { label: 'مسودة', tone: 'default' },
    approved: { label: 'معتمدة', tone: 'info' },
    paid: { label: 'مصروفة', tone: 'warn' },
    partially_settled: { label: 'مسددة جزئياً', tone: 'warn' },
    settled: { label: 'مسددة بالكامل', tone: 'ok' },
    cancelled: { label: 'ملغاة', tone: 'danger' }
});

export const SETTLEMENT_METHODS = Object.freeze({
    cash: { label: 'سداد نقدي', account: ACCOUNTS.CASH, posted: true },
    bank: { label: 'سداد بنكي', account: ACCOUNTS.BANK, posted: true },
    wallet: { label: 'سداد محفظة', account: ACCOUNTS.WALLET, posted: true },
    admin: { label: 'تسوية إدارية', account: ACCOUNTS.MISC, posted: true },
    payroll: { label: 'خصم راتب (معلّق)', account: null, posted: false }
});

function clone(state) {
    return {
        ...state,
        employeeAdvances: (state.employeeAdvances || []).map(advance => ({
            ...advance,
            settlements: (advance.settlements || []).map(entry => ({ ...entry })),
            history: (advance.history || []).map(entry => ({ ...entry }))
        })),
        journals: [...(state.journals || [])],
        counters: { ...(state.counters || {}) },
        auditLog: [...(state.auditLog || [])]
    };
}

function audit(next, { action, entity, entityId, by, detail }) {
    next.auditLog.unshift({
        id: newId('log'), at: new Date().toISOString(), action,
        entity, entityId: entityId || null, by: by || 'system', detail: detail || ''
    });
    if (next.auditLog.length > 800) next.auditLog.length = 800;
}

function history(advance, action, by, detail = '', at = new Date().toISOString()) {
    advance.history = [...(advance.history || []), { id: newId('ahist'), action, by: by || 'system', at, detail }];
    advance.updatedAt = at;
}

function payAccountIsValid(account) {
    return [ACCOUNTS.CASH, ACCOUNTS.BANK, ACCOUNTS.WALLET].includes(account);
}

function employeeOf(state, memberId) {
    return (state.members || []).find(member => member.id === memberId) || null;
}

function postedSettlements(advance) {
    return (advance.settlements || []).filter(entry => entry.status === 'posted');
}

function pendingSettlements(advance) {
    return (advance.settlements || []).filter(entry => entry.status === 'pending');
}

export function advanceSettledAmount(advance) {
    return postedSettlements(advance).reduce((total, entry) => total + Math.max(0, Math.round(Number(entry.amount) || 0)), 0);
}

export function advancePendingAmount(advance) {
    return pendingSettlements(advance).reduce((total, entry) => total + Math.max(0, Math.round(Number(entry.amount) || 0)), 0);
}

export function advanceOutstanding(advance) {
    if (!advance || !['paid', 'partially_settled', 'settled'].includes(advance.status)) return 0;
    return Math.max(0, Math.round(Number(advance.amount) || 0) - advanceSettledAmount(advance));
}

export function employeeAdvanceSummary(state, employeeId, { now = new Date() } = {}) {
    const advances = (state.employeeAdvances || []).filter(advance => !employeeId || advance.employeeId === employeeId);
    const paid = advances.filter(advance => ['paid', 'partially_settled', 'settled'].includes(advance.status));
    const totalAdvanced = paid.reduce((total, advance) => total + Math.max(0, Math.round(Number(advance.amount) || 0)), 0);
    const settled = paid.reduce((total, advance) => total + advanceSettledAmount(advance), 0);
    const pending = paid.reduce((total, advance) => total + advancePendingAmount(advance), 0);
    const outstanding = Math.max(0, totalAdvanced - settled);
    const open = paid.filter(advance => advanceOutstanding(advance) > 0);
    const overdue = open.filter(advance => {
        if (!advance.dueDate) return false;
        return new Date(`${advance.dueDate}T23:59:59`) < new Date(now);
    });
    return {
        employeeId: employeeId || null,
        count: advances.length,
        paidCount: paid.length,
        openCount: open.length,
        totalAdvanced,
        settled,
        pending,
        outstanding,
        overdue: overdue.reduce((total, advance) => total + advanceOutstanding(advance), 0),
        overdueCount: overdue.length,
        advances,
        open
    };
}

export function employeeStatement(state, employeeId, { now = new Date() } = {}) {
    const employee = employeeOf(state, employeeId);
    const rows = [];
    for (const advance of (state.employeeAdvances || []).filter(item => item.employeeId === employeeId)) {
        if (['paid', 'partially_settled', 'settled'].includes(advance.status)) {
            rows.push({
                id: advance.id, date: advance.date, type: 'advance',
                label: `سلفة ${advance.number}`, debit: advance.amount, credit: 0,
                ref: `${advance.reason || ''}${advance.paidAt ? ` • صرفت ${String(advance.paidAt).slice(0, 10)}` : ''}`, status: advance.status
            });
        }
        for (const settlement of advance.settlements || []) {
            const pending = settlement.status === 'pending';
            const cancelled = settlement.status === 'cancelled';
            rows.push({
                id: settlement.id, date: settlement.date || settlement.at,
                type: pending ? 'pending' : (cancelled ? 'cancelled' : 'settlement'),
                label: pending
                    ? `تسوية معلقة ${settlement.number}`
                    : (cancelled ? `طلب ملغى ${settlement.number}` : `تسوية ${settlement.number}`),
                debit: 0, credit: settlement.status === 'posted' ? settlement.amount : 0,
                ref: settlement.methodLabel || settlement.method || '',
                status: settlement.status
            });
        }
    }
    rows.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
    let balance = 0;
    for (const row of rows) {
        balance += (Number(row.debit) || 0) - (Number(row.credit) || 0);
        row.balance = balance;
    }
    return { employee, rows, balance, summary: employeeAdvanceSummary(state, employeeId, { now }) };
}

export function createEmployeeAdvance(state, {
    employeeId, amount = 0, date = null, dueDate = null, reason = '', notes = '',
    branchId = null, by = 'manager', token = null
} = {}) {
    const employee = employeeOf(state, employeeId);
    if (!employee) throw new Error('الموظف غير موجود');
    if (employee.active === false) throw new Error('لا يمكن إنشاء سلفة لموظف موقوف');
    const next = clone(state);
    if (token && (next.employeeAdvances || []).some(advance => advance.createToken === token)) {
        return { state, advance: (next.employeeAdvances || []).find(advance => advance.createToken === token), duplicate: true };
    }
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value || value > 100_000_000) throw new Error('قيمة السلفة غير صالحة');
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ السلفة غير صالح');
    const due = dueDate ? String(dueDate).slice(0, 10) : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error('تاريخ الاستحقاق غير صالح');
    if (due && new Date(due) < new Date(day)) throw new Error('تاريخ الاستحقاق يسبق تاريخ الصرف');
    if (String(reason || '').trim().length < 2) throw new Error('سبب السلفة مطلوب');
    next.counters.advance = (next.counters.advance || 0) + 1;
    const now = new Date().toISOString();
    const advance = {
        id: newId('adv'), number: sequenceRef('ADV', next.counters.advance, Number(day.slice(0, 4))),
        employeeId: employee.id, employeeName: employee.name,
        amount: value, date: day, dueDate: due, reason: String(reason).trim().slice(0, 240),
        notes: String(notes || '').slice(0, 500), branchId: branchId || null,
        status: 'draft', paymentAccount: null, journalId: null,
        settlements: [], history: [{ id: newId('ahist'), action: 'advance.create', by, at: now, detail: advanceDetail(value) }],
        createToken: token || null, createdBy: by, createdAt: now, updatedAt: now
    };
    next.employeeAdvances = [advance, ...(next.employeeAdvances || [])];
    audit(next, { action: 'staff.advance.create', entity: 'employeeAdvance', entityId: advance.id, by, detail: `${advance.number} • ${advanceDetail(value)}` });
    return { state: next, advance, duplicate: false };
}

function advanceDetail(value) {
    return `${(Math.max(0, Number(value) || 0) / 100).toFixed(2)}`;
}

export function updateEmployeeAdvance(state, advanceId, {
    amount = null, date = null, dueDate = null, reason = null, notes = null,
    branchId = undefined, by = 'manager'
} = {}) {
    const next = clone(state);
    const advance = next.employeeAdvances.find(item => item.id === advanceId);
    if (!advance) throw new Error('السلفة غير موجودة');
    if (!['draft', 'approved'].includes(advance.status)) {
        throw new Error('لا يمكن تعديل سلفة صُرفت — استخدم قيد تصحيح/تسوية موثقة');
    }
    let value = advance.amount;
    if (amount != null) {
        value = Math.max(0, Math.round(Number(amount) || 0));
        if (!value || value > 100_000_000) throw new Error('قيمة السلفة غير صالحة');
    }
    const day = date ? String(date).slice(0, 10) : advance.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ السلفة غير صالح');
    const due = dueDate === undefined ? advance.dueDate : (dueDate ? String(dueDate).slice(0, 10) : null);
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error('تاريخ الاستحقاق غير صالح');
    if (due && due < day) throw new Error('تاريخ الاستحقاق يسبق تاريخ الصرف');
    const cleanReason = reason == null ? advance.reason : String(reason).trim().slice(0, 240);
    if (cleanReason.length < 2) throw new Error('سبب السلفة مطلوب');
    advance.amount = value;
    advance.date = day;
    advance.dueDate = due;
    advance.reason = cleanReason;
    if (notes != null) advance.notes = String(notes).slice(0, 500);
    if (branchId !== undefined) advance.branchId = branchId || null;
    history(advance, 'advance.update', by, `تعديل السلفة — ${advanceDetail(value)}`);
    audit(next, { action: 'staff.advance.update', entity: 'employeeAdvance', entityId: advance.id, by, detail: advance.number });
    return { state: next, advance };
}

export function approveEmployeeAdvance(state, advanceId, { by = 'manager' } = {}) {
    const next = clone(state);
    const advance = next.employeeAdvances.find(item => item.id === advanceId);
    if (!advance) throw new Error('السلفة غير موجودة');
    if (advance.status !== 'draft') throw new Error('لا يمكن اعتماد سلفة إلا من حالة مسودة');
    advance.status = 'approved';
    advance.approvedBy = by;
    advance.approvedAt = new Date().toISOString();
    history(advance, 'advance.approve', by, 'اعتماد السلفة');
    audit(next, { action: 'staff.advance.approve', entity: 'employeeAdvance', entityId: advance.id, by, detail: advance.number });
    return { state: next, advance };
}

export function payEmployeeAdvance(state, advanceId, {
    paymentAccount = ACCOUNTS.CASH, date = null, by = 'cashier', token = null, fingerprint = null
} = {}) {
    const next = clone(state);
    const advance = next.employeeAdvances.find(item => item.id === advanceId);
    if (!advance) throw new Error('السلفة غير موجودة');
    if (token && advance.payToken === token) {
        if (fingerprint && advance.payFingerprint && advance.payFingerprint !== fingerprint) throw new Error('مفتاح الصرف مرتبط بطلب مختلف');
        return { state, advance, journal: next.journals.find(entry => entry.id === advance.journalId) || null, duplicate: true };
    }
    if (advance.status !== 'approved') throw new Error('لا يمكن صرف سلفة غير معتمدة');
    if (!payAccountIsValid(paymentAccount)) throw new Error('حساب الصرف غير مدعوم');
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ الصرف غير صالح');
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${day}T12:00:00.000Z`),
        memo: `صرف سلفة ${advance.number} — ${advance.employeeName}`,
        lines: [
            { account: ACCOUNTS.EMPLOYEE_ADVANCES, debit: advance.amount, credit: 0, memo: 'سلفة على الموظف' },
            { account: paymentAccount, debit: 0, credit: advance.amount, memo: 'صرف سلفة نقداً/بنكياً' }
        ],
        refType: 'employee_advance', refId: advance.id, branchId: advance.branchId || null, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
    next.journals.push(journal);
    advance.status = 'paid';
    advance.paymentAccount = paymentAccount;
    advance.paidAt = new Date(`${day}T12:00:00.000Z`).toISOString();
    advance.journalId = journal.id;
    advance.payToken = token || null;
    advance.payFingerprint = fingerprint || null;
    history(advance, 'advance.pay', by, `صرف ${advanceDetail(advance.amount)} • ${paymentAccount}`);
    audit(next, { action: 'staff.advance.pay', entity: 'employeeAdvance', entityId: advance.id, by, detail: `${advance.number} • ${advanceDetail(advance.amount)}` });
    return { state: next, advance, journal, duplicate: false };
}

export function settleEmployeeAdvance(state, advanceId, {
    amount = 0, method = 'cash', date = null, notes = '', approvedBy = null,
    by = 'cashier', token = null, fingerprint = null
} = {}) {
    const next = clone(state);
    const advance = next.employeeAdvances.find(item => item.id === advanceId);
    if (!advance) throw new Error('السلفة غير موجودة');
    if (token && (advance.settlements || []).some(entry => entry.token === token)) {
        return { state, advance, settlement: advance.settlements.find(entry => entry.token === token), duplicate: true };
    }
    if (!['paid', 'partially_settled'].includes(advance.status)) throw new Error('لا يمكن تسوية سلفة غير مصروفة أو مسددة بالكامل');
    const config = SETTLEMENT_METHODS[method];
    if (!config) throw new Error('طريقة التسوية غير مدعومة');
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value) throw new Error('قيمة التسوية غير صالحة');
    // التسوية النقدية الفعلية تُلغي طلب خصم الراتب المعلّق كي لا يُخصم مرتين.
    if (config.posted) {
        for (const entry of advance.settlements || []) {
            if (entry.status !== 'pending') continue;
            entry.status = 'cancelled';
            entry.cancelledAt = new Date().toISOString();
            entry.cancelledBy = by;
            entry.cancelledReason = 'استُبدل طلب خصم الراتب بتسوية فعلية';
        }
    }
    // طلب الراتب المعلّق يحجز الجزء المتبقي؛ التسوية الفعلية لا تحجز نفسها.
    const available = config.posted
        ? advanceOutstanding(advance)
        : Math.max(0, Math.round(Number(advance.amount) || 0) - advanceSettledAmount(advance) - advancePendingAmount(advance));
    if (value > available) throw new Error('قيمة التسوية تتجاوز الرصيد المتبقي المتاح');
    if (method === 'admin' && String(notes || '').trim().length < 5) throw new Error('التسوية الإدارية تحتاج سبباً محاسبيًا موثقاً');
    if (method === 'admin' && !approvedBy) throw new Error('التسوية الإدارية تحتاج اعتماداً');
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ التسوية غير صالح');
    next.counters.settlement = (next.counters.settlement || 0) + 1;
    const number = sequenceRef('STL', next.counters.settlement, Number(day.slice(0, 4)));
    const posted = config.posted;
    let journal = null;
    if (posted) {
        next.counters.journal = (next.counters.journal || 0) + 1;
        const debitAccount = method === 'admin' ? ACCOUNTS.MISC : config.account;
        journal = createJournal({
            date: new Date(`${day}T12:00:00.000Z`),
            memo: `تسوية سلفة ${advance.number} — ${advance.employeeName}${notes ? ` — ${String(notes).slice(0, 120)}` : ''}`,
            lines: [
                { account: debitAccount, debit: value, credit: 0, memo: method === 'admin' ? 'إعدام/تسوية إدارية' : 'تحصيل سلفة من الموظف' },
                { account: ACCOUNTS.EMPLOYEE_ADVANCES, debit: 0, credit: value, memo: 'تخفيض سلفة الموظف' }
            ],
            refType: 'employee_advance_settlement', refId: advance.id, branchId: advance.branchId || null, createdBy: by
        });
        journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
        next.journals.push(journal);
    }
    const settlement = {
        id: newId('stl'), number, advanceId: advance.id, employeeId: advance.employeeId,
        amount: value, method, methodLabel: config.label,
        account: method === 'admin' ? ACCOUNTS.MISC : config.account,
        date: day, at: new Date(`${day}T12:00:00.000Z`).toISOString(),
        notes: String(notes || '').slice(0, 500), by, approvedBy: approvedBy || null,
        status: posted ? 'posted' : 'pending', journalId: journal?.id || null,
        token: token || null, fingerprint: fingerprint || null
    };
    advance.settlements = [...(advance.settlements || []), settlement];
    if (posted) {
        for (const entry of advance.settlements) {
            if (entry.status === 'cancelled' && entry.cancelledAt && !entry.historyLogged) {
                entry.historyLogged = true;
                history(advance, 'advance.pending_superseded', by, `${entry.number} — ألغي طلب خصم الراتب`);
            }
        }
        const settledAfter = advanceSettledAmount(advance);
        advance.status = settledAfter >= advance.amount ? 'settled' : 'partially_settled';
    }
    history(advance, posted ? 'advance.settle' : 'advance.settle.pending', by, `${number} • ${advanceDetail(value)} • ${config.label}`);
    audit(next, {
        action: posted ? 'staff.advance.settle' : 'staff.advance.settle_pending',
        entity: 'employeeAdvance', entityId: advance.id, by,
        detail: `${advance.number} • ${number} • ${advanceDetail(value)}`
    });
    return { state: next, advance, settlement, journal, duplicate: false };
}

export function cancelEmployeeAdvance(state, advanceId, { by = 'manager', reason = '' } = {}) {
    const next = clone(state);
    const advance = next.employeeAdvances.find(item => item.id === advanceId);
    if (!advance) throw new Error('السلفة غير موجودة');
    if (!['draft', 'approved'].includes(advance.status)) {
        throw new Error('لا يمكن إلغاء سلفة مصروفة — استخدم تسوية/استرداداً موثقاً');
    }
    advance.status = 'cancelled';
    advance.cancelledBy = by;
    advance.cancelledAt = new Date().toISOString();
    advance.cancelReason = String(reason || '').slice(0, 240);
    history(advance, 'advance.cancel', by, reason || 'إلغاء');
    audit(next, { action: 'staff.advance.cancel', entity: 'employeeAdvance', entityId: advance.id, by, detail: advance.number });
    return { state: next, advance };
}
