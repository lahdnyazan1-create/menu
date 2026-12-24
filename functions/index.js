// ============================================================
//  Lamsa Ops — Cloud Functions
//  ------------------------------------------------------------
//  المبدأ: المحرّك المحاسبي نفسه يعمل على السيرفر (نفس ملفات
//  js/ops/domain) لضمان أن البيع والاسترداد والجرد حركات ذرّية
//  لا يمكن التلاعب بها من المتصفح، وأن الدفاتر تبقى متوازنة.
//
//  الدوال:
//   - opsCommitSale      : تنفيذ فاتورة كاملة (مخزون + قيد + ولاء + توصيل)
//   - opsRunOperation    : عمليات مرخّصة (استرداد، هدر، جرد، تحويل، شراء،
//                          توصيل، وردية، عمولات، إقفال ضريبة)
//   - opsHealth          : فحص صحة سريع للنشر
//
//  الأمان: كل استدعاء يتحقق من هوية المستخدم وعضويته في المستأجر،
//  ومن حدود الخطة قبل تنفيذ أي عملية.
// ============================================================

import { onCall, onRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import {
    commitSale, refundSaleCompletely, recordWaste, stockCount, transferStock,
    createPurchaseOrder, receivePurchaseOrder, receiveDirect, openShift, closeShift,
    updateDeliveryStatus, assignDelivery, settleDriverCash, payDriverCommission,
    settleVat, addInventoryItem
} from './ops/domain/operations.js';
import { checkLimit, subscriptionState } from './ops/domain/subscription.js';
import { gateForOperation } from './platform/licensing.js';
import { createTenantAccess } from './tenant-access.js';
import { createOpsSync } from './ops-sync.js';
import { createPlatformFunctions } from './platform-functions.js';
import { createPublicOrderService, createPublicOrderHandler } from './public-orders.js';
import { createPublicProfileSync } from './public-profile.js';
import { createPublishHandler } from './publishing.js';
import { createBackupUploadHandler } from './backups.js';
import { createMonitoringHandler } from './monitoring.js';

initializeApp();
const db = getFirestore();
const tenantAccess = createTenantAccess({ db });

// ------------------------------------------------------------------
//  طلبات المنيو العام: استقبال سحابي لا يعتمد على سيرفر المطعم
// ------------------------------------------------------------------
function publicOrderRepo() {
    const rateCollection = db.collection('rateLimits');
    return {
        async getTenant(slug) {
            const snap = await db.collection('tenants').doc(slug).get();
            return snap.exists ? snap.data() : null;
        },
        async getSettings(slug) {
            const snap = await db.collection('tenants').doc(slug).collection('settings').doc('ops').get();
            return snap.exists ? snap.data() : {};
        },
        async getPublishedCatalog(slug) {
            const ref = db.collection('tenants').doc(slug);
            const published = await ref.collection('menu_versions').doc('published').get();
            if (published.exists) {
                const data = published.data() || {};
                return {
                    products: Array.isArray(data.catalog?.products) ? data.catalog.products : [],
                    source: 'published',
                    version: data.version ?? data.versionNo ?? null,
                    status: data.status ?? null,
                    unpublished: data.unpublished === true,
                    stale: data.stale === true,
                    active: data.active !== false,
                    publishedAt: data.publishedAt ?? null
                };
            }
            // توافق مؤقت فقط حتى نشر أول كتالوج. المصدر يُسجَّل في كل طلب
            // ولا يصبح النشر الحيّ بديلاً دائماً (سقف زمني + علم صريح).
            const live = await ref.collection('products').get();
            return {
                products: live.docs.map(doc => ({ id: doc.id, ...doc.data() })),
                source: 'live_fallback',
                version: null
            };
        },
        async getOrder(slug, id) {
            const snap = await db.collection('tenants').doc(slug).collection('orders').doc(id).get();
            return snap.exists ? snap.data() : null;
        },
        async createOrderIfAbsent(slug, id, record) {
            const ref = db.collection('tenants').doc(slug).collection('orders').doc(id);
            return db.runTransaction(async transaction => {
                const existing = await transaction.get(ref);
                if (existing.exists) return { created: false, order: existing.data() };
                transaction.set(ref, {
                    ...record,
                    createdAt: FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp()
                });
                return { created: true, order: record };
            });
        },
        async consumeRateLimit({ key, windowSeconds, max, now }) {
            const ref = rateCollection.doc(key);
            const nowMs = now.getTime();
            return db.runTransaction(async transaction => {
                const snap = await transaction.get(ref);
                const data = snap.exists ? snap.data() : null;
                const startMs = data?.windowStart?.toMillis?.() || 0;
                const sameWindow = nowMs - startMs < windowSeconds * 1000;
                const count = sameWindow ? Number(data?.count || 0) : 0;
                if (count >= max) return { allowed: false, count };
                transaction.set(ref, {
                    windowStart: new Date(sameWindow ? startMs : nowMs),
                    count: count + 1,
                    expiresAt: new Date(nowMs + windowSeconds * 2000),
                    updatedAt: FieldValue.serverTimestamp()
                }, { merge: true });
                return { allowed: true, count: count + 1 };
            });
        }
    };
}

const publicOrderService = createPublicOrderService({ repo: publicOrderRepo(), logger });
export const publicOrder = onRequest(
    { region: 'europe-west1', cors: true, invoker: 'public', memory: '256MiB', timeoutSeconds: 30, maxInstances: 20 },
    createPublicOrderHandler({ service: publicOrderService, logger })
);
export const syncPublicProfile = createPublicProfileSync({ logger });

// أسرار الإنتاج: يحقنها Secret Manager في بيئة الدالة فقط عند ربطها
const platformSigningKeySecret = defineSecret('PLATFORM_SIGNING_KEY');
const publishSecret = defineSecret('PUBLISH_SECRET');
const backupUploadSecret = defineSecret('BACKUP_UPLOAD_SECRET');
const monitoringSecret = defineSecret('MONITORING_SECRET');

function secretValue(secretParam) {
    try {
        const value = secretParam.value();
        if (value) return value;
    } catch { /* غير مربوط/غير مهيأ */ }
    return null;
}

// ------------------------------------------------------------------
//  خريطة المجموعات: مفتاح الحالة ↔ اسم المجموعة في Firestore
// ------------------------------------------------------------------
const COLLECTIONS = {
    branches: 'branches',
    members: 'members',
    categories: 'categories',
    products: 'products',
    items: 'inventoryItems',
    levels: 'stockLevels',
    stockMoves: 'stockMoves',
    suppliers: 'suppliers',
    purchaseOrders: 'purchaseOrders',
    recipes: 'recipes',
    accounts: 'accounts',
    journals: 'journals',
    sales: 'sales',
    payments: 'payments',
    refunds: 'refunds',
    customers: 'customers',
    coupons: 'coupons',
    drivers: 'drivers',
    deliveries: 'deliveries',
    sessions: 'sessions',
    zones: 'zones',
    domains: 'domains',
    auditLog: 'auditLog'
};

const DOC_ID_COLLECTIONS = new Set(Object.keys(COLLECTIONS));

function tenantRef(slug) {
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(String(slug || ''))) {
        throw new HttpsError('invalid-argument', 'معرّف المطعم غير صالح');
    }
    return db.collection('tenants').doc(slug);
}

