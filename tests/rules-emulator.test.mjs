import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    initializeTestEnvironment, assertFails, assertSucceeds
} from '@firebase/rules-unit-testing';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const enabled = process.env.RUN_RULES_EMULATOR === '1'
    || Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST);

let testEnv = null;

before(async () => {
    if (!enabled) return;
    const [firestoreHost, firestorePort] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
    const [storageHost, storagePort] = (process.env.FIREBASE_STORAGE_EMULATOR_HOST || '127.0.0.1:9199').split(':');
    testEnv = await initializeTestEnvironment({
        projectId: 'demo-lamsa',
        firestore: {
            host: firestoreHost,
            port: Number(firestorePort),
            rules: readFileSync(path.join(root, 'firestore.rules'), 'utf8')
        },
        storage: {
            host: storageHost,
            port: Number(storagePort),
            rules: readFileSync(path.join(root, 'storage.rules'), 'utf8')
        }
    });
    await testEnv.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await db.doc('tenants/demo').set({
            name: 'مطعم تجريبي', active: true, currency: 'ILS',
            plan: 'pro', license: { secret: true }, limits: { products: 999999 }
        });
        await db.doc('tenants/demo/public/profile').set({
            schema: 1, slug: 'demo', name: 'مطعم تجريبي', active: true
        });
        await db.doc('tenants/demo/members/owner-uid').set({
            active: true, role: 'owner', permissions: ['*']
        });
        await db.doc('tenants/demo/members/cashier-uid').set({
            active: true, role: 'cashier', permissions: ['sales.create']
        });
        await db.doc('tenants/other').set({
            name: 'مطعم آخر', active: true
        });
        await db.doc('tenants/other/public/profile').set({
            schema: 1, slug: 'other', name: 'مطعم آخر', active: true
        });
        await db.doc('tenants/other/members/other-uid').set({
            active: true, role: 'owner', permissions: ['*']
        });
        await db.doc('users/admin-uid').set({
            active: true, platformAdmin: true, role: 'owner'
        });
        await db.doc('tenants/demo/branding/published').set({
            templateId: 'legacy', theme: { primary: '#000000' }
        });
        await db.doc('tenants/demo/branding/draft').set({
            templateId: 'legacy', theme: { primary: '#111111' }
        });
        const storage = context.storage();
        await storage.ref('tenants/demo/products/menu.png').put(new Uint8Array([1, 2, 3]), { contentType: 'image/png' });
        await storage.ref('tenants/demo/private/secret.png').put(new Uint8Array([1, 2, 3]), { contentType: 'image/png' });
        await storage.ref('tenants/other/products/other.png').put(new Uint8Array([1, 2, 3]), { contentType: 'image/png' });
    });
});

after(async () => {
    if (testEnv) await testEnv.cleanup();
});

const when = { skip: enabled ? false : 'Firestore/Storage emulators not running (no Java locally; CI runs with Java)' };

test('rules emulator: الزائر لا يقرأ مستند المطعم لكنه يقرأ الملف العام', when, async () => {
    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(anon.doc('tenants/demo').get());
    const profile = await assertSucceeds(anon.doc('tenants/demo/public/profile').get());
    assert.equal(profile.data().name, 'مطعم تجريبي');
    assert.equal(profile.data().plan, undefined);
});

test('rules emulator: العضو يقرأ مطعمه فقط، وغير العضو يُرفض', when, async () => {
    const owner = testEnv.authenticatedContext('owner-uid').firestore();
    await assertSucceeds(owner.doc('tenants/demo').get());
    await assertFails(owner.doc('tenants/other').get());

    const outsider = testEnv.authenticatedContext('outsider-uid').firestore();
    await assertFails(outsider.doc('tenants/demo').get());
    await assertFails(outsider.doc('tenants/demo/settings/ops').get());
});

test('rules emulator: الطلبات والملف العام لا تُكتب من المتصفح', when, async () => {
    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(anon.doc('tenants/demo/orders/o1').set({
        customerName: 'x', location: 'y', items: [], total: 0, status: 'new', source: 'whatsapp'
    }));

    const owner = testEnv.authenticatedContext('owner-uid').firestore();
    await assertFails(owner.doc('tenants/demo/orders/o2').set({ total: 1 }));
    await assertFails(owner.doc('tenants/demo/public/profile').set({
        schema: 1, slug: 'demo', name: 'مزيف', active: true
    }));
});

test('rules emulator: Storage عام للصور المنشورة فقط وبصلاحية المنيو', when, async () => {
    const anonStorage = testEnv.unauthenticatedContext().storage();
    await assertSucceeds(anonStorage.ref('tenants/demo/products/menu.png').getDownloadURL());
    await assertFails(anonStorage.ref('tenants/demo/private/secret.png').getDownloadURL());

    await assertFails(anonStorage.ref('tenants/demo/products/anon.png').put(new Uint8Array([1]), { contentType: 'image/png' }));

    const cashierStorage = testEnv.authenticatedContext('cashier-uid').storage();
    await assertFails(cashierStorage.ref('tenants/demo/products/denied.png').put(new Uint8Array([1]), { contentType: 'image/png' }));

    const ownerStorage = testEnv.authenticatedContext('owner-uid').storage();
    await assertSucceeds(ownerStorage.ref('tenants/demo/products/allowed.png').put(new Uint8Array([1]), { contentType: 'image/png' }));
    await assertFails(ownerStorage.ref('tenants/other/products/cross.png').put(new Uint8Array([1]), { contentType: 'image/png' }));
});

