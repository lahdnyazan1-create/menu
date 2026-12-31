// ============================================================
//  Lamsa Desktop — تطبيق سطح مكتب بقاعدة بيانات SQLite محلية
//  ------------------------------------------------------------
//  يشغّل خدمة المطعم المحلية على 127.0.0.1 فقط داخل نافذة أصلية،
//  ويُصدر جلسة تلقائية (بلا شاشة دخول). البيانات في userData.
// ============================================================
import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { openTenantDatabase } from '../platform-service/db.mjs';
import { provisionOwner } from '../platform-service/auth.mjs';
import { createLocalService } from '../platform-service/server.mjs';
import { resolveTenantIdentity } from './tenant-identity.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP_DATA_ROOT = process.env.LOCALAPPDATA || process.env.APPDATA || path.join(os.homedir(), '.local', 'share');
const dataDir = process.env.LAMSA_DATA_DIR || path.join(APP_DATA_ROOT, 'Lamsa Desktop', 'data');
const deviceKeyFile = path.join(dataDir, 'desktop-device-key.txt');
const logFile = path.join(dataDir, 'desktop.log');

const SMOKE = process.argv.includes('--smoke');
let service = null;
let mainWindow = null;
let shutdownPromise = null;

if (SMOKE) app.disableHardwareAcceleration();

function log(...args) {
    const line = `[${new Date().toISOString()}] ${args.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ')}`;
    console.log(line);
    try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.appendFileSync(logFile, line + '\n');
    } catch { /* ignore */ }
}

function readDeviceKey() {
    try {
        const existing = fs.readFileSync(deviceKeyFile, 'utf8').trim();
        if (existing.length >= 16) return existing;
    } catch { /* create */ }
    const key = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(deviceKeyFile, key + '\n', { mode: 0o600 });
    return key;
}

