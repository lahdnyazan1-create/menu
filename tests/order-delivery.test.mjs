import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { bootTenant } from './support/tenant-fixture.mjs';
import {
    createOrderDeliveryService, verifyDeliveryRequest,
    deliverySignature, orderSignature, verifyOrderEntry,
    encodeDeliveryCursor, decodeDeliveryCursor, ORDER_SIGNATURE_VERSION
} from '../functions/order-delivery-core.js';

const SECRET = 'delivery-secret-0123456789';
const TENANT = 'test-restaurant';

function sampleOrder(id, item = 'شاورما') {
    return {
        id, customerName: 'أحمد', location: 'طاولة 1', status: 'pending',
        items: [{ productId: 'p1', name: item, qty: 1, price: 25 }],
        total: 25, currency: 'ILS', createdAtIso: new Date().toISOString()
    };
}

async function fakeCloud({ orders = null, tamperSignature = false, tamperPayload = false, partialAck = false } = {}) {
    const pending = orders || new Map();
    const acked = [];
    let listCalls = 0;
    const service = createOrderDeliveryService({
        secret: SECRET,
        repo: {
            async listPending({ cursor, limit }) {
                listCalls += 1;
                const parsed = decodeDeliveryCursor(cursor);
                const rows = [...pending.values()]
                    .sort((a, b) => String(a.createdAtIso).localeCompare(String(b.createdAtIso)) || String(a.cloudId).localeCompare(String(b.cloudId)))
                    .filter(row => !parsed.createdAtIso
                        || String(row.createdAtIso) > String(parsed.createdAtIso)
                        || (String(row.createdAtIso) === String(parsed.createdAtIso) && String(row.cloudId) > String(parsed.id || '')));
                return rows.slice(0, limit);
            },
            async ackOrders({ ids }) {
                const accepted = partialAck ? ids.slice(0, Math.max(0, ids.length - 1)) : ids;
                for (const id of accepted) { pending.delete(id); acked.push(id); }
                return accepted;
            }
        }
    });
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : {};
        const verdict = verifyDeliveryRequest({ body, headers: req.headers, secret: SECRET });
        if (!verdict.ok) { res.writeHead(verdict.status).end(JSON.stringify({ ok: false, error: verdict.error })); return; }
        const result = body.action === 'list'
            ? await service.list({ tenantId: body.tenantId, cursor: body.cursor, limit: body.limit })
            : await service.ack({ tenantId: body.tenantId, ids: body.ids });
        if (body.action === 'list' && tamperSignature) result.orders = result.orders.map(entry => ({ ...entry, signature: 'bad' }));
        if (body.action === 'list' && tamperPayload) result.orders = result.orders.map(entry => ({ ...entry, order: { ...entry.order, total: 9999 } }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
    });
    server.keepAliveTimeout = 1;
    server.headersTimeout = 2;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { server, pending, acked, url: `http://127.0.0.1:${server.address().port}/deliver`, get listCalls() { return listCalls; } };
}

test('order delivery: توقيع الطلب والتوقيع المتبادل', () => {
    const order = sampleOrder('c1');
    const body = { action: 'list', tenantId: TENANT, cursor: null, limit: 20 };
    const timestamp = String(Date.now());
    const headers = { 'x-lamsa-timestamp': timestamp, 'x-lamsa-signature': deliverySignature(body, timestamp, SECRET) };
    assert.equal(verifyDeliveryRequest({ body, headers, secret: SECRET }).ok, true);
    assert.equal(verifyDeliveryRequest({ body, headers: { ...headers, 'x-lamsa-signature': 'sha256=00' }, secret: SECRET }).error, 'BAD_SIGNATURE');
    assert.equal(verifyDeliveryRequest({ body, headers: { ...headers, 'x-lamsa-timestamp': String(Date.now() - 3600000) }, secret: SECRET }).error, 'STALE_OR_INVALID_TIMESTAMP');
    assert.equal(orderSignature(TENANT, 'c1', order, SECRET).length, 64);
    const signedAt = new Date().toISOString();
    const signature = orderSignature(TENANT, 'c1', order, SECRET, { timestamp: signedAt, version: ORDER_SIGNATURE_VERSION });
    const baseEntry = { cloudId: 'c1', tenantId: TENANT, order, signature, signedAt, signatureVersion: ORDER_SIGNATURE_VERSION };
    assert.equal(verifyOrderEntry({ entry: baseEntry, tenantId: TENANT, secret: SECRET }).ok, true);
    assert.equal(verifyOrderEntry({ entry: { ...baseEntry, signature: undefined }, tenantId: TENANT, secret: SECRET }).error, 'MISSING_ORDER_SIGNATURE');
    assert.equal(verifyOrderEntry({ entry: { ...baseEntry, tenantId: 'other' }, tenantId: TENANT, secret: SECRET }).error, 'TENANT_MISMATCH');
    assert.equal(verifyOrderEntry({ entry: { ...baseEntry, order: { ...order, total: 100 } }, tenantId: TENANT, secret: SECRET }).error, 'BAD_ORDER_SIGNATURE');
    assert.equal(verifyOrderEntry({ entry: { ...baseEntry, signatureVersion: 1 }, tenantId: TENANT, secret: SECRET }).error, 'UNSUPPORTED_SIGNATURE_VERSION');
    assert.equal(verifyOrderEntry({ entry: { ...baseEntry, signedAt: new Date(Date.now() - 3600000).toISOString() }, tenantId: TENANT, secret: SECRET }).error, 'EXPIRED_ORDER_SIGNATURE');
});

