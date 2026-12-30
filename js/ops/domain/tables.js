// ============================================================
//  Lamsa Ops — الصالة والطاولات والحجوزات والمطبخ
//  ------------------------------------------------------------
//  * صالة لكل فرع: مناطق، طاولات، سعة، تخطيط، حالة مشتقة من الجلسات.
//  * جلسة طاولة تحمل طلب النادل حتى الطلب/الدفع، مع منع جلستين لنفس الطاولة.
//  * الحجوزات تمنع التعارض زمنياً وتربط الجلوس بجلسة فعلية.
//  * تذاكر المطبخ تُنشأ من الأسطر غير المرسلة فقط، فلا تتكرر الأصناف.
//  * تسوية الطاولة تمر عبر commitSale نفسها: لا مسار بيع موازٍ.
// ============================================================
import { newId, sequenceRef } from '../core/id.js';
import { commitSale } from './operations.js';
import { assertFinancialPeriodOpen } from './periods.js';
import { assertPaymentMethodActive } from './financial-accounts.js';
import { appendKitchenTickets, reopenKitchenTicket, cancelKitchenTicketItem, DEFAULT_KITCHEN_STATIONS } from './kitchen.js';
export { DEFAULT_KITCHEN_STATIONS, stationForProduct } from './kitchen.js';

export const TABLE_STATUS = {
    available: 'متاحة',
    occupied: 'مشغولة',
    billing: 'بانتظار الفاتورة',
    reserved: 'محجوزة',
    dirty: 'تحتاج تنظيفاً',
    blocked: 'مغلقة'
};

export const RESERVATION_STATUS = {
    pending: 'بانتظار التأكيد',
    confirmed: 'مؤكد',
    seated: 'جالس',
    completed: 'مكتمل',
    cancelled: 'ملغى',
    no_show: 'لم يحضر'
};

export const SESSION_STATUS = {
    open: 'مفتوحة',
    billing: 'بانتظار الدفع',
    settled: 'مغلقة',
    cancelled: 'ملغاة',
    merged: 'مدموجة'
};

export const TICKET_STATUS = {
    new: 'جديد',
    preparing: 'قيد التحضير',
    ready: 'جاهز',
    served: 'تم التقديم',
    cancelled: 'ملغى'
};

const TICKET_FLOW = {
    new: ['preparing', 'cancelled'],
    preparing: ['ready', 'cancelled'],
    ready: ['served', 'cancelled'],
    served: [],
    cancelled: []
};

const RESERVATION_FLOW = {
    pending: ['confirmed', 'cancelled'],
    confirmed: ['seated', 'cancelled', 'no_show'],
    seated: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
    no_show: []
};

function nowIso(now = new Date()) {
    return new Date(now).toISOString();
}

function dayKey(value) {
    return new Date(value).toISOString().slice(0, 10);
}

function clone(state) {
    return {
        ...state,
        diningZones: (state.diningZones || []).map(zone => ({ ...zone })),
        diningTables: (state.diningTables || []).map(table => ({ ...table })),
        reservations: (state.reservations || []).map(reservation => ({ ...reservation, history: (reservation.history || []).map(entry => ({ ...entry })) })),
        tableSessions: (state.tableSessions || []).map(session => ({
            ...session,
            lines: (session.lines || []).map(line => ({ ...line })),
            kitchenTicketIds: [...(session.kitchenTicketIds || [])],
            history: (session.history || []).map(entry => ({ ...entry }))
        })),
        kitchenTickets: (state.kitchenTickets || []).map(ticket => ({
            ...ticket,
            items: (ticket.items || []).map(item => ({ ...item })),
            history: (ticket.history || []).map(entry => ({ ...entry }))
        })),
        counters: { ...(state.counters || {}) }
    };
}

function audit(state, { action, entity, entityId, by = 'system', detail = '' }) {
    if (by === 'seed') return;
    state.auditLog = [{
        id: newId('log'),
        at: new Date().toISOString(),
        action,
        entity,
        entityId: entityId || null,
        by,
        detail
    }, ...(state.auditLog || [])].slice(0, 1200);
}

function nextCounter(state, key) {
    state.counters = state.counters || {};
    state.counters[key] = (Number(state.counters[key]) || 0) + 1;
    return state.counters[key];
}

function historyEntry(action, by, detail = '', at = null) {
    return { action, by, detail, at: at || new Date().toISOString() };
}

function requireText(value, label, max = 80) {
    const text = String(value || '').trim();
    if (!text) throw new Error(`${label} مطلوب`);
    return text.slice(0, max);
}

function branchOf(state, branchId) {
    const branch = (state.branches || []).find(entry => entry.id === branchId);
    if (!branch) throw new Error('الفرع غير موجود');
    return branch;
}

function zoneOf(state, zoneId) {
    const zone = (state.diningZones || []).find(entry => entry.id === zoneId);
    if (!zone) throw new Error('منطقة الصالة غير موجودة');
    return zone;
}

function tableOf(state, tableId) {
    const table = (state.diningTables || []).find(entry => entry.id === tableId);
    if (!table) throw new Error('الطاولة غير موجودة');
    return table;
}

function sessionOf(state, sessionId) {
    const session = (state.tableSessions || []).find(entry => entry.id === sessionId);
    if (!session) throw new Error('جلسة الطاولة غير موجودة');
    return session;
}

function assertAllLinesSent(session) {
    const unsent = (session.lines || []).find(line => (Number(line.sentQty) || 0) < (Number(line.qty) || 0));
    if (unsent) throw new Error(`الصنف «${unsent.name}» لم يُرسل للمطبخ بعد — أرسل الطلب أولاً`);
}

function openSessionFor(state, tableId) {
    return (state.tableSessions || []).find(session => session.tableId === tableId && ['open', 'billing'].includes(session.status)) || null;
}

