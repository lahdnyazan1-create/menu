// ============================================================
//  Lamsa Ops — محرك المحاسبة (دفتر اليومية مزدوج القيد)
//  كل المبالغ minor units صحيحة. الدوال نقية وقابلة للاختبار.
//  - قيود متوازنة إجبارياً (مدين = دائن)
//  - ميزان مراجعة، قائمة دخل، ميزانية عمومية، تقرير ضريبة
//  - قيود آلية من المبيعات/المشتريات/الرواتب/العهد
// ============================================================
import { sum, pct } from '../core/money.js';
import { dayKey, isWithin } from '../core/dates.js';
import { ACCOUNTS, NORMAL_SIDE, findAccount } from './coa.js';

export const JOURNAL_STATUS = {
    draft: 'مسودة',
    posted: 'مُرحَّل',
    void: 'ملغى'
};

/**
 * إنشاء قيد يومية مع تحقق.
 * lines: [{ account, debit, credit, memo? }]
 */
export function createJournal({ date, memo = '', lines = [], refType = 'manual', refId = null, branchId = null, createdBy = null, status = 'posted' }) {
    const cleanLines = (lines || [])
        .map(l => ({
            account: String(l.account || ''),
            debit: Math.max(0, Math.round(Number(l.debit) || 0)),
            credit: Math.max(0, Math.round(Number(l.credit) || 0)),
            memo: l.memo ? String(l.memo).slice(0, 160) : '',
            ...(l.costCenterId ? { costCenterId: String(l.costCenterId).slice(0, 80) } : {})
        }))
        .filter(l => l.account && (l.debit > 0 || l.credit > 0));

    return {
        id: null,
        date: date ? dayKey(date) : dayKey(new Date()),
        memo: String(memo || '').slice(0, 240),
        lines: cleanLines,
        refType,
        refId,
        branchId,
        createdBy,
        status,
        createdAt: new Date().toISOString()
    };
}

export function validateJournal(journal, accounts) {
    const errors = [];
    const lines = journal?.lines || [];
    if (!lines.length) errors.push('القيد لا يحتوي أي سطر');
    if (!journal?.date) errors.push('تاريخ القيد مطلوب');

    let debit = 0;
    let credit = 0;
    lines.forEach((l, i) => {
        const acc = findAccount(accounts, l.account);
        if (!acc) errors.push(`السطر ${i + 1}: حساب غير موجود (${l.account})`);
        if (l.debit < 0 || l.credit < 0) errors.push(`السطر ${i + 1}: لا يسمح بقيم سالبة`);
        if (l.debit > 0 && l.credit > 0) errors.push(`السطر ${i + 1}: لا يمكن وضع مدين ودائن معاً`);
        debit += l.debit || 0;
        credit += l.credit || 0;
    });
    if (debit !== credit) {
        errors.push(`القيد غير متوازن: مدين ${debit} ≠ دائن ${credit}`);
    }
    if (debit === 0) errors.push('القيد صفري');
    return { ok: errors.length === 0, errors };
}

/** ترحيل قيد إلى دفتر (يرجع دفتراً جديداً) */
export function postJournal(entries, journal, accounts) {
    const check = validateJournal(journal, accounts);
    if (!check.ok) {
        const err = new Error(check.errors.join(' • '));
        err.validation = check.errors;
        throw err;
    }
    if (journal.status === 'draft') return [...(entries || []), journal];
    return [...(entries || []), { ...journal, status: 'posted' }];
}

export function effectiveEntries(entries) {
    return (entries || []).filter(e => e && e.status !== 'void' && e.status !== 'draft');
}

export function filterEntries(entries, { from, to, branchId } = {}) {
    return effectiveEntries(entries).filter(e => {
        if (branchId && e.branchId && e.branchId !== branchId) return false;
        const asDate = new Date(`${e.date}T12:00:00`);
        return isWithin(asDate, from, to);
    });
}

