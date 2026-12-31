import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const set = (store, id, payload) => [{ type: 'set', store, id, payload }];

async function seed(t) {
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'cash-seed-branch', ops: set('branches', 'b1', { name: 'الفرع الرئيسي' }) })).status, 200);
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'cash-seed-settings', ops: set('settings', 'ops', { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 }) })).status, 200);
    assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'cash-seed-product', ops: set('products', 'p1', { name: 'شاورما', prices: { 'عادي': 10 }, active: true }) })).status, 200);
}

async function open(t, token = 'shift-open-token-1', openingFloat = 10000) {
    return t.call('POST', '/api/v1/shifts', { idempotencyKey: token, branchId: 'b1', openingFloat });
}

async function sale(t, token = 'cash-sale-token-1', extra = {}) {
    return t.call('POST', '/api/v1/sales', {
        idempotencyKey: token,
        branchId: 'b1',
        lines: [{ productId: 'p1', qty: 2 }],
        payments: [{ method: 'cash', amount: 2000 }],
        ...extra
    });
}

test('cash v1: فتح وردية ذرّي + replay idempotent + منع ورديتين', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const first = await open(t);
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.equal(first.body.session.status, 'open');
        assert.match(first.body.session.id, /^shift_[a-f0-9]{24}$/);

        const replay = await open(t);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.session.id, first.body.session.id);

        const second = await open(t, 'shift-open-token-2');
        assert.equal(second.status, 409);
        assert.equal(second.body.error, 'SHIFT_ALREADY_OPEN');

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(state.body.docs.filter(doc => doc.store === 'sessions' && !doc.deleted).length, 1);
    } finally { await t.stop(); }
});

test('cash v1: البيع يرتبط بالوردية المفتوحة، والوردية الغريبة تُرفض', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const opened = await open(t);
        const sessionId = opened.body.session.id;

        const s = await sale(t);
        assert.equal(s.status, 200, JSON.stringify(s.body));
        assert.equal(s.body.sale.sessionId, sessionId, 'ربط تلقائي بالوردية المفتوحة');

        const wrong = await sale(t, 'cash-sale-token-2', { sessionId: 'shift_does-not-exist' });
        assert.equal(wrong.status, 400);
        assert.equal(wrong.body.error, 'INVALID_SESSION');

        const closed = await t.call('POST', `/api/v1/shifts/${sessionId}/close`, { countedCash: 12000 });
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        const afterClose = await sale(t, 'cash-sale-token-3', { sessionId });
        assert.equal(afterClose.status, 400);
        assert.equal(afterClose.body.error, 'INVALID_SESSION');
    } finally { await t.stop(); }
});

test('cash v1: Z-report يطابق المبيعات والمدفوعات قبل الإقفال', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const opened = await open(t);
        const sessionId = opened.body.session.id;
        await sale(t, 'cash-sale-token-4');
        await sale(t, 'cash-sale-token-5', { payments: [{ method: 'card', amount: 2000 }] });

        const report = await t.call('GET', `/api/v1/shifts/${sessionId}/z-report`);
        assert.equal(report.status, 200, JSON.stringify(report.body));
        assert.equal(report.body.report, 'Z');
        assert.equal(report.body.salesCount, 2);
        assert.equal(report.body.totals.count, 2);
        assert.equal(report.body.totals.gross, 4000);
        assert.equal(report.body.totals.cashSales, 2000);
        assert.equal(report.body.totals.byMethod.card, 2000);
        assert.equal(report.body.totals.expectedCash, 12000);
        assert.equal(JSON.stringify(report.body).includes('0599'), false, 'لا بيانات عملاء في التقرير');
    } finally { await t.stop(); }
});

test('cash v1: الإقفال يحسب الفرق ويقيّد العجز بقيد متوازن، وreplay لا يضاعف', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const opened = await open(t);
        const sessionId = opened.body.session.id;
        await sale(t, 'cash-sale-token-6');

        const closed = await t.call('POST', `/api/v1/shifts/${sessionId}/close`, { countedCash: 11500, notes: 'عجز 5' });
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.equal(closed.body.session.status, 'closed');
        assert.equal(closed.body.session.expectedCash, 12000);
        assert.equal(closed.body.session.variance, -500);
        assert.equal(closed.body.session.salesCount, 1);
        assert.ok(closed.body.session.journalId);

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        const journals = state.body.docs.filter(doc => doc.store === 'journals' && !doc.deleted).map(doc => doc.data);
        const shiftJournal = journals.find(journal => journal.refId === sessionId);
        assert.ok(shiftJournal, 'قيد تسوية الصندوق مطلوب');
        const balance = shiftJournal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
        assert.equal(balance, 0, 'قيد الفرق متوازن');

        const replay = await t.call('POST', `/api/v1/shifts/${sessionId}/close`, { countedCash: 99999 });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        const report = await t.call('GET', `/api/v1/shifts/${sessionId}/z-report`);
        assert.equal(report.body.totals.count, 1);
    } finally { await t.stop(); }
});

