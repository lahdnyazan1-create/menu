import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createEmptyState
} from '../js/ops/domain/operations.js';
import {
    createEmployeeAdvance, approveEmployeeAdvance, payEmployeeAdvance,
    settleEmployeeAdvance, cancelEmployeeAdvance, employeeAdvanceSummary,
    employeeStatement, advanceOutstanding
} from '../js/ops/domain/employee-advances.js';
import { calculateFees, normalizeFee, feeReport } from '../js/ops/domain/fees.js';
import { priceCart, buildSale } from '../js/ops/domain/sales.js';
import { journalForSale, trialBalance } from '../js/ops/domain/ledger.js';
import { ACCOUNTS } from '../js/ops/domain/coa.js';

function makeState() {
    const state = createEmptyState({ slug: 'adv-fees', name: 'مطعم اختبار' });
    state.settings = { ...state.settings, vatRate: 10, taxMode: 'exclusive', roundTo: 0, serviceChargePct: 10 };
    state.branches = [{ id: 'br1', name: 'الرئيسي', active: true }, { id: 'br2', name: 'الفرع الثاني', active: true }];
    state.members = [{ id: 'm1', name: 'سالم', role: 'cashier', active: true }];
    return state;
}

function balanced(journal) {
    const debit = journal.lines.reduce((total, line) => total + line.debit, 0);
    const credit = journal.lines.reduce((total, line) => total + line.credit, 0);
    assert.equal(debit, credit);
}

test('سلف: الصرف أصل 1120 وليس مصروفاً، والتسويات تتراكم', () => {
    let state = makeState();
    let result = createEmployeeAdvance(state, { employeeId: 'm1', amount: 50000, reason: 'سلفة', date: '2026-12-01' });
    assert.equal(result.advance.status, 'draft');
    state = result.state;

    result = approveEmployeeAdvance(state, result.advance.id, { by: 'manager' });
    assert.equal(result.advance.status, 'approved');
    state = result.state;

    result = payEmployeeAdvance(state, result.advance.id, { paymentAccount: ACCOUNTS.CASH, date: '2026-12-02', by: 'cashier' });
    state = result.state;
    assert.equal(result.advance.status, 'paid');
    balanced(result.journal);
    assert.equal(result.journal.lines.find(line => line.account === ACCOUNTS.EMPLOYEE_ADVANCES).debit, 50000);
    assert.equal(result.journal.lines.find(line => line.account === ACCOUNTS.CASH).credit, 50000);
    assert.equal(result.journal.lines.some(line => line.account === ACCOUNTS.PAYROLL), false);

    result = settleEmployeeAdvance(state, result.advance.id, { amount: 20000, method: 'cash', date: '2026-12-10', by: 'cashier' });
    state = result.state;
    assert.equal(result.advance.status, 'partially_settled');
    assert.equal(advanceOutstanding(result.advance), 30000);
    balanced(result.journal);

    result = settleEmployeeAdvance(state, result.advance.id, { amount: 10000, method: 'payroll', by: 'cashier' });
    state = result.state;
    const summary = employeeAdvanceSummary(state, 'm1');
    assert.equal(summary.pending, 10000);
    assert.equal(summary.outstanding, 30000);
    assert.equal(state.journals.length, 2, 'خصم الراتب المعلّق لا يُنشئ قيداً وهمياً');

    result = settleEmployeeAdvance(state, result.advance.id, { amount: 30000, method: 'admin', notes: 'إعدام موثق بقرار إداري', by: 'manager', approvedBy: 'manager' });
    state = result.state;
    assert.equal(result.advance.status, 'settled');
    assert.equal(employeeAdvanceSummary(state, 'm1').outstanding, 0);
    const statement = employeeStatement(state, 'm1');
    assert.equal(statement.balance, 0);
    assert.equal(statement.rows[0].type, 'advance');
});

test('سلف: التحولات المحظورة والتكرار لا تُنتج قيوداً مزدوجة', () => {
    let state = makeState();
    let result = createEmployeeAdvance(state, { employeeId: 'm1', amount: 10000, reason: 'سلفة' });
    state = result.state;
    assert.throws(() => payEmployeeAdvance(state, result.advance.id, { paymentAccount: ACCOUNTS.CASH }), /غير معتمدة/);
    result = approveEmployeeAdvance(state, result.advance.id, { by: 'manager' });
    state = result.state;
    result = payEmployeeAdvance(state, result.advance.id, { paymentAccount: ACCOUNTS.CASH, token: 'pay-token-12345678' });
    state = result.state;
    const journals = state.journals.length;
    const duplicate = payEmployeeAdvance(state, result.advance.id, { paymentAccount: ACCOUNTS.CASH, token: 'pay-token-12345678' });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.state.journals.length, journals);
    assert.throws(() => settleEmployeeAdvance(state, result.advance.id, { amount: 20000, method: 'cash' }), /تتجاوز/);
    assert.throws(() => cancelEmployeeAdvance(state, result.advance.id, { by: 'manager' }), /استخدم تسوية/);
    assert.throws(() => settleEmployeeAdvance(state, result.advance.id, { amount: 1000, method: 'admin', notes: '' }), /سبباً/);
    assert.throws(() => createEmployeeAdvance(state, { employeeId: 'missing', amount: 1000, reason: 'سلفة' }), /غير موجود/);
});

