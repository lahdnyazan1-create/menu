// ============================================================
//  Lamsa Desktop — مضيف خدمة المطعم الخلفية
//  ------------------------------------------------------------
//  * عملية مستقلة عن نافذة Electron: إغلاق الواجهة لا يوقف الخدمة.
//  * قفل ملف واحد يمنع تشغيل نسختين على نفس قاعدة البيانات.
//  * SQLite واحدة،Local API واحد، TLS محلي، وسجل runtime للاكتشاف.
// ============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import forge from 'node-forge';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { provisionOwner } from '../platform-service/auth.mjs';
import { createLocalService } from '../platform-service/server.mjs';
import { resolveTenantIdentity } from './tenant-identity.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RUNTIME_FILE = 'runtime.json';
const SERVER_LOCK_FILE = 'server.lock';
const DEFAULT_PORT = 8787;

export function defaultDataDir(env = process.env) {
    const root = env.LOCALAPPDATA || env.APPDATA
        || path.join(os.homedir(), '.local', 'share');
    return env.LAMSA_DATA_DIR || path.join(root, 'Lamsa Desktop', 'data');
}

export function runtimePath(dataDir) {
    return path.join(dataDir, RUNTIME_FILE);
}

export function serverLockPath(dataDir) {
    return path.join(dataDir, SERVER_LOCK_FILE);
}

export function isPidAlive(pid) {
    const value = Number(pid);
    if (!Number.isInteger(value) || value <= 0) return false;
    try {
        process.kill(value, 0);
        return true;
    } catch (error) {
        // EPERM يعني أن العملية موجودة لكن مملوكة لمستخدم آخر.
        return error?.code === 'EPERM';
    }
}

export function lanAddresses() {
    const preferred = [];
    const fallback = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        for (const item of list || []) {
            if (item.family !== 'IPv4' || item.internal || item.address.startsWith('169.254.')) continue;
            if (/vEthernet|VirtualBox|VMware|Loopback|Tailscale|WSL|Docker/i.test(name)) continue;
            (/(wi-?fi|wlan|ethernet|eth|en\d)/i.test(name) ? preferred : fallback).push(item.address);
        }
    }
    return [...new Set([...preferred, ...fallback])];
}

/** SHA-256 بصيغة hex لشهادة PEM (تُستخدم كبصمة ثقة على أجهزة LAN). */
export function certificateFingerprint(pem) {
    const certificate = new crypto.X509Certificate(pem);
    return crypto.createHash('sha256').update(certificate.raw).digest('hex');
}

export function readRuntime(dataDir) {
    try {
        const parsed = JSON.parse(fs.readFileSync(runtimePath(dataDir), 'utf8'));
        if (!parsed || typeof parsed !== 'object') return null;
        if (!parsed.loopback || !parsed.port) return null;
        return parsed;
    } catch {
        return null;
    }
}

export function writeRuntime(dataDir, runtime) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = runtimePath(dataDir);
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(runtime, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* لا يعمل على كل الأنظمة */ }
    return runtime;
}

export function clearRuntime(dataDir, { pid = null } = {}) {
    const current = readRuntime(dataDir);
    if (pid !== null && current?.pid !== pid) return false;
    try { fs.unlinkSync(runtimePath(dataDir)); return true; } catch { return false; }
}

/**
 * قفل عملية واحد. يعيد { acquired, pid, release }.
 * القفل القديم (عملية ميتة) يُزال تلقائياً.
 */
export function acquireServerLock(dataDir, { pid = process.pid } = {}) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = serverLockPath(dataDir);
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const fd = fs.openSync(file, 'wx', 0o600);
            const record = { pid, startedAt: new Date().toISOString(), version: 1 };
            fs.writeFileSync(fd, JSON.stringify(record) + '\n');
            fs.closeSync(fd);
            let released = false;
            return {
                acquired: true,
                pid,
                file,
                record,
                release() {
                    if (released) return;
                    released = true;
                    try {
                        const current = JSON.parse(fs.readFileSync(file, 'utf8'));
                        if (Number(current?.pid) === Number(pid)) fs.unlinkSync(file);
                    } catch { /* ignore */ }
                }
            };
        } catch (error) {
            if (error?.code !== 'EEXIST') throw error;
            let existing = null;
            try { existing = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { existing = null; }
            if (existing && isPidAlive(existing.pid)) {
                return { acquired: false, pid: Number(existing.pid), file, record: existing };
            }
            try { fs.unlinkSync(file); } catch { /* سباق مع عملية أخرى */ }
        }
    }
    return { acquired: false, pid: null, file };
}

