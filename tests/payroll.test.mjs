import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyState } from '../js/ops/domain/operations.js';
import { previewPayroll, commitPayrollRun, payPayrollRun } from '../js/ops/domain/payroll.js';
import { createEmployeeAdvance, approveEmployeeAdvance, payEmployeeAdvance, settleEmployeeAdvance, advanceOutstanding } from '../js/ops/domain/employee-advances.js';
import { trialBalance } from '../js/ops/domain/ledger.js';
import { bootTenant } from './support/tenant-fixture.mjs';
import { resolveRolePermissions } from '../js/platform/roles.js';
import { buildDemoState } from '../js/ops/data/seed.js';
import * as staffView from '../js/ops/ui/views/staff.js';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

function makeState() {
    const state = createEmptyState({ slug: 'payroll-test', name: 'مطعم رواتب' });
    state.branches = [{ id: 'b1', name: 'الرئيسي', active: true }];
    state.members = [{
        id: 'm1', name: 'سالم', role: 'cashier', active: true, branchIds: ['b1'],
        salaryMonthly: 300000, salaryAllowances: 50000
    }];
    return state;
}

test('payroll: كشف شهري يقيد المصروف والمستحق ويصرف الصافي بلا ازدواج', () => {
    const state = makeState();
    const preview = previewPayroll(state, { month: '2026-12', branchId: 'b1' });
    assert.equal(preview.rows.length, 1);
    assert.equal(preview.totals.gross, 350000);
    assert.equal(preview.totals.net, 350000);

    const committed = commitPayrollRun(state, { month: '2026-12', branchId: 'b1', by: 'manager', token: 'pay-token-1' });
    assert.equal(committed.run.status, 'posted');
    assert.equal(committed.journal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0), 0);
    assert.equal(committed.journal.lines.find(line => line.account === '5100').debit, 350000);
    assert.equal(committed.journal.lines.find(line => line.account === '2200').credit, 350000);
    assert.equal(trialBalance(committed.state.journals, committed.state.accounts).balanced, true);

    assert.throws(() => commitPayrollRun(committed.state, {
        month: '2026-12', branchId: 'b1', by: 'manager', token: 'pay-token-2'
    }), /مسبقاً/);

    const paid = payPayrollRun(committed.state, committed.run.id, {
        paymentAccount: '1010', by: 'manager', token: 'pay-out-1'
    });
    assert.equal(paid.run.status, 'paid');
    assert.equal(paid.run.paidAmount, 350000);
    assert.equal(paid.journal.lines.find(line => line.account === '2200').debit, 350000);
    assert.equal(paid.journal.lines.find(line => line.account === '1010').credit, 350000);
    assert.equal(trialBalance(paid.state.journals, paid.state.accounts).balanced, true);

    const replayPay = payPayrollRun(paid.state, committed.run.id, { by: 'manager', token: 'pay-out-1' });
    assert.equal(replayPay.duplicate, true);
});

test('payroll: يخصم السلف المستحقة ويستبدل طلب خصم الراتب المعلّق بلا خصم مزدوج', () => {
    let state = makeState();
    const created = createEmployeeAdvance(state, {
        employeeId: 'm1', amount: 100000, reason: 'سلفة اختبار', by: 'manager', token: 'adv-token-1'
    });
    state = created.state;
    const approved = approveEmployeeAdvance(state, created.advance.id, { by: 'manager' });
    state = approved.state;
    const paid = payEmployeeAdvance(state, created.advance.id, {
        paymentAccount: '1000', by: 'manager', token: 'adv-pay-1'
    });
    state = paid.state;
    assert.equal(advanceOutstanding(state.employeeAdvances[0]), 100000);
    const pendingRequest = settleEmployeeAdvance(state, created.advance.id, {
        amount: 40000, method: 'payroll', by: 'manager'
    });
    state = pendingRequest.state;
    assert.equal(state.employeeAdvances[0].settlements.some(entry => entry.status === 'pending'), true);

    const run = commitPayrollRun(state, { month: '2027-01', branchId: 'b1', by: 'manager', token: 'pay-token-adv' });
    assert.equal(run.run.totals.advanceDeduction, 100000);
    assert.equal(run.run.totals.net, 250000);
    const advance = run.state.employeeAdvances[0];
    assert.equal(advance.status, 'settled');
    assert.equal(advanceOutstanding(advance), 0);
    const payrollSettlement = (advance.settlements || []).find(entry => entry.method === 'payroll' && entry.status === 'posted');
    assert.equal(payrollSettlement.status, 'posted');
    assert.equal(payrollSettlement.amount, 100000);
    assert.equal((advance.settlements || []).filter(entry => entry.status === 'pending').length, 0);
    assert.equal((advance.settlements || []).some(entry => entry.status === 'cancelled'), true);
    assert.equal(payrollSettlement.journalId, run.journal.id);
    assert.equal(run.journal.lines.find(line => line.account === '1120').credit, 100000);
    assert.equal(run.journal.lines.find(line => line.account === '2200').credit, 250000);
    assert.equal(trialBalance(run.state.journals, run.state.accounts).balanced, true);
});

