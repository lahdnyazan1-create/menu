import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    normalizeMenuDraft, buildCatalog, buildPublishPayload, buildPublicProfile
} from '../functions/menu-admin-core.js';

const draft = {
    restaurant: {
        name: 'مطعم السلام', description: 'مطبخ شرقي', phone: '0599000000',
        currency: 'ILS', logoUrl: 'https://cdn.test/logo.png'
    },
    categories: [
        { id: 'cat_main', name: 'الأطباق', order: 1 },
        { id: 'cat_drinks', name: 'المشروبات', order: 2 }
    ],
    items: [
        {
            id: 'item_shawarma', categoryId: 'cat_main', name: 'شاورما', nameEn: 'Shawarma',
            description: 'لحم مشوي', price: 12.5, cost: 5, stock: 99,
            sizes: [{ id: 'sm', name: 'صغير', price: 10 }, { id: 'lg', name: 'كبير', price: 15 }],
            options: [{ id: 'extras', name: 'إضافات', multiple: true, choices: [{ id: 'cheese', name: 'جبنة', price: 2 }] }],
            active: true, available: true, tags: ['الأكثر طلباً']
        },
        {
            id: 'item_cola', categoryId: 'cat_drinks', name: 'كولا', price: 5,
            available: false, soldOut: true
        }
    ],
    languages: ['ar', 'en'],
    templateId: 'coffee-house',
    theme: { primary: '#123456', accent: '#abcdef' },
    hours: { open: '09:00', close: '22:00', timezone: 'Asia/Jerusalem' },
    seo: { title: 'مطعم السلام', description: 'أفضل شاورما', keywords: ['شاورما', 'رام الله'] }
};

test('e-menu: التطبيع يحفظ الأسعار والأحجام والإضافات ويحذف أي حقول تشغيلية', () => {
    const clean = normalizeMenuDraft(draft, { tenantId: 'demo-restaurant' });
    assert.equal(clean.tenantId, 'demo-restaurant');
    assert.equal(clean.categories.length, 2);
    assert.equal(clean.items.length, 2);
    const shawarma = clean.items[0];
    assert.equal(shawarma.price, 12.5);
    assert.equal(shawarma.sizes.length, 2);
    assert.equal(shawarma.options[0].choices[0].price, 2);
    assert.equal(shawarma.available, true);
    assert.equal(shawarma.cost, undefined, 'التكلفة التشغيلية لا تُحفظ في منيو السحابة');
    assert.equal(shawarma.stock, undefined, 'المخزون التشغيلي لا يُحفظ في منيو السحابة');
    assert.equal(clean.hours.open, '09:00');
    assert.deepEqual(clean.languages, ['ar', 'en']);
});

test('e-menu: النشر ينتج كتالوجاً عاماً متوافقاً مع المنيو وبلا تكلفة', () => {
    const { payload, catalog } = buildPublishPayload({
        tenantId: 'demo-restaurant', draft, version: 4, now: '2026-12-21T10:00:00.000Z'
    });
    assert.equal(payload.tenantId, 'demo-restaurant');
    assert.equal(payload.version, 4);
    assert.match(payload.hash, /^[a-f0-9]{64}$/);
    assert.equal(payload.catalog.products.length, 2);
    const shawarma = payload.catalog.products[0];
    assert.equal(shawarma.cat, 'cat_main');
    assert.equal(shawarma.price, 12.5);
    assert.equal(shawarma.hasSizes, true);
    assert.equal(shawarma.sizes.length, 2);
    assert.equal(shawarma.options[0].name, 'إضافات');
    assert.ok(shawarma.extras.some(extra => extra.name === 'جبنة' && extra.price === 2));
    assert.equal(shawarma.cost, undefined);
    assert.equal(shawarma.stock, undefined);
    assert.equal(JSON.stringify(payload).includes('"cost"'), false);
    assert.equal(JSON.stringify(payload).includes('"stock"'), false);
    const cola = payload.catalog.products[1];
    assert.equal(cola.available, false);
    assert.equal(cola.soldOut, true);
    assert.equal(catalog.products[1].available, false);
});

test('e-menu: الملف العام و SEO لا يحتويان بيانات تشغيلية', () => {
    const profile = buildPublicProfile(normalizeMenuDraft(draft, { tenantId: 'demo-restaurant' }));
    assert.equal(profile.name, 'مطعم السلام');
    assert.equal(profile.hours.close, '22:00');
    assert.equal(profile.seo.title, 'مطعم السلام');
    assert.equal(JSON.stringify(profile).includes('cost'), false);
    assert.equal(JSON.stringify(profile).includes('stock'), false);
    const catalog = buildCatalog(normalizeMenuDraft(draft, { tenantId: 'demo-restaurant' }));
    assert.equal(catalog.settings.templateId, 'coffee-house');
    assert.equal(catalog.settings.theme.primary, '#123456');
});

