import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoState } from '../js/ops/data/seed.js';
import { trialBalance, balanceSheet, incomeStatement, vatReport, accountBalance } from '../js/ops/domain/ledger.js';
import { ACCOUNTS } from '../js/ops/domain/coa.js';

const state = buildDemoState();

test('seed: بيانات تجريبية متماسكة وسريعة', () => {
    assert.ok(state.sales.length > 300, `عدد الفواتير ${state.sales.length}`);
    assert.ok(state.branches.length === 3);
    assert.ok(state.customers.length > 10);
    assert.equal(state.meta.demo, true);
    assert.equal(state.meta.daysGenerated, 21);
    assert.equal(state.tenant.slug, 'dar-alsham');
});

test('seed: كل فاتورة مرتبطة بقيد ومخزون ومؤشرات صحيحة', () => {
    const journalIds = new Set(state.journals.map(j => j.id));
    for (const sale of state.sales) {
        assert.ok(journalIds.has(sale.journalId), `فاتورة بلا قيد: ${sale.number}`);
        assert.ok(sale.total > 0);
        assert.equal(sale.taxTotal >= 0, true);
        assert.ok(['paid', 'open', 'refunded', 'partial_refund'].includes(sale.status));
    }
    assert.equal(state.stockMoves.length > 1000, true);
    // لا كميات سالبة في الأرصدة
    for (const level of state.levels) {
        assert.ok(level.qty >= 0, `رصيد سالب: ${level.itemId} في ${level.branchId}`);
        assert.ok(Number.isInteger(level.qty) || level.qty > 0);
    }
});

test('seed: الدفاتر متوازنة والإيراد يطابق الفواتير', () => {
    const tb = trialBalance(state.journals, state.accounts);
    assert.equal(tb.balanced, true);
    const bs = balanceSheet(state.journals, state.accounts, { asOf: new Date() });
    assert.equal(bs.balanced, true);
    assert.equal(accountBalance(state.journals, state.accounts, '9999'), 0, 'لا فروقات ترحيل');

    const sales = state.sales.filter(s => s.status !== 'void');
    const total = sales.reduce((a, s) => a + s.total, 0);
    const tax = sales.reduce((a, s) => a + s.taxTotal, 0);
    const tips = sales.reduce((a, s) => a + (s.tip || 0), 0);
    const delivery = sales.reduce((a, s) => a + (s.deliveryFee || 0), 0);
    const pl = incomeStatement(state.journals, state.accounts, {});
    // إجمالي الفواتير = إيراد الطعام + الضريبة + التوصيل + البقشيش
    assert.equal(total, pl.revenue + tax + tips);
    assert.ok(delivery > 0);
    assert.ok(pl.cogs > 0 && pl.netProfit > 0);
});

test('seed: تقرير الضريبة متسق', () => {
    const sales = state.sales.filter(s => s.status !== 'void');
    const expectedOutput = sales.reduce((a, s) => a + s.taxTotal, 0);
    const vat = vatReport(state.journals, state.accounts, {});
    assert.equal(vat.outputVat, expectedOutput);
    assert.ok(vat.inputVat > 0);
    assert.equal(vat.due, vat.outputVat - vat.inputVat);
});

test('seed: التوصيل والسائقون متسقون', () => {
    assert.ok(state.deliveries.length > 50);
    const saleIds = new Set(state.sales.map(s => s.id));
    for (const d of state.deliveries) {
        assert.ok(saleIds.has(d.saleId), 'توصيل بلا فاتورة');
        assert.ok(d.orderTotal > 0);
        if (d.status === 'delivered') assert.ok(d.deliveredAt);
    }
    for (const driver of state.drivers) {
        assert.ok(driver.cashOnHand >= 0);
        assert.ok(driver.earningsPending >= 0);
    }
});
