// ============================================================
//  Lamsa Platform Service — المصادقة والجلسات (Auth)
//  كلمات المرور: scrypt + ملح عشوائي لكل مستخدم.
//  الجلسات: رمز موقّع HMAC-SHA256 بمفتاح سرّي يُولَّد لكل مطعم عند
//  أول تشغيل ويُخزّن في قاعدة البيانات (لا مفاتيح ثابتة في الكود).
// ============================================================

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

export async function hashPassword(password, salt = null) {
    if (typeof password !== 'string' || password.length < 10) {
        throw Object.assign(new Error('كلمة المرور يجب أن تكون 10 أحرف على الأقل'), { status: 400 });
    }
    const useSalt = salt || crypto.randomBytes(16).toString('hex');
    const derived = await scrypt(password, useSalt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
    return { salt: useSalt, hash: Buffer.from(derived).toString('hex') };
}

function safeEqualHex(a, b) {
    const left = Buffer.from(String(a), 'hex');
    const right = Buffer.from(String(b), 'hex');
    if (left.length !== right.length || left.length === 0) return false;
    return crypto.timingSafeEqual(left, right);
}

export async function verifyPassword(password, { salt, hash } = {}) {
    if (!password || !salt || !hash) return false;
    try {
        const derived = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
        return crypto.timingSafeEqual(Buffer.from(derived), Buffer.from(String(hash), 'hex'));
    } catch {
        return false;
    }
}

function b64url(buffer) {
    return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(text) {
    const normalized = String(text).replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(normalized, 'base64');
}

function sign(value, secret) {
    return b64url(crypto.createHmac('sha256', secret).update(value).digest());
}

/**
 * إصدار رمز جلسة؛ الصلاحيات تُقرأ من قاعدة البيانات عند كل طلب.
 * الرمز مربوط بالجهاز (did)، وبإصدار جلسة المستخدم (epoch)، وبإصدار
 * مفتاح الجهاز (de) — فلا يُعاد استخدامه من جهاز آخر، ولا بعد تغيير
 * كلمة المرور/تعطيل الحساب، ولا بعد تدوير مفتاح الجهاز.
 */
export function issueToken({ uid, secret, ttlMs = TOKEN_TTL_MS, now = Date.now(), deviceId = null, epoch = 1, deviceEpoch = 1 }) {
    const claimed = {
        uid, iat: now, exp: now + ttlMs,
        did: deviceId, epoch: Number(epoch) || 1, de: Number(deviceEpoch) || 1
    };
    const payload = b64url(JSON.stringify(claimed));
    return { token: `${payload}.${sign(payload, secret)}`, expiresAt: now + ttlMs };
}

export function verifyToken(token, secret, now = Date.now()) {
    if (!token || typeof token !== 'string') return null;
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return null;
    const expected = sign(payload, secret);
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
    try {
        const data = JSON.parse(fromB64url(payload).toString('utf8'));
        if (!data?.uid || !data?.exp || data.exp < now) return null;
        return data;
    } catch {
        return null;
    }
}

/** التحقق من الصلاحية داخل قائمة المستخدم (بدون الاعتماد على العميل) */
export function userCan(user, permission) {
    if (!user || user.active === false) return false;
    const list = Array.isArray(user.permissions) ? user.permissions : [];
    return list.includes('*') || list.includes(permission);
}

/** توفير أول حساب مالك: كلمة مرور عشوائية تُطبع مرة واحدة فقط */
export async function provisionOwner({ db, email, name = 'مالك المطعم', password = null }) {
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        throw Object.assign(new Error('بريد إلكتروني غير صالح'), { status: 400 });
    }
    const existing = db.findUserByEmail(email);
    if (existing) throw Object.assign(new Error('يوجد مستخدم بهذا البريد'), { status: 409 });
    const generated = password || crypto.randomBytes(18).toString('base64url');
    const { salt, hash } = await hashPassword(generated);
    const user = db.createUser({
        email, name, role: 'owner', permissions: ['*'],
        passwordHash: hash, salt
    });
    return { user, password: password ? null : generated };
}
