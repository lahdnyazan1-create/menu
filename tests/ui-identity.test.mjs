// ============================================================
//  اختبارات هوية الواجهات — تحمي الطبقة البصرية الجديدة من الانحدار
//  * لا خطوط/أيقونات من شبكة خارجية في صفحات المستخدم.
//  * كل واجهة عربية RTL وتستخدم خط Cairo والأيقونات المحلية.
//  * عقد المنيو العام (IDs التي تعتمد عليها الوظائف) موجود.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pages = [
    'index.html',
    'r/index.html',
    'ops/index.html',
    'local/index.html',
    'platform/index.html',
    'admin/index.html',
    'manager/index.html',
    'setup/index.html',
    '404.html'
];
const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('هوية الواجهات: كل الصفحات RTL وتستخدم الخط والأيقونات المحلية', () => {
    for (const file of pages) {
        const html = read(file);
        assert.match(html, /<html[^>]+lang="ar"[^>]+dir="rtl"/, `${file}: يجب أن تكون الصفحة عربية RTL`);
        assert.match(html, /\/ops\/vendor\/cairo\/cairo\.css/, `${file}: خط Cairo المحلي مطلوب`);
        assert.match(html, /\/ops\/vendor\/fa\/all\.min\.css/, `${file}: أيقونات Font Awesome المحلية مطلوبة`);
        assert.equal(/fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.cloudflare\.com/.test(html), false,
            `${file}: لا يُسمح بموارد خطوط/أيقونات من الشبكة`);
    }
});

test('هوية الواجهات: لوحات الإدارة والمدير تستخدم الطبقة المشتركة وQR محلياً', () => {
    for (const file of ['admin/index.html', 'manager/index.html']) {
        const html = read(file);
        assert.match(html, /\/shared\/panel\.css/, `${file}: طبقة اللوحات المشتركة مطلوبة`);
        assert.match(html, /\/shared\/vendor\/qrcode-generator\.js/, `${file}: مولّد QR المحلي مطلوب`);
        assert.match(html, /\/shared\/qrcode-lite\.js/, `${file}: محوّل QR المحلي مطلوب`);
        assert.equal(/cdn\.jsdelivr\.net/.test(html), false, `${file}: لا CDN لمولّد QR`);
    }
});

test('المنيو العام: عقد الوظائف والواجهة الجديدة موجودان', () => {
    const html = read('r/index.html');
    const ids = [
        'headerLogo', 'headerName', 'headerTagline', 'heroMeta', 'menuSearch', 'searchClear',
        'dynamicTabs', 'menuCount', 'menu-grid', 'productModal', 'mImage', 'mTitle', 'mDesc',
        'modalSizeSection', 'modalExtraSection', 'dynamicExtras', 'mQty', 'addBtn',
        'cartModal', 'cartItemsList', 'cartSummaryTotal', 'custName', 'custLoc', 'orderType',
        'infoModal', 'infoLogo', 'infoName', 'infoTagline', 'cartBar', 'cCount', 'cTotal', 'cartHint'
    ];
    for (const id of ids) {
        assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `المعرّف ${id} يجب أن يظهر مرة واحدة`);
    }
    assert.match(html, /class="menu-toolbar"/);
    assert.match(html, /class="hero-content"/);
    assert.match(html, /class="product-media"/);
    assert.match(html, /window\.updateMenuCount/);
    assert.match(html, /window\.clearCart/);
});

test('PWA المنيو: يعمل دون إنترنت بخط وأيقونات محلية', () => {
    const sw = read('r/sw.js');
    assert.match(sw, /lamsa-menu-v4/);
    for (const asset of [
        '/ops/vendor/cairo/cairo.css',
        '/ops/vendor/cairo/cairo-arabic-900-normal.woff2',
        '/ops/vendor/fa/all.min.css',
        '/ops/vendor/fa/webfonts/fa-solid-900.woff2'
    ]) {
        assert.match(sw, new RegExp(asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
});

test('صفحة الهبوط: لا روابط منيو تجريبي وهمي', () => {
    const html = read('index.html');
    assert.equal(/\/r\/al-rawnaq/.test(html), false, 'لا يوجد مطعم تجريبي ثابت في صفحة الهبوط');
    assert.match(html, /href="\/manager\/"/);
    assert.match(html, /href="\/platform\/"/);
    assert.match(html, /href="\/setup\/"/);
});
