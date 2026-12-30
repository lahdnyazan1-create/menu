import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';
import { orderSignature, ORDER_SIGNATURE_VERSION } from '../functions/order-delivery-core.js';

const DELIVERY_SECRET = 'inbox-delivery-secret-0123456789';
process.env.LAMSA_DELIVERY_SECRET = DELIVERY_SECRET;

const order = (id = 'cloud-order-1') => ({
    id,
    customerName: 'سامي',
    location: 'رام الله',
    items: [{ productId: 'p1', qty: 2 }],
    total: 2000,
    createdAt: new Date().toISOString()
});

function signed(t, orderObject, { tamper = false } = {}) {
    const tenantId = t.service.db().tenantId;
    const cloudId = orderObject.id;
    const signedAt = new Date().toISOString();
    const signature = orderSignature(tenantId, cloudId, orderObject, DELIVERY_SECRET, {
        timestamp: signedAt, version: ORDER_SIGNATURE_VERSION
    });
    return {
        tenantId, cloudId, order: orderObject,
        signature: tamper ? 'sha256=00' : signature,
        signedAt, signatureVersion: ORDER_SIGNATURE_VERSION
    };
}

test('order inbox v1: استقبال idempotent وقائمة وACK بعد التثبيت', async () => {
    const t = await bootTenant();
    try {
        const first = await t.call('POST', '/api/v1/orders/inbox', signed(t, order()));
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.equal(first.body.duplicate, false);
        assert.equal(first.body.order.status, 'pending');
        assert.match(first.body.order.id, /^ord_/);

        const replay = await t.call('POST', '/api/v1/orders/inbox', signed(t, order()));
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.order.id, first.body.order.id);

        const list = await t.call('GET', '/api/v1/orders/inbox?limit=10');
        assert.equal(list.body.total, 1);
        assert.equal(list.body.rows[0].order.customerName, 'سامي');
        assert.equal(list.body.rows[0].status, 'pending');

        const ack = await t.call('POST', `/api/v1/orders/inbox/${first.body.order.id}/ack`, {});
        assert.equal(ack.status, 200);
        assert.equal(ack.body.order.status, 'acked');
        const again = await t.call('POST', `/api/v1/orders/inbox/${first.body.order.id}/ack`, {});
        assert.equal(again.body.duplicate, true);

        assert.equal((await t.call('GET', '/api/v1/orders/inbox')).body.total, 0, 'المؤكد خارج pending');
        assert.equal((await t.call('GET', '/api/v1/orders/inbox?status=acked')).body.total, 1);
        assert.equal((await t.call('GET', '/api/v1/orders/inbox?status=all')).body.total, 1);
    } finally { await t.stop(); }
});

test('order inbox v1: التوقيع إلزامي ويرفض التلاعب والانتهاء', async () => {
    const t = await bootTenant();
    try {
        const orderObject = order('unsigned-order');
        assert.equal((await t.call('POST', '/api/v1/orders/inbox', { order: orderObject })).status, 403);
        const bad = await t.call('POST', '/api/v1/orders/inbox', signed(t, orderObject, { tamper: true }));
        assert.equal(bad.status, 403);
        assert.equal(bad.body.error, 'BAD_ORDER_SIGNATURE');
        const tampered = signed(t, orderObject);
        tampered.order = { ...orderObject, total: 999999 };
        const tamperedResult = await t.call('POST', '/api/v1/orders/inbox', tampered);
        assert.equal(tamperedResult.status, 403);
        assert.equal(tamperedResult.body.error, 'BAD_ORDER_SIGNATURE');
        const expired = signed(t, orderObject);
        expired.signedAt = new Date(Date.now() - 3600000).toISOString();
        const expiredResult = await t.call('POST', '/api/v1/orders/inbox', expired);
        assert.equal(expiredResult.status, 403);
        assert.equal(expiredResult.body.error, 'EXPIRED_ORDER_SIGNATURE');
        const list = await t.call('GET', '/api/v1/orders/inbox?status=all');
        assert.equal(list.body.total, 0, 'لا كتابة قبل التحقق');
    } finally { await t.stop(); }
});

test('order inbox v1: رفض المعرّف الناقص والحدود والحالة غير المعروفة', async () => {
    const t = await bootTenant();
    try {
        assert.equal((await t.call('POST', '/api/v1/orders/inbox', { customerName: 'x' })).status, 400);
        assert.equal((await t.call('GET', '/api/v1/orders/inbox?limit=0')).status, 400);
        assert.equal((await t.call('GET', '/api/v1/orders/inbox?limit=101')).status, 400);
        assert.equal((await t.call('GET', '/api/v1/orders/inbox?status=bad')).status, 400);
        assert.equal((await t.call('POST', '/api/v1/orders/inbox/ghost/ack', {})).status, 404);
    } finally { await t.stop(); }
});

