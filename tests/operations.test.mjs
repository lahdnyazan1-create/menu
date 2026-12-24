import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createEmptyState, commitSale, priceDraft, refundSaleCompletely, createPurchaseOrder,
    receivePurchaseOrder, recordWaste, stockCount, transferStock, openShift, closeShift,
    updateDeliveryStatus, settleDriverCash, settleVat, dashboardMetrics, addInventoryItem
} from '../js/ops/domain/operations.js';
import { trialBalance, balanceSheet, incomeStatement, accountBalance } from '../js/ops/domain/ledger.js';
import { ACCOUNTS } from '../js/ops/domain/coa.js';
import { getLevel } from '../js/ops/domain/operations.js';
import { DEFAULT_LOYALTY } from '../js/ops/domain/loyalty.js';

// حالة صغيرة مبنية يدوياً — أسرع وأدق من بيانات العرض التجريبي
function makeState() {
    const state = createEmptyState({ slug: 'test', name: 'مطعم الاختبار' });
    state.settings = {
        ...state.settings,
        vatRate: 10,
        taxMode: 'exclusive',
        roundTo: 0,
        serviceChargePct: 0,
        loyalty: { ...DEFAULT_LOYALTY, pointsPerCurrency: 1, pointsPerCurrencyValue: 100 },
        delivery: { perOrderFlat: 300, commissionPct: 10, tipGoesToDriver: true, minutesPerKm: 4 }
    };
    state.branches = [
        { id: 'br1', name: 'الفرع الرئيسي', active: true },
        { id: 'br2', name: 'فرع ثانٍ', active: true }
    ];
    state.categories = [{ id: 'cat1', name: 'ساندويش' }];
    state.items = [
        { id: 'chicken', name: 'دجاج', unit: 'kg', unitCost: 2000, reorderPoint: 2, parLevel: 10, active: true },
        { id: 'bread', name: 'خبز', unit: 'piece', unitCost: 150, reorderPoint: 5, parLevel: 30, active: true },
        { id: 'box', name: 'علبة', unit: 'piece', unitCost: 50, reorderPoint: 10, parLevel: 100, active: true }
    ];
    state.products = [
        { id: 'p1', name: 'شاورما', cat: 'cat1', prices: { 'عادي': 20 }, active: true }
    ];
    state.recipes = [{
        productId: 'p1',
        lines: [{ itemId: 'chicken', qty: 0.2, wastePct: 0 }, { itemId: 'bread', qty: 1, wastePct: 0 }],
        packagingItemId: 'box', packagingQty: 1,
        laborMinutes: 0, laborRatePerHour: 0, overheadPct: 0, yieldQty: 1, targetMarginPct: 60
    }];
    state.levels = [
        { branchId: 'br1', itemId: 'chicken', qty: 10, avgCost: 2000 },
        { branchId: 'br1', itemId: 'bread', qty: 20, avgCost: 150 },
        { branchId: 'br1', itemId: 'box', qty: 50, avgCost: 50 }
    ];
    state.customers = [{
        id: 'c1', name: 'سامي', phone: '0599000000', points: 0, totalSpend: 0,
        visits: 0, ordersCount: 0, tier: 'bronze', couponUses: {}
    }];
    state.coupons = [{ code: 'SAVE10', type: 'percent', value: 10, active: true, maxUses: 100, uses: 0, stackable: false }];
    state.drivers = [{
        id: 'd1', name: 'خالد', phone: '0599888888', status: 'available', activeDeliveries: 0,
        maxConcurrent: 3, rating: 4.8, active: true, cashOnHand: 0, earningsPending: 0
    }];
    state.zones = [{ id: 'z1', name: 'المركز', baseFee: 500, perKm: 100, minOrder: 0 }];
    return state;
}

function cartDraft(over = {}) {
    return {
        branchId: 'br1',
        channel: 'takeaway',
        lines: [{ productId: 'p1', name: 'شاورما', qty: 2, unitPrice: 2000, modifiers: [] }],
        payments: [{ method: 'cash', amount: 5000 }],
        customerId: 'c1',
        ...over
    };
}

