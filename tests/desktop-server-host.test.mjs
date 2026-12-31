import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import {
    acquireServerLock, serverLockPath, readRuntime, writeRuntime, clearRuntime,
    buildRuntime, defaultDataDir, lanAddresses, ensureTlsMaterial
} from '../desktop/server-host.mjs';

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'lamsa-host-'));
}

test('الخدمة الخلفية: قفل واحد يمنع نسختين على نفس البيانات', () => {
    const dir = tempDir();
    try {
        const first = acquireServerLock(dir);
        assert.equal(first.acquired, true);
        assert.equal(fs.existsSync(serverLockPath(dir)), true);
        const second = acquireServerLock(dir);
        assert.equal(second.acquired, false);
        assert.equal(Number(second.pid), process.pid);
        first.release();
        assert.equal(fs.existsSync(serverLockPath(dir)), false);
        const third = acquireServerLock(dir);
        assert.equal(third.acquired, true);
        third.release();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('الخدمة الخلفية: قفل قديم لعملية ميتة يُستبدل', () => {
    const dir = tempDir();
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(serverLockPath(dir), JSON.stringify({ pid: 99999999, startedAt: new Date(0).toISOString() }));
        const lock = acquireServerLock(dir);
        assert.equal(lock.acquired, true);
        lock.release();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('الخدمة الخلفية: runtime للاكتشاف يُكتب ويُقرأ ويُحذف', () => {
    const dir = tempDir();
    try {
        const runtime = buildRuntime({
            tenantId: 'demo-restaurant', pid: process.pid, port: 8787,
            protocol: 'https', secure: true, dataDir: dir,
            addresses: ['192.168.1.20']
        });
        writeRuntime(dir, { ...runtime, caFile: '/tmp/ca.pem', shutdownToken: 'x' });
        const read = readRuntime(dir);
        assert.equal(read.loopback, 'https://127.0.0.1:8787');
        assert.deepEqual(read.lan, ['https://192.168.1.20:8787']);
        assert.equal(read.primaryLan, 'https://192.168.1.20:8787');
        assert.equal(read.caUrl, 'https://127.0.0.1:8787/lamsa-ca.pem');
        assert.equal(read.lanCaUrl, 'https://192.168.1.20:8787/lamsa-ca.pem');
        assert.equal(read.tenantId, 'demo-restaurant');
        assert.equal(clearRuntime(dir, { pid: process.pid + 1 }), false, 'لا يُحذف runtime عملية أخرى');
        assert.equal(clearRuntime(dir, { pid: process.pid }), true);
        assert.equal(readRuntime(dir), null);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('الخدمة الخلفية: عناوين LAN تُستبعد الافتراضية والمنتهية بـ169.254', () => {
    const addresses = lanAddresses();
    assert.ok(Array.isArray(addresses));
    for (const address of addresses) {
        assert.equal(address.startsWith('169.254.'), false);
    }
});

test('الخدمة الخلفية: مجلد البيانات الافتراضي تحت LOCALAPPDATA', () => {
    const dir = defaultDataDir({ LOCALAPPDATA: path.join(path.sep, 'Users', 'Owner', 'AppData', 'Local') });
    assert.match(dir, /Lamsa Desktop/);
    assert.match(dir, /data$/);
});

test('الخدمة الخلفية: شهادة TLS محلية من CA خاصة بلا OpenSSL خارجي', () => {
    const dir = tempDir();
    try {
        const material = ensureTlsMaterial({ dataDir: dir, autoGenerate: true });
        assert.equal(material.generated, true);
        assert.ok(material.caFile && fs.existsSync(material.caFile));
        const ca = new X509Certificate(fs.readFileSync(material.caFile));
        const server = new X509Certificate(fs.readFileSync(material.certFile));
        assert.equal(server.verify(ca.publicKey), true, 'شهادة الخادم موقّعة من CA المحلية');
        assert.equal(server.ca, false);
        assert.match(server.subjectAltName || '', /DNS:localhost/);
        assert.equal(ca.ca, true);
        assert.match(fs.readFileSync(material.keyFile, 'utf8'), /PRIVATE KEY/);
        const again = ensureTlsMaterial({ dataDir: dir, autoGenerate: false });
        assert.equal(again.generated, false);
        assert.equal(fs.readFileSync(again.certFile, 'utf8'), fs.readFileSync(material.certFile, 'utf8'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('الخدمة الخلفية: تجديد شهادة الخادم يحافظ على CA ويثبت العنوان الجديد', () => {
    const dir = tempDir();
    try {
        const first = ensureTlsMaterial({ dataDir: dir, hosts: ['alpha.local'] });
        const caBefore = fs.readFileSync(first.caFile, 'utf8');
        const second = ensureTlsMaterial({ dataDir: dir, hosts: ['beta.local'], autoGenerate: false });
        assert.equal(second.renewed, true);
        assert.equal(fs.readFileSync(second.caFile, 'utf8'), caBefore, 'CA نفسها تبقى مرجع الثقة');
        const ca = new X509Certificate(caBefore);
        const server = new X509Certificate(fs.readFileSync(second.certFile));
        assert.equal(server.verify(ca.publicKey), true);
        assert.match(server.subjectAltName || '', /DNS:beta\.local/);
        assert.doesNotMatch(server.subjectAltName || '', /DNS:alpha\.local/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
