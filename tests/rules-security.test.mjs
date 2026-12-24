import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const firestore = readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const storage = readFileSync(path.join(root, 'storage.rules'), 'utf8');

// ملاحظة: هذه اختبارات انحدار نصية لقواعد الأمان، وليست بديلاً عن
// محاكي Firestore/Storage. محاكي القواعد غير متاح في هذه البيئة (لا Java).
test('rules: وثيقة المطعم الأم لم تعد مقروءة علناً', () => {
    assert.match(firestore, /match \/tenants\/\{tenantId\} \{[\s\S]*?allow get: if canReadTenant\(tenantId\);/);
    assert.ok(!/allow get: if[^;]*tenantActive\(tenantId\)[^;]*;/.test(firestore.split('match /tenants/{tenantId}')[1].split('match /')[0]));
});

test('rules: الطلبات لا تُكتب من المتصفح، والملف العام يُكتب من السيرفر', () => {
    const start = firestore.indexOf('match /orders/{orderId}');
    const orders = firestore.slice(start, firestore.indexOf('match /members/{memberId}', start));
    assert.match(orders, /allow create, update, delete: if false;/);
    assert.match(firestore, /match \/public\/\{docId\} \{[\s\S]*?allow read: if docId == 'profile'/);
    assert.match(firestore, /match \/public\/\{docId\} \{[\s\S]*?allow write: if false;/);
});

test('storage: لا صلاحية من بطاقة users القديمة ولا كتابة عبر المستأجرين', () => {
    assert.ok(!storage.includes('userDoc().role'), 'legacy role path must be gone');
    assert.ok(!storage.includes('function isOwner()'), 'tenant-blind owner helper must be gone');
    assert.match(storage, /tenants\/\$\(tenantId\)\/members\/\$\(request\.auth\.uid\)/);
    assert.match(storage, /hasPerm\(tenantId, 'menu\.manage'\)/);
    assert.match(storage, /hasPerm\(tenantId, 'settings\.manage'\)/);
    assert.match(storage, /contentType\.matches\('image\/\.\*'\)/);
});

test('storage: القراءة العامة محصورة بوسائط المنيو والهوية', () => {
    const publicReads = [...storage.matchAll(/allow read: if true;/g)];
    assert.equal(publicReads.length, 2, 'only products and branding are public');
    const generic = storage.slice(storage.indexOf('allPaths=**'));
    assert.ok(!generic.includes('allow read: if true;'));
});

test('public menu: لا كتابة مباشرة للطلبات ويستخدم الملف العام ونقطة الطلب', () => {
    const menu = readFileSync(path.join(root, 'r', 'index.html'), 'utf8');
    assert.ok(!menu.includes('addDoc('), 'public menu must not write Firestore directly');
    assert.ok(menu.includes('tenants", slug, "public", "profile"'));
    assert.ok(menu.includes('/publicOrder'));
});

test('rules: كل مجموعة تشغيلية محلية للقراءة فقط — لا كتابة سحابية', () => {
    const localCollections = [
        'settings', 'branches', 'domains', 'zones', 'coupons', 'suppliers',
        'recipes', 'drivers', 'categories', 'products', 'inventoryItems',
        'stockLevels', 'stockMoves', 'purchaseOrders', 'accounts', 'journals',
        'sales', 'payments', 'refunds', 'deliveries', 'sessions', 'customers',
        'employees', 'shifts', 'loyalty', 'loyaltyLedger', 'branding', 'orders'
    ];
    for (const name of localCollections) {
        const start = firestore.indexOf(`match /${name}/`);
        assert.ok(start > 0, `missing rules for ${name}`);
        const block = firestore.slice(start, firestore.indexOf('}\n', start) + 2);
        assert.match(block, /allow (write|create, update, delete): if false;/, `${name} must be read-only`);
    }
    assert.equal((firestore.match(/allow write: if true/g) || []).length, 0);
    assert.match(firestore, /match \/\{document=\*\*\}/, 'unknown tenant collections must deny by default');
});

test('rules: وثيقة المطعم والحسابات تُدار من مسؤول المنصة فقط', () => {
    const tenant = firestore.slice(firestore.indexOf('match /tenants/{tenantId}'), firestore.indexOf('// ---- المنيو'));
    assert.match(tenant, /allow create, update: if platformAdmin\(\);/);
    assert.match(tenant, /allow delete: if false;/);
    const users = firestore.slice(firestore.indexOf('match /users/{uid}'), firestore.indexOf('// ============ المطاعم'));
    assert.match(users, /allow create, update: if platformAdmin\(\);/);
    assert.match(users, /allow delete: if false;/);
});

test('UI: لا محرر منيو/تصميم سحابي متوازٍ في manager أو admin', () => {
    const manager = readFileSync(path.join(root, 'manager', 'index.html'), 'utf8');
    const admin = readFileSync(path.join(root, 'admin', 'index.html'), 'utf8');
    for (const [name, html] of [['manager', manager], ['admin', admin]]) {
        assert.ok(!html.includes('createMenuEditor('), `${name} must not mount the cloud menu editor`);
        assert.ok(!html.includes('saveMenuToDb('), `${name} must not call the cloud menu writer`);
        assert.ok(!html.includes('loadMenuFromDb('), `${name} must read the published snapshot`);
    }
    assert.ok(manager.includes('loadPublishedMenu'));
    assert.ok(admin.includes('loadPublishedMenu'));
    assert.ok(!admin.includes("setDoc(ref, perms, { merge: true })"), 'admin must not write local settings');
});

test('tenant-editor: كتابة المنيو السحابية معطّلة صراحةً والقراءة من النسخة المنشورة', () => {
    const editor = readFileSync(path.join(root, 'js', 'tenant-editor.js'), 'utf8');
    assert.match(editor, /error\.code = 'CLOUD_WRITES_DISABLED'/);
    assert.match(editor, /export async function loadPublishedMenu/);
    assert.ok(!/export async function saveMenuToDb\(db, slug/.test(editor));
});

test('functions: لا مسار كتابة تشغيلية سحابي ولا تصدير لـ opsSync', () => {
    const index = readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
    assert.ok(!/export const (opsSyncPush|opsSyncPull|opsCommitSale)/.test(index));
    assert.ok(!/callFunction\(['"]opsSync/.test(index));
    assert.ok(!index.includes('persistState'));
    assert.ok(!readFileSync(path.join(root, 'js', 'ops', 'connect', 'local-transport.js'), 'utf8').includes('opsSyncPush'));
    assert.ok(!/export const opsCommitSale/.test(index));
});

test('R6: لا مسار قراءة تشغيلي قديم للمنيو من Firestore', async () => {
    const { readFileSync } = await import('node:fs');
    const root = process.cwd();
    const editor = readFileSync(`${root}/js/tenant-editor.js`, 'utf8');
    const manager = readFileSync(`${root}/manager/index.html`, 'utf8');
    const admin = readFileSync(`${root}/admin/index.html`, 'utf8');
    const publicMenu = readFileSync(`${root}/r/index.html`, 'utf8');
    const cloudStore = readFileSync(`${root}/js/ops/data/cloud-store.js`, 'utf8');
    assert.ok(!editor.includes('loadMenuFromDb'), 'tenant-editor لا يقرأ categories/products الحية');
    assert.ok(!/getDocs\s*\(\s*collection\s*\(\s*db\s*,\s*["']tenants["']/.test(editor));
    for (const [name, source] of [['manager', manager], ['admin', admin]]) {
        assert.ok(!source.includes('loadMenuFromDb('), `${name} لا يستخدم القراءة القديمة`);
        assert.ok(!/collection\s*\(\s*db\s*,\s*['"]tenants['"][^)]*['"]categories['"]/.test(source), `${name} لا يقرأ categories الحية`);
    }
    assert.ok(!/collection\s*\(\s*db\s*,\s*['"]tenants['"][^)]*['"](categories|products)['"]/.test(publicMenu), 'المنيو العام لا يقرأ الكتالوج التشغيلي');
    assert.match(publicMenu, /menu_versions.*published|published.*menu_versions/);
    assert.match(cloudStore, /CLOUD_STORE_STATUS|disabled/);
});

test('SaaS: مجموعات المنصة المركزية للقراءة فقط وكتابة السيرفر', async () => {
    const { readFileSync } = await import('node:fs');
    const rules = readFileSync(`${process.cwd()}/firestore.rules`, 'utf8');
    for (const name of ['platformInvoices', 'platformTemplates', 'platformAddons', 'platformReleases', 'platformNotifications']) {
        assert.ok(rules.includes(`match /${name}/`), `قاعدة مفقودة: ${name}`);
    }
    assert.match(rules, /match \/platformTenants\/\{tenantId\}[\s\S]{0,500}match \/branches\//);
    assert.match(rules, /match \/platformTenants\/\{tenantId\}[\s\S]{0,500}match \/members\//);
    assert.ok(!/allow write: if true/.test(rules));
});
