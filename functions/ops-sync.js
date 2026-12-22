// ============================================================
//  مزامنة العمليات السحابية (Cloud mode)
//  ------------------------------------------------------------
//  نفس عقد js/platform/sync.js:
//    push → { applied[], duplicates[], conflicts[], cursor }
//    pull → { changes[], cursor }
//  Idempotency: مستند مفتاح لكل عملية داخل tenants/{slug}/syncKeys.
//  التعارض: baseVersion قديم على مستند قابل للتعديل = رفض الدفعة كاملة.
//  السجلات المالية: لا تُعدّل ولا تتكرر، وتُرفض إذا اختلف المحتوى.
//  كل الكتابات داخل transaction واحدة → لا أنصاف فواتير.
// ============================================================

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import { accessForOperation } from './platform/access-map.js';
import { hasFeature } from './platform/licensing.js';
import { hasPermission } from './platform/roles.js';

const REGION = 'europe-west1';

const STORE_COLLECTIONS = {
    sales: 'sales',
    refunds: 'refunds',
    journals: 'journals',
    stockMoves: 'stockMoves',
    purchaseOrders: 'purchaseOrders',
    deliveries: 'deliveries',
    items: 'inventoryItems',
    products: 'products',
    customers: 'customers',
    branches: 'branches',
    shifts: 'sessions',
    payments: 'payments',
    suppliers: 'suppliers',
    drivers: 'drivers'
};

const APPEND_ONLY = new Set(['sales', 'journals', 'stockMoves', 'payments', 'refunds', 'deliveries', 'purchaseOrders']);
const SAFE_ID = /^[a-zA-Z0-9:_\-.]{1,120}$/;
const MAX_OPS = 50;