export function platformPublicKey({ dataDir, root = ROOT, env = process.env, smoke = false } = {}) {
    if (smoke) {
        if (env.LAMSA_PLATFORM_PUBLIC_KEY) return env.LAMSA_PLATFORM_PUBLIC_KEY;
        if (env.LAMSA_PLATFORM_PUBLIC_KEY_FILE) {
            return fs.readFileSync(env.LAMSA_PLATFORM_PUBLIC_KEY_FILE, 'utf8');
        }
    }
    for (const file of [path.join(dataDir, 'platform-public.pem'), path.join(root, 'platform-public.pem')]) {
        try {
            const pem = fs.readFileSync(file, 'utf8');
            if (pem.includes('BEGIN PUBLIC KEY')) return pem;
        } catch { /* next */ }
    }
    throw new Error('مفتاح المنصة العام غير موجود — لا يمكن التحقق من الترخيص الموقّع');
}

export function readDeviceKey(dataDir) {
    const file = path.join(dataDir, 'desktop-device-key.txt');
    try {
        const existing = fs.readFileSync(file, 'utf8').trim();
        if (existing.length >= 16) return existing;
    } catch { /* create */ }
    const key = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, key + '\n', { mode: 0o600 });
    return key;
}

/** تهيئة المالك والجهاز المحلي — كلمة المرور عشوائية ولا تُحفظ. */
export async function ensureOwnerAndDevice({ dataDir, tenantId, deviceKey, log = () => {} } = {}) {
    const db = openTenantDatabase({ dataDir, tenantId, deviceKey });
    try {
        const owners = db.listUsers().filter(user => user.role === 'owner' && user.active !== false);
        if (!owners.length) {
            const password = crypto.randomBytes(18).toString('base64url');
            await provisionOwner({ db, email: 'owner@desktop.local', name: 'مالك المطعم', password });
            log('تم إنشاء حساب المالك المحلي');
        }
        const existingDevice = db.deviceByKey(deviceKey);
        if (!existingDevice) {
            db.createDevice({ name: 'جهاز سطح المكتب', key: deviceKey, platform: 'desktop', actor: 'desktop' });
        } else if (existingDevice.status !== 'active') {
            throw new Error('تم إلغاء جهاز سطح المكتب من المنصة — يلزم إعادة تفعيله من لوحة المطعم');
        }
        if (!db.getDoc('tenant', 'ops')) {
            db.applyCommit({
                idempotencyKey: 'desktop-seed-v1',
                actor: 'desktop',
                ops: [
                    { type: 'set', store: 'tenant', id: 'ops', payload: { name: 'مطعمي', slug: tenantId, currency: 'ILS', plan: 'pro' } },
                    { type: 'set', store: 'settings', id: 'ops', payload: { currency: 'ILS', vatRate: 17, taxMode: 'inclusive', roundTo: 0, serviceChargePct: 0 } },
                    { type: 'set', store: 'categories', id: 'cat_main', payload: { name: 'الأطباق الرئيسية', order: 1 } },
                    { type: 'set', store: 'categories', id: 'cat_drinks', payload: { name: 'المشروبات', order: 2 } },
                    { type: 'set', store: 'branches', id: 'br_main', payload: { name: 'الفرع الرئيسي', code: 'MAIN', warehouse: 'main', active: true } },
                    { type: 'set', store: 'members', id: 'mem_owner', payload: { name: 'المالك', email: 'owner@desktop.local', role: 'owner', active: true } }
                ]
            });
            log('تم تهيئة بيانات سطح المكتب الأولى');
        }
    } finally {
        db.close();
    }
}