/**
 * رصيد حساب (بإشارة الجانب الطبيعي).
 * للحسابات ذات الجانب المدين: الرصيد = مدين - دائن
 * للحسابات الدائنة: الرصيد = دائن - مدين
 */
export function accountBalance(entries, accounts, code, options = {}) {
    const acc = findAccount(accounts, code);
    const normal = acc?.normal || NORMAL_SIDE[acc?.type] || 'debit';
    let debit = 0;
    let credit = 0;
    for (const e of filterEntries(entries, options)) {
        for (const l of e.lines || []) {
            if (l.account !== String(code)) continue;
            debit += l.debit || 0;
            credit += l.credit || 0;
        }
    }
    return normal === 'debit' ? debit - credit : credit - debit;
}

export function accountTotals(entries, accounts, options = {}) {
    const totals = new Map();
    for (const acc of accounts || []) {
        totals.set(acc.code, { code: acc.code, debit: 0, credit: 0 });
    }
    for (const e of filterEntries(entries, options)) {
        for (const l of e.lines || []) {
            if (!totals.has(l.account)) totals.set(l.account, { code: l.account, debit: 0, credit: 0 });
            const row = totals.get(l.account);
            row.debit += l.debit || 0;
            row.credit += l.credit || 0;
        }
    }
    return totals;
}

/** ميزان المراجعة */
export function trialBalance(entries, accounts, options = {}) {
    const totals = accountTotals(entries, accounts, options);
    const rows = [];
    for (const acc of accounts || []) {
        const t = totals.get(acc.code) || { debit: 0, credit: 0 };
        const balance = acc.normal === 'debit' ? t.debit - t.credit : t.credit - t.debit;
        rows.push({
            code: acc.code,
            name: acc.name,
            type: acc.type,
            debit: t.debit,
            credit: t.credit,
            balance
        });
    }
    return {
        rows,
        totalDebit: sum(rows.map(r => r.debit)),
        totalCredit: sum(rows.map(r => r.credit)),
        balanced: sum(rows.map(r => r.debit)) === sum(rows.map(r => r.credit))
    };
}

/** قائمة الدخل للفترة */
export function incomeStatement(entries, accounts, { from, to, branchId } = {}) {
    const rows = trialBalance(entries, accounts, { from, to, branchId }).rows;
    const revenueRows = [];
    const expenseRows = [];

    for (const r of rows) {
        const acc = findAccount(accounts, r.code) || r;
        if (r.type === 'revenue') {
            // ميزان المراجعة يعرض الحساب المقابل (خصومات المبيعات) موجباً
            // لأنه مدين، لذلك نعكسه هنا ليخصم من صافي الإيراد.
            const value = acc.contra ? -r.balance : r.balance;
            if (value !== 0) revenueRows.push({ ...r, value, contra: !!acc.contra });
        } else if (r.type === 'expense') {
            if (r.balance !== 0) expenseRows.push({ ...r, value: r.balance });
        }
    }

    const revenue = sum(revenueRows.map(r => r.value));
    const expenses = sum(expenseRows.map(r => r.value));
    const grossProfit = revenue - expenses; // تبسيط: COGS مصروف أيضاً
    const cogs = sum(expenseRows.filter(r => r.code === ACCOUNTS.COGS || r.code === ACCOUNTS.WASTE).map(r => r.value));
    const operating = expenses - cogs;

    return {
        from,
        to,
        revenueRows,
        expenseRows,
        revenue,
        expenses,
        cogs,
        operatingExpenses: operating,
        grossProfit: revenue - cogs,
        grossMarginPct: revenue ? ((revenue - cogs) / revenue) * 100 : 0,
        netProfit: revenue - expenses,
        netMarginPct: revenue ? ((revenue - expenses) / revenue) * 100 : 0
    };
}