/** التحقق من العضوية والدور */
async function requireMember(uid, slug, roles = ['owner', 'manager', 'cashier', 'accountant', 'storekeeper', 'dispatcher', 'driver']) {
    const userSnap = await db.collection('users').doc(uid).get();
    const user = userSnap.exists ? userSnap.data() : null;
    if (user && user.active === false) throw new HttpsError('permission-denied', 'الحساب موقوف');
    // عزل صارم: دور owner لا يسري إلا على مطعمه المُعلن (أو كمسؤول منصة)
    if (user?.role === 'owner' && (user.tenantId === slug || user.platformAdmin === true)) {
        return { role: 'owner', name: user.name || 'owner', user };
    }

    // عضو فرع/مطعم مسجّل في members
    const memberSnap = await tenantRef(slug).collection('members').where('uid', '==', uid).limit(1).get();
    if (memberSnap.empty) throw new HttpsError('permission-denied', 'لا تملك صلاحية على هذا المطعم');
    const member = memberSnap.docs[0].data();
    if (member.active === false) throw new HttpsError('permission-denied', 'العضوية موقوفة');
    const role = member.role || 'cashier';
    if (roles.length && !roles.includes(role)) throw new HttpsError('permission-denied', `دورك (${role}) لا يسمح بهذه العملية`);
    return { role, name: member.name || user?.name || uid, member };
}