test('e-menu: الخدمة المستقلة مصدّرة وبدون أي اعتماد على الترخيص أو SQLite', () => {
    const index = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
    for (const name of ['menuAdminGet', 'menuAdminSave', 'menuAdminPublish', 'menuAdminVersions']) {
        assert.match(index, new RegExp(`export const ${name}`), `${name} must be exported`);
    }
    const handler = readFileSync(new URL('../functions/menu-admin.js', import.meta.url), 'utf8');
    const service = readFileSync(new URL('../functions/menu-admin-service.js', import.meta.url), 'utf8');
    assert.equal(/from ['"][^'"]*platform-service|requireEntitlement\(|licenseState\(/.test(handler + service), false);
    assert.match(handler, /menuAdmin/);
    assert.match(service, /menu_versions\/published|publishedRef/);
});

function fakeFirestore(seed = {}) {
    const docs = new Map(Object.entries(seed));
    const clone = value => JSON.parse(JSON.stringify(value));
    function refFor(path) {
        return {
            path,
            async get() {
                const exists = docs.has(path);
                return { exists, data: () => exists ? clone(docs.get(path)) : undefined };
            },
            async set(value, options = {}) {
                const previous = options.merge ? (docs.get(path) || {}) : {};
                docs.set(path, { ...previous, ...clone(value) });
            },
            collection(name) {
                return collectionFor(`${path}/${name}`);
            }
        };
    }
    function collectionFor(path) {
        return {
            doc(id) { return refFor(`${path}/${id}`); },
            limit() { return this; },
            async get() {
                const prefix = `${path}/`;
                const found = [...docs.entries()]
                    .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
                    .map(([key, value]) => ({
                        id: key.slice(prefix.length),
                        data: () => clone(value)
                    }));
                return { docs: found };
            }
        };
    }
    const db = {
        docs,
        doc(path) { return refFor(path); },
        collection(path) { return collectionFor(path); },
        async runTransaction(callback) {
            // كافٍ للاختبار: المعاملة تطبّق set فوراً وتحتفظ بالقيم قبلها.
            const transaction = {
                get: ref => ref.get(),
                set: (ref, value, options) => { ref.set(value, options); }
            };
            return callback(transaction);
        }
    };
    return db;
}

test('e-menu: الخدمة تفرض العضوية وتنشر بلا ترخيص وبلا تكلفة', async () => {
    const { createMenuAdminService } = await import('../functions/menu-admin-service.js');
    const db = fakeFirestore({
        'users/owner-1': { active: true, tenantId: 'demo', role: 'owner' },
        'tenants/demo/members/owner-1': { active: true, role: 'owner' },
        'tenants/demo/members/cashier-1': { active: true, role: 'cashier' },
        'users/cashier-1': { active: true },
        'platformTenants/demo': { status: 'expired' }
    });
    const service = createMenuAdminService({ db });

    const ownerRequest = (data) => ({ auth: { uid: 'owner-1', token: {} }, data });
    const cashierRequest = (data) => ({ auth: { uid: 'cashier-1', token: {} }, data });

    const initial = await service.get(ownerRequest({ slug: 'demo' }));
    assert.equal(initial.tenantId, 'demo');
    assert.equal(initial.published, null);
    assert.equal(initial.standalone, true);

    await assert.rejects(
        () => service.get(cashierRequest({ slug: 'demo' })),
        /صلاحية إدارة المنيو/
    );
    await assert.rejects(
        () => service.get({ auth: { uid: 'stranger', token: {} }, data: { slug: 'demo' } }),
        /عضوية هذا المطعم/
    );

    const saved = await service.save(ownerRequest({
        slug: 'demo',
        draft: {
            restaurant: { name: 'مطعم مستقل', currency: 'ILS' },
            categories: [{ id: 'cat1', name: 'رئيسي' }],
            items: [{ id: 'i1', categoryId: 'cat1', name: 'طبق', price: 10, cost: 4 }]
        }
    }));
    assert.equal(saved.draft.items[0].cost, undefined);
    assert.equal(saved.draft.items[0].price, 10);

    const first = await service.publish(ownerRequest({ slug: 'demo' }));
    assert.equal(first.duplicate, false);
    assert.equal(first.version, 1);
    assert.equal(first.productCount, 1);

    const published = db.docs.get('tenants/demo/menu_versions/published');
    assert.equal(published.version, 1);
    assert.equal(published.status, 'published');
    assert.equal(published.catalog.products[0].name, 'طبق');
    assert.equal(JSON.stringify(published).includes('"cost"'), false);
    assert.equal(db.docs.get('tenants/demo/public/profile').name, 'مطعم مستقل');
    assert.equal(db.docs.get('tenants/demo/branding/published').templateId, 'legacy');

    const second = await service.publish(ownerRequest({ slug: 'demo' }));
    assert.equal(second.duplicate, true);
    assert.equal(second.version, 1);

    const versions = await service.versions(ownerRequest({ slug: 'demo' }));
    assert.ok(versions.versions.some(entry => entry.current && entry.version === 1));
});
