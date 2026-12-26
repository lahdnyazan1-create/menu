import test from 'node:test';
import assert from 'node:assert/strict';
import {
    priceCart, validatePayments, buildSale, refundSale, shiftTotals, topProducts, lineGross
} from '../js/ops/domain/sales.js';
import {
    normalizeLoyalty, tierFor, nextTier, earnPoints, pointsValue, pointsForDiscount,
    validateCoupon, applyPurchaseToCustomer, segmentCustomer, suggestedCampaign, maxRedeemable, DEFAULT_LOYALTY
} from '../js/ops/domain/loyalty.js';
import { addDays } from '../js/ops/core/dates.js';

const cart = {
    lines: [
        { productId: 'p1', name: 'شاورما', qty: 2, unitPrice: 2000, cost: 600 },
        { productId: 'p2', name: 'عصير', qty: 1, unitPrice: 800, cost: 200 }
    ]
};

test('sales: ضريبة غير مشمولة', () => {
    const totals = priceCart(cart, { taxRate: 10, taxMode: 'exclusive' });
    assert.equal(totals.subtotal, 4800);
    assert.equal(totals.taxTotal, 480);
    assert.equal(totals.total, 5280);
    assert.equal(totals.costTotal, 1400);
});

test('sales: ضريبة مشمولة تُستخرج من الإجمالي', () => {
    const totals = priceCart(cart, { taxRate: 17, taxMode: 'inclusive' });
    assert.equal(totals.total, 4800);
    assert.equal(totals.taxTotal, 816);
    assert.equal(totals.goodsRevenue, 4800 - 816);
});

test('sales: الخصومات والخدمة والتوصيل والتقريب', () => {
    const totals = priceCart({
        ...cart,
        orderDiscountPct: 10,
        couponDiscountMinor: 400,
        serviceChargePct: 5,
        deliveryFee: 500,
        tip: 300
    }, { taxRate: 10, taxMode: 'exclusive', roundTo: 25 });
    // صافي الأسطر 4800 - 480 - 400 = 3920
    assert.equal(totals.netSubtotal, 3920);
    assert.equal(totals.discountTotal, 880);
    assert.equal(totals.serviceCharge, 196);
    // التوصيل لا يُضريَب افتراضياً (taxDelivery=false)
    assert.equal(totals.taxableBase, 3920 + 196);
    const raw = 3920 + 196 + Math.round(4116 * 0.1) + 500 + 300;
    assert.equal(totals.total, Math.round(raw / 25) * 25);
    assert.equal(totals.roundingAdjustment, totals.total - raw);
    // عند تفعيل ضريبة التوصيل يدخل ضمن الوعاء
    const taxed = priceCart({ ...cart, deliveryFee: 500 }, { taxRate: 10, taxMode: 'exclusive', taxDelivery: true });
    assert.equal(taxed.taxableBase, 4800 + 500);
});

test('sales: الدفع المقسّم والباقي والآجل', () => {
    const split = validatePayments([{ method: 'card', amount: 3000 }, { method: 'cash', amount: 2280 }], 5280);
    assert.equal(split.due, 0);
    assert.equal(split.paid, 5280);
    assert.equal(split.changeValid, true);

    const validChange = validatePayments([{ method: 'card', amount: 3000 }, { method: 'cash', amount: 1500 }], 4000);
    assert.equal(validChange.change, 500);
    assert.equal(validChange.changeValid, true);
    const overpayCash = validatePayments([{ method: 'card', amount: 4500 }, { method: 'cash', amount: 500 }], 4000);
    assert.equal(overpayCash.change, 1000);
    assert.equal(overpayCash.changeValid, false); // الباقي أكبر من المدفوع نقداً

    // «آجل» ليس تحصيلاً: يبقى كامل المبلغ مستحقاً على العميل حتى يُسدد.
    const credit = validatePayments([{ method: 'credit', amount: 1000 }], 5280);
    assert.equal(credit.status, 'unpaid');
    assert.equal(credit.paid, 0);
    assert.equal(credit.credit, 1000);
    assert.equal(credit.due, 5280);
});

test('sales: بناء الفاتورة وتقرير الوردية', () => {
    const totals = priceCart(cart, { taxRate: 10, taxMode: 'exclusive' });
    const sale = buildSale({
        totals,
        meta: { branchId: 'br1', payments: [{ method: 'cash', amount: 6000 }], paid: 6000, change: 720, status: 'paid', number: 'INV-1' }
    });
    assert.equal(sale.total, 5280);
    assert.equal(sale.change, 720);
    assert.equal(sale.items.length, 2);
    assert.equal(sale.items[0].total, 4000);

    const report = shiftTotals([sale], { openingFloat: 10000 });
    assert.equal(report.count, 1);
    assert.equal(report.cashSales, 5280); // المبلغ المطبّق لا المسلّم
    assert.equal(report.expectedCash, 10000 + 5280);
    assert.equal(sale.payments[0].tendered, 6000);
    assert.equal(report.avgTicket, 5280);

    const refunded = refundSale(sale, { amount: 2000, reason: 'خطأ' });
    assert.equal(refunded.status, 'partial_refund');
    assert.equal(refunded.refund.amount, 2000);
    assert.equal(refundSale(sale).status, 'refunded');

    assert.equal(lineGross({ qty: 2, unitPrice: 1000, modifiers: [{ price: 200 }] }), 2400);

    const top = topProducts([sale]);
    assert.equal(top[0].name, 'شاورما');
    assert.equal(top[0].qty, 2);
});

