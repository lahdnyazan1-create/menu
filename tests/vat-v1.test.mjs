import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

// نطاق السنة الحالية: الاختبار كان ثابتاً على 2026/2027 وكان يفشل بعد تغيّر
// ساعة النظام إلى 2027. الإقفال يجب أن يشمل تاريخ البيع الفعلي.
const YEAR = new Date().getUTCFullYear();
const YEAR_FROM = `${YEAR}-01-01`;
const YEAR_TO = `${YEAR}-12-31`;

async function seed(t) {
    const ops = [
        { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
        { type: 'set', store: 'products', id: 'p1', payload: { name: 'طبق', prices: { 'عادي': 10 }, active: true } },
        { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 17, taxMode: 'inclusive', roundTo: 0 } }
    ];
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'vat-seed', ops })).status, 200);
    const sale = await t.call('POST', '/api/v1/sales', {
        idempotencyKey: 'vat-sale-0001',
        branchId: 'b1',
        lines: [{ productId: 'p1', qty: 1 }],
        payments: [{ method: 'cash', amount: 1000 }]
    });
    assert.equal(sale.status, 200, JSON.stringify(sale.body));
}

test('vat v1: ملخص الضريبة من القيود وإقفال فترة متوازن', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const summary = await t.call('GET', `/api/v1/vat/summary?from=${YEAR_FROM}&to=${YEAR_TO}&branchId=b1`);
        assert.equal(summary.status, 200);
        assert.equal(summary.body.outputVat, 170);
        assert.equal(summary.body.inputVat, 0);
        assert.equal(summary.body.due, 170);

        const settled = await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-settle-0001', from: YEAR_FROM, to: YEAR_TO, branchId: 'b1'
        });
        assert.equal(settled.status, 200, JSON.stringify(settled.body));
        assert.equal(settled.body.period.status, 'closed');
        assert.equal(settled.body.period.due, 170);
        assert.equal(settled.body.journal.lines.reduce((sum, line) => sum + line.debit - line.credit, 0), 0);
        const tb = await t.call('GET', '/api/v1/accounting/trial-balance?branchId=b1');
        assert.equal(tb.body.balanced, true);
        const vatOutput = tb.body.rows.find(row => row.account === '2100');
        assert.equal(vatOutput.debit, 170);
        assert.equal(vatOutput.credit, 170, 'قيد الإقفال يعكس ضريبة المبيعات');
    } finally { await t.stop(); }
});

test('vat v1: منع الإقفال المكرر/المتداخل وإعادة الفتح بصلاحية', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-settle-0101', from: YEAR_FROM, to: YEAR_TO, branchId: 'b1'
        });
        assert.equal(first.status, 200);
        const overlap = await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-settle-0102', from: YEAR_FROM, to: YEAR_TO, branchId: 'b1'
        });
        assert.equal(overlap.status, 409);
        assert.equal(overlap.body.error, 'PERIOD_CLOSED');

        const reopen = await t.call('POST', `/api/v1/fiscal-periods/${first.body.period.id}/reopen`, {});
        assert.equal(reopen.status, 200);
        assert.equal(reopen.body.period.status, 'reopened');
        const retry = await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-settle-0103', from: YEAR_FROM, to: YEAR_TO, branchId: 'b1'
        });
        assert.equal(retry.status, 200, 'بعد إعادة الفتح يمكن الإقفال من جديد');
    } finally { await t.stop(); }
});

test('vat v1: لا ضريبة ← 422، والفترة غير الصالحة ← 400', async () => {
    const t = await bootTenant();
    try {
        const none = await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-empty-0001', from: YEAR_FROM, to: YEAR_TO
        });
        assert.equal(none.status, 422);
        assert.equal(none.body.error, 'NO_VAT');
        const invalid = await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-empty-0002', from: YEAR_TO, to: YEAR_FROM
        });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.body.error, 'INVALID_PERIOD');
    } finally { await t.stop(); }
});

test('vat v1: replay idempotent وتعارض المفتاح', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const body = { idempotencyKey: 'vat-idem-0001', from: YEAR_FROM, to: YEAR_TO, branchId: 'b1' };
        const first = await t.call('POST', '/api/v1/vat/settlements', body);
        assert.equal(first.status, 200);
        const replay = await t.call('POST', '/api/v1/vat/settlements', body);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        const conflict = await t.call('POST', '/api/v1/vat/settlements', { ...body, from: `${YEAR}-06-01` });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
    } finally { await t.stop(); }
});

test('vat v1: الكاشير ممنوع من إقفال الضريبة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-vat@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-vat@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/vat/summary')).status, 403);
        assert.equal((await t.call('POST', '/api/v1/vat/settlements', {
            idempotencyKey: 'vat-cashier-0001', from: YEAR_FROM, to: YEAR_TO
        })).status, 403);
    } finally { await t.stop(); }
});