test('payroll API: صلاحية، معاينة، ترحيل، إعادة تشغيل، وصرف', async () => {
    const t = await bootTenant();
    try {
        assert.equal((await t.call('POST', '/api/commit', {
            idempotencyKey: 'payroll-seed-branch',
            ops: set('branches', 'b1', { name: 'الرئيسي' })
        })).status, 200);
        assert.equal((await t.call('POST', '/api/commit', {
            idempotencyKey: 'payroll-seed-member',
            ops: set('members', 'm1', {
                name: 'سالم', role: 'cashier', active: true, branchIds: ['b1'],
                salaryMonthly: 300000, salaryAllowances: 50000
            })
        })).status, 200);

        const preview = await t.call('GET', '/api/v1/payroll?month=2026-12&branchId=b1');
        assert.equal(preview.status, 200, JSON.stringify(preview.body));
        assert.equal(preview.body.totals.gross, 350000);
        assert.equal(preview.body.rows[0].net, 350000);

        const badMonth = await t.call('GET', '/api/v1/payroll?month=2026-13&branchId=b1');
        assert.equal(badMonth.status, 400);

        const run = await t.call('POST', '/api/v1/payroll/run', {
            idempotencyKey: 'payroll-run-token-1', month: '2026-12', branchId: 'b1'
        });
        assert.equal(run.status, 200, JSON.stringify(run.body));
        assert.equal(run.body.run.number.startsWith('PR-2026'), true);
        assert.equal(run.body.journal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0), 0);

        const replay = await t.call('POST', '/api/v1/payroll/run', {
            idempotencyKey: 'payroll-run-token-1', month: '2026-12', branchId: 'b1'
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.run.id, run.body.run.id);

        const pay = await t.call('POST', `/api/v1/payroll/${run.body.run.id}/pay`, {
            idempotencyKey: 'payroll-pay-token-1', paymentAccount: '1010'
        });
        assert.equal(pay.status, 200, JSON.stringify(pay.body));
        assert.equal(pay.body.run.status, 'paid');

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(state.body.docs.filter(doc => doc.store === 'payrollRuns' && !doc.deleted).length, 1);
        const journals = state.body.docs.filter(doc => doc.store === 'journals' && !doc.deleted).map(doc => doc.data);
        assert.equal(journals.length, 2, 'قيد الرواتب وقيد الصرف فقط');
    } finally { await t.stop(); }
});


test('payroll: صلاحيات المدير/المحاسب تشمل الرواتب والكاشير لا', () => {
    assert.equal(resolveRolePermissions({ role: 'manager' }).includes('staff.payroll.manage'), true);
    assert.equal(resolveRolePermissions({ role: 'accountant' }).includes('staff.payroll.view'), true);
    assert.equal(resolveRolePermissions({ role: 'cashier' }).includes('staff.payroll.manage'), false);
    assert.equal(resolveRolePermissions({ role: 'owner' }).includes('staff.payroll.manage'), true);
});

test('payroll UI: تبويب الرواتب يرسم الكشف ويظهر زر الترحيل', () => {
    const state = buildDemoState();
    const member = state.members[0];
    member.salaryMonthly = 300000;
    member.salaryAllowances = 50000;
    member.branchIds = [state.branches[0].id];
    const ctx = {
        state,
        vs: { tab: 'payroll', payrollMonth: '2026-12' },
        branchId: state.branches[0].id,
        period: { from: new Date('2026-12-01'), to: new Date('2026-12-31'), label: 'ديسمبر' },
        fmt: value => (Number(value || 0) / 100).toFixed(2),
        app: { can: () => true, toast() {}, openModal() {}, closeModal() {}, rerender() {} },
        actions: {}
    };
    const html = staffView.default.render(ctx);
    assert.match(html, /شهر الكشف/);
    assert.match(html, /إجمالي الرواتب/);
    assert.match(html, /ترحيل الكشف/);
    assert.match(html, /لا يحتسب ضرائب/);
    ctx.vs.tab = 'payroll';
    ctx.state.payrollRuns = [{
        id: 'pay_1', number: 'PR-2026-0001', month: '2026-12', branchId: state.branches[0].id,
        status: 'posted', totals: { gross: 350000, net: 350000 }, paidAmount: 0, journalId: 'JV-2026-0001'
    }];
    const withRun = staffView.default.render(ctx);
    assert.match(withRun, /كشوف مرحّلة/);
    assert.match(withRun, /صرف الصافي/);
});
