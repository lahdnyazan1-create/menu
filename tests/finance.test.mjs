import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoState } from '../js/ops/data/seed.js';
import { mergeChartOfAccounts, DEFAULT_COA, ACCOUNTS } from '../js/ops/domain/coa.js';
import {
    createFinancialAccount, updateFinancialAccount, toggleFinancialAccount, financialAccountsOverview,
    financialAccountBalance, createTransfer, approveTransfer, cancelTransfer, recordWalletFee
} from '../js/ops/domain/financial-accounts.js';
import {
    parseStatementCsv, buildReconciliation, saveReconciliation, manualMatch, recordVariance,
    closeReconciliation, reconciliationReport, unmatch
} from '../js/ops/domain/reconciliation.js';
import {
    ensureFinancialPeriods, closeFinancialPeriod, reopenFinancialPeriod, assertFinancialPeriodOpen,
    periodPreflight
} from '../js/ops/domain/periods.js';
import { saveCostCenter, saveAllocation, costCenterReport } from '../js/ops/domain/cost-centers.js';
import { unifiedFinanceReport, cashFlowReport } from '../js/ops/domain/finance-reports.js';

function balanced(state) {
    return (state.journals || []).every(journal => {
        const debit = (journal.lines || []).reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
        const credit = (journal.lines || []).reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
        return debit === credit;
    });
}

function cleanState() {
    const state = buildDemoState();
    state.sessions = [];
    state.sales = [];
    state.financialPeriods = ensureFinancialPeriods(state, new Date().getFullYear());
    return state;
}

test('الدفعات السابقة: 1120 موجود في دليل الحسابات للمستأجرين القدامى', () => {
    const merged = mergeChartOfAccounts([{ code: '1000', name: 'صندوق مخصص' }]);
    assert.ok(merged.some(account => account.code === '1120'));
    assert.ok(DEFAULT_COA.some(account => account.code === '1120'));
    assert.equal(ACCOUNTS.EMPLOYEE_ADVANCES, '1120');
});

test('حساب مالي: الرصيد من القيود، والافتتاحي متوازن، ومنع تغيير الربط بعد الحركة', () => {
    let state = cleanState();
    const created = createFinancialAccount(state, {
        name: 'صندوق فرعي', code: 'CASH2', kind: 'cash', glAccount: '1090',
        glAccountName: 'صندوق فرعي', openingBalance: 100000, by: 'tester'
    });
    state = created.state;
    assert.ok(created.account.openingJournalId);
    assert.equal(financialAccountBalance(state, created.account), 100000);
    assert.equal(financialAccountsOverview(state).accounts.find(account => account.id === created.account.id).balance, 100000);
    assert.ok(balanced(state));
    assert.throws(() => updateFinancialAccount(state, created.account.id, { glAccount: '1000' }), /بعد وجود حركات/);
});

test('تحويل مؤكد: متوازن، عمولة على 5400، والأرصدة تنعكس', () => {
    let state = cleanState();
    const bankBefore = financialAccountBalance(state, { glAccount: '1010' });
    const created = createFinancialAccount(state, {
        name: 'صندوق فرعي', code: 'CASH2', kind: 'cash', glAccount: '1090',
        glAccountName: 'صندوق فرعي', openingBalance: 100000, by: 'tester'
    });
    state = created.state;
    const result = createTransfer(state, {
        fromAccountId: created.account.id, toAccountId: 'fa_bank', amount: 25000, fee: 500,
        date: new Date().toISOString().slice(0, 10), reference: 'TRX-1', by: 'tester'
    });
    state = result.state;
    assert.equal(financialAccountBalance(state, created.account), 74500);
    assert.equal(financialAccountBalance(state, { glAccount: '1010' }), bankBefore + 25000);
    assert.equal(financialAccountBalance(state, { glAccount: '5400' }) - financialAccountBalance(cleanState(), { glAccount: '5400' }), 500);
    assert.ok(balanced(state));
    assert.equal(result.transfer.status, 'posted');
});

test('تحويل معلّق: يمر عبر 1290، لا يصبح مكتملاً حتى الاعتماد، والإلغاء يعكس', () => {
    let state = cleanState();
    const beforeBank = financialAccountBalance(state, state.financialAccounts.find(account => account.id === 'fa_bank') || { glAccount: '1010' });
    const pending = createTransfer(state, {
        fromAccountId: 'fa_bank', toAccountId: 'fa_cash', amount: 10000,
        status: 'pending', date: new Date().toISOString().slice(0, 10), by: 'tester'
    });
    state = pending.state;
    assert.equal(pending.transfer.status, 'pending');
    assert.ok(financialAccountBalance(state, { glAccount: '1290' }) >= 10000);
    assert.equal(financialAccountBalance(state, { glAccount: '1010' }), beforeBank - 10000);
    const approved = approveTransfer(state, pending.transfer.id, { by: 'manager' });
    state = approved.state;
    assert.equal(approved.transfer.status, 'posted');
    assert.equal(financialAccountBalance(state, { glAccount: '1290' }), 0);
    assert.ok(balanced(state));

    const posted = createTransfer(state, {
        fromAccountId: 'fa_cash', toAccountId: 'fa_bank', amount: 5000,
        date: new Date().toISOString().slice(0, 10), by: 'tester'
    });
    state = posted.state;
    const cancelled = cancelTransfer(state, posted.transfer.id, { by: 'manager', reason: 'خطأ إدخال موثق' });
    assert.equal(cancelled.transfer.status, 'cancelled');
    assert.ok(balanced(cancelled.state));
});

