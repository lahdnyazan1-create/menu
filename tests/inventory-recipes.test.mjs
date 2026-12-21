import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createItem, newLevel, receive, issue, adjustToCount, transfer, valuation,
    stockStatus, reorderSuggestion, averageDailyUsage, usageFromMoves, convertQty, roundQty
} from '../js/ops/domain/inventory.js';
import {
    createRecipe, computeRecipeCost, marginAnalysis, suggestPrice, costImpact, productPrice
} from '../js/ops/domain/recipes.js';

const chicken = createItem({ id: 'chicken', name: 'دجاج', unit: 'kg', unitCost: 2000, reorderPoint: 3, parLevel: 10 });
const bread = createItem({ id: 'bread', name: 'خبز', unit: 'piece', unitCost: 150, reorderPoint: 10, parLevel: 50 });

test('inventory: الاستلام يحسب متوسط التكلفة المرجّح', () => {
    let level = newLevel('br1', 'chicken', 10, 2000); // 20000
    const res = receive(level, { qty: 10, unitCost: 3000 }); // +30000
    assert.equal(res.level.qty, 20);
    assert.equal(res.level.avgCost, 2500);
    assert.equal(res.value, 30000);
    const res2 = receive(res.level, { qty: 0, unitCost: 9999 });
    assert.equal(res2.level.avgCost, 2500, 'استلام صفري لا يغيّر التكلفة');
});

test('inventory: الصرف لا يسمح بالسالب ويسجل النقص', () => {
    const level = newLevel('br1', 'chicken', 5, 2000);
    const res = issue(level, { qty: 2 });
    assert.equal(res.level.qty, 3);
    assert.equal(res.value, 4000);
    const over = issue(res.level, { qty: 10 });
    assert.equal(over.level.qty, 0);
    assert.equal(over.shortage, 7);
    assert.equal(over.value, 6000);
});

test('inventory: الجرد والتحويل بين الفروع', () => {
    const level = newLevel('br1', 'bread', 20, 150);
    const counted = adjustToCount(level, { countedQty: 17 });
    assert.equal(counted.varianceQty, -3);
    assert.equal(counted.varianceValue, -450);

    const from = newLevel('br1', 'bread', 20, 150);
    const to = newLevel('br2', 'bread', 2, 160);
    const moved = transfer(from, to, { qty: 5 });
    assert.equal(moved.from.qty, 15);
    assert.equal(moved.to.qty, 7);
    assert.equal(moved.value, 750);
    assert.equal(moved.to.avgCost, Math.round((2 * 160 + 5 * 150) / 7));
});

test('inventory: الحالة والتنبيهات والتقييم', () => {
    assert.equal(stockStatus(chicken, { qty: 0 }).status, 'out');
    assert.equal(stockStatus(chicken, { qty: 2 }).status, 'low');
    assert.equal(stockStatus(chicken, { qty: 8 }).status, 'ok');

    const v = valuation([
        newLevel('br1', 'chicken', 4, 2000),
        newLevel('br2', 'chicken', 6, 2200)
    ], [chicken]);
    assert.equal(v.total, 4 * 2000 + 6 * 2200);
    assert.equal(v.rows.length, 2);

    const suggestion = reorderSuggestion(chicken, { qty: 1 }, { dailyUsage: 1, leadTimeDays: 3, safetyDays: 2, packSize: 5 });
    // الحاجة = 5 - 1 = 4 → مع عبوات 5 تصبح 5
    assert.equal(suggestion.qty, 5);
    assert.equal(suggestion.needed, true);
    assert.equal(reorderSuggestion(chicken, { qty: 30 }, { dailyUsage: 1 }).needed, false);
});

