import test from 'node:test';
import assert from 'node:assert/strict';
import {
    dailySeries, movingAverage, exponentialSmoothing, forecastDemand, weekdayFactors,
    forecastItem, detectAnomalies, buildInsights, answerLocally
} from '../js/ops/domain/forecast.js';
import {
    PLANS, LIMIT_LABELS, getPlan, checkLimit, subscriptionState, startTrial,
    platformInvoice, comparePlans, planAllows, nextBillingDate
} from '../js/ops/domain/subscription.js';
import {
    GATEWAYS, listGateways, estimateFees, createPaymentIntent, transition,
    enabledGateways, validateGatewayConfig, walletSummary, buildRefund, PAYMENT_STATUS
} from '../js/ops/domain/payments.js';
import { addDays } from '../js/ops/core/dates.js';

test('forecast: السلاسل اليومية والمتوسطات', () => {
    const events = [
        { at: new Date(2026, 11, 1).toISOString(), total: 1000 },
        { at: new Date(2026, 11, 1).toISOString(), total: 500 },
        { at: new Date(2026, 11, 3).toISOString(), total: 2000 }
    ];
    const series = dailySeries(events, { from: new Date(2026, 11, 1), to: new Date(2026, 11, 3) });
    assert.equal(series.length, 3);
    assert.equal(series[0].value, 1500);
    assert.equal(series[1].value, 0);
    assert.equal(series[2].value, 2000);
    assert.deepEqual(movingAverage([3, 6, 9], 3), [3, 5, 6]);
    assert.equal(movingAverage([], 3).length, 0);
    const smooth = exponentialSmoothing([100, 200, 300], 0.5);
    assert.equal(Array.isArray(smooth), true);
    assert.ok(smooth[smooth.length - 1] > 100 && smooth[smooth.length - 1] <= 300);
    assert.equal(dailySeries([], { from: new Date(2026, 11, 1), to: new Date(2026, 11, 1) }).length, 1);
});

test('forecast: التنبؤ بالموسمية والطلب', () => {
    const series = Array.from({ length: 28 }, (_, i) => ({
        key: `2026-11-${String(i + 1).padStart(2, '0')}`,
        date: addDays(new Date(2026, 10, 1), i),
        value: i % 7 === 5 ? 3000 : 1000
    }));
    const factors = weekdayFactors(series);
    assert.ok(factors.length === 7);
    const forecast = forecastDemand(series, { horizon: 7 });
    assert.equal(forecast.points.length, 7);
    assert.ok(forecast.dailyAvg > 0);
    const item = forecastItem({ dailyUsage: 2, leadTimeDays: 4, onHand: 3, packSize: 5, history: [1, 2, 3, 2, 5] });
    assert.ok(item.reorderPoint > 3);
    assert.equal(item.suggestedOrder % 5, 0);
    assert.equal(Array.isArray(detectAnomalies([10, 10, 10, 10, 100])), true);
});

test('forecast: الرؤى المحلية والإجابة دون إنترنت', () => {
    const demo = {
        tenant: { name: 'دار الشام' },
        sales: [
            { total: 5000, createdAt: new Date().toISOString(), status: 'paid', branchId: 'b1', items: [] },
            { total: 7000, createdAt: addDays(new Date(), -1).toISOString(), status: 'paid', branchId: 'b2', items: [] }
        ],
        items: [{ id: 'i1', name: 'دجاج', unit: 'kg', reorderPoint: 5, parLevel: 20 }],
        levels: [{ branchId: 'b1', itemId: 'i1', qty: 1, avgCost: 2000 }],
        deliveries: [], customers: [{ id: 'c1', points: 500 }], coupons: [],
        settings: { vatRate: 17, loyalty: {} }, journals: [], accounts: []
    };
    const insights = buildInsights(demo, { now: new Date() });
    assert.ok(Array.isArray(insights));
    assert.ok(insights.length > 0);
    const answer = answerLocally('كم مبيعات اليوم؟', demo);
    assert.equal(typeof answer.text, 'string');
    assert.ok(answer.text.length > 5);
});

