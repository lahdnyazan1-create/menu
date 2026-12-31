import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { startServerHost, readRuntime } from '../desktop/server-host.mjs';

function getJson(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const request = https.get(url, { rejectUnauthorized: false, timeout: 5000, headers }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                resolve({ status: response.statusCode, body: raw ? JSON.parse(raw) : null });
            });
        });
        request.on('timeout', () => request.destroy(new Error('timeout')));
        request.on('error', reject);
    });
}

test('الخادم الخلفي: يبدأ مستقلاً ويُنتج runtime ويُمنع التكرار', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lamsa-bg-'));
    let host = null;
    try {
        host = await startServerHost({ dataDir: dir, port: 0, log: () => {} });
        assert.equal(host.alreadyRunning, false);
        assert.ok(host.runtime.loopback.startsWith('https://127.0.0.1:'));
        assert.equal(host.runtime.secure, true);
        assert.ok(host.runtime.port > 0);
        assert.equal(host.runtime.tenantId, host.tenantId);
        assert.ok(fs.existsSync(path.join(dir, 'server.lock')));
        assert.ok(fs.existsSync(path.join(dir, 'runtime.json')));
        assert.ok(fs.existsSync(path.join(dir, 'tls', 'ca-cert.pem')));

        const trusted = await new Promise((resolve, reject) => {
            https.get(`${host.runtime.loopback}/health`, {
                ca: fs.readFileSync(path.join(dir, 'tls', 'ca-cert.pem')),
                servername: '127.0.0.1',
                timeout: 5000
            }, response => {
                response.resume();
                response.on('end', () => resolve(response.statusCode));
            }).on('error', reject);
        });
        assert.equal(trusted, 200, 'شهادة الخادم صالحة ومطابقة للـCA المحلية');

        const health = await getJson(`${host.runtime.loopback}/health`);
        assert.equal(health.status, 200);
        const lanHealth = await getJson(`${host.runtime.loopback}/health`, { host: '192.168.1.20:8787' });
        assert.equal(lanHealth.status, 200, 'عنوان IP في Host مقبول لأجهزة LAN');
        assert.equal(health.body.ok, true);
        assert.equal(health.body.edition, 'desktop');
        assert.equal(health.body.provisioned, false, 'الخدمة تبدأ قبل استيراد الترخيص');

        for (const asset of ['/ops/pair.html', '/js/ops/pair.js', '/shared/qrcode-lite.js']) {
            const status = await new Promise((resolve, reject) => {
                https.get(`${host.runtime.loopback}${asset}`, { rejectUnauthorized: false }, response => {
                    response.resume();
                    response.on('end', () => resolve(response.statusCode));
                }).on('error', reject);
            });
            assert.equal(status, 200, `الأصل ${asset} يُخدم من الخدمة`);
        }

        // إثبات ملكية CA: خادم مزيّف لا يستطيع توقيع التحدي.
        const challenge = 'a1b2c3d4e5f60718293a4b5c';
        const identity = await new Promise((resolve, reject) => {
            const request = https.request(`${host.runtime.loopback}/api/local/identity`, {
                method: 'POST', rejectUnauthorized: false,
                headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' }
            }, response => {
                let raw = '';
                response.on('data', chunk => { raw += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(raw || '{}') }));
            });
            request.on('error', reject);
            request.write(JSON.stringify({ challenge }));
            request.end();
        });
        assert.equal(identity.status, 200);
        assert.equal(identity.body.challenge, challenge);
        assert.equal(identity.body.caFingerprint, host.runtime.caFingerprint);
        const publicKey = crypto.createPublicKey({ key: Buffer.from(identity.body.caPublicKey, 'base64'), format: 'der', type: 'spki' });
        assert.equal(crypto.verify('sha256', Buffer.from(challenge), publicKey, Buffer.from(identity.body.signature, 'base64')), true);

        const ca = await new Promise((resolve, reject) => {
            https.get(`${host.runtime.loopback}/lamsa-ca.pem`, { rejectUnauthorized: false }, response => {
                const chunks = [];
                response.on('data', chunk => chunks.push(chunk));
                response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
            }).on('error', reject);
        });
        assert.equal(ca.status, 200);
        assert.match(ca.body, /BEGIN CERTIFICATE/);

        const second = await startServerHost({ dataDir: dir, port: 0, autoGenerateTls: false, log: () => {} });
        assert.equal(second.alreadyRunning, true);
        assert.equal(second.pid, process.pid);

        await host.stop();
        host = null;
        assert.equal(readRuntime(dir), null, 'runtime يُحذف عند الإيقاف الصريح');
        assert.equal(fs.existsSync(path.join(dir, 'server.lock')), false);
    } finally {
        try { await host?.stop(); } catch { /* ignore */ }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('الخادم الخلفي: عملية مستقلة تُغلق SQLite عبر رمز الإيقاف ثم تخرج', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lamsa-cli-'));
    const child = spawn(process.execPath, ['desktop/server-host.mjs'], {
        cwd: path.resolve('.'),
        env: { ...process.env, LAMSA_DATA_DIR: dir, LAMSA_PORT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    try {
        let runtime = null;
        for (let attempt = 0; attempt < 120 && !runtime; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 100));
            runtime = readRuntime(dir);
        }
        assert.ok(runtime, `لم يبدأ الخادم: ${output.slice(-500)}`);
        assert.ok(runtime.shutdownToken);
        const result = await new Promise((resolve, reject) => {
            const request = https.request(`${runtime.loopback}/api/local/shutdown`, {
                method: 'POST',
                rejectUnauthorized: false,
                headers: {
                    'content-type': 'application/json',
                    'x-lamsa-client': 'ops',
                    'x-lamsa-shutdown': runtime.shutdownToken
                }
            }, res => {
                res.resume();
                res.on('end', () => resolve(res.statusCode));
            });
            request.on('error', reject);
            request.write('{}');
            request.end();
        });
        assert.equal(result, 202);
        const exitCode = await new Promise(resolve => child.once('exit', code => resolve(code)));
        assert.equal(exitCode, 0, output.slice(-800));
        assert.equal(readRuntime(dir), null);
        assert.ok(fs.existsSync(path.join(dir, 'server.lock')) === false);
    } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('الخادم الخلفي: يطبّق الترخيص المحفوظ عند الإقلاع قبل فتح أي واجهة', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lamsa-startup-license-'));
    let host = null;
    try {
        const { generatePlatformKeyPair, signTenantConfig } = await import('../platform-service/config.mjs');
        const { tenantConfig } = await import('./support/tenant-fixture.mjs');
        const keys = generatePlatformKeyPair();
        const tenantId = 'startup-restaurant';
        fs.writeFileSync(path.join(dir, 'tenant-identity.json'), JSON.stringify({ version: 1, tenantId }) + '\n');
        fs.writeFileSync(path.join(dir, 'platform-public.pem'), keys.publicKey);
        fs.writeFileSync(path.join(dir, 'tenant-config.json'), JSON.stringify({
            config: signTenantConfig(tenantConfig({ tenantId }), keys.privateKey)
        }) + '\n');

        host = await startServerHost({ dataDir: dir, port: 0, log: () => {} });
        assert.equal(host.tenantId, tenantId);
        const health = await getJson(`${host.runtime.loopback}/health`);
        assert.equal(health.body.provisioned, true);
        assert.equal(health.body.license, 'active');
        const session = await new Promise((resolve, reject) => {
            const request = https.request(`${host.runtime.loopback}/api/local/session`, {
                method: 'POST', rejectUnauthorized: false,
                headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' }
            }, response => {
                let raw = '';
                response.on('data', chunk => { raw += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(raw || '{}') }));
            });
            request.on('error', reject);
            request.write('{}');
            request.end();
        });
        assert.equal(session.status, 200, JSON.stringify(session.body));
        assert.ok(session.body.token);
        assert.equal(session.body.edition, 'desktop');
        await host.stop();
        host = null;
    } finally {
        try { await host?.stop(); } catch { /* ignore */ }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
