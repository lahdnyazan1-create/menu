import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';
import { hashPassword } from '../platform-service/auth.mjs';
import { resolveRolePermissions } from '../js/platform/roles.js';

const token = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test('service: إعداد صالة، فتح طاولة، وحجز عبر API مع idempotency', async () => {
    const t = await bootTenant();
    try {
        const empty = await t.call('GET', '/api/v1/tables');
        assert.equal(empty.status, 200, JSON.stringify(empty.body));
        assert.equal(empty.body.zones.length, 0);

        const branch = await t.call('POST', '/api/v1/branches', {
            idempotencyKey: token('branch'), id: 'main', name: 'الفرع الرئيسي', code: 'MAIN'
        });
        assert.equal(branch.status, 200, JSON.stringify(branch.body));

        const zone = await t.call('POST', '/api/v1/tables/actions', {
            action: 'zone.save', idempotencyKey: token('zone'), name: 'الصالة', branchId: 'main'
        });
        assert.equal(zone.status, 200, JSON.stringify(zone.body));
        const zoneId = zone.body.zone.id;

        const table = await t.call('POST', '/api/v1/tables/actions', {
            action: 'table.save', idempotencyKey: token('table'), branchId: 'main', zoneId,
            number: '01', capacity: 4
        });
        assert.equal(table.status, 200, JSON.stringify(table.body));
        const tableId = table.body.table.id;

        const sessionKey = token('session');
        const session = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.open', idempotencyKey: sessionKey, tableId, guestCount: 2
        });
        assert.equal(session.status, 200, JSON.stringify(session.body));
        const sessionId = session.body.session.id;
        assert.equal(session.body.session.status, 'open');

        const snapshot = await t.call('GET', '/api/v1/tables?branchId=main');
        assert.equal(snapshot.status, 200);
        assert.equal(snapshot.body.floor.tables.find(row => row.id === tableId).status, 'occupied');
        assert.ok(snapshot.body.sessions.find(row => row.id === sessionId));

        const replay = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.open', idempotencyKey: sessionKey, tableId, guestCount: 2
        });
        assert.equal(replay.status, 200, JSON.stringify(replay.body));
        assert.equal(replay.body.duplicate, true);
        assert.equal(replay.body.result.session.id, sessionId);

        const conflict = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.open', idempotencyKey: token('session'), tableId, guestCount: 2
        });
        assert.equal(conflict.status, 422, 'فتح نفس الطاولة بمفتاح جديد يجب أن يُرفض');
        assert.match(conflict.body.message, /مشغولة/);

        const future = new Date(); future.setDate(future.getDate() + 2);
        const reservation = await t.call('POST', '/api/v1/tables/actions', {
            action: 'reservation.create', idempotencyKey: token('res'),
            tableId, customerName: 'عميل API', date: future.toISOString().slice(0, 10), time: '19:00', partySize: 2
        });
        assert.equal(reservation.status, 200, JSON.stringify(reservation.body));
        assert.equal(reservation.body.reservation.tableId, tableId);
        assert.equal(reservation.body.reservation.status, 'confirmed');

        const board = await t.call('GET', '/api/v1/kitchen');
        assert.equal(board.status, 200);
        assert.ok(board.body.stations.length >= 4);
    } finally {
        await t.stop();
    }
});