function expectBalanced(state, label) {
    const tb = trialBalance(state.journals, state.accounts);
    assert.equal(tb.balanced, true, `${label}: ميزان المراجعة غير متوازن`);
    const bs = balanceSheet(state.journals, state.accounts, { asOf: new Date() });
    assert.equal(bs.balanced, true, `${label}: الميزانية غير متوازنة`);
}

test('operations: بيع نقدي كامل — مخزون، قيد، ولاء، باقي', () => {
    const state = makeState();
    const { state: next, sale, warnings } = commitSale(state, cartDraft());

    assert.equal(sale.subtotal, 4000);
    assert.equal(sale.taxTotal, 400);
    assert.equal(sale.total, 4400);
    assert.equal(sale.change, 600);
    assert.equal(sale.status, 'paid');
    assert.equal(sale.costTotal, 2 * (0.2 * 2000 + 150 + 50)); // 1200 شامل التغليف
    // ولاية الحالة الأصلية لا تتغير (immutability)
    assert.equal(state.sales.length, 0);

    const chicken = getLevel(next, 'br1', 'chicken');
    const bread = getLevel(next, 'br1', 'bread');
    assert.equal(chicken.qty, 9.6);
    assert.equal(bread.qty, 18);
    assert.equal(getLevel(next, 'br1', 'box').qty, 48);
    assert.equal(next.stockMoves.length, 3);

    assert.equal(sale.loyaltyEarned, 44);
    assert.equal(next.customers[0].points, 44);
    assert.equal(next.customers[0].totalSpend, 4400);
    assert.equal(next.customers[0].visits, 1);

    expectBalanced(next, 'بيع');
    const pl = incomeStatement(next.journals, next.accounts, {});
    assert.equal(pl.revenue, 4000);
    assert.equal(pl.cogs, 1200);
    assert.equal(pl.netProfit, 2800);
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.VAT_OUTPUT), 400);
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.CASH), 4400);
});

test('operations: كوبون + استبدال نقاط + سقف 50%', () => {
    let state = makeState();
    state.customers[0].points = 5000;
    const { state: next, sale } = commitSale(state, cartDraft({
        couponCode: 'SAVE10',
        redeemPoints: 3000,
        payments: [{ method: 'card', amount: 10000 }]
    }));
    // صافي بعد الكوبون 3600 ، سقف النقاط 1800 (50%)
    assert.equal(sale.discountTotal, 400 + 1800);
    assert.equal(sale.loyaltyRedeemedPoints, 1800);
    assert.equal(sale.total, 3600 - 1800 + 180);
    // رصيد النقاط: 5000 - 1800 + المكتسبة
    assert.equal(next.customers[0].points, 5000 - 1800 + sale.loyaltyEarned);
    assert.equal(sale.couponCode, 'SAVE10');
    assert.equal(next.coupons[0].uses, 1);
    expectBalanced(next, 'كوبون');
});

