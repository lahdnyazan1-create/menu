import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('.');
const iss = readFileSync(path.join(root, 'tools', 'windows', 'Lamsa.iss'), 'utf8');
const ps1 = readFileSync(path.join(root, 'tools', 'windows', 'build-installer.ps1'), 'utf8');
const main = readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
const hostSource = readFileSync(path.join(root, 'desktop', 'server-host.mjs'), 'utf8');

test('Windows installer: ثابت AppId، تثبيت x64، ولا حذف لبيانات المطعم', () => {
    assert.match(iss, /AppId=\{\{8AC35FF2-9EB8-4344-8C94-788169E320DD\}/);
    assert.match(iss, /ArchitecturesAllowed=x64compatible/);
    assert.match(iss, /OutputBaseFilename=Lamsa-Setup-\{#AppVersion\}/);
    assert.ok(!/\[UninstallDelete\]/.test(iss), 'إلغاء التثبيت لا يحذف بيانات');
    assert.match(iss, /serverstartup/);
    assert.match(iss, /\{userstartup\}\\Lamsa Server/);
    assert.match(iss, /Parameters: "--watchdog"/);
    assert.match(iss, /localport=8787/);
    assert.match(main, /startServerHost/);
    assert.match(main, /إقران جهاز جديد/);
    assert.match(main, /certutil/);
    assert.match(main, /-addstore/);
    assert.match(main, /powerMonitor/);
    assert.match(main, /WATCHDOG_MODE/);
    assert.match(main, /ELECTRON_RUN_AS_NODE/);
    const runSection = iss.split('[Run]')[1].split('[UninstallRun]')[0];
    assert.doesNotMatch(runSection, /--server/, 'المثبّت المرتفع لا يبدأ الخدمة بحساب خاطئ');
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

test('Windows packaging: CI يبني مثبّت Inno ويرفعه كأثر', () => {
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'build-desktop.yml'), 'utf8');
    assert.match(workflow, /desktop:pack:win/);
    assert.match(workflow, /choco install innosetup/);
    assert.match(workflow, /Arabic\.isl/);
    assert.match(workflow, /ISCC/);
    assert.match(workflow, /Lamsa-Setup-3\.0\.0\.exe/);
    assert.match(workflow, /actions\/upload-artifact/);
});

test('Windows packaging: node-forge تبعية إنتاج ولا تُستبعد من الحزمة', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.ok(pkg.dependencies?.['node-forge'], 'node-forge مثبتة كتبعية إنتاج');
    assert.equal(pkg.dependencies['node-forge'].startsWith('^1.'), true);
    assert.doesNotMatch(pkg.scripts['desktop:pack:win'], /node_modules\|/, 'الحزمة لا تستبعد node_modules كلها');
    assert.match(hostSource, /from 'node-forge'/);
});

test('Windows packaging: ملفات المصدر موجودة والصلاحية العامة فقط', () => {
    assert.ok(existsSync(path.join(root, 'ops', 'icons', 'icon.ico')));
    assert.ok(existsSync(path.join(root, 'platform-public.pem')));
    const publicKey = readFileSync(path.join(root, 'platform-public.pem'), 'utf8');
    assert.match(publicKey, /BEGIN PUBLIC KEY/);
    assert.ok(!publicKey.includes('PRIVATE'));
});
