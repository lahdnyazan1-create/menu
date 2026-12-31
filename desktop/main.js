// ============================================================
//  Lamsa Desktop — واجهة Electron + مضيف الخدمة الخلفية
//  ------------------------------------------------------------
//  * وضع `--server`: خدمة مطعم خلفية مستقلة (بلا نافذة).
//  * وضع الواجهة: يتصل بالخدمة الموجودة أو يبدأها، وإغلاق النافذة
//    يخفيها إلى System Tray ولا يوقف الخدمة.
//  * إيقاف الخدمة صريح فقط من Tray أو القائمة.
// ============================================================
import { app, BrowserWindow, Menu, Tray, dialog, shell, nativeImage, clipboard, powerMonitor } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import {
    defaultDataDir, readRuntime, clearRuntime, isPidAlive,
    startServerHost, desktopRoot
} from './server-host.mjs';

const ROOT = desktopRoot;
const dataDir = defaultDataDir();
const logFile = path.join(dataDir, 'desktop.log');
const SERVER_MODE = process.argv.includes('--server');
const WATCHDOG_MODE = process.argv.includes('--watchdog');
const SMOKE = process.argv.includes('--smoke');
const HIDE_ON_CLOSE = process.env.LAMSA_HIDE_ON_CLOSE !== '0';

let host = null;
let mainWindow = null;
let pairWindow = null;
let tray = null;
let quitting = false;
let stopping = false;
let watchdog = null;
let restarting = false;
let watchdogChild = null;
let watchdogTimer = null;
let watchdogFailures = 0;
let watchdogStopping = false;

if (SMOKE) app.disableHardwareAcceleration();

function log(...args) {
    const line = `[${new Date().toISOString()}] ${args.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ')}`;
    console.log(line);
    try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.appendFileSync(logFile, line + '\n');
    } catch { /* ignore */ }
}

// شهادة الخدمة محلية ذاتية التوقيع؛ نقبلها loopback فقط، ولا نقبل أي أصل خارجي.
app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
    try {
        const parsed = new URL(url);
        if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1') {
            event.preventDefault();
            callback(true);
            return;
        }
    } catch { /* fallthrough */ }
    callback(false);
});

function localRequest(runtime, pathname, { method = 'GET', body = undefined, headers = {}, timeout = 5000 } = {}) {
    if (!runtime?.loopback) return Promise.reject(new Error('runtime غير متاح'));
    const target = new URL(pathname, runtime.loopback);
    const transport = target.protocol === 'https:' ? https : http;
    const options = {
        method,
        timeout,
        headers: {
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            'x-lamsa-client': 'ops',
            ...headers
        },
        ...(target.protocol === 'https:'
            ? (() => {
                const ca = runtime.caFile && fs.existsSync(runtime.caFile)
                    ? fs.readFileSync(runtime.caFile) : undefined;
                // إن وُجد CA محلي، تحقق منه بدلاً من قبول أي شهادة.
                return { ca, rejectUnauthorized: Boolean(ca) };
            })()
            : {})
    };
    return new Promise((resolve, reject) => {
        const request = transport.request(target, options, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                let parsed = null;
                try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
                resolve({ status: response.statusCode, ok: response.statusCode >= 200 && response.statusCode < 300, body: parsed });
            });
        });
        request.on('timeout', () => request.destroy(new Error('انتهت مهلة الاتصال بخدمة المطعم')));
        request.on('error', reject);
        if (body !== undefined) request.write(typeof body === 'string' ? body : JSON.stringify(body));
        request.end();
    });
}

async function pingServer(runtime, timeout = 1200) {
    if (!runtime || !isPidAlive(runtime.pid)) return false;
    try {
        const result = await localRequest(runtime, '/health', { timeout });
        return result.ok && result.body?.ok !== false;
    } catch {
        return false;
    }
}

function serverArguments() {
    return app.isPackaged ? ['--server'] : [app.getAppPath(), '--server'];
}

