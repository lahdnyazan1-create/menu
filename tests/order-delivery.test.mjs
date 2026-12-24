import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { bootTenant } from './support/tenant-fixture.mjs';
import {
    createOrderDeliveryService, verifyDeliveryRequest,
    deliverySignature, orderSignature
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

async function fakeCloud({ orders = null, tamperSignature = false } = {}) {
    const pending = orders || new Map();
    const acked = [];
    let listCalls = 0;
    const service = createOrderDeliveryService({
        secret: SECRET,
        repo: {
            async listPending({ limit }) { listCalls += 1; return [...pending.values()].slice(0, limit); },
            async ackOrders({ ids }) {
                for (const id of ids) { pending.delete(id); acked.push(id); }
                return ids;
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
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
    });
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
        assert.equal(result.ok, true);
        assert.equal(result.stored, 0);
        assert.equal(result.rejected.length, 1);
        assert.equal(result.rejected[0].error, 'BAD_ORDER_SIGNATURE');
        assert.equal(cloud.acked.length, 0);
        const inbox = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(inbox.body.rows.length, 0);
    } finally {
        await t.stop();
        cloud.server.close();
        if (previous.url === undefined) delete process.env.LAMSA_DELIVERY_URL; else process.env.LAMSA_DELIVERY_URL = previous.url;
        if (previous.secret === undefined) delete process.env.LAMSA_DELIVERY_SECRET; else process.env.LAMSA_DELIVERY_SECRET = previous.secret;
    }
});