test('رسوم: الحساب والنطاق والإعفاء ومنع الازدواج', () => {
    const percent = normalizeFee({ code: 'PACK', name: 'تغليف', kind: 'collected', method: 'percent', value: 2, taxable: true, account: ACCOUNTS.FEE_REVENUE });
    const perItem = normalizeFee({ code: 'PREP', name: 'تحضير', kind: 'collected', method: 'per_item', value: 100, taxable: false, account: ACCOUNTS.FEE_REVENUE });
    const branchOnly = normalizeFee({ code: 'BR2', name: 'رسم فرع', kind: 'cost', method: 'fixed', value: 500, account: ACCOUNTS.MISC, offsetAccount: ACCOUNTS.PAYABLE, branches: ['br2'] });
    const result = calculateFees([percent, perItem, branchOnly], {
        branchId: 'br1', channel: 'takeaway', netSubtotal: 10000, itemCount: 3, unitCount: 5
    });
    assert.equal(result.collected.length, 2);
    assert.equal(result.total, 500);
    assert.equal(result.costs.length, 0);
    const branchResult = calculateFees([branchOnly], { branchId: 'br2', channel: 'takeaway', netSubtotal: 10000 });
    assert.equal(branchResult.costs.length, 1);
    assert.equal(branchResult.costTotal, 500);
});

test('رسوم: لقطة الفاتورة والقيد بلا إيراد مزدوج', () => {
    const state = makeState();
    const fee = normalizeFee({ code: 'PACK', name: 'تغليف', kind: 'collected', method: 'per_item', value: 100, taxable: true, account: ACCOUNTS.FEE_REVENUE });
    const totals = priceCart({
        lines: [{ productId: 'p1', name: 'طبق', qty: 1, unitPrice: 10000 }],
        serviceChargePct: 10
    }, { taxRate: 10, taxMode: 'exclusive', fees: [fee], feeContext: { branchId: 'br1', channel: 'takeaway' } });
    assert.equal(totals.serviceCharge, 1000);
    assert.equal(totals.feeTotal, 1100);
    assert.equal(totals.taxTotal, 1110);
    assert.equal(totals.total, 12210);
    const sale = buildSale({ totals, cart: { channel: 'takeaway' }, meta: {
        number: 'S-1', branchId: 'br1', status: 'paid',
        payments: [{ method: 'cash', amount: totals.total }]
    } });
    assert.equal(sale.fees.length, 2);
    const lines = journalForSale(sale, { accounts: state.accounts, vatRate: 10 });
    const service = lines.find(line => line.account === ACCOUNTS.SERVICE_REVENUE);
    const feeRevenue = lines.find(line => line.account === ACCOUNTS.FEE_REVENUE);
    assert.equal(service.credit, 1000);
    assert.equal(feeRevenue.credit, 100);
    assert.equal(lines.reduce((total, line) => total + line.debit - line.credit, 0), 0);
    const report = feeReport([sale], { from: '2000-01-01', to: '2100-01-01' });
    assert.equal(report.totals.collected, 1100);
    assert.equal(report.totals.net, 1100);
    const refunded = feeReport([{ ...sale, status: 'refunded' }], { from: '2000-01-01', to: '2100-01-01' });
    assert.equal(refunded.totals.collected, 0);
    assert.equal(refunded.totals.refunded, 1100);
});

test('رسوم: التكاليف لا تُضاف للفاتورة وتظهر في التقرير', () => {
    const state = makeState();
    const cost = normalizeFee({ code: 'PREP', name: 'تحضير', kind: 'cost', method: 'fixed', value: 300, account: ACCOUNTS.MISC, offsetAccount: ACCOUNTS.PAYABLE });
    const totals = priceCart({ lines: [{ productId: 'p1', name: 'طبق', qty: 1, unitPrice: 5000 }], serviceChargePct: 0 }, {
        taxRate: 10, taxMode: 'exclusive', fees: [cost], feeContext: { branchId: 'br1', channel: 'takeaway' }
    });
    assert.equal(totals.total, 5500);
    assert.equal(totals.costFeeTotal, 300);
    assert.equal(totals.fees.length, 0);
    const sale = buildSale({ totals, cart: {}, meta: { number: 'S-2', branchId: 'br1', status: 'paid', payments: [{ method: 'cash', amount: totals.total }] } });
    const lines = journalForSale(sale, { accounts: state.accounts, vatRate: 10 });
    assert.equal(lines.find(line => line.account === ACCOUNTS.MISC).debit, 300);
    assert.equal(lines.find(line => line.account === ACCOUNTS.PAYABLE).credit, 300);
    assert.equal(lines.reduce((total, line) => total + line.debit - line.credit, 0), 0);
    const report = feeReport([sale], { from: '2000-01-01', to: '2100-01-01' });
    assert.equal(report.totals.costs, 300);
    assert.equal(report.totals.net, -300);
});