function certificateSerial() {
    const hex = `${Date.now().toString(16)}${crypto.randomBytes(6).toString('hex')}`;
    return hex.length % 2 ? `0${hex}` : hex;
}

function sanTypes(hosts) {
    const seen = new Set();
    const result = [];
    for (const host of hosts) {
        const value = String(host || '').trim();
        if (!value || seen.has(value)) continue;
        // أسماء DNS غير الصالحة أو غير اللاتينية لا تُوضع في SAN؛
        // العناوين الرقمية و IPv6 تبقى مغطاة.
        if (!value.includes(':') && !/^[A-Za-z0-9.-]+$/.test(value)) continue;
        seen.add(value);
        if (value.includes(':')) result.push({ type: 7, ip: value });
        else if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) result.push({ type: 7, ip: value });
        else result.push({ type: 2, value });
    }
    return result;
}

function buildServerCertificate({ caCert, caPrivateKey, hosts, years = 2 }) {
    const notBefore = new Date(Date.now() - 5 * 60 * 1000);
    const notAfter = new Date(Date.now() + years * 365 * 24 * 60 * 60 * 1000);
    const serverKeys = forge.pki.rsa.generateKeyPair(2048);
    const serverCert = forge.pki.createCertificate();
    serverCert.publicKey = serverKeys.publicKey;
    serverCert.serialNumber = certificateSerial();
    serverCert.validity.notBefore = notBefore;
    serverCert.validity.notAfter = notAfter;
    serverCert.setSubject([
        { name: 'commonName', value: 'Lamsa Local' },
        { name: 'organizationName', value: 'Lamsa' }
    ]);
    serverCert.setIssuer(caCert.subject.attributes);
    serverCert.setExtensions([
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: sanTypes(['localhost', '127.0.0.1', '::1', ...hosts]) },
        { name: 'subjectKeyIdentifier' }
    ]);
    serverCert.sign(caPrivateKey, forge.md.sha256.create());
    return { cert: serverCert, key: serverKeys.privateKey };
}

/**
 * توليد CA + شهادة خادم داخل Node بلا OpenSSL (node-forge).
 * المفاتيح الخاصة تبقى في مجلد بيانات المطعم فقط.
 */
