// ============================================================
//  Lamsa Ops — محرك تذاكر المطبخ الموحّد
//  ------------------------------------------------------------
//  * مصدر واحد لإنشاء التذاكر من POS والطاولات والتوصيل والأونلاين.
//  * توزيع الأصناف على المحطات من station على الصنف ثم التصنيف.
//  * منع التكرار عبر dedupeKey لكل محطة، لا عبر فحص نصي هش.
//  * لا يطبع ولا يبث أحداثاً: هذه مسؤولية طبقة الخدمة بعد التثبيت.
// ============================================================
import { newId, sequenceRef } from '../core/id.js';

export const DEFAULT_KITCHEN_STATIONS = Object.freeze([
    { id: 'hot', name: 'المطبخ الساخن', order: 10, active: true },
    { id: 'cold', name: 'المطبخ البارد', order: 20, active: true },
    { id: 'grill', name: 'المشاوي', order: 30, active: true },
    { id: 'dessert', name: 'الحلويات', order: 40, active: true },
    { id: 'drinks', name: 'المشروبات', order: 50, active: true },
    { id: 'main', name: 'رئيسي', order: 60, active: true }
]);

export const KITCHEN_SOURCES = Object.freeze({
    pos: 'نقطة البيع',
    table: 'طاولة',
    delivery: 'توصيل',
    online: 'أونلاين',
    takeaway: 'سفري',
    qr: 'QR طاولة',
    external: 'قناة خارجية'
});

export function sourceLabel(source) {
    return KITCHEN_SOURCES[source] || source || 'غير محدد';
}

