// فحص واجهة لوحة المنصة في DOM حقيقي (jsdom) بدون Firebase ولا بيانات وهمية
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../platform/index.html', import.meta.url), 'utf8');

function makeSdk({ claims, data = {} }) {
    const calls = [];
    const callable = name => async payload => {
        calls.push({ name, payload });
        return { data: data[name] ?? {} };
    };
    return {
        calls,
        callable,
        onAuthStateChanged: async callback => {
            await callback({
                email: 'owner@platform.test',
                getIdTokenResult: async () => ({ claims })
            });
        }
    };
}

async function boot({ claims, data }) {
    const dom = new JSDOM(html, {
        url: 'http://localhost/platform/',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Blob = dom.window.Blob;
    globalThis.URL = dom.window.URL;
    globalThis.location = dom.window.location;
    const sdk = makeSdk({ claims, data });
    globalThis.__LAMSA_PLATFORM_SDK = sdk;
    await import(`../js/platform/ui/console.js?t=${Math.random()}`);
    await new Promise(resolve => setTimeout(resolve, 30));
    return { dom, sdk };
}

test('لوحة المنصة: حساب بلا صلاحية منصة يُرفض ولا تظهر اللوحة', async () => {
    const { dom } = await boot({ claims: {} });
    const doc = dom.window.document;
    assert.equal(doc.querySelector('#app-view').hidden, true);
    assert.equal(doc.querySelector('#login-view').hidden, false);
    assert.match(doc.querySelector('#login-err').textContent, /ليس مسؤول منصة/);
    delete globalThis.__LAMSA_PLATFORM_SDK;
});

test('لوحة المنصة: مسؤول منصة يرى الحالة الفارغة بلا بيانات وهمية', async () => {
    const { dom, sdk } = await boot({
        claims: { platformAdmin: true, platformRole: 'platform_owner' },
        data: {
            platformOverview: { overview: { totals: { tenants: 0, active: 0, expiringSoon: 0, expired: 0, suspended: 0 }, storageModes: {}, versions: {} } },
            platformListTenants: { tenants: [] },
            platformListPlans: { plans: [{ id: 'starter', name: 'بداية', features: [], limits: {} }] },
            platformListAudit: { entries: [] }
        }
    });
    const doc = dom.window.document;
    assert.equal(doc.querySelector('#app-view').hidden, false);
    const main = doc.querySelector('#main');
    assert.match(main.textContent, /إجمالي المطاعم/);
    assert.match(main.textContent, /لا يوجد سجل بعد/);
    assert.ok(sdk.calls.some(call => call.name === 'platformOverview'));

    // التنقل إلى المطاعم يعرض حالة فارغة صريحة (لا بطاقات تجريبية)
    dom.window.location.hash = '#/tenants';
    dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(doc.querySelector('#main').textContent, /لا يوجد مطاعم بعد/);
    assert.equal(doc.querySelectorAll('.tenant-card').length, 0);
    delete globalThis.__LAMSA_PLATFORM_SDK;
});