/** تحميل حالة المستأجر كاملة (نفس شكل العميل) */
async function loadState(slug) {
    const ref = tenantRef(slug);
    const tenantSnap = await ref.get();
    if (!tenantSnap.exists) throw new HttpsError('not-found', 'المطعم غير موجود');
    const tenant = { slug, ...tenantSnap.data() };

    const settingsSnap = await ref.collection('settings').doc('ops').get().catch(() => null);
    const settings = settingsSnap?.exists ? settingsSnap.data() : {};

    const loaded = {};
    await Promise.all(Object.entries(COLLECTIONS).map(async ([key, name]) => {
        const snap = await ref.collection(name).get();
        loaded[key] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }));

    return {
        tenant,
        settings,
        ...loaded,
        counters: tenant.counters || {},
        meta: { version: 1, cloud: true, loadedAt: new Date().toISOString() }
    };
}

/**
 * حد الطلبات الشهرية وفق استحقاقات المنصة (وليست نسخة العميل).
 * null/undefined = بلا حد.
 */
function assertMonthlyLimitFromEntitlements(state, limits = {}) {
    const limit = limits.monthlyOrders;
    if (limit === null || limit === undefined) return;
    const month = new Date().toISOString().slice(0, 7);
    const used = (state.sales || []).filter(s => String(s.createdAt || '').startsWith(month)).length;
    if (used + 1 > Number(limit)) {
        throw new HttpsError('resource-exhausted', `تجاوزت حد الطلبات الشهرية في باقتك (${limit})`);
    }
}

/** التأكد من أن الاشتراك نشط وإرجاع معرّف الخطة (للتوافق مع المستأجرين القدامى) */
function assertSubscription(state) {
    const sub = subscriptionState(state.subscription || state.tenant.subscription);
    if (!sub.active) {
        throw new HttpsError('failed-precondition', `الاشتراك غير نشط (${sub.label || sub.status}) — يرجى التجديد`);
    }
    return sub.plan?.id || state.tenant.plan || 'starter';
}

/** حد الطلبات الشهرية في الخطة */
function assertMonthlyOrderLimit(state, planId) {
    const month = new Date().toISOString().slice(0, 7);
    const used = (state.sales || []).filter(s => String(s.createdAt || '').startsWith(month)).length;
    const check = checkLimit(planId, 'monthlyOrders', used + 1);
    if (check.exceeded) {
        throw new HttpsError('resource-exhausted', `تجاوزت حد الطلبات الشهرية في خطتك (${check.limit})`);
    }
}

/** كتابة الفروقات فقط — مع حذف المستندات التي أُزيلت من الحالة */
async function persistState(slug, before, after, { settings = false, counters = true } = {}) {
    const ref = tenantRef(slug);
    let batch = db.batch();
    let ops = 0;
    const flush = async () => {
        if (ops > 0) { await batch.commit(); batch = db.batch(); ops = 0; }
    };
    const push = async (docRef, data, { merge = true } = {}) => {
        batch.set(docRef, data, { merge });
        ops += 1;
        if (ops >= 400) await flush();
    };
    const remove = async (docRef) => {
        batch.delete(docRef);
        ops += 1;
        if (ops >= 400) await flush();
    };

    for (const [key, name] of Object.entries(COLLECTIONS)) {
        if (!DOC_ID_COLLECTIONS.has(key)) continue;
        const beforeMap = new Map((before[key] || []).map(d => [d.id, d]));
        const afterMap = new Map((after[key] || []).filter(d => d && d.id).map(d => [d.id, d]));
        for (const [id, doc] of afterMap) {
            const previous = beforeMap.get(id);
            if (!previous || JSON.stringify(previous) !== JSON.stringify(doc)) {
                await push(ref.collection(name).doc(id), doc);
            }
        }
        for (const id of beforeMap.keys()) {
            if (!afterMap.has(id)) await remove(ref.collection(name).doc(id));
        }
    }

    if (settings) await push(ref.collection('settings').doc('ops'), after.settings || {});
    if (counters) await push(ref, { counters: after.counters || {} });
    await flush();
}

/** تسجيل العملية في سجل التدقيق */
async function auditLog(slug, { uid, name, action, detail, entityId = null }) {
    try {
        await tenantRef(slug).collection('auditLog').add({
            id: null,
            at: new Date().toISOString(),
            action,
            entity: action,
            entityId,
            by: name || uid,
            detail: detail || '',
            server: true
        });
    } catch (err) {
        logger.warn('[ops] audit failed', err?.message);
    }
}

