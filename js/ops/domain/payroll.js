// ============================================================
//  Lamsa — محرك رواتب أساسي (Monthly Payroll)
//  ------------------------------------------------------------
//  * الراتب الشهري يُحفظ على عضو الفريق (`salaryMonthly` بالقرش)
//    مع بدلات اختيارية (`salaryAllowances`).
//  * التشغيل الشهري يعترف بمصروف الرواتب (5100)، ويخصم السلف
//    المستحقة من حساب سلف الموظفين (1120)، ويقيّد الصافي مستحقاً
//    (2200). صرف الرواتب لاحقاً يخفض 2200.
//  * لا ضرائب/تأمينات/بدلات معقدة في هذه النسخة: أي استقطاع ضريبي
//    يحتاج إعداداً واعتماداً محاسبياً، ولا نخترعه هنا.
//  * كل تشغيل مقيّد بالشهر والفرع، وidempotent، ولا يمكن تشغيل
//    شهرين متطابقين لنفس الفرع.
// ============================================================
import { ACCOUNTS } from './coa.js';
import { createJournal } from './ledger.js';
import { newId, sequenceRef } from '../core/id.js';
import { dayKey } from '../core/dates.js';
import { advanceOutstanding } from './employee-advances.js';
import { assertFinancialPeriodOpen } from './periods.js';
import { assertGlAccountActive } from './financial-accounts.js';

const PAYROLL_FEATURE = 'staff.payroll.manage';