test('operations: بيع توصيل مع سائق — يقيّد النقد لدى السائق والبقشيش', () => {
    let state = makeState();
    const { state: next, sale } = commitSale(state, cartDraft({
        channel: 'delivery',
        driverId: 'd1',
        deliveryFee: 500,
        tip: 300,
        payments: [{ method: 'cash', amount: 5200 }]
    }));
    // 4000 + 400 ضريبة + 500 توصيل + 300 بقشيش
    assert.equal(sale.total, 5200);
    const delivery = next.deliveries[0];
    assert.equal(delivery.status, 'assigned');
    assert.equal(delivery.driverId, 'd1');
    assert.equal(delivery.cod, true);
    assert.equal(next.drivers[0].status, 'busy');
    assert.equal(next.drivers[0].activeDeliveries, 1);
    // النقد يذهب إلى حساب السائق لا الصندوق
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.CASH), 0);
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.DRIVER_CASH), 5200);
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.DRIVER_COMMISSION_PAYABLE), 300);
    expectBalanced(next, 'توصيل');

    const picked = updateDeliveryStatus(next, { deliveryId: delivery.id, status: 'picked_up' }).state;
    const onWay = updateDeliveryStatus(picked, { deliveryId: delivery.id, status: 'on_the_way' }).state;
    const delivered = updateDeliveryStatus(onWay, { deliveryId: delivery.id, status: 'delivered' });
    assert.equal(delivered.state.deliveries[0].status, 'delivered');
    assert.equal(delivered.state.drivers[0].cashOnHand, 5200);
    // مستحقات: 300 ثابت + 10% من 500 (عمولة) + 300 بقشيش = 650
    assert.equal(delivered.state.deliveries[0].commission, 350);
    assert.equal(delivered.state.drivers[0].earningsPending, 650);
    expectBalanced(delivered.state, 'تسليم');

    const settled = settleDriverCash(delivered.state, { driverId: 'd1', amount: 5200 });
    assert.equal(settled.state.drivers[0].cashOnHand, 0);
    assert.equal(accountBalance(settled.state.journals, settled.state.accounts, ACCOUNTS.DRIVER_CASH), 0);
    expectBalanced(settled.state, 'توريد نقد السائق');
});

test('operations: استرداد فاتورة يعيد المخزون ويعكس القيد', () => {
    const state = makeState();
    const { state: sold, sale } = commitSale(state, cartDraft());
    const { state: refunded } = refundSaleCompletely(sold, sale.id, { reason: 'خطأ في الطلب' });
    assert.equal(refunded.sales[0].status, 'refunded');
    assert.equal(getLevel(refunded, 'br1', 'chicken').qty, 10);
    assert.equal(getLevel(refunded, 'br1', 'bread').qty, 20);
    expectBalanced(refunded, 'استرداد');
    const pl = incomeStatement(refunded.journals, refunded.accounts, {});
    assert.equal(pl.revenue, 0);
    assert.equal(pl.cogs, 0);
});

test('operations: استردادات جزئية متعددة — ضريبة وبقشيش ومخزون حسب الأصناف الفعلية', () => {
    const state = makeState();
    const { state: sold, sale } = commitSale(state, cartDraft());
    assert.equal(sale.total, 4400);
    assert.equal(getLevel(sold, 'br1', 'chicken').qty, 9.6);

    const first = refundSaleCompletely(sold, sale.id, {
        amount: 1000,
        items: [{ productId: 'p1', qty: 1 }],
        reason: 'إرجاع قطعة',
        token: 'refund-token-1',
        fingerprint: 'fp-1'
    });
    assert.equal(first.sale.status, 'partial_refund');
    assert.equal(first.sale.refundedTotal, 1000);
    assert.equal(first.sale.items[0].refundedQty, 1);
    assert.equal(getLevel(first.state, 'br1', 'chicken').qty, 9.8);
    assert.equal(getLevel(first.state, 'br1', 'bread').qty, 19);
    assert.equal(getLevel(first.state, 'br1', 'box').qty, 49);
    assert.equal(first.refund.amount, 1000);
    assert.equal(first.refund.items[0].qty, 1);
    expectBalanced(first.state, 'استرداد جزئي أول');

    const second = refundSaleCompletely(first.state, sale.id, {
        amount: 3400,
        items: [{ productId: 'p1', qty: 1 }],
        reason: 'إرجاع الباقي',
        token: 'refund-token-2',
        fingerprint: 'fp-2'
    });
    assert.equal(second.sale.status, 'refunded');
    assert.equal(second.sale.refundedTotal, 4400);
    assert.equal(second.sale.refunds.length, 2);
    assert.equal(second.sale.refunds.reduce((sum, refund) => sum + refund.taxBack, 0), 400);
    assert.equal(getLevel(second.state, 'br1', 'chicken').qty, 10);
    assert.equal(getLevel(second.state, 'br1', 'bread').qty, 20);
    assert.equal(getLevel(second.state, 'br1', 'box').qty, 50);
    expectBalanced(second.state, 'استرداد كامل بعد جزئي');
    const pl = incomeStatement(second.state.journals, second.state.accounts, {});
    assert.equal(pl.revenue, 0);
    assert.equal(pl.cogs, 0);

    assert.throws(
        () => refundSaleCompletely(second.state, sale.id, { amount: 1 }),
        /مستردة بالكامل/
    );
});