function spawnServerProcess() {
    fs.mkdirSync(dataDir, { recursive: true });
    const out = fs.openSync(path.join(dataDir, 'server.log'), 'a');
    const child = spawn(process.execPath, serverArguments(), {
        // في الحزمة يكون ROOT داخل app.asar وليس مجلداً حقيقياً لـcwd.
        cwd: app.isPackaged ? path.dirname(app.getAppPath()) : ROOT,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', out, out],
        env: { ...process.env, LAMSA_DATA_DIR: dataDir }
    });
    child.on('error', error => log('تعذّر إطلاق خدمة المطعم', error?.message || String(error)));
    child.unref();
    try { fs.closeSync(out); } catch { /* ignore */ }
    log(`أُطلقت خدمة المطعم الخلفية pid=${child.pid}`);
    return child.pid;
}

async function ensureServer() {
    let runtime = readRuntime(dataDir);
    if (runtime && await pingServer(runtime, 2500)) {
        log(`اتصال بخدمة مطعم قائمة على ${runtime.loopback}`);
        return runtime;
    }
    if (runtime && !isPidAlive(runtime.pid)) {
        clearRuntime(dataDir);
        runtime = null;
    }
    // إن كان ملف runtime موجوداً لكن الخدمة لم تجب بعد، انتظر قبل إطلاق نسخة ثانية.
    if (runtime && isPidAlive(runtime.pid)) {
        for (let attempt = 0; attempt < 20; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 500));
            if (await pingServer(runtime, 1200)) return runtime;
        }
    }
    spawnServerProcess();
    for (let attempt = 0; attempt < 60; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 500));
        const next = readRuntime(dataDir);
        if (next && await pingServer(next, 1200)) return next;
    }
    throw new Error('لم تبدأ خدمة المطعم الخلفية. راجع server.log ثم أعد المحاولة.');
}

async function ensureLicense(runtime, tenantId) {
    const health = await localRequest(runtime, '/health');
    if (health.body?.provisioned) return;
    if (SMOKE) {
        const raw = process.env.LAMSA_SMOKE_CONFIG
            || (process.env.LAMSA_SMOKE_CONFIG_FILE ? fs.readFileSync(process.env.LAMSA_SMOKE_CONFIG_FILE, 'utf8') : null);
        if (!raw) throw new Error('SMOKE_CONFIG_MISSING: وضع الاختبار يتطلب LAMSA_SMOKE_CONFIG موقّعاً');
        const config = JSON.parse(raw);
        if (config.tenantId !== tenantId) throw new Error('إعداد الاختبار يخص مطعماً آخر');
        await postConfig(runtime, config);
        return;
    }
    const localFile = process.env.LAMSA_TENANT_CONFIG_FILE || path.join(dataDir, 'tenant-config.json');
    if (fs.existsSync(localFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(localFile, 'utf8'));
            const config = parsed.config && parsed.config.tenantId ? parsed.config : parsed;
            if (config.tenantId !== tenantId) throw new Error('ملف الترخيص يخص مطعماً آخر');
            await postConfig(runtime, config);
            return;
        } catch (error) {
            log('تعذّر استخدام ملف الترخيص المحفوظ', error?.message || String(error));
            // نكمل إلى نافذة الاستيراد بدلاً من منع فتح التطبيق.
        }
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
    await postConfig(runtime, config);
}

async function postConfig(runtime, config) {
    const response = await localRequest(runtime, '/api/platform/config', {
        method: 'POST',
        body: { config },
        timeout: 8000
    });
    if (!response.ok || !response.body?.ok) {
        throw new Error(response.body?.message || response.body?.error || 'تعذّر تطبيق إعداد الترخيص');
    }
    return response.body;
}