export function createOpsSync({ db, access }) {
    async function requireWrite(slug, uid, ops) {
        const stores = [...new Set(ops.map(op => op.store))];
        let last = null;
        for (const store of stores) {
            const accessReq = accessForOperation({ store });
            last = await access.assertAccess(slug, uid, {
                permission: accessReq.permission,
                feature: accessReq.feature,
                write: true
            });
        }
        return last;
    }

    async function requireRead(slug, uid) {
        return access.assertAccess(slug, uid, { permission: null, feature: null, write: false });
    }

    const push = onCall({ region: REGION, memory: '512MiB', timeoutSeconds: 120 }, async request => {
        if (!request.auth) throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول');
        const { tenantId, ops } = request.data || {};
        const slug = String(tenantId || '');
        if (!Array.isArray(ops) || !ops.length) throw new HttpsError('invalid-argument', 'لا توجد عمليات');
        if (ops.length > MAX_OPS) throw new HttpsError('invalid-argument', 'حجم الدفعة كبير');
        for (const op of ops) {
            if (!op?.key || !SAFE_ID.test(String(op.key))) throw new HttpsError('invalid-argument', 'مفتاح عملية غير صالح');
            if (!STORE_COLLECTIONS[op.store]) throw new HttpsError('invalid-argument', `مخزن غير مدعوم: ${op.store}`);
            if (!op.id || !SAFE_ID.test(String(op.id))) throw new HttpsError('invalid-argument', 'معرّف غير صالح');
            if (op.type !== 'delete' && (op.payload === undefined || op.payload === null)) {
                throw new HttpsError('invalid-argument', 'عملية بلا بيانات');
            }
        }
        const accessResult = await requireWrite(slug, request.auth.uid, ops);
        const limits = accessResult?.entitlements?.limits || {};
        const limitBase = await loadLimitCounts(db, slug, limits);

        const metaRef = db.doc(`tenants/${slug}/meta/sync`);
        const results = { applied: [], duplicates: [], conflicts: [], cursor: 0 };

        try {
            await db.runTransaction(async tx => {
                // نسخة جديدة في كل محاولة: Firestore قد يعيد تشغيل المعاملة
                const limitCounts = { ...limitBase };
                const metaSnap = await tx.get(metaRef);
                let seq = Number(metaSnap.exists ? metaSnap.data().seq || 0 : 0);

                for (const op of ops) {
                    const keyRef = db.doc(`tenants/${slug}/syncKeys/${op.key}`);
                    const keySnap = await tx.get(keyRef);
                    if (keySnap.exists) { results.duplicates.push(op.key); continue; }

                    const collectionName = STORE_COLLECTIONS[op.store];
                    const docRef = db.doc(`tenants/${slug}/${collectionName}/${op.id}`);
                    const docSnap = await tx.get(docRef);
                    const existing = docSnap.exists ? docSnap.data() : null;
                    const appendOnly = op.appendOnly === true || APPEND_ONLY.has(op.store);

                    if (appendOnly && existing) {
                        const same = JSON.stringify(stripMeta(existing)) === JSON.stringify(op.payload);
                        if (same) {
                            results.duplicates.push(op.key);
                            tx.set(keyRef, { opKey: op.key, store: op.store, id: op.id, duplicate: true, at: new Date().toISOString() });
                            continue;
                        }
                        results.conflicts.push({
                            key: op.key, store: op.store, id: op.id,
                            reason: 'سجل مالي موجود بمحتوى مختلف — لا يُعدّل',
                            serverVersion: existing._version || 1
                        });
                        continue;
                    }

                    const currentVersion = existing?._version || 0;
                    if (!appendOnly && existing && op.baseVersion !== null && op.baseVersion !== undefined
                        && Number(op.baseVersion) !== Number(currentVersion)) {
                        results.conflicts.push({
                            key: op.key, store: op.store, id: op.id,
                            reason: 'نسخة قديمة — يحتاج دمجاً',
                            serverVersion: currentVersion,
                            clientVersion: op.baseVersion
                        });
                        continue;
                    }

                    if (results.conflicts.length) continue; // نُرجع التعارضات ونلغي الدفعة

                    // حدود الاشتراك تُفرض على السيرفر قبل أي كتابة (نفس قواعد الخدمة المحلية)
                    if (!existing || existing._deleted === true) {
                        const rule = limitRule(op, existing);
                        if (rule) {
                            const limit = limits[rule.key];
                            if (limit !== undefined && limit !== null) {
                                const used = limitCounts[rule.key] ?? 0;
                                if (used + 1 > Number(limit)) {
                                    throw Object.assign(new Error('LIMIT_EXCEEDED'), {
                                        limitExceeded: { resource: rule.key, limit: Number(limit), current: used }
                                    });
                                }
                                limitCounts[rule.key] = used + 1;
                            }
                        }
                    }

                    seq += 1;
                    const version = currentVersion + 1;
                    if (op.type === 'delete') {
                        tx.set(docRef, { _deleted: true, _version: version, _syncSeq: seq, updatedAt: new Date().toISOString() }, { merge: true });
                    } else {
                        tx.set(docRef, {
                            ...op.payload,
                            _version: version,
                            _syncSeq: seq,
                            updatedAt: new Date().toISOString(),
                            _updatedBy: request.auth.uid
                        }, { merge: false });
                    }
                    tx.set(keyRef, {
                        opKey: op.key, store: op.store, id: op.id,
                        version, at: new Date().toISOString()
                    });
                    results.applied.push(op.key);
                }

                if (results.conflicts.length) {
                    // إلغاء الدفعة بالكامل: لا نكتب أي شيء
                    throw Object.assign(new Error('CONFLICT'), { conflicts: results.conflicts });
                }
                tx.set(metaRef, { seq, updatedAt: new Date().toISOString(), lastPushAt: FieldValue.serverTimestamp() }, { merge: true });
                results.cursor = seq;
            });
        } catch (err) {
            if (err?.conflicts) {
                return { ok: true, applied: [], duplicates: [], conflicts: err.conflicts, cursor: 0 };
            }
            if (err?.limitExceeded) {
                return {
                    ok: false, error: 'LIMIT_EXCEEDED',
                    message: 'تجاوزت حد الاشتراك', ...err.limitExceeded,
                    applied: [], duplicates: [], conflicts: [], cursor: 0
                };
            }
            throw new HttpsError('aborted', 'تعذّر تثبيت الدفعة — أعد المحاولة', { reason: String(err?.message || err) });
        }

        await db.collection(`tenants/${slug}/auditLog`).add({
            id: null,
            at: new Date().toISOString(),
            action: 'sync.push',
            by: request.auth.uid,
            detail: `${results.applied.length} عملية، ${results.duplicates.length} مكرّرة`,
            server: true
        }).catch(() => null);

        return { ok: true, ...results };
    });

    const pull = onCall({ region: REGION, memory: '512MiB', timeoutSeconds: 120 }, async request => {
        if (!request.auth) throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول');
        const slug = String(request.data?.tenantId || '');
        const cursor = Number(request.data?.cursor || 0);
        await requireRead(slug, request.auth.uid);

        const changes = [];
        let nextCursor = cursor;
        const limit = 300;
        for (const [store, collectionName] of Object.entries(STORE_COLLECTIONS)) {
            const snap = await db.collection(`tenants/${slug}/${collectionName}`)
                .where('_syncSeq', '>', cursor)
                .orderBy('_syncSeq')
                .limit(limit)
                .get();
            for (const doc of snap.docs) {
                const data = doc.data();
                if (data._syncSeq > nextCursor) nextCursor = data._syncSeq;
                changes.push({
                    store,
                    id: doc.id,
                    data: stripMeta(data),
                    version: data._version || 1,
                    seq: data._syncSeq,
                    deleted: data._deleted === true
                });
            }
        }
        changes.sort((a, b) => (a.seq || 0) - (b.seq || 0));
        return { ok: true, changes: changes.slice(0, 500), cursor: nextCursor };
    });

    return { opsSyncPush: push, opsSyncPull: pull };
}