function reservationAt(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new Error('تاريخ الحجز غير صالح');
    if (!/^\d{2}:\d{2}$/.test(String(time || ''))) throw new Error('وقت الحجز غير صالح');
    const at = new Date(`${date}T${time}:00`);
    if (Number.isNaN(at.getTime())) throw new Error('وقت الحجز غير صالح');
    return at;
}

export function reservationWindow(reservation) {
    const start = reservationAt(reservation.date, reservation.time);
    const duration = Math.max(15, Math.min(360, Number(reservation.durationMinutes) || 90));
    return { start, end: new Date(start.getTime() + duration * 60000) };
}

export function reservationConflict(state, candidate, { ignoreId = null } = {}) {
    const { start, end } = reservationWindow(candidate);
    return (state.reservations || []).find(other => {
        if (other.id === ignoreId) return false;
        if (other.tableId !== candidate.tableId) return false;
        if (!['pending', 'confirmed'].includes(other.status)) return false;
        const win = reservationWindow(other);
        return start < win.end && end > win.start;
    }) || null;
}

export function saveDiningZone(state, input = {}, { by = 'manager' } = {}) {
    const next = clone(state);
    branchOf(next, input.branchId);
    const name = requireText(input.name, 'اسم المنطقة', 50);
    const existing = input.id ? (next.diningZones || []).find(zone => zone.id === input.id) : null;
    if (existing) {
        if (existing.branchId !== input.branchId) throw new Error('لا يمكن نقل المنطقة بين الفروع');
        existing.name = name;
        existing.color = String(input.color || existing.color || '').slice(0, 24);
        existing.order = Math.max(0, Math.round(Number(input.order ?? existing.order) || 0));
        existing.active = input.active !== false;
        existing.updatedAt = nowIso();
        audit(next, { action: 'dining.zone.update', entity: 'diningZone', entityId: existing.id, by, detail: name });
        return { state: next, zone: existing };
    }
    const zone = {
        id: input.id || newId('zone'),
        branchId: input.branchId,
        name,
        color: String(input.color || '#c8a24a').slice(0, 24),
        order: Math.max(0, Math.round(Number(input.order) || (next.diningZones || []).length)),
        active: input.active !== false,
        createdAt: nowIso(),
        updatedAt: nowIso()
    };
    next.diningZones.push(zone);
    audit(next, { action: 'dining.zone.create', entity: 'diningZone', entityId: zone.id, by, detail: name });
    return { state: next, zone };
}

export function toggleDiningZone(state, zoneId, { by = 'manager', active = null } = {}) {
    const next = clone(state);
    const zone = zoneOf(next, zoneId);
    zone.active = active == null ? zone.active === false : Boolean(active);
    zone.updatedAt = nowIso();
    audit(next, { action: 'dining.zone.toggle', entity: 'diningZone', entityId: zone.id, by, detail: zone.active ? 'تفعيل' : 'تعطيل' });
    return { state: next, zone };
}

export function deleteDiningZone(state, zoneId, { by = 'manager' } = {}) {
    const next = clone(state);
    const zone = zoneOf(next, zoneId);
    if ((next.diningTables || []).some(table => table.zoneId === zone.id)) throw new Error('لا يمكن حذف منطقة تحتوي طاولات');
    next.diningZones = next.diningZones.filter(entry => entry.id !== zone.id);
    audit(next, { action: 'dining.zone.delete', entity: 'diningZone', entityId: zone.id, by, detail: zone.name });
    return { state: next };
}

export function saveDiningTable(state, input = {}, { by = 'manager' } = {}) {
    const next = clone(state);
    branchOf(next, input.branchId);
    const zone = zoneOf(next, input.zoneId);
    if (zone.branchId !== input.branchId) throw new Error('المنطقة لا تتبع هذا الفرع');
    const number = requireText(input.number, 'رقم/اسم الطاولة', 24);
    const existing = input.id ? (next.diningTables || []).find(table => table.id === input.id) : null;
    const duplicate = (next.diningTables || []).find(table => table.id !== existing?.id
        && table.branchId === input.branchId && String(table.number).trim() === number);
    if (duplicate) throw new Error('رقم الطاولة مستخدم في هذا الفرع');
    const capacity = Math.max(1, Math.min(100, Math.round(Number(input.capacity) || 4)));
    const patch = {
        branchId: input.branchId,
        zoneId: zone.id,
        number,
        name: String(input.name || '').trim().slice(0, 40) || `طاولة ${number}`,
        capacity,
        shape: ['square', 'round', 'rect'].includes(input.shape) ? input.shape : 'square',
        x: Math.max(0, Math.min(4000, Number(input.x) || 0)),
        y: Math.max(0, Math.min(4000, Number(input.y) || 0)),
        w: Math.max(60, Math.min(600, Number(input.w) || 120)),
        h: Math.max(60, Math.min(600, Number(input.h) || 120)),
        status: ['available', 'dirty', 'blocked'].includes(input.status) ? input.status : (existing?.status || 'available'),
        active: input.active !== false,
        updatedAt: nowIso()
    };
    if (existing) {
        if (openSessionFor(next, existing.id)) throw new Error('لا يمكن تعديل طاولة لجلسة مفتوحة');
        Object.assign(existing, patch);
        audit(next, { action: 'dining.table.update', entity: 'diningTable', entityId: existing.id, by, detail: number });
        return { state: next, table: existing };
    }
    const table = { id: input.id || newId('tbl'), ...patch, createdAt: nowIso() };
    next.diningTables.push(table);
    audit(next, { action: 'dining.table.create', entity: 'diningTable', entityId: table.id, by, detail: `${zone.name} • ${number}` });
    return { state: next, table };
}

export function deleteDiningTable(state, tableId, { by = 'manager' } = {}) {
    const next = clone(state);
    const table = tableOf(next, tableId);
    if (openSessionFor(next, table.id)) throw new Error('لا يمكن حذف طاولة لجلسة مفتوحة');
    const pending = (next.reservations || []).some(reservation => reservation.tableId === table.id && ['pending', 'confirmed'].includes(reservation.status));
    if (pending) throw new Error('لا يمكن حذف طاولة عليها حجز نشط');
    next.diningTables = next.diningTables.filter(entry => entry.id !== table.id);
    audit(next, { action: 'dining.table.delete', entity: 'diningTable', entityId: table.id, by, detail: table.number });
    return { state: next };
}

