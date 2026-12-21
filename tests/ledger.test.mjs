import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createJournal, validateJournal, postJournal, trialBalance, incomeStatement,
    balanceSheet, vatReport, accountBalance, journalForSale, journalForPurchase,
    journalForVatSettlement, filterEntries
} from '../js/ops/domain/ledger.js';
import { mergeChartOfAccounts, DEFAULT_COA, ACCOUNTS } from '../js/ops/domain/coa.js';
import { dayKey } from '../js/ops/core/dates.js';

const accounts = mergeChartOfAccounts(DEFAULT_COA);

function entry(lines, extra = {}) {
    return createJournal({ date: new Date(2026, 11, 21), memo: 'test', lines, ...extra });
}

test('ledger: القيد المتوازن يُرحّل وغير المتوازن يُرفض', () => {
    const good = entry([
        { account: ACCOUNTS.CASH, debit: 1000, credit: 0 },
        { account: ACCOUNTS.SALES, debit: 0, credit: 1000 }
    ]);
    assert.deepEqual(validateJournal(good, accounts).errors, []);
    const bad = entry([
        { account: ACCOUNTS.CASH, debit: 1000, credit: 0 },
        { account: ACCOUNTS.SALES, debit: 0, credit: 900 }
    ]);
    const result = validateJournal(bad, accounts);
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /غير متوازن/);
    assert.throws(() => postJournal([], bad, accounts), /غير متوازن/);
    assert.equal(postJournal([], good, accounts).length, 1);
});

test('ledger: قيد بيع كامل يوازن ويحسب الإيراد والضريبة والتكلفة', () => {
    const sale = {
        number: 'INV-1', subtotal: 10000, discountTotal: 0, taxTotal: 1700,
        deliveryFee: 500, serviceCharge: 0, tip: 200, total: 10700, costTotal: 4000,
        payments: [{ method: 'cash', amount: 10700 }], taxRate: 17, taxMode: 'inclusive'
    };
    const lines = journalForSale(sale, { accounts, vatRate: 17 });
    const debit = lines.reduce((a, l) => a + l.debit, 0);
    const credit = lines.reduce((a, l) => a + l.credit, 0);
    assert.equal(debit, credit);
    const journal = entry(lines, { branchId: 'br1' });
    const journal2 = entry(lines, { branchId: 'br2' });
    const pl = incomeStatement([journal], accounts, {});
    // 10000 - 1700 (ضريبة) = 8300 إيراد طعام + 500 توصيل
    assert.equal(pl.revenue, 8800);
    assert.equal(pl.cogs, 4000);
    assert.equal(pl.grossProfit, 4800);
    assert.equal(pl.netProfit, 4800);
    // فلترة الفرع
    assert.equal(incomeStatement([journal, journal2], accounts, { branchId: 'br1' }).revenue, 8800);
    assert.equal(incomeStatement([journal, journal2], accounts, { branchId: 'br2' }).revenue, 8800);
    assert.equal(incomeStatement([journal, journal2], accounts, {}).revenue, 17600);
});

test('ledger: الميزانية العمومية تتوازن وتشمل صافي الربح', () => {
    const journals = [
        entry([
            { account: ACCOUNTS.CASH, debit: 50000, credit: 0 },
            { account: ACCOUNTS.EQUITY, debit: 0, credit: 50000 }
        ]),
        entry([
            { account: ACCOUNTS.CASH, debit: 11700, credit: 0 },
            { account: ACCOUNTS.SALES, debit: 0, credit: 10000 },
            { account: ACCOUNTS.VAT_OUTPUT, debit: 0, credit: 1700 }
        ]),
        entry([
            { account: ACCOUNTS.COGS, debit: 3000, credit: 0 },
            { account: ACCOUNTS.INVENTORY, debit: 0, credit: 3000 }
        ])
    ];
    const bs = balanceSheet(journals, accounts, { asOf: new Date(2026, 11, 31) });
    assert.equal(bs.balanced, true);
    assert.equal(bs.netIncome, 7000);
    // 3000 صرفت من مخزون غير موجود في هذا المثال → رصيد المخزون سالب
    assert.equal(bs.totalAssets, 50000 + 11700 - 3000);
    assert.equal(bs.liabilitiesAndEquity, 50000 + 1700 + 7000);
    const tb = trialBalance(journals, accounts);
    assert.equal(tb.balanced, true);
    assert.equal(tb.totalDebit, tb.totalCredit);
});

test('ledger: تقرير الضريبة وصافي المستحق', () => {
    const journals = [
        entry([
            { account: ACCOUNTS.CASH, debit: 1170, credit: 0 },
            { account: ACCOUNTS.SALES, debit: 0, credit: 1000 },
            { account: ACCOUNTS.VAT_OUTPUT, debit: 0, credit: 170 }
        ]),
        journalForPurchase({ subtotal: 500, vat: 85, total: 585, paid: 585 })
    ].map((lines, i) => i === 0 ? lines : createJournal({ date: new Date(2026, 11, 21), memo: 'purchase', lines }));
    const vat = vatReport(journals, accounts, {});
    assert.equal(vat.outputVat, 170);
    assert.equal(vat.inputVat, 85);
    assert.equal(vat.due, 85);
    // إقفال الضريبة ينقل الأرصدة ولا يخل بالتوازن
    const settlement = createJournal({ date: new Date(2026, 11, 21), memo: 'settle', lines: journalForVatSettlement({ outputVat: 170, inputVat: 85 }) });
    const after = vatReport([...journals, settlement], accounts, {});
    assert.equal(after.due, 0);
    assert.equal(trialBalance([...journals, settlement], accounts).balanced, true);
});

test('ledger: فلترة الفترة والفرع', () => {
    const j1 = createJournal({ date: new Date(2026, 10, 5), memo: 'a', lines: [{ account: ACCOUNTS.CASH, debit: 100, credit: 0 }, { account: ACCOUNTS.SALES, debit: 0, credit: 100 }], branchId: 'br1' });
    const j2 = createJournal({ date: new Date(2026, 11, 5), memo: 'b', lines: [{ account: ACCOUNTS.CASH, debit: 200, credit: 0 }, { account: ACCOUNTS.SALES, debit: 0, credit: 200 }], branchId: 'br2' });
    const filtered = filterEntries([j1, j2], { from: new Date(2026, 11, 1), to: new Date(2026, 11, 31) });
    assert.equal(filtered.length, 1);
    assert.equal(accountBalance([j1, j2], accounts, ACCOUNTS.SALES, { branchId: 'br1' }), 100);
    assert.equal(dayKey(filtered[0].date), '2026-12-05');
});
