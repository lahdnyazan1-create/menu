import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoState } from '../js/ops/data/seed.js';
import {
    floorSnapshot, openTableSession, addTableItem, updateTableItem, sendTableToKitchen,
    updateKitchenTicket, requestTableBill, settleTableSession, transferTableSession,
    mergeTableSessions, splitTableSession, createReservation, transitionReservation,
    setTableClean, kitchenBoard, saveDiningTable, saveDiningZone, cancelTableSession
} from '../js/ops/domain/tables.js';
import { commitSale } from '../js/ops/domain/operations.js';

function demo() {
    const state = buildDemoState({ days: 3 });
    const table = state.diningTables.find(row => row.branchId === 'br_main' && row.status === 'available');
    return { state, table };
}

function open(state, table, extra = {}) {
    const result = openTableSession(state, { tableId: table.id, guestCount: 2, by: 'tester', ...extra });
    return result;
}

test('الصالة التجريبية: مناطق وطاولات وحجوزات حقيقية', () => {
    const { state } = demo();
    assert.ok(state.diningZones.length >= 5);
    assert.ok(state.diningTables.length >= 20);
    assert.ok(state.reservations.length >= 2);
    const snapshot = floorSnapshot(state, { branchId: 'br_main' });
    assert.equal(snapshot.tables.length, state.diningTables.filter(row => row.branchId === 'br_main').length);
    assert.equal(snapshot.stats.total, snapshot.stats.available + snapshot.stats.occupied + snapshot.stats.reserved + snapshot.stats.dirty + snapshot.stats.blocked);
});

test('فتح طاولة: يمنع جلستين لنفس الطاولة ويحفظ عدد الضيوف', () => {
    const { state, table } = demo();
    const first = open(state, table);
    assert.equal(first.session.status, 'open');
    assert.equal(first.session.guestCount, 2);
    assert.throws(() => open(first.state, table), /مشغولة/);
});

test('إضافة الأصناف: تُسعَّر من الكتالوج لا من الواجهة', () => {
    const { state, table } = demo();
    let result = open(state, table);
    const product = result.state.products.find(row => row.active !== false);
    result = addTableItem(result.state, result.session.id, { productId: product.id, qty: 3 }, { by: 'tester' });
    assert.equal(result.session.lines.length, 1);
    assert.equal(result.session.lines[0].qty, 3);
    assert.ok(result.session.lines[0].unitPrice > 0);
    assert.throws(() => addTableItem(result.state, result.session.id, { productId: 'missing', qty: 1 }), /غير موجود/);
});

test('إرسال المطبخ: ينشئ تذكرة للأصناف غير المرسلة فقط ولا يكررها', () => {
    const { state, table } = demo();
    let result = open(state, table);
    const product = result.state.products.find(row => row.active !== false);
    result = addTableItem(result.state, result.session.id, { productId: product.id, qty: 2 }, { by: 'tester' });
    const sent = sendTableToKitchen(result.state, result.session.id, { by: 'tester' });
    assert.equal(sent.tickets.length, 1);
    assert.equal(sent.tickets[0].items[0].qty, 2);
    assert.equal(sent.tickets[0].status, 'new');
    assert.throws(() => sendTableToKitchen(sent.state, result.session.id, { by: 'tester' }), /لا أصناف جديدة/);
});

test('تذكرة المطبخ: تمنع تجاوز حالة التقديم', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 1 });
    result = sendTableToKitchen(result.state, result.session.id);
    const ticket = result.tickets[0];
    assert.throws(() => updateKitchenTicket(result.state, ticket.id, { status: 'served' }), /غير مسموح/);
    result = updateKitchenTicket(result.state, ticket.id, { status: 'preparing' });
    result = updateKitchenTicket(result.state, ticket.id, { status: 'ready' });
    assert.equal(result.ticket.status, 'ready');
    assert.ok(result.ticket.startedAt && result.ticket.readyAt);
});