export function tableStatusAt(state, table, { now = new Date() } = {}) {
    if (table.active === false || table.status === 'blocked') return 'blocked';
    const session = openSessionFor(state, table.id);
    if (session) return session.status === 'billing' ? 'billing' : 'occupied';
    const start = new Date(now);
    const reservation = (state.reservations || []).find(entry => {
        if (entry.tableId !== table.id || !['pending', 'confirmed'].includes(entry.status)) return false;
        const win = reservationWindow(entry);
        return start >= new Date(win.start.getTime() - 30 * 60000) && start <= win.end;
    });
    if (reservation) return 'reserved';
    return table.status === 'dirty' ? 'dirty' : 'available';
}

export function sessionTotal(session) {
    return (session?.lines || []).reduce((total, line) => total + Math.round(Number(line.unitPrice) || 0) * Math.max(0, Number(line.qty) || 0), 0);
}

export function floorSnapshot(state, { branchId = null, now = new Date() } = {}) {
    const zones = (state.diningZones || []).filter(zone => zone.active !== false && (!branchId || branchId === 'all' || zone.branchId === branchId));
    const tables = (state.diningTables || []).filter(table => table.active !== false && (!branchId || branchId === 'all' || table.branchId === branchId));
    const rows = tables.map(table => {
        const session = openSessionFor(state, table.id);
        const status = tableStatusAt(state, table, { now });
        const win = reservationWindow;
        const nextReservation = (state.reservations || [])
            .filter(entry => entry.tableId === table.id && ['pending', 'confirmed'].includes(entry.status))
            .map(entry => ({ ...entry, window: win(entry) }))
            .filter(entry => entry.window.end >= now)
            .sort((a, b) => a.window.start - b.window.start)[0] || null;
        return {
            ...table,
            status,
            session,
            total: sessionTotal(session),
            guests: session?.guestCount || nextReservation?.partySize || 0,
            nextReservation
        };
    });
    const today = dayKey(now);
    const reservations = (state.reservations || [])
        .filter(entry => entry.date === today && (!branchId || branchId === 'all' || entry.branchId === branchId))
        .sort((a, b) => String(a.time).localeCompare(String(b.time)));
    return {
        zones: zones.slice().sort((a, b) => (a.order || 0) - (b.order || 0)),
        tables: rows,
        reservations,
        stats: {
            total: rows.length,
            available: rows.filter(row => row.status === 'available').length,
            occupied: rows.filter(row => ['occupied', 'billing'].includes(row.status)).length,
            reserved: rows.filter(row => row.status === 'reserved').length,
            dirty: rows.filter(row => row.status === 'dirty').length,
            blocked: rows.filter(row => row.status === 'blocked').length,
            guests: rows.reduce((total, row) => total + (row.session ? row.guests : 0), 0),
            salesOpen: rows.reduce((total, row) => total + (row.session ? row.total : 0), 0)
        }
    };
}

