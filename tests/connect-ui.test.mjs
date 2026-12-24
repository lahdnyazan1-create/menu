import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function installGlobals(window) {
    for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'HTMLElement', 'Node',
        'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'confirm', 'alert', 'FileReader', 'Blob', 'FormData']) {
        if (window[key] !== undefined) {
            try { globalThis[key] = window[key]; } catch { /* getter-only */ }
        }
    }
    try { Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true }); } catch { /* ignore */ }
    globalThis.requestAnimationFrame = window.requestAnimationFrame?.bind(window) || (fn => setTimeout(fn, 0));
    globalThis.matchMedia ||= () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
    window.print = () => {};
    globalThis.print = () => {};
}

test('نموذج الاتصال: نجاح الدخول يفتح التطبيق ويحفظ بيانات الخدمة', async (t) => {
    const html = readFileSync(path.join(root, 'ops', 'index.html'), 'utf8');
    const dom = new JSDOM(html, { url: 'https://192.168.14.157:8787/ops/', pretendToBeVisual: true });
    const { window } = dom;
    installGlobals(window);

    const originalFetch = globalThis.fetch;
    const originalSetInterval = globalThis.setInterval;
    globalThis.setInterval = () => 0;
    globalThis.fetch = async (url) => {
        const target = String(url);
        const body = target.endsWith('/api/auth/login')
            ? { ok: true, token: 'test-token', user: { id: 'u1', email: 'blbn@gmail.com', role: 'owner', permissions: ['*'] } }
            : target.endsWith('/api/me')
                ? { ok: true, user: { id: 'u1', email: 'blbn@gmail.com', role: 'owner', permissions: ['*'] }, entitlements: { features: [], limits: {}, writable: true } }
                : { ok: true, docs: [], cursor: 0 };
        return { ok: true, status: 200, json: async () => body };
    };

    t.after(() => {
        globalThis.fetch = originalFetch;
        globalThis.setInterval = originalSetInterval;
        dom.window.close();
    });

    const { boot } = await import(path.join(root, 'js/ops/ui/app.js'));
    await boot();
    const document = window.document;
    document.getElementById('svc-url').value = 'https://192.168.14.157:8787';
    document.getElementById('svc-tenant').value = 'bl-lbn';
    document.getElementById('svc-key').value = 'RCSZZhjID4qyI6Jx62-3XwNLmK6_TXhYb9YnSIcqAtA';
    document.getElementById('svc-email').value = 'blbn@gmail.com';
    document.getElementById('svc-password').value = 'Lamsa-4a7e9f69a6a7b191';
    document.getElementById('connect-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 500));

    assert.ok(window.__lamsaOps, 'يجب أن يبدأ التطبيق بعد نجاح الاتصال');
    assert.doesNotMatch(document.getElementById('app').textContent, /persistent is not defined/);
    assert.equal(window.localStorage.getItem('lamsa-ops-service'), 'https://192.168.14.157:8787');
    assert.equal(window.localStorage.getItem('lamsa-ops-tenant'), 'bl-lbn');
});