test('تسوية الطاولة: تنشئ فاتورة وقيداً وتغلق الطاولة وتحتاج تنظيفاً', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 2 });
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[1].id, qty: 1 });
    const sessionId = result.session.id;
    assert.throws(() => requestTableBill(result.state, sessionId, { by: 'tester' }), /لم يُرسل/);
    result = sendTableToKitchen(result.state, sessionId);
    for (const ticket of result.tickets) {
        result = updateKitchenTicket(result.state, ticket.id, { status: 'preparing', by: 'kitchen' });
        result = updateKitchenTicket(result.state, ticket.id, { status: 'ready', by: 'kitchen' });
    }
    result = requestTableBill(result.state, sessionId, { by: 'tester' });
    assert.equal(result.session.status, 'billing');
    const settled = settleTableSession(result.state, sessionId, { payments: [{ method: 'cash', amount: 1_000_000 }], by: 'cashier' });
    assert.equal(settled.session.status, 'settled');
    assert.ok(settled.sale.number.startsWith('INV-'));
    assert.equal(settled.sale.tableId, table.id);
    assert.equal(settled.sale.tableSessionId, sessionId);
    assert.ok(settled.journal.id);
    assert.equal(settled.state.diningTables.find(row => row.id === table.id).status, 'dirty');
    assert.throws(() => settleTableSession(settled.state, sessionId, { payments: [] }), /مسوّاة/);
});

test('تسوية الطاولة: تُرفض وتذكرة قيد التحضير', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 1 });
    result = sendTableToKitchen(result.state, result.session.id);
    assert.throws(() => settleTableSession(result.state, result.session.id, { payments: [{ method: 'cash', amount: 1_000_000 }] }), /لم تجهز/);
});

test('الحجوزات: تمنع التعارض وتتحول إلى جلسة عند الجلوس', () => {
    const { state, table } = demo();
    const date = new Date(); date.setDate(date.getDate() + 3);
    const dateKey = date.toISOString().slice(0, 10);
    const first = createReservation(state, {
        tableId: table.id, customerName: 'عميل اختبار', date: dateKey, time: '19:00', partySize: 2
    }, { by: 'host' });
    assert.equal(first.reservation.status, 'confirmed');
    assert.throws(() => createReservation(first.state, {
        tableId: table.id, customerName: 'عميل آخر', date: dateKey, time: '19:30', partySize: 2
    }), /تعارض/);
    const seated = transitionReservation(first.state, first.reservation.id, 'seated', { by: 'host' });
    assert.ok(seated.session);
    assert.equal(seated.reservation.status, 'seated');
    assert.throws(() => transitionReservation(seated.state, first.reservation.id, 'confirmed'), /غير مسموح/);
});

test('نقل الطاولة: ينقل الجلسة والتذاكر ويترك الأصلية للتنظيف', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 1 });
    result = sendTableToKitchen(result.state, result.session.id);
    const target = result.state.diningTables.find(row => row.branchId === table.branchId && row.id !== table.id
        && row.status === 'available'
        && !result.state.tableSessions.some(session => session.tableId === row.id && ['open', 'billing'].includes(session.status)));
    const moved = transferTableSession(result.state, result.session.id, { toTableId: target.id, by: 'tester' });
    assert.equal(moved.session.tableId, target.id);
    assert.equal(moved.state.kitchenTickets.find(ticket => ticket.sessionId === moved.session.id).tableId, target.id);
    assert.equal(moved.state.diningTables.find(row => row.id === table.id).status, 'dirty');
});

test('دمج الطاولات: ينقل الأسطر ويغلق المصدر', () => {
    const { state, table } = demo();
    let first = open(state, table);
    first = addTableItem(first.state, first.session.id, { productId: first.state.products[0].id, qty: 1 });
    const targetTable = first.state.diningTables.find(row => row.id !== table.id && row.branchId === table.branchId
        && row.status === 'available'
        && !first.state.tableSessions.some(session => session.tableId === row.id && ['open', 'billing'].includes(session.status)));
    let second = open(first.state, targetTable);
    second = addTableItem(second.state, second.session.id, { productId: second.state.products[1].id, qty: 2 });
    const merged = mergeTableSessions(second.state, first.session.id, second.session.id, { by: 'tester' });
    assert.equal(merged.session.lines.length, 2);
    const source = merged.state.tableSessions.find(session => session.id === first.session.id);
    assert.equal(source.status, 'merged');
    assert.equal(source.mergedInto, second.session.id);
});

test('تقسيم الطاولة: ينشئ جلسة جديدة للأصناف غير المرسلة فقط', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 1 });
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[1].id, qty: 1 });
    const target = result.state.diningTables.find(row => row.id !== table.id && row.branchId === table.branchId
        && row.status === 'available'
        && !result.state.tableSessions.some(session => session.tableId === row.id && ['open', 'billing'].includes(session.status)));
    const line = result.session.lines[0];
    const split = splitTableSession(result.state, result.session.id, { toTableId: target.id, lineIds: [line.lineId] });
    assert.equal(split.session.lines.length, 1);
    assert.equal(split.source.lines.length, 1);
    const sent = sendTableToKitchen(result.state, result.session.id);
    assert.throws(() => splitTableSession(sent.state, result.session.id, { toTableId: target.id, lineIds: [line.lineId] }), /أُرسل/);
});

