import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');

test('حدود السحابة: لا قراءة لبيانات التشغيل من Firestore', () => {
    const rules = read('firestore.rules');
    const tenantStart = rules.indexOf('match /tenants/{tenantId}');
    assert.ok(tenantStart > 0);
    for (const collection of [
        'settings', 'branches', 'suppliers', 'recipes', 'sales', 'journals',
        'customers', 'inventoryItems', 'purchaseOrders', 'employees', 'orders',
        'auditLog', 'loyalty', 'drivers', 'zones', 'coupons'
    ]) {
        const index = rules.indexOf(`match /${collection}/`, tenantStart);
        assert.ok(index > 0, `${collection} rules missing`);
        const end = rules.indexOf('\n      }', index);
        const block = rules.slice(index, end > index ? end : index + 400);
        assert.match(block, /allow read: if false;/, `${collection} must not be readable from cloud clients`);
        assert.match(block, /allow (write|create, update, delete): if false;/, `${collection} must not be writable from cloud clients`);
    }
    // المنيو الإلكتروني وحده عام/منشور
    assert.match(rules, /match \/menu_versions[\s\S]{0,160}allow read: if versionId == 'published'/);
    assert.match(rules, /match \/public[\s\S]{0,160}allow read: if docId == 'profile'/);
});

test('حدود السحابة: لا نسخ احتياطي سحابي لبيانات المطعم', () => {
    const storage = read('storage.rules');
    const index = storage.indexOf('match /backups/');
    assert.ok(index > 0);
    const end = storage.indexOf('\n    }', index);
    const block = storage.slice(index, end > index ? end : index + 400);
    assert.match(block, /allow read: if false;/);
    assert.match(block, /allow write: if false;/);
    const indexJs = read('functions/index.js');
    assert.match(indexJs, /cloudBackupEnabled = process\.env\.LAMSA_CLOUD_BACKUP === '1'/);
    assert.match(indexJs, /CLOUD_BACKUP_DISABLED/);
    assert.match(indexJs, /createMenuAdminFunctions/);
    const server = read('platform-service/server.mjs');
    assert.match(server, /cloudBackupEnabled = \(\) => process\.env\.LAMSA_CLOUD_BACKUP === '1'/);
    assert.match(server, /CLOUD_BACKUP_DISABLED/);
});

test('حدود السحابة: إعدادات المطعم التشغيلية لا تُنشر عبر مسار المنيو', () => {
    const publishing = read('functions/publishing-core.js');
    for (const forbidden of ['cost', 'costTotal', 'stock', 'supplier', 'journal', 'password']) {
        assert.equal(publishing.includes(`'${forbidden}'`), false, `${forbidden} must not be a public product field`);
    }
    const core = read('functions/menu-admin-core.js');
    assert.equal(/store: 'sales'|store: 'journals'|store: 'inventory'/.test(core), false);
});