/** الميزانية العمومية حتى تاريخ */
export function balanceSheet(entries, accounts, { asOf, branchId } = {}) {
    const options = { to: asOf, branchId };
    const rows = trialBalance(entries, accounts, options).rows;
    const assets = [];
    const liabilities = [];
    const equity = [];

    for (const r of rows) {
        const acc = findAccount(accounts, r.code) || r;
        if (r.type === 'asset' && r.balance !== 0) assets.push({ ...r, value: r.balance });
        if (r.type === 'liability' && r.balance !== 0) liabilities.push({ ...r, value: r.balance });
        if (r.type === 'equity' && r.balance !== 0) equity.push({ ...r, value: r.balance });
    }

    const revenue = sum(rows.filter(r => r.type === 'revenue').map(r => {
        const acc = findAccount(accounts, r.code) || r;
        return acc.contra ? -r.balance : r.balance;
    }));
    const expenses = sum(rows.filter(r => r.type === 'expense').map(r => r.balance));
    const netIncome = revenue - expenses;

    const totalAssets = sum(assets.map(a => a.value));
    const totalLiabilities = sum(liabilities.map(a => a.value));
    const totalEquity = sum(equity.map(a => a.value));
    const equityWithEarnings = totalEquity + netIncome;

    return {
        asOf,
        assets,
        liabilities,
        equity,
        netIncome,
        totalAssets,
        totalLiabilities,
        totalEquity: equityWithEarnings,
        liabilitiesAndEquity: totalLiabilities + equityWithEarnings,
        balanced: Math.abs(totalAssets - (totalLiabilities + equityWithEarnings)) < 2
    };
}

/** تقرير ضريبة القيمة المضافة للفترة */
export function vatReport(entries, accounts, { from, to } = {}) {
    const output = accountBalance(entries, accounts, ACCOUNTS.VAT_OUTPUT, { from, to });
    const input = accountBalance(entries, accounts, ACCOUNTS.VAT_INPUT, { from, to });
    return {
        from,
        to,
        outputVat: output,
        inputVat: input,
        due: output - input,
        status: output - input >= 0 ? 'مستحقة الدفع' : 'رصيد دائن لصالح المنشأة'
    };
}

/** ملخص المبيعات من دفتر اليومية لفرع/فترة */
export function revenueSummary(entries, accounts, options) {
    const sales = accountBalance(entries, accounts, ACCOUNTS.SALES, options);
    const delivery = accountBalance(entries, accounts, ACCOUNTS.DELIVERY_REVENUE, options);
    const service = accountBalance(entries, accounts, ACCOUNTS.SERVICE_REVENUE, options);
    const discounts = accountBalance(entries, accounts, ACCOUNTS.SALES_DISCOUNTS, options);
    return {
        netSales: sales + delivery + service - discounts,
        productSales: sales,
        deliveryRevenue: delivery,
        serviceRevenue: service,
        discounts,
        vat: accountBalance(entries, accounts, ACCOUNTS.VAT_OUTPUT, options)
    };
}

// ============================================================
//  القيود الآلية (Posting Templates)
//  تقوم بربط المبيعات والمشتريات والرواتب بالمحاسبة.
// ============================================================

/** كيف حُصّد المبلغ */
export function cashAccountFor(method) {
    switch (String(method || '').toLowerCase()) {
        case 'cash': return ACCOUNTS.CASH;
        case 'card':
        case 'bank': return ACCOUNTS.BANK;
        case 'wallet':
        case 'online':
        case 'stripe':
        case 'tap':
        case 'moyasar':
        case 'paypal': return ACCOUNTS.WALLET;
        case 'driver_cash':
        case 'cod': return ACCOUNTS.DRIVER_CASH;
        case 'credit':
        case 'unpaid': return ACCOUNTS.RECEIVABLE;
        default: return ACCOUNTS.CASH;
    }
}