test('order delivery: المؤشر يحمل الوقت والمعرّف معاً', () => {
    const cursor = encodeDeliveryCursor({ createdAtIso: '2025-01-01T00:00:00.000Z', id: 'o-2' });
    assert.deepEqual(decodeDeliveryCursor(cursor), {
        createdAtIso: '2025-01-01T00:00:00.000Z', id: 'o-2', legacy: false
    });
    assert.equal(decodeDeliveryCursor('2025-01-01T00:00:00.000Z').legacy, true);
});

test('order delivery: التخزين المحلي أولاً ثم ACK، والتكرار لا يضاعف الطلب', async () => {
    const order = sampleOrder('cloud-order-1');
    const cloud = await fakeCloud({ orders: new Map([['cloud-order-1', { cloudId: 'cloud-order-1', order, createdAtIso: order.createdAtIso }]]) });
    const previous = { url: process.env.LAMSA_DELIVERY_URL, secret: process.env.LAMSA_DELIVERY_SECRET };
    process.env.LAMSA_DELIVERY_URL = cloud.url;
    process.env.LAMSA_DELIVERY_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false } });
    try {
        const first = await t.call('POST', '/api/v1/orders/inbox/sync', {});
        assert.equal(first.status, 200);
        assert.equal(first.body.ok, true);
        assert.equal(first.body.stored, 1);
        assert.equal(first.body.acknowledged, 1);
        assert.deepEqual(cloud.acked, ['cloud-order-1']);
        assert.equal(cloud.pending.size, 0, 'ACK بعد التثبيت فقط');

        const inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(inbox.body.rows.length, 1);
        assert.equal(inbox.body.rows[0].cloudId, 'cloud-order-1');

        const second = await t.call('POST', '/api/v1/orders/inbox/sync', {});
        assert.equal(second.status, 200);
        assert.equal(second.body.fetched, 0);
        const again = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(again.body.rows.length, 1, 'لا تكرار محلي');

        const status = await t.call('GET', '/api/v1/orders/inbox/sync/status');
        assert.equal(status.status, 200);
        assert.equal(status.body.configured, true);
        assert.equal(status.body.last.ok, true);
    } finally {
        await t.stop();
        cloud.server.closeAllConnections?.();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_DELIVERY_URL; else process.env.LAMSA_DELIVERY_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_DELIVERY_SECRET; else process.env.LAMSA_DELIVERY_SECRET = previous.secret;
    }
});

test('order delivery: طلب بتوقيع تالف لا يُخزّن ولا يُقرّ', async () => {
    const order = sampleOrder('bad-order');
    const cloud = await fakeCloud({ tamperSignature: true, orders: new Map([['bad-order', { cloudId: 'bad-order', order, createdAtIso: order.createdAtIso }]]) });
    const previous = { url: process.env.LAMSA_DELIVERY_URL, secret: process.env.LAMSA_DELIVERY_SECRET };
    process.env.LAMSA_DELIVERY_URL = cloud.url;
    process.env.LAMSA_DELIVERY_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false } });
    try {
        const worker = t.service.deliveryWorker();
        const result = await worker.runOnce();
        assert.equal(result.ok, false);
        assert.equal(result.error, 'ORDER_REJECTED');
        assert.equal(result.stored, 0);
        assert.equal(result.rejected.length, 1);
        assert.equal(result.rejected[0].error, 'BAD_ORDER_SIGNATURE');
        assert.equal(cloud.acked.length, 0);
        const inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(inbox.body.rows.length, 0);
    } finally {
        await t.stop();
        cloud.server.closeAllConnections?.();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_DELIVERY_URL; else process.env.LAMSA_DELIVERY_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_DELIVERY_SECRET; else process.env.LAMSA_DELIVERY_SECRET = previous.secret;
    }
});


