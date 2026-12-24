// ============================================================
//  دوال منصة Lamsa (Cloud Functions v2)
//  ------------------------------------------------------------
//  - كل دالة إدارية تشترط Custom Claim platformAdmin == true.
//  - تستخدم نفس طبقة القواعد js/platform/api.js المستخدمة في الاختبارات.
//  - لا تُنشئ حسابات بكلمات مرور ثابتة؛ دعوة المالك تصدر رابط تعيين
//    كلمة مرور يُعرض مرة واحدة لمالك المنصة.
//  - توقيع إعداد المطعم يتم بمفتاح خاص في Secret Manager فقط.
// ============================================================

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import {
    createTenant, updateTenant, setLicense, setEntitlements, setLimits,
    setStorage, setTenantStatus, savePlanTemplate, platformOverview,
    buildProvisioningPlan, pushUpdate
} from './platform/api.js';
import { buildActor } from './platform/policy.js';
import { signTenantConfig } from './platform-config.js';
import { DEFAULT_PLANS } from './platform/plans.js';
import { createFirestorePlatformStore } from './platform-store.mjs';
import { createTenantAccess } from './tenant-access.js';
import { resolveMemberPermissions } from './platform/licensing.js';
import { TENANT_ROLES } from './platform/roles.js';
import {
    saasOverview, listBranches, saveBranch, deleteBranch,
    listMembers, saveMember, removeMember,
    setSubscription, listInvoices, createInvoice, setInvoiceStatus,
    listTemplates, saveTemplate, assignTemplate,
    getMenuExperience, saveMenuExperience,
    listAddons, saveAddon, setTenantAddon,
    listNotifications, createNotification, markNotificationRead,
    listReleases, createRelease, getOnboarding, setOnboardingStep
} from './platform/saas.js';

const REGION = 'europe-west1';

function fail(err) {
    if (err?.code && String(err.code).includes('/')) throw err;
    const code = err?.code || 'INTERNAL';
    const map = {
        PERMISSION_DENIED: 'permission-denied',
        FORBIDDEN: 'permission-denied',
        UNAUTHENTICATED: 'unauthenticated',
        INVALID_INPUT: 'invalid-argument',
        TENANT_MISMATCH: 'permission-denied',
        TENANT_INACTIVE: 'failed-precondition',
        LICENSE_INACTIVE: 'failed-precondition'
    };
    throw new HttpsError(map[code] || 'internal', err?.message || 'فشل تنفيذ العملية', { code });
}