async function stopService(runtime) {
    if (!runtime) return false;
    if (!isPidAlive(runtime.pid)) {
        clearRuntime(dataDir);
        return true;
    }
    // إيقاف لطيف: الخدمة تغلق SQLite ثم تخرج. القتل احتياط أخير فقط.
    if (runtime.shutdownToken) {
        try {
            await localRequest(runtime, '/api/local/shutdown', {
                method: 'POST',
                body: {},
                headers: { 'x-lamsa-shutdown': runtime.shutdownToken },
                timeout: 3000
            });
        } catch { /* fallback below */ }
        for (let attempt = 0; attempt < 40; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 250));
            if (!isPidAlive(runtime.pid)) {
                clearRuntime(dataDir);
                return true;
            }
        }
    }
    try { process.kill(runtime.pid, 'SIGTERM'); } catch { /* ignore */ }
    for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 250));
        if (!isPidAlive(runtime.pid)) {
            clearRuntime(dataDir);
            return true;
        }
    }
    try { process.kill(runtime.pid, 'SIGKILL'); } catch { /* ignore */ }
    clearRuntime(dataDir);
    return true;
}

function createWindow(runtime) {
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
        if (!url.startsWith(`${runtime.loopback}/`)) {
            event.preventDefault();
            if (/^https?:/i.test(url)) shell.openExternal(url);
        }
    });
    mainWindow.on('close', event => {
        if (!quitting && HIDE_ON_CLOSE) {
            event.preventDefault();
            mainWindow.hide();
        }
    });
    mainWindow.on('closed', () => { mainWindow = null; });
    mainWindow.loadURL(`${runtime.loopback}/ops/?desktop=1`);
    return mainWindow;
}

function showWindow() {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function trayImage() {
    const ico = path.join(ROOT, 'ops', 'icons', 'icon.ico');
    const png = path.join(ROOT, 'ops', 'icons', 'icon-512.png');
    return nativeImage.createFromPath(process.platform === 'win32' && fs.existsSync(ico) ? ico : png);
}

async function showPairing(runtime) {
    try {
        runtime = readRuntime(dataDir) || runtime;
        const response = await localRequest(runtime, '/api/local/pair', {
            method: 'POST',
            body: {},
            headers: { 'x-lamsa-admin': runtime.shutdownToken || '' },
            timeout: 5000
        });
        if (!response.ok || !response.body?.code) {
            throw new Error(response.body?.message || response.body?.error || 'تعذّر توليد رمز الإقران');
        }
        const base = runtime.primaryLan || runtime.loopback;
        const code = response.body.code;
        const caFingerprint = String(response.body.caFingerprint || '').replace(/:/g, '').toLowerCase();
        const caKeyFingerprint = String(response.body.caKeyFingerprint || '').replace(/:/g, '').toLowerCase();
        if (!caFingerprint || !caKeyFingerprint) throw new Error('الخدمة لم تُرجع بصمة CA/مفتاح الهوية — لا يمكن إقران آمن');
        const pairPage = `${base}/ops/pair.html?code=${encodeURIComponent(code)}&fp=${encodeURIComponent(caFingerprint)}&kp=${encodeURIComponent(caKeyFingerprint)}`;
        try { clipboard.writeText(`${pairPage}\n${code}`); } catch { /* ignore */ }
        const source = `${runtime.loopback}/ops/pair-code.html?code=${encodeURIComponent(code)}&service=${encodeURIComponent(base)}&fp=${encodeURIComponent(caFingerprint)}&kp=${encodeURIComponent(caKeyFingerprint)}`;
        if (pairWindow && !pairWindow.isDestroyed()) pairWindow.close();
        pairWindow = new BrowserWindow({
            width: 480,
            height: 700,
            minWidth: 380,
            minHeight: 560,
            title: 'إقران جهاز جديد',
            parent: mainWindow || undefined,
            backgroundColor: '#f4f8f6',
            autoHideMenuBar: true,
            show: false,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
        });
        pairWindow.once('ready-to-show', () => pairWindow.show());
        pairWindow.on('closed', () => { pairWindow = null; });
        pairWindow.webContents.setWindowOpenHandler(({ url }) => {
            if (/^https?:/i.test(url)) shell.openExternal(url);
            return { action: 'deny' };
        });
        pairWindow.loadURL(source);
    } catch (error) {
        dialog.showErrorBox('تعذّر إقران جهاز', String(error?.message || error));
    }
}

async function installLocalCa(runtime) {
    const caFile = runtime?.caFile;
    if (!caFile || !fs.existsSync(caFile)) {
        dialog.showErrorBox('شهادة Lamsa', 'ملف شهادة CA المحلية غير موجود. أعد تشغيل الخدمة لتوليده.');
        return;
    }
    if (process.platform !== 'win32') {
        dialog.showMessageBoxSync({
            type: 'info', title: 'شهادة Lamsa',
            message: 'ثبّت شهادة CA في مخزن الثقة على هذا الجهاز.',
            detail: caFile, buttons: ['تم']
        });
        return;
    }
    const result = await new Promise(resolve => {
        const certutil = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'certutil.exe');
        const child = spawn(certutil, ['-addstore', '-f', 'Root', caFile], { windowsHide: true });
        let output = '';
        child.stdout?.on('data', chunk => { output += chunk.toString(); });
        child.stderr?.on('data', chunk => { output += chunk.toString(); });
        child.on('error', error => resolve({ code: -1, output: error.message }));
        child.on('exit', code => resolve({ code, output }));
    });
    if (result.code === 0) {
        dialog.showMessageBoxSync({
            type: 'info', title: 'شهادة Lamsa',
            message: 'تم تثبيت شهادة CA المحلية على هذا الجهاز.',
            detail: 'أعد فتح المتصفح إن كان مفتوحاً. لا تشارك المفتاح الخاص أو الملف ca-key.pem.',
            buttons: ['تم']
        });
        return;
    }
    dialog.showErrorBox(
        'تعذّر تثبيت شهادة CA',
        `شغّل Lamsa Desktop كمسؤول ثم أعد المحاولة.\n${String(result.output || '').slice(-500)}`
    );
}

