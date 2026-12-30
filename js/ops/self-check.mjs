// ============================================================
//  Lamsa Ops — فحص ذاتي شامل (Self Check)
//  التشغيل:  node js/ops/self-check.mjs
//  يتحقق من: المحرك المحاسبي، المخزون، الوصفات، المبيعات، الولاء،
//  التوصيل، التنبؤ، الاشتراك، الدفع، البيانات التجريبية، وواجهات الرسم.
//  يعيد رمز خروج 1 عند أي فشل — صالح للتشغيل في CI.
// ============================================================

import { buildDemoState } from './data/seed.js';
import { trialBalance, balanceSheet, incomeStatement, vatReport, accountBalance } from './domain/ledger.js';
import { valuation } from './domain/inventory.js';
import { quoteDelivery } from './domain/delivery.js';
import { floorSnapshot } from './domain/tables.js';
import { forecastDemand, dailySeries } from './domain/forecast.js';
import { subscriptionState, checkLimit, PLANS } from './domain/subscription.js';
import { estimateFees } from './domain/payments.js';
import { productPrice } from './domain/recipes.js';
import { format, toMinor, allocate, sum } from './core/money.js';
import { periodRange } from './core/dates.js';
import { ACCOUNTS } from './domain/coa.js';

const checks = [];
function check(name, fn) {
    try {
        const detail = fn();
        checks.push({ name, ok: true, detail: detail ?? '' });
    } catch (err) {
        checks.push({ name, ok: false, detail: err?.message || String(err) });
    }
}
function expect(condition, message) {
    if (!condition) throw new Error(message);
}

const started = performance.now();
const state = buildDemoState();
const elapsed = Math.round(performance.now() - started);

check('بيانات تجريبية', () => {
    expect(state.sales.length > 300, `فواتير قليلة (${state.sales.length})`);
    expect(state.branches.length === 3, 'عدد الفروع يجب أن يكون 3');
    expect(state.stockMoves.length > 1000, 'حركات مخزون غير كافية');
    return `${state.sales.length} فاتورة • ${state.stockMoves.length} حركة • ${elapsed}ms`;
});

check('الصالة والطاولات والحجوزات', () => {
    const floor = floorSnapshot(state, { branchId: 'all' });
    expect(floor.tables.length >= 20, 'طاولات غير كافية');
    expect(floor.zones.length >= 5, 'مناطق صالة غير كافية');
    expect(floor.reservations.length >= 1, 'لا حجوزات تجريبية');
    expect(floor.stats.total === floor.tables.length, 'إحصاء الطاولات غير متسق');
    return `${floor.tables.length} طاولة • ${floor.zones.length} منطقة • ${floor.stats.occupied} مشغولة`;
});

check('ميزان المراجعة متوازن', () => {
    const tb = trialBalance(state.journals, state.accounts);
    expect(tb.balanced, 'ميزان المراجعة غير متوازن');
    return `مدين = دائن = ${format(tb.totalDebit)}`;
});

check('الميزانية العمومية متوازنة', () => {
    const bs = balanceSheet(state.journals, state.accounts, { asOf: new Date() });
    expect(bs.balanced, 'الميزانية غير متوازنة');
    expect(bs.netIncome > 0, 'صافي الربح غير موجب');
    return `أصول ${format(bs.totalAssets)} • التزامات + حقوق ${format(bs.liabilitiesAndEquity)}`;
});

check('لا فروقات ترحيل غير مبررة', () => {
    const misc = accountBalance(state.journals, state.accounts, ACCOUNTS.MISC);
    expect(misc === 0, `حساب الفروقات يحتوي ${format(misc)} — يجب أن يكون صفراً`);
    return 'حساب الفروقات = 0';
});

check('الإيراد يطابق الفواتير', () => {
    const pl = incomeStatement(state.journals, state.accounts, {});
    const sales = state.sales.filter(s => s.status !== 'void');
    const total = sales.reduce((a, s) => a + s.total, 0);
    const tax = sales.reduce((a, s) => a + s.taxTotal, 0);
    const tips = sales.reduce((a, s) => a + (s.tip || 0), 0);
    expect(total === pl.revenue + tax + tips,
        `فارق ${format(total - (pl.revenue + tax + tips))} بين الفواتير والدفاتر`);
    return `إيراد ${format(pl.revenue)} • تكلفة ${format(pl.cogs)} • صافي ${format(pl.netProfit)}`;
});

check('دقة مخزون مطابق للدفاتر', () => {
    const valued = valuation(state.levels, state.items).total;
    const gl = accountBalance(state.journals, state.accounts, ACCOUNTS.INVENTORY);
    const diff = Math.abs(valued - gl);
    expect(diff <= Math.max(50, Math.round(gl * 0.005)), `فارق جرد ${format(diff)}`);
    return `قيمة المخزون ${format(valued)} • فارق ${format(diff)}`;
});

check('الضريبة متسقة', () => {
    const vat = vatReport(state.journals, state.accounts, {});
    const expected = state.sales.filter(s => s.status !== 'void').reduce((a, s) => a + s.taxTotal, 0);
    expect(vat.outputVat === expected, 'ضريبة المخرجات لا تطابق الفواتير');
    return `مخرجات ${format(vat.outputVat)} • مدخلات ${format(vat.inputVat)} • مستحق ${format(vat.due)}`;
});

check('محرك المال صحيح', () => {
    expect(toMinor(1.005) === 101, 'تحويل 1.005 يجب أن يساوي 101');
    const parts = allocate(100, [1, 1, 1]);
    expect(sum(parts) === 100, 'توزيع المبلغ فقد قرشاً');
    expect(allocate(100, [1, 1, 1]).join(',') === '34,33,33', 'توزيع غير عادل');
    return 'لا أخطاء فاصلة عائمة في التوزيع';
});