test('تعطيل الحساب يمنع العملية الجديدة ولا يحذف الحركات', () => {
    let state = cleanState();
    const created = createFinancialAccount(state, {
        name: 'محفظة فرعية', code: 'W2', kind: 'wallet', glAccount: '1095',
        glAccountName: 'محفظة فرعية', openingBalance: 50000, by: 'tester'
    });
    state = created.state;
    const disabled = toggleFinancialAccount(state, created.account.id, { active: false });
    assert.throws(() => createTransfer(disabled.state, {
        fromAccountId: created.account.id, toAccountId: 'fa_cash', amount: 1000,
        date: new Date().toISOString().slice(0, 10)
    }), /معطّل/);
    assert.equal(financialAccountBalance(disabled.state, created.account), 50000);
});

test('كشف CSV: أعمدة عربية وتوجيه debit/credit', () => {
    const parsed = parseStatementCsv('التاريخ,البيان,المبلغ,الاتجاه,المرجع\n2026-01-02,إيداع,150.00,credit,R-1\n2026-01-03,سحب,20.50,debit,R-2\n');
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].amount, 15000);
    assert.equal(parsed.rows[0].direction, 'credit');
    assert.equal(parsed.rows[1].direction, 'debit');
});

test('مطابقة: آلي فقط عند الاتفاق، فرق بلا قيد تلقائي، وقيد صريح عند الطلب', () => {
    let state = cleanState();
    const created = createFinancialAccount(state, {
        name: 'بنك مطابقة', code: 'RBANK', kind: 'bank', glAccount: '1096',
        glAccountName: 'بنك مطابقة', openingBalance: 100000, by: 'tester'
    });
    state = created.state;
    const day = new Date().toISOString().slice(0, 10);
    const built = buildReconciliation(state, {
        accountId: created.account.id,
        csv: `date,description,amount,direction,ref\n${day},إيداع افتتاحي,1000.00,debit,${created.account.openingJournalId}\n`,
        from: day, to: day, by: 'tester'
    });
    assert.equal(built.autoMatched, 1);
    state = saveReconciliation(state, built.reconciliation);
    let record = state.reconciliations[0];
    let report = reconciliationReport(state, record);
    assert.equal(report.finalDifference, 0);
    assert.equal(report.canClose, true);

    const fee = buildReconciliation(state, {
        accountId: created.account.id,
        rows: [{ date: day, description: 'عمولة بنك', amount: 500, direction: 'credit' }],
        from: day, to: day, by: 'tester'
    });
    state = saveReconciliation(state, fee.reconciliation);
    record = state.reconciliations[0];
    const journalsBefore = state.journals.length;
    const writtenOff = recordVariance(state, record.id, {
        type: 'bank_fee', externalRowId: record.rows[0].id, amount: 500,
        note: 'عمولة موثقة من كشف البنك', action: 'write_off', by: 'tester'
    });
    state = writtenOff.state;
    assert.equal(state.journals.length, journalsBefore);
    assert.equal(state.reconciliations[0].variances[0].status, 'resolved');
    const closed = closeReconciliation(state, record.id, { by: 'tester' });
    assert.equal(closed.reconciliations[0].status, 'closed');

    const explicitBuilt = buildReconciliation(state, {
        accountId: created.account.id,
        rows: [{ date: day, description: 'عمولة أخرى', amount: 300, direction: 'credit' }],
        from: day, to: day, by: 'tester'
    });
    state = saveReconciliation(state, explicitBuilt.reconciliation);
    const second = state.reconciliations[0];
    const explicit = recordVariance(state, second.id, {
        type: 'bank_fee', externalRowId: second.rows[0].id, amount: 300,
        note: 'عمولة موثقة من كشف البنك', action: 'create_journal', contraAccount: '5400',
        createJournalEntry: true, date: day, by: 'tester'
    });
    state = explicit.state;
    assert.equal(state.journals.length, journalsBefore + 1);
    assert.ok(balanced(state));
    assert.equal(closeReconciliation(state, second.id, { by: 'tester' }).reconciliations[0].status, 'closed');
});

