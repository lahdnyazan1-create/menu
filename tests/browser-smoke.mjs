// ============================================================
//  دخان المتصفح — يشغّل قشرة /ops داخل DOM حقيقي (jsdom)
//  يتحقق من: الإقلاع، التنقل بين 20 مساراً، إضافة أصناف للسلة،
//  فتح مودال الدفع، وتأكيد البيع.
//  التشغيل:  npm run smoke   (يتطلب: npm i -D jsdom)
// ============================================================
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(path.join(root, 'ops', 'index.html'), 'utf8');

const dom = new JSDOM(html, { url: 'https://example.com/ops/#/dashboard', pretendToBeVisual: true });
const { window } = dom;
for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'HTMLElement', 'Node',
    'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'confirm', 'alert', 'FileReader', 'Blob', 'FormData']) {
    if (window[key] !== undefined) { try { globalThis[key] = window[key]; } catch { /* getter-only */ } }
}
try { Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true }); } catch { /* ignore */ }
globalThis.requestAnimationFrame = window.requestAnimationFrame?.bind(window) || (fn => setTimeout(fn, 0));
globalThis.cancelAnimationFrame = window.cancelAnimationFrame?.bind(window) || clearTimeout;
globalThis.matchMedia ||= () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
window.print = () => {};
globalThis.print = () => {};

const errors = [];
window.addEventListener('error', e => errors.push(String(e.error?.stack || e.message)));
process.on('unhandledRejection', e => errors.push('rejection: ' + (e?.stack || e)));

const results = [];
const fail = (name, detail) => { results.push({ name, ok: false, detail }); };
const pass = (name, detail = '') => { results.push({ name, ok: true, detail }); };

// حقن مخزن اختباري (بيانات اختبار فقط — مسار الإنتاج لا يستوردها)
const { buildDemoState } = await import(path.join(root, 'js/ops/data/seed.js'));
const { createLocalStore } = await import(path.join(root, 'js/ops/data/local-store.js'));
const demoState = buildDemoState();
demoState.members[0].salaryMonthly = 300000;
demoState.members[0].salaryAllowances = 50000;
demoState.members[0].branchIds = [demoState.branches[0].id];
window.__LAMSA_OPS_STORE__ = createLocalStore({ initialState: demoState });
window.__LAMSA_OPS_CONTEXT__ = {
    features: ['pos', 'sales', 'inventory', 'recipes', 'accounting', 'delivery', 'payments',
        'loyalty', 'aiAssistant', 'branches', 'digitalMenu', 'qrCode', 'purchasing', 'wasteCount',
        'tableOrdering', 'kitchenDisplay'],
    permissions: ['*'],
    writable: true,
    name: 'دار الشام',
    license: { state: 'active' },
    user: { name: 'مستخدم اختبار', role: 'owner', email: 'test@example.com' }
};
const { boot } = await import(path.join(root, 'js/ops/ui/app.js'));
await boot();
const doc = window.document;
const app = doc.getElementById('app');
const wait = ms => new Promise(r => setTimeout(r, ms));
await wait(200);

const nav = (hash) => {
    window.location.hash = `#/${hash}`;
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
};

if (app.textContent.length > 1000) pass('إقلاع القشرة', `${app.textContent.length} حرفاً`);
else fail('إقلاع القشرة', 'مخرجات فارغة');

const routes = ['dashboard', 'pos', 'sales', 'tables', 'waiter', 'kitchen', 'inventory', 'recipes', 'accounting', 'finance',
    'drivers', 'loyalty', 'branches', 'ai', 'settings', 'menu', 'staff', 'fees', 'printers', 'reports'];
for (const route of routes) {
    nav(route);
    await wait(120);
    const markup = app.innerHTML;
    if (/NaN|undefined|\[object Object\]/.test(markup)) fail(`مسار ${route}`, 'قيم تالفة في HTML');
    else if (markup.length < 500) fail(`مسار ${route}`, `مخرجات قصيرة (${markup.length})`);
    else pass(`مسار ${route}`, `${markup.length} حرفاً`);
}

