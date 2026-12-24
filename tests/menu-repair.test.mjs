import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalogFromDocs, catalogHash, describeCatalog } from '../functions/catalog-core.js';
import { buildPublicProfile } from '../functions/public-profile-core.js';
import { publishedDoc } from '../functions/publishing-core.js';

const tenant = {
    name: 'مطعم الاختبار',
    phone: '0599000000',
    address: 'رام الله',
    currency: '₪',
    active: true,
    logo: 'https://example.com/logo.png',
    planId: 'pro',
    license: { status: 'active' }
};

test('إصلاح المنيو: يبني كتالوجاً عاماً من وثائق Firestore القديمة', () => {
    const catalog = buildCatalogFromDocs({
        slug: 'al-arabi',
        tenant,
        categories: [
            { id: 'c1', name: 'ساندويتش', order: 2 },
            { id: 'c2', name: 'مشروبات', sort: 1 },
            { id: 'c3', name: 'مخفي', active: false }
        ],
        products: [
            { id: 'p1', name: 'شاورما', cat: 'c1', price: 25, prices: { 'عادي': 25 }, cost: 10, stock: 5 },
            { id: 'p2', name: 'عصير', categoryId: 'c2', price: 8 },
            { id: 'p3', name: 'ماء', cat: 'مشروبات', price: 3 },
            { id: 'p4', name: 'صنف بلا قسم', price: 4 },
            { id: 'p5', name: 'معطّل', cat: 'c1', active: false },
            { id: 'p6', name: 'غير متوفر', cat: 'c1', available: false }
        ]
    });

    assert.equal(catalog.tenant.id, 'al-arabi');
    assert.equal(catalog.tenant.name, 'مطعم الاختبار');
    assert.equal(catalog.categories.length, 3, 'قسم مخفي لا يُنشر + قسم احتياطي');
    assert.deepEqual(catalog.categories.map(category => category.id), ['c2', 'c1', 'other']);
    assert.deepEqual(catalog.products.map(product => product.id), ['p1', 'p2', 'p3', 'p4']);
    assert.equal(catalog.products.find(product => product.id === 'p2').cat, 'c2');
    assert.equal(catalog.products.find(product => product.id === 'p3').cat, 'c2');
    assert.equal(catalog.products.find(product => product.id === 'p4').cat, 'other');
    assert.equal(catalog.products.some(product => product.id === 'p5' || product.id === 'p6'), false);
    assert.equal(catalog.products[0].cost, undefined);
    assert.equal(catalog.products[0].stock, undefined);
    assert.equal(catalog.settings.currency, '₪');
    assert.equal(describeCatalog(catalog).fallbackCategory, true);
});

test('إصلاح المنيو: ينظف آثار المحرر الخارجي من النصوص', () => {
    const catalog = buildCatalogFromDocs({
        slug: 'al-arabi',
        tenant,
        categories: [{ id: 'c1', name: 'وجبات' }],
        products: [{
            id: 'p1',
            name: 'وجبة باشكا',
            cat: 'c1',
            price: 22,
            desc: 'شاورما مع الصوص  [span_3](start_span)[span_3](end_span).'
        }]
    });
    assert.equal(catalog.products[0].desc, 'شاورما مع الصوص.');
});

test('إصلاح المنيو: البصمة مستقرة وتتغير بتغيّر السعر', () => {
    const build = price => buildCatalogFromDocs({
        slug: 'al-arabi',
        tenant,
        categories: [{ id: 'c1', name: 'قسم' }],
        products: [{ id: 'p1', name: 'صنف', cat: 'c1', price }]
    });
    assert.equal(catalogHash(build(10)), catalogHash(build(10)));
    assert.notEqual(catalogHash(build(10)), catalogHash(build(11)));
});

test('إصلاح المنيو: الملف العام لا يحمل الترخيص أو الباقة', () => {
    const profile = buildPublicProfile({ slug: 'al-arabi', ...tenant });
    assert.equal(profile.name, tenant.name);
    assert.equal(profile.active, true);
    assert.equal(profile.planId, undefined);
    assert.equal(profile.license, undefined);
});

test('إصلاح المنيو: وثيقة النشر تحمل كل الأصناف والنسخة', () => {
    const catalog = buildCatalogFromDocs({
        slug: 'al-arabi',
        tenant,
        categories: [{ id: 'c1', name: 'قسم' }],
        products: [{ id: 'p1', name: 'صنف', cat: 'c1', price: 10 }]
    });
    const doc = publishedDoc({ version: 3, hash: catalogHash(catalog), catalog, publishedAt: '2026-12-21T00:00:00.000Z' });
    assert.equal(doc.version, 3);
    assert.equal(doc.status, 'published');
    assert.equal(doc.active, true);
    assert.equal(doc.unpublished, false);
    assert.equal(doc.productCount, 1);
    assert.equal(doc.catalog.products[0].name, 'صنف');
});

test('إصلاح المنيو: يرفض معرّف مطعم غير صالح', () => {
    assert.throws(
        () => buildCatalogFromDocs({ slug: 'Al Arabi!', tenant, categories: [], products: [] }),
        /معرّف مطعم غير صالح/
    );
});
