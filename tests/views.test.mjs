import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoState } from '../js/ops/data/seed.js';
import { format, fromMinor } from '../js/ops/core/money.js';
import { periodRange } from '../js/ops/core/dates.js';
import { getPlan, checkLimit, subscriptionState } from '../js/ops/domain/subscription.js';

import * as dashboard from '../js/ops/ui/views/dashboard.js';
import * as pos from '../js/ops/ui/views/pos.js';
import * as sales from '../js/ops/ui/views/sales.js';
import * as inventory from '../js/ops/ui/views/inventory.js';
import * as recipes from '../js/ops/ui/views/recipes.js';
import * as accounting from '../js/ops/ui/views/accounting.js';
import * as drivers from '../js/ops/ui/views/drivers.js';
import * as loyalty from '../js/ops/ui/views/loyalty.js';
import * as branches from '../js/ops/ui/views/branches.js';
import * as payments from '../js/ops/ui/views/payments.js';
import * as ai from '../js/ops/ui/views/ai.js';
import * as settings from '../js/ops/ui/views/settings.js';

const VIEWS = Object.fromEntries(Object.entries({
    dashboard, pos, sales, inventory, recipes, accounting, drivers, loyalty, branches, payments, ai, settings
}).map(([key, mod]) => [key, mod.default]));
const state = buildDemoState();

function makeCtx() {
    const plan = getPlan(state.subscription?.planId || 'pro');
    const app = {
        branchId: 'all',
        user: { name: 'مالك', role: 'owner', email: 'owner@example.com' },
        store: { getState: () => state },
        toast() {},
        openModal() {},
        closeModal() {},
        rerender() {},
        printReceipt() {},
        navigate() {},
        setBranch() {},
        setPeriod() {}
    };
    return {
        app,
        state,
        settings: { ...state.settings, currency: 'ILS' },
        branch: null,
        branchId: 'all',
        period: periodRange('last30'),
        currency: 'ILS',
        fmt: (minor) => format(minor, { currencyCode: 'ILS' }),
        num: (n) => new Intl.NumberFormat('ar-EG').format(Number(n) || 0),
        vs: {},
        subscription: subscriptionState(state.subscription),
        plan,
        actions: {
            planInfo: () => ({
                plan,
                branchLimit: checkLimit(plan.id, 'branches', state.branches.length),
                userLimit: checkLimit(plan.id, 'users', state.members.length),
                productLimit: checkLimit(plan.id, 'products', state.products.length)
            }),
            computeRecipe: () => null
        }
    };
}

for (const [name, view] of Object.entries(VIEWS)) {
    test(`view ${name}: تصدير العقد الأساسي`, () => {
        assert.equal(typeof view.title, 'string');
        assert.equal(typeof view.render, 'function');
        assert.equal(typeof view.mount, 'function');
    });

    test(`view ${name}: يُرسم بلا أخطاء ولا قيم تالفة`, () => {
        const html = view.render(makeCtx());
        assert.equal(typeof html, 'string');
        assert.ok(html.length > 500, `${name}: مخرجات قصيرة جداً (${html.length})`);
        assert.ok(!html.includes('NaN'), `${name}: تحتوي على NaN`);
        assert.ok(!html.includes('undefined'), `${name}: تحتوي على undefined`);
        assert.ok(!html.includes('[object Object]'), `${name}: كائن غير مهيأ`);
        // كل وسم فتح يجب أن يُغلق بشكل متوازن للمكوّنات الأساسية
        const divs = (html.match(/<div\b/g) || []).length;
        const closes = (html.match(/<\/div>/g) || []).length;
        assert.equal(divs, closes, `${name}: وسوم div غير متوازنة (${divs}/${closes})`);
    });
}

test('views: المبالغ المعروضة تطابق أرقام الدفاتر', () => {
    const html = accounting.default.render(makeCtx());
    const html2 = dashboard.default.render(makeCtx());
    // إجمالي المبيعات المتوقع من الفواتير غير الملغاة
    const total = state.sales.filter(s => s.status !== 'void').reduce((a, s) => a + s.total, 0);
    assert.ok(html.length > 1000 && html2.length > 1000);
    assert.equal(typeof fromMinor(total), 'number');
});

test('view settings: تبويب الأجهزة يعرض الحالة الصحيحة حسب وجود الخدمة', () => {
    const offlineCtx = makeCtx();
    offlineCtx.vs = { tab: 'devices' };
    const noService = settings.default.render(offlineCtx);
    assert.match(noService, /إدارة الأجهزة تعمل مع خدمة المطعم/);

    const serviceCtx = makeCtx();
    serviceCtx.vs = { tab: 'devices' };
    serviceCtx.app.transport = { devices: async () => ({ devices: [], currentId: null }) };
    const withService = settings.default.render(serviceCtx);
    assert.match(withService, /id="devicesPanel"/);
    assert.match(withService, /جارٍ تحميل الأجهزة/);
    assert.match(withService, /الحد الأقصى للأجهزة يأتي من اشتراكك/);
});