export function openTableSession(state, { tableId, branchId = null, guestCount = 1, waiter = null, notes = '', reservationId = null, by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const table = tableOf(next, tableId);
    if (branchId && table.branchId !== branchId) throw new Error('الطاولة لا تتبع الفرع المحدد');
    if (table.active === false || table.status === 'blocked') throw new Error('الطاولة مغلقة');
    if (table.status === 'dirty') throw new Error('الطاولة تحتاج تنظيفاً قبل الفتح');
    if (openSessionFor(next, table.id)) throw new Error('الطاولة مشغولة بجلسة مفتوحة');
    const guests = Math.max(1, Math.min(100, Math.round(Number(guestCount) || 1)));
    if (guests > (table.capacity || 4)) throw new Error(`سعة الطاولة ${table.capacity} أشخاص`);
    let reservation = null;
    if (reservationId) {
        reservation = (next.reservations || []).find(entry => entry.id === reservationId);
        if (!reservation) throw new Error('الحجز غير موجود');
        if (reservation.tableId !== table.id) throw new Error('الحجز لطاولة أخرى');
        if (!['pending', 'confirmed'].includes(reservation.status)) throw new Error('الحجز غير قابل للجلوس');
        const win = reservationWindow(reservation);
        if (new Date(now) > new Date(win.end.getTime() + 30 * 60000)) throw new Error('انتهى وقت الحجز — أنشئ جلوساً جديداً');
    }
    next.counters.session = nextCounter(next, 'session');
    const session = {
        id: newId('ts'),
        number: sequenceRef('TBL', next.counters.session, new Date(now).getFullYear()),
        branchId: table.branchId,
        tableId: table.id,
        tableNumber: table.number,
        tableName: table.name,
        zoneId: table.zoneId,
        status: 'open',
        guestCount: guests,
        waiter: waiter || by,
        openedBy: by,
        openedAt: nowIso(now),
        updatedAt: nowIso(now),
        lines: [],
        notes: String(notes || '').slice(0, 500),
        kitchenTicketIds: [],
        saleId: null,
        reservationId: reservation?.id || null,
        history: [historyEntry('session.open', by, `${table.number} • ${guests} أشخاص`, now)]
    };
    next.tableSessions.push(session);
    table.status = 'available';
    table.updatedAt = nowIso(now);
    if (reservation) {
        reservation.status = 'seated';
        reservation.sessionId = session.id;
        reservation.seatedAt = nowIso(now);
        reservation.updatedAt = nowIso(now);
        (reservation.history ||= []).push(historyEntry('reservation.seated', by, session.number, now));
    }
    audit(next, { action: 'table.session.open', entity: 'tableSession', entityId: session.id, by, detail: `${table.number} • ${guests}` });
    return { state: next, session, table };
}

function resolveProduct(state, productId) {
    const product = (state.products || []).find(entry => entry.id === productId && entry.active !== false);
    if (!product) throw new Error('الصنف غير موجود أو غير مفعّل');
    const raw = product.prices && typeof product.prices === 'object'
        ? (Object.values(product.prices)[0] ?? product.price ?? 0)
        : (product.price || 0);
    return { product, unitPrice: Math.round((Number(raw) || 0) * 100) };
}

export function addTableItem(state, sessionId, { productId, qty = 1, note = '', modifiers = [] } = {}, { by = 'waiter' } = {}) {
    const next = clone(state);
    const session = sessionOf(next, sessionId);
    if (session.status !== 'open') throw new Error('لا يمكن إضافة أصناف بعد طلب الفاتورة');
    const { product, unitPrice } = resolveProduct(next, productId);
    const quantity = Math.max(1, Math.min(999, Math.round(Number(qty) || 1)));
    const cleanNote = String(note || '').slice(0, 160);
    const line = {
        lineId: newId('tl'),
        productId: product.id,
        name: product.name,
        qty: quantity,
        unitPrice,
        sentQty: 0,
        note: cleanNote,
        modifiers: Array.isArray(modifiers) ? modifiers.slice(0, 10) : []
    };
    session.lines.push(line);
    session.updatedAt = nowIso();
    audit(next, { action: 'table.session.item.add', entity: 'tableSession', entityId: session.id, by, detail: `${product.name} ×${quantity}` });
    return { state: next, session, line };
}

export function updateTableItem(state, sessionId, lineId, { qty = null, note = null, remove = false } = {}, { by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const session = sessionOf(next, sessionId);
    if (session.status !== 'open') throw new Error('لا يمكن تعديل الطلب بعد طلب الفاتورة');
    const line = (session.lines || []).find(entry => entry.lineId === lineId);
    if (!line) throw new Error('السطر غير موجود');
    const beforeNote = String(line.note || '');
    if (remove) {
        if ((line.sentQty || 0) > 0) throw new Error('لا يمكن حذف صنف أُرسل للمطبخ — ألغِ التذكرة أولاً');
        session.lines = session.lines.filter(entry => entry.lineId !== lineId);
    } else {
        if (qty != null) {
            const wanted = Math.max(0, Math.min(999, Math.round(Number(qty) || 0)));
            if (wanted < (line.sentQty || 0)) throw new Error('لا يمكن تقليل الكمية تحت ما أُرسل للمطبخ');
            if (wanted === 0) {
                if ((line.sentQty || 0) > 0) throw new Error('لا يمكن حذف صنف أُرسل للمطبخ');
                session.lines = session.lines.filter(entry => entry.lineId !== lineId);
            } else {
                line.qty = wanted;
            }
        }
        if (note != null) line.note = String(note).slice(0, 160);
    }
    session.updatedAt = nowIso();
    // تعديل ملاحظة صنف أُرسل = تعديل تذكرة مطبخ قائمة، لا تذكرة جديدة.
    if (!remove && note != null && String(line.note || '') !== beforeNote && Number(line.sentQty) > 0) {
        for (const ticket of next.kitchenTickets || []) {
            if (ticket.tableSessionId !== session.id || !['new', 'preparing', 'ready'].includes(ticket.status)) continue;
            let touched = false;
            for (const item of ticket.items || []) {
                if (item.lineId !== line.lineId) continue;
                item.note = line.note;
                item.change = 'updated';
                touched = true;
            }
            if (!touched) continue;
            ticket.printSeq = (Number(ticket.printSeq) || 1) + 1;
            ticket.lastAppend = {
                seq: ticket.printSeq,
                items: (ticket.items || []).filter(item => item.lineId === line.lineId).map(item => ({ ...item, change: 'updated' })),
                by,
                at: nowIso()
            };
            ticket.updatedAt = nowIso();
            ticket.updatedBy = by;
            ticket.history.push(historyEntry('ticket.item.note', by, line.name, now));
            audit(next, { action: 'ticket.item.note', entity: 'kitchenTicket', entityId: ticket.id, by, detail: ticket.number });
        }
    }
    audit(next, { action: 'table.session.item.update', entity: 'tableSession', entityId: session.id, by, detail: lineId });
    return { state: next, session };
}

export function sendTableToKitchen(state, sessionId, { station = null, by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const session = sessionOf(next, sessionId);
    if (session.status !== 'open') throw new Error('لا يمكن الإرسال بعد طلب الفاتورة');
    const table = tableOf(next, session.tableId);
    const items = [];
    for (const line of session.lines || []) {
        const pendingQty = Math.max(0, (Number(line.qty) || 0) - (Number(line.sentQty) || 0));
        if (!pendingQty) continue;
        const product = (next.products || []).find(entry => entry.id === line.productId);
        line.sentQty = (Number(line.sentQty) || 0) + pendingQty;
        items.push({
            lineId: line.lineId,
            productId: line.productId,
            name: line.name,
            qty: pendingQty,
            note: line.note || '',
            station: station || (product?.station || null)
        });
    }
    if (!items.length) throw new Error('لا أصناف جديدة لإرسالها للمطبخ');
    const tickets = appendKitchenTickets(next, {
        items,
        branchId: session.branchId,
        source: 'table',
        tableSessionId: session.id,
        tableId: table.id,
        tableNumber: table.number,
        tableName: table.name,
        guestCount: session.guestCount,
        waiter: session.waiter,
        customerName: session.customerName || null,
        appendOpen: true
    }, { by, now });
    if (!tickets.length) throw new Error('لا أصناف جديدة لإرسالها للمطبخ');
    for (const ticket of tickets) {
        ticket.sessionId = session.id;
        if (!session.kitchenTicketIds.includes(ticket.id)) session.kitchenTicketIds.push(ticket.id);
    }
    session.updatedAt = nowIso(now);
    audit(next, { action: 'table.session.send', entity: 'tableSession', entityId: session.id, by, detail: `${tickets.length} تذكرة` });
    return { state: next, session, tickets };
}

export function updateKitchenTicket(state, ticketId, { status, by = 'kitchen', reason = '', now = new Date() } = {}) {
    const next = clone(state);
    const ticket = (next.kitchenTickets || []).find(entry => entry.id === ticketId);
    if (!ticket) throw new Error('تذكرة المطبخ غير موجودة');
    const wanted = String(status || '');
    if (!TICKET_STATUS[wanted]) throw new Error('حالة تذكرة غير معروفة');
    if (ticket.status === wanted) return { state, ticket };
    if (!(TICKET_FLOW[ticket.status] || []).includes(wanted)) {
        throw new Error(`انتقال غير مسموح: ${TICKET_STATUS[ticket.status]} ← ${TICKET_STATUS[wanted]}`);
    }
    ticket.status = wanted;
    ticket.updatedAt = nowIso(now);
    if (wanted === 'preparing') ticket.startedAt = nowIso(now);
    if (wanted === 'ready') ticket.readyAt = nowIso(now);
    if (wanted === 'served') ticket.servedAt = nowIso(now);
    if (wanted === 'cancelled') {
        ticket.cancelReason = String(reason || '').slice(0, 200);
        ticket.cancelledAt = nowIso(now);
        ticket.printSeq = (Number(ticket.printSeq) || 1) + 1;
        ticket.lastAppend = {
            seq: ticket.printSeq,
            items: (ticket.items || []).map(item => ({ ...item, cancelled: true, change: 'cancelled' })),
            by,
            at: nowIso(now)
        };
    }
    ticket.history.push(historyEntry(`ticket.${wanted}`, by, reason, now));
    audit(next, { action: `ticket.${wanted}`, entity: 'kitchenTicket', entityId: ticket.id, by, detail: ticket.number });
    return { state: next, ticket };
}

export function requestTableBill(state, sessionId, { by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const session = sessionOf(next, sessionId);
    if (session.status === 'billing') return { state, session };
    if (session.status !== 'open') throw new Error('الجلسة ليست مفتوحة');
    if (!(session.lines || []).length) throw new Error('لا يمكن طلب فاتورة لطاولة بلا أصناف');
    assertAllLinesSent(session);
    session.status = 'billing';
    session.billingAt = nowIso(now);
    session.updatedAt = nowIso(now);
    session.history.push(historyEntry('session.billing', by, '', now));
    audit(next, { action: 'table.session.billing', entity: 'tableSession', entityId: session.id, by, detail: session.number });
    return { state: next, session };
}

function setTableStatus(next, tableId, status) {
    const table = (next.diningTables || []).find(entry => entry.id === tableId);
    if (!table) return;
    table.status = status;
    table.updatedAt = nowIso();
}

export function transferTableSession(state, sessionId, { toTableId, by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const session = sessionOf(next, sessionId);
    if (!['open', 'billing'].includes(session.status)) throw new Error('الجلسة مغلقة');
    const target = tableOf(next, toTableId);
    if (target.branchId !== session.branchId) throw new Error('لا يمكن النقل بين الفروع');
    if (target.active === false || target.status === 'blocked') throw new Error('الطاولة الهدف مغلقة');
    if (target.status === 'dirty') throw new Error('الطاولة الهدف تحتاج تنظيفاً');
    if (openSessionFor(next, target.id)) throw new Error('الطاولة الهدف مشغولة');
    if (target.id === session.tableId) return { state, session };
    const from = tableOf(next, session.tableId);
    session.tableId = target.id;
    session.tableNumber = target.number;
    session.tableName = target.name;
    session.zoneId = target.zoneId;
    session.updatedAt = nowIso(now);
    session.history.push(historyEntry('session.transfer', by, `${from.number} → ${target.number}`, now));
    if (session.reservationId) {
        const reservation = (next.reservations || []).find(entry => entry.id === session.reservationId);
        if (reservation) {
            reservation.tableId = target.id;
            reservation.tableNumber = target.number;
            reservation.updatedAt = nowIso(now);
            (reservation.history ||= []).push(historyEntry('reservation.transferred', by, `${from.number} → ${target.number}`, now));
        }
    }
    for (const ticket of next.kitchenTickets || []) {
        if (ticket.sessionId === session.id && !['served', 'cancelled'].includes(ticket.status)) {
            ticket.tableId = target.id;
            ticket.tableNumber = target.number;
            ticket.tableName = target.name;
            ticket.updatedAt = nowIso(now);
        }
    }
    setTableStatus(next, from.id, 'dirty');
    setTableStatus(next, target.id, 'available');
    audit(next, { action: 'table.session.transfer', entity: 'tableSession', entityId: session.id, by, detail: `${from.number} → ${target.number}` });
    return { state: next, session };
}

export function mergeTableSessions(state, sourceSessionId, targetSessionId, { by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const source = sessionOf(next, sourceSessionId);
    const target = sessionOf(next, targetSessionId);
    if (source.id === target.id) throw new Error('لا يمكن دمج الجلسة مع نفسها');
    if (source.status !== 'open' || target.status !== 'open') throw new Error('الدمج يتطلب جلستين مفتوحتين');
    if (source.branchId !== target.branchId) throw new Error('لا يمكن الدمج بين الفروع');
    target.lines.push(...source.lines.map(line => ({ ...line, lineId: newId('tl'), mergedFrom: source.number })));
    target.guestCount += source.guestCount;
    for (const ticket of next.kitchenTickets || []) {
        if (ticket.sessionId === source.id && !['served', 'cancelled'].includes(ticket.status)) {
            ticket.sessionId = target.id;
            ticket.tableId = target.tableId;
            ticket.tableNumber = target.tableNumber;
            ticket.tableName = target.tableName;
            ticket.updatedAt = nowIso(now);
            target.kitchenTicketIds.push(ticket.id);
        }
    }
    if (source.reservationId && !target.reservationId) {
        const reservation = (next.reservations || []).find(entry => entry.id === source.reservationId);
        if (reservation) {
            reservation.sessionId = target.id;
            reservation.tableId = target.tableId;
            reservation.tableNumber = target.tableNumber;
            reservation.updatedAt = nowIso(now);
            (reservation.history ||= []).push(historyEntry('reservation.merged', by, `→ ${target.number}`, now));
            target.reservationId = reservation.id;
        }
    }
    source.status = 'merged';
    source.mergedInto = target.id;
    source.closedAt = nowIso(now);
    source.updatedAt = nowIso(now);
    source.history.push(historyEntry('session.merge', by, `→ ${target.number}`, now));
    target.updatedAt = nowIso(now);
    target.history.push(historyEntry('session.merged-in', by, source.number, now));
    setTableStatus(next, source.tableId, 'dirty');
    audit(next, { action: 'table.session.merge', entity: 'tableSession', entityId: target.id, by, detail: `${source.number} → ${target.number}` });
    return { state: next, session: target };
}

export function splitTableSession(state, sessionId, { toTableId, lineIds = [], by = 'waiter', now = new Date() } = {}) {
    const next = clone(state);
    const source = sessionOf(next, sessionId);
    if (source.status !== 'open') throw new Error('التقسيم يتطلب جلسة مفتوحة');
    const target = tableOf(next, toTableId);
    if (target.branchId !== source.branchId) throw new Error('لا يمكن التقسيم بين الفروع');
    if (target.active === false || target.status === 'blocked') throw new Error('الطاولة الهدف مغلقة');
    if (target.status === 'dirty') throw new Error('الطاولة الهدف تحتاج تنظيفاً');
    if (openSessionFor(next, target.id)) throw new Error('الطاولة الهدف مشغولة');
    const selected = (source.lines || []).filter(line => lineIds.includes(line.lineId));
    if (!selected.length) throw new Error('اختر أسطراً للتقسيم');
    if (selected.some(line => (line.sentQty || 0) > 0)) throw new Error('لا يمكن تقسيم صنف أُرسل للمطبخ');
    source.lines = source.lines.filter(line => !lineIds.includes(line.lineId));
    if (!source.lines.length) throw new Error('لا يمكن ترك الطاولة الأصلية بلا أصناف — انقل الطاولة بدلاً من ذلك');
    next.counters.session = nextCounter(next, 'session');
    const created = {
        id: newId('ts'),
        number: sequenceRef('TBL', next.counters.session, new Date(now).getFullYear()),
        branchId: source.branchId,
        tableId: target.id,
        tableNumber: target.number,
        tableName: target.name,
        zoneId: target.zoneId,
        status: 'open',
        guestCount: 1,
        waiter: source.waiter,
        openedBy: by,
        openedAt: nowIso(now),
        updatedAt: nowIso(now),
        lines: selected.map(line => ({ ...line, lineId: newId('tl'), splitFrom: source.number })),
        notes: '',
        kitchenTicketIds: [],
        saleId: null,
        reservationId: null,
        history: [historyEntry('session.split', by, `من ${source.number}`, now)]
    };
    next.tableSessions.push(created);
    source.updatedAt = nowIso(now);
    source.history.push(historyEntry('session.split-out', by, `${target.number}: ${selected.length} سطر`, now));
    setTableStatus(next, target.id, 'available');
    audit(next, { action: 'table.session.split', entity: 'tableSession', entityId: created.id, by, detail: `${source.number} → ${target.number}` });
    return { state: next, session: created, source };
}

export function settleTableSession(state, sessionId, { payments = [], by = 'cashier', now = new Date(), notes = '' } = {}) {
    const session = sessionOf(state, sessionId);
    if (session.status === 'settled') throw new Error('الجلسة مسوّاة مسبقاً');
    if (!['open', 'billing'].includes(session.status)) throw new Error('الجلسة غير قابلة للتسوية');
    if (!(session.lines || []).length) throw new Error('الطاولة بلا أصناف');
    assertAllLinesSent(session);
    const activeTicket = (state.kitchenTickets || []).find(ticket => ticket.sessionId === session.id && ['new', 'preparing'].includes(ticket.status));
    if (activeTicket) throw new Error(`تذكرة ${activeTicket.number} لم تجهز بعد — ألغِ التذكرة أو انتظر تجهيزها`);
    const table = tableOf(state, session.tableId);
    // نفس بوابات البيع المالي: لا تسوية في فترة مقفلة أو بوسيلة دفع معطّلة.
    assertFinancialPeriodOpen(state, new Date(now));
    for (const payment of payments) assertPaymentMethodActive(state, payment?.method);
    const openShift = (state.sessions || []).find(entry => entry.status === 'open' && entry.branchId === session.branchId);
    if (state.settings?.shift?.requireOpen === true && !openShift) {
        throw new Error('يجب فتح وردية لهذا الفرع قبل تسوية الطاولة');
    }
    const draft = {
        lines: session.lines.map(line => ({
            productId: line.productId,
            name: line.name,
            qty: line.qty,
            unitPrice: line.unitPrice,
            note: line.note || '',
            modifiers: line.modifiers || []
        })),
        branchId: session.branchId,
        sessionId: openShift?.id || null,
        channel: 'dine_in',
        tableId: table.id,
        table: table.number,
        guestCount: session.guestCount,
        reservationId: session.reservationId,
        tableSessionId: session.id,
        payments,
        allowCredit: false,
        notes: notes || session.notes || '',
        skipKitchen: true
    };
    const saleResult = commitSale(state, draft, { by, now });
    if (saleResult.sale.due > 0) throw new Error('المبلغ المدفوع أقل من إجمالي الفاتورة');
    const next = clone(saleResult.state);
    const current = sessionOf(next, sessionId);
    current.status = 'settled';
    current.saleId = saleResult.sale.id;
    current.settledAt = nowIso(now);
    current.updatedAt = nowIso(now);
    current.history.push(historyEntry('session.settle', by, saleResult.sale.number, now));
    for (const ticket of next.kitchenTickets || []) {
        if (ticket.sessionId === current.id && ticket.status === 'ready') {
            ticket.status = 'served';
            ticket.servedAt = nowIso(now);
            ticket.updatedAt = nowIso(now);
            ticket.history.push(historyEntry('ticket.served', by, 'مع إغلاق الطاولة', now));
        }
    }
    const tableRow = (next.diningTables || []).find(entry => entry.id === current.tableId);
    if (tableRow) {
        tableRow.status = 'dirty';
        tableRow.updatedAt = nowIso(now);
    }
    if (current.reservationId) {
        const reservation = (next.reservations || []).find(entry => entry.id === current.reservationId);
        if (reservation) {
            reservation.status = 'completed';
            reservation.completedAt = nowIso(now);
            reservation.updatedAt = nowIso(now);
            (reservation.history ||= []).push(historyEntry('reservation.completed', by, saleResult.sale.number, now));
        }
    }
    audit(next, { action: 'table.session.settle', entity: 'tableSession', entityId: current.id, by, detail: `${saleResult.sale.number} • ${(saleResult.sale.total / 100).toFixed(2)}` });
    return { state: next, session: current, sale: saleResult.sale, journal: saleResult.journal };
}

export function setTableClean(state, tableId, { by = 'waiter' } = {}) {
    const next = clone(state);
    const table = tableOf(next, tableId);
    if (openSessionFor(next, table.id)) throw new Error('الطاولة ما زالت مشغولة');
    table.status = 'available';
    table.updatedAt = nowIso();
    audit(next, { action: 'dining.table.clean', entity: 'diningTable', entityId: table.id, by, detail: table.number });
    return { state: next, table };
}

export function cancelTableSession(state, sessionId, { reason = '', by = 'manager', now = new Date() } = {}) {
    const next = clone(state);
    const session = sessionOf(next, sessionId);
    if (!['open', 'billing'].includes(session.status)) throw new Error('الجلسة مغلقة');
    const active = (next.kitchenTickets || []).find(ticket => ticket.sessionId === session.id && ['new', 'preparing', 'ready'].includes(ticket.status));
    if (active) throw new Error(`لا يمكن الإلغاء وتذكرة ${active.number} نشطة — ألغِ التذكرة أولاً`);
    session.status = 'cancelled';
    session.cancelReason = String(reason || '').slice(0, 200);
    session.closedAt = nowIso(now);
    session.updatedAt = nowIso(now);
    session.history.push(historyEntry('session.cancel', by, session.cancelReason, now));
    if (session.reservationId) {
        const reservation = (next.reservations || []).find(entry => entry.id === session.reservationId);
        if (reservation && ['seated', 'confirmed', 'pending'].includes(reservation.status)) {
            reservation.status = 'cancelled';
            reservation.cancelReason = session.cancelReason || 'إلغاء الجلسة';
            reservation.updatedAt = nowIso(now);
            (reservation.history ||= []).push(historyEntry('reservation.cancelled', by, 'إلغاء جلسة الطاولة', now));
        }
    }
    setTableStatus(next, session.tableId, 'available');
    audit(next, { action: 'table.session.cancel', entity: 'tableSession', entityId: session.id, by, detail: session.cancelReason });
    return { state: next, session };
}

export function createReservation(state, input = {}, { by = 'host', now = new Date() } = {}) {
    const next = clone(state);
    const table = tableOf(next, input.tableId);
    branchOf(next, input.branchId || table.branchId);
    if (table.branchId !== (input.branchId || table.branchId)) throw new Error('الطاولة لا تتبع الفرع');
    if (table.active === false || table.status === 'blocked') throw new Error('الطاولة مغلقة للحجز');
    const date = String(input.date || '').slice(0, 10);
    const time = String(input.time || '').slice(0, 5);
    const start = reservationAt(date, time);
    if (start < new Date(now.getTime() - 5 * 60000)) throw new Error('لا يمكن حجز وقت ماضٍ');
    const partySize = Math.max(1, Math.min(100, Math.round(Number(input.partySize) || 2)));
    if (partySize > (table.capacity || 4)) throw new Error(`السعة ${table.capacity} — استخدم طاولة أكبر أو ادمج طاولتين`);
    const reservation = {
        id: newId('rsv'),
        branchId: table.branchId,
        tableId: table.id,
        tableNumber: table.number,
        customerName: requireText(input.customerName, 'اسم العميل', 80),
        phone: String(input.phone || '').replace(/[^\d+]/g, '').slice(0, 20),
        date,
        time,
        durationMinutes: Math.max(15, Math.min(360, Number(input.durationMinutes) || 90)),
        partySize,
        status: input.status === 'pending' ? 'pending' : 'confirmed',
        notes: String(input.notes || '').slice(0, 300),
        source: ['phone', 'walk_in', 'online', 'whatsapp'].includes(input.source) ? input.source : 'phone',
        sessionId: null,
        createdAt: nowIso(now),
        createdBy: by,
        updatedAt: nowIso(now),
        history: [historyEntry('reservation.create', by, `${date} ${time}`, now)]
    };
    const conflict = reservationConflict(next, reservation);
    if (conflict) throw new Error(`تعارض مع حجز ${conflict.time} — ${conflict.customerName}`);
    next.counters.reservation = nextCounter(next, 'reservation');
    reservation.number = sequenceRef('RSV', next.counters.reservation, new Date(now).getFullYear());
    next.reservations.push(reservation);
    audit(next, { action: 'reservation.create', entity: 'reservation', entityId: reservation.id, by, detail: `${table.number} • ${date} ${time}` });
    return { state: next, reservation };
}

export function transitionReservation(state, reservationId, status, { by = 'host', reason = '', now = new Date() } = {}) {
    const next = clone(state);
    const reservation = (next.reservations || []).find(entry => entry.id === reservationId);
    if (!reservation) throw new Error('الحجز غير موجود');
    if (!RESERVATION_STATUS[status]) throw new Error('حالة حجز غير معروفة');
    if (reservation.status === status) return { state, reservation };
    if (!(RESERVATION_FLOW[reservation.status] || []).includes(status)) {
        throw new Error(`انتقال غير مسموح: ${RESERVATION_STATUS[reservation.status]} ← ${RESERVATION_STATUS[status]}`);
    }
    if (status === 'completed' && reservation.sessionId && openSessionFor(next, reservation.tableId)) {
        throw new Error('لا يمكن إكمال الحجز قبل تسوية/إغلاق جلسة الطاولة');
    }
    if (status === 'seated') {
        const result = openTableSession(state, {
            tableId: reservation.tableId,
            guestCount: reservation.partySize,
            reservationId: reservation.id,
            by,
            now
        });
        return { state: result.state, reservation: result.state.reservations.find(entry => entry.id === reservation.id), session: result.session };
    }
    reservation.status = status;
    reservation.updatedAt = nowIso(now);
    if (status === 'cancelled') reservation.cancelReason = String(reason || '').slice(0, 200);
    reservation.history.push(historyEntry(`reservation.${status}`, by, reason, now));
    audit(next, { action: `reservation.${status}`, entity: 'reservation', entityId: reservation.id, by, detail: reason });
    return { state: next, reservation };
}

export function upcomingReservations(state, { branchId = null, from = new Date(), days = 7 } = {}) {
    const start = new Date(from); start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + Math.max(1, days) * 86400000);
    return (state.reservations || [])
        .filter(entry => (!branchId || branchId === 'all' || entry.branchId === branchId)
            && ['pending', 'confirmed'].includes(entry.status))
        .map(entry => ({ ...entry, window: reservationWindow(entry) }))
        .filter(entry => entry.window.start >= start && entry.window.start < end)
        .sort((a, b) => a.window.start - b.window.start);
}

export function kitchenBoard(state, { branchId = null, station = null, now = new Date() } = {}) {
    const tickets = (state.kitchenTickets || [])
        .filter(ticket => ['new', 'preparing', 'ready'].includes(ticket.status))
        .filter(ticket => !branchId || branchId === 'all' || ticket.branchId === branchId)
        .filter(ticket => !station || ticket.station === station)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .map(ticket => {
            const ageMinutes = Math.max(0, Math.floor((now - new Date(ticket.createdAt)) / 60000));
            return { ...ticket, ageMinutes, late: ageMinutes >= (Number(state.settings?.kitchenLateMinutes) || 15) };
        });
    return {
        byStatus: {
            new: tickets.filter(ticket => ticket.status === 'new'),
            preparing: tickets.filter(ticket => ticket.status === 'preparing'),
            ready: tickets.filter(ticket => ticket.status === 'ready')
        },
        tickets,
        stats: {
            open: tickets.length,
            new: tickets.filter(ticket => ticket.status === 'new').length,
            preparing: tickets.filter(ticket => ticket.status === 'preparing').length,
            ready: tickets.filter(ticket => ticket.status === 'ready').length,
            late: tickets.filter(ticket => ticket.late).length,
            avgAge: tickets.length ? Math.round(tickets.reduce((sum, ticket) => sum + ticket.ageMinutes, 0) / tickets.length) : 0
        }
    };
}

export function tableSessionForOrder(state, sale) {
    if (!sale) return null;
    if (sale.sessionOrderId) return (state.tableSessions || []).find(session => session.id === sale.sessionOrderId) || null;
    return (state.tableSessions || []).find(session => session.saleId === sale.id) || null;
}

/**
 * موزّع واحد لعمليات الصالة — تستخدمه الواجهة والسيرفر معاً،
 * حتى لا تختلف قواعد التشغيل بين الوضع المحلي ووضع الخدمة.
 */
export function dispatchTableAction(state, action, input = {}, meta = {}) {
    switch (action) {
        case 'zone.save': return saveDiningZone(state, input, meta);
        case 'zone.toggle': return toggleDiningZone(state, input.id, { by: meta.by, active: input.active });
        case 'zone.delete': return deleteDiningZone(state, input.id, meta);
        case 'table.save': return saveDiningTable(state, input, meta);
        case 'table.delete': return deleteDiningTable(state, input.id, meta);
        case 'table.clean': return setTableClean(state, input.id, meta);
        case 'session.open': return openTableSession(state, input, meta);
        case 'session.add-item': return addTableItem(state, input.sessionId, input, meta);
        case 'session.update-item': return updateTableItem(state, input.sessionId, input.lineId, input, meta);
        case 'session.send': return sendTableToKitchen(state, input.sessionId, { ...meta, station: input.station || null });
        case 'session.bill': return requestTableBill(state, input.sessionId, meta);
        case 'session.transfer': return transferTableSession(state, input.sessionId, { ...input, ...meta });
        case 'session.merge': return mergeTableSessions(state, input.sessionId, input.targetSessionId, meta);
        case 'session.split': return splitTableSession(state, input.sessionId, { ...input, ...meta });
        case 'session.settle': return settleTableSession(state, input.sessionId, { ...input, ...meta });
        case 'session.cancel': return cancelTableSession(state, input.sessionId, { ...input, ...meta });
        case 'reservation.create': return createReservation(state, input, meta);
        case 'reservation.status': return transitionReservation(state, input.id, input.status, { ...input, ...meta });
        case 'ticket.status': return updateKitchenTicket(state, input.id, { ...input, ...meta });
        case 'ticket.reopen': return reopenKitchenTicket(state, input.id, { ...input, ...meta });
        case 'ticket.item.cancel': return cancelKitchenTicketItem(state, input.id, { ...input, ...meta });
        default: throw new Error(`إجراء صالة غير معروف: ${action}`);
    }
}