// ---------- تدفق بيع كامل ----------
nav('pos');
await wait(200);
const tiles = app.querySelectorAll('[data-act="add-product"]');
if (!tiles.length) fail('سلة نقطة البيع', 'لا توجد أصناف قابلة للإضافة');
else {
    tiles[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await wait(60);
    app.querySelectorAll('[data-act="add-product"]')[1]?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await wait(80);
    const payBtn = app.querySelector('[data-act="pay"]');
    if (payBtn?.disabled) fail('سلة نقطة البيع', 'زر الدفع معطّل بعد إضافة أصناف');
    else pass('سلة نقطة البيع', 'أُضيف صنفان');

    // ---------- تعليق/استئناف الفاتورة ----------
    const holdBtn = app.querySelector('#posCart [data-act="hold-cart"]');
    if (!holdBtn) fail('تعليق الفاتورة', 'لا يوجد زر تعليق داخل السلة');
    else {
        holdBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await wait(120);
        const holdConfirm = doc.getElementById('modal-root').querySelector('[data-act="confirm"]');
        holdConfirm?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await wait(180);
        const stored = Object.keys(localStorage).filter(key => key.startsWith('lamsa-pos-holds-v1:'));
        if (!stored.length) fail('تعليق الفاتورة', 'لم تُحفظ المسودة محلياً');
        else {
            pass('تعليق الفاتورة', 'حُفظت المسودة وأُفرغت السلة');
            const heldBtn = app.querySelector('#posCart [data-act="held-carts"]');
            if (!heldBtn) fail('استئناف الفاتورة', 'لا يوجد زر للمعلّقة');
            else {
                heldBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
                await wait(120);
                const recall = doc.getElementById('modal-root').querySelector('[data-act="recall-hold"]');
                if (!recall) fail('استئناف الفاتورة', 'لا توجد مسودة قابلة للاستئناف');
                else {
                    recall.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
                    await wait(220);
                    const count = app.querySelectorAll('#posCart .cart-line').length;
                    if (count < 1) fail('استئناف الفاتورة', 'السلة فارغة بعد الاستئناف');
                    else pass('استئناف الفاتورة', `${count} سطراً في السلة`);
                }
            }
        }
    }

    const payButton = app.querySelector('#posCart [data-act="pay"]');
    if (!payButton) fail('مودال الدفع', 'زر الدفع غير موجود بعد الاستئناف');
    payButton?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await wait(150);
    const modalRoot = doc.getElementById('modal-root');
    const confirm = modalRoot.querySelector('[data-act="confirm"]');
    if (!confirm) fail('مودال الدفع', 'لم يُفتح أو لا يوجد زر تأكيد');
    else {
        pass('مودال الدفع', 'يفتح مع خيارات الدفع');
        confirm.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await wait(500);
        const visible = `${doc.getElementById('app').textContent} ${doc.getElementById('toast-root').textContent}`;
        const badText = visible.match(/.{0,40}(تعذر|فشل|حدث خطأ).{0,40}/);
        if (badText) fail('تأكيد البيع', `ظهر خطأ في الواجهة: ${badText[0]}`);
        else pass('تأكيد البيع', 'تمت العملية بلا أخطاء');
        nav('sales');
        await wait(300);
        if (/INV-\d{4}-\d{6}/.test(app.innerHTML)) pass('سجل الفواتير', 'الفاتورة الجديدة ظاهرة');
        else fail('سجل الفواتير', 'الفاتورة الجديدة غير ظاهرة');
    }
}

// ---------- الرواتب الأساسية ----------
nav('staff');
await wait(250);
const payrollTab = app.querySelector('[data-tab="payroll"]');
if (!payrollTab) fail('تبويب الرواتب', 'لا يوجد تبويب رواتب');
else {
    payrollTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await wait(200);
    const text = app.textContent;
    if (!/إجمالي الرواتب/.test(text) || !/ترحيل الكشف/.test(text)) fail('تبويب الرواتب', 'الكشف لا يُرسم');
    else {
        pass('تبويب الرواتب', 'يعرض الكشف وزر الترحيل');
        const runBtn = app.querySelector('[data-act="run-payroll"]');
        runBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await wait(180);
        const confirmRun = doc.getElementById('modal-root').querySelector('[data-act="confirm"]');
        if (!confirmRun) fail('ترحيل الرواتب', 'مودال التأكيد لم يُفتح');
        else {
            confirmRun.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
            await wait(350);
            const visible = `${app.textContent} ${doc.getElementById('toast-root').textContent}`;
            if (/PR-\d{4}-\d{4}/.test(visible)) pass('ترحيل الرواتب', 'ظهر كشف جديد');
            else fail('ترحيل الرواتب', 'لم يظهر كشف بعد التأكيد');
            const payBtn = app.querySelector('[data-act="pay-payroll"]');
            if (!payBtn) fail('صرف الرواتب', 'لا يوجد زر صرف للكشف');
            else {
                payBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
                await wait(150);
                doc.getElementById('modal-root').querySelector('[data-act="confirm"]')
                    ?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
                await wait(300);
                if (/تم صرف الرواتب/.test(doc.getElementById('toast-root').textContent)) pass('صرف الرواتب', 'أُغلق الكشف كمصروف');
                else fail('صرف الرواتب', 'لم تظهر نتيجة الصرف');
            }
        }
    }
}

// ---------- تفاصيل الطلب ومركز التنبيهات ----------
nav('sales');
await wait(250);
const detailBtn = app.querySelector('[data-act="detail"]');
if (!detailBtn) fail('تفاصيل الطلب', 'لا يوجد زر تفاصيل');
else {
    detailBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await wait(150);
    const modalText = doc.getElementById('modal-root').textContent;
    if (/سجل التغييرات|القيد المحاسبي/.test(modalText)) pass('تفاصيل الطلب', 'يفتح مع السجل والقيد');
    else fail('تفاصيل الطلب', 'المحتوى ناقص');
    doc.querySelector('#modal-root [data-act="close-modal"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await wait(80);
}

doc.querySelector('[data-act="alerts"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await wait(150);
if (/مركز التنبيهات/.test(doc.getElementById('modal-root').textContent)) pass('مركز التنبيهات', 'يفتح من الشريط العلوي');
else fail('مركز التنبيهات', 'لم يفتح');
doc.querySelector('#modal-root [data-act="close-modal"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await wait(80);

doc.querySelector('[data-act="account-menu"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await wait(150);
if (/حالة المزامنة/.test(doc.getElementById('modal-root').textContent)) pass('قائمة الحساب', 'تعرض الاتصال والمزامنة');
else fail('قائمة الحساب', 'لا تعرض حالة المزامنة');
doc.querySelector('#modal-root [data-act="close-modal"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await wait(80);

if (errors.length) fail('أخطاء JavaScript', errors.slice(0, 2).join(' | '));
else pass('أخطاء JavaScript', 'لا أخطاء');

for (const r of results) {
    console.log(`${r.ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${r.name.padEnd(18)} ${r.detail}`);
}
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} فحص متصفح ناجح`);
if (failed.length) process.exit(1);