test('مطابقة جزئية وفك مطابقة بسبب موثق', () => {
    let state = cleanState();
    const created = createFinancialAccount(state, {
        name: 'بنك جزئي', code: 'PBANK', kind: 'bank', glAccount: '1097',
        glAccountName: 'بنك جزئي', openingBalance: 100000, by: 'tester'
    });
    state = created.state;
    const day = new Date().toISOString().slice(0, 10);
    const built = buildReconciliation(state, {
        accountId: created.account.id,
        rows: [{ date: day, description: 'إيداع ناقص', amount: 120000, direction: 'debit' }],
        from: day, to: day, by: 'tester'
    });
    state = saveReconciliation(state, built.reconciliation);
    const record = state.reconciliations[0];
    const internal = record.internals.find(row => row.amount === 100000);
    assert.ok(internal);
    state = manualMatch(state, record.id, record.rows[0].id, { internalIds: [internal.id], partial: true, reason: 'فرق 200 موثق', by: 'tester' });
    assert.equal(state.reconciliations[0].rows[0].status, 'partial');
    assert.equal(state.reconciliations[0].rows[0].difference, 20000);
    state = unmatch(state, record.id, record.rows[0].id, { reason: 'مراجعة ثانية للصف', by: 'tester' });
    assert.equal(state.reconciliations[0].rows[0].status, 'unmatched');
});

test('الفترات: إقفال يمنع الترحيل، استثناء موثق يسمح، وإعادة فتح محكومة', () => {
    let state = cleanState();
    const day = new Date().toISOString().slice(0, 10);
    const period = state.financialPeriods.find(item => item.from <= day && item.to >= day);
    assert.ok(period);
    assert.doesNotThrow(() => assertFinancialPeriodOpen(state, new Date(`${day}T12:00:00`)));
    const closed = closeFinancialPeriod(state, period.id, {
        by: 'manager', reason: 'إقفال شهري',
        exceptionReason: 'استثناء معتمد: ورديات قائمة قيد المراجعة'
    });
    state = closed;
    assert.throws(() => assertFinancialPeriodOpen(state, new Date(`${day}T12:00:00`)), /مقفلة/);
    assert.equal(periodPreflight(state, state.financialPeriods.find(item => item.id === period.id)).issues.some(issue => issue.code === 'OPEN_SHIFTS'), false);
    const reopened = reopenFinancialPeriod(state, period.id, { by: 'manager', reason: 'تصحيح قيد موثق بعد المراجعة' });
    assert.equal(reopened.financialPeriods.find(item => item.id === period.id).status, 'reopened');
    assert.doesNotThrow(() => assertFinancialPeriodOpen(reopened, new Date(`${day}T12:00:00`)));
});

test('مراكز التكلفة: توزيع تحليلي 60/40 دون تغيير القيد الأصلي', () => {
    let state = cleanState();
    state = saveCostCenter(state, { name: 'المطبخ', code: 'KITCHEN' });
    state = saveCostCenter(state, { name: 'الصالة', code: 'HALL' });
    const kitchen = state.costCenters.find(center => center.code === 'KITCHEN');
    const hall = state.costCenters.find(center => center.code === 'HALL');
    const journal = {
        id: 'JV-TEST-CC', date: new Date().toISOString().slice(0, 10), status: 'posted',
        memo: 'مصروف مطبخ', refType: 'expense',
        lines: [
            { account: '5800', debit: 10000, credit: 0, costCenterId: kitchen.id },
            { account: '1000', debit: 0, credit: 10000 }
        ]
    };
    state = { ...state, journals: [...state.journals, journal] };
    state = saveAllocation(state, {
        sourceCenterId: kitchen.id, method: 'percent',
        targets: [{ costCenterId: kitchen.id, value: 6000 }, { costCenterId: hall.id, value: 4000 }],
        by: 'tester'
    });
    const report = costCenterReport(state, { from: journal.date, to: journal.date });
    const kitchenRow = report.rows.find(row => row.costCenterId === kitchen.id);
    const hallRow = report.rows.find(row => row.costCenterId === hall.id);
    assert.equal(kitchenRow.directExpenses, 10000);
    assert.equal(kitchenRow.allocatedExpenses, 6000);
    assert.equal(hallRow.allocatedExpenses, 4000);
    assert.equal(kitchenRow.totalExpenses + hallRow.totalExpenses, 20000);
    assert.equal(state.journals.find(item => item.id === 'JV-TEST-CC').lines[0].debit, 10000);
});

test('تقارير موحدة: التحويل الداخلي لا يتكرر في التدفق النقدي', () => {
    let state = cleanState();
    const created = createFinancialAccount(state, {
        name: 'صندوق تدفق', code: 'FLOW', kind: 'cash', glAccount: '1098',
        glAccountName: 'صندوق تدفق', openingBalance: 100000, by: 'tester'
    });
    state = created.state;
    const transfer = createTransfer(state, {
        fromAccountId: created.account.id, toAccountId: 'fa_bank', amount: 10000, fee: 200,
        date: new Date().toISOString().slice(0, 10), by: 'tester'
    });
    state = transfer.state;
    const day = new Date().toISOString().slice(0, 10);
    const flow = cashFlowReport(state, { from: day, to: day });
    assert.ok(flow.internalTransfersExcluded >= 1);
    assert.ok(!flow.rows.some(row => row.accountId === created.account.id && row.net === -10200));
    const report = unifiedFinanceReport(state, { from: day, to: day });
    assert.equal(report.transfers.totals.fees, 200);
    assert.ok(report.commissions.total >= 200);
});
