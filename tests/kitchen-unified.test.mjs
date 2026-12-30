import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bootTenant, DEVICE_KEY } from './support/tenant-fixture.mjs';
import { orderSignature, ORDER_SIGNATURE_VERSION } from '../functions/order-delivery-core.js';
import { openTableSession, addTableItem, sendTableToKitchen, updateTableItem, updateKitchenTicket } from '../js/ops/domain/tables.js';
import { cancelKitchenTicketItem } from '../js/ops/domain/kitchen.js';
import { createEmptyState } from '../js/ops/domain/operations.js';

const DELIVERY_SECRET = 'kitchen-delivery-secret-0123456789';
process.env.LAMSA_DELIVERY_SECRET = DELIVERY_SECRET;

function emptyDining() {
    const state = createEmptyState();
    state.branches = [{ id: 'b1', name: 'فرع' }];
    state.categories = [{ id: 'c1', name: 'ساخن' }];
    state.products = [{ id: 'p1', name: 'شاورما', cat: 'c1', prices: { 'عادي': 20 }, station: 'grill', active: true }];
    state.diningZones = [{ id: 'z1', branchId: 'b1', name: 'صالة', active: true }];
    state.diningTables = [{ id: 't1', branchId: 'b1', zoneId: 'z1', number: '1', name: 'طاولة 1', capacity: 4, status: 'available', active: true }];
    return state;
}

test('محرك المطبخ: إضافة إلى تذكرة الطاولة المفتوحة، ملاحظة معدلة، وإلغاء صنف', () => {
    let result = openTableSession(emptyDining(), { tableId: 't1', guestCount: 2 }, { by: 'waiter' });
    result = addTableItem(result.state, result.session.id, { productId: 'p1', qty: 2 }, { by: 'waiter' });
    result = sendTableToKitchen(result.state, result.session.id, { by: 'waiter' });
    const ticketId = result.tickets[0].id;
    const lineId = result.session.lines[0].lineId;
    assert.equal(result.tickets[0].station, 'grill', 'station الصريح لا يُخمّن');
    result = updateTableItem(result.state, result.session.id, lineId, { qty: 3 }, { by: 'waiter' });
    result = sendTableToKitchen(result.state, result.session.id, { by: 'waiter' });
    assert.equal(result.tickets[0].id, ticketId, 'نفس التذكرة لا تذكرة موازية');
    assert.equal(result.tickets[0].items[0].qty, 3);
    assert.equal(result.tickets[0].printSeq, 2);
    assert.equal(result.tickets[0].lastAppend.items[0].qty, 1, 'الطباعة للفرق فقط');
    result = updateTableItem(result.state, result.session.id, lineId, { note: 'بدون بصل' }, { by: 'waiter' });
    assert.equal(result.state.kitchenTickets[0].items[0].note, 'بدون بصل');
    assert.equal(result.state.kitchenTickets[0].printSeq, 3);
    const cancelled = cancelKitchenTicketItem(result.state, ticketId, { lineId, reason: 'طلب العميل', by: 'kitchen' });
    assert.equal(cancelled.state.kitchenTickets[0].status, 'cancelled');
    assert.equal(cancelled.state.kitchenTickets[0].items[0].cancelled, true);
    assert.throws(() => updateKitchenTicket(cancelled.state, ticketId, { status: 'preparing' }), /غير مسموح/);
});

async function createCatalog(t) {
    const branch = await t.call('POST', '/api/v1/branches', { name: 'الفرع الرئيسي', idempotencyKey: 'b-unified-1' });
    assert.ok([200, 201].includes(branch.status), JSON.stringify(branch.body));
    const category = await t.call('POST', '/api/v1/categories', { name: 'ساخن', idempotencyKey: 'c-unified-1' });
    const product = await t.call('POST', '/api/v1/products', {
        name: 'شاورما', cat: category.body.category.id, prices: { 'عادي': 25 }, station: 'grill',
        active: true, idempotencyKey: 'p-unified-1'
    });
    return { branchId: branch.body.branch.id, productId: product.body.product.id };
}