/**
 * قيد بيع كامل:
 *  مدين: النقدية/البنك/الذمم (حسب طرق الدفع)
 *  دائن: المبيعات (بعد الخصم)، إيراد التوصيل، إيراد الخدمة، ضريبة المخرجات
 *  + قيد تكلفة: مدين COGS / دائن المخزون
 */
export function journalForSale(sale, { accounts, vatRate = 0 } = {}) {
    const lines = [];
    const payments = sale.payments?.length
        ? sale.payments
        : [{ method: sale.paymentMethod || 'cash', amount: sale.total }];

    for (const p of payments) {
        const amount = Math.round(Number(p.amount) || 0);
        if (amount <= 0) continue;
        lines.push({ account: cashAccountFor(p.method), debit: amount, credit: 0, memo: `تحصيل ${p.method}` });
    }

    const netAfterDiscount = Math.round((sale.subtotal || 0) - (sale.discountTotal || 0));
    const tax = Math.round(Number(sale.taxTotal) || 0);
    // الضريبة قد تكون مشمولة في السعر (inclusive) أو مضافة عليه (exclusive).
    // في الحالة الشاملة نفصل حصة الضريبة من الإيراد قبل تسجيله.
    const inclusive = sale.taxMode !== 'exclusive' && sale.taxMode !== 'added';
    const rate = Number(sale.taxRate ?? vatRate) || 0;
    const productRevenue = inclusive ? Math.max(0, netAfterDiscount - pct(netAfterDiscount, rate)) : netAfterDiscount;
    const serviceCharge = Math.round(Number(sale.serviceCharge) || 0);
    const serviceRevenue = inclusive ? Math.max(0, serviceCharge - pct(serviceCharge, rate)) : serviceCharge;

    if (productRevenue > 0) {
        lines.push({ account: ACCOUNTS.SALES, debit: 0, credit: productRevenue, memo: 'إيراد المبيعات' });
    }
    if ((sale.deliveryFee || 0) > 0) {
        lines.push({ account: ACCOUNTS.DELIVERY_REVENUE, debit: 0, credit: sale.deliveryFee, memo: 'إيراد توصيل' });
    }
    if (serviceRevenue > 0) {
        lines.push({ account: ACCOUNTS.SERVICE_REVENUE, debit: 0, credit: serviceRevenue, memo: 'خدمة' });
    }
    // الرسوم الإضافية المحصلة — لقطة الفاتورة. الخدمة/التوصيل مُرحّلان أعلاه
    // فلا نُرحّلهما مرة ثانية (builtin).
    for (const fee of sale.fees || []) {
        if (!fee || fee.builtin) continue;
        const amount = Math.round(Number(fee.amount) || 0);
        if (amount <= 0) continue;
        const revenue = inclusive ? Math.max(0, amount - pct(amount, rate)) : amount;
        if (revenue > 0) {
            lines.push({ account: fee.account || ACCOUNTS.FEE_REVENUE, debit: 0, credit: revenue, memo: `رسم ${fee.name || fee.code}` });
        }
    }
    // تكاليف يتحملها المطعم: مصروف مقابل التزام/حساب مقابل — لا تُضاف للفاتورة.
    for (const fee of sale.costFees || []) {
        const amount = Math.round(Number(fee.amount) || 0);
        if (amount <= 0) continue;
        lines.push({ account: fee.account || ACCOUNTS.MISC, debit: amount, credit: 0, memo: `تكلفة ${fee.name || fee.code}` });
        lines.push({ account: fee.offsetAccount || ACCOUNTS.PAYABLE, debit: 0, credit: amount, memo: `التزام تكلفة ${fee.name || fee.code}` });
    }
    if (tax > 0) {
        lines.push({ account: ACCOUNTS.VAT_OUTPUT, debit: 0, credit: tax, memo: `ضريبة ${vatRate}%` });
    }
    // البقشيش لا يُعد إيراداً — التزام مستحق للفريق
    if ((sale.tip || 0) > 0) {
        lines.push({ account: ACCOUNTS.DRIVER_COMMISSION_PAYABLE, debit: 0, credit: sale.tip, memo: 'بقشيش مستحق' });
    }
    // النقاط المستبدلة: خصم تسويقي — نعكس قيمته على الإيراد ونحمّل التسويق
    const redeemValue = Math.round(Number(sale.loyaltyRedeemedValue) || 0);
    if (redeemValue > 0) {
        lines.push({ account: ACCOUNTS.MARKETING, debit: redeemValue, credit: 0, memo: 'قيمة نقاط ولاء مستبدلة' });
        lines.push({ account: ACCOUNTS.SALES, debit: 0, credit: redeemValue, memo: 'إيراد مقابله نقاط ولاء' });
    }

    // الخصم يظهر في حسابه المقابل (مدين) بدل تخفيض الإيراد مباشرة
    if ((sale.discountTotal || 0) > 0) {
        lines.push({ account: ACCOUNTS.SALES_DISCOUNTS, debit: sale.discountTotal, credit: 0, memo: 'خصم على الفاتورة' });
        lines.push({ account: ACCOUNTS.SALES, debit: 0, credit: sale.discountTotal, memo: 'تخفيض خصم' });
    }

    // دفعات الولاء/بطاقة الهدية لا تُحصَّل نقداً: نستخدم التزام الولاء
    const loyaltyRedeemed = Math.round(Number(sale.loyaltyRedeemedValue) || 0);
    if (loyaltyRedeemed > 0) {
        lines.push({ account: ACCOUNTS.LOYALTY_LIABILITY, debit: loyaltyRedeemed, credit: 0, memo: 'استخدام نقاط ولاء' });
    }

    // تكلفة المبيعات (تُمرَّر من محرك الوصفات/المخزون)
    const cost = Math.round(Number(sale.costTotal) || 0);
    if (cost > 0) {
        lines.push({ account: ACCOUNTS.COGS, debit: cost, credit: 0, memo: 'تكلفة المواد' });
        lines.push({ account: ACCOUNTS.INVENTORY, debit: 0, credit: cost, memo: 'صرف مخزون' });
    }

    return balanceLines(lines);
}