export function generateTlsWithForge({ dataDir, hosts = [], years = 2 } = {}) {
    const tlsDir = path.join(dataDir, 'tls');
    fs.mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
    const notBefore = new Date(Date.now() - 5 * 60 * 1000);
    const notAfter = new Date(Date.now() + years * 365 * 24 * 60 * 60 * 1000);

    const caKeys = forge.pki.rsa.generateKeyPair(2048);
    const caCert = forge.pki.createCertificate();
    caCert.publicKey = caKeys.publicKey;
    caCert.serialNumber = certificateSerial();
    caCert.validity.notBefore = notBefore;
    caCert.validity.notAfter = notAfter;
    const caSubject = [
        { name: 'commonName', value: 'Lamsa Local CA' },
        { name: 'organizationName', value: 'Lamsa' }
    ];
    caCert.setSubject(caSubject);
    caCert.setIssuer(caSubject);
    caCert.setExtensions([
        { name: 'basicConstraints', cA: true, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
        { name: 'subjectKeyIdentifier' }
    ]);
    caCert.sign(caKeys.privateKey, forge.md.sha256.create());

    const server = buildServerCertificate({ caCert, caPrivateKey: caKeys.privateKey, hosts, years });
    const caPath = path.join(tlsDir, 'ca-cert.pem');
    const caKeyPath = path.join(tlsDir, 'ca-key.pem');
    const certPath = path.join(tlsDir, 'cert.pem');
    const keyPath = path.join(tlsDir, 'key.pem');
    fs.writeFileSync(caPath, forge.pki.certificateToPem(caCert), { mode: 0o644 });
    fs.writeFileSync(caKeyPath, forge.pki.privateKeyToPem(caKeys.privateKey), { mode: 0o600 });
    fs.writeFileSync(certPath, forge.pki.certificateToPem(server.cert), { mode: 0o644 });
    fs.writeFileSync(keyPath, forge.pki.privateKeyToPem(server.key), { mode: 0o600 });
    return { certPath, keyPath, caPath };
}

/**
 * تجهيز شهادة TLS محلية. لا يُستخدم HTTP على الشبكة.
 * يُنشئ CA + شهادة خادم عند غيابها؛ node-forge أولاً (بلا تبعية خارجية)،
 * ثم openssl كاحتياط لتوافق الإصدارات القديمة.
 */
export function ensureTlsMaterial({ dataDir, root = ROOT, autoGenerate = true, spawnSyncImpl = spawnSync, log = () => {}, hosts = null } = {}) {
    const tlsDir = path.join(dataDir, 'tls');
    const certPath = path.join(tlsDir, 'cert.pem');
    const keyPath = path.join(tlsDir, 'key.pem');
    const caPath = path.join(tlsDir, 'ca-cert.pem');
    const caKeyPath = path.join(tlsDir, 'ca-key.pem');
    const effectiveHosts = hosts || [...lanAddresses(), os.hostname()];
    if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
        try {
            if (autoGenerate && fs.existsSync(caPath)) {
                const caCert = forge.pki.certificateFromPem(fs.readFileSync(caPath, 'utf8'));
                const caDaysLeft = (new Date(caCert.validity.notAfter).getTime() - Date.now()) / 86400000;
                if (caDaysLeft < 14) {
                    log(caDaysLeft <= 0
                        ? 'انتهت صلاحية CA المحلية — توليد CA وشهادة جديدتين (يلزم إعادة ثقة الأجهزة)'
                        : 'CA المحلية تقترب من الانتهاء — تدويرها الآن (يلزم إعادة ثقة الأجهزة)');
                    const generated = generateTlsWithForge({ dataDir, hosts: effectiveHosts });
                    return {
                        tls: { cert: fs.readFileSync(generated.certPath, 'utf8'), key: fs.readFileSync(generated.keyPath, 'utf8') },
                        certFile: generated.certPath, keyFile: generated.keyPath,
                        caFile: generated.caPath,
                        generated: true, caRotated: true
                    };
                }
            }
            const cert = forge.pki.certificateFromPem(fs.readFileSync(certPath, 'utf8'));
            const altNames = cert.getExtension('subjectAltName')?.altNames || [];
            const missingHost = effectiveHosts.some(host => {
                if (!host || (!host.includes(':') && !/^[A-Za-z0-9.-]+$/.test(host))) return false;
                return !altNames.some(item => item.ip === host || item.value === host);
            });
            const daysLeft = (new Date(cert.validity.notAfter).getTime() - Date.now()) / 86400000;
            if ((missingHost || daysLeft < 30) && fs.existsSync(caPath) && fs.existsSync(caKeyPath)) {
                log(missingHost ? 'عنوان شبكة جديد غير مغطى بالشهادة — إعادة توقيع شهادة الخادم بالـCA نفسها'
                    : 'شهادة الخادم قاربت الانتهاء — تجديدها بالـCA نفسها');
                const caCert = forge.pki.certificateFromPem(fs.readFileSync(caPath, 'utf8'));
                const caPrivateKey = forge.pki.privateKeyFromPem(fs.readFileSync(caKeyPath, 'utf8'));
                const renewed = buildServerCertificate({ caCert, caPrivateKey, hosts: effectiveHosts });
                fs.writeFileSync(certPath, forge.pki.certificateToPem(renewed.cert), { mode: 0o644 });
                fs.writeFileSync(keyPath, forge.pki.privateKeyToPem(renewed.key), { mode: 0o600 });
                return {
                    tls: { cert: fs.readFileSync(certPath, 'utf8'), key: fs.readFileSync(keyPath, 'utf8') },
                    certFile: certPath, keyFile: keyPath, caFile: caPath,
                    generated: false, renewed: true
                };
            }
        } catch (error) {
            log(`تعذّرت قراءة شهادة TLS الحالية: ${error?.message || String(error)}`);
        }
        return {
            tls: { cert: fs.readFileSync(certPath, 'utf8'), key: fs.readFileSync(keyPath, 'utf8') },
            certFile: certPath, keyFile: keyPath,
            caFile: fs.existsSync(caPath) ? caPath : null,
            generated: false
        };
    }
    if (!autoGenerate) throw new Error('شهادة TLS المحلية غير موجودة');
    const hostsToUse = effectiveHosts;
    try {
        log('لا توجد شهادة TLS — جارٍ توليد CA وشهادة خادم محلية (node-forge)');
        const generated = generateTlsWithForge({ dataDir, hosts: hostsToUse });
        return {
            tls: { cert: fs.readFileSync(generated.certPath, 'utf8'), key: fs.readFileSync(generated.keyPath, 'utf8') },
            certFile: generated.certPath, keyFile: generated.keyPath,
            caFile: generated.caPath,
            generated: true
        };
    } catch (error) {
        log(`تعذّر توليد الشهادة عبر node-forge: ${error?.message || String(error)} — محاولة OpenSSL`);
    }
    const makeCert = path.join(root, 'platform-service', 'make-cert.mjs');
    if (!fs.existsSync(makeCert)) throw new Error('ملف توليد الشهادة غير موجود');
    log('لا توجد شهادة TLS — جارٍ توليد CA وشهادة خادم محلية');
    const result = spawnSyncImpl(process.execPath, [
        makeCert, '--dir', tlsDir, '--hosts', hostsToUse.join(',')
    ], {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    });
    if (result.status !== 0 || !fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
        const detail = String(result.stderr || result.stdout || '').trim().split('\n').slice(-4).join(' ');
        throw new Error(`تعذّر توليد شهادة TLS المحلية (يتطلب OpenSSL): ${detail || 'خطأ غير معروف'}`);
    }
    return {
        tls: { cert: fs.readFileSync(certPath, 'utf8'), key: fs.readFileSync(keyPath, 'utf8') },
        certFile: certPath, keyFile: keyPath,
        caFile: fs.existsSync(caPath) ? caPath : null,
        generated: true
    };
}