// ------------------------------------------------------------------
//  تنفيذ بيع
// ------------------------------------------------------------------
export const opsCommitSale = onCall({ region: 'europe-west1', memory: '512MiB', timeoutSeconds: 60 }, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول');
    const { slug, draft, options = {} } = request.data || {};
    if (!draft || !Array.isArray(draft.lines) || !draft.lines.length) {
        throw new HttpsError('invalid-argument', 'السلة فارغة');
    }
    if (draft.lines.length > 80) throw new HttpsError('invalid-argument', 'عدد الأسطر كبير جداً');

    const member = await requireMember(request.auth.uid, slug, ['owner', 'manager', 'cashier']);
    // إنفاذ الميزة والصلاحية والترخيص على السيرفر (لا يكفي الدور)
    const access = await tenantAccess.assertAccess(slug, request.auth.uid, {
        permission: 'sales.create', feature: 'sales', write: true
    });
    const state = await loadState(slug);
    assertMonthlyLimitFromEntitlements(state, access.entitlements?.limits || {});

    // إغلاق مسبق للتكرار: نفس saleToken لا يُنفّذ مرتين
    const token = draft.saleToken || options.saleToken;
    if (token) {
        const existing = await tenantRef(slug).collection('sales').where('saleToken', '==', token).limit(1).get();
        if (!existing.empty) {
            const doc = existing.docs[0];
            return { ok: true, duplicate: true, sale: { id: doc.id, ...doc.data() } };
        }
    }

    // فرض عزل الفرع
    const branchId = draft.branchId || state.branches[0]?.id;
    if (!branchId || !state.branches.some(b => b.id === branchId)) {
        throw new HttpsError('invalid-argument', 'الفرع غير معروف');
    }

    let result;
    try {
        result = commitSale(state, { ...draft, branchId }, { by: member.name || request.auth.uid });
    } catch (err) {
        logger.error('[opsCommitSale]', err);
        throw new HttpsError('failed-precondition', err?.message || 'تعذر تنفيذ الفاتورة');
    }

    const sale = { ...result.sale, saleToken: token || null, serverAt: FieldValue.serverTimestamp() };
    result.state.sales = result.state.sales.map(s => (s.id === sale.id ? sale : s));

    await persistState(slug, state, result.state);
    await auditLog(slug, {
        uid: request.auth.uid, name: member.name, action: 'sale.commit',
        entityId: sale.id, detail: `${sale.number} • ${(sale.total / 100).toFixed(2)}`
    });

    return {
        ok: true,
        sale,
        warnings: result.warnings || [],
        totals: result.totals
    };
});

// ------------------------------------------------------------------
//  العمليات المرخّصة
// ------------------------------------------------------------------
const OPERATIONS = {
    'sale.refund': { roles: ['owner', 'manager'], run: (state, p, by) => refundSaleCompletely(state, p.saleId, { amount: p.amount, reason: p.reason, by }) },
    'inventory.waste': { roles: ['owner', 'manager', 'storekeeper'], run: (state, p, by) => recordWaste(state, { ...p, by }) },
    'inventory.count': { roles: ['owner', 'manager', 'storekeeper'], run: (state, p, by) => stockCount(state, { ...p, by }) },
    'inventory.transfer': { roles: ['owner', 'manager'], run: (state, p, by) => transferStock(state, { ...p, by }) },
    'inventory.item.create': { roles: ['owner', 'manager'], run: (state, p, by) =>
        addInventoryItem(state, p.itemDraft || p, { branchId: p.branchId, openingQty: p.openingQty || 0, by }) },
    'purchase.create': { roles: ['owner', 'manager', 'storekeeper'], run: (state, p) => createPurchaseOrder(state, p) },
    'purchase.receive': { roles: ['owner', 'manager', 'storekeeper'], run: (state, p, by) => receivePurchaseOrder(state, p.poId, { ...p, by }) },
    'purchase.direct': { roles: ['owner', 'manager', 'storekeeper'], run: (state, p, by) => receiveDirect(state, { ...p, by }) },
    'shift.open': { roles: ['owner', 'manager', 'cashier'], run: (state, p) => openShift(state, p) },
    'shift.close': { roles: ['owner', 'manager', 'cashier'], run: (state, p, by) => closeShift(state, { ...p, by }) },
    'delivery.assign': { roles: ['owner', 'manager', 'dispatcher'], run: (state, p, by) => assignDelivery(state, { ...p, by }) },
    'delivery.status': { roles: ['owner', 'manager', 'dispatcher', 'driver'], run: (state, p, by) => updateDeliveryStatus(state, { ...p, by }) },
    'driver.settle': { roles: ['owner', 'manager', 'accountant'], run: (state, p, by) => settleDriverCash(state, { ...p, by }) },
    'driver.pay': { roles: ['owner', 'manager', 'accountant'], run: (state, p, by) => payDriverCommission(state, { ...p, by }) },
    'vat.settle': { roles: ['owner', 'accountant'], run: (state, p, by) => settleVat(state, { ...p, by }) }
};