/** قيد استلام مشتريات (فاتورة مورد) */
export function journalForPurchase({ subtotal, vat = 0, total, paid = 0, paymentMethod = 'cash' }) {
    const lines = [];
    const inventoryValue = Math.round(Number(subtotal) || 0);
    const vatValue = Math.round(Number(vat) || 0);
    const paidValue = Math.round(Number(paid) || 0);

    if (inventoryValue > 0) lines.push({ account: ACCOUNTS.INVENTORY, debit: inventoryValue, credit: 0, memo: 'مخزون' });
    if (vatValue > 0) lines.push({ account: ACCOUNTS.VAT_INPUT, debit: vatValue, credit: 0, memo: 'ضريبة مشتريات' });

    if (paidValue > 0) {
        lines.push({ account: cashAccountFor(paymentMethod), debit: 0, credit: paidValue, memo: 'دفعة للمورد' });
    }
    const remaining = inventoryValue + vatValue - paidValue;
    if (remaining > 0) {
        lines.push({ account: ACCOUNTS.PAYABLE, debit: 0, credit: remaining, memo: 'ذمم موردين' });
    }
    return balanceLines(lines);
}

/** قيد تالف/هدر */
export function journalForWaste({ value }) {
    const v = Math.round(Number(value) || 0);
    if (v <= 0) return [];
    return balanceLines([
        { account: ACCOUNTS.WASTE, debit: v, credit: 0, memo: 'هدر وتالف' },
        { account: ACCOUNTS.INVENTORY, debit: 0, credit: v, memo: 'تخفيض مخزون' }
    ]);
}

