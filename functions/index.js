// ============================================================
//  Lamsa Ops — Cloud Functions
//  ------------------------------------------------------------
//  المبدأ: المحرّك المحاسبي نفسه يعمل على السيرفر (نفس ملفات
//  js/ops/domain) لضمان أن البيع والاسترداد والجرد حركات ذرّية
//  لا يمكن التلاعب بها من المتصفح، وأن الدفاتر تبقى متوازنة.
//
//  V3 — Local-First: لا توجد دوال كتابة تشغيلية سحابية.
//  الدوال الحالية: منيو عام/طلبات، نشر، ترخيص/أجهزة، نسخ مشفرة، مراقبة.
//   - opsHealth          : فحص صحة سريع للنشر
//
//  الأمان: كل استدعاء يتحقق من هوية المستخدم وعضويته في المستأجر،
//  ومن حدود الخطة قبل تنفيذ أي عملية.
// ============================================================

import { onRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { checkLimit, subscriptionState } from './ops/domain/subscription.js';
import { createPlatformFunctions } from './platform-functions.js';
import { createPublicOrderService, createPublicOrderHandler } from './public-orders.js';
import { createPublicProfileSync } from './public-profile.js';
import { createPublishHandler } from './publishing.js';
import { createBackupUploadHandler } from './backups.js';
import { createMonitoringHandler } from './monitoring.js';
import { createOrderDeliveryHandler } from './order-delivery.js';
import { createLicenseHandler } from './licensing.js';

initializeApp();
const db = getFirestore();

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
            // لا قراءة حية لبيانات المطعم: المنيو العام يعرض النسخة المنشورة فقط.
            return { products: [], source: 'missing', version: null, active: false };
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
const deliverySecret = defineSecret('DELIVERY_SECRET');
const licenseSecret = defineSecret('LICENSE_SECRET');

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
//  أُزيلت كتابة التشغيل السحابية القديمة في V3:
//  opsCommitSale / opsRunOperation / opsSyncPush / opsSyncPull
//  المصدر المعتمد هو SQLite المحلي عبر /api/v1/*. لا مسار كتابة تشغيلية سحابي.
// ------------------------------------------------------------------

// ------------------------------------------------------------------
//  مزامنة السحابة ووظائف المنصة — نفس طبقة القواعد المختبَرة
// ------------------------------------------------------------------
export const publishMenu = createPublishHandler({ db, getSecret: () => secretValue(publishSecret) });
export const uploadEncryptedBackup = createBackupUploadHandler({
    bucket: getStorage().bucket(),
    getSecret: () => secretValue(backupUploadSecret)
});
export const monitoringHeartbeat = createMonitoringHandler({ db, getSecret: () => secretValue(monitoringSecret) });
export const orderDelivery = createOrderDeliveryHandler({
    db,
    getSecret: () => secretValue(deliverySecret),
    secrets: [deliverySecret]
});
export const licenseStatus = createLicenseHandler({
    db,
    getSecret: () => secretValue(licenseSecret),
    secrets: [licenseSecret]
});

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
export const platformListDevices = platformFunctions.platformListDevices;
export const platformRevokeDevice = platformFunctions.platformRevokeDevice;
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