test('inventory: الاستهلاك اليومي والوحدات', () => {
    const moves = [
        { itemId: 'chicken', type: 'sale', qty: -2, at: new Date().toISOString() },
        { itemId: 'chicken', type: 'waste', qty: -1, at: new Date().toISOString() },
        { itemId: 'bread', type: 'sale', qty: -5, at: new Date().toISOString() },
        { itemId: 'chicken', type: 'receipt', qty: 10, at: new Date().toISOString() }
    ];
    assert.equal(usageFromMoves(moves, 'chicken'), 3);
    assert.equal(averageDailyUsage(moves, 'chicken', 3), 1);
    assert.equal(convertQty(1, 'kg', 'g'), 1000);
    assert.equal(convertQty(500, 'g', 'kg'), 0.5);
    assert.equal(roundQty(0.12345), 0.123);
});

test('recipes: وصفة كاملة مع هدر وعمالة ومصاريف', () => {
    const items = [
        { id: 'chicken', name: 'دجاج', unit: 'kg', unitCost: 2000 },
        { id: 'bread', name: 'خبز', unit: 'piece', unitCost: 150 },
        { id: 'box', name: 'علبة', unit: 'piece', unitCost: 80 }
    ];
    const recipe = createRecipe({
        productId: 'p1',
        lines: [
            { itemId: 'chicken', qty: 0.2, wastePct: 10 },
            { itemId: 'bread', qty: 1 }
        ],
        packagingItemId: 'box',
        packagingQty: 1,
        laborMinutes: 3,
        laborRatePerHour: 2000,
        overheadPct: 10,
        yieldQty: 1
    });
    const cost = computeRecipeCost(recipe, items, [], null);
    // دجاج: 0.2 * 1.1 * 2000 = 440 ، خبز 150 ، تغليف 80
    assert.equal(cost.materialPerPortion, 440 + 150 + 80);
    // عمالة: 3/60*2000 = 100
    assert.equal(cost.laborPerPortion, 100);
    // مصاريف 10% من (670+100) = 77
    assert.equal(cost.overheadPerPortion, 77);
    assert.equal(cost.totalCostPerPortion, 670 + 100 + 77);
    assert.equal(cost.missingItems, 0);
});

test('recipes: الهوامش واقتراح السعر', () => {
    const margin = marginAnalysis(3000, 1000, { vatRate: 17, priceIncludesVat: true });
    assert.equal(margin.netPrice, 2490);
    assert.ok(margin.marginPct > 55 && margin.marginPct < 65);
    assert.ok(margin.foodCostPct > 40);

    const suggestion = suggestPrice(1000, { targetMarginPct: 65, vatRate: 17, priceIncludesVat: true, roundTo: 25 });
    const check = marginAnalysis(suggestion.suggestedPrice, 1000, { vatRate: 17, priceIncludesVat: true });
    assert.ok(check.marginPct >= 64, `الهامش المقترح ${check.marginPct}%`);

    const freeMargin = suggestPrice(1000, { targetMarginPct: 0, vatRate: 0, roundTo: 1 });
    assert.ok(freeMargin.suggestedPrice >= 1000);
});

test('recipes: تكلفة الوصفة تتأثر بتكلفة المكوّن', () => {
    const items = [
        { id: 'chicken', name: 'دجاج', unit: 'kg', unitCost: 2000 },
        { id: 'bread', name: 'خبز', unit: 'piece', unitCost: 150 }
    ];
    const recipe = createRecipe({ productId: 'p1', lines: [{ itemId: 'chicken', qty: 0.5 }, { itemId: 'bread', qty: 1 }], yieldQty: 1 });
    const cost = computeRecipeCost(recipe, items);
    assert.equal(cost.materialPerPortion, 1150);
    const impact = costImpact('chicken', 20, [recipe], items);
    assert.equal(impact.affected, 1);
    assert.equal(impact.rows[0].before, 1150);
    assert.equal(impact.rows[0].after, Math.round(0.5 * 2400) + 150);
    assert.equal(productPrice({ prices: { 'عادي': 20 } }), 20);
    assert.equal(productPrice({ hasSizes: true, prices: { S: 10, M: 14, L: 18 } }), 14);
});
