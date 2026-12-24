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

test('rules emulator: عضو مطعم آخر لا يكتب في Storage هذا المطعم', when, async () => {
    const other = testEnv.authenticatedContext('other-uid').storage();
    await assertSucceeds(other.ref('tenants/other/products/own.png').put(new Uint8Array([1]), { contentType: 'image/png' }));
    await assertFails(other.ref('tenants/demo/products/cross.png').put(new Uint8Array([1]), { contentType: 'image/png' }));
});
