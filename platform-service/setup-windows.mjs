#!/usr/bin/env node
// ============================================================
//  إعداد تشغيل Lamsa Ops على ويندوز — أمر واحد
//  ------------------------------------------------------------
//  ينشئ الشهادة (إن لزم)، ويضبط كلمة مرور المالك، ويولّد مفتاح
//  جهاز صالحاً، ويشغّل الخدمة، ويفتح /ops/ في المتصفح.
//
//    node platform-service/setup-windows.mjs
//
//  خيارات: --tenant bl-lbn --email blbn@gmail.com --name "المالك"
//          --port 8787 --no-open --no-start
// ============================================================

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openTenantDatabase } from './db.mjs';
import { provisionOwner, hashPassword } from './auth.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const hasFlag = name => args.includes(`--${name}`);

const tenantId = getArg('tenant', 'bl-lbn');
const email = getArg('email', 'blbn@gmail.com').toLowerCase();
const ownerName = getArg('name', 'Owner');
const port = Number(getArg('port', '8787'));
const dataDir = path.resolve(getArg('data', path.join(root, 'platform-service', 'data')));
const tlsDir = path.join(dataDir, 'tls');
const certPath = path.join(tlsDir, 'cert.pem');
const keyPath = path.join(tlsDir, 'key.pem');
const caPath = path.join(tlsDir, 'ca-cert.pem');
const publicKeyPath = path.join(root, 'platform-public.pem');
const serverPath = path.join(root, 'platform-service', 'server.mjs');
const deviceKeyFile = path.join(dataDir, 'ops-device-key.txt');
const loginFile = path.join(dataDir, 'ops-login.txt');
const logFile = path.join(dataDir, 'ops-server.log');

function fail(message) {
    console.error(`\n✖ ${message}\n`);
    process.exit(1);
}

function lanAddress() {
    const preferred = [];
    const fallback = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        for (const item of list || []) {
            if (item.family !== 'IPv4' || item.internal || item.address.startsWith('169.254.')) continue;
            if (/vEthernet|VirtualBox|VMware|Loopback|Tailscale|WSL/i.test(name)) continue;
            (/(wi-?fi|wlan|ethernet|eth)/i.test(name) ? preferred : fallback).push(item.address);
        }
    }
    return preferred[0] || fallback[0] || null;
}

function findOpenSsl() {
    const candidates = [
        'openssl',
        'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
        'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe',
        'C:\\Program Files\\OpenSSL\\bin\\openssl.exe'
    ];
    for (const candidate of candidates) {
        const probe = spawnSync(candidate, ['version'], { encoding: 'utf8', windowsHide: true });
        if (probe.status === 0) return candidate;
    }
    return null;
}

function certCoversIp(openssl, ip) {
    if (!fs.existsSync(certPath)) return false;
    if (!openssl) return true;
    const out = spawnSync(openssl, ['x509', '-in', certPath, '-noout', '-text'], { encoding: 'utf8', windowsHide: true });
    return out.status === 0 && String(out.stdout).includes(`IP Address:${ip}`);
}