test('subscription: الخطط والحدود والاشتراك', () => {
    assert.ok(PLANS.starter);
    assert.ok(getPlan('pro').priceMonthly > 0);
    assert.equal(planAllows('starter', 'loyalty'), true);
    assert.ok(LIMIT_LABELS.branches);
    const within = checkLimit('starter', 'branches', 1);
    assert.equal(within.exceeded, false);
    const over = checkLimit('starter', 'branches', 99);
    assert.equal(over.exceeded, true);

    const s = subscriptionState({ planId: 'growth', status: 'active', currentPeriodEnd: addDays(new Date(), 10) });
    assert.equal(s.active, true);
    assert.equal(s.plan.id, 'growth');
    const expired = subscriptionState({ planId: 'growth', status: 'active', currentPeriodEnd: addDays(new Date(), -1) });
    assert.equal(expired.active, false);
    assert.equal(expired.expired, true);
    assert.equal(expired.status, 'past_due');

    const trial = startTrial(new Date(), 14);
    assert.equal(trial.status, 'trialing');
    assert.equal(subscriptionState(trial).daysLeft, 14);
    assert.ok(nextBillingDate({ planId: 'starter', cycle: 'monthly', currentPeriodEnd: addDays(new Date(), 3).toISOString() }));
    assert.ok(comparePlans().length >= 4);
});

test('subscription: فاتورة المنصة', () => {
    const inv = platformInvoice({ planId: 'growth', cycle: 'monthly', extraBranches: 1, taxRate: 0 });
    assert.equal(inv.subtotal, PLANS.growth.priceMonthly + inv.extra);
    assert.equal(inv.base, PLANS.growth.priceMonthly);
    assert.equal(inv.total, inv.subtotal);
    const yearly = platformInvoice({ planId: 'growth', cycle: 'yearly', taxRate: 17 });
    assert.equal(yearly.base, PLANS.growth.priceYearly);
    assert.ok(yearly.tax > 0);
    assert.ok(yearly.total > yearly.subtotal);
});

test('payments: البوابات والرسوم والتحقق', () => {
    assert.ok(listGateways({ country: 'PS' }).length >= 2);
    assert.ok(GATEWAYS.stripe);
    const fees = estimateFees('stripe', 10000);
    assert.ok(fees.total > 0 && fees.net > 0 && fees.net < 10000);
    assert.equal(fees.total + fees.net, 10000);
    const cfg = validateGatewayConfig('stripe', { publishableKey: 'pk_test_123', secretKey: 'sk_test_123' });
    assert.equal(cfg.ok, true);
    assert.equal(validateGatewayConfig('stripe', {}).ok, false);
    assert.ok(validateGatewayConfig('stripe', {}).missing.length > 0);
    assert.equal(enabledGateways({ gateways: { stripe: { enabled: true }, paypal: { enabled: false } } }).length, 1);
});

test('payments: دورة حياة الدفع والاسترداد', () => {
    const intent = createPaymentIntent({ amount: 5000, gateway: 'stripe', saleId: 's1' });
    assert.equal(intent.status, 'requires_payment');
    const processing = transition(intent, 'processing');
    const paid = transition(processing, 'paid');
    assert.equal(paid.status, 'paid');
    assert.ok(paid.paidAt);
    assert.throws(() => transition(paid, 'processing'), /غير مسموح/);
    const refund = buildRefund(paid, { amount: 2000, reason: 'طلب العميل' });
    assert.equal(refund.status, 'partially_refunded');
    const full = buildRefund(refund, { amount: 3000 });
    assert.equal(full.status, 'refunded');
    const wallet = walletSummary([full, intent]);
    assert.equal(wallet.count, 1);
    assert.ok(wallet.collected > 0 && wallet.refunded > 0);
    assert.equal(wallet.net, wallet.collected - wallet.refunded - wallet.fees);
    assert.ok(PAYMENT_STATUS.paid);
});