export const opsRunOperation = onCall({ region: 'europe-west1', memory: '512MiB', timeoutSeconds: 60 }, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول');
    const { slug, operation, payload = {} } = request.data || {};
    const spec = OPERATIONS[operation];
    if (!spec) throw new HttpsError('invalid-argument', `عملية غير معروفة: ${operation}`);

    // العضوية للتحقق من الهوية، ثم بوابة العملية (صلاحية + ميزة + ترخيص)
    const member = await requireMember(request.auth.uid, slug, []);
    const gate = gateForOperation(operation);
    if (gate) {
        await tenantAccess.assertAccess(slug, request.auth.uid, {
            permission: gate.permission, feature: gate.feature, write: true
        });
    }
    const state = await loadState(slug);

    let result;
    try {
        result = spec.run(state, payload, member.name || request.auth.uid);
    } catch (err) {
        logger.error('[opsRunOperation]', operation, err);
        throw new HttpsError('failed-precondition', err?.message || 'تعذر تنفيذ العملية');
    }

    await persistState(slug, state, result.state);
    await auditLog(slug, {
        uid: request.auth.uid, name: member.name, action: operation,
        detail: payload.saleId || payload.poId || payload.deliveryId || payload.itemId || ''
    });

    const { state: _omit, ...summary } = result;
    return { ok: true, operation, result: summary };
});

// ------------------------------------------------------------------
//  مزامنة السحابة ووظائف المنصة — نفس طبقة القواعد المختبَرة
// ------------------------------------------------------------------
export const publishMenu = createPublishHandler({ db, getSecret: () => secretValue(publishSecret) });
export const uploadEncryptedBackup = createBackupUploadHandler({
    bucket: getStorage().bucket(),
    getSecret: () => secretValue(backupUploadSecret)
});
export const monitoringHeartbeat = createMonitoringHandler({ db, getSecret: () => secretValue(monitoringSecret) });

const opsSync = createOpsSync({ db, access: tenantAccess });
export const opsSyncPush = opsSync.opsSyncPush;
export const opsSyncPull = opsSync.opsSyncPull;

const platformFunctions = createPlatformFunctions({
    db,
    signingKeySecret: platformSigningKeySecret,
    env: {
        get PLATFORM_SIGNING_KEY() { return secretValue(platformSigningKeySecret); }
    }
});
export const platformOverview = platformFunctions.platformOverview;
export const platformListTenants = platformFunctions.platformListTenants;
export const platformGetTenant = platformFunctions.platformGetTenant;
export const platformCreateTenant = platformFunctions.platformCreateTenant;
export const platformUpdateTenant = platformFunctions.platformUpdateTenant;
export const platformSetLicense = platformFunctions.platformSetLicense;
export const platformSetEntitlements = platformFunctions.platformSetEntitlements;
export const platformSetLimits = platformFunctions.platformSetLimits;
export const platformSetStorage = platformFunctions.platformSetStorage;
export const platformSetStatus = platformFunctions.platformSetStatus;
export const platformListPlans = platformFunctions.platformListPlans;
export const platformSavePlan = platformFunctions.platformSavePlan;
export const platformListAudit = platformFunctions.platformListAudit;
export const platformPushUpdate = platformFunctions.platformPushUpdate;
export const platformListAdmins = platformFunctions.platformListAdmins;
export const platformIssueConfig = platformFunctions.platformIssueConfig;
export const platformInviteOwner = platformFunctions.platformInviteOwner;
export const tenantResolve = platformFunctions.tenantResolve;

// ------------------------------------------------------------------
//  صحة النشر (بدون مصادقة — لا يكشف بيانات)
// ------------------------------------------------------------------
export const opsHealth = onRequest({ region: 'europe-west1', cors: true, invoker: 'public' }, async (req, res) => {
    const started = Date.now();
    try {
        await db.collection('config').doc('health').get();
        res.status(200).json({
            ok: true,
            service: 'lamsa-ops',
            region: 'europe-west1',
            latencyMs: Date.now() - started,
            time: new Date().toISOString()
        });
    } catch (err) {
        logger.error('[opsHealth]', err);
        res.status(503).json({ ok: false, error: 'firestore unavailable' });
    }
});
