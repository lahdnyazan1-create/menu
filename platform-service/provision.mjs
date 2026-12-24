#!/usr/bin/env node
// ============================================================
//  تجهيز أول مالك مطعم (مرة واحدة عند التركيب)
//  يولّد كلمة مرور عشوائية ويطبعها مرة واحدة — لا حسابات مسبقة.
//  مثال:
//    node platform-service/provision.mjs --tenant dar-alsham \
//      --data ./platform-service/data --email owner@restaurant.com --name "أحمد"
// ============================================================
import path from 'node:path';
import crypto from 'node:crypto';
import { openTenantDatabase } from './db.mjs';
import { provisionOwner } from './auth.mjs';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const tenantId = getArg('tenant');
const dataDir = path.resolve(getArg('data', './platform-service/data'));
const email = getArg('email');
const name = getArg('name', 'مالك المطعم');
const password = getArg('password', null);
const deviceKey = getArg('device-key', null) || crypto.randomBytes(32).toString('base64url');

if (!tenantId || !email) {
    console.error('الاستخدام: node platform-service/provision.mjs --tenant <slug> --data <dir> --email <owner@email> [--name <الاسم>] [--password <اختياري>] [--device-key <اختياري>]');
    process.exit(1);
}

const db = openTenantDatabase({ dataDir, tenantId, deviceKey });
try {
    const result = await provisionOwner({ db, email, name, password });
    console.log(`\nتم إنشاء المالك: ${result.user.email} (${result.user.role})`);
    if (result.password) {
        console.log(`كلمة المرور المؤقتة (تُعرض مرة واحدة): ${result.password}`);
        console.log('اطلب من المالك تغييرها من داخل النظام بعد أول دخول.\n');
    } else {
        console.log('تم ضبط كلمة المرور المقدَّمة من الوسيط.\n');
    }
    if (db.verifyDeviceKey(deviceKey)) {
        console.log(`مفتاح الجهاز الأساسي (يُعرض مرة واحدة فقط): ${deviceKey}`);
        console.log('استخدمه في شاشة الدخول إلى /ops/ ثم احتفظ به في مكان آمن.\n');
    } else {
        console.log('تنبيه: القاعدة تحتوي جهازاً مسبقاً، ولم يُطبَّق هذا المفتاح.');
        console.log('لإضافة جهاز جديد: node platform-service/add-device.mjs --tenant <slug> --data <dir> --name "جهاز"\n');
    }
} catch (err) {
    console.error('فشل التجهيز:', err.message);
    process.exitCode = 1;
} finally {
    db.close();
}