check('تسعير التوصيل والعمولة', () => {
    const quote = quoteDelivery({ zone: { baseFee: 500, perKm: 100, minOrder: 0, etaMinutes: 20 }, distanceKm: 3, orderSubtotal: 5000, settings: { minutesPerKm: 4 } });
    expect(quote.fee > 0, 'رسوم التوصيل صفر');
    expect(quote.eta === 32, `وقت التوصيل غير صحيح (${quote.eta})`);
    const below = quoteDelivery({ zone: { baseFee: 500, minOrder: 5000, etaMinutes: 20 }, distanceKm: 1, orderSubtotal: 3000 });
    expect(below.belowMin === true, 'لم يُرفض الطلب تحت الحد الأدنى');
    return `رسوم ${format(quote.fee)} • وقت ${quote.eta} دقيقة`;
});

check('الوصفات والهوامش', () => {
    const product = state.products[0];
    expect(productPrice(product) > 0, 'سعر الصنف غير صالح');
    const worth = valuation(state.levels.slice(0, 5), state.items.slice(0, 5)).total;
    expect(worth >= 0);
    return `${state.recipes.length} وصفة • ${state.products.length} صنف`;
});

check('التنبؤ بالطلب', () => {
    const series = dailySeries(state.sales.map(s => ({ at: s.createdAt, total: s.total })), periodRange('last30'));
    expect(series.length > 10, 'سلسلة يومية قصيرة');
    const forecast = forecastDemand(series, { horizon: 7 });
    expect(forecast.points.length === 7, 'عدد أيام التنبؤ غير صحيح');
    expect(forecast.points.every(p => p.value >= 0), 'قيمة تنبؤ سالبة');
    return `متوسط يومي ${format(forecast.dailyAvg)} • ثقة ${forecast.confidence}%`;
});

check('خطط الاشتراك', () => {
    const s = subscriptionState(state.subscription);
    expect(s.plan?.id, 'خطة غير معروفة');
    expect(Object.keys(PLANS).length >= 4, 'خطط غير كافية');
    const limit = checkLimit('starter', 'branches', 1);
    expect(limit.exceeded === false, 'الحد يُحتسب متجاوزاً عند بلوغه');
    return `الخطة ${s.plan.name} • الحالة ${s.label}`;
});

check('رسوم بوابات الدفع', () => {
    const fees = estimateFees('stripe', 10000);
    expect(fees.total > 0 && fees.net > 0 && fees.net < 10000, 'حساب رسوم غير صحيح');
    return `رسوم ${format(fees.total)} على 100.00`;
});

const viewsDir = new URL('./ui/views/', import.meta.url);
const viewNames = ['dashboard', 'menu', 'pos', 'sales', 'tables', 'waiter', 'kitchen', 'printers', 'inventory', 'recipes', 'accounting', 'finance', 'reports', 'drivers', 'loyalty', 'branches', 'payments', 'ai', 'settings', 'staff', 'fees'];
let rendered = 0;
for (const name of viewNames) {
    try {
        const mod = await import(new URL(`${name}.js`, viewsDir));
        const view = mod.default;
        const html = view.render(makeCtx(state));
        if (typeof html !== 'string' || html.length < 500) throw new Error('مخرجات قصيرة');
        if (html.includes('undefined') || html.includes('NaN')) throw new Error('قيم تالفة في HTML');
        rendered += 1;
    } catch (err) {
        checks.push({ name: `واجهة ${name}`, ok: false, detail: err.message });
    }
}
if (rendered === viewNames.length) {
    checks.push({ name: 'واجهات الرسم', ok: true, detail: `${rendered} شاشة تُرسم بلا أخطاء` });
}

function makeCtx(s) {
    const plan = PLANS[s.subscription?.planId || 'pro'] || PLANS.pro;
    return {
        app: {
            branchId: 'all', user: { name: 'مالك', role: 'owner' },
            store: { getState: () => s }, toast() {}, openModal() {}, closeModal() {},
            rerender() {}, printReceipt() {}, navigate() {}, setBranch() {}, setPeriod() {},
            can: () => true, canWrite: () => true, writable: true
        },
        state: s,
        settings: { ...s.settings, currency: 'ILS' },
        branch: null, branchId: 'all',
        period: periodRange('last30'), currency: 'ILS',
        fmt: (minor) => format(minor, { currencyCode: 'ILS' }),
        num: (n) => new Intl.NumberFormat('ar-EG').format(Number(n) || 0),
        vs: {}, subscription: subscriptionState(s.subscription), plan,
        actions: {
            planInfo: () => ({
                plan,
                branchLimit: checkLimit(plan.id, 'branches', s.branches.length),
                userLimit: checkLimit(plan.id, 'users', s.members.length),
                productLimit: checkLimit(plan.id, 'products', s.products.length)
            }),
            computeRecipe: () => null
        }
    };
}

const failed = checks.filter(c => !c.ok);
const pad = (str, len) => str + ' '.repeat(Math.max(0, len - str.length));
console.log('\n\x1b[1mفحص منصة Lamsa Ops\x1b[0m\n');
for (const c of checks) {
    const mark = c.ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m';
    console.log(`${mark} ${pad(c.name, 34)} ${c.ok ? '\x1b[2m' : '\x1b[31m'}${c.detail}\x1b[0m`);
}
console.log(`\n${checks.length - failed.length}/${checks.length} فحصاً ناجحاً • ${Math.round(performance.now() - started)}ms`);
if (failed.length) {
    console.error(`\x1b[31mفشل ${failed.length} فحصاً\x1b[0m`);
    process.exit(1);
}