test('operations: استرداد جزئي بلا أصناف لا يعيد مخزوناً، والكميات الزائدة تُرفض', () => {
    const state = makeState();
    const { state: sold, sale } = commitSale(state, cartDraft());
    const partial = refundSaleCompletely(sold, sale.id, { amount: 500, reason: 'خصم نقدي' });
    assert.equal(getLevel(partial.state, 'br1', 'chicken').qty, 9.6);
    assert.equal(partial.refund.items.length, 0);
    assert.equal(partial.sale.status, 'partial_refund');
    expectBalanced(partial.state, 'استرداد نقدي بلا إرجاع');

    assert.throws(
        () => refundSaleCompletely(sold, sale.id, {
            amount: 500,
            items: [{ productId: 'p1', qty: 3 }]
        }),
        /تتجاوز الكمية المتبقية/
    );
    assert.throws(
        () => refundSaleCompletely(sold, sale.id, { amount: 5000 }),
        /تتجاوز المتبقي/
    );
});

test('operations: استرداد جزئي مع بقشيش وولاء — لا يُعكس أكثر من الأصل', () => {
    const state = makeState();
    const { state: sold, sale } = commitSale(state, cartDraft({ tip: 300 }));
    assert.equal(sale.tip, 300);
    const pointsAfterSale = sold.customers[0].points;
    assert.ok(pointsAfterSale > 0);

    const firstAmount = 1000;
    const first = refundSaleCompletely(sold, sale.id, { amount: firstAmount, reason: 'جزئي', items: [{ productId: 'p1', qty: 1 }] });
    assert.equal(first.refund.tipBack, Math.round(300 * firstAmount / sale.total));
    assert.ok(first.journal.lines.some(line => line.account === ACCOUNTS.DRIVER_COMMISSION_PAYABLE && line.debit === first.refund.tipBack));
    expectBalanced(first.state, 'استرداد جزئي مع بقشيش');

    const remaining = sale.total - firstAmount;
    const second = refundSaleCompletely(first.state, sale.id, { amount: remaining, reason: 'الباقي', items: [{ productId: 'p1', qty: 1 }] });
    const totalTipBack = second.sale.refunds.reduce((sum, refund) => sum + refund.tipBack, 0);
    assert.equal(totalTipBack, 300, 'مجموع عكس البقشيش لا يتجاوز الأصل');
    assert.equal(second.sale.refunds.reduce((sum, refund) => sum + refund.taxBack, 0), sale.taxTotal);
    assert.equal(second.state.customers[0].points, 0);
    assert.equal(second.state.customers[0].totalSpend, 0);
    expectBalanced(second.state, 'استرداد كامل بعد جزئي مع بقشيش');
});

test('operations: دورة الشراء — أمر شراء، استلام جزئي، متوسط تكلفة', () => {
    let state = makeState();
    state.suppliers = [{ id: 's1', name: 'مورد الدجاج', active: true }];
    const po = createPurchaseOrder(state, {
        supplierId: 's1', branchId: 'br1',
        lines: [{ itemId: 'chicken', qty: 10, unitCost: 1800 }]
    });
    let next = po.state;
    assert.equal(next.purchaseOrders[0].status, 'draft');
    assert.equal(next.purchaseOrders[0].total, 19800); // شامل الضريبة
    next = receivePurchaseOrder(next, next.purchaseOrders[0].id, { paid: 9000 }).state;
    const level = getLevel(next, 'br1', 'chicken');
    assert.equal(level.qty, 20);
    // (10×2000 + 10×1800) / 20 = 1900
    assert.equal(level.avgCost, 1900);
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.INVENTORY), 18000);
    assert.equal(accountBalance(next.journals, next.accounts, ACCOUNTS.VAT_INPUT), 1800);
    expectBalanced(next, 'شراء');
});

