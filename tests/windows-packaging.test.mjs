import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('.');
const iss = readFileSync(path.join(root, 'tools', 'windows', 'Lamsa.iss'), 'utf8');
const ps1 = readFileSync(path.join(root, 'tools', 'windows', 'build-installer.ps1'), 'utf8');
const main = readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');

test('Windows installer: ثابت AppId، تثبيت x64، ولا حذف لبيانات المطعم', () => {
    assert.match(iss, /AppId=\{\{8AC35FF2-9EB8-4344-8C94-788169E320DD\}/);
    assert.match(iss, /ArchitecturesAllowed=x64compatible/);
    assert.match(iss, /OutputBaseFilename=Lamsa-Setup-\{#AppVersion\}/);
    assert.ok(!/\[UninstallDelete\]/.test(iss), 'إلغاء التثبيت لا يحذف بيانات');
    assert.ok(!iss.includes('{app}\\resources\\app\\platform-service\\data'));
    assert.match(iss, /%LOCALAPPDATA%\\Lamsa Desktop\\data/);
});

test('Windows installer: لا أسرار أو مفاتيح خاصة في ملفات التثبيت', () => {
    for (const text of [iss, ps1, main]) {
        assert.ok(!/BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/.test(text));
        assert.ok(!/LAMSA_(BACKUP_KEY|LICENSE_SECRET|DELIVERY_SECRET|PLATFORM_SIGNING_KEY)\s*=/.test(text));
    }
});

test('Windows packaging: اختبار SMOKE يثبت الكتابة المحلية وإنشاء SQLite', () => {
    assert.match(main, /SMOKE_DB/);
    assert.match(main, /api\/v1\/categories/);
    assert.match(main, /tenant\.db/);
});

test('Windows packaging: خط CI لا يدّعي تثبيت Inno', () => {
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'build-desktop.yml'), 'utf8');
    assert.match(workflow, /desktop:pack:win/);
    assert.ok(!/ISCC|Lamsa-Setup/.test(workflow), 'CI الحالي يحزم التطبيق فقط ولا يشغّل المثبّت');
});

test('Windows packaging: ملفات المصدر موجودة والصلاحية العامة فقط', () => {
    assert.ok(existsSync(path.join(root, 'ops', 'icons', 'icon.ico')));
    assert.ok(existsSync(path.join(root, 'platform-public.pem')));
    const publicKey = readFileSync(path.join(root, 'platform-public.pem'), 'utf8');
    assert.match(publicKey, /BEGIN PUBLIC KEY/);
    assert.ok(!publicKey.includes('PRIVATE'));
});
