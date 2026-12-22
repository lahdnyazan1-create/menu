// ============================================================
//  Lamsa Platform — تطبيق دفعات المزامنة على السيرفر
//  pure: يعمل داخل Cloud Functions، خدمة المطعم المحلية، والاختبارات.
//  الضمانات:
//   1) idempotency: نفس المفتاح لا يُطبّق مرتين مهما تكرر الإرسال.
//   2) منع الكتابة فوق تغيير أحدث (تعارض صريح) للكيانات القابلة للتعديل.
//   3) append-only للسجلات المالية (بيع/قيد/حركة): التكرار يُعتبر نسخة مطابقة.
//   4) مؤشر سحب متزايد (cursor) لكل مطعم.
// ============================================================

export const APPEND_ONLY_STORES = new Set([
    'sales', 'journals', 'stockMoves', 'payments', 'refunds', 'auditLog', 'deliveries', 'purchaseOrders'
]);

export function createSyncStore() {
    return {
        docs: new Map(),        // `${collection}/${id}` → { collection, id, version, data, updatedAt, deleted }
        seen: new Map(),        // key → { at, result }
        cursor: 0,
        changes: [],            // [{ seq, collection, id, version, deleted, data }]
        conflicts: []
    };
}

function docKey(collection, id) {
    return `${collection}/${id}`;
}

function recordChange(store, change) {
    store.cursor += 1;
    store.changes.push({ seq: store.cursor, at: new Date().toISOString(), ...change });
    // نحتفظ بآخر 5000 تغيير فقط في الذاكرة (السيرفر الحقيقي يقرأ من Firestore)
    if (store.changes.length > 5000) store.changes.splice(0, store.changes.length - 5000);
    return store.cursor;
}

/**
 * تطبيق دفعة عمليات.
 * op: { key, type, store, id, payload, baseVersion, appendOnly }
 */
export function applyPush(store, { tenantId, ops = [], deviceId = null } = {}) {
    const applied = [];
    const duplicates = [];
    const conflicts = [];
    const results = [];

    for (const op of ops) {
        if (!op?.key || !op.store || !op.id) {
            conflicts.push({ key: op?.key || null, reason: 'عملية غير صالحة' });
            continue;
        }
        if (store.seen.has(op.key)) {
            duplicates.push(op.key);
            results.push({ key: op.key, status: 'duplicate' });
            continue;
        }
        const key = docKey(op.store, op.id);
        const existing = store.docs.get(key);
        const appendOnly = op.appendOnly === true || APPEND_ONLY_STORES.has(op.store);

        if (existing && existing.deleted) {
            conflicts.push({ key: op.key, reason: 'الكيان محذوف على السيرفر', serverVersion: existing.version });
            continue;
        }

        // كيان قابل للتعديل ونسخة العميل قديمة → تعارض صريح لا يُحل تلقائياً
        if (!appendOnly && existing && op.type !== 'delete') {
            const base = op.baseVersion;
            if (base !== null && base !== undefined && Number(base) !== Number(existing.version)) {
                store.conflicts.push({
                    at: new Date().toISOString(),
                    key: op.key,
                    collection: op.store,
                    id: op.id,
                    reason: 'نسخة قديمة',
                    serverVersion: existing.version,
                    clientVersion: base,
                    deviceId
                });
                conflicts.push({
                    key: op.key,
                    reason: 'تغيّر السجل على السيرفر — يحتاج دمجاً يدوياً',
                    serverVersion: existing.version,
                    serverData: existing.data
                });
                continue;
            }
        }

        // البيع/القيد بنفس المعرّف = نفس العملية (منع تكرار مالي)
        if (appendOnly && existing) {
            const samePayload = JSON.stringify(existing.data) === JSON.stringify(op.payload);
            store.seen.set(op.key, { at: new Date().toISOString(), result: 'duplicate' });
            results.push({ key: op.key, status: samePayload ? 'duplicate' : 'append-conflict' });
            duplicates.push(op.key);
            if (!samePayload) {
                conflicts.push({ key: op.key, reason: 'سجل مالي بنفس المعرف لكن بمحتوى مختلف', serverVersion: existing.version });
            }
            continue;
        }

        const version = existing ? existing.version + 1 : 1;
        if (op.type === 'delete') {
            store.docs.set(key, {
                collection: op.store, id: op.id, version, deleted: true,
                data: null, updatedAt: new Date().toISOString()
            });
            recordChange(store, { collection: op.store, id: op.id, version, deleted: true, data: null });
        } else {
            store.docs.set(key, {
                collection: op.store, id: op.id, version, deleted: false,
                data: op.payload, updatedAt: new Date().toISOString()
            });
            recordChange(store, { collection: op.store, id: op.id, version, deleted: false, data: op.payload });
        }
        store.seen.set(op.key, { at: new Date().toISOString(), result: 'applied' });
        applied.push(op.key);
        results.push({ key: op.key, status: 'applied', version });
    }

    return { applied, duplicates, conflicts, results, cursor: store.cursor };
}

/** سحب التغييرات بعد مؤشر سابق (cursor) */
export function applyPull(store, { cursor = null, limit = 500, since = null } = {}) {
    const fromSeq = Number(cursor) || 0;
    const changes = store.changes
        .filter(change => change.seq > fromSeq)
        .slice(0, Math.max(1, Math.min(2000, Number(limit) || 500)))
        .map(change => ({
            seq: change.seq,
            collection: change.collection,
            id: change.id,
            version: change.version,
            deleted: change.deleted,
            data: change.data,
            at: change.at
        }));
    const next = changes.length ? changes[changes.length - 1].seq : fromSeq;
    return { changes, cursor: next, since };
}

/** حالة كيان واحد (للتحقق من النسخة قبل الكتابة) */
export function getDoc(store, collection, id) {
    const doc = store.docs.get(docKey(collection, id));
    return doc && !doc.deleted ? { ...doc } : null;
}