export function buildRuntime({ tenantId, pid, port, protocol, secure, dataDir, shutdownToken = null, caFingerprint = null, caKeyFingerprint = null, tlsFingerprint = null, startedAt = new Date().toISOString(), addresses = lanAddresses() }) {
    const base = `${protocol}://127.0.0.1:${port}`;
    const lan = addresses.map(address => `${protocol}://${address}:${port}`);
    return {
        version: 1,
        tenantId,
        pid,
        port,
        host: '0.0.0.0',
        protocol,
        secure,
        loopback: base,
        lan,
        lanAddresses: addresses,
        primaryLan: lan[0] || null,
        caUrl: `${base}/lamsa-ca.pem`,
        lanCaUrl: lan[0] ? `${lan[0]}/lamsa-ca.pem` : null,
        caFingerprint,
        caKeyFingerprint,
        tlsFingerprint,
        shutdownToken,
        dataDir,
        startedAt
    };
}

/**
 * تشغيل خدمة المطعم الخلفية. تعيد مقبضاً للإيقاف الصريح فقط.
 */
export async function startServerHost({
    dataDir = defaultDataDir(),
    port = Number(process.env.LAMSA_PORT || DEFAULT_PORT),
    host = '0.0.0.0',
    log = () => {},
    smoke = false,
    autoGenerateTls = true,
    acquireLock = true
} = {}) {
    const lock = acquireLock ? acquireServerLock(dataDir) : { acquired: true, release() {} };
    if (!lock.acquired) {
        return { alreadyRunning: true, pid: lock.pid, dataDir };
    }
    let service = null;
    let runtime = null;
    const cleanup = () => {
        clearRuntime(dataDir, { pid: process.pid });
        lock.release?.();
    };
    try {
        const identity = resolveTenantIdentity({ dataDir });
        const tenantId = identity.tenantId;
        // المفتاح العام للتحقق من الترخيص يجب أن يكون بجانب البيانات أيضاً،
        // لأن التطبيق المثبّت قد يعمل من داخل asar للقراءة فقط.
        try {
            const source = path.join(ROOT, 'platform-public.pem');
            const target = path.join(dataDir, 'platform-public.pem');
            if (fs.existsSync(source) && !fs.existsSync(target)) fs.copyFileSync(source, target);
        } catch { /* سيُقرأ من جذر التطبيق إن أمكن */ }
        const deviceKey = readDeviceKey(dataDir);
        let startupConfig = null;
        try {
            const stored = path.join(dataDir, 'tenant-config.json');
            if (fs.existsSync(stored)) {
                const parsed = JSON.parse(fs.readFileSync(stored, 'utf8'));
                startupConfig = parsed.config && parsed.config.tenantId ? parsed.config : parsed;
            }
        } catch (error) {
            log(`تعذّر قراءة الترخيص المحفوظ: ${error?.message || String(error)}`);
        }
        await ensureOwnerAndDevice({ dataDir, tenantId, deviceKey, log });
        let material = ensureTlsMaterial({ dataDir, autoGenerate: autoGenerateTls, log });
        const shutdownToken = crypto.randomBytes(32).toString('base64url');
        const caPem = material.caFile && fs.existsSync(material.caFile)
            ? fs.readFileSync(material.caFile, 'utf8')
            : null;
        const caFingerprint = caPem ? certificateFingerprint(caPem) : null;
        const tlsFingerprint = material.certFile && fs.existsSync(material.certFile)
            ? certificateFingerprint(fs.readFileSync(material.certFile, 'utf8'))
            : null;
        const caKeyFile = path.join(dataDir, 'tls', 'ca-key.pem');
        const caPublicKeyDer = caPem
            ? new crypto.X509Certificate(caPem).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
            : null;
        const caKeyFingerprint = caPublicKeyDer
            ? crypto.createHash('sha256').update(Buffer.from(caPublicKeyDer, 'base64')).digest('hex')
            : null;
        const signChallenge = challenge => crypto.sign(
            'sha256', Buffer.from(String(challenge)), fs.readFileSync(caKeyFile)
        ).toString('base64');
        const identitySigner = caKeyFile && fs.existsSync(caKeyFile) ? signChallenge : null;
        const requestShutdown = async () => {
            try { await service?.close(); } catch (error) { log('تعذّر إغلاق الخدمة', error?.message || String(error)); }
            service = null;
            cleanup();
            // الخدمة عملية مستقلة؛ الخروج بعد إغلاق SQLite بأمان.
            setTimeout(() => process.exit(0), 25).unref?.();
        };
        service = createLocalService({
            tenantId,
            dataDir,
            deviceKey,
            desktopMode: true,
            desktopDeviceKey: deviceKey,
            requireConfig: true,
            platformPublicKey: platformPublicKey({ dataDir, smoke }),
            serveOps: true,
            staticDir: ROOT,
            allowedHosts: ['127.0.0.1', 'localhost', os.hostname(), `${os.hostname()}.local`].join(','),
            allowInsecureNetwork: false,
            tls: material.tls,
            localCaPem: caPem,
            localCaFingerprint: caFingerprint,
            tlsFingerprint,
            identitySigner,
            caPublicKeyDer,
            shutdownToken,
            onShutdownRequest: requestShutdown,
            startupConfig,
            logger: { log: (...args) => log(...args), warn: (...args) => log(...args), error: (...args) => log(...args) }
        });
        const address = await service.listen({ port, host });
        runtime = buildRuntime({
            tenantId,
            pid: process.pid,
            port: address.port,
            protocol: address.protocol,
            secure: address.secure,
            dataDir,
            shutdownToken,
            caFingerprint,
            caKeyFingerprint,
            tlsFingerprint
        });
        writeRuntime(dataDir, { ...runtime, caFile: material.caFile || null });
        log(`الخدمة الخلفية تعمل على ${runtime.loopback} (${runtime.lan.join(', ') || 'بلا LAN'}) — المطعم: ${tenantId}`);
        let stopped = false;
        // مراقبة تغيّر عنوان الشبكة: تجديد شهادة الخادم بالـCA نفسها ثم
        // تحديث TLS حياً بلا إعادة تشغيل، وتحديث runtime للأجهزة الجديدة.
        const addressWatcher = setInterval(async () => {
            if (stopped || !service) return;
            try {
                const addresses = lanAddresses();
                const changed = addresses.join(',') !== runtime.lanAddresses.join(',');
                const certificateMaterial = ensureTlsMaterial({
                    dataDir, autoGenerate: true, log,
                    hosts: [...addresses, os.hostname()]
                });
                if (certificateMaterial.renewed || certificateMaterial.caRotated) {
                    service.reloadTls(certificateMaterial.tls);
                    log(certificateMaterial.caRotated
                        ? 'تم تدوير CA المحلية وتحديث TLS حياً — على أجهزة LAN إعادة تثبيت CA وإعادة الإقران'
                        : 'تم تجديد شهادة الخادم وتحديث TLS حياً بعد تغيّر الشبكة');
                }
                if (certificateMaterial.caRotated) {
                    const nextCaPem = certificateMaterial.caFile && fs.existsSync(certificateMaterial.caFile)
                        ? fs.readFileSync(certificateMaterial.caFile, 'utf8') : null;
                    service.updateIdentity({
                        localCaPem: nextCaPem,
                        localCaFingerprint: nextCaPem ? certificateFingerprint(nextCaPem) : null,
                        tlsFingerprint: certificateMaterial.certFile && fs.existsSync(certificateMaterial.certFile)
                            ? certificateFingerprint(fs.readFileSync(certificateMaterial.certFile, 'utf8')) : null,
                        caPublicKeyDer: nextCaPem
                            ? new crypto.X509Certificate(nextCaPem).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
                            : null,
                        identitySigner: fs.existsSync(caKeyFile) ? signChallenge : null
                    });
                }
                material = certificateMaterial;
                if (!changed && !certificateMaterial.renewed && !certificateMaterial.caRotated) return;
                const lan = addresses.map(value => `https://${value}:${runtime.port}`);
                Object.assign(runtime, {
                    ...(changed ? {
                        lan, lanAddresses: addresses,
                        primaryLan: lan[0] || null,
                        lanCaUrl: lan[0] ? `${lan[0]}/lamsa-ca.pem` : null
                    } : {}),
                    caFingerprint: material.caFile && fs.existsSync(material.caFile)
                        ? certificateFingerprint(fs.readFileSync(material.caFile, 'utf8'))
                        : runtime.caFingerprint,
                    caKeyFingerprint: material.caFile && fs.existsSync(material.caFile)
                        ? (() => {
                            const pem = fs.readFileSync(material.caFile, 'utf8');
                            const der = new crypto.X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' });
                            return crypto.createHash('sha256').update(der).digest('hex');
                        })()
                        : runtime.caKeyFingerprint,
                    tlsFingerprint: material.certFile && fs.existsSync(material.certFile)
                        ? certificateFingerprint(fs.readFileSync(material.certFile, 'utf8'))
                        : runtime.tlsFingerprint
                });
                writeRuntime(dataDir, { ...runtime, caFile: material.caFile || null });
                if (changed) log(`تغيّرت عناوين LAN: ${lan.join(', ') || 'بلا LAN'}`);
            } catch (error) {
                log('فشل تحديث عنوان LAN/TLS', error?.message || String(error));
            }
        }, 30000);
        addressWatcher.unref?.();
        return {
            alreadyRunning: false,
            service,
            address,
            runtime,
            tenantId,
            deviceKey,
            lock,
            async stop() {
                stopped = true;
                clearInterval(addressWatcher);
                try { await service?.close(); } catch { /* ignore */ }
                service = null;
                cleanup();
            }
        };
    } catch (error) {
        try { await service?.close(); } catch { /* ignore */ }
        cleanup();
        throw error;
    }
}

export { ROOT as desktopRoot, DEFAULT_PORT };

// تشغيل مباشر: node desktop/server-host.mjs
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const dataDir = defaultDataDir();
    const port = Number(process.env.LAMSA_PORT || DEFAULT_PORT);
    const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);
    startServerHost({ dataDir, port, log }).then(host => {
        if (host.alreadyRunning) {
            log(`خدمة المطعم قائمة بالفعل pid=${host.pid}`);
            process.exit(0);
        }
        const shutdown = async () => {
            await host.stop();
            process.exit(0);
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
    }).catch(error => {
        log('فشل تشغيل الخدمة', error?.stack || String(error));
        process.exit(1);
    });
}
