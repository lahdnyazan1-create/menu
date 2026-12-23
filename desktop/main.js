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

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TENANT_ID = 'desktop';
const APP_DATA_ROOT = process.env.LOCALAPPDATA || process.env.APPDATA || path.join(os.homedir(), '.local', 'share');
const dataDir = process.env.LAMSA_DATA_DIR || path.join(APP_DATA_ROOT, 'Lamsa Desktop', 'data');
const deviceKeyFile = path.join(dataDir, 'desktop-device-key.txt');
const logFile = path.join(dataDir, 'desktop.log');

const SMOKE = process.argv.includes('--smoke');
let service = null;
let mainWindow = null;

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

async function ensureOwner(deviceKey) {
    const db = openTenantDatabase({ dataDir, tenantId: TENANT_ID, deviceKey });
    try {
        const owners = db.listUsers().filter(user => user.role === 'owner' && user.active !== false);
        if (!owners.length) {
            const password = crypto.randomBytes(18).toString('base64url');
            await provisionOwner({ db, email: 'owner@desktop.local', name: 'مالك المطعم', password });
            log('تم إنشاء حساب المالك المحلي');
        }
        if (!db.verifyDeviceKey(deviceKey)) {
            db.createDevice({ name: 'جهاز سطح المكتب', key: deviceKey, platform: 'desktop', actor: 'desktop' });
        }
        if (!db.getDoc('tenant', 'ops')) {
            db.applyCommit({
                idempotencyKey: 'desktop-seed-v1',
                actor: 'desktop',
                ops: [
                    { type: 'set', store: 'tenant', id: 'ops', payload: { name: 'مطعمي', slug: 'desktop', currency: 'ILS', plan: 'pro' } },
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

async function startService() {
    const deviceKey = readDeviceKey();
    await ensureOwner(deviceKey);
    service = createLocalService({
        tenantId: TENANT_ID,
        dataDir,
        deviceKey,
        desktopMode: true,
        desktopDeviceKey: deviceKey,
        requireConfig: false,
        platformPublicKey: null,
        serveOps: true,
        staticDir: ROOT,
        allowedHosts: '127.0.0.1,localhost',
        allowInsecureNetwork: false,
        logger: { log: (...args) => log(...args), warn: (...args) => log(...args), error: (...args) => log(...args) }
    });
    const address = await service.listen({ port: 0, host: '127.0.0.1' });
    log(`الخدمة تعمل على 127.0.0.1:${address.port} — البيانات: ${dataDir}`);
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
    log(`SMOKE_OK edition=${health.edition} features=${me.entitlements.features.length} tenant=${me.user?.name || ''}`);
}

async function createWindow(port) {
    mainWindow = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 680,
        title: 'Lamsa Desktop',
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

    app.on('before-quit', async () => {
        if (service) {
            try { await service.close(); } catch { /* ignore */ }
            service = null;
        }
    });
}