/**
 * عدّادات الحدود قبل المعاملة. Countable resources: products, branches.
 * monthlyOrders تُحسب من فواتير الشهر الحالي (createdAt).
 */
async function loadLimitCounts(db, slug, limits = {}) {
    const counts = {};
    for (const [key, collectionName] of [['products', 'products'], ['branches', 'branches']]) {
        if (limits[key] === undefined || limits[key] === null) continue;
        try {
            counts[key] = Number((await db.collection(`tenants/${slug}/${collectionName}`).count().get()).data().count || 0);
        } catch (error) {
            // فشل العدّ = فشل مغلق، لا نتجاوز حداً لا نستطيع حسابه
            throw new HttpsError('failed-precondition', `تعذّر حساب حد ${key}`, { reason: String(error?.message || error) });
        }
    }
    if (limits.monthlyOrders !== undefined && limits.monthlyOrders !== null) {
        const now = new Date();
        const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
        try {
            counts.monthlyOrders = Number((await db.collection(`tenants/${slug}/sales`).where('createdAt', '>=', start).count().get()).data().count || 0);
        } catch (error) {
            throw new HttpsError('failed-precondition', 'تعذّر حساب حد الطلبات الشهرية', { reason: String(error?.message || error) });
        }
    }
    return counts;
}

function limitRule(op, existing) {
    if (!op || op.type === 'delete') return null;
    if (op.store === 'products') return { key: 'products' };
    if (op.store === 'branches') return { key: 'branches' };
    if (op.store === 'sales') {
        const at = op.payload?.createdAt || op.payload?.date || op.payload?.issuedAt || new Date().toISOString();
        const month = new Date().toISOString().slice(0, 7);
        return String(at).slice(0, 7) === month ? { key: 'monthlyOrders' } : null;
    }
    return null;
}

function stripMeta(data) {
    const clone = { ...data };
    delete clone._version;
    delete clone._syncSeq;
    delete clone._deleted;
    delete clone._updatedBy;
    delete clone.updatedAt;
    return clone;
}
