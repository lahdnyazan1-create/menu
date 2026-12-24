import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canonicalJson, signPublishPayload, verifyPublishSignature,
    normalizePublishPayload, publishedDoc, sanitizePublicProduct
} from '../functions/publishing-core.js';

const SECRET = 'cloud-publish-secret-0123456789';
const catalog = {
    tenant: { id: 'rest-a', name: 'مطعم' },
    settings: { currency: 'ILS', vatRate: 17 },
    categories: [{ id: 'c1', name: 'رئيسي' }],
    products: [{ id: 'p1', name: 'شاورما', prices: { 'عادي': 20 }, cost: 5, stock: 3 }]
};

test('publishing-core: توقيع HMAC والتحقق الزمني', () => {
    const signature = signPublishPayload(catalog, SECRET);
    assert.match(signature, /^sha256=[a-f0-9]{64}$/);
    assert.equal(verifyPublishSignature(catalog, signature, SECRET), true);
    assert.equal(verifyPublishSignature(catalog, signature, 'wrong-secret'), false);
    assert.equal(verifyPublishSignature({ ...catalog, hash: 'x' }, signature, SECRET), false);
    assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
});

test('publishing-core: تنظيف الحمولة يزيل التكلفة والمخزون', () => {
    const payload = normalizePublishPayload({
        tenantId: 'rest-a', version: 3, hash: 'a'.repeat(64),
        catalog: { ...catalog, products: [catalog.products[0], { cost: 10 }, { id: 'p2', name: 'x' }] }
    });
    assert.equal(payload.catalog.products.length, 2, 'بلا معرّف يُستبعد');
    assert.equal(payload.catalog.products[0].cost, undefined);
    assert.equal(payload.catalog.products[0].stock, undefined);
    assert.deepEqual(sanitizePublicProduct({ id: 'x', cost: 1 }), { id: 'x' });
    assert.equal(publishedDoc(payload).status, 'published');
    assert.equal(publishedDoc(payload).productCount, 2);
});

test('publishing-core: رفض المعرّف/البصمة/الإصدار/الحجم غير الصالح', () => {
    const base = { tenantId: 'rest-a', version: 1, hash: 'a'.repeat(64), catalog };
    assert.throws(() => normalizePublishPayload({ ...base, tenantId: 'A B' }), error => error.code === 'INVALID_TENANT');
    assert.throws(() => normalizePublishPayload({ ...base, hash: 'xyz' }), error => error.code === 'INVALID_HASH');
    assert.throws(() => normalizePublishPayload({ ...base, version: 0 }), error => error.code === 'INVALID_VERSION');
    assert.throws(() => normalizePublishPayload({ ...base, catalog: { products: Array(3001).fill({ id: 'x' }) } }), error => error.code === 'CATALOG_TOO_LARGE');
});