async function stopServiceExplicit() {
    const runtime = readRuntime(dataDir);
    if (!runtime) {
        dialog.showMessageBoxSync({ type: 'info', title: 'Lamsa', message: 'خدمة المطعم غير قائمة.' });
        return;
    }
    const choice = dialog.showMessageBoxSync({
        type: 'warning',
        title: 'إيقاف خدمة المطعم',
        message: 'سيتوقف اتصال جميع الأجهزة (الكاشير، المطبخ، النادل) حتى إعادة التشغيل.',
        detail: 'بيانات SQLite لن تُحذف. استخدم هذا الخيار فقط عند الصيانة أو نقل الخادم.',
        buttons: ['إيقاف الخدمة', 'تراجع'],
        defaultId: 1,
        cancelId: 1
    });
    if (choice !== 0) return;
    stopping = true;
    await stopService(runtime);
    stopping = false;
    if (mainWindow) mainWindow.destroy();
    quitting = true;
    app.quit();
}

function createTray(runtime) {
    tray = new Tray(trayImage());
    tray.setToolTip('Lamsa Desktop — خدمة المطعم قائمة');
    const menu = Menu.buildFromTemplate([
        { label: 'فتح Lamsa Desktop', click: showWindow },
        { label: 'فتح في المتصفح', click: () => shell.openExternal(`${runtime.loopback}/ops/`) },
        { label: runtime.primaryLan ? `عنوان LAN: ${runtime.primaryLan}` : 'لا يوجد عنوان LAN', enabled: Boolean(runtime.primaryLan), click: () => runtime.primaryLan && shell.openExternal(runtime.primaryLan) },
        { label: 'إقران جهاز جديد…', click: () => { showPairing(runtime); } },
        { label: 'تثبيت شهادة Lamsa CA على هذا الجهاز…', click: () => { installLocalCa(readRuntime(dataDir) || runtime); } },
        { type: 'separator' },
        { label: 'إيقاف خدمة المطعم…', click: () => { stopServiceExplicit(); } },
        { type: 'separator' },
        { label: 'إخفاء النافذة', click: () => mainWindow?.hide() },
        { label: 'خروج من الواجهة (الخدمة تبقى)', click: () => { quitting = true; app.quit(); } }
    ]);
    tray.setContextMenu(menu);
    tray.on('double-click', showWindow);
}

