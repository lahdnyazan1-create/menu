// ============================================================
//  Lamsa Platform — التراخيص والاستحقاقات (Licensing & Entitlements)
//  الاشتراك يُدار خارج المنصة (لا بوابة دفع)، لكن المنصة هي
//  المرجع في: بداية/نهاية الترخيص، السماح/الإيقاف، والميزات الفعلية.
// ============================================================

import { SYSTEMS, SYSTEM_IDS, expandDependencies, pruneUnsatisfied, canonicalSystemId, coreSystems } from './catalog.js';
import { hasPermission, resolveRolePermissions } from './roles.js';

export const DEFAULT_GRACE_DAYS = 7;

function toTime(value) {
    if (!value) return null;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    if (typeof value?.toMillis === 'function') return value.toMillis(); // Firestore Timestamp
    if (typeof value?.seconds === 'number') return value.seconds * 1000;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

export function dayDiff(a, b) {
    return Math.ceil((b - a) / 86400000);
}

/**
 * حالة الترخيص المحسوبة — لا تُؤخذ من الواجهة أبداً.
 * tenant: { status, planId, license: { startsAt, endsAt, graceDays, status } }
 */
export function licenseState(tenant, now = Date.now()) {
    const license = tenant?.license || {};
    const tenantStatus = tenant?.status || 'active';
    const manual = license.status || 'active';
    const startsAt = toTime(license.startsAt);
    const endsAt = toTime(license.endsAt);
    const graceDays = Number.isFinite(Number(license.graceDays)) ? Number(license.graceDays) : DEFAULT_GRACE_DAYS;
    const graceEndsAt = endsAt ? endsAt + graceDays * 86400000 : null;
    const trial = tenant?.planId === 'trial' || license.kind === 'trial';

    const base = { startsAt, endsAt, graceEndsAt, graceDays, trial, planId: tenant?.planId || null };

    if (tenantStatus === 'suspended' || tenantStatus === 'archived' || manual === 'suspended') {
        return { ...base, state: 'suspended', active: false, writable: false, daysLeft: 0, label: 'موقوف' };
    }
    if (startsAt && now < startsAt) {
        return { ...base, state: 'scheduled', active: false, writable: false, daysLeft: dayDiff(now, startsAt), label: 'لم يبدأ بعد' };
    }
    if (!endsAt) {
        return { ...base, state: trial ? 'trial' : 'active', active: true, writable: true, daysLeft: null, label: trial ? 'تجربة مفتوحة' : 'نشط (بلا تاريخ انتهاء)' };
    }
    if (now <= endsAt) {
        return {
            ...base,
            state: trial ? 'trial' : 'active',
            active: true,
            writable: true,
            daysLeft: dayDiff(now, endsAt),
            label: trial ? `تجربة — ${dayDiff(now, endsAt)} يوم` : 'نشط'
        };
    }
    if (graceEndsAt && now <= graceEndsAt) {
        return {
            ...base,
            state: 'grace',
            active: true,
            writable: true,
            daysLeft: dayDiff(now, graceEndsAt),
            graceLeftDays: dayDiff(now, graceEndsAt),
            label: `انتهى — فترة سماح ${dayDiff(now, graceEndsAt)} يوم`
        };
    }
    return { ...base, state: 'expired', active: false, writable: false, daysLeft: 0, label: 'منتهي' };
}

/** تحقق من تواريخ الترخيص قبل الحفظ */
export function validateLicense(license = {}) {
    const errors = [];
    const startsAt = toTime(license.startsAt);
    const endsAt = toTime(license.endsAt);
    if (startsAt && endsAt && endsAt <= startsAt) errors.push('تاريخ الانتهاء يجب أن يكون بعد تاريخ البداية');
    if (license.status && !['active', 'suspended'].includes(license.status)) errors.push('حالة ترخيص غير معروفة');
    const grace = Number(license.graceDays);
    if (license.graceDays !== undefined && (!Number.isInteger(grace) || grace < 0 || grace > 120)) {
        errors.push('فترة السماح يجب أن تكون بين 0 و120 يوماً');
    }
    return { ok: errors.length === 0, errors };
}

/**
 * دمج الباقة مع تخصيصات المطعم.
 * plan: { features: [], limits: {} } (قالب قابل للتعديل)
 * tenant: { features: {id:boolean}, limits: {...}, planId }
 */
export function mergePlan({ plan, tenant }) {
    const base = new Set();
    for (const raw of Array.isArray(plan?.features) ? plan.features : []) {
        const id = canonicalSystemId(raw);
        if (id) base.add(id);
    }
    const overrides = tenant?.features && typeof tenant.features === 'object' ? tenant.features : {};
    const disabled = new Set();
    for (const [rawId, value] of Object.entries(overrides)) {
        const id = canonicalSystemId(rawId);
        if (!id || typeof value !== 'boolean') continue;
        if (value) base.add(id);
        else { base.delete(id); disabled.add(id); }
    }
    // إضافة الاعتماديات للميزات المفعّلة ثم إسقاط كل ما يعتمد على ميزة معطّلة صراحةً
    let resolved = expandDependencies([...base]);
    for (const id of disabled) resolved = resolved.filter(feature => feature !== id);
    resolved = pruneUnsatisfied(resolved);
    base.clear();
    for (const id of resolved) base.add(id);

    const limits = {};
    const planLimits = plan?.limits || {};
    const tenantLimits = tenant?.limits || {};
    for (const key of new Set([...Object.keys(planLimits), ...Object.keys(tenantLimits)])) {
        const override = tenantLimits[key];
        const value = Number.isFinite(Number(override)) && override !== null && override !== '' ? Number(override) : Number(planLimits[key]);
        if (Number.isFinite(value)) limits[key] = Math.max(0, Math.floor(value));
    }
    return { features: [...base].filter(id => SYSTEMS[id]), limits, overrides };
}

/**
 * الاستحقاقات الفعلية = الباقة ∩ حالة الترخيص ∩ تخصيصات المطعم.
 * تُستخدم في السيرفر والواجهة معاً، لكن السيرفر لا يثق بأي نسخة قادمة من العميل.
 */
export function resolveEntitlements({ tenant, plan, now = Date.now() } = {}) {
    const license = licenseState(tenant, now);
    const merged = mergePlan({ plan, tenant });
    const features = {};
    for (const id of SYSTEM_IDS) features[id] = false;

    // فترة السماح تُعتبر نشطة (license.active) مع تحذير في الواجهة.
    if (license.active) {
        for (const id of merged.features) features[id] = true;
    } else {
        // منتهي/موقوف/لم يبدأ: لا أنظمة — تبقى القائمة العامة متاحة للقراءة فقط
        // حتى لا ينكسر رابط المنيو أثناء التجديد.
        for (const id of coreSystems()) features[id] = true;
    }

    return {
        tenantId: tenant?.id || tenant?.slug || null,
        planId: tenant?.planId || plan?.id || null,
        license,
        features,
        limits: merged.limits,
        overrides: merged.overrides,
        writable: license.writable,
        enabled: SYSTEM_IDS.filter(id => features[id])
    };
}

/** فحص ميزة واحدة على استحقاقات محسوبة مسبقاً */
export function hasFeature(entitlements, featureId) {
    if (!featureId) return true;
    if (!entitlements || typeof entitlements !== 'object') return false;
    if (Array.isArray(entitlements)) return entitlements.includes(featureId);
    return entitlements.features?.[featureId] === true;
}

/** حدود الخطة مع الأخذ بتخصيص المطعم */
export function limitFor(entitlements, resource) {
    const limit = Number(entitlements?.limits?.[resource]);
    return Number.isFinite(limit) ? limit : 0;
}

export function checkLimit(entitlements, resource, currentCount) {
    const limit = limitFor(entitlements, resource);
    const used = Math.max(0, Number(currentCount) || 0);
    return {
        resource,
        limit,
        used,
        remaining: Math.max(0, limit - used),
        // الوصول للحد مسموح، التجاوز فقط ممنوع
        exceeded: limit > 0 && used > limit,
        atLimit: limit > 0 && used === limit,
        pct: limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100
    };
}

/**
 * فحص مركّب: ميزة + صلاحية + ترخيص — يُستخدم في كل نقطة وصول.
 * actorPermissions: محسوبة على السيرفر من الدور/الدور المخصص.
 */
export function checkAccess({ entitlements, permissions, permission, feature, write = true }) {
    const reasons = [];
    if (feature && !hasFeature(entitlements, feature)) reasons.push(`الميزة «${SYSTEMS[feature]?.label || feature}» غير مشمولة في اشتراك المطعم`);
    if (permission && !hasPermission(permissions, permission)) reasons.push(`لا تملك الصلاحية المطلوبة (${permission})`);
    if (write && entitlements && entitlements.writable === false) {
        reasons.push(`الاشتراك غير نشط (${entitlements.license?.label || 'منتهي'})`);
    }
    return { allowed: reasons.length === 0, reasons };
}

/** حل دور عضو في مطعم → صلاحيات (بما فيها الأدوار المخصصة) */
export function resolveMemberPermissions({ role, customRoles = [], scope = 'tenant' } = {}) {
    const custom = role && String(role).startsWith('custom:')
        ? customRoles.find(r => r.id === role.slice(7))
        : null;
    if (custom) return resolveRolePermissions({ role: null, customRole: custom, scope });
    return resolveRolePermissions({ role, scope });
}

/** قائمة الميزات المطلوبة لكل عملية تشغيل (للسيرفر) */
export const OPERATION_GATES = {
    'sale.refund': { permission: 'sales.refund', feature: 'sales' },
    'inventory.waste': { permission: 'inventory.waste', feature: 'wasteCount' },
    'inventory.count': { permission: 'inventory.count', feature: 'wasteCount' },
    'inventory.transfer': { permission: 'inventory.transfer', feature: 'branches' },
    'inventory.item.create': { permission: 'inventory.items.manage', feature: 'inventory' },
    'purchase.create': { permission: 'purchasing.manage', feature: 'purchasing' },
    'purchase.receive': { permission: 'purchasing.manage', feature: 'purchasing' },
    'purchase.direct': { permission: 'purchasing.manage', feature: 'purchasing' },
    'shift.open': { permission: 'shift.manage', feature: 'pos' },
    'shift.close': { permission: 'shift.manage', feature: 'pos' },
    'delivery.assign': { permission: 'delivery.assign', feature: 'delivery' },
    'delivery.status': { permission: 'delivery.status', feature: 'delivery' },
    'driver.settle': { permission: 'driver.settle', feature: 'drivers' },
    'driver.pay': { permission: 'driver.pay', feature: 'drivers' },
    'vat.settle': { permission: 'accounting.vat', feature: 'vat' }
};

export function gateForOperation(operation) {
    return OPERATION_GATES[operation] || null;
}
