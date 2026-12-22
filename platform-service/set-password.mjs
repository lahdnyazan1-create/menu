#!/usr/bin/env node
// ============================================================
//  تعيين/إعادة تعيين كلمة مرور مستخدم في خدمة مطعم محلية
//  ------------------------------------------------------------
//  أوقف الخدمة قبل التشغيل، ثم:
//    node platform-service/set-password.mjs --tenant bl-lbn --data ./platform-service/data --email owner@example.com
//
//  إن لم تمرّر --password تُولَّد كلمة عشوائية وتُطبع مرة واحدة.
//  كل الجلسات القديمة للمستخدم تُبطَل تلقائياً بعد التغيير.
// ============================================================

import path from 'node:path';
import crypto from 'node:crypto';
import { openTenantDatabase } from './db.mjs';
import { hashPassword } from './auth.mjs';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const tenantId = getArg('tenant');
const dataDir = path.resolve(getArg('data', './platform-service/data'));
const email = getArg('email');
const password = getArg('password', null) || crypto.randomBytes(18).toString('base64url');

if (!tenantId || !email) {
    console.error('الاستخدام: node platform-service/set-password.mjs --tenant <slug> --data <dir> --email <user@email> [--password <اختياري>]');
    process.exit(1);
}

const db = openTenantDatabase({ dataDir, tenantId });
try {
    const user = db.findUserByEmail(email);
    if (!user) {
        console.error(`لا يوجد مستخدم بهذا البريد: ${email}`);
        process.exitCode = 1;
    } else {
        const { salt, hash } = await hashPassword(password);
        db.setUserPassword(user.id, { passwordHash: hash, salt });
        console.log(`\nتم تعيين كلمة مرور جديدة لـ: ${user.email}`);
        console.log(`كلمة المرور (تُعرض مرة واحدة فقط): ${password}`);
        console.log('كل الجلسات القديمة لهذا المستخدم أُبطلت. غيّرها من داخل النظام بعد الدخول.\n');
    }
} catch (error) {
    console.error('فشل تعيين كلمة المرور:', error.message);
    process.exitCode = 1;
} finally {
    db.close();
}