test('rules emulator: لا كتابة من المتصفح على أي مجموعة تشغيلية محلية', when, async () => {
    const owner = testEnv.authenticatedContext('owner-uid').firestore();
    const now = new Date();
    const writes = [
        ['settings/ops', { currency: 'ILS' }],
        ['branches/b1', { name: 'فرع' }],
        ['domains/d1', { host: 'x.test' }],
        ['zones/z1', { name: 'منطقة' }],
        ['coupons/c1', { code: 'X', active: true }],
        ['suppliers/s1', { name: 'مورد' }],
        ['recipes/r1', { name: 'وصفة' }],
        ['drivers/dr1', { name: 'سائق' }],
        ['employees/e1', { name: 'موظف' }],
        ['sales/s1', { total: 10 }],
        ['journals/j1', { lines: [] }],
        ['customers/cu1', { name: 'عميل' }],
        ['loyalty/l1', { points: 10 }],
        ['categories/cat1', { name: 'قسم', order: 1 }],
        ['products/p1', { name: 'صنف', cat: 'cat1', prices: { 'عادي': 5 } }]
    ];
    for (const [path, data] of writes) {
        await assertFails(owner.doc(`tenants/demo/${path}`).set(data), `owner must not write ${path}`);
    }
    await assertFails(owner.doc('tenants/demo').update({ name: 'تغيير من المدير' }));
    await assertFails(owner.doc('tenants/demo').delete());
});

test('rules emulator: التصميم المنشور يُقرأ فقط، والمسودة غير متاحة', when, async () => {
    const anon = testEnv.unauthenticatedContext().firestore();
    const published = await assertSucceeds(anon.doc('tenants/demo/branding/published').get());
    assert.equal(published.data().templateId, 'legacy');
    await assertFails(anon.doc('tenants/demo/branding/draft').get());
    const owner = testEnv.authenticatedContext('owner-uid').firestore();
    await assertFails(owner.doc('tenants/demo/branding/published').set({ templateId: 'x' }));
    await assertFails(owner.doc('tenants/demo/branding/draft').set({ templateId: 'x' }));
});

test('rules emulator: مسؤول المنصة يدير سجل المنصة فقط ولا يحذف المطعم', when, async () => {
    const admin = testEnv.authenticatedContext('admin-uid', { platformAdmin: true }).firestore();
    await assertSucceeds(admin.doc('tenants/new-tenant').set({ name: 'مطعم جديد', active: true }));
    await assertSucceeds(admin.doc('tenants/new-tenant').update({ planId: 'pro' }));
    await assertSucceeds(admin.doc('users/new-manager').set({ name: 'مدير', role: 'manager', active: true }));
    await assertFails(admin.doc('tenants/new-tenant').delete());
    await assertFails(admin.doc('tenants/new-tenant/settings/ops').set({ currency: 'ILS' }));
    await assertFails(admin.doc('tenants/new-tenant/categories/c1').set({ name: 'قسم' }));
});

test('rules emulator: عضو مطعم آخر لا يكتب في Storage هذا المطعم', when, async () => {
    const other = testEnv.authenticatedContext('other-uid').storage();
    await assertSucceeds(other.ref('tenants/other/products/own.png').put(new Uint8Array([1]), { contentType: 'image/png' }));
    await assertFails(other.ref('tenants/demo/products/cross.png').put(new Uint8Array([1]), { contentType: 'image/png' }));
});

test('rules emulator: مجموعات SaaS للمسؤول فقط وكتابة السيرفر فقط', when, async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await db.doc('platformInvoices/inv-1').set({ tenantId: 'demo', amountMinor: 100, status: 'sent' });
        await db.doc('platformTenants/demo/branches/main').set({ code: 'MAIN', status: 'active' });
        await db.doc('platformTenants/demo/members/owner-uid').set({ role: 'owner', active: true });
    });
    const admin = testEnv.authenticatedContext('admin-uid', { platformAdmin: true }).firestore();
    const anon = testEnv.unauthenticatedContext().firestore();
    const owner = testEnv.authenticatedContext('owner-uid').firestore();
    const invoice = await assertSucceeds(admin.doc('platformInvoices/inv-1').get());
    assert.equal(invoice.data().status, 'sent');
    await assertSucceeds(admin.doc('platformTenants/demo/branches/main').get());
    await assertSucceeds(admin.doc('platformTenants/demo/members/owner-uid').get());
    await assertFails(anon.doc('platformInvoices/inv-1').get());
    await assertFails(owner.doc('platformInvoices/inv-1').get());
    await assertFails(admin.doc('platformInvoices/inv-1').set({ status: 'paid' }));
    await assertFails(admin.doc('platformTenants/demo/branches/main').set({ code: 'X' }));
});
