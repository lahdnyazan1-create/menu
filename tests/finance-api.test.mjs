import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const today = new Date().toISOString().slice(0, 10);
const token = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test('service: إنشاء حساب مالي وتحويل متوازن وكشف ورصيد عبر API', async () => {
    const t = await bootTenant();
    try {
        await t.login();
        const created = await t.call('POST', '/api/v1/finance/accounts', {
            idempotencyKey: token('fa-create'), name: 'صندوق اختبار', code: 'TSTCASH',
            kind: 'cash', glAccount: '1090', glAccountName: 'صندوق اختبار',
            openingBalance: 100000, currency: 'ILS'
        });
        assert.equal(created.status, 200, JSON.stringify(created.body));
        assert.equal(created.body.account.balance, undefined);
        assert.ok(created.body.account.openingJournalId);
        const accountId = created.body.account.id;

        const retry = await t.call('POST', '/api/v1/finance/accounts', {
            idempotencyKey: 'fa-create-duplicate', name: 'صندوق آخر', code: 'OTHER', kind: 'cash', glAccount: '1091', glAccountName: 'صندوق آخر'
        });
        assert.equal(retry.status, 200, JSON.stringify(retry.body));

        const list = await t.call('GET', '/api/v1/finance/accounts');
        assert.equal(list.status, 200);
        assert.ok(list.body.accounts.find(account => account.id === accountId));

        const transfer = await t.call('POST', '/api/v1/finance/transfers', {
            idempotencyKey: token('trf'), fromAccountId: accountId, toAccountId: 'fa_bank',
            amount: 25000, fee: 500, date: today, reference: 'BANK-1', reason: 'إيداع اختبار'
        });
        assert.equal(transfer.status, 200, JSON.stringify(transfer.body));
        assert.equal(transfer.body.transfer.status, 'posted');
        const balances = await t.call('GET', '/api/v1/finance/accounts');
        const account = balances.body.accounts.find(item => item.id === accountId);
        assert.equal(account.balance, 74500);
        assert.equal(balances.body.accounts.find(item => item.id === 'fa_bank').balance >= 25000, true);

        const statement = await t.call('GET', `/api/v1/finance/accounts/${accountId}/statement?from=${today}&to=${today}`);
        assert.equal(statement.status, 200);
        assert.equal(statement.body.totalIn, 100000);
        assert.equal(statement.body.totalOut, 25500);
        assert.equal(statement.body.closing, 74500);

        const disabled = await t.call('POST', `/api/v1/finance/accounts/${accountId}/toggle`, {
            idempotencyKey: token('fa-toggle'), active: false
        });
        assert.equal(disabled.status, 200);
        const blocked = await t.call('POST', '/api/v1/finance/transfers', {
            idempotencyKey: token('trf-blocked'), fromAccountId: accountId, toAccountId: 'fa_cash',
            amount: 1000, date: today
        });
        assert.equal(blocked.status, 422);
        assert.match(blocked.body.message, /معطّل/);
    } finally {
        await t.stop();
    }
});

test('service: مطابقة كشف ومعاينة، فترات، مراكز تكلفة، وتقرير موحد', async () => {
    const t = await bootTenant();
    try {
        await t.login();
        const created = await t.call('POST', '/api/v1/finance/accounts', {
            idempotencyKey: token('fa-create-2'), name: 'بنك اختبار', code: 'TSTBANK',
            kind: 'bank', glAccount: '1092', glAccountName: 'بنك اختبار', openingBalance: 50000, currency: 'ILS'
        });
        assert.equal(created.status, 200, JSON.stringify(created.body));
        const account = created.body.account;
        const csv = `date,description,amount,direction,ref\n${today},افتتاحي,500.00,debit,${account.openingJournalId}\n`;
        const preview = await t.call('POST', '/api/v1/finance/reconciliations/preview', {
            accountId: account.id, from: today, to: today, csv
        });
        assert.equal(preview.status, 200, JSON.stringify(preview.body));
        assert.equal(preview.body.preview, true);
        assert.equal(preview.body.autoMatched, 1);
        const saved = await t.call('POST', '/api/v1/finance/reconciliations', {
            idempotencyKey: token('rec'), accountId: account.id, from: today, to: today, csv
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        const recId = saved.body.reconciliation.id;
        const detail = await t.call('GET', `/api/v1/finance/reconciliations/${recId}`);
        assert.equal(detail.status, 200);
        assert.equal(detail.body.report.finalDifference, 0);
        assert.equal(detail.body.report.canClose, true);
        const closed = await t.call('POST', `/api/v1/finance/reconciliations/${recId}/close`, {
            idempotencyKey: token('rec-close')
        });
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.equal(closed.body.reconciliation.status, 'closed');

        const periodList = await t.call('GET', '/api/v1/finance/periods');
        assert.equal(periodList.status, 200);
        const ensured = await t.call('POST', '/api/v1/finance/periods/ensure', {
            idempotencyKey: token('period-ensure'), year: Number(today.slice(0, 4))
        });
        assert.equal(ensured.status, 200, JSON.stringify(ensured.body));
        const period = ensured.body.periods.find(item => item.from <= today && item.to >= today);
        assert.ok(period);
        const close = await t.call('POST', `/api/v1/finance/periods/${period.id}/close`, {
            idempotencyKey: token('period-close'), reason: 'إقفال اختبار'
        });
        assert.equal(close.status, 200, JSON.stringify(close.body));
        assert.equal(close.body.period.status, 'closed');
        const blockedJournal = await t.call('POST', '/api/v1/journals', {
            idempotencyKey: token('jv-blocked'), date: today, memo: 'قيد مرفوض',
            lines: [{ account: '1000', debit: 100, credit: 0 }, { account: '4000', debit: 0, credit: 100 }]
        });
        assert.equal(blockedJournal.status, 409);
        const reopened = await t.call('POST', `/api/v1/finance/periods/${period.id}/reopen`, {
            idempotencyKey: token('period-reopen'), reason: 'سبب إعادة فتح اختباري واضح'
        });
        assert.equal(reopened.status, 200, JSON.stringify(reopened.body));

        const center = await t.call('POST', '/api/v1/finance/cost-centers', {
            idempotencyKey: token('cc'), name: 'المطبخ', code: 'TESTKITCHEN'
        });
        assert.equal(center.status, 200, JSON.stringify(center.body));
        const alloc = await t.call('POST', '/api/v1/finance/cost-allocations', {
            idempotencyKey: token('alloc'), sourceCenterId: 'cc_testkitchen', method: 'fixed',
            targets: [{ costCenterId: 'cc_testkitchen', value: 1000 }]
        });
        assert.equal(alloc.status, 200, JSON.stringify(alloc.body));
        const report = await t.call('GET', `/api/v1/finance/reports?from=${today}&to=${today}`);
        assert.equal(report.status, 200);
        assert.ok(report.body.accounts.rows.length >= 4);
        assert.ok(Array.isArray(report.body.periods));
    } finally {
        await t.stop();
    }
});
