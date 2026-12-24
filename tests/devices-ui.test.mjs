import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { bootTenant } from './support/tenant-fixture.mjs';
import { buildDemoState } from '../js/ops/data/seed.js';
import { subscriptionState } from '../js/ops/domain/subscription.js';
import settings from '../js/ops/ui/views/settings.js';

test('واجهة الأجهزة: تعرض الأجهزة الحقيقية من خدمة المطعم مع آخر اتصال والإصدار', async () => {
    const t = await bootTenant();
    const dom = new JSDOM('<!doctype html><html><body><div id="view"></div></body></html>', {
        url: 'https://127.0.0.1/ops/#/settings'
    });
    const { window } = dom;
    const previous = {};
    for (const key of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'MouseEvent']) {
        previous[key] = globalThis[key];
        globalThis[key] = window[key];
    }
    try {
        const state = buildDemoState();
        const root = window.document.getElementById('view');
        const app = {
            transport: t.transport(),
            deviceKey: t.service.db().listDevices()[0].id,
            can: permission => permission === 'devices.manage' || permission === 'devices.view',
            rerender() {},
            toast() {},
            openModal() {},
            closeModal() {}
        };
        const ctx = {
            app,
            state,
            settings: { ...state.settings, currency: 'ILS' },
            branch: null,
            branchId: 'all',
            period: null,
            currency: 'ILS',
            fmt: value => String(value),
            num: value => new Intl.NumberFormat('ar-EG').format(Number(value) || 0),
            vs: { tab: 'devices' },
            subscription: subscriptionState(state.subscription)
        };
        ctx.actions = {};
        root.innerHTML = settings.render(ctx);
        settings.mount(ctx, root);
        await new Promise(resolve => setTimeout(resolve, 250));

        const html = root.innerHTML;
        assert.match(html, /الجهاز الأساسي/, 'الجهاز الحقيقي غير معروض');
        assert.match(html, /1\.1\.0/, 'إصدار التطبيق غير معروض');
        assert.match(html, /هذا الجهاز/, 'الجهاز الحالي غير مميز');
        assert.match(html, /فعّال/, 'حالة الجهاز غير معروضة');
        assert.ok(html.includes(t.service.db().tenantId), 'معرّف المطعم غير معروض');
        assert.match(html, /الترخيص:/, 'حالة الترخيص غير معروضة');
        assert.match(html, /التسجيل:/, 'حالة التسجيل غير معروضة');
        assert.equal(html.includes('جارٍ تحميل الأجهزة'), false);
    } finally {
        await t.stop();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
    }
});
