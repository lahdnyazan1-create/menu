import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createEmptyState, commitSale, createPurchaseOrder, receivePurchaseOrder,
    customerCreditSummary, supplierDueRows, supplierBalance,
    recordCustomerAdvance, applyCustomerCredit,
    recordSupplierPrepayment, applySupplierPrepayment, itemSupplierPrices
} from '../js/ops/domain/operations.js';
import { trialBalance } from '../js/ops/domain/ledger.js';
import { ACCOUNTS } from '../js/ops/domain/coa.js';
import { customerStatement } from '../js/ops/domain/sales.js';
import { DEFAULT_LOYALTY } from '../js/ops/domain/loyalty.js';

function makeState() {
    const state = createEmptyState({ slug: 'credit-test', name: 'مطعم ائتمان' });
    state.settings = {
        ...state.settings,
        vatRate: 10,
        taxMode: 'exclusive',
        roundTo: 0,
        serviceChargePct: 0,
        loyalty: { ...DEFAULT_LOYALTY }
    };
    state.branches = [{ id: 'br1', name: 'الرئيسي', active: true }];
    state.products = [{ id: 'p1', name: 'طبق', cat: 'cat1', prices: { 'عادي': 20 }, active: true }];
    state.recipes = [];
    state.levels = [];
    state.customers = [{
        id: 'c1', name: 'عميل آجل', phone: '0599000000', points: 0, totalSpend: 0,
        visits: 0, ordersCount: 0, tier: 'bronze', couponUses: {},
        creditLimit: 1500, paymentTermsDays: 15
    }];
    return state;
}

function creditDraft(over = {}) {
    return {
        branchId: 'br1',
        channel: 'takeaway',
        lines: [{ productId: 'p1', name: 'طبق', qty: 1, unitPrice: 2000, modifiers: [] }],
        payments: [{ method: 'cash', amount: 1000 }],
        allowCredit: true,
        customerId: 'c1',
        ...over
    };
}

test('ائتمان: تاريخ الاستحقاق وشروط الدفع يُحفظان على الفاتورة', () => {
    const state = makeState();
    const now = new Date('2026-12-01T10:00:00Z');
    const { state: next, sale } = commitSale(state, creditDraft(), { now });
    assert.equal(sale.due, 1200);
    assert.equal(sale.paymentTermsDays, 15);
    assert.equal(sale.dueDate, '2026-12-16');
    const statement = customerStatement(next.sales, 'c1', { now: new Date('2026-12-20T10:00:00Z') });
    assert.equal(statement.dueSales[0].dueDate, '2026-12-16');
    assert.equal(statement.dueSales[0].isOverdue, true);
    assert.equal(statement.totals.overdue, 1200);
});

test('ائتمان: البيع فوق الحد يُرفض قبل أي كتابة وحالة الأصل لا تتغير', () => {
    const state = makeState();
    const first = commitSale(state, creditDraft());
    assert.equal(first.sale.due, 1200);
    assert.equal(customerCreditSummary(first.state, 'c1').available, 300);
    assert.throws(
        () => commitSale(first.state, creditDraft()),
        /تجاوز حد الائتمان/
    );
    assert.equal(first.state.sales.length, 1);
    assert.equal(first.state.journals.length, 1);
});

