// ============================================================
//  Lamsa Ops — إعدادات طابعات المطبخ وربط المحطات
//  ------------------------------------------------------------
//  * الإعداد يُحفظ كمستندات kitchenPrinters في نفس قاعدة البيانات.
//  * الربط: محطة ← طابعة (طابعة أساسية واحدة لكل محطة/فرع).
//  * الطابور نفسه على الخادم (SQLite)، لا في المتصفح.
// ============================================================
import { newId } from '../core/id.js';

export const PRINTER_TYPES = Object.freeze({
    network: 'شبكة (ESC/POS)',
    file: 'ملف محلي',
    system: 'طابعة النظام (USB/محلي)',
    browser: 'متصفح (يدوي من KDS)'
});

export const PRINT_JOB_STATUS = Object.freeze({
    queued: 'في الانتظار',
    printing: 'قيد الطباعة',
    printed: 'تمت الطباعة',
    failed: 'فشلت',
    cancelled: 'ملغاة'
});

function text(value, max = 120) {
    return String(value ?? '').trim().slice(0, max);
}

export function normalizeKitchenPrinter(input = {}, { state = {}, now = new Date() } = {}) {
    const branchId = text(input.branchId || state.branches?.[0]?.id || 'main', 40);
    const station = text(input.station, 30);
    const connectionType = PRINTER_TYPES[input.connectionType] ? input.connectionType : 'network';
    const printer = {
        id: text(input.id, 80) || newId('prn'),
        name: text(input.name, 80) || 'طابعة مطبخ',
        branchId,
        station,
        connectionType,
        host: text(input.host, 120),
        port: Math.max(1, Math.min(65535, Math.round(Number(input.port) || 9100))),
        charsPerLine: Math.max(32, Math.min(64, Math.round(Number(input.charsPerLine) || 42))),
        active: input.active !== false,
        isDefault: input.isDefault === true,
        updatedAt: now.toISOString(),
        createdAt: input.createdAt || now.toISOString()
    };
    if (!printer.station) throw new Error('اختر محطة للطابعة');
    if (!(state.branches || []).some(branch => branch.id === printer.branchId)) throw new Error('الفرع غير موجود');
    if (printer.connectionType === 'network' && !printer.host) throw new Error('عنوان IP للطابعة مطلوب');
    if (printer.connectionType === 'file' && !printer.host) throw new Error('مسار ملف الطباعة مطلوب');
    if (printer.connectionType === 'system' && !printer.host) throw new Error('اسم طابعة النظام مطلوب');
    const duplicateName = (state.kitchenPrinters || []).find(entry => entry.id !== printer.id
        && entry.branchId === printer.branchId && String(entry.name).trim() === printer.name);
    if (duplicateName) throw new Error('اسم الطابعة مستخدم في هذا الفرع');
    return printer;
}

export function saveKitchenPrinter(state, input, { by = 'manager', now = new Date() } = {}) {
    const next = structuredClone(state);
    const printer = normalizeKitchenPrinter(input, { state: next, now });
    next.kitchenPrinters = Array.isArray(next.kitchenPrinters) ? next.kitchenPrinters : [];
    const index = next.kitchenPrinters.findIndex(entry => entry.id === printer.id);
    if (index >= 0) next.kitchenPrinters[index] = { ...next.kitchenPrinters[index], ...printer };
    else next.kitchenPrinters.push(printer);
    // طابعة أساسية واحدة لكل محطة/فرع
    if (printer.active) {
        for (const entry of next.kitchenPrinters) {
            if (entry.id !== printer.id && entry.branchId === printer.branchId && entry.station === printer.station) {
                entry.isDefault = false;
            }
        }
        if (!next.kitchenPrinters.some(entry => entry.id !== printer.id && entry.active
            && entry.branchId === printer.branchId && entry.station === printer.station && entry.isDefault)) {
            next.kitchenPrinters.find(entry => entry.id === printer.id).isDefault = true;
        }
    }
    next.auditLog = [{
        id: newId('log'), at: now.toISOString(), action: index >= 0 ? 'kitchen.printer.update' : 'kitchen.printer.create',
        entity: 'kitchenPrinter', entityId: printer.id, by, detail: `${printer.name} • ${printer.station}`
    }, ...(next.auditLog || [])].slice(0, 1200);
    return next;
}

export function deleteKitchenPrinter(state, id, { by = 'manager', now = new Date() } = {}) {
    const next = structuredClone(state);
    const printer = (next.kitchenPrinters || []).find(entry => entry.id === id);
    if (!printer) throw new Error('الطابعة غير موجودة');
    next.kitchenPrinters = next.kitchenPrinters.filter(entry => entry.id !== id);
    next.auditLog = [{
        id: newId('log'), at: now.toISOString(), action: 'kitchen.printer.delete',
        entity: 'kitchenPrinter', entityId: id, by, detail: printer.name
    }, ...(next.auditLog || [])].slice(0, 1200);
    return next;
}

export function saveKitchenStations(state, stations = [], { by = 'manager', now = new Date() } = {}) {
    if (!Array.isArray(stations) || !stations.length) throw new Error('أضف محطة واحدة على الأقل');
    const seen = new Set();
    const clean = stations.map((station, index) => {
        const id = text(station.id, 30).replace(/[^a-zA-Z0-9_\-]/g, '');
        const name = text(station.name, 60);
        if (!id || !name) throw new Error('لكل محطة معرّف واسم');
        if (seen.has(id)) throw new Error(`معرّف المحطة مكرر: ${id}`);
        seen.add(id);
        return {
            id,
            name,
            order: Math.max(0, Math.round(Number(station.order) || (index + 1) * 10)),
            active: station.active !== false
        };
    });
    const next = structuredClone(state);
    next.settings = { ...(next.settings || {}), kitchenStations: clean };
    next.auditLog = [{
        id: newId('log'), at: now.toISOString(), action: 'kitchen.stations.update',
        entity: 'settings', entityId: 'kitchenStations', by, detail: `${clean.length} محطة`
    }, ...(next.auditLog || [])].slice(0, 1200);
    return next;
}

/** الطابعة الفعلية للمحطة: الأساسية النشطة في نفس الفرع. */
export function printerForStation(state, station, branchId) {
    const printers = (state.kitchenPrinters || []).filter(printer => printer.active !== false
        && printer.station === station && (!branchId || printer.branchId === branchId));
    return printers.find(printer => printer.isDefault) || printers[0] || null;
}