test('خدمة: بيع POS يثبت تذكرة وطابور طباعة، وإعادة المفتاح لا تضاعف', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-kitchen-'));
    const t = await bootTenant({ dataDir, serviceOptions: { autoStartPrint: false, cleanup: false } });
    try {
        const { branchId, productId } = await createCatalog(t);
        const printer = await t.call('POST', '/api/v1/kitchen/printers', {
            action: 'save', idempotencyKey: 'printer-unified-1',
            printer: {
                id: 'prn-file', name: 'ملف المطبخ', branchId, station: 'grill',
                connectionType: 'file', host: path.join(dataDir, 'ticket.txt'), port: 9100,
                charsPerLine: 42, active: true, isDefault: true
            }
        });
        assert.equal(printer.status, 200, JSON.stringify(printer.body));
        const sale = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'sale-unified-1234', branchId, channel: 'takeaway',
            lines: [{ productId, qty: 2 }], payments: [{ method: 'cash', amount: 5000 }]
        });
        assert.equal(sale.status, 200, JSON.stringify(sale.body));
        assert.equal(sale.body.sale.kitchenTicketIds.length, 1);
        const retry = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'sale-unified-1234', branchId, channel: 'takeaway',
            lines: [{ productId, qty: 2 }], payments: [{ method: 'cash', amount: 5000 }]
        });
        assert.equal(retry.body.duplicate, true);
        const tickets = t.service.db().state({ since: 0 }).docs.filter(doc => doc.store === 'kitchenTickets');
        assert.equal(tickets.length, 1, 'لا تذكرة مكررة');
        assert.equal(tickets[0].data.station, 'grill');
        assert.equal(tickets[0].data.source, 'pos');
        const jobs = await t.call('GET', '/api/v1/kitchen/print-jobs');
        assert.equal(jobs.body.jobs.length, 1);
        assert.equal(jobs.body.jobs[0].status, 'queued');
        const claimed = t.service.printQueue().claimNext();
        assert.equal(claimed.status, 'printing');
        assert.equal(t.service.printQueue().recoverStale(), 1, 'المهمة العالقة تعود للطابور بعد إعادة التشغيل');
        const run = await t.service.printWorker().runOnce();
        assert.equal(run.processed[0].ok, true);
        const printed = await t.call('GET', '/api/v1/kitchen/print-jobs');
        assert.equal(printed.body.jobs[0].status, 'printed');
        const text = readFileSync(path.join(dataDir, 'ticket.txt'), 'utf8');
        assert.match(text, /تذكرة مطبخ/);
        assert.match(text, /شاورما/);
        assert.ok(t.service.eventLog().listAfter({ afterId: 0, prefix: 'kitchen.ticket.' }).events.length >= 1);
        t.service.eventLog().append({
            tenantId: t.service.db().tenantId, type: 'kitchen.ticket.updated',
            branchId: 'other-branch', data: { ticket: { id: 'other' } }
        });
        const scopedEvents = t.service.eventLog().listAfter({ afterId: 0, prefix: 'kitchen.ticket.', branchId });
        assert.ok(scopedEvents.events.length >= 1);
        assert.ok(scopedEvents.events.every(event => event.branchId === branchId), 'لا تتسرب أحداث فرع آخر');
        assert.equal(t.service.printQueue().list({ branchId: 'other-branch' }).length, 0);
        assert.equal(t.service.printQueue().list({ branchId }).length, 1);
    } finally {
        await t.stop();
        rmSync(dataDir, { recursive: true, force: true });
    }
});

test('خدمة: قبول طلب أونلاين ينشئ تذكرة مرة واحدة ويحفظ المعرّف الخارجي', async () => {
    const t = await bootTenant({ serviceOptions: { autoStartPrint: false } });
    try {
        const { branchId, productId } = await createCatalog(t);
        const order = {
            id: 'cloud-kitchen-1', branchId, customerName: 'سامي',
            items: [{ productId, name: 'شاورما', qty: 2, note: 'حار' }],
            total: 5000, createdAt: new Date().toISOString()
        };
        const tenantId = t.service.db().tenantId;
        const signedAt = new Date().toISOString();
        const signature = orderSignature(tenantId, order.id, order, DELIVERY_SECRET, { timestamp: signedAt, version: ORDER_SIGNATURE_VERSION });
        const received = await t.call('POST', '/api/v1/orders/inbox', {
            tenantId, cloudId: order.id, order, signature, signedAt, signatureVersion: ORDER_SIGNATURE_VERSION
        });
        assert.equal(received.status, 200, JSON.stringify(received.body));
        const ack = await t.call('POST', `/api/v1/orders/inbox/${received.body.order.id}/ack`, {});
        assert.equal(ack.status, 200);
        assert.equal(ack.body.kitchenTicketIds.length, 1);
        const again = await t.call('POST', `/api/v1/orders/inbox/${received.body.order.id}/ack`, {});
        assert.equal(again.body.duplicate, true);
        const tickets = t.service.db().state({ since: 0 }).docs
            .filter(doc => doc.store === 'kitchenTickets').map(doc => doc.data);
        assert.equal(tickets.length, 1);
        assert.equal(tickets[0].source, 'online');
        assert.equal(tickets[0].orderId, order.id);
        assert.equal(tickets[0].sourceOrderId, order.id);
        assert.equal(tickets[0].items[0].note, 'حار');
    } finally { await t.stop(); }
});

test('SSE: إعادة الأحداث من Last-Event-ID بعد الانقطاع', async () => {
    const t = await bootTenant({ serviceOptions: { autoStartPrint: false } });
    try {
        const { branchId, productId } = await createCatalog(t);
        await t.call('POST', '/api/v1/sales', {
            idempotencyKey: 'sale-sse-1234', branchId, channel: 'takeaway',
            lines: [{ productId, qty: 1 }], payments: [{ method: 'cash', amount: 2500 }]
        });
        const list = t.service.eventLog().listAfter({ afterId: 0, prefix: 'kitchen.ticket.' });
        assert.ok(list.events.length >= 1);
        const lastId = list.events[0].id;
        const controller = new AbortController();
        const response = await fetch(`${t.base}/api/v1/events?channels=kitchen`, {
            headers: {
                'x-device-key': DEVICE_KEY, 'x-lamsa-client': 'ops',
                authorization: `Bearer ${t.token}`, 'last-event-id': String(lastId)
            },
            signal: controller.signal
        });
        assert.equal(response.status, 200);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline && !text.includes('event: ready')) {
            const { value, done } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
        }
        controller.abort();
        assert.match(text, /event: ready/);
        assert.match(text, new RegExp(`id: ${lastId}`));
        assert.doesNotMatch(text, /event: reset/);
    } finally { await t.stop(); }
});
