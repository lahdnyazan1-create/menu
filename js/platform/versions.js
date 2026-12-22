// ============================================================
//  Lamsa Platform — إدارة الإصدارات والتحديث المركزي
//  الهدف: نشر تحديث واحد لجميع المطاعم دون كسر بياناتها.
//  لا إصدارات مثبتة في الكود: القناة والإصدار يأتيان من المنصة.
// ============================================================

export const CHANNELS = {
    stable: { id: 'stable', label: 'مستقر', rollout: 'all' },
    beta: { id: 'beta', label: 'تجريبي', rollout: 'selected' },
    canary: { id: 'canary', label: 'محدود', rollout: 'selected' }
};

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/i;

export function parseVersion(value) {
    const raw = String(value || '').trim();
    if (!VERSION_RE.test(raw)) return null;
    const [core, pre = null] = raw.split('-');
    const [major, minor, patch] = core.split('.').map(Number);
    return { raw, major, minor, patch, pre };
}

export function isValidVersion(value) {
    return parseVersion(value) !== null;
}

export function compareVersions(a, b) {
    const left = parseVersion(a);
    const right = parseVersion(b);
    if (!left || !right) throw new Error('إصدار غير صالح');
    for (const key of ['major', 'minor', 'patch']) {
        if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
    }
    if (left.pre === right.pre) return 0;
    if (left.pre === null) return 1;      // الإصدار النهائي أحدث من pre-release
    if (right.pre === null) return -1;
    return left.pre > right.pre ? 1 : -1;
}

export function isNewer(candidate, current) {
    if (!current) return true;
    try { return compareVersions(candidate, current) > 0; } catch { return false; }
}

/**
 * خطة ترقية آمنة لمطعم واحد.
 * القاعدة: أي تغيير إصدار يتطلب نسخة احتياطية أولاً، والترحيلات
 * تُنفّذ بترتيب تصاعدي، ويمكن التراجع للنسخة السابقة.
 */
export function buildUpgradePlan({ tenant, target, channel = 'stable', requiresBackup = true, migrations = [] } = {}) {
    if (!tenant?.id) throw new Error('المطعم مطلوب');
    if (!isValidVersion(target)) throw new Error('إصدار الهدف غير صالح');
    if (!CHANNELS[channel]) throw new Error('قناة إصدار غير معروفة');
    const current = tenant.version?.app || null;
    if (current && !isNewer(target, current)) {
        return {
            tenantId: tenant.id, from: current, to: target, channel,
            action: current === target ? 'none' : 'blocked-downgrade',
            steps: []
        };
    }
    const steps = [];
    if (requiresBackup) steps.push({ id: 'backup', label: 'نسخة احتياطية كاملة قبل الترقية' });
    for (const migration of migrations) {
        steps.push({ id: `migration:${migration.id}`, label: migration.label || migration.id });
    }
    steps.push({ id: 'deploy', label: `تحديث الكود إلى ${target}` });
    steps.push({ id: 'verify', label: 'فحص صحة التشغيل والتراجع التلقائي عند الفشل' });
    return {
        tenantId: tenant.id, from: current, to: target, channel,
        action: 'upgrade',
        requiresBackup,
        steps
    };
}

/** خطة نشر جماعي — تُرجع خطة لكل مطعم وتفشل بوضوح على الإصدارات الأقدم */
export function buildRolloutPlan({ tenants = [], target, channel = 'stable', migrations = [] } = {}) {
    const plans = tenants.map(tenant => buildUpgradePlan({ tenant, target, channel, migrations }));
    return {
        target,
        channel,
        total: plans.length,
        upgrades: plans.filter(plan => plan.action === 'upgrade').length,
        unchanged: plans.filter(plan => plan.action === 'none').length,
        blocked: plans.filter(plan => plan.action === 'blocked-downgrade').length,
        plans
    };
}
