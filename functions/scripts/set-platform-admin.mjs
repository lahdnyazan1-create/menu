#!/usr/bin/env node
// ============================================================
//  منح صلاحية مسؤول منصة (Custom Claim) — يُشغّل من جهاز المالك فقط
//  لا حسابات أو كلمات مرور هنا؛ الحساب يجب أن يكون موجوداً في Firebase Auth.
//  مثال:
//    GOOGLE_APPLICATION_CREDENTIALS=./service-account.json \
//    node functions/scripts/set-platform-admin.mjs --email owner@example.com \
//         --role platform_owner
// ============================================================
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const args = process.argv.slice(2);
const getArg = (name, fallback = null) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const email = getArg('email');
const role = getArg('role', 'platform_admin');
const allowed = ['platform_owner', 'platform_admin', 'platform_support'];
if (!email) {
    console.error('الاستخدام: node functions/scripts/set-platform-admin.mjs --email <admin@email> --role platform_admin|platform_owner|platform_support');
    process.exit(1);
}
if (!allowed.includes(role)) {
    console.error('دور غير معروف. المسموح:', allowed.join(', '));
    process.exit(1);
}

initializeApp({ credential: applicationDefault() });
const auth = getAuth();
const db = getFirestore();

const user = await auth.getUserByEmail(email);
await auth.setCustomUserClaims(user.uid, { platformAdmin: true, platformRole: role });
await db.doc(`users/${user.uid}`).set({
    email: user.email,
    name: user.displayName || email,
    platformAdmin: true,
    platformRole: role,
    active: true,
    updatedAt: new Date().toISOString()
}, { merge: true });

console.log(`تم منح ${email} دور ${role}. يجب تسجيل الخروج والدخول من جديد لتحديث الـ token.`);
