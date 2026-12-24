import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const lines = (amount = 5000) => [
    { account: '1000', debit: amount, credit: 0, memo: 'نقدية' },
    { account: '4000', debit: 0, credit: amount, memo: 'إيراد' }
];

async function post(t, token, body = {}) {
    return t.call('POST', '/api/v1/journals', {
        idempotencyKey: token,
        date: '2026-12-01',
        memo: 'قيد اختبار',
        lines: lines(),
        ...body
    });
}

test('accounting v1: قيد متوازن يُثبت وميزان المراجعة يتوازن', async () => {
    const t = await bootTenant();
    try {
        const created = await post(t, 'journal-create-0001');
        assert.equal(created.status, 200, JSON.stringify(created.body));
        assert.match(created.body.journal.id, /^JV-2026-/);
        assert.equal(created.body.journal.lines.reduce((sum, line) => sum + line.debit - line.credit, 0), 0);
        assert.equal(created.body.trialBalance.balanced, true);
        assert.equal(created.body.trialBalance.debit, 5000);
        assert.equal(created.body.trialBalance.credit, 5000);

        const list = await t.call('GET', '/api/v1/journals?from=2026-12-01&to=2026-12-01');
        assert.equal(list.status, 200);
        assert.equal(list.body.total, 1);
        const tb = await t.call('GET', '/api/v1/accounting/trial-balance');
        assert.equal(tb.body.rows.find(row => row.account === '1000').balance, 5000);
    } finally { await t.stop(); }
});

test('accounting v1: رفض القيد غير المتوازن والصفري والحساب المجهول بلا كتابة', async () => {
    const t = await bootTenant();
    try {
        const unbalanced = await post(t, 'journal-bad-0001', {
            lines: [{ account: '1000', debit: 5000, credit: 0 }, { account: '4000', debit: 0, credit: 4000 }]
        });
        assert.equal(unbalanced.status, 422);
        assert.equal(unbalanced.body.error, 'UNBALANCED_JOURNAL');

        const zero = await post(t, 'journal-bad-0002', { lines: [{ account: '1000', debit: 0, credit: 0 }] });
        assert.equal(zero.status, 400);
        assert.equal(zero.body.error, 'INVALID_LINE');

        const both = await post(t, 'journal-bad-0003', {
            lines: [{ account: '1000', debit: 500, credit: 500 }, { account: '4000', debit: 0, credit: 500 }]
        });
        assert.equal(both.status, 400);

        const unknown = await post(t, 'journal-bad-0004', {
            lines: [{ account: '9999', debit: 5000, credit: 0 }, { account: '4000', debit: 0, credit: 5000 }]
        });
        assert.equal(unknown.status, 400);
        assert.equal(unknown.body.error, 'UNKNOWN_ACCOUNT');
        assert.equal((await t.call('GET', '/api/v1/journals')).body.total, 0);
    } finally { await t.stop(); }
});

test('accounting v1: idempotency replay وتعارض المفتاح', async () => {
    const t = await bootTenant();
    try {
        const first = await post(t, 'journal-idem-0001');
        assert.equal(first.status, 200);
        const replay = await post(t, 'journal-idem-0001');
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        const conflict = await post(t, 'journal-idem-0001', { lines: lines(3000) });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
        assert.equal((await t.call('GET', '/api/v1/journals')).body.total, 1);
    } finally { await t.stop(); }
});

test('accounting v1: الصلاحيات — الكاشير ممنوع والمدير مسموح', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-acc@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-acc@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('GET', '/api/v1/journals')).status, 403);
        assert.equal((await post(t, 'journal-cashier-0001')).status, 403);
    } finally { await t.stop(); }

    const manager = await bootTenant();
    try {
        const created = await manager.call('POST', '/api/users', { name: 'مدير', email: 'manager-acc@example.com', role: 'manager', password: 'manager-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await manager.rawCall('POST', '/api/auth/login', { email: 'manager-acc@example.com', password: 'manager-pass-1234' });
        manager.setToken(login.body.token);
        assert.equal((await post(manager, 'journal-manager-0001')).status, 200);
    } finally { await manager.stop(); }
});

test('accounting v1: صفحات القيود والفلترة حسب الفرع', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/commit', { idempotencyKey: 'acc-branch', ops: [
            { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } }
        ] });
        for (let i = 0; i < 4; i += 1) {
            assert.equal((await post(t, `journal-page-${String(i).padStart(4, '0')}`, { branchId: 'b1' })).status, 200);
        }
        const seen = [];
        let cursor = 0;
        for (let page = 0; page < 10; page += 1) {
            const response = await t.call('GET', `/api/v1/journals?branchId=b1&limit=2&cursor=${cursor}`);
            assert.equal(response.status, 200);
            seen.push(...response.body.rows.map(row => row.id));
            cursor = response.body.nextCursor;
            if (!response.body.hasMore) break;
        }
        assert.equal(seen.length, 4);
        assert.equal(new Set(seen).size, 4);
        assert.equal((await t.call('GET', '/api/v1/journals?limit=0')).status, 400);
        assert.equal((await t.call('GET', '/api/v1/journals?branchId=ghost')).status, 400);
    } finally { await t.stop(); }
});
