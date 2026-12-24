// ============================================================
//  Lamsa Platform — محرك السياسة (Policy Engine)
//  نقطة تحقق واحدة يستخدمها كل endpoint سحابي:
//    هوية → عضوية → عزل مستأجر → حالة المطعم → ترخيص → ميزة → صلاحية
//  كل المدخلات تُبنى على السيرفر من Firestore، وما ترسله الواجهة
//  يُعامل كطلب فقط (لا يُقبل كدليل على الصلاحية).
// ============================================================

import { resolveEntitlements, checkAccess, resolveMemberPermissions, hasFeature } from './licensing.js';
import { validatePermissions } from './roles.js';
import { PLATFORM_PERMISSIONS, hasPermission, resolveRolePermissions } from './roles.js';

export const DENY = {
    UNAUTHENTICATED: 'UNAUTHENTICATED',
    FORBIDDEN: 'FORBIDDEN',
    TENANT_MISMATCH: 'TENANT_MISMATCH',
    TENANT_INACTIVE: 'TENANT_INACTIVE',
    LICENSE_INACTIVE: 'LICENSE_INACTIVE',
    FEATURE_NOT_ENTITLED: 'FEATURE_NOT_ENTITLED',
    PERMISSION_DENIED: 'PERMISSION_DENIED',
    MEMBERSHIP_INACTIVE: 'MEMBERSHIP_INACTIVE',
    INVALID_INPUT: 'INVALID_INPUT'
};

export class PolicyError extends Error {
    constructor(code, message, details = {}) {
        super(message || code);
        this.name = 'PolicyError';
        this.code = code;
        this.details = details;
    }
}

function deny(code, message, extra = {}) {
    return { allowed: false, code, reason: message, ...extra };
}

/**
 * بناء هوية موثوقة من مستندات Firestore (أو ما يعادلها في الاختبارات).
 * platformAdmin: مستند users/{uid}.platformAdmin === true أو custom claim.
 */
export function buildActor({ uid, userDoc = null, memberDoc = null, platformAdmin = false, platformRole = null } = {}) {
    if (!uid) return { authenticated: false, uid: null, memberships: [] };
    const actorPlatformRole = platformRole || userDoc?.platformRole || (userDoc?.role === 'owner' ? 'platform_owner' : null);
    const isPlatformAdmin = platformAdmin === true || userDoc?.platformAdmin === true;
    const membership = memberDoc
        ? {
            tenantId: memberDoc.tenantId || memberDoc.tenant || null,
            role: memberDoc.role || 'cashier',
            active: memberDoc.active !== false,
            customRole: memberDoc.customRole || null,
            permissions: Array.isArray(memberDoc.permissions) ? memberDoc.permissions : null
        }
        : null;
    if (!membership && userDoc?.tenantId) {
        // توافق مع النموذج القديم: users/{uid} يحمل tenantId ودوراً
        return {
            authenticated: true,
            uid,
            platformAdmin: isPlatformAdmin,
            platformRole: actorPlatformRole,
            memberships: [{
                tenantId: userDoc.tenantId,
                role: userDoc.role || 'manager',
                active: userDoc.active !== false,
                customRole: null
            }]
        };
    }
    return {
        authenticated: true,
        uid,
        platformAdmin: isPlatformAdmin,
        platformRole: actorPlatformRole,
        memberships: membership ? [membership] : []
    };
}

export function actorMembership(actor, tenantId) {
    if (!actor?.authenticated) return null;
    return (actor.memberships || []).find(m => m.tenantId === tenantId) || null;
}

/**
 * تحقق من صلاحية منصة (لوحة المالك).
 * لا تعتمد أبداً على الدور القادم من الواجهة — يُحسب من مستند المستخدم.
 */
export function authorizePlatform({ actor, permission, platformPermission } = {}) {
    if (!actor?.authenticated) return deny(DENY.UNAUTHENTICATED, 'يجب تسجيل الدخول');
    if (!actor.platformAdmin) return deny(DENY.FORBIDDEN, 'هذه العملية متاحة لمالك/مسؤول المنصة فقط');
    const permissions = resolveRolePermissions({ role: actor.platformRole || 'platform_support', scope: 'platform' });
    const required = platformPermission || permission;
    if (required && !PLATFORM_PERMISSIONS.includes(required)) {
        return deny(DENY.INVALID_INPUT, 'صلاحية منصة غير معروفة');
    }
    if (!hasPermission(permissions, required)) {
        return deny(DENY.PERMISSION_DENIED, 'دورك في المنصة لا يسمح بهذه العملية', { permissions });
    }
    return { allowed: true, permissions };
}

/**
 * تحقق من وصول عضو مطعم لعملية معيّنة.
 * خيارات: write (افتراضي true) — القراءة مسموحة حتى بعد انتهاء الترخيص
 * بشرط بقاء العضوية والصلاحية، أما الكتابة فتتطلب ترخيصاً نشطاً.
 */