async function ensureOwner(deviceKey, tenantId) {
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
            // لا نعيد إنشاء جهاز أُلغي من المنصة (تكرار المفتاح مرفوض)؛
            // إعادة التفعيل تتم من لوحة المنصة لا بتجاوز محلي.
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

function platformPublicKey() {
    if (SMOKE) {
        if (process.env.LAMSA_PLATFORM_PUBLIC_KEY) return process.env.LAMSA_PLATFORM_PUBLIC_KEY;
        if (process.env.LAMSA_PLATFORM_PUBLIC_KEY_FILE) {
            return fs.readFileSync(process.env.LAMSA_PLATFORM_PUBLIC_KEY_FILE, 'utf8');
        }
    }
    const candidates = [
        path.join(dataDir, 'platform-public.pem'),
        path.join(ROOT, 'platform-public.pem')
    ].filter(Boolean);
    for (const file of candidates) {
        try {
            const pem = fs.readFileSync(file, 'utf8');
            if (pem.includes('BEGIN PUBLIC KEY')) return pem;
        } catch { /* next */ }
    }
    throw new Error('مفتاح المنصة العام غير موجود — لا يمكن التحقق من الترخيص الموقّع');
}

async function postConfig(port, config) {
    const response = await fetch(`http://127.0.0.1:${port}/api/platform/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
        body: JSON.stringify({ config })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) {
        throw new Error(payload.message || payload.error || 'تعذّر تطبيق إعداد الترخيص');
    }
    return payload;
}

async function ensureLicense(port, tenantId) {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    if (health.provisioned) return;
    if (SMOKE) {
        const raw = process.env.LAMSA_SMOKE_CONFIG
            || (process.env.LAMSA_SMOKE_CONFIG_FILE ? fs.readFileSync(process.env.LAMSA_SMOKE_CONFIG_FILE, 'utf8') : null);
        if (!raw) throw new Error('SMOKE_CONFIG_MISSING: وضع الاختبار يتطلب LAMSA_SMOKE_CONFIG موقّعاً');
        const config = JSON.parse(raw);
        if (config.tenantId !== tenantId) throw new Error('إعداد الاختبار يخص مطعماً آخر');
        await postConfig(port, config);
        return;
    }
    const localFile = process.env.LAMSA_TENANT_CONFIG_FILE || path.join(dataDir, 'tenant-config.json');
    if (fs.existsSync(localFile)) {
        const parsed = JSON.parse(fs.readFileSync(localFile, 'utf8'));
        const config = parsed.config && parsed.config.tenantId ? parsed.config : parsed;
        if (config.tenantId !== tenantId) throw new Error('ملف الترخيص يخص مطعماً آخر');
        await postConfig(port, config);
        return;
    }
    const choice = dialog.showMessageBoxSync({
        type: 'warning',
        title: 'ترخيص Lamsa مطلوب',
        message: 'هذا التثبيت يحتاج إعداد ترخيص موقّعاً من المنصة.',
        detail: 'اختر ملف الترخيص الذي أصدرته المنصة لهذا المطعم. لا يعمل النظام بدون ترخيص موقّع.',
        buttons: ['استيراد ملف الترخيص', 'إغلاق'],
        defaultId: 0,
        cancelId: 1
    });
    if (choice !== 0) throw new Error('LICENSE_REQUIRED');
    const picked = dialog.showOpenDialogSync({
        title: 'اختر ملف الترخيص الموقّع',
        properties: ['openFile'],
        filters: [{ name: 'Lamsa License', extensions: ['json'] }]
    });
    if (!picked?.length) throw new Error('LICENSE_REQUIRED');
    const parsed = JSON.parse(fs.readFileSync(picked[0], 'utf8'));
    const config = parsed.config && parsed.config.tenantId ? parsed.config : parsed;
    if (config.tenantId !== tenantId) throw new Error('ملف الترخيص يخص مطعماً آخر');
    await postConfig(port, config);
}

async function startService() {
    const identity = resolveTenantIdentity({ dataDir });
    const tenantId = identity.tenantId;
    const deviceKey = readDeviceKey();
    await ensureOwner(deviceKey, tenantId);
    service = createLocalService({
        tenantId,
        dataDir,
        deviceKey,
        desktopMode: true,
        desktopDeviceKey: deviceKey,
        requireConfig: true,
        platformPublicKey: platformPublicKey(),
        serveOps: true,
        staticDir: ROOT,
        allowedHosts: '127.0.0.1,localhost',
        allowInsecureNetwork: false,
        logger: { log: (...args) => log(...args), warn: (...args) => log(...args), error: (...args) => log(...args) }
    });
    const address = await service.listen({ port: 0, host: '127.0.0.1' });
    await ensureLicense(address.port, tenantId);
    log(`الخدمة تعمل على 127.0.0.1:${address.port} — المطعم: ${tenantId} — البيانات: ${dataDir}`);
    return address.port;
}

function buildMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
            label: 'التطبيق',
            submenu: [
                { label: 'إعادة تحميل', accelerator: 'F5', click: () => mainWindow?.reload() },
                { label: 'أدوات المطور', accelerator: 'F12', click: () => mainWindow?.webContents.toggleDevTools() },
                { type: 'separator' },
                { label: 'مجلد البيانات', click: () => shell.openPath(dataDir) },
                { type: 'separator' },
                { label: 'خروج', role: 'quit' }
            ]
        },
        {
            label: 'عرض',
            submenu: [
                { role: 'zoomIn', label: 'تكبير' },
                { role: 'zoomOut', label: 'تصغير' },
                { role: 'resetZoom', label: 'الحجم الطبيعي' },
                { role: 'togglefullscreen', label: 'ملء الشاشة' }
            ]
        }
    ]));
}

async function runSmoke(port) {
    const base = `http://127.0.0.1:${port}`;
    const health = await (await fetch(`${base}/health`)).json();
    if (health.edition !== 'desktop' || health.license !== 'active') {
        throw new Error(`health غير متوقع: ${JSON.stringify(health)}`);
    }
    const sessionResponse = await fetch(`${base}/api/local/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
        body: '{}'
    });
    const session = await sessionResponse.json();
    if (!sessionResponse.ok || !session.token) throw new Error('تعذّر إنشاء جلسة سطح المكتب');
    const meResponse = await fetch(`${base}/api/me`, {
        headers: { authorization: `Bearer ${session.token}`, 'x-device-key': session.deviceKey, 'x-lamsa-client': 'ops' }
    });
    const me = await meResponse.json();
    if (!meResponse.ok || me.entitlements?.writable !== true) throw new Error('جلسة سطح المكتب غير قابلة للكتابة');
    // كتابة حقيقية في SQLite المحلية — تثبت أن التثبيت النظيف ينشئ بيانات ويعمل.
    const write = await fetch(`${base}/api/v1/categories`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-lamsa-client': 'ops',
            'x-device-key': session.deviceKey,
            authorization: `Bearer ${session.token}`
        },
        body: JSON.stringify({ name: 'قسم اختبار التثبيت', active: true, idempotencyKey: 'smoke-category-1' })
    });
    if (!write.ok) throw new Error(`تعذّرت الكتابة المحلية في SMOKE (${write.status})`);
    const dbFile = path.join(dataDir, String(health.tenantId || ''), 'tenant.db');
    if (!fs.existsSync(dbFile)) throw new Error(`لم تُنشأ قاعدة SQLite: ${dbFile}`);
    const stat = fs.statSync(dbFile);
    if (stat.size <= 0) throw new Error('قاعدة SQLite فارغة');
    log(`SMOKE_DB tenant=${health.tenantId} bytes=${stat.size}`);
    log(`SMOKE_OK edition=${health.edition} features=${me.entitlements.features.length} tenant=${me.user?.name || ''}`);
}

async function createWindow(port) {
    mainWindow = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 680,
        title: 'Lamsa Desktop',
        icon: path.join(ROOT, 'ops', 'icons', 'icon-512.png'),
        backgroundColor: '#121a21',
        show: false,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false
        }
    });
    mainWindow.once('ready-to-show', () => mainWindow.show());
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/i.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (!url.startsWith(`http://127.0.0.1:${port}/`)) {
            event.preventDefault();
            if (/^https?:/i.test(url)) shell.openExternal(url);
        }
    });
    mainWindow.on('closed', () => { mainWindow = null; });
    await mainWindow.loadURL(`http://127.0.0.1:${port}/ops/?desktop=1`);
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.whenReady().then(async () => {
        app.setName('Lamsa Desktop');
        app.setAppUserModelId('com.lamsa.desktop');
        try {
            const port = await startService();
            if (SMOKE) {
                await runSmoke(port);
                await service.close();
                app.exit(0);
                return;
            }
            buildMenu();
            await createWindow(port);
        } catch (error) {
            log('فشل التشغيل', error?.stack || String(error));
            if (SMOKE) {
                app.exit(1);
                return;
            }
            dialog.showErrorBox('تعذّر تشغيل Lamsa Desktop', String(error?.message || error));
            app.quit();
        }
    }).catch(error => {
        log('فشل التهيئة', error?.stack || String(error));
        app.quit();
    });

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0 && service) {
            createWindow(service.server.address()?.port);
        }
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
    });

    // إغلاق آمن: أوقف الخدمة وأغلق SQLite قبل خروج العملية.
    // before-quit لا ينتظر معالجاً async، لذلك نمنع الخروج مرة واحدة ثم نستأنفه.
    app.on('before-quit', event => {
        if (!service || shutdownPromise) return;
        event.preventDefault();
        shutdownPromise = service.close()
            .catch(error => log('تعذّر إغلاق الخدمة بأمان', error?.message || String(error)))
            .finally(() => {
                service = null;
                app.quit();
            });
    });

    for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, () => app.quit());
    }
}
