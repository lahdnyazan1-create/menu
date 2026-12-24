import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptBackup, decryptBackup, isEncryptedBackup } from '../platform-service/backup-crypto.mjs';
import { bootTenant } from './support/tenant-fixture.mjs';

const SECRET = 'test-backup-secret-0123456789';

test('backup crypto: AES-256-GCM ذهاب وعودة ورفض المفتاح الخاطئ والملف التالف', () => {
    const plain = Buffer.from('SQLite backup payload — بيانات عربية');
    const sealed = encryptBackup(plain, { secret: SECRET });
    assert.equal(isEncryptedBackup(sealed), true);
    assert.notDeepEqual(sealed.subarray(0, 64), plain.subarray(0, 64));
    assert.deepEqual(decryptBackup(sealed, { secret: SECRET }), plain);

    assert.throws(() => decryptBackup(sealed, { secret: 'wrong-secret-0123456789' }), error => error.code === 'BACKUP_DECRYPT_FAILED');
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => decryptBackup(tampered, { secret: SECRET }), error => error.code === 'BACKUP_DECRYPT_FAILED');
    assert.throws(() => encryptBackup(plain, { secret: 'short' }), error => error.code === 'BACKUP_KEY_WEAK');
});

test('backup v1: نسخة مشفرة تُنشأ وتُستعاد إلى تثبيت نظيف', async () => {
    const previous = process.env.LAMSA_BACKUP_KEY;
    process.env.LAMSA_BACKUP_KEY = SECRET;
    const t = await bootTenant();
    try {
        const ops = [
            { type: 'set', store: 'branches', id: 'b1', payload: { name: 'الرئيسي' } },
            { type: 'set', store: 'products', id: 'p1', payload: { name: 'طبق', prices: { 'عادي': 10 }, active: true } },
            { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 0, taxMode: 'inclusive', roundTo: 0 } }
        ];
        assert.equal((await t.call('POST', '/api/commit', { idempotencyKey: 'backup-seed', ops })).status, 200);
        const sale = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'backup-sale-1', branchId: 'b1', lines: [{ productId: 'p1', qty: 1 }], payments: [{ method: 'cash', amount: 1000 }]
        });
        assert.equal(sale.status, 200);

        const made = await t.call('POST', '/api/backup', { encrypt: true });
        assert.equal(made.status, 200, JSON.stringify(made.body));
        assert.ok(made.body.backup.encrypted?.name?.endsWith('.enc'));
        assert.equal(made.body.backup.encrypted.algorithm, 'AES-256-GCM');

        const list = await t.call('GET', '/api/backups');
        assert.equal(list.body.backups.length >= 1, true);
        assert.equal(list.body.encrypted.length, 1);
        const encName = list.body.encrypted[0].name;

        const second = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'backup-sale-2', branchId: 'b1', lines: [{ productId: 'p1', qty: 1 }], payments: [{ method: 'cash', amount: 1000 }]
        });
        assert.equal(second.status, 200);
        assert.equal((await t.call('GET', '/api/state?since=0&limit=1000')).body.docs.filter(doc => doc.store === 'sales').length, 2);

        const restored = await t.call('POST', '/api/restore', { encrypted: true, name: encName });
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.equal(restored.body.encrypted, true);
        const sales = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(sales.body.docs.filter(doc => doc.store === 'sales').length, 1, 'الاستعادة أعادت الحالة قبل البيع الثاني');
    } finally {
        await t.stop();
        if (previous === undefined) delete process.env.LAMSA_BACKUP_KEY;
        else process.env.LAMSA_BACKUP_KEY = previous;
    }
});

test('backup v1: retention يحذف الأقدم ويحفظ الأخيرة ونسخ الأمان', async () => {
    const t = await bootTenant();
    try {
        const names = [];
        for (let index = 0; index < 3; index += 1) {
            const made = await t.call('POST', '/api/backup', { retentionKeep: 2 });
            assert.equal(made.status, 200);
            names.push(made.body.backup.name);
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        const backups = (await t.call('GET', '/api/backups')).body.backups;
        const periodic = backups.filter(entry => !entry.name.startsWith('safety-'));
        assert.equal(periodic.length, 2);
        assert.ok(periodic.some(entry => entry.name === names.at(-1)), 'الأحدث محفوظة');
        assert.ok(!periodic.some(entry => entry.name === names[0]), 'الأقدم حُذفت');
        assert.equal((await t.call('POST', '/api/backup', { retentionKeep: 0 })).status, 400);
    } finally { await t.stop(); }
});

test('backup v1: طلب تشفير بلا مفتاح ← 503', async () => {
    const previous = process.env.LAMSA_BACKUP_KEY;
    delete process.env.LAMSA_BACKUP_KEY;
    const t = await bootTenant();
    try {
        const made = await t.call('POST', '/api/backup', { encrypt: true });
        assert.equal(made.status, 503);
        assert.equal(made.body.error, 'BACKUP_KEY_MISSING');
    } finally {
        await t.stop();
        if (previous !== undefined) process.env.LAMSA_BACKUP_KEY = previous;
    }
});
