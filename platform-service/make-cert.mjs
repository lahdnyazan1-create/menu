#!/usr/bin/env node
// ============================================================
//  توليد شهادة TLS محلية لخدمة المطعم (HTTPS)
//  ------------------------------------------------------------
//  المتصفحات (Chrome/Safari) تمنع صفحة HTTPS من الاتصال بخدمة HTTP؛
//  لذلك نقدّم لوحة التشغيل والـ API من نفس أصل HTTPS.
//
//  نولّد سلطة شهادة محلية (CA) + شهادة خادم موقّعة منها:
//    ca-cert.pem   → ثبّتها كجذر موثوق على أجهزة المطعم (مرة واحدة)
//    cert.pem/key.pem → يستخدمها الخادم
//  هكذا لا تُستخدم شهادة CA كشهادة خادم (Safari يرفض ذلك غالباً)،
//  وتغطي الشهادة localhost وعناوين الشبكة المحلية.
//
//  الاستخدام:
//    node platform-service/make-cert.mjs --dir ./platform-service/data/tls
//    node platform-service/make-cert.mjs --dir ... --hosts 192.168.1.20,ops.local --force
// ============================================================

import { spawnSync } from 'node:child_process';
import { mkdirSync, chmodSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';

function arg(name, fallback = null) {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function run(command, args) {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    if (result.status !== 0) {
        console.error(`فشل الأمر: ${command} ${args.join(' ')}`);
        if (result.stderr) console.error(result.stderr.trim());
        process.exit(result.status || 1);
    }
}

const dir = path.resolve(arg('dir', './platform-service/data/tls'));
const certFile = path.join(dir, 'cert.pem');
const keyFile = path.join(dir, 'key.pem');
const caCertFile = path.join(dir, 'ca-cert.pem');
const caKeyFile = path.join(dir, 'ca-key.pem');

if (existsSync(certFile) && !process.argv.includes('--force')) {
    console.error(`توجد شهادة بالفعل: ${certFile}`);
    console.error('استخدم --force لإعادة التوليد (ستحتاج إعادة ثقة الأجهزة).');
    process.exit(1);
}

const hosts = new Set(['localhost']);
for (const host of String(arg('hosts', '')).split(',').map(item => item.trim()).filter(Boolean)) hosts.add(host);
for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses || []) {
        if (address.family === 'IPv4' && !address.internal) hosts.add(address.address);
    }
}
hosts.add('127.0.0.1');
hosts.add('::1');

const sans = [...new Set([...hosts].map(host => {
    if (host.includes(':')) return 'IP:::1';
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return `IP:${host}`;
    return `DNS:${host}`;
}))].join(',');

mkdirSync(dir, { recursive: true });
const extFile = path.join(dir, 'server-ext.cnf');
const csrFile = path.join(dir, 'server.csr');
const serialFile = path.join(dir, 'ca-cert.srl');

// 1) سلطة شهادة محلية (10 سنوات) — تُثبَّت على الأجهزة
run('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '3650',
    '-keyout', caKeyFile,
    '-out', caCertFile,
    '-subj', '/CN=Lamsa Local CA/O=Lamsa',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign'
]);

// 2) شهادة خادم موقّعة من CA (سنتان) مع SAN للشبكة المحلية
writeFileSync(extFile, [
    `subjectAltName=${sans}`,
    'basicConstraints=critical,CA:FALSE',
    'keyUsage=critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage=serverAuth'
].join('\n') + '\n');

run('openssl', [
    'req', '-new', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyFile,
    '-out', csrFile,
    '-subj', '/CN=Lamsa Local Service/O=Lamsa'
]);
run('openssl', [
    'x509', '-req',
    '-in', csrFile,
    '-CA', caCertFile,
    '-CAkey', caKeyFile,
    '-CAcreateserial',
    '-CAserial', serialFile,
    '-days', '825',
    '-out', certFile,
    '-extfile', extFile
]);

for (const temp of [csrFile, extFile, serialFile]) {
    try { rmSync(temp, { force: true }); } catch { /* ignore */ }
}
for (const secret of [keyFile, caKeyFile]) {
    try { chmodSync(secret, 0o600); } catch { /* ignore */ }
}

console.log(`\nتم توليد CA وشهادة الخادم:\n  ${caCertFile}\n  ${certFile}\n  ${keyFile}`);
console.log(`  الأسماء: ${sans}`);
console.log('\nالخطوات:');
console.log('  1) ثبّت **ca-cert.pem** كجذر موثوق على كل جهاز (Android/iOS/Windows/macOS).');
console.log('     لا تثبّت cert.pem — هي شهادة خادم فقط.');
console.log('  2) شغّل الخدمة:');
console.log(`     node platform-service/server.mjs --tenant <slug> --host 0.0.0.0 \\`);
console.log(`          --tls-cert ${certFile} --tls-key ${keyFile} --public-key <platform-public.pem>`);
console.log('  3) افتح https://<عنوان-الجهاز>:8787/ops/ على كل جهاز.');
console.log('  4) احتفظ بـ ca-key.pem في مكان آمن (لا يُنسخ إلى الأجهزة).\n');