function ensureCertificate(ip) {
    const openssl = findOpenSsl();
    if (!openssl) {
        if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
            fail('OpenSSL غير موجود. ثبّت Git for Windows أو OpenSSL ثم أعد المحاولة.');
        }
        return { changed: false };
    }
    if (certCoversIp(openssl, ip)) return { changed: false };
    console.log('• إنشاء شهادة TLS جديدة للعنوان ' + ip + ' ...');
    const result = spawnSync(process.execPath, [
        path.join(root, 'platform-service', 'make-cert.mjs'),
        '--dir', tlsDir,
        '--hosts', `${ip},localhost`,
        '--force'
    ], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${path.dirname(openssl)}${path.delimiter}${process.env.PATH || ''}` } });
    if (result.status !== 0) fail(`تعذّر إنشاء الشهادة:\n${result.stderr || result.stdout || ''}`);
    return { changed: true };
}

function randomPassword() {
    return `Lamsa-${crypto.randomBytes(8).toString('hex')}`;
}

async function ensureOwnerAndDevice() {
    fs.mkdirSync(dataDir, { recursive: true });
    let deviceKey = fs.existsSync(deviceKeyFile)
        ? fs.readFileSync(deviceKeyFile, 'utf8').trim()
        : '';
    if (!deviceKey || deviceKey.length < 16) {
        deviceKey = crypto.randomBytes(32).toString('base64url');
    }
    const password = randomPassword();
    const db = openTenantDatabase({ dataDir, tenantId, deviceKey });
    try {
        const existing = db.findUserByEmail(email);
        if (existing) {
            const { salt, hash } = await hashPassword(password);
            db.setUserPassword(existing.id, { passwordHash: hash, salt });
        } else {
            await provisionOwner({ db, email, name: ownerName, password });
        }
        if (!db.verifyDeviceKey(deviceKey)) {
            db.createDevice({ name: 'جهاز الإعداد', key: deviceKey, platform: 'setup', actor: 'setup' });
        }
        fs.writeFileSync(deviceKeyFile, deviceKey + '\n', { mode: 0o600 });
        const device = db.deviceByKey(deviceKey);
        return { password, deviceKey, deviceId: device?.id || null, hadConfig: Boolean(db.getConfig()) };
    } finally {
        db.close();
    }
}

function checkHealth(url) {
    return new Promise(resolve => {
        const req = https.request(url + '/health', { rejectUnauthorized: false, timeout: 1500 }, res => {
            res.resume();
            resolve(res.statusCode === 200);
        });
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.on('error', () => resolve(false));
        req.end();
    });
}

function startServer(ip, allowUnprovisioned) {
    fs.mkdirSync(dataDir, { recursive: true });
    const out = fs.openSync(logFile, 'a');
    const env = { ...process.env };
    if (allowUnprovisioned) env.ALLOW_UNPROVISIONED = '1';
    const child = spawn(process.execPath, [
        serverPath,
        '--tenant', tenantId,
        '--data', dataDir,
        '--public-key', publicKeyPath,
        '--host', '0.0.0.0',
        '--port', String(port),
        '--tls-cert', certPath,
        '--tls-key', keyPath
    ], { cwd: root, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    child.unref();
    return child.pid;
}

function addFirewallRule() {
    if (process.platform !== 'win32') return;
    spawnSync('netsh', [
        'advfirewall', 'firewall', 'add', 'rule',
        'name=Lamsa Ops ' + port, 'dir=in', 'action=allow', 'protocol=TCP',
        'localport=' + port, 'profile=private'
    ], { windowsHide: true, stdio: 'ignore' });
}

function trustCertificate() {
    if (process.platform !== 'win32' || !fs.existsSync(caPath)) return;
    spawnSync('certutil', ['-addstore', '-f', 'Root', caPath], { windowsHide: true, stdio: 'ignore' });
}

function openBrowser(url) {
    if (hasFlag('no-open')) return;
    if (process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
        spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
        spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
}

const ip = getArg('ip', null) || lanAddress();
if (!ip) fail('لم أجد عنوان شبكة محلية. شغّل: node platform-service/setup-windows.mjs --ip 192.168.14.157');

console.log('\n=== Lamsa Ops — إعداد تلقائي ===\n');
console.log(`• المطعم: ${tenantId}`);
console.log(`• العنوان: ${ip}:${port}`);

const cert = ensureCertificate(ip);
const account = await ensureOwnerAndDevice();
const url = `https://${ip}:${port}`;

addFirewallRule();
trustCertificate();

let running = await checkHealth(url);
if (!running && !hasFlag('no-start')) {
    console.log('• تشغيل الخدمة ...');
    startServer(ip, !account.hadConfig);
    for (let i = 0; i < 30 && !running; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 500));
        running = await checkHealth(url);
    }
    if (!running) {
        let tail = '';
        try { tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-25).join('\n'); } catch { /* ignore */ }
        fail(`الخدمة لم تبدأ. آخر ما في السجل:\n${tail}`);
    }
}

const summary = [
    'بيانات الدخول إلى Lamsa Ops',
    '============================',
    `الرابط:        ${url}/ops/`,
    `الترخيص:       ${account.hadConfig ? 'مطبّق' : 'مؤقت (بانتظار إعداد موقّع من المنصة)'}`,
    `المطعم:        ${tenantId}`,
    `البريد:        ${email}`,
    `كلمة المرور:   ${account.password}`,
    `مفتاح الجهاز:  ${account.deviceKey}`,
    `الجهاز:        ${account.deviceId || '-'}`,
    '',
    'افتح الرابط، وأدخل عنوان الخدمة بدون /ops/:',
    `  ${url}`,
    'ثم معرّف المطعم والبريد وكلمة المرور ومفتاح الجهاز أعلاه.',
    '',
    `ملاحظة: ${cert.changed ? 'تم توليد شهادة جديدة — ثبّت ca-cert.pem على الأجهزة.' : 'الشهادة الحالية تغطي هذا العنوان.'}`,
    'احتفظ بهذا الملف في مكان آمن ثم احذفه بعد حفظ البيانات.'
].join('\n');

fs.writeFileSync(loginFile, summary + '\n', { mode: 0o600 });
console.log('\n' + summary + '\n');
console.log(`• حُفظت البيانات في: ${loginFile}`);
console.log(`• سجل الخدمة: ${logFile}`);
if (!running) console.log('• الخدمة متوقفة (--no-start).');
else console.log('• الخدمة تعمل الآن.');

openBrowser(`${url}/ops/`);
