import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrintAdapter } from '../platform-service/print/adapters.mjs';
import { normalizeKitchenPrinter } from '../js/ops/domain/printers.js';

test('طباعة سطح المكتب: طابعة النظام تُقبل في الإعداد وتُرفض خارج Desktop', async () => {
    const printer = normalizeKitchenPrinter({
        name: 'طابعة الكاشير', branchId: 'b1', station: 'grill',
        connectionType: 'system', host: 'EPSON TM-T20III', active: true
    }, { state: { branches: [{ id: 'b1', name: 'الرئيسي' }] } });
    assert.equal(printer.connectionType, 'system');
    assert.equal(printer.host, 'EPSON TM-T20III');

    assert.throws(() => normalizeKitchenPrinter({
        name: 'بلا اسم', branchId: 'b1', station: 'grill', connectionType: 'system'
    }, { state: { branches: [{ id: 'b1' }] } }), /اسم طابعة النظام/);

    const cloud = createPrintAdapter({ allowSystem: false });
    await assert.rejects(
        () => cloud.print({ printerType: 'system', payload: 'ticket' }, { host: 'printer' }),
        /نسخة سطح المكتب فقط/
    );
    const desktop = createPrintAdapter({ allowSystem: true });
    await assert.rejects(
        () => desktop.print({ printerType: 'system', payload: 'ticket' }, {}),
        /اسم طابعة النظام غير مضبوط/
    );
});

test('تثبيت سطح المكتب: خدمة خلفية مستقلة، Tray، وإغلاق آمن', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync(new URL('../desktop/main.js', import.meta.url), 'utf8');
    const host = readFileSync(new URL('../desktop/server-host.mjs', import.meta.url), 'utf8');
    assert.match(main, /before-quit[\s\S]{0,400}preventDefault/);
    assert.match(main, /SERVER_MODE/);
    assert.match(main, /new Tray\(/);
    assert.match(main, /إيقاف خدمة المطعم/);
    assert.match(main, /host\.stop\(\)/);
    assert.match(main, /icon: path\.join\(ROOT, 'ops', 'icons', 'icon-512\.png'\)/);
    assert.match(host, /LOCALAPPDATA/);
    assert.match(host, /server\.lock/);
    assert.match(host, /runtime\.json/);
    assert.match(host, /service\?\.close\(\)/);
    const iss = readFileSync(new URL('../tools/windows/Lamsa.iss', import.meta.url), 'utf8');
    assert.match(iss, /SetupIconFile=/);
    assert.match(iss, /CloseApplications=yes/);
    assert.match(iss, /Name: "\{autodesktop\}\\Lamsa Desktop"/);
    assert.match(iss, /Name: "\{group\}\\Lamsa Desktop"/);
});

test('ترقيات المخطط: نسخة أمان قبل الترقية وكل ترحيل داخل معاملة', async () => {
    const { readFileSync } = await import('node:fs');
    const db = readFileSync(new URL('../platform-service/db.mjs', import.meta.url), 'utf8');
    assert.match(db, /VACUUM INTO/);
    assert.match(db, /SAFETY_BACKUP_FAILED/);
    assert.match(db, /integrity_check/);
    assert.match(db, /foreign_key_check/);
    const migrations = readFileSync(new URL('../platform-service/migrations/index.mjs', import.meta.url), 'utf8');
    assert.match(migrations, /BEGIN IMMEDIATE/);
    assert.match(migrations, /ROLLBACK/);
});
