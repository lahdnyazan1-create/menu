#!/usr/bin/env node
// ============================================================
//  إضافة جهاز (مفتاح دخول) إلى خدمة مطعم محلية
//  ------------------------------------------------------------
//  يُستخدم عند تركيب جهاز كاشير جديد، أو لاستعادة الدخول إذا فُقد
//  مفتاح الجهاز الأساسي (المفتاح لا يُخزَّن إلا كبصمة، فلا يمكن استرجاعه).
//
//  أوقف الخدمة قبل التشغيل، ثم:
//    node platform-service/add-device.mjs --tenant bl-lbn --data ./platform-service/data --name "كاشير 1"
//
//  المفتاح يُطبع مرة واحدة فقط. يمكن تمرير مفتاح محدد بـ --key.
// ============================================================

import path from 'node:path';
import crypto from 'node:crypto';
import { openTenantDatabase } from './db.mjs';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const tenantId = getArg('tenant');
const dataDir = path.resolve(getArg('data', './platform-service/data'));
const name = getArg('name', 'جهاز إضافي');
const key = getArg('key', null) || crypto.randomBytes(32).toString('base64url');

if (!tenantId) {
    console.error('الاستخدام: node platform-service/add-device.mjs --tenant <slug> --data <dir> --name "اسم الجهاز" [--key <مفتاح>]');
    process.exit(1);
}
if (key.length < 16) {
    console.error('مفتاح الجهاز يجب أن يكون 16 حرفاً على الأقل.');
    process.exit(1);
}

const db = openTenantDatabase({ dataDir, tenantId });
try {
    const created = db.createDevice({ name, key, platform: 'cli', actor: 'cli' });
    console.log(`\nتم إنشاء الجهاز: ${created.device.name} (${created.device.id})`);
    console.log(`مفتاح الجهاز (يُعرض مرة واحدة فقط): ${created.key}`);
    console.log('أدخله في شاشة الدخول إلى /ops/ ثم احتفظ به في مكان آمن.\n');
} catch (error) {
    console.error('فشل إنشاء الجهاز:', error.message);
    process.exitCode = 1;
} finally {
    db.close();
}
