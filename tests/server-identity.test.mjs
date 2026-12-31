import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyServerIdentity } from '../js/ops/connect/tenant-context.js';

const fingerprint = 'ab'.repeat(32);
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const keyFingerprint = crypto.createHash('sha256').update(Buffer.from(publicKeyDer, 'base64')).digest('hex');

function identityFetch({ sign = true, caFingerprint = fingerprint, status = 200 } = {}) {
    return async (url, options = {}) => {
        if (options.method !== 'POST') return { ok: true, status: 200, json: async () => ({ caFingerprint }) };
        const { challenge } = JSON.parse(options.body);
        const signature = sign
            ? crypto.sign('sha256', Buffer.from(challenge), privateKey).toString('base64')
            : crypto.sign('sha256', Buffer.from('different'), privateKey).toString('base64');
        return {
            ok: status === 200, status,
            json: async () => ({
                ok: true, tenantId: 'rest-a', caFingerprint, caKeyFingerprint: keyFingerprint,
                algorithm: 'RSASSA-PKCS1-v1_5-SHA256', signature, caPublicKey: publicKeyDer
            })
        };
    };
}

test('هوية الخادم: توقيع CA صالح يثبت هوية الخادم', async () => {
    const result = await verifyServerIdentity({ baseUrl: 'https://192.168.1.20:8787', expectedFingerprint: fingerprint, expectedKey: publicKeyDer, fetchImpl: identityFetch() });
    assert.equal(result.caFingerprint, fingerprint);
    assert.equal(result.tenantId, 'rest-a');
});

test('هوية الخادم: بصمة مختلفة تُرفض قبل قبول التوقيع', async () => {
    await assert.rejects(
        verifyServerIdentity({ baseUrl: 'https://192.168.1.20:8787', expectedFingerprint: fingerprint, expectedKey: publicKeyDer, fetchImpl: identityFetch({ caFingerprint: 'cd'.repeat(32) }) }),
        /بصمة شهادة الخادم لا تطابق/
    );
});

test('هوية الخادم: توقيع غير صالح يُرفض', async () => {
    await assert.rejects(
        verifyServerIdentity({ baseUrl: 'https://192.168.1.20:8787', expectedFingerprint: fingerprint, expectedKey: publicKeyDer, fetchImpl: identityFetch({ sign: false }) }),
        /توقيع هوية الخادم غير صالح/
    );
});

test('هوية الخادم: الجهاز غير المقرون يُرفض على خادم Desktop', async () => {
    await assert.rejects(
        verifyServerIdentity({ baseUrl: 'https://192.168.1.20:8787', expectedFingerprint: '', expectedKey: '', fetchImpl: identityFetch() }),
        /غير مقرون بأمان/
    );
});

test('هوية الخادم: مفتاح مثبت مختلف يُرفض حتى لو صحّ التوقيع', async () => {
    await assert.rejects(
        verifyServerIdentity({
            baseUrl: 'https://192.168.1.20:8787', expectedFingerprint: fingerprint,
            expectedKey: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
            fetchImpl: identityFetch()
        }),
        /مفتاح توقيع الخادم لا يطابق/
    );
});

test('هوية الخادم: خادم شبكي قديم بلا نقطة هوية يبقى متوافقاً', async () => {
    const result = await verifyServerIdentity({
        baseUrl: 'http://192.168.1.30:8787', expectedFingerprint: '',
        fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
    });
    assert.equal(result.legacy, true);
});