test('operations: الهدر والجرد والتحويل', () => {
    let state = makeState();
    const wasted = recordWaste(state, { branchId: 'br1', itemId: 'chicken', qty: 1, reason: 'تلف' });
    assert.equal(getLevel(wasted.state, 'br1', 'chicken').qty, 9);
    assert.equal(wasted.value, 2000);
    expectBalanced(wasted.state, 'هدر');

    const counted = stockCount(wasted.state, {
        branchId: 'br1',
        counts: [{ itemId: 'chicken', countedQty: 7 }, { itemId: 'bread', countedQty: 18 }]
    });
    assert.equal(getLevel(counted.state, 'br1', 'chicken').qty, 7);
    assert.equal(getLevel(counted.state, 'br1', 'bread').qty, 18);
    expectBalanced(counted.state, 'جرد');

    const moved = transferStock(counted.state, {
        fromBranchId: 'br1', toBranchId: 'br2',
        lines: [{ itemId: 'chicken', qty: 2 }]
    });
    assert.equal(getLevel(moved.state, 'br1', 'chicken').qty, 5);
    assert.equal(getLevel(moved.state, 'br2', 'chicken').qty, 2);
    expectBalanced(moved.state, 'تحويل');
    assert.throws(() => transferStock(counted.state, {
        fromBranchId: 'br1', toBranchId: 'br2', lines: [{ itemId: 'chicken', qty: 999 }]
    }), /غير كاف|متاح/);
});

test('operations: الوردية — العهدة والفرق', () => {
    let state = makeState();
    const shift = openShift(state, { branchId: 'br1', cashier: 'ليلى', openingFloat: 10000 });
    const sessionId = shift.session.id;
    const sold = commitSale(shift.state, cartDraft({ sessionId })).state;
    const closed = closeShift(sold, { sessionId, countedCash: 15000 });
    const session = closed.state.sessions[0];
    assert.equal(session.status, 'closed');
    // المتوقع = 10000 + 4400 - 600
    // 10000 عهدة + 4400 صافي تحصيل نقدي
    assert.equal(session.expectedCash, 14400);
    assert.equal(session.countedCash, 15000);
    assert.equal(session.variance, 600);
    expectBalanced(closed.state, 'وردية');
});

test('operations: تسوية الضريبة وإدخال صنف جديد', () => {
    let state = makeState();
    const sold = commitSale(state, cartDraft()).state;
    const settled = settleVat(sold, { from: new Date(Date.now() - 86400000), to: new Date() });
    assert.equal(accountBalance(settled.state.journals, settled.state.accounts, ACCOUNTS.VAT_OUTPUT), 0);
    assert.ok(settled.amount > 0);
    expectBalanced(settled.state, 'ضريبة');

    const added = addInventoryItem(makeState(), { name: 'بصل', unit: 'kg', unitCost: 500 }, { branchId: 'br1', openingQty: 3 });
    assert.equal(getLevel(added.state, 'br1', added.item.id).qty, 3);
    assert.equal(accountBalance(added.state.journals, added.state.accounts, ACCOUNTS.INVENTORY), 1500);
    expectBalanced(added.state, 'صنف جديد');
});

test('operations: مؤشرات اللوحة', () => {
    const state = commitSale(makeState(), cartDraft()).state;
    const metrics = dashboardMetrics(state, { from: new Date(Date.now() - 86400000), to: new Date() });
    assert.equal(metrics.orders, 1);
    assert.equal(metrics.revenue, 4400);
    assert.equal(metrics.avgTicket, 4400);
    assert.equal(metrics.cost, 1200);
    assert.equal(metrics.itemsSold, 2);
    assert.ok(metrics.marginPct > 70);
});