export function authorizeTenant({
    actor,
    tenant,
    tenantId,
    plans,
    permission = null,
    feature = null,
    write = true,
    now = Date.now(),
    requireEntitlement = true
} = {}) {
    if (!actor?.authenticated) return deny(DENY.UNAUTHENTICATED, 'يجب تسجيل الدخول');
    if (!tenant) return deny(DENY.INVALID_INPUT, 'المطعم غير موجود');

    const requestedTenant = tenantId || tenant.id || tenant.slug;
    const tenantKey = tenant.id || tenant.slug;
    // عزل المستأجرين: لا يمكن لعضو مطعم العمل على مطعم آخر حتى لو أرسل معرّفه
    if (requestedTenant && tenantKey && requestedTenant !== tenantKey) {
        return deny(DENY.TENANT_MISMATCH, 'المستأجر المطلوب لا يطابق المطعم');
    }

    const membership = actorMembership(actor, tenantKey);
    const isPlatformAdmin = actor.platformAdmin === true;
    if (!membership && !isPlatformAdmin) {
        return deny(DENY.FORBIDDEN, 'لا تملك عضوية في هذا المطعم');
    }
    if (membership && membership.active === false) {
        return deny(DENY.MEMBERSHIP_INACTIVE, 'عضويتك في هذا المطعم موقوفة');
    }

    const status = tenant.status || 'active';
    if (status === 'archived') return deny(DENY.TENANT_INACTIVE, 'المطعم مؤرشف');
    if (status === 'suspended' && !isPlatformAdmin) {
        return deny(DENY.TENANT_INACTIVE, 'المطعم موقوف — تواصل مع إدارة المنصة');
    }

    // الصلاحيات تُحسب من الدور المحفوظ، لا من الواجهة
    const rolePermissions = membership
        ? resolveMemberPermissions({
            role: membership.role,
            customRoles: tenant.customRoles || [],
            scope: 'tenant'
        })
        : [];
    // تخصيص الصلاحيات يُكتب من لوحة المنصة فقط، ويُقصّ إلى الصلاحيات المعروفة.
    const permissions = membership && Array.isArray(membership.permissions)
        ? validatePermissions(membership.permissions, 'tenant')
        : rolePermissions;

    const entitlements = resolveEntitlements({ tenant, plan: pickPlan(plans, tenant.planId), now });

    if (requireEntitlement && !isPlatformAdmin) {
        const access = checkAccess({
            entitlements,
            permissions: membership ? permissions : ['*'],
            permission: membership ? permission : null,
            feature,
            write
        });
        if (!access.allowed) {
            const licenseBlocked = write && entitlements.writable === false;
            const featureMissing = feature && !hasFeature(entitlements, feature);
            const permissionMissing = membership && permission && !hasPermission(permissions, permission);
            const code = licenseBlocked
                ? DENY.LICENSE_INACTIVE
                : featureMissing
                    ? DENY.FEATURE_NOT_ENTITLED
                    : permissionMissing
                        ? DENY.PERMISSION_DENIED
                        : DENY.FORBIDDEN;
            return deny(code, access.reasons.join(' • '), { entitlements, permissions });
        }
    }

    if (write && !isPlatformAdmin) {
        if (!entitlements.writable && !isPlatformAdmin) {
            return deny(DENY.LICENSE_INACTIVE, `الاشتراك غير نشط (${entitlements.license.label}) — العمليات الكتابية موقوفة`, { entitlements });
        }
        if (status === 'suspended' && !isPlatformAdmin) {
            return deny(DENY.TENANT_INACTIVE, 'المطعم موقوف');
        }
        if (tenant.storage?.mode === 'local' && feature && ['cloudSync', 'apiAccess'].includes(feature)) {
            return deny(DENY.FEATURE_NOT_ENTITLED, 'وضع التخزين المحلي فقط لا يسمح بهذه الميزة');
        }
    }

    return {
        allowed: true,
        permissions,
        entitlements,
        membership,
        isPlatformAdmin,
        tenantId: tenantKey
    };
}

function pickPlan(plans, planId) {
    if (!plans) return { features: [], limits: {} };
    if (plans[planId]) return plans[planId];
    if (plans.starter) return plans.starter;
    return { features: [], limits: {} };
}

/** نسخة ترمي خطأ — للاستخدام داخل Cloud Functions */
export function assertAuthorized(result) {
    if (!result?.allowed) {
        throw new PolicyError(result?.code || DENY.FORBIDDEN, result?.reason || 'غير مصرح');
    }
    return result;
}

/** فحص حد رقمي ضمن الاستحقاقات مع رسالة عربية */
export function assertWithinLimit(entitlements, resource, currentCount, label = resource) {
    const limit = Number(entitlements?.limits?.[resource]);
    if (!Number.isFinite(limit)) return true;
    if (Number(currentCount) > limit) {
        throw new PolicyError(DENY.FORBIDDEN, `تجاوزت حد «${label}» في الاشتراك (${limit})`, { resource, limit, currentCount });
    }
    return true;
}