function num(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

/** المحطات الفعلية للفرع: إعدادات المطبخ أو الافتراضي. */
export function kitchenStations(state = {}, { branchId = null, includeInactive = false } = {}) {
    const configured = state.settings?.kitchenStations;
    const list = Array.isArray(configured) && configured.length ? configured : DEFAULT_KITCHEN_STATIONS;
    return list
        .map((station, index) => ({
            id: String(station.id || station.slug || `station-${index + 1}`).slice(0, 30),
            name: String(station.name || station.id || `محطة ${index + 1}`).slice(0, 60),
            order: num(station.order, (index + 1) * 10),
            active: station.active !== false,
            branchId: station.branchId || null
        }))
        .filter(station => !station.branchId || !branchId || station.branchId === branchId)
        .filter(station => includeInactive || station.active)
        .sort((a, b) => a.order - b.order);
}

/** توزيع صنف على محطة: station الصريح أولاً، ثم التصنيف/الاسم كاحتياط. */
export function stationForProduct(state, product, branchId = null) {
    if (product?.station) return String(product.station).slice(0, 30);
    const stations = kitchenStations(state, { branchId });
    const stationIds = stations.map(station => station.id);
    const category = (state.categories || []).find(entry => entry.id === product?.cat);
    const text = `${product?.cat || ''} ${product?.name || ''} ${category?.name || ''}`.toLowerCase();
    const candidate = /حلو|dessert|كيك/.test(text) ? 'dessert'
        : /مشروب|قهوة|شاي|عصير|drink|coffee|juice/.test(text) ? 'drinks'
            : /مشوي|grill|شاورما|كباب/.test(text) ? 'grill'
                : /سلط|مقبل|بارد|cold|salad/.test(text) ? 'cold'
                    : 'hot';
    if (stationIds.includes(candidate)) return candidate;
    return stationIds[0] || 'main';
}

export function stationForItem(state, item = {}, branchId = null) {
    const product = (state.products || []).find(entry => entry.id === item.productId) || null;
    if (item.station) return String(item.station).slice(0, 30);
    if (product) return stationForProduct(state, product, branchId);
    return stationForProduct(state, { name: item.name, cat: item.cat, station: null }, branchId);
}

function cleanItem(raw = {}) {
    const qty = Math.round(num(raw.qty, 0));
    if (qty <= 0) return null;
    return {
        lineId: raw.lineId || null,
        productId: raw.productId ? String(raw.productId).slice(0, 80) : null,
        name: String(raw.name || 'صنف').slice(0, 160),
        qty: Math.max(1, Math.min(999, qty)),
        note: String(raw.note || '').slice(0, 200),
        modifiers: Array.isArray(raw.modifiers) ? raw.modifiers.slice(0, 10) : [],
        station: raw.station ? String(raw.station).slice(0, 30) : null,
        change: ['new', 'updated', 'cancelled'].includes(raw.change) ? raw.change : 'new'
    };
}

function audit(state, { action, entityId, by, detail }) {
    if (by === 'seed') return;
    state.auditLog = [{
        id: newId('log'),
        at: new Date().toISOString(),
        action,
        entity: 'kitchenTicket',
        entityId: entityId || null,
        by,
        detail
    }, ...(state.auditLog || [])].slice(0, 1200);
}

/**
 * إنشاء تذاكر جديدة داخل حالة مملوكة للمتصل (عادة cloneState).
 * لا تنشئ تذكرة لمحطة موجودة بنفس dedupeKey — تُرجع الجديدة فقط.
 */
export function appendKitchenTickets(state, input = {}, { by = 'system', now = new Date(), dedupeKey = null } = {}) {
    const items = (Array.isArray(input.items) ? input.items : []).map(cleanItem).filter(Boolean);
    if (!items.length) return [];
    const branchId = input.branchId || state.branches?.[0]?.id || 'main';
    const source = KITCHEN_SOURCES[input.source] ? input.source : 'pos';
    const groups = new Map();
    for (const item of items) {
        const station = stationForItem(state, item, branchId);
        if (!groups.has(station)) groups.set(station, []);
        groups.get(station).push({ ...item });
    }
    state.kitchenTickets = Array.isArray(state.kitchenTickets) ? state.kitchenTickets : [];
    state.counters = state.counters || {};
    const existingKeys = new Set((state.kitchenTickets || []).map(ticket => ticket.dedupeKey).filter(Boolean));
    const tickets = [];
    for (const [station, stationItems] of groups) {
        const ticketKey = dedupeKey ? `${dedupeKey}:${station}` : null;
        if (ticketKey && existingKeys.has(ticketKey)) continue;
        // إضافة إلى تذكرة الطاولة المفتوحة بدل فتح تذكرة موازية لنفس المحطة.
        if (input.appendOpen && input.tableSessionId) {
            const open = state.kitchenTickets.find(entry => entry.tableSessionId === input.tableSessionId
                && entry.station === station && ['new', 'preparing'].includes(entry.status));
            if (open) {
                const additions = [];
                for (const item of stationItems) {
                    const existing = item.lineId && open.items.find(entry => entry.lineId === item.lineId);
                    if (existing) {
                        existing.qty = Math.min(999, (Number(existing.qty) || 0) + item.qty);
                        if (item.note) existing.note = item.note;
                        existing.change = 'updated';
                        additions.push({ ...item, change: 'updated' });
                    } else {
                        const added = { ...item, change: 'updated' };
                        open.items.push(added);
                        additions.push(added);
                    }
                }
                open.printSeq = (Number(open.printSeq) || 1) + 1;
                open.lastAppend = {
                    seq: open.printSeq,
                    items: additions,
                    by,
                    at: new Date(now).toISOString()
                };
                open.updatedAt = new Date(now).toISOString();
                open.updatedBy = by;
                open.history.push({
                    action: 'ticket.append', by,
                    detail: `${additions.length} سطر إضافي`,
                    at: new Date(now).toISOString()
                });
                audit(state, { action: 'kitchen.ticket.append', entityId: open.id, by, detail: `${open.number} • ${additions.length}` });
                tickets.push(open);
                continue;
            }
        }
        state.counters.ticket = (Number(state.counters.ticket) || 0) + 1;
        const ticket = {
            id: newId('kt'),
            number: sequenceRef('KIT', state.counters.ticket, new Date(now).getFullYear()),
            tenantId: input.tenantId || state.tenant?.slug || state.tenant?.id || null,
            branchId,
            source,
            orderId: input.orderId || null,
            sourceOrderId: input.sourceOrderId || input.orderId || null,
            saleId: input.saleId || null,
            tableSessionId: input.tableSessionId || null,
            tableId: input.tableId || null,
            tableNumber: input.tableNumber || null,
            tableName: input.tableName || null,
            waiter: input.waiter || by,
            customerName: input.customerName || null,
            guestCount: Number.isFinite(Number(input.guestCount)) ? Number(input.guestCount) : null,
            station,
            status: 'new',
            items: stationItems,
            notes: String(input.notes || '').slice(0, 300),
            dedupeKey: ticketKey,
            printSeq: 1,
            lastAppend: null,
            idempotencyKey: input.idempotencyKey || ticketKey || null,
            createdBy: by,
            updatedBy: by,
            createdAt: new Date(now).toISOString(),
            startedAt: null,
            readyAt: null,
            servedAt: null,
            cancelledAt: null,
            cancelReason: null,
            reopenedAt: null,
            updatedAt: new Date(now).toISOString(),
            history: [{ action: 'ticket.create', by, detail: `${sourceLabel(source)} • ${stationItems.length} سطر`, at: new Date(now).toISOString() }]
        };
        state.kitchenTickets.push(ticket);
        tickets.push(ticket);
        audit(state, { action: 'kitchen.ticket.create', entityId: ticket.id, by, detail: `${ticket.number} • ${station}` });
    }
    return tickets;
}

/** إعادة فتح تذكرة ملغاة/مقدّمة بصلاحية إدارية. */
export function reopenKitchenTicket(state, ticketId, { by = 'manager', reason = '' } = {}) {
    const ticket = (state.kitchenTickets || []).find(entry => entry.id === ticketId);
    if (!ticket) throw new Error('التذكرة غير موجودة');
    if (!['served', 'cancelled'].includes(ticket.status)) throw new Error('لا يمكن إعادة فتح تذكرة قيد التحضير');
    ticket.status = 'new';
    ticket.reopenedAt = new Date().toISOString();
    ticket.updatedAt = ticket.reopenedAt;
    ticket.updatedBy = by;
    ticket.cancelReason = null;
    ticket.startedAt = null;
    ticket.readyAt = null;
    ticket.servedAt = null;
    ticket.printSeq = (Number(ticket.printSeq) || 1) + 1;
    ticket.lastAppend = {
        seq: ticket.printSeq,
        items: (ticket.items || []).map(item => ({ ...item, change: 'updated' })),
        by,
        at: ticket.reopenedAt
    };
    ticket.history.push({ action: 'ticket.reopen', by, detail: String(reason || '').slice(0, 200), at: ticket.reopenedAt });
    audit(state, { action: 'kitchen.ticket.reopen', entityId: ticket.id, by, detail: ticket.number });
    return ticket;
}

/** إلغاء صنف داخل تذكرة قائمة — يبقى ظاهراً في KDS كملغى ويُطبع تنبيه. */
export function cancelKitchenTicketItem(state, ticketId, { lineId = null, index = null, reason = '', by = 'kitchen', now = new Date() } = {}) {
    const ticket = (state.kitchenTickets || []).find(entry => entry.id === ticketId);
    if (!ticket) throw new Error('تذكرة المطبخ غير موجودة');
    if (['served', 'cancelled'].includes(ticket.status)) throw new Error('التذكرة مغلقة');
    const itemIndex = lineId
        ? (ticket.items || []).findIndex(item => item.lineId === lineId)
        : Number(index);
    const item = ticket.items?.[itemIndex];
    if (!item) throw new Error('الصنف غير موجود في التذكرة');
    if (item.cancelled) throw new Error('الصنف ملغى مسبقاً');
    const at = new Date(now).toISOString();
    item.cancelled = true;
    item.change = 'cancelled';
    item.cancelReason = String(reason || '').slice(0, 200);
    ticket.printSeq = (Number(ticket.printSeq) || 1) + 1;
    ticket.lastAppend = { seq: ticket.printSeq, items: [{ ...item }], by, at };
    ticket.updatedAt = at;
    ticket.updatedBy = by;
    ticket.history.push({ action: 'ticket.item.cancel', by, detail: `${item.name} — ${reason || ''}`.slice(0, 200), at });
    if ((ticket.items || []).every(entry => entry.cancelled)) {
        ticket.status = 'cancelled';
        ticket.cancelledAt = at;
        ticket.cancelReason = String(reason || 'إلغاء كل الأصناف').slice(0, 200);
        ticket.history.push({ action: 'ticket.cancelled', by, detail: ticket.cancelReason, at });
    }
    audit(state, { action: 'kitchen.ticket.item.cancel', entityId: ticket.id, by, detail: `${ticket.number} • ${item.name}` });
    return { state, ticket, item };
}
