#!/usr/bin/env node
// ============================================================
//  تطبيق إعداد موقّع من المنصة على خدمة المطعم المحلية
//  ------------------------------------------------------------
//  1) من /platform/ اضغط «إصدار إعداد موقّع» ليُنزَّل bl-lbn-config.json
//  2) شغّل:
//       node platform-service/apply-config.mjs
//     أو مرّر الملف:
//       node platform-service/apply-config.mjs --file "C:\Users\Admin\Downloads\bl-lbn-config.json"
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const dataDir = path.resolve(getArg('data', path.join(root, 'platform-service', 'data')));
const loginFile = path.join(dataDir, 'ops-login.txt');

function loginInfo() {
    if (!fs.existsSync(loginFile)) return {};
    const text = fs.readFileSync(loginFile, 'utf8');
    const pick = label => (text.match(new RegExp(`^${label}:\\s*(\\S+)`, 'm')) || [])[1] || '';
    return {
        baseUrl: pick('الرابط').replace(/\/ops\/?$/, ''),
        tenantId: pick('المطعم'),
        deviceKey: pick('مفتاح الجهاز')
    };
}

function newestConfig() {
    const dirs = [
        getArg('file', null) ? path.dirname(path.resolve(getArg('file'))) : null,
        path.join(os.homedir(), 'Downloads'),
        process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Downloads') : null,
        root,
        process.cwd()
    ].filter(Boolean);
    const explicit = getArg('file', null);
    if (explicit && fs.existsSync(explicit)) return path.resolve(explicit);
    const found = [];
    for (const dir of new Set(dirs)) {
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
            if (!/config.*\.json$/i.test(name)) continue;
            const full = path.join(dir, name);
            try { found.push({ full, mtime: fs.statSync(full).mtimeMs }); } catch { /* ignore */ }
        }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    return found[0]?.full || null;
}

function request(url, { method = 'GET', headers = {}, body = null, ca = null } = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const transport = parsed.protocol === 'https:' ? https : http;
        const req = transport.request({
            hostname: parsed.hostname,
            port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
            path: parsed.pathname + parsed.search,
            method,
            headers,
            ...(ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false }),
            timeout: 8000
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('timeout', () => req.destroy(new Error('انتهت المهلة — الخدمة لا تستجيب')));
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

const info = loginInfo();
const baseUrl = getArg('url', info.baseUrl || '');
const tenantId = getArg('tenant', info.tenantId || 'bl-lbn');
const deviceKey = getArg('device-key', info.deviceKey || '');
const configPath = newestConfig();
const caFile = path.resolve(getArg('ca', path.join(dataDir, 'tls', 'ca-cert.pem')));
const ca = fs.existsSync(caFile) ? fs.readFileSync(caFile) : null;
if (!ca) console.warn('⚠ لا يوجد CA محلي للتحقق من TLS — يُقبل الاتصال دون تحقق. مرّر --ca لشهادة الخادم.');

if (!baseUrl) {
    console.error('✖ لم أجد عنوان الخدمة. شغّل أولاً setup-windows.mjs أو مرّر --url https://IP:8787');
    process.exit(1);
}
if (!deviceKey) {
    console.error('✖ لم أجد مفتاح الجهاز. شغّل setup-windows.mjs أولاً.');
    process.exit(1);
}
if (!configPath) {
    console.error('✖ لم أجد ملف الإعداد (bl-lbn-config.json).');
    console.error('  من /platform/ افتح المطعم ثم اضغط «إصدار إعداد موقّع»، ثم أعد المحاولة.');
    process.exit(1);
}

let parsed;
try { parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')); }
catch (error) { console.error(`✖ ملف الإعداد غير صالح: ${error.message}`); process.exit(1); }
const config = parsed.config && parsed.config.tenantId ? parsed.config : parsed;

if (config.tenantId !== tenantId) {
    console.error(`✖ الإعداد يخص مطعماً آخر: ${config.tenantId || 'غير معروف'} (المطلوب ${tenantId})`);
    process.exit(1);
}

console.log(`\nملف الإعداد: ${configPath}`);
console.log(`الخدمة: ${baseUrl}`);
console.log(`المطعم: ${tenantId}`);
console.log('جارٍ التطبيق ...\n');

try {
    const response = await request(`${baseUrl}/api/platform/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops', 'x-device-key': deviceKey },
        body: JSON.stringify({ config }),
        ca
    });
    let payload = null;
    try { payload = JSON.parse(response.text); } catch { /* ignore */ }
    if (response.status === 200 && payload?.ok) {
        console.log('✅ تم تطبيق الإعداد الموقّع بنجاح.');
        console.log(`الترخيص: ${payload.license || 'active'}`);
        console.log(`الميزات المفعّلة: ${payload.features ?? '-'}`);
        console.log('\nحدّث صفحة /ops/ (Ctrl+F5) وستظهر نقطة البيع والمنيو والإدارة.');
    } else {
        console.error(`✖ فشل التطبيق: HTTP ${response.status}`);
        console.error(payload?.message || payload?.error || response.text);
        if (payload?.reason) console.error(`السبب: ${payload.reason}`);
        process.exitCode = 1;
    }
} catch (error) {
    console.error(`✖ تعذّر الاتصال بالخدمة: ${error.message}`);
    process.exitCode = 1;
}
