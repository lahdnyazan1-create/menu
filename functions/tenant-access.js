// ============================================================
//  إنفاذ الوصول للمستأجر على السيرفر (Cloud Functions)
//  يقرأ الترخيص والميزات والحدود من سجل المنصة، والعضوية والصلاحيات
//  من مستند العضوية — ولا يثق بأي قيمة قادمة من الواجهة.
// ============================================================

import { HttpsError } from 'firebase-functions/v2/https';
import { buildActor, authorizeTenant } from './platform/policy.js';
import { DEFAULT_PLANS } from './platform/plans.js';

const TENANT_FIELDS = ['status', 'active', 'planId', 'plan', 'subscription', 'license', 'features', 'limits', 'storage', 'version', 'branding', 'contact', 'name'];

export function createTenantAccess({ db }) {
    async function loadPlan(tenant) {
        const planId = tenant.planId || tenant.plan?.id || tenant.plan || 'starter';
        const snap = await db.doc('platformConfig/plans').get().catch(() => null);
        const items = snap?.exists ? (snap.data().items || {}) : {};
        return items[planId] || DEFAULT_PLANS[planId] || DEFAULT_PLANS.starter;
    }

    /** حالة المطعم: سجل المنصة أولاً ثم بطاقة المطعم القديمة */
    async function loadTenant(slug) {
        const [platformSnap, legacySnap] = await Promise.all([
            db.doc(`platformTenants/${slug}`).get(),
            db.doc(`tenants/${slug}`).get()
        ]);
        if (!platformSnap.exists && !legacySnap.exists) throw new HttpsError('not-found', 'المطعم غير موجود');
        const platform = platformSnap.exists ? platformSnap.data() : {};
        const legacy = legacySnap.exists ? legacySnap.data() : {};
        const tenant = { id: slug, slug };
        for (const field of TENANT_FIELDS) {
            if (platform[field] !== undefined) tenant[field] = platform[field];
            else if (legacy[field] !== undefined) tenant[field] = legacy[field];
        }
        if (tenant.active === false && tenant.status === undefined) tenant.status = 'suspended';
        if (tenant.status === undefined) tenant.status = tenant.active === false ? 'suspended' : 'active';
        return { tenant, platform, legacy, source: platformSnap.exists ? 'platform' : 'legacy' };
    }

    async function loadActor(uid, { requirePlatformAdmin = false } = {}) {
        const [userSnap, memberSnap] = await Promise.all([
            db.doc(`users/${uid}`).get(),
            Promise.resolve(null)
        ]);
        const user = userSnap.exists ? userSnap.data() : {};
        if (user.active === false) throw new HttpsError('permission-denied', 'الحساب موقوف');
        void memberSnap;
        return buildActor({
            uid,
            userDoc: user,
            platformAdmin: user.platformAdmin === true,
            platformRole: user.platformRole || null,
            requirePlatformAdmin
        });
    }

    /**
     * التحقق الكامل: عضوية + صلاحية + ميزة + ترخيص.
     * write=true يمنع العمل بعد انتهاء الترخيص.
     */
    async function assertAccess(slug, uid, { permission = null, feature = null, write = true } = {}) {
        const { tenant, platform } = await loadTenant(slug);
        const actor = await loadActor(uid);
        const memberSnap = await db.doc(`tenants/${slug}/members/${uid}`).get();
        const isPlatformAdmin = actor.platformAdmin === true;
        let memberDoc = memberSnap.exists ? memberSnap.data() : null;
        // مالك/مدير قديم مسجّل في users بدون عضوية
        if (!memberDoc && !isPlatformAdmin) {
            const userSnap = await db.doc(`users/${uid}`).get();
            const user = userSnap.exists ? userSnap.data() : {};
            if (user.role && (!user.tenantId || user.tenantId === slug)) {
                memberDoc = { role: user.role, permissions: user.role === 'owner' ? ['*'] : undefined, active: user.active !== false };
            }
        }
        const memberActor = buildActor({
            uid,
            userDoc: actor.userDoc,
            memberDoc: memberDoc ? { ...memberDoc, tenantId: slug } : null,
            platformAdmin: isPlatformAdmin,
            platformRole: actor.platformRole
        });
        const plan = await loadPlan(tenant);
        const withRoles = { ...tenant, customRoles: platform.customRoles || tenant.customRoles || [] };
        const result = authorizeTenant({
            actor: memberActor,
            tenant: withRoles,
            tenantId: slug,
            plans: { [plan.id]: plan },
            permission,
            feature,
            write,
            requireEntitlement: !isPlatformAdmin
        });
        if (!result.allowed) {
            throw new HttpsError('permission-denied', result.reason || 'غير مصرّح', {
                code: result.code, permission, feature
            });
        }
        return {
            tenant: withRoles, platform, plan, actor: memberActor,
            entitlements: result.entitlements || null,
            permissions: result.permissions || [],
            memberDoc
        };
    }

    return { loadTenant, loadActor, assertAccess, loadPlan };
}
