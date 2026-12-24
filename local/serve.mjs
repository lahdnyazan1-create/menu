#!/usr/bin/env node
// ============================================================
//  Lamsa Local — سيرفر ملفات محلي (بدون قاعدة بيانات أو حساب)
//  يشغّل /local/ على http://127.0.0.1:5173 ويفتح المتصفح.
//    node local/serve.mjs [--port 5173] [--no-open]
// ============================================================
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const port = Number(getArg('port', '5173'));
const host = '127.0.0.1';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.ico': 'image/x-icon',
    '.map': 'application/json; charset=utf-8'
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(body);
}

const server = http.createServer((req, res) => {
    let pathname = '';
    try { pathname = decodeURIComponent(new URL(req.url, `http://${host}`).pathname); }
    catch { return send(res, 400, 'طلب غير صالح'); }

    if (pathname === '/' || pathname === '/local' || pathname === '/local/') pathname = '/local/index.html';
    if (pathname.endsWith('/')) pathname += 'index.html';

    const file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root + path.sep)) return send(res, 403, 'ممنوع');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'غير موجود');

    res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-cache'
    });
    fs.createReadStream(file).pipe(res);
});

function openBrowser(url) {
    if (args.includes('--no-open')) return;
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

server.listen(port, host, () => {
    const url = `http://${host}:${port}/local/`;
    console.log(`\nLamsa Local — نسخة محلية بالكامل`);
    console.log(`  ${url}`);
    console.log('  البيانات تُحفظ في هذا المتصفح فقط (IndexedDB).');
    console.log('  لا حساب، لا اشتراك، لا إنترنت بعد أول تحميل.\n');
    openBrowser(url);
});

server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
        console.error(`المنفذ ${port} مستخدم. شغّل: node local/serve.mjs --port ${port + 1}`);
    } else {
        console.error(error.message);
    }
    process.exit(1);
});