function watchServer(runtime) {
    if (watchdog) clearInterval(watchdog);
    watchdog = setInterval(async () => {
        if (quitting || stopping || restarting) return;
        const current = readRuntime(dataDir);
        if (!current) return;
        if (isPidAlive(current.pid)) return;
        restarting = true;
        try {
            log('توقفت خدمة المطعم فجأة — إعادة تشغيل تلقائية');
            const next = await ensureServer();
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.loadURL(`${next.loopback}/ops/?desktop=1`);
            }
        } catch (error) {
            log('تعذّرت إعادة تشغيل الخدمة', error?.message || String(error));
        } finally {
            restarting = false;
        }
    }, 30000);
    watchdog.unref?.();
}

function buildMenu(runtime) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
            label: 'التطبيق',
            submenu: [
                { label: 'إخفاء النافذة', click: () => mainWindow?.hide() },
                { label: 'إعادة تحميل', accelerator: 'F5', click: () => mainWindow?.reload() },
                { label: 'أدوات المطور', accelerator: 'F12', click: () => mainWindow?.webContents.toggleDevTools() },
                { type: 'separator' },
                { label: 'مجلد البيانات', click: () => shell.openPath(dataDir) },
                { label: 'إيقاف خدمة المطعم…', click: () => { stopServiceExplicit(); } },
                { type: 'separator' },
                { label: 'خروج من الواجهة', click: () => { quitting = true; app.quit(); } }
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

function scheduleWatchdogRestart() {
    if (watchdogStopping) return;
    watchdogFailures += 1;
    if (watchdogFailures > 10) {
        log('تجاوزت خدمة المطعم حد إعادة المحاولة — توقّف المشرف. افتح Lamsa Desktop لفحص السجل.');
        app.exit(1);
        return;
    }
    const delay = Math.min(30000, 2000 * (2 ** (watchdogFailures - 1)));
    log(`إعادة تشغيل خدمة المطعم بعد ${Math.round(delay / 1000)} ثانية (محاولة ${watchdogFailures})`);
    watchdogTimer = setTimeout(() => {
        watchdogTimer = null;
        launchHostChild();
    }, delay);
}

function launchHostChild() {
    if (watchdogStopping) return;
    let out;
    try {
        fs.mkdirSync(dataDir, { recursive: true });
        out = fs.openSync(path.join(dataDir, 'server.log'), 'a');
    } catch (error) {
        log('تعذّر فتح سجل خدمة المطعم', error?.message || String(error));
        scheduleWatchdogRestart();
        return;
    }
    const script = path.join(ROOT, 'desktop', 'server-host.mjs');
    let child;
    try {
        child = spawn(process.execPath, [script], {
            // ROOT داخل app.asar ليس مجلداً حقيقياً؛ cwd يجب أن يكون resources.
            cwd: app.isPackaged ? path.dirname(app.getAppPath()) : ROOT,
            windowsHide: true,
            stdio: ['ignore', out, out],
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LAMSA_DATA_DIR: dataDir }
        });
    } catch (error) {
        try { fs.closeSync(out); } catch { /* ignore */ }
        log('تعذّر إطلاق مشرف خدمة المطعم', error?.message || String(error));
        scheduleWatchdogRestart();
        return;
    }
    watchdogChild = child;
    const startedAt = Date.now();
    log(`بدأ المشرف خدمة المطعم pid=${child.pid}`);
    child.on('error', error => log('خطأ في عملية الخدمة', error?.message || String(error)));
    child.on('exit', (code, signal) => {
        try { fs.closeSync(out); } catch { /* ignore */ }
        if (watchdogChild === child) watchdogChild = null;
        if (watchdogStopping) { app.exit(0); return; }
        if (Date.now() - startedAt > 60000) watchdogFailures = 0;
        if (code === 0) {
            // خروج طبيعي (إيقاف صريح أو نسخة قائمة بالفعل) لا يُعاد تشغيله.
            log('خرجت خدمة المطعم بشكل طبيعي — المشرف يتوقف');
            app.exit(0);
            return;
        }
        log(`توقفت خدمة المطعم فجأة (code=${code}, signal=${signal || '-'})`);
        scheduleWatchdogRestart();
    });
}