test('service: من الطاولة إلى المطبخ إلى فاتورة حقيقية', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/v1/branches', {
            idempotencyKey: token('branch2'), id: 'main', name: 'الفرع الرئيسي', code: 'MAIN'
        });
        const zone = await t.call('POST', '/api/v1/tables/actions', {
            action: 'zone.save', idempotencyKey: token('zone2'), name: 'الصالة', branchId: 'main'
        });
        const table = await t.call('POST', '/api/v1/tables/actions', {
            action: 'table.save', idempotencyKey: token('table2'), branchId: 'main',
            zoneId: zone.body.zone.id, number: '01', capacity: 4
        });
        const category = await t.call('POST', '/api/v1/categories', {
            idempotencyKey: token('cat2'), name: 'مأكولات'
        });
        const product = await t.call('POST', '/api/v1/products', {
            idempotencyKey: token('prd2'), name: 'شاورما', cat: category.body.category.id, prices: { 'عادي': 20 }
        });
        assert.equal(product.status, 200, JSON.stringify(product.body));
        const tableId = table.body.table.id;

        const opened = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.open', idempotencyKey: token('open2'), tableId, guestCount: 2
        });
        assert.equal(opened.status, 200, JSON.stringify(opened.body));
        const sessionId = opened.body.session.id;
        const added = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.add-item', idempotencyKey: token('item2'),
            sessionId, productId: product.body.product.id, qty: 2
        });
        assert.equal(added.status, 200, JSON.stringify(added.body));
        assert.equal(added.body.session.lines[0].qty, 2);

        const direct = await t.call('POST', '/api/v1/sales', {
            idempotencyKey: token('pos-blocked'), branchId: 'main', tableId,
            lines: [{ productId: product.body.product.id, qty: 1 }],
            payments: [{ method: 'cash', amount: 2000 }]
        });
        assert.equal(direct.status, 400, JSON.stringify(direct.body));
        assert.equal(direct.body.error, 'TABLE_HAS_OPEN_SESSION');

        const sent = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.send', idempotencyKey: token('send2'), sessionId
        });
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        const ticketId = sent.body.tickets[0].id;
        assert.equal(sent.body.tickets[0].status, 'new');

        const cooking = await t.call('POST', '/api/v1/tables/actions', {
            action: 'ticket.status', idempotencyKey: token('cook2'), id: ticketId, status: 'preparing'
        });
        assert.equal(cooking.status, 200, JSON.stringify(cooking.body));
        const ready = await t.call('POST', '/api/v1/tables/actions', {
            action: 'ticket.status', idempotencyKey: token('ready2'), id: ticketId, status: 'ready'
        });
        assert.equal(ready.status, 200, JSON.stringify(ready.body));

        const bill = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.bill', idempotencyKey: token('bill2'), sessionId
        });
        assert.equal(bill.status, 200, JSON.stringify(bill.body));
        assert.equal(bill.body.session.status, 'billing');

        const settled = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.settle', idempotencyKey: token('settle2'), sessionId,
            payments: [{ method: 'cash', amount: 100000 }]
        });
        assert.equal(settled.status, 200, JSON.stringify(settled.body));
        assert.match(settled.body.sale.number, /^INV-/);
        assert.equal(settled.body.sale.tableId, tableId);
        assert.equal(settled.body.session.status, 'settled');

        const snapshot = await t.call('GET', '/api/v1/tables?branchId=main');
        assert.equal(snapshot.body.floor.tables.find(row => row.id === tableId).status, 'dirty');
        const stored = snapshot.body.sessions.find(session => session.id === sessionId);
        assert.equal(stored.saleId, settled.body.sale.id);
        assert.equal(stored.status, 'settled');
    } finally {
        await t.stop();
    }
});


test('service: النادل يفتح ويرسل للمطبخ بلا صلاحية إدارة أو تسوية', async () => {
    const t = await bootTenant();
    try {
        await t.call('POST', '/api/v1/branches', { idempotencyKey: token('b3'), id: 'main', name: 'الرئيسي', code: 'MAIN' });
        const zone = await t.call('POST', '/api/v1/tables/actions', {
            action: 'zone.save', idempotencyKey: token('z3'), name: 'الصالة', branchId: 'main'
        });
        const table = await t.call('POST', '/api/v1/tables/actions', {
            action: 'table.save', idempotencyKey: token('t3'), branchId: 'main', zoneId: zone.body.zone.id, number: '07'
        });
        const cat = await t.call('POST', '/api/v1/categories', { idempotencyKey: token('c3'), name: 'مأكولات' });
        const product = await t.call('POST', '/api/v1/products', {
            idempotencyKey: token('p3'), name: 'شاورما', cat: cat.body.category.id, prices: { 'عادي': 20 }
        });
        const h = await hashPassword('waiter-password-123');
        t.service.db().createUser({
            email: 'waiter@example.com', name: 'نادل الاختبار', role: 'waiter',
            permissions: resolveRolePermissions({ role: 'waiter' }), passwordHash: h.hash, salt: h.salt
        });
        const login = await t.login('waiter@example.com', 'waiter-password-123');
        assert.equal(login.status, 200, JSON.stringify(login.body));

        const opened = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.open', idempotencyKey: token('o3'), tableId: table.body.table.id, guestCount: 2
        });
        assert.equal(opened.status, 200, JSON.stringify(opened.body));
        const sessionId = opened.body.session.id;
        const added = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.add-item', idempotencyKey: token('a3'), sessionId, productId: product.body.product.id, qty: 1
        });
        assert.equal(added.status, 200, JSON.stringify(added.body));
        const sent = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.send', idempotencyKey: token('s3'), sessionId
        });
        assert.equal(sent.status, 200, 'النادل يرسل للمطبخ عبر kitchen.view لا kitchen.update');
        assert.equal(sent.body.tickets.length, 1);

        const blocked = await t.call('POST', '/api/v1/tables/actions', {
            action: 'table.save', idempotencyKey: token('ts3'), branchId: 'main', zoneId: zone.body.zone.id, number: '08'
        });
        assert.equal(blocked.status, 403, 'النادل لا يدير الطاولات');
        const settle = await t.call('POST', '/api/v1/tables/actions', {
            action: 'session.settle', idempotencyKey: token('st3'), sessionId,
            payments: [{ method: 'cash', amount: 100000 }]
        });
        assert.equal(settle.status, 403, 'النادل لا يسوّي الفواتير');
    } finally {
        await t.stop();
    }
});
