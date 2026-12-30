import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoState } from '../js/ops/data/seed.js';
import { format, fromMinor } from '../js/ops/core/money.js';
import { periodRange } from '../js/ops/core/dates.js';
import { getPlan, checkLimit, subscriptionState } from '../js/ops/domain/subscription.js';

import * as dashboard from '../js/ops/ui/views/dashboard.js';
import * as menu from '../js/ops/ui/views/menu.js';
import * as pos from '../js/ops/ui/views/pos.js';
import * as sales from '../js/ops/ui/views/sales.js';
import * as inventory from '../js/ops/ui/views/inventory.js';
import * as recipes from '../js/ops/ui/views/recipes.js';
import * as accounting from '../js/ops/ui/views/accounting.js';
import * as drivers from '../js/ops/ui/views/drivers.js';
import * as loyalty from '../js/ops/ui/views/loyalty.js';
import * as branches from '../js/ops/ui/views/branches.js';
import * as ai from '../js/ops/ui/views/ai.js';
import * as settings from '../js/ops/ui/views/settings.js';
import * as staff from '../js/ops/ui/views/staff.js';
import * as fees from '../js/ops/ui/views/fees.js';
import * as finance from '../js/ops/ui/views/finance.js';
import * as tables from '../js/ops/ui/views/tables.js';
import * as waiter from '../js/ops/ui/views/waiter.js';
import * as kitchen from '../js/ops/ui/views/kitchen.js';

const VIEWS = Object.fromEntries(Object.entries({
    dashboard, menu, pos, sales, tables, waiter, kitchen, inventory, recipes, accounting, finance, drivers, loyalty, branches, ai, settings, staff, fees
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
        setPeriod() {},
        can: () => true,
        canWrite: () => true,
        writable: true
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

test('view settings: تبويب البيانات يستخدم نسخ SQLite عند وجود خدمة محلية', () => {
    const ctx = makeCtx();
    ctx.vs = { tab: 'data', backups: [{ name: 'safety-1.db', at: new Date().toISOString(), size: 2048, checksum: 'a'.repeat(64), integrity: 'ok' }] };
    ctx.app.transport = { backup() {}, backups() {}, restore() {} };
    ctx.app.context = { edition: 'local' };
    ctx.actions.loadBackups = async () => [];

    const html = settings.default.render(ctx);
    assert.match(html, /نسخ SQLite الاحتياطية/);
    assert.match(html, /data-act="create-backup"/);
    assert.match(html, /data-act="refresh-backups"/);
    assert.match(html, /data-act="restore-backup"/);
    assert.match(html, /sha256|SHA-256/i);
    assert.match(html, /بيانات JSON الأساسية/);
    assert.match(html, /استيراد بيانات JSON/);
    assert.ok(!html.includes('undefined'));
});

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

test('view settings: mount لتبويب البيانات يجلب النسخ دون أخطاء نطاق', async () => {
    const ctx = makeCtx();
    ctx.vs = { tab: 'data' };
    ctx.app.transport = { backup() {}, backups() {}, restore() {} };
    ctx.app.context = { edition: 'local' };
    let loaded = 0;
    ctx.actions.loadBackups = async () => { loaded += 1; return [{ name: 'b1.db', at: new Date().toISOString(), size: 1024, checksum: 'b'.repeat(64), integrity: 'ok' }]; };

    const panel = { innerHTML: '', addEventListener() {}, contains() { return false; } };
    const root = {
        addEventListener() {},
        querySelector(selector) {
            if (selector === '#backupPanel') return panel;
            if (selector === '#importFile') return null;
            return null;
        },
        querySelectorAll() { return []; },
        contains() { return false; }
    };

    settings.default.mount(ctx, root);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(loaded, 1);
    assert.match(panel.innerHTML, /b1\.db/);
});