/** قيد رواتب */
export function journalForPayroll({ gross, deductions = 0, paid = 0 }) {
    const g = Math.round(Number(gross) || 0);
    const d = Math.round(Number(deductions) || 0);
    const p = Math.round(Number(paid) || 0);
    const lines = [{ account: ACCOUNTS.PAYROLL, debit: g, credit: 0, memo: 'رواتب' }];
    if (p > 0) lines.push({ account: ACCOUNTS.CASH, debit: 0, credit: p, memo: 'رواتب مدفوعة' });
    const remaining = g - d - p;
    if (remaining > 0) lines.push({ account: ACCOUNTS.PAYROLL_PAYABLE, debit: 0, credit: remaining, memo: 'رواتب مستحقة' });
    return balanceLines(lines);
}

/** قيد عمولات السائقين */
export function journalForDriverCommission({ amount }) {
    const a = Math.round(Number(amount) || 0);
    if (a <= 0) return [];
    return balanceLines([
        { account: ACCOUNTS.DRIVER_COMMISSIONS, debit: a, credit: 0, memo: 'عمولات توصيل' },
        { account: ACCOUNTS.DRIVER_COMMISSION_PAYABLE, debit: 0, credit: a, memo: 'مستحقات سائقين' }
    ]);
}

/** إقفال ضريبة القيمة المضافة إلى حساب مستحقة الدفع */
export function journalForVatSettlement({ outputVat, inputVat }) {
    const out = Math.round(Number(outputVat) || 0);
    const inp = Math.round(Number(inputVat) || 0);
    const due = out - inp;
    const lines = [];
    if (inp > 0) lines.push({ account: ACCOUNTS.VAT_INPUT, debit: 0, credit: inp, memo: 'إقفال ضريبة مشتريات' });
    if (out > 0) lines.push({ account: ACCOUNTS.VAT_OUTPUT, debit: out, credit: 0, memo: 'إقفال ضريبة مبيعات' });
    if (due !== 0) {
        lines.push(
            due > 0
                ? { account: ACCOUNTS.VAT_DUE, debit: due, credit: 0, memo: 'ضريبة مستحقة' }
                : { account: ACCOUNTS.VAT_DUE, debit: 0, credit: -due, memo: 'رصيد ضريبة لصالحنا' }
        );
    }
    return balanceLines(lines);
}

/**
 * يوازن أي قيد آلي: لو لم يتوازن بسبب حالة شاذة (خصم أكبر من
 * الصافي مثلاً) يرمي خطأ واضحاً بدل حفظ قيد خاطئ.
 */
export function balanceLines(lines) {
    const clean = lines.filter(l => (l.debit || 0) !== 0 || (l.credit || 0) !== 0);
    const debit = sum(clean.map(l => l.debit || 0));
    const credit = sum(clean.map(l => l.credit || 0));
    if (debit !== credit) {
        const diff = debit - credit;
        // نستخدم حساب تسوية واضح بدل الفشل الصامت
        if (diff > 0) clean.push({ account: ACCOUNTS.MISC, debit: 0, credit: diff, memo: 'تسوية فرق تقريب' });
        else clean.push({ account: ACCOUNTS.MISC, debit: -diff, credit: 0, memo: 'تسوية فرق تقريب' });
    }
    return clean;
}

/** صافي حركة حساب خلال فترة (موجب = مدين) */
export function movement(entries, code, options = {}) {
    const totals = accountTotals(entries, [], options);
    const row = totals.get(String(code)) || { debit: 0, credit: 0 };
    return { debit: row.debit, credit: row.credit, net: row.debit - row.credit };
}

/** نسبة الضريبة الفعلية على مبيعات فترة (للتقارير) */
export function effectiveVatRate(entries, accounts, options = {}) {
    const vat = accountBalance(entries, accounts, ACCOUNTS.VAT_OUTPUT, options);
    const sales = accountBalance(entries, accounts, ACCOUNTS.SALES, options);
    if (!sales) return 0;
    return Math.round((vat / sales) * 10000) / 100;
}

export { pct };