test('cash v1: الصلاحيات تُفرض على السيرفر (كاشير لا يفتح/يقرأ/يقفل)', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const opened = await open(t);
        const sessionId = opened.body.session.id;
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-shift@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-shift@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await open(t, 'shift-open-cashier')).status, 403);
        assert.equal((await t.call('GET', `/api/v1/shifts/${sessionId}/z-report`)).status, 403);
        assert.equal((await t.call('POST', `/api/v1/shifts/${sessionId}/close`, { countedCash: 12000 })).status, 403);
    } finally { await t.stop(); }
});

test('cash v1: مدخلات غير صالحة تُرفض بلا كتابة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const noToken = await t.call('POST', '/api/v1/shifts', { branchId: 'b1', openingFloat: 100 });
        assert.equal(noToken.status, 400);
        assert.equal(noToken.body.error, 'IDEMPOTENCY_KEY_REQUIRED');
        const noBranch = await t.call('POST', '/api/v1/shifts', { idempotencyKey: 'shift-open-bad', branchId: 'ghost' });
        assert.equal(noBranch.status, 400);
        assert.equal(noBranch.body.error, 'UNKNOWN_BRANCH');
        assert.equal((await t.call('GET', '/api/v1/shifts/ghost/z-report')).status, 404);

        const opened = await open(t);
        assert.equal(opened.status, 200);
        const badCount = await t.call('POST', `/api/v1/shifts/${opened.body.session.id}/close`, { countedCash: -1 });
        assert.equal(badCount.status, 400);
        assert.equal(badCount.body.error, 'INVALID_COUNTED_CASH');
        const report = await t.call('GET', `/api/v1/shifts/${opened.body.session.id}/z-report`);
        assert.equal(report.body.session.status, 'open', 'لم تُقفل الوردية');
    } finally { await t.stop(); }
});

test('cash v1: حركة نقدية صريحة داخل الوردية تُقيّد وتُحتسب في Z بلا تكرار', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const opened = await open(t);
        const sessionId = opened.body.session.id;
        await sale(t, 'cash-sale-movement-1');

        const out = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-out-token-1',
            direction: 'out', amount: 3000, counterAccount: '1020', memo: 'إيداع بنكي يومي'
        });
        assert.equal(out.status, 200, JSON.stringify(out.body));
        assert.equal(out.body.journal.refType, 'shift_cash');
        assert.equal(out.body.journal.refId, sessionId);
        const balance = out.body.journal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
        assert.equal(balance, 0, 'قيد الحركة النقدية متوازن');

        const replay = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-out-token-1',
            direction: 'out', amount: 3000, counterAccount: '1020', memo: 'إيداع بنكي يومي'
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.journal.id, out.body.journal.id);

        const cashIn = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-in-token-1',
            direction: 'in', amount: 500, counterAccount: '3000', memo: 'إيداع مالك'
        });
        assert.equal(cashIn.status, 200, JSON.stringify(cashIn.body));

        const report = await t.call('GET', `/api/v1/shifts/${sessionId}/z-report`);
        assert.equal(report.status, 200, JSON.stringify(report.body));
        assert.equal(report.body.totals.cashOut, 3000);
        assert.equal(report.body.totals.cashIn, 500);
        // 10000 عهدة + 2000 مبيعات نقدية - 3000 سحب + 500 إيداع
        assert.equal(report.body.totals.expectedCash, 9500);

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        const movements = state.body.docs
            .filter(doc => doc.store === 'journals' && !doc.deleted)
            .map(doc => doc.data)
            .filter(journal => journal.refType === 'shift_cash');
        assert.equal(movements.length, 2, 'replay لا يضاعف القيد');

        const closed = await t.call('POST', `/api/v1/shifts/${sessionId}/close`, { countedCash: 9500 });
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.equal(closed.body.session.variance, 0);
        assert.equal(closed.body.session.cashOut, 3000);
    } finally { await t.stop(); }
});

test('cash v1: حركة نقدية ترفض حساب الصندوق/المبلغ الصفري/الوردية المقفلة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const opened = await open(t);
        const sessionId = opened.body.session.id;
        const cashAccount = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-bad-1', direction: 'out', amount: 100,
            counterAccount: '1000', memo: 'محاولة خاطئة'
        });
        assert.equal(cashAccount.status, 400);
        assert.match(cashAccount.body.message, /الصندوق/);
        const zero = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-bad-2', direction: 'out', amount: 0,
            counterAccount: '1020', memo: 'صفر'
        });
        assert.equal(zero.status, 400);
        assert.equal(zero.body.error, 'INVALID_AMOUNT');
        const noMemo = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-bad-3', direction: 'out', amount: 100,
            counterAccount: '1020', memo: ''
        });
        assert.equal(noMemo.status, 400);
        assert.equal(noMemo.body.error, 'INVALID_INPUT');
        await t.call('POST', `/api/v1/shifts/${sessionId}/close`, { countedCash: 10000 });
        const afterClose = await t.call('POST', `/api/v1/shifts/${sessionId}/cash`, {
            idempotencyKey: 'shift-cash-bad-4', direction: 'out', amount: 100,
            counterAccount: '1020', memo: 'بعد الإقفال'
        });
        assert.equal(afterClose.status, 400);
        assert.match(afterClose.body.message, /مغلقة/);
    } finally { await t.stop(); }
});