function clone(state) {
    return {
        ...state,
        payrollRuns: (state.payrollRuns || []).map(run => ({
            ...run,
            rows: (run.rows || []).map(row => ({ ...row })),
            totals: { ...(run.totals || {}) }
        })),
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

function bad(message, code = 'PAYROLL_REJECTED') {
    return Object.assign(new Error(message), { code, status: 400 });
}

function audit(next, { action, entity, entityId, by, detail }) {
    next.auditLog.unshift({
        id: newId('log'), at: new Date().toISOString(), action,
        entity, entityId: entityId || null, by: by || 'system', detail: detail || ''
    });
    if (next.auditLog.length > 800) next.auditLog.length = 800;
}

function history(advance, action, by, detail = '') {
    advance.history = [...(advance.history || []), {
        id: newId('ahist'), action, by: by || 'system',
        at: new Date().toISOString(), detail
    }];
    advance.updatedAt = new Date().toISOString();
}

export function normalizePayrollMonth(value) {
    const month = String(value || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        throw bad('الشهر يجب أن يكون بصيغة YYYY-MM', 'INVALID_PAYROLL_MONTH');
    }
    return month;
}

function memberSalary(member) {
    const salary = Math.max(0, Math.round(Number(member?.salaryMonthly) || 0));
    const allowances = Math.max(0, Math.round(Number(member?.salaryAllowances) || 0));
    return { salary, allowances, gross: salary + allowances };
}

function memberInBranch(member, branchId) {
    if (!branchId) return true;
    const branchIds = Array.isArray(member?.branchIds) ? member.branchIds : [];
    return !branchIds.length || branchIds.includes(branchId);
}

/**
 * معاينة كشف رواتب شهر/فرع. لا تعدّل الحالة.
 * السلف: تُخصم السلف المصروفة المستحقة حتى سقف الراتب الإجمالي.
 */
export function previewPayroll(state, { month, branchId = null } = {}) {
    const monthKey = normalizePayrollMonth(month);
    const targetBranch = branchId || null;
    const postedRun = (state.payrollRuns || []).find(run =>
        run.month === monthKey && run.branchId === targetBranch && run.status !== 'cancelled'
    );
    const rows = (state.members || [])
        .filter(member => member.active !== false && memberInBranch(member, targetBranch))
        .map(member => {
            const { salary, allowances, gross } = memberSalary(member);
            if (gross <= 0) return null;
            const advances = (state.employeeAdvances || [])
                .filter(advance => advance.employeeId === member.id)
                .filter(advance => advanceOutstanding(advance) > 0)
                .sort((a, b) => String(a.paidAt || a.date || '').localeCompare(String(b.paidAt || b.date || '')));
            const outstanding = advances.reduce((sum, advance) => sum + advanceOutstanding(advance), 0);
            const advanceDeduction = Math.min(outstanding, gross);
            let remaining = advanceDeduction;
            const deductions = [];
            for (const advance of advances) {
                if (remaining <= 0) break;
                const take = Math.min(advanceOutstanding(advance), remaining);
                if (take <= 0) continue;
                deductions.push({
                    advanceId: advance.id,
                    advanceNumber: advance.number,
                    amount: take
                });
                remaining -= take;
            }
            return {
                memberId: member.id,
                memberName: member.name || 'موظف',
                role: member.role || '',
                salary,
                allowances,
                gross,
                advanceDeduction,
                advanceOutstanding: outstanding,
                net: Math.max(0, gross - advanceDeduction),
                deductions
            };
        })
        .filter(Boolean);

    const totals = rows.reduce((sum, row) => ({
        gross: sum.gross + row.gross,
        allowances: sum.allowances + row.allowances,
        advanceDeduction: sum.advanceDeduction + row.advanceDeduction,
        net: sum.net + row.net
    }), { gross: 0, allowances: 0, advanceDeduction: 0, net: 0 });

    return {
        month: monthKey,
        branchId: targetBranch,
        rows,
        totals,
        postedRun: postedRun || null,
        blockedReason: postedRun ? `تم تشغيل رواتب ${monthKey} لهذا الفرع مسبقاً (${postedRun.number})` : null
    };
}

/**
 * ترحيل كشف الرواتب وقيده. لا يصرف نقداً؛ الصافي يصبح مستحقاً في 2200.
 */
export function commitPayrollRun(state, { month, branchId = null, by = 'manager', token = null } = {}) {
    const preview = previewPayroll(state, { month, branchId });
    assertFinancialPeriodOpen(state, new Date(`${preview.month}-28T12:00:00.000Z`), `الفترة المالية لشهر ${preview.month} مقفلة — لا يمكن ترحيل الرواتب`);
    if (preview.blockedReason) throw bad(preview.blockedReason, 'PAYROLL_ALREADY_POSTED');
    if (!preview.rows.length) throw bad('لا يوجد موظفون لهم راتب شهري في هذا الفرع', 'PAYROLL_EMPTY');
    if (token && (state.payrollRuns || []).some(run => run.token === token)) {
        return { state, run: (state.payrollRuns || []).find(run => run.token === token), duplicate: true };
    }

    const next = clone(state);
    next.counters.payroll = (next.counters.payroll || 0) + 1;
    next.counters.journal = (next.counters.journal || 0) + 1;
    const year = Number(preview.month.slice(0, 4));
    const number = sequenceRef('PR', next.counters.payroll, year);
    const runId = `pay_${newId('').replace(/[^A-Za-z0-9]/g, '')}`;

    const lines = [{ account: ACCOUNTS.PAYROLL, debit: preview.totals.gross, credit: 0, memo: 'مصروف رواتب' }];
    if (preview.totals.advanceDeduction > 0) {
        lines.push({
            account: ACCOUNTS.EMPLOYEE_ADVANCES, debit: 0,
            credit: preview.totals.advanceDeduction, memo: 'خصم سلف الموظفين'
        });
    }
    if (preview.totals.net > 0) {
        lines.push({
            account: ACCOUNTS.PAYROLL_PAYABLE, debit: 0,
            credit: preview.totals.net, memo: 'رواتب مستحقة الدفع'
        });
    }
    const journal = createJournal({
        date: new Date(`${preview.month}-28T12:00:00.000Z`),
        memo: `كشف رواتب ${preview.month}`,
        lines,
        refType: 'payroll', refId: runId, branchId: preview.branchId, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, year);
    next.journals.push(journal);

    for (const row of preview.rows) {
        for (const deduction of row.deductions) {
            const advance = next.employeeAdvances.find(entry => entry.id === deduction.advanceId);
            if (!advance) continue;
            // طلبات خصم الراتب المعلّقة تُستبدل بهذا الخصم الفعلي، بلا خصم مزدوج.
            for (const entry of advance.settlements || []) {
                if (entry.status !== 'pending') continue;
                entry.status = 'cancelled';
                entry.cancelledAt = new Date().toISOString();
                entry.cancelledBy = by;
                entry.cancelledReason = 'نُفّذ الخصم في كشف الرواتب';
            }
            next.counters.settlement = (next.counters.settlement || 0) + 1;
            const settlement = {
                id: newId('stl'),
                number: sequenceRef('STL', next.counters.settlement, year),
                advanceId: advance.id,
                employeeId: advance.employeeId,
                amount: deduction.amount,
                method: 'payroll',
                methodLabel: 'خصم من الراتب',
                account: null,
                date: dayKey(new Date()),
                at: new Date().toISOString(),
                notes: `خصم تلقائي — ${number}`,
                by,
                status: 'posted',
                journalId: journal.id,
                payrollRunId: runId
            };
            advance.settlements = [...(advance.settlements || []), settlement];
            const settled = (advance.settlements || [])
                .filter(entry => entry.status === 'posted')
                .reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);
            advance.status = settled >= advance.amount ? 'settled' : 'partially_settled';
            history(advance, 'advance.payroll_deduction', by, `${settlement.number} • ${(deduction.amount / 100).toFixed(2)}`);
        }
    }

    const run = {
        id: runId,
        number,
        month: preview.month,
        branchId: preview.branchId,
        // كشف صافيه صفر (استهلكته السلف) لا يحتاج صرفاً نقدياً؛ يُغلق كمدفوع.
        status: preview.totals.net > 0 ? 'posted' : 'paid',
        paidAt: preview.totals.net > 0 ? null : new Date().toISOString(),
        rows: preview.rows,
        totals: preview.totals,
        journalId: journal.id,
        paidAmount: 0,
        remaining: preview.totals.net,
        createdAt: new Date().toISOString(),
        createdBy: by,
        token: token || null
    };
    next.payrollRuns = [run, ...(next.payrollRuns || [])];
    audit(next, {
        action: 'payroll.run', entity: 'payrollRun', entityId: run.id, by,
        detail: `${number} • ${preview.month} • صافي ${preview.totals.net}`
    });
    return { state: next, run, journal, duplicate: false };
}

/**
 * صرف صافي كشف الرواتب من حساب دفع محدد.
 * يُنشئ قيداً منفصلاً (مدين 2200 / دائن حساب الدفع)، ولا يعيد الاعتراف بالمصروف.
 */
export function payPayrollRun(state, runId, {
    paymentAccount = ACCOUNTS.BANK, date = null, by = 'manager', token = null
} = {}) {
    const current = (state.payrollRuns || []).find(run => run.id === runId);
    if (!current) throw bad('كشف الرواتب غير موجود', 'PAYROLL_NOT_FOUND');
    if (token && current.payToken === token) return { state, run: current, journal: null, duplicate: true };
    if (current.status === 'paid') throw bad('كشف الرواتب مصروف بالكامل', 'PAYROLL_ALREADY_PAID');
    if (current.status !== 'posted') throw bad('حالة كشف الرواتب لا تسمح بالصرف', 'PAYROLL_NOT_POSTED');
    const remaining = Math.max(0, Math.round(Number(current.remaining ?? current.totals?.net) || 0));
    if (remaining <= 0) throw bad('لا يوجد صافٍ للصرف', 'PAYROLL_NOTHING_TO_PAY');
    const account = String(paymentAccount || ACCOUNTS.BANK);
    const paymentDate = date ? new Date(`${String(date).slice(0, 10)}T12:00:00.000Z`) : new Date();
    assertFinancialPeriodOpen(state, paymentDate, 'الفترة المالية للصرف مقفلة — لا يمكن صرف الرواتب');
    const next = clone(state);
    next.counters.journal = (next.counters.journal || 0) + 1;
    const year = Number(String(date || new Date().toISOString()).slice(0, 4)) || new Date().getFullYear();
    const journal = createJournal({
        date: paymentDate,
        memo: `صرف رواتب ${current.number}`,
        lines: [
            { account: ACCOUNTS.PAYROLL_PAYABLE, debit: remaining, credit: 0, memo: 'سداد رواتب مستحقة' },
            { account, debit: 0, credit: remaining, memo: 'صرف الرواتب' }
        ],
        refType: 'payroll_payment', refId: runId, branchId: current.branchId, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, year);
    next.journals.push(journal);
    const run = next.payrollRuns.find(entry => entry.id === runId);
    run.paidAmount = Math.round((Number(run.paidAmount) || 0) + remaining);
    run.remaining = 0;
    run.status = 'paid';
    run.paidAt = new Date().toISOString();
    run.paymentAccount = account;
    run.paymentJournalId = journal.id;
    run.payToken = token || null;
    audit(next, {
        action: 'payroll.pay', entity: 'payrollRun', entityId: run.id, by,
        detail: `${run.number} • ${remaining} → ${account}`
    });
    return { state: next, run, journal, duplicate: false };
}

export const PAYROLL_PERMISSION = PAYROLL_FEATURE;