test('order inbox v1: صفحات وترتيب الأحدث أولاً', async () => {
    const t = await bootTenant();
    try {
        for (let index = 0; index < 5; index += 1) {
            const received = await t.call('POST', '/api/v1/orders/inbox', signed(t, order(`cloud-order-${index}`)));
            assert.equal(received.status, 200);
            await new Promise(resolve => setTimeout(resolve, 3));
        }
        const first = await t.call('GET', '/api/v1/orders/inbox?limit=2');
        assert.equal(first.body.rows.length, 2);
        assert.equal(first.body.hasMore, true);
        assert.equal(first.body.nextCursor, 2);
        const second = await t.call('GET', `/api/v1/orders/inbox?limit=2&cursor=${first.body.nextCursor}`);
        assert.equal(second.body.rows.length, 2);
        const page = [...first.body.rows, ...second.body.rows];
        assert.equal(new Set(page.map(row => row.id)).size, 4);
        assert.equal(first.body.rows[0].cloudId, 'cloud-order-4', 'الأحدث أولاً');
    } finally { await t.stop(); }
});

test('order inbox v1: صلاحيات الكاشير والمدير', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/users', { name: 'كاشير', email: 'cashier-inbox@example.com', role: 'cashier', password: 'cashier-pass-1234' });
        assert.ok([200, 201].includes(created.status));
        const login = await t.rawCall('POST', '/api/auth/login', { email: 'cashier-inbox@example.com', password: 'cashier-pass-1234' });
        t.setToken(login.body.token);
        assert.equal((await t.call('POST', '/api/v1/orders/inbox', signed(t, order('cashier-order')))).status, 200);
        assert.equal((await t.call('GET', '/api/v1/orders/inbox')).status, 200);

        await t.login();
        const viewer = await t.call('POST', '/api/users', { name: 'محاسب', email: 'accountant-inbox@example.com', role: 'accountant', password: 'accountant-pass-1234' });
        assert.ok([200, 201].includes(viewer.status));
        const accountant = await t.rawCall('POST', '/api/auth/login', { email: 'accountant-inbox@example.com', password: 'accountant-pass-1234' });
        t.setToken(accountant.body.token);
        assert.equal((await t.call('POST', '/api/v1/orders/inbox', signed(t, order('accountant-order')))).status, 403);
    } finally { await t.stop(); }
});

test('order inbox v1: فرع الطلب غير المعروف لا يُوجّه إلى فرع افتراضي', async () => {
    const t = await bootTenant();
    try {
        const branch = await t.call('POST', '/api/v1/branches', { name: 'فرع', idempotencyKey: 'inbox-branch-key' });
        assert.ok([200, 201].includes(branch.status), JSON.stringify(branch.body));
        const branchId = branch.body.branch.id;
        const unknown = await t.call('POST', '/api/v1/orders/inbox', signed(t, { ...order('unknown-branch'), branchId: 'ghost-branch' }));
        assert.equal(unknown.status, 200, JSON.stringify(unknown.body));
        const rejected = await t.call('POST', `/api/v1/orders/inbox/${unknown.body.order.id}/ack`, {});
        assert.equal(rejected.status, 422);
        assert.equal(rejected.body.error, 'UNKNOWN_BRANCH');
        const pending = await t.call('GET', '/api/v1/orders/inbox');
        assert.equal(pending.body.total, 1, 'الطلب ما زال معلّقاً');
        assert.equal(t.service.db().state({ since: 0 }).docs.filter(doc => doc.store === 'kitchenTickets').length, 0);

        const valid = await t.call('POST', '/api/v1/orders/inbox', signed(t, { ...order('valid-branch'), branchId }));
        assert.equal(valid.status, 200);
        const acked = await t.call('POST', `/api/v1/orders/inbox/${valid.body.order.id}/ack`, {});
        assert.equal(acked.status, 200, JSON.stringify(acked.body));
        assert.equal(acked.body.kitchenTicketIds.length, 1);
        const tickets = t.service.db().state({ since: 0 }).docs.filter(doc => doc.store === 'kitchenTickets').map(doc => doc.data);
        assert.equal(tickets[0].branchId, branchId);
    } finally { await t.stop(); }
});