test('تنظيف الطاولة وإعدادها: يمنع الحذف أثناء جلسة مفتوحة', () => {
    const { state, table } = demo();
    const session = open(state, table);
    assert.throws(() => setTableClean(session.state, table.id), /مشغولة/);
    const cleaned = setTableClean(state, table.id);
    assert.equal(cleaned.table.status, 'available');
});

test('إعداد الصالة: يمنع تكرار رقم الطاولة داخل الفرع', () => {
    const { state, table } = demo();
    assert.throws(() => saveDiningTable(state, {
        branchId: table.branchId, zoneId: table.zoneId, number: table.number, capacity: 4
    }), /مستخدم/);
    const zone = saveDiningZone(state, { branchId: table.branchId, name: 'منطقة اختبار' });
    assert.equal(zone.zone.active, true);
});

test('لوحة المطبخ: تجمع الحالات وتحسب التأخير', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 1 });
    result = sendTableToKitchen(result.state, result.session.id);
    const board = kitchenBoard(result.state, { branchId: table.branchId, now: new Date() });
    assert.equal(board.stats.open, 1);
    assert.equal(board.byStatus.new.length, 1);
    assert.equal(board.stats.late, 0);
});

test('صلاحيات الصالة: النادل يشغّل ولا يدير، والمطبخ لا يرى الصالة', async () => {
    const { resolveRolePermissions } = await import('../js/platform/roles.js');
    const waiter = resolveRolePermissions({ role: 'waiter' });
    const kitchen = resolveRolePermissions({ role: 'kitchen' });
    assert.ok(waiter.includes('tables.operate'));
    assert.ok(!waiter.includes('tables.manage'));
    assert.ok(waiter.includes('reservations.manage'));
    assert.ok(kitchen.includes('kitchen.update'));
    assert.ok(!kitchen.includes('tables.view'));
});

test('إلغاء تذكرة جاهزة يسمح بإلغاء الجلسة وإعادة الطاولة', () => {
    const { state, table } = demo();
    let result = open(state, table);
    result = addTableItem(result.state, result.session.id, { productId: result.state.products[0].id, qty: 1 });
    result = sendTableToKitchen(result.state, result.session.id);
    const ticket = result.tickets[0];
    let board = updateKitchenTicket(result.state, ticket.id, { status: 'preparing', by: 'kitchen' });
    board = updateKitchenTicket(board.state, ticket.id, { status: 'ready', by: 'kitchen' });
    const cancelled = updateKitchenTicket(board.state, ticket.id, { status: 'cancelled', reason: 'طلب العميل', by: 'kitchen' });
    assert.equal(cancelled.ticket.status, 'cancelled');
    const closed = cancelTableSession(cancelled.state, result.session.id, { reason: 'إلغاء', by: 'manager' });
    assert.equal(closed.session.status, 'cancelled');
    assert.equal(closed.state.diningTables.find(row => row.id === table.id).status, 'available');
});


test('منع بيع POS منفصل على طاولة لها جلسة مفتوحة', () => {
    const { state, table } = demo();
    const opened = open(state, table);
    const product = opened.state.products.find(row => row.active !== false);
    assert.throws(() => commitSale(opened.state, {
        branchId: table.branchId,
        tableId: table.id,
        lines: [{ productId: product.id, qty: 1, unitPrice: 1000 }],
        payments: [{ method: 'cash', amount: 1000 }]
    }, { by: 'cashier' }), /جلسة مفتوحة/);
    // مسار تسوية الجلسة نفسه يمر لأن tableSessionId مطابق.
    assert.ok(opened.session.id);
});


test('إلغاء جلسة حجز جالس يلغي الحجز ولا يتركه معلقاً', () => {
    const { state, table } = demo();
    const date = new Date(); date.setDate(date.getDate() + 1);
    const dateKey = date.toISOString().slice(0, 10);
    let result = createReservation(state, {
        tableId: table.id, customerName: 'حجز للإلغاء', date: dateKey, time: '18:00', partySize: 2
    }, { by: 'host' });
    result = transitionReservation(result.state, result.reservation.id, 'seated', { by: 'host' });
    const closed = cancelTableSession(result.state, result.session.id, { reason: 'العميل غادر', by: 'manager' });
    assert.equal(closed.state.reservations.find(row => row.id === result.reservation.id).status, 'cancelled');
});