function stopWatchdog() {
    if (watchdogStopping) return;
    watchdogStopping = true;
    if (watchdogTimer) clearTimeout(watchdogTimer);
    watchdogTimer = null;
    const child = watchdogChild;
    if (!child) { app.exit(0); return; }
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        app.exit(0);
    }, 5000).unref?.();
}

async function runSmoke(runtime) {
    const health = await localRequest(runtime, '/health');
    if (!health.ok || health.body?.edition !== 'desktop' || health.body?.license !== 'active') {
        throw new Error(`health غير متوقع: ${JSON.stringify(health.body)}`);
    }
    const sessionResponse = await localRequest(runtime, '/api/local/session', { method: 'POST', body: {} });
    if (!sessionResponse.ok || !sessionResponse.body?.token) throw new Error('تعذّر إنشاء جلسة سطح المكتب');
    const session = sessionResponse.body;
    const meResponse = await localRequest(runtime, '/api/me', {
        headers: { authorization: `Bearer ${session.token}`, 'x-device-key': session.deviceKey }
    });
    if (!meResponse.ok || meResponse.body?.entitlements?.writable !== true) throw new Error('جلسة سطح المكتب غير قابلة للكتابة');
    const write = await localRequest(runtime, '/api/v1/categories', {
        method: 'POST',
        headers: { 'x-device-key': session.deviceKey, authorization: `Bearer ${session.token}` },
        body: { name: 'قسم اختبار التثبيت', active: true, idempotencyKey: 'smoke-category-1' }
    });
    if (!write.ok) throw new Error(`تعذّرت الكتابة المحلية في SMOKE (${write.status})`);
    const dbFile = path.join(dataDir, String(health.body.tenantId || ''), 'tenant.db');
    if (!fs.existsSync(dbFile)) throw new Error(`لم تُنشأ قاعدة SQLite: ${dbFile}`);
    const stat = fs.statSync(dbFile);
    if (stat.size <= 0) throw new Error('قاعدة SQLite فارغة');
    log(`SMOKE_DB tenant=${health.body.tenantId} bytes=${stat.size}`);
    log(`SMOKE_OK edition=${health.body.edition} features=${meResponse.body.entitlements.features.length} tenant=${meResponse.body.user?.name || ''}`);
}

async function quitServerMode(code = 0) {
    if (!host || host.alreadyRunning) {
        app.exit(code);
        return;
    }
    try { await host.stop(); } catch (error) { log('تعذّر إغلاق الخدمة بأمان', error?.message || String(error)); }
    host = null;
    app.exit(code);
}