test('موردون: أعمار المستحقات حسب الاستلام وشروط السداد', () => {
    const state = makeState();
    state.suppliers = [{ id: 's1', name: 'مورد', openingBalance: 0, balance: 0, paymentTermsDays: 30 }];
    state.items = [{ id: 'i1', name: 'مادة', unit: 'kg', unitCost: 1000, active: true }];
    const created = createPurchaseOrder(state, {
        supplierId: 's1', branchId: 'br1',
        lines: [{ itemId: 'i1', qty: 2, unitCost: 1000, taxPct: 0 }]
    });
    const received = receivePurchaseOrder(created.state, created.purchaseOrder.id, {
        paid: 0, paymentMethod: 'credit', by: 'test',
        now: new Date('2026-11-01T09:00:00Z')
    });
    const due = supplierDueRows(received.state, 's1', { now: new Date('2026-12-20T09:00:00Z') });
    assert.equal(due.rows.length, 1);
    assert.equal(due.rows[0].dueDate, '2026-12-01');
    assert.equal(due.rows[0].isOverdue, true);
    assert.equal(due.totals.overdue, due.totals.outstanding);
    assert.equal(due.totals.outstanding, supplierBalance(received.state, 's1'));
    const prices = itemSupplierPrices(received.state, 'i1');
    assert.equal(prices.length, 1);
    assert.equal(prices[0].lastCost, 1000);

    const prepay = recordSupplierPrepayment(received.state, {
        supplierId: 's1', amount: 1000, paymentAccount: ACCOUNTS.CASH,
        date: '2026-11-02', token: 'sup-prepay-1'
    });
    assert.equal(prepay.supplier.prepaidBalance, 1000);
    assert.equal(prepay.journal.lines.find(line => line.account === ACCOUNTS.SUPPLIER_ADVANCES).debit, 1000);
    assert.equal(supplierBalance(prepay.state, 's1'), 2200);

    const applied = applySupplierPrepayment(prepay.state, {
        supplierId: 's1', amount: 800, date: '2026-11-03', token: 'sup-prepay-apply-1'
    });
    assert.equal(applied.supplier.prepaidBalance, 200);
    assert.equal(supplierBalance(applied.state, 's1'), 1400);
    assert.equal(applied.journal.lines.find(line => line.account === ACCOUNTS.PAYABLE).debit, 800);
    assert.equal(supplierDueRows(applied.state, 's1', { now: new Date('2026-12-20T09:00:00Z') }).totals.outstanding, 1400);
    assert.equal(trialBalance(applied.state.journals, applied.state.accounts).balanced, true);
});


test('رصيد دائن: دفعة مقدمة تُقيَّد 2300 وتُخصم على فاتورة بلا حركة نقد', () => {
    const state = makeState();
    const now = new Date('2026-12-01T10:00:00Z');
    const first = commitSale(state, creditDraft(), { now });
    const advance = recordCustomerAdvance(first.state, {
        customerId: 'c1', amount: 500, paymentAccount: ACCOUNTS.CASH,
        date: '2026-12-02', token: 'adv-1', now
    });
    assert.equal(advance.customer.creditBalance, 500);
    const advJournal = advance.journal;
    assert.equal(advJournal.lines.find(line => line.account === ACCOUNTS.GIFT_CARD_LIABILITY).credit, 500);
    assert.equal(advJournal.lines.find(line => line.account === ACCOUNTS.CASH).debit, 500);

    const applied = applyCustomerCredit(advance.state, {
        customerId: 'c1', saleId: first.sale.id, amount: 500,
        date: '2026-12-03', token: 'apply-1'
    });
    assert.equal(applied.customer.creditBalance, 0);
    assert.equal(applied.sale.due, 700);
    assert.equal(applied.collection.source, 'customer_credit');
    const applyJournal = applied.journal;
    assert.equal(applyJournal.lines.find(line => line.account === ACCOUNTS.GIFT_CARD_LIABILITY).debit, 500);
    assert.equal(applyJournal.lines.find(line => line.account === ACCOUNTS.RECEIVABLE).credit, 500);

    const statement = customerStatement(applied.state.sales, 'c1', { now });
    assert.equal(statement.totals.creditApplied, 500);
    assert.equal(statement.totals.outstanding, 700);
    assert.equal(statement.totals.mismatch, 0);
    assert.equal(trialBalance(applied.state.journals, applied.state.accounts).balanced, true);
    assert.throws(
        () => applyCustomerCredit(applied.state, { customerId: 'c1', saleId: first.sale.id, amount: 1 }),
        /الرصيد الدائن غير كافٍ/
    );
});
