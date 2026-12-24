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
    const orders = firestore.slice(firestore.indexOf('match /orders/'), firestore.indexOf('match /members/'));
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