if (WATCHDOG_MODE) {
    app.disableHardwareAcceleration();
    // ملف تعريف منفصل حتى لا يتعارض مع نافذة Lamsa Desktop التي قد تُفتح لاحقاً.
    app.setPath('userData', path.join(dataDir, 'watchdog-profile'));
    app.on('window-all-closed', () => { /* بلا نوافذ — يبقى المشرف */ });
    app.on('before-quit', event => {
        if (watchdogStopping) return;
        event.preventDefault();
        stopWatchdog();
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stopWatchdog());
    app.whenReady().then(() => {
        log(`مشرف خدمة المطعم بدأ (pid=${process.pid}) — يعيد التشغيل عند التوقف غير الطبيعي`);
        launchHostChild();
    }).catch(error => {
        log('فشل تهيئة مشرف الخدمة', error?.stack || String(error));
        app.exit(1);
    });
} else if (SERVER_MODE) {
    app.disableHardwareAcceleration();
    const shutdown = code => {
        if (stopping) return;
        stopping = true;
        quitServerMode(code);
    };
    app.whenReady().then(async () => {
        try {
            host = await startServerHost({ dataDir, log });
            if (host.alreadyRunning) {
                log(`خدمة مطعم قائمة بالفعل pid=${host.pid} — لا تُشغّل نسخة ثانية`);
                app.exit(0);
                return;
            }
            for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(0));
            app.on('before-quit', event => {
                if (stopping) return;
                event.preventDefault();
                shutdown(0);
            });
        } catch (error) {
            log('فشل تشغيل خدمة المطعم', error?.stack || String(error));
            app.exit(1);
        }
    });
} else if (SMOKE) {
    app.whenReady().then(async () => {
        try {
            host = await startServerHost({ dataDir, port: 0, log, smoke: true });
            if (host.alreadyRunning) throw new Error('SMOKE يتطلب عدم وجود خدمة قائمة');
            await ensureLicense(host.runtime, host.tenantId);
            await runSmoke(host.runtime);
            await host.stop();
            host = null;
            app.exit(0);
        } catch (error) {
            log('فشل اختبار سطح المكتب', error?.stack || String(error));
            try { await host?.stop(); } catch { /* ignore */ }
            app.exit(1);
        }
    });
} else {
    if (!app.requestSingleInstanceLock()) {
        app.quit();
    } else {
        app.on('second-instance', showWindow);
        app.whenReady().then(async () => {
            try {
                const runtime = await ensureServer();
                await ensureLicense(runtime, runtime.tenantId);
                createWindow(runtime);
                createTray(runtime);
                buildMenu(runtime);
                watchServer(runtime);
                // بعد النوم/الاستئناف قد تكون الخدمة أو الشبكة تغيّرت؛ نتحقق
                // ونعيد التشغيل إن لزم بدلاً من ترك واجهة ميتة.
                powerMonitor.on('suspend', () => log('النظام دخل في وضع السكون — الخدمة تبقى مستقلة'));
                powerMonitor.on('resume', async () => {
                    if (quitting || stopping || restarting) return;
                    try {
                        const current = readRuntime(dataDir);
                        if (current && await pingServer(current, 4000)) return;
                        restarting = true;
                        log('استؤنف النظام والخدمة لا تستجيب — إعادة تشغيل');
                        const next = await ensureServer();
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.loadURL(`${next.loopback}/ops/?desktop=1`);
                        }
                    } catch (error) {
                        log('تعذّرت الاستعادة بعد الاستئناف', error?.message || String(error));
                    } finally {
                        restarting = false;
                    }
                });
            } catch (error) {
                log('فشل تشغيل الواجهة', error?.stack || String(error));
                dialog.showErrorBox('تعذّر تشغيل Lamsa Desktop', String(error?.message || error));
                quitting = true;
                app.quit();
            }
        }).catch(error => {
            log('فشل التهيئة', error?.stack || String(error));
            app.quit();
        });

        // إغلاق النافذة لا ينهي التطبيق ولا الخدمة؛ الخروج عبر Tray صريح.
        app.on('window-all-closed', () => { /* keep tray/server */ });
        app.on('activate', () => {
            if (!mainWindow) return;
            showWindow();
        });
        app.on('before-quit', () => {
            quitting = true;
            if (watchdog) clearInterval(watchdog);
        });
    }
}