test('order delivery: توقيع إلزامي ورفض تغيير الحمولة والانتهاء', async () => {
    for (const [options, expected] of [
        [{ tamperPayload: true }, 'BAD_ORDER_SIGNATURE']
    ]) {
        const order = sampleOrder('tampered');
        const cloud = await fakeCloud({ ...options, orders: new Map([['tampered', { cloudId: 'tampered', order, createdAtIso: order.createdAtIso }]]) });
        const previous = { url: process.env.LAMSA_DELIVERY_URL, secret: process.env.LAMSA_DELIVERY_SECRET };
        process.env.LAMSA_DELIVERY_URL = cloud.url;
        process.env.LAMSA_DELIVERY_SECRET = SECRET;
        const t = await bootTenant({ serviceOptions: { autoStartDelivery: false } });
        try {
            const result = await t.service.deliveryWorker().runOnce();
            assert.equal(result.ok, false);
            assert.equal(result.rejected[0].error, expected);
            assert.equal(cloud.acked.length, 0);
            const inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
            assert.equal(inbox.body.rows.length, 0);
            const status = await t.call('GET', '/api/v1/orders/inbox/sync/status');
            assert.equal(status.body.cursor, null, 'المؤشر لا يتحرك بعد رفض');
        } finally {
            await t.stop();
            cloud.server.closeAllConnections?.();
        cloud.server.close();
            if (previous.url === undefined) delete process.env.LAMSA_DELIVERY_URL; else process.env.LAMSA_DELIVERY_URL = previous.url;
            if (previous.secret === undefined) delete process.env.LAMSA_DELIVERY_SECRET; else process.env.LAMSA_DELIVERY_SECRET = previous.secret;
        }
    }
});

test('order delivery: فشل ACK يبقي الطلب محلياً ويعيد المحاولة بلا تكرار', async () => {
    const order = sampleOrder('ack-retry');
    const cloud = await fakeCloud({ partialAck: true, orders: new Map([['ack-retry', { cloudId: 'ack-retry', order, createdAtIso: order.createdAtIso }]]) });
    const previous = { url: process.env.LAMSA_DELIVERY_URL, secret: process.env.LAMSA_DELIVERY_SECRET };
    process.env.LAMSA_DELIVERY_URL = cloud.url;
    process.env.LAMSA_DELIVERY_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false } });
    try {
        const worker = t.service.deliveryWorker();
        const first = await worker.runOnce();
        assert.equal(first.ok, false);
        assert.equal(first.error, 'ACK_MISMATCH');
        let inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(inbox.body.rows.length, 1, 'الطلب محفوظ محلياً رغم فشل ACK');
        assert.equal(cloud.pending.size, 1);
        // إصلاح ACK ثم إعادة المحاولة
        const second = await worker.runOnce();
        assert.equal(second.ok, false, 'still partial ack');
        inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(inbox.body.rows.length, 1, 'لا تكرار محلي');
    } finally {
        await t.stop();
        cloud.server.closeAllConnections?.();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_DELIVERY_URL; else process.env.LAMSA_DELIVERY_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_DELIVERY_SECRET; else process.env.LAMSA_DELIVERY_SECRET = previous.secret;
    }
});

test('order delivery: صفحات ذات طابع زمني متطابق بلا فقد أو تكرار', async () => {
    const sameTime = '2026-01-01T00:00:00.000Z';
    const orders = new Map();
    for (let i = 0; i < 26; i += 1) {
        const id = `same-${String(i).padStart(2, '0')}`;
        const order = { ...sampleOrder(id), createdAtIso: sameTime };
        orders.set(id, { cloudId: id, order, createdAtIso: sameTime });
    }
    const cloud = await fakeCloud({ orders });
    const previous = { url: process.env.LAMSA_DELIVERY_URL, secret: process.env.LAMSA_DELIVERY_SECRET };
    process.env.LAMSA_DELIVERY_URL = cloud.url;
    process.env.LAMSA_DELIVERY_SECRET = SECRET;
    const t = await bootTenant({ serviceOptions: { autoStartDelivery: false } });
    try {
        const worker = t.service.deliveryWorker();
        const first = await worker.runOnce();
        assert.equal(first.ok, true);
        assert.equal(first.fetched, 25);
        const second = await worker.runOnce();
        assert.equal(second.ok, true);
        assert.equal(second.fetched, 1);
        const inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(inbox.body.rows.length, 26);
        assert.equal(new Set(inbox.body.rows.map(row => row.cloudId)).size, 26);
        assert.equal(cloud.pending.size, 0);
    } finally {
        await t.stop();
        cloud.server.closeAllConnections?.();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_DELIVERY_URL; else process.env.LAMSA_DELIVERY_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_DELIVERY_SECRET; else process.env.LAMSA_DELIVERY_SECRET = previous.secret;
    }
});