export function createPlatformFunctions({ db, env = process.env, signingKeySecret = null }) {
    const store = createFirestorePlatformStore({ db });
    const access = createTenantAccess({ db });

    async function platformActor(request) {
        if (!request.auth) throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول');
        const token = request.auth.token || {};
        const userSnap = await db.doc(`users/${request.auth.uid}`).get();
        const user = userSnap.exists ? userSnap.data() : {};
        const isAdmin = token.platformAdmin === true || user.platformAdmin === true;
        if (!isAdmin) throw new HttpsError('permission-denied', 'هذه اللوحة لمالك المنصة فقط');
        if (user.active === false) throw new HttpsError('permission-denied', 'الحساب موقوف');
        return {
            actor: buildActor({
                uid: request.auth.uid,
                userDoc: { ...user, platformAdmin: true },
                platformAdmin: true,
                platformRole: token.platformRole || user.platformRole || 'platform_admin'
            }),
            user
        };
    }

    function callable(name, handler, options = {}) {
        return onCall({ region: REGION, memory: '256MiB', timeoutSeconds: 60, ...options }, async request => {
            try {
                const result = await handler(request);
                return { ok: true, ...result };
            } catch (err) {
                fail(err);
            }
        });
    }

    const functions = {
        platformOverview: callable('platformOverview', async request => {
            const { actor } = await platformActor(request);
            const overview = await platformOverview({ actor, store });
            return { overview };
        }),

        platformListTenants: callable('platformListTenants', async request => {
            const { actor } = await platformActor(request);
            await platformOverview({ actor, store }); // يتحقق من صلاحية العرض
            const tenants = await store.listTenants();
            return {
                tenants: tenants.map(t => ({
                    ...t,
                    provisioning: t.provisioning || null,
                    health: t.health || null
                }))
            };
        }),

        platformGetTenant: callable('platformGetTenant', async request => {
            const { actor } = await platformActor(request);
            await platformOverview({ actor, store });
            const tenantId = String(request.data?.tenantId || '');
            const tenant = await store.getTenant(tenantId);
            if (!tenant) throw new HttpsError('not-found', 'المطعم غير موجود');
            const plan = await store.getPlan(tenant.planId) || DEFAULT_PLANS[tenant.planId] || null;
            return { tenant, manifest: buildProvisioningPlan({ tenant, plan }) };
        }),

        platformCreateTenant: callable('platformCreateTenant', async request => {
            const { actor } = await platformActor(request);
            const tenant = await createTenant({ actor, store, input: request.data?.input || {} });
            return { tenant };
        }),

        platformUpdateTenant: callable('platformUpdateTenant', async request => {
            const { actor } = await platformActor(request);
            const tenant = await updateTenant({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                patch: request.data?.patch || {}
            });
            return { tenant };
        }),

        platformSetLicense: callable('platformSetLicense', async request => {
            const { actor } = await platformActor(request);
            const tenant = await setLicense({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                license: request.data?.license || {}
            });
            return { tenant };
        }),

        platformSetEntitlements: callable('platformSetEntitlements', async request => {
            const { actor } = await platformActor(request);
            const tenant = await setEntitlements({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                features: request.data?.features || {}
            });
            return { tenant };
        }),

        platformSetLimits: callable('platformSetLimits', async request => {
            const { actor } = await platformActor(request);
            const tenant = await setLimits({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                limits: request.data?.limits || {}
            });
            return { tenant };
        }),

        platformSetStorage: callable('platformSetStorage', async request => {
            const { actor } = await platformActor(request);
            const tenant = await setStorage({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                storage: request.data?.storage || {}
            });
            return { tenant };
        }),

        platformSetStatus: callable('platformSetStatus', async request => {
            const { actor } = await platformActor(request);
            const tenant = await setTenantStatus({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                status: String(request.data?.status || ''),
                note: String(request.data?.note || '')
            });
            return { tenant };
        }),

        platformListPlans: callable('platformListPlans', async request => {
            const { actor } = await platformActor(request);
            await platformOverview({ actor, store });
            const plans = await store.listPlans();
            return { plans: plans.length ? plans : Object.values(DEFAULT_PLANS) };
        }),

        platformSavePlan: callable('platformSavePlan', async request => {
            const { actor } = await platformActor(request);
            const plan = await savePlanTemplate({ actor, store, plan: request.data?.plan || {} });
            return { plan };
        }),

        platformPushUpdate: callable('platformPushUpdate', async request => {
            const { actor } = await platformActor(request);
            const result = await pushUpdate({
                actor, store,
                targetVersion: String(request.data?.targetVersion || ''),
                channel: String(request.data?.channel || 'stable'),
                tenantIds: Array.isArray(request.data?.tenantIds) ? request.data.tenantIds : null,
                migrations: Array.isArray(request.data?.migrations) ? request.data.migrations : []
            });
            return result;
        }),

        platformListAudit: callable('platformListAudit', async request => {
            const { actor } = await platformActor(request);
            // صلاحية العرض كافية للقراءة؛ التدقيق التفصيلي يتطلب platform.audit.view
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.audit.view' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            const entries = await store.listAudit({
                limit: Math.min(Number(request.data?.limit) || 200, 500),
                tenantId: request.data?.tenantId || null
            });
            return { entries };
        }),

        platformListAdmins: callable('platformListAdmins', async request => {
            const { actor } = await platformActor(request);
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.tenants.manage' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            return { admins: await store.listAdmins() };
        }),

        /**
         * إصدار إعداد مطعم موقّع لخدمة المطعم المحلية.
         * المفتاح الخاص في Secret Manager (PLATFORM_SIGNING_KEY) ولا يخرج للعميل.
         */
        platformIssueConfig: callable('platformIssueConfig', async request => {
            const { actor } = await platformActor(request);
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.storage.manage' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            const tenantId = String(request.data?.tenantId || '');
            const tenant = await store.getTenant(tenantId);
            if (!tenant) throw new HttpsError('not-found', 'المطعم غير موجود');
            const plan = await store.getPlan(tenant.planId) || DEFAULT_PLANS[tenant.planId] || DEFAULT_PLANS.starter;
            const privateKey = env.PLATFORM_SIGNING_KEY;
            if (!privateKey) {
                throw new HttpsError('failed-precondition', 'مفتاح توقيع المنصة غير مُعد (Secret: PLATFORM_SIGNING_KEY)');
            }
            const config = signTenantConfig({
                version: 1,
                tenantId,
                issuedAt: new Date().toISOString(),
                plan,
                tenant: {
                    id: tenant.id,
                    name: tenant.name,
                    status: tenant.status,
                    license: tenant.license,
                    features: tenant.features || {},
                    limits: tenant.limits || {},
                    storage: tenant.storage || { mode: 'cloud' },
                    branding: tenant.branding || null,
                    version: tenant.version || null
                }
            }, privateKey);
            await store.appendAudit({
                id: `log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                at: new Date().toISOString(),
                actor: actor.uid,
                action: 'config.issue',
                tenantId,
                detail: 'إصدار إعداد موقّع'
            });
            return { config };
        }, signingKeySecret ? { secrets: [signingKeySecret] } : {}),

        /**
         * دعوة مالك المطعم: ينشئ حساب مصادقة + عضوية مالك، ويعيد رابط
         * تعيين كلمة المرور مرة واحدة لتسليمه للمالك. لا كلمات مرور ثابتة.
         */
        platformInviteOwner: callable('platformInviteOwner', async request => {
            const { actor } = await platformActor(request);
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.tenants.manage' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            const tenantId = String(request.data?.tenantId || '');
            const email = String(request.data?.email || '').trim().toLowerCase();
            const name = String(request.data?.name || '').slice(0, 80);
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpsError('invalid-argument', 'بريد غير صالح');
            const tenant = await store.getTenant(tenantId);
            if (!tenant) throw new HttpsError('not-found', 'المطعم غير موجود');

            const auth = getAuth();
            let userRecord;
            try {
                userRecord = await auth.getUserByEmail(email);
            } catch {
                userRecord = await auth.createUser({ email, displayName: name || email, disabled: false });
            }
            const memberRef = db.doc(`tenants/${tenantId}/members/${userRecord.uid}`);
            const existing = await memberRef.get();
            if (existing.exists && existing.data().role === 'owner') {
                throw new HttpsError('already-exists', 'لهذا المطعم مالك مسجّل بهذا البريد');
            }
            await db.doc(`users/${userRecord.uid}`).set({
                name: name || email,
                email,
                active: true,
                tenantId,
                role: 'owner',
                permissions: ['*'],
                updatedAt: new Date().toISOString()
            }, { merge: true });
            await memberRef.set({
                uid: userRecord.uid,
                email,
                name: name || email,
                role: 'owner',
                permissions: ['*'],
                active: true,
                createdAt: new Date().toISOString()
            });
            const resetLink = await auth.generatePasswordResetLink(email);
            await store.appendAudit({
                id: `log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                at: new Date().toISOString(),
                actor: actor.uid,
                action: 'owner.invite',
                tenantId,
                detail: `دعوة مالك: ${email}`
            });
            return { uid: userRecord.uid, resetLink };
        }),

        /** أجهزة المطعم المسجلة سحابياً (لتشخيص الإلغاء والدعم). */
        platformListDevices: callable('platformListDevices', async request => {
            const { actor } = await platformActor(request);
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.devices.view' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            const tenantId = String(request.data?.tenantId || '');
            if (!tenantId) throw Object.assign(new Error('المطعم مطلوب'), { code: 'INVALID_INPUT' });
            const snap = await db.collection('tenants').doc(tenantId).collection('devices').limit(200).get();
            return {
                devices: snap.docs.map(doc => ({ installationId: doc.id, ...doc.data() })).sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''))),
                actor: actor.uid
            };
        }),

        /** إلغاء جهاز (revocation) — يصبح للقراءة فقط عند أول تحديث ترخيص. */
        platformRevokeDevice: callable('platformRevokeDevice', async request => {
            const { actor } = await platformActor(request);
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.devices.manage' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            const tenantId = String(request.data?.tenantId || '');
            const installationId = String(request.data?.installationId || '');
            if (!tenantId || !installationId) {
                throw Object.assign(new Error('tenantId و installationId مطلوبان'), { code: 'INVALID_INPUT' });
            }
            const ref = db.collection('tenants').doc(tenantId).collection('devices').doc(installationId);
            const snap = await ref.get();
            if (!snap.exists) throw Object.assign(new Error('الجهاز غير مسجل'), { code: 'NOT_FOUND', status: 404 });
            const at = new Date().toISOString();
            await ref.set({
                status: 'revoked', revokedAt: at,
                revokeReason: String(request.data?.reason || '').slice(0, 200)
            }, { merge: true });
            await store.appendAudit({
                id: `log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                at, actor: actor.uid, action: 'device.revoke', tenantId,
                detail: `إلغاء جهاز: ${installationId}`
            });
            return { installationId, status: 'revoked', revokedAt: at };
        }),

        // ---------------- SaaS: فروع/مستخدمون/فوترة/قوالب/إضافات/إشعارات ----------------
        platformSaasOverview: callable('platformSaasOverview', async request => {
            const { actor } = await platformActor(request);
            return { overview: await saasOverview({ actor, store }) };
        }),

        platformListBranches: callable('platformListBranches', async request => {
            const { actor } = await platformActor(request);
            return { branches: await listBranches({ actor, store, tenantId: String(request.data?.tenantId || '') }) };
        }),

        platformSaveBranch: callable('platformSaveBranch', async request => {
            const { actor } = await platformActor(request);
            return { branch: await saveBranch({ actor, store, tenantId: String(request.data?.tenantId || ''), branch: request.data?.branch || {} }) };
        }),

        platformDeleteBranch: callable('platformDeleteBranch', async request => {
            const { actor } = await platformActor(request);
            return deleteBranch({ actor, store, tenantId: String(request.data?.tenantId || ''), branchId: String(request.data?.branchId || '') });
        }),

        platformListMembers: callable('platformListMembers', async request => {
            const { actor } = await platformActor(request);
            return { members: await listMembers({ actor, store, tenantId: String(request.data?.tenantId || '') }) };
        }),

        /** دعوة عضو فريق: ينشئ حساب مصادقة + عضوية بدور وصلاحيات محسوبة على السيرفر. */
        platformInviteMember: callable('platformInviteMember', async request => {
            const { actor } = await platformActor(request);
            const { authorizePlatform } = await import('./platform/policy.js');
            const check = authorizePlatform({ actor, permission: 'platform.tenants.manage' });
            if (!check.allowed) throw new HttpsError('permission-denied', check.reason);
            const tenantId = String(request.data?.tenantId || '');
            const email = String(request.data?.email || '').trim().toLowerCase();
            const name = String(request.data?.name || '').slice(0, 80);
            const role = String(request.data?.role || 'cashier');
            const permissions = Array.isArray(request.data?.permissions) ? request.data.permissions : null;
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpsError('invalid-argument', 'بريد المستخدم غير صالح');
            if (!TENANT_ROLES[role]) throw new HttpsError('invalid-argument', 'دور المستخدم غير معروف');
            const tenant = await store.getTenant(tenantId);
            if (!tenant) throw new HttpsError('not-found', 'المطعم غير موجود');
            const currentMembers = await store.listMembers(tenantId);
            if (!currentMembers.some(item => item.email === email)) {
                const plan = await store.getPlan(tenant.planId);
                const limit = Number(tenant.limits?.users ?? plan?.limits?.users ?? 0);
                if (limit && currentMembers.filter(item => item.active !== false).length >= limit) {
                    throw new HttpsError('failed-precondition', `حد المستخدمين في الباقة (${limit}) مكتمل`);
                }
            }
            const auth = getAuth();
            let userRecord;
            try { userRecord = await auth.getUserByEmail(email); }
            catch { userRecord = await auth.createUser({ email, displayName: name || email, disabled: false }); }
            const userRef = db.doc(`users/${userRecord.uid}`);
            const userSnap = await userRef.get();
            const existingUser = userSnap.exists ? userSnap.data() : {};
            if (existingUser.tenantId && existingUser.tenantId !== tenantId) {
                throw new HttpsError('failed-precondition', 'هذا البريد مرتبط بمطعم آخر');
            }
            const userPatch = {
                name: name || existingUser.name || email,
                email,
                active: true,
                tenantId,
                role,
                updatedAt: new Date().toISOString()
            };
            if (Array.isArray(permissions)) userPatch.permissions = permissions;
            await userRef.set(userPatch, { merge: true });
            const member = await saveMember({
                actor, store, tenantId,
                member: { uid: userRecord.uid, name: name || existingUser.name || email.split('@')[0], email, role, permissions, active: true }
            });
            const resetLink = await auth.generatePasswordResetLink(email);
            return { member, resetLink };
        }),

        platformSaveMember: callable('platformSaveMember', async request => {
            const { actor } = await platformActor(request);
            const member = await saveMember({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                member: request.data?.member || {}
            });
            return { member };
        }),

        platformRemoveMember: callable('platformRemoveMember', async request => {
            const { actor } = await platformActor(request);
            return removeMember({ actor, store, tenantId: String(request.data?.tenantId || ''), uid: String(request.data?.uid || '') });
        }),

        platformSetSubscription: callable('platformSetSubscription', async request => {
            const { actor } = await platformActor(request);
            return { tenant: await setSubscription({ actor, store, tenantId: String(request.data?.tenantId || ''), subscription: request.data?.subscription || {} }) };
        }),

        platformListInvoices: callable('platformListInvoices', async request => {
            const { actor } = await platformActor(request);
            return { invoices: await listInvoices({ actor, store, tenantId: request.data?.tenantId || null, limit: request.data?.limit || 200 }) };
        }),

        platformCreateInvoice: callable('platformCreateInvoice', async request => {
            const { actor } = await platformActor(request);
            return { invoice: await createInvoice({ actor, store, tenantId: String(request.data?.tenantId || ''), invoice: request.data?.invoice || {} }) };
        }),

        platformSetInvoiceStatus: callable('platformSetInvoiceStatus', async request => {
            const { actor } = await platformActor(request);
            return { invoice: await setInvoiceStatus({ actor, store, invoiceId: String(request.data?.invoiceId || ''), status: String(request.data?.status || ''), method: request.data?.method || null, reference: request.data?.reference || null }) };
        }),

        platformListTemplates: callable('platformListTemplates', async request => {
            const { actor } = await platformActor(request);
            return { templates: await listTemplates({ actor, store }) };
        }),

        platformSaveTemplate: callable('platformSaveTemplate', async request => {
            const { actor } = await platformActor(request);
            return { template: await saveTemplate({ actor, store, template: request.data?.template || {} }) };
        }),

        platformAssignTemplate: callable('platformAssignTemplate', async request => {
            const { actor } = await platformActor(request);
            return { tenant: await assignTemplate({ actor, store, tenantId: String(request.data?.tenantId || ''), templateId: String(request.data?.templateId || '') }) };
        }),

        platformGetMenuExperience: callable('platformGetMenuExperience', async request => {
            const { actor } = await platformActor(request);
            return getMenuExperience({ actor, store, tenantId: String(request.data?.tenantId || '') });
        }),

        platformSaveMenuExperience: callable('platformSaveMenuExperience', async request => {
            const { actor } = await platformActor(request);
            return { tenant: await saveMenuExperience({ actor, store, tenantId: String(request.data?.tenantId || ''), experience: request.data?.experience || {} }) };
        }),

        platformListAddons: callable('platformListAddons', async request => {
            const { actor } = await platformActor(request);
            return { addons: await listAddons({ actor, store }) };
        }),

        platformSaveAddon: callable('platformSaveAddon', async request => {
            const { actor } = await platformActor(request);
            return { addon: await saveAddon({ actor, store, addon: request.data?.addon || {} }) };
        }),

        platformSetTenantAddon: callable('platformSetTenantAddon', async request => {
            const { actor } = await platformActor(request);
            return { tenant: await setTenantAddon({ actor, store, tenantId: String(request.data?.tenantId || ''), addonId: String(request.data?.addonId || ''), enabled: request.data?.enabled === true }) };
        }),

        platformListNotifications: callable('platformListNotifications', async request => {
            const { actor } = await platformActor(request);
            return { notifications: await listNotifications({ actor, store, limit: request.data?.limit || 100, tenantId: request.data?.tenantId || null }) };
        }),

        platformCreateNotification: callable('platformCreateNotification', async request => {
            const { actor } = await platformActor(request);
            return { notification: await createNotification({ actor, store, notification: request.data?.notification || {} }) };
        }),

        platformMarkNotificationRead: callable('platformMarkNotificationRead', async request => {
            const { actor } = await platformActor(request);
            return { notification: await markNotificationRead({ actor, store, notificationId: String(request.data?.notificationId || '') }) };
        }),

        platformListReleases: callable('platformListReleases', async request => {
            const { actor } = await platformActor(request);
            return { releases: await listReleases({ actor, store, limit: request.data?.limit || 50 }) };
        }),

        platformCreateRelease: callable('platformCreateRelease', async request => {
            const { actor } = await platformActor(request);
            return { release: await createRelease({ actor, store, release: request.data?.release || {} }) };
        }),

        platformGetOnboarding: callable('platformGetOnboarding', async request => {
            const { actor } = await platformActor(request);
            return await getOnboarding({ actor, store, tenantId: String(request.data?.tenantId || '') });
        }),

        platformSetOnboardingStep: callable('platformSetOnboardingStep', async request => {
            const { actor } = await platformActor(request);
            return await setOnboardingStep({
                actor, store,
                tenantId: String(request.data?.tenantId || ''),
                stepId: String(request.data?.stepId || ''),
                done: request.data?.done === true
            });
        }),

        /**
         * حلّ هوية المطعم لتطبيق التشغيل: الهوية + الميزات + صلاحيات العضو.
         * لا تُرجع أي أسرار أو صلاحيات من العميل.
         */
        tenantResolve: onCall({ region: REGION, memory: '256MiB' }, async request => {
            try {
                if (!request.auth) throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول');
                const tenantId = String(request.data?.tenantId || '');
                const { tenant, entitlements, actor, plan } = await access.assertAccess(tenantId, request.auth.uid, {
                    permission: null, feature: null, write: false
                });
                const resolved = entitlements || {};
                const memberSnap = await db.doc(`tenants/${tenantId}/members/${request.auth.uid}`).get();
                const member = memberSnap.exists ? memberSnap.data() : null;
                return {
                    ok: true,
                    tenantId,
                    name: tenant.name || tenantId,
                    branding: tenant.branding || {},
                    storage: tenant.storage || { mode: 'cloud' },
                    version: tenant.version || null,
                    plan: { id: plan?.id || null, name: plan?.name || null },
                    license: resolved.license || null,
                    features: resolved.enabled || [],
                    featureFlags: resolved.features || {},
                    limits: resolved.limits || {},
                    writable: resolved.writable !== false,
                    permissions: member?.role === 'owner'
                        ? ['*']
                        : resolveMemberPermissions({ role: member?.role || 'cashier', customRoles: tenant.customRoles || [], scope: 'tenant' }),
                    role: member?.role || null,
                    user: { uid: request.auth.uid, email: request.auth.token.email || null, name: member?.name || request.auth.token.name || null }
                };
            } catch (err) {
                fail(err);
            }
        })
    };

    return functions;
}
