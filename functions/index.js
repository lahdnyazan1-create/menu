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

import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { createPlatformFunctions } from './platform-functions.js';
import { createPublicOrderService, createPublicOrderHandler } from './public-orders.js';
import { createPublicProfileSync } from './public-profile.js';
import { createPublishHandler } from './publishing.js';
import { createBackupUploadHandler } from './backups.js';
import { createMonitoringHandler } from './monitoring.js';
import { createOrderDeliveryHandler } from './order-delivery.js';
import { createLicenseHandler } from './licensing.js';
import { createMenuAdminFunctions } from './menu-admin.js';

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
//  أُزيلت كتابة التشغيل السحابية القديمة في V3:
//  opsCommitSale / opsRunOperation / opsSyncPush / opsSyncPull
//  المصدر المعتمد هو SQLite المحلي عبر /api/v1/*. لا مسار كتابة تشغيلية سحابي.
// ------------------------------------------------------------------

// ------------------------------------------------------------------
//  مزامنة السحابة ووظائف المنصة — نفس طبقة القواعد المختبَرة
// ------------------------------------------------------------------
export const publishMenu = createPublishHandler({ db, getSecret: () => secretValue(publishSecret), secrets: [publishSecret] });
// النسخ السحابي معطّل افتراضياً: بيانات المطعم لا تُخزَّن في السحابة.
// لا يُفعَّل إلا بقرار صريح من المالك (LAMSA_CLOUD_BACKUP=1) مع مفتاح سري.
const cloudBackupEnabled = process.env.LAMSA_CLOUD_BACKUP === '1';
export const uploadEncryptedBackup = cloudBackupEnabled
    ? createBackupUploadHandler({
        bucket: getStorage().bucket(),
        getSecret: () => secretValue(backupUploadSecret),
        secrets: [backupUploadSecret]
    })
    : onRequest((req, res) => {
        res.status(410).json({
            ok: false,
            error: 'CLOUD_BACKUP_DISABLED',
            message: 'Lamsa Desktop لا يرفع نسخاً احتياطية إلى السحابة. استخدم نسخاً محلياً مشفّراً.'
        });
    });
export const monitoringHeartbeat = createMonitoringHandler({ db, getSecret: () => secretValue(monitoringSecret), secrets: [monitoringSecret] });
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

// المنيو الإلكتروني المستقل: يعمل بلا Desktop وبلا ترخيص.
const menuAdminFunctions = createMenuAdminFunctions({ db });
export const menuAdminGet = menuAdminFunctions.menuAdminGet;
export const menuAdminSave = menuAdminFunctions.menuAdminSave;
export const menuAdminPublish = menuAdminFunctions.menuAdminPublish;
export const menuAdminVersions = menuAdminFunctions.menuAdminVersions;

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
export const platformSaasOverview = platformFunctions.platformSaasOverview;
export const platformListBranches = platformFunctions.platformListBranches;
export const platformSaveBranch = platformFunctions.platformSaveBranch;
export const platformDeleteBranch = platformFunctions.platformDeleteBranch;
export const platformListMembers = platformFunctions.platformListMembers;
export const platformInviteMember = platformFunctions.platformInviteMember;
export const platformSaveMember = platformFunctions.platformSaveMember;
export const platformRemoveMember = platformFunctions.platformRemoveMember;
export const platformSetSubscription = platformFunctions.platformSetSubscription;
export const platformListInvoices = platformFunctions.platformListInvoices;
export const platformCreateInvoice = platformFunctions.platformCreateInvoice;
export const platformSetInvoiceStatus = platformFunctions.platformSetInvoiceStatus;
export const platformListTemplates = platformFunctions.platformListTemplates;
export const platformSaveTemplate = platformFunctions.platformSaveTemplate;
export const platformAssignTemplate = platformFunctions.platformAssignTemplate;
export const platformGetMenuExperience = platformFunctions.platformGetMenuExperience;
export const platformSaveMenuExperience = platformFunctions.platformSaveMenuExperience;
export const platformListAddons = platformFunctions.platformListAddons;
export const platformSaveAddon = platformFunctions.platformSaveAddon;
export const platformSetTenantAddon = platformFunctions.platformSetTenantAddon;
export const platformListNotifications = platformFunctions.platformListNotifications;
export const platformCreateNotification = platformFunctions.platformCreateNotification;
export const platformMarkNotificationRead = platformFunctions.platformMarkNotificationRead;
export const platformListReleases = platformFunctions.platformListReleases;
export const platformCreateRelease = platformFunctions.platformCreateRelease;
export const platformGetOnboarding = platformFunctions.platformGetOnboarding;
export const platformSetOnboardingStep = platformFunctions.platformSetOnboardingStep;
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
