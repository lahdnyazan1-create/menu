import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const op = (store, id, payload, extra = {}) => [{ type: 'set', store, id, payload, ...extra }];

test('service: دورة سلفة موظف كاملة عبر API مع idempotency وقيد 1120', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await t.login();
        const member = await t.call('POST', '/api/commit', {
            idempotencyKey: 'seed-member-adv-1',
            ops: op('members', 'm1', { name: 'سالم', role: 'cashier', active: true })
        });
        assert.equal(member.status, 200);

        const created = await t.call('POST', '/api/v1/staff/advances', {
            idempotencyKey: 'staff-adv-create-1', employeeId: 'm1', amount: 50000,
            date: '2026-12-01', reason: 'سلفة اختبار', branchId: 'br1'
        });
        assert.equal(created.status, 200);
        assert.equal(created.body.advance.status, 'draft');
        const advanceId = created.body.advance.id;

        const approved = await t.call('POST', `/api/v1/staff/advances/${advanceId}/approve`, {
            idempotencyKey: 'staff-adv-approve-1'
        });
        assert.equal(approved.status, 200);
        assert.equal(approved.body.advance.status, 'approved');

        const paid = await t.call('POST', `/api/v1/staff/advances/${advanceId}/pay`, {
            idempotencyKey: 'staff-adv-pay-1', paymentAccount: '1000', date: '2026-12-02'
        });
        assert.equal(paid.status, 200);
        assert.equal(paid.body.advance.status, 'paid');
        assert.equal(paid.body.journal.lines.find(line => line.account === '1120').debit, 50000);
        assert.equal(paid.body.journal.lines.find(line => line.account === '1000').credit, 50000);

        const retry = await t.call('POST', `/api/v1/staff/advances/${advanceId}/pay`, {
            idempotencyKey: 'staff-adv-pay-1', paymentAccount: '1000', date: '2026-12-02'
        });
        assert.equal(retry.status, 200);
        assert.equal(retry.body.duplicate, true);

        const settled = await t.call('POST', `/api/v1/staff/advances/${advanceId}/settle`, {
            idempotencyKey: 'staff-adv-settle-1', amount: 20000, method: 'cash', date: '2026-12-10'
        });
        assert.equal(settled.status, 200);
        assert.equal(settled.body.advance.status, 'partially_settled');
        assert.equal(settled.body.settlement.status, 'posted');
        assert.equal(settled.body.journal.lines.find(line => line.account === '1000').debit, 20000);
        assert.equal(settled.body.journal.lines.find(line => line.account === '1120').credit, 20000);

        const payroll = await t.call('POST', `/api/v1/staff/advances/${advanceId}/settle`, {
            idempotencyKey: 'staff-adv-payroll-1', amount: 10000, method: 'payroll', date: '2026-12-11'
        });
        assert.equal(payroll.status, 200);
        assert.equal(payroll.body.settlement.status, 'pending');
        assert.equal(payroll.body.journal, null);
        assert.equal(payroll.body.advance.status, 'partially_settled');

        const state = await t.call('GET', '/api/state?since=0');
        const doc = state.body.docs.find(entry => entry.store === 'employeeAdvances' && entry.id === advanceId);
        assert.equal(doc.data.settlements.length, 2);
        assert.equal(doc.data.settlements.find(s => s.method === 'payroll').journalId, null);
    } finally {
        await t.stop();
    }
});

test('service: منع صرف سلفة غير معتمدة ومنع تجاوز الرصيد', async () => {
    const t = await bootTenant({ serviceOptions: { allowLegacyFinancialWrites: true } });
    try {
        await t.login();
        await t.call('POST', '/api/commit', {
            idempotencyKey: 'seed-member-adv-2',
            ops: op('members', 'm2', { name: 'نور', role: 'cashier', active: true })
        });
        const created = await t.call('POST', '/api/v1/staff/advances', {
            idempotencyKey: 'staff-adv-create-2', employeeId: 'm2', amount: 10000,
            date: '2026-12-01', reason: 'سلفة اختبار'
        });
        assert.equal(created.status, 200);
        const id = created.body.advance.id;
        const edited = await t.call('POST', `/api/v1/staff/advances/${id}/edit`, {
            idempotencyKey: 'staff-adv-edit-2', amount: 15000, reason: 'سلفة معدلة', date: '2026-12-02'
        });
        assert.equal(edited.status, 200);
        assert.equal(edited.body.advance.amount, 15000);
        assert.equal(edited.body.advance.status, 'draft');
        const pay = await t.call('POST', `/api/v1/staff/advances/${id}/pay`, {
            idempotencyKey: 'staff-adv-pay-2', paymentAccount: '1000'
        });
        assert.equal(pay.status, 400);
        assert.match(pay.body.message, /معتمدة/);
        await t.call('POST', `/api/v1/staff/advances/${id}/approve`, { idempotencyKey: 'staff-adv-approve-2' });
        await t.call('POST', `/api/v1/staff/advances/${id}/pay`, { idempotencyKey: 'staff-adv-pay-2b', paymentAccount: '1000' });
        const over = await t.call('POST', `/api/v1/staff/advances/${id}/settle`, {
            idempotencyKey: 'staff-adv-settle-2', amount: 20000, method: 'cash'
        });
        assert.equal(over.status, 400);
        assert.match(over.body.message, /تتجاوز/);
    } finally {
        await t.stop();
    }
});