test('loyalty: المستويات والنقاط والاستبدال', () => {
    const settings = normalizeLoyalty({
        ...DEFAULT_LOYALTY,
        pointsPerCurrency: 1,
        pointsPerCurrencyValue: 100,
        tiers: [
            { id: 'bronze', name: 'فضي', minSpend: 0, multiplier: 1 },
            { id: 'silver', name: 'ذهبي', minSpend: 50000, multiplier: 1.25 },
            { id: 'gold', name: 'بلاتيني', minSpend: 200000, multiplier: 1.5 }
        ]
    });
    assert.equal(tierFor(0, settings).id, 'bronze');
    assert.equal(tierFor(60000, settings).id, 'silver');
    assert.equal(tierFor(250000, settings).id, 'gold');
    const progress = nextTier(25000, settings);
    assert.equal(progress.next.id, 'silver');
    assert.equal(progress.remaining, 25000);

    assert.equal(earnPoints({ totalMinor: 5000, settings, totalSpendMinor: 0 }), 50);
    assert.equal(earnPoints({ totalMinor: 5000, settings, totalSpendMinor: 250000 }), 75);
    assert.equal(pointsValue(1000, settings), 1000);
    assert.equal(pointsForDiscount(1000, settings), 1000);
    assert.equal(pointsValue(500, settings), 500);
});

test('loyalty: سقف الاستبدال والانتهاء', () => {
    const settings = normalizeLoyalty({ ...DEFAULT_LOYALTY, minRedeemPoints: 200, maxRedeemPctOfBill: 50 });
    const low = maxRedeemable({ customerPoints: 100, netSubtotal: 10000, settings });
    assert.equal(low.eligible, false);
    assert.equal(low.maxValue, 0);
    const ok = maxRedeemable({ customerPoints: 5000, netSubtotal: 10000, settings });
    // 50% من 10000 = 5000 وقيمة 5000 نقطة = 5000
    assert.equal(ok.maxValue, 5000);
    assert.equal(ok.maxPoints, 5000);
});

test('loyalty: التحقق من الكوبونات', () => {
    const now = new Date(2026, 11, 21, 12);
    const coupon = {
        code: 'SAVE', type: 'percent', value: 20, minSubtotal: 3000, active: true,
        maxUses: 10, uses: 0, expiresAt: addDays(now, 5).toISOString(), stackable: false
    };
    assert.equal(validateCoupon(coupon, { subtotal: 5000, now }).discount, 1000);
    assert.match(validateCoupon(coupon, { subtotal: 1000, now }).reason, /الحد الأدنى/);
    assert.match(validateCoupon(coupon, { subtotal: 5000, now: addDays(now, 10) }).reason, /انتهت/);
    assert.match(validateCoupon({ ...coupon, uses: 10 }, { subtotal: 5000, now }).reason, /استُنفدت/);
    assert.match(validateCoupon(coupon, { subtotal: 5000, now, hasOtherDiscounts: true }).reason, /دمج/);
    assert.equal(validateCoupon({ ...coupon, stackable: true }, { subtotal: 5000, now, hasOtherDiscounts: true }).valid, true);
    const productCoupon = { ...coupon, stackable: true, productIds: ['p1'], type: 'amount', value: 500 };
    const result = validateCoupon(productCoupon, { subtotal: 5000, now, lines: [{ productId: 'p1', total: 2000 }] });
    assert.equal(result.discount, 500);
});

test('loyalty: تحديث العميل بعد الشراء والشرائح', () => {
    const settings = normalizeLoyalty(DEFAULT_LOYALTY);
    const customer = { id: 'c1', name: 'أحمد', points: 100, totalSpend: 40000, visits: 5, ordersCount: 5, couponUses: {} };
    const { customer: next, earned } = applyPurchaseToCustomer(customer, {
        sale: { total: 10000, createdAt: new Date().toISOString(), discountTotal: 0, couponCode: 'X', channel: 'dine_in' },
        settings
    });
    assert.ok(earned > 0);
    assert.equal(next.points, 100 + earned);
    assert.equal(next.totalSpend, 50000);
    assert.equal(next.visits, 6);
    assert.equal(next.couponUses.X, 1);

    const vip = segmentCustomer({ totalSpend: 300000, visits: 20, lastVisitAt: new Date().toISOString() }, { settings });
    assert.equal(vip.segment, 'vip');
    const dormant = segmentCustomer({ totalSpend: 30000, visits: 3, lastVisitAt: addDays(new Date(), -120).toISOString() }, { settings });
    assert.equal(dormant.segment, 'dormant');
    const campaign = suggestedCampaign('dormant', [{ totalSpend: 30000 }, { totalSpend: 50000 }], settings);
    assert.ok(campaign.audience === 2);
    assert.ok(campaign.estimatedCost > 0);
});
