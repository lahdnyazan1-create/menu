// ============================================================
//  خطة حذف المطاعم غير المستهدفة — نواة نقية قابلة للاختبار
// ------------------------------------------------------------
//  الهدف: الإبقاء على مطعم واحد (keep) وكل ما يتعلق به فقط.
//  لا تنفّذ أي حذف هنا؛ تبني قوائم واضحة كي تُراجع قبل التنفيذ.
//  قواعد الأمان:
//   - حساب المنصة (platformAdmin=true) لا يُحذف أبداً.
//   - المستخدمون بلا tenantId (حسابات نظام/قديمة) يبقون ويُبلَّغ عنهم.
//   - لا يمكن حذف المطعم المستهدف نفسه.
// ============================================================

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,58}$/;

function normalizeSlug(value) {
    return String(value || '').trim().toLowerCase();
}

function idOf(item) {
    if (typeof item === 'string') return item;
    return item?.id ?? item?.uid ?? item?.tenantId ?? item?.slug ?? null;
}

function idsOf(items = []) {
    return [...new Set(items.map(idOf).filter(Boolean).map(String))].sort();
}

export function buildPurgePlan({
    keep,
    tenantIds = [],
    platformTenantIds = [],
    users = [],
    invoices = [],
    audits = [],
    notifications = [],
    legacy = { categories: 0, products: 0 }
} = {}) {
    const keepId = normalizeSlug(keep);
    if (!SLUG_RE.test(keepId)) {
        throw Object.assign(new Error('معرّف المطعم المستهدف غير صالح'), { code: 'INVALID_KEEP' });
    }

    const tenants = idsOf(tenantIds);
    const platformTenants = idsOf(platformTenantIds);
    const allIds = [...new Set([...tenants, ...platformTenants])].sort();

    const deleteTenantIds = tenants.filter(id => id !== keepId);
    const deletePlatformTenantIds = platformTenants.filter(id => id !== keepId);

    const usersToDelete = [];
    const usersKept = [];
    const orphanUsers = [];
    for (const user of users) {
        const id = String(idOf(user) || '');
        if (!id) continue;
        const platformRole = String(user?.platformRole || '');
        if (user?.platformAdmin === true || /^platform_/.test(platformRole)) {
            usersKept.push({ id, reason: 'platform-admin' });
            continue;
        }
        const tenantId = normalizeSlug(user?.tenantId);
        if (!tenantId) {
            orphanUsers.push({ id });
            usersKept.push({ id, reason: 'no-tenant' });
            continue;
        }
        if (tenantId === keepId) {
            usersKept.push({ id, reason: 'kept-tenant' });
            continue;
        }
        usersToDelete.push({ id, tenantId });
    }

    const filterOtherTenant = items => items
        .map(item => ({ item, tenantId: normalizeSlug(item?.tenantId) }))
        .filter(({ tenantId }) => tenantId && tenantId !== keepId)
        .map(({ item }) => idOf(item) ?? item?.id)
        .filter(Boolean);

    const invoicesToDelete = filterOtherTenant(invoices);
    const auditsToDelete = filterOtherTenant(audits);
    const notificationsToDelete = filterOtherTenant(notifications);
    const hasLegacy = Number(legacy.categories || 0) > 0 || Number(legacy.products || 0) > 0;

    return {
        keep: keepId,
        allTenantIds: allIds,
        keepTenant: tenants.includes(keepId),
        keepPlatformTenant: platformTenants.includes(keepId),
        deleteTenantIds,
        deletePlatformTenantIds,
        users: {
            delete: usersToDelete,
            authUids: usersToDelete.map(user => user.id),
            kept: usersKept,
            orphanCount: orphanUsers.length,
            total: users.length
        },
        invoicesToDelete,
        auditsToDelete,
        notificationsToDelete,
        legacy: {
            categories: Number(legacy.categories || 0),
            products: Number(legacy.products || 0),
            present: hasLegacy
        },
        summary: {
            tenants: deleteTenantIds.length,
            platformTenants: deletePlatformTenantIds.length,
            users: usersToDelete.length,
            invoices: invoicesToDelete.length,
            audits: auditsToDelete.length,
            notifications: notificationsToDelete.length
        }
    };
}

/** يمنع تشغيل الحذف إن كانت الخطة تحذف المطعم المستهدف أو لا تحذف شيئاً. */
export function assertPlanSafe(plan, { allowEmpty = false } = {}) {
    if (!plan || plan.keep !== normalizeSlug(plan?.keep)) {
        throw new Error('خطة غير صالحة');
    }
    if (plan.deleteTenantIds.includes(plan.keep) || plan.deletePlatformTenantIds.includes(plan.keep)) {
        throw new Error('الخطة تحاول حذف المطعم المستهدف — أُوقفت العملية');
    }
    const total = plan.summary.tenants + plan.summary.platformTenants + plan.summary.users
        + plan.summary.invoices + plan.summary.audits + plan.summary.notifications;
    if (!allowEmpty && total === 0 && !plan.legacy.present) {
        throw new Error('لا يوجد ما يُحذف');
    }
    return true;
}

export const PURGE_CONFIRMATION = 'DELETE-OTHER-TENANTS';
