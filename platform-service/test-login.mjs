#!/usr/bin/env node
// ============================================================
//  فحص تسجيل الدخول إلى خدمة المطعم المحلية بدون متصفح
//  يقرأ البيانات من data/ops-login.txt ويجرّب /api/auth/login.
//    node platform-service/test-login.mjs
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = path.resolve(process.argv[2] || path.join(root, 'platform-service', 'data', 'ops-login.txt'));

if (!fs.existsSync(file)) {
    console.error(`✖ لم أجد ملف البيانات: ${file}`);
    console.error('شغّل أولاً: node platform-service/setup-windows.mjs');
    process.exit(1);
}

const text = fs.readFileSync(file, 'utf8');
const pick = label => (text.match(new RegExp(`^${label}:\\s*(\\S+)`, 'm')) || [])[1] || '';
const baseUrl = pick('الرابط').replace(/\/ops\/?$/, '');
const tenantId = pick('المطعم');
const email = pick('البريد');
const password = pick('كلمة المرور');
const deviceKey = pick('مفتاح الجهاز');

if (!baseUrl || !email || !password || !deviceKey) {
    console.error('✖ ملف البيانات غير مكتمل. أعد تشغيل setup-windows.mjs.');
    process.exit(1);
}

function request(url, { method = 'GET', headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const transport = parsed.protocol === 'https:' ? https : http;
        const req = transport.request({
            hostname: parsed.hostname,
            port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
            path: parsed.pathname + parsed.search,
            method,
            headers,
            rejectUnauthorized: false,
            timeout: 5000
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('timeout', () => { req.destroy(new Error('انتهت المهلة — الخدمة لا تستجيب')); });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

console.log(`\nعنوان الخدمة: ${baseUrl}`);
console.log(`المطعم: ${tenantId}`);
console.log(`البريد: ${email}`);
console.log(`مفتاح الجهاز: ${deviceKey.slice(0, 6)}...${deviceKey.slice(-4)}`);
console.log('');

try {
    const health = await request(`${baseUrl}/health`);
    console.log(`/health: HTTP ${health.status}`);
} catch (error) {
    console.error(`✖ تعذّر الوصول إلى الخدمة: ${error.message}`);
    console.error('  تأكد أن نافذة الخدمة تعمل، وأنك تستخدم نفس الجهاز/الشبكة.');
    process.exit(1);
}

try {
    const response = await request(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-device-key': deviceKey,
            'x-lamsa-client': 'ops'
        },
        body: JSON.stringify({ email, password })
    });
    let payload = null;
    try { payload = JSON.parse(response.text); } catch { /* ignore */ }
    console.log(`/api/auth/login: HTTP ${response.status}`);

    if (response.status === 200 && payload?.token) {
        console.log(`\n✅ نجح تسجيل الدخول: ${payload.user?.email} (${payload.user?.role})`);
        const me = await request(`${baseUrl}/api/me`, {
            headers: {
                'authorization': `Bearer ${payload.token}`,
                'x-device-key': deviceKey,
                'x-lamsa-client': 'ops'
            }
        });
        console.log(`/api/me: HTTP ${me.status}`);
        console.log('\nالخدمة والبيانات صحيحة. المشكلة إذن في المتصفح أو عنوان الصفحة.');
    } else {
        console.log(`\n✖ فشل تسجيل الدخول: ${payload?.message || payload?.error || response.text}`);
        if (payload?.error === 'UNAUTHORIZED') {
            console.log('  مفتاح الجهاز غير مطابق. أعد تشغيل setup-windows.mjs ثم استخدم المفتاح الجديد.');
        } else if (response.status === 401) {
            console.log('  البريد أو كلمة المرور غير صحيحة. استخدم آخر كلمة مرور طبعها setup-windows.mjs.');
        }
        process.exitCode = 1;
    }
} catch (error) {
    console.error(`✖ فشل الاتصال: ${error.message}`);
    process.exitCode = 1;
}
