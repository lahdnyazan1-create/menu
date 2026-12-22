// ============================================================
//  Lamsa Platform — واجهة إدارة المنصة (Business API)
//  كل دالة: تحقق صلاحية → تحقق مدخلات → تطبيق → تدقيق.
//  هذه الطبقة تُستخدم من Cloud Functions (المصدر الموثوق)، ومن
//  لوحة المالك في وضع المعاينة. لا تثق بأي صلاحية قادمة من الواجهة.
// ============================================================

import { authorizePlatform, assertAuthorized, DENY } from './policy.js';
import { normalizePlan, validatePlan, DEFAULT_PLANS, buildPlanRegistry } from './plans.js';
import { validateLicense, resolveEntitlements, licenseState } from './licensing.js';
import { SYSTEMS, canonicalSystemId, STORAGE_MODES } from './catalog.js';
import { PLATFORM_PERMISSIONS } from './roles.js';
import { buildRolloutPlan, isValidVersion } from './versions.js';

export const PLATFORM_VERSION = '1.1.0';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,58}$/;

export class PlatformError extends Error {
    constructor(code, message, details = {}) {
        super(message || code);
        this.name = 'PlatformError';
        this.code = code;
        this.details = details;
    }
}

function requirePermission(actor, permission) {
    const check = authorizePlatform({ actor, permission });
    if (!check.allowed) throw new PlatformError(check.code, check.reason);
    return check;
}

function nowIso() {
    return new Date().toISOString();
}

function assertInput(condition, message) {
    if (!condition) throw new PlatformError(DENY.INVALID_INPUT, message);
}

/** تحقق من أن معرّف الاستحقاق معروف، ويرجع الشكل القانوني */
function normalizeFeatureOverrides(features) {
    const result = {};
    for (const [rawId, value] of Object.entries(features || {})) {
        const id = canonicalSystemId(rawId);
        assertInput(id, `ميزة غير معروفة: ${rawId}`);
        assertInput(value === null || typeof value === 'boolean', `قيمة الميزة ${rawId} يجب أن تكون boolean`);
        result[id] = value; // null = إزالة استثناء المطعم (رجوع لقالب الباقة)
    }
    return result;
}

function normalizeStorage(storage, plan, features) {
    const input = storage || {};
    const mode = input.mode || 'cloud';
    assertInput(STORAGE_MODES[mode], `وضع تخزين غير معروف: ${mode}`);
    const planFeatures = new Set(plan?.features || []);
    const overrides = features || {};
    const allowed = (id) => overrides[id] === true || (overrides[id] !== false && planFeatures.has(id));
    if (STORAGE_MODES[mode].requiresCloud && !allowed('cloudSync')) {
        throw new PlatformError(DENY.INVALID_INPUT,
            'وضع «محلي + سحابة» أو «سحابي» يتطلب ميزة المزامنة السحابية — فعّلها أولاً أو اختر محلي فقط');
    }
    return {
        mode,
        serviceUrl: input.serviceUrl ? String(input.serviceUrl).slice(0, 300) : null,
        tenantDbId: input.tenantDbId ? String(input.tenantDbId).slice(0, 120) : null,
        lastSyncAt: input.lastSyncAt || null,
        deviceCount: Number.isFinite(Number(input.deviceCount)) ? Math.max(0, Math.floor(Number(input.deviceCount))) : 0
    };
}

function publicTenant(tenant) {
    // لا أسرار في مستند المطعم؛ نرجع نسخة كاملة للوحة المنصة فقط
    return { ...tenant };
}

function buildAuditEntry({ actor, action, tenantId = null, detail = '', meta = null }) {
    return {
        id: `log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        at: nowIso(),
        actor: actor?.uid || 'unknown',
        actorName: actor?.name || null,
        action,
        tenantId,
        detail,
        meta
    };
}

/**
 * إنشاء مطعم جديد (مع ترخيص وميزات وتخزين).
 * لا ينشئ حسابات ولا كلمات مرور — يدعو المالك لاحقاً عبر مسار التهيئة.
 */
export async function createTenant({ actor, store, input = {} }) {
    requirePermission(actor, 'platform.tenants.manage');
    const name = String(input.name || '').trim();
    const slug = String(input.slug || '').trim().toLowerCase();
    assertInput(name.length >= 2, 'اسم المطعم مطلوب (حرفان على الأقل)');
    assertInput(SLUG_RE.test(slug), 'الرابط (slug) يجب أن يكون حروفاً لاتينية صغيرة وأرقاماً وشرطات');

    const existing = await store.getTenant(slug);
    assertInput(!existing, 'يوجد مطعم مسجّل بنفس الرابط');

    const registry = await store.planRegistry();
    const planId = input.planId || 'starter';
    const plan = registry[planId];
    assertInput(plan, `باقة غير معروفة: ${planId}`);

    const features = normalizeFeatureOverrides(input.features || {});
    const storage = normalizeStorage(input.storage, plan, features);

    const startsAt = input.license?.startsAt || nowIso();
    const defaultDays = Number(plan.trialDays) > 0 ? Number(plan.trialDays) : 30;
    const endsAt = input.license?.endsAt
        || new Date(new Date(startsAt).getTime() + defaultDays * 86400000).toISOString();
    const license = {
        startsAt,
        endsAt,
        graceDays: input.license?.graceDays ?? 7,
        status: input.license?.status || 'active',
        kind: planId === 'trial' ? 'trial' : 'paid',
        externalRef: input.license?.externalRef ? String(input.license.externalRef).slice(0, 120) : null,
        notes: input.license?.notes ? String(input.license.notes).slice(0, 500) : ''
    };
    const validation = validateLicense(license);
    assertInput(validation.ok, validation.errors.join(' • '));

    const limits = {};
    for (const [key, value] of Object.entries(input.limits || {})) {
        const num = Number(value);
        assertInput(Number.isFinite(num) && num >= 0, `حد غير صالح: ${key}`);
        limits[key] = Math.floor(num);
    }

    const tenant = {
        id: slug,
        slug,
        name,
        status: input.status || 'active',
        planId,
        license,
        features,
        limits,
        storage,
        branding: {
            logoUrl: input.branding?.logoUrl || null,
            primaryColor: input.branding?.primaryColor || null,
            accentColor: input.branding?.accentColor || null,
            menuTemplate: input.branding?.menuTemplate || 'legacy',
            language: input.branding?.language || 'ar',
            currency: input.branding?.currency || 'ILS',
            timezone: input.branding?.timezone || 'Asia/Hebron'
        },
        contact: {
            email: input.contact?.email || null,
            phone: input.contact?.phone || null,
            ownerName: input.contact?.ownerName || null
        },
        version: {
            app: PLATFORM_VERSION,
            channel: input.version?.channel || 'stable',
            updatedAt: nowIso()
        },
        provisioning: {
            state: 'pending',
            createdAt: nowIso(),
            steps: []
        },
        createdAt: nowIso(),
        updatedAt: nowIso()
    };

    const saved = await store.saveTenant(tenant);
    await store.appendAudit(buildAuditEntry({
        actor,
        action: 'tenant.create',
        tenantId: tenant.id,
        detail: `إنشاء «${name}» على باقة ${plan.name}`,
        meta: { planId, storageMode: storage.mode, featuresCount: Object.keys(features).length }
    }));
    return publicTenant(saved);
}

/** تعديل بيانات المطعم الأساسية (لون/قالب/تواصل/باقة/إصدار) */
export async function updateTenant({ actor, store, tenantId, patch = {} }) {
    requirePermission(actor, 'platform.tenants.manage');
    const tenant = await store.getTenant(tenantId);
    assertInput(tenant, 'المطعم غير موجود');

    const allowedKeys = ['name', 'branding', 'contact', 'planId', 'version', 'notes'];
    const next = { ...tenant };
    for (const key of allowedKeys) {
        if (patch[key] !== undefined) next[key] = patch[key];
    }
    if (patch.name !== undefined) {
        const name = String(patch.name).trim();
        assertInput(name.length >= 2, 'اسم المطعم غير صالح');
        next.name = name;
    }
    if (patch.planId !== undefined) {
        const registry = await store.planRegistry();
        assertInput(registry[patch.planId], 'باقة غير معروفة');
        next.planId = patch.planId;
    }
    if (patch.version !== undefined) {
        next.version = {
            app: String(patch.version.app || tenant.version?.app || PLATFORM_VERSION).slice(0, 40),
            channel: String(patch.version.channel || 'stable').slice(0, 20),
            updatedAt: nowIso()
        };
    }
    next.updatedAt = nowIso();
    const saved = await store.saveTenant(next);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'tenant.update', tenantId,
        detail: `تعديل بيانات المطعم (${Object.keys(patch).join('، ')})`
    }));
    return publicTenant(saved);
}

/** ضبط الترخيص (بداية/نهاية/سماح/إيقاف) — التحصيل خارج المنصة */
export async function setLicense({ actor, store, tenantId, license = {} }) {
    requirePermission(actor, 'platform.license.manage');
    const tenant = await store.getTenant(tenantId);
    assertInput(tenant, 'المطعم غير موجود');
    const next = {
        ...(tenant.license || {}),
        ...license
    };
    const validation = validateLicense(next);
    assertInput(validation.ok, validation.errors.join(' • '));
    const updated = { ...tenant, license: next, updatedAt: nowIso() };
    const saved = await store.saveTenant(updated);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'license.update', tenantId,
        detail: `تحديث الترخيص حتى ${next.endsAt || 'بلا نهاية'}`,
        meta: { startsAt: next.startsAt || null, endsAt: next.endsAt || null, graceDays: next.graceDays ?? null }
    }));
    return publicTenant(saved);
}

/** تفعيل/تعطيل ميزات بعينها لكل مطعم (الأساس + الاستثناءات) */
export async function setEntitlements({ actor, store, tenantId, features = {} }) {
    requirePermission(actor, 'platform.entitlements.manage');
    const tenant = await store.getTenant(tenantId);
    assertInput(tenant, 'المطعم غير موجود');
    const clean = normalizeFeatureOverrides(features);
    const merged = { ...(tenant.features || {}) };
    for (const [id, value] of Object.entries(clean)) {
        if (value === null) delete merged[id];
        else merged[id] = value;
    }
    const updated = { ...tenant, features: merged, updatedAt: nowIso() };
    const saved = await store.saveTenant(updated);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'entitlements.update', tenantId,
        detail: `تعديل ${Object.keys(clean).length} ميزة`,
        meta: clean
    }));
    return publicTenant(saved);
}

/** حدود الفروع/المستخدمين/الأجهزة/الأصناف */
export async function setLimits({ actor, store, tenantId, limits = {} }) {
    requirePermission(actor, 'platform.entitlements.manage');
    const tenant = await store.getTenant(tenantId);
    assertInput(tenant, 'المطعم غير موجود');
    const clean = {};
    for (const [key, value] of Object.entries(limits)) {
        const num = Number(value);
        assertInput(Number.isFinite(num) && num >= 0, `حد غير صالح: ${key}`);
        clean[key] = Math.floor(num);
    }
    const updated = { ...tenant, limits: { ...(tenant.limits || {}), ...clean }, updatedAt: nowIso() };
    const saved = await store.saveTenant(updated);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'limits.update', tenantId,
        detail: `تعديل الحدود (${Object.keys(clean).join('، ')})`, meta: clean
    }));
    return publicTenant(saved);
}

/** وضع التخزين وربط خدمة المطعم المحلية */
export async function setStorage({ actor, store, tenantId, storage = {} }) {
    requirePermission(actor, 'platform.storage.manage');
    const tenant = await store.getTenant(tenantId);
    assertInput(tenant, 'المطعم غير موجود');
    const registry = await store.planRegistry();
    const plan = registry[tenant.planId];
    const normalized = normalizeStorage({ ...(tenant.storage || {}), ...storage }, plan, tenant.features || {});
    const updated = { ...tenant, storage: normalized, updatedAt: nowIso() };
    const saved = await store.saveTenant(updated);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'storage.update', tenantId,
        detail: `وضع التخزين: ${STORAGE_MODES[normalized.mode].label}`,
        meta: normalized
    }));
    return publicTenant(saved);
}

/** تعليق/تفعيل/أرشفة */
export async function setTenantStatus({ actor, store, tenantId, status, note = '' }) {
    requirePermission(actor, 'platform.tenants.manage');
    const tenant = await store.getTenant(tenantId);
    assertInput(tenant, 'المطعم غير موجود');
    assertInput(['active', 'suspended', 'archived', 'provisioning'].includes(status), 'حالة مطعم غير معروفة');
    const updated = { ...tenant, status, statusNote: String(note).slice(0, 300), updatedAt: nowIso() };
    const saved = await store.saveTenant(updated);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'tenant.status', tenantId,
        detail: `تغيير الحالة إلى ${status}${note ? ` — ${note}` : ''}`
    }));
    return publicTenant(saved);
}

/** حفظ قالب باقة (تعديل الباقات من اللوحة) */
export async function savePlanTemplate({ actor, store, plan }) {
    requirePermission(actor, 'platform.plans.manage');
    const normalized = normalizePlan(plan);
    const validation = validatePlan(normalized);
    assertInput(validation.ok, validation.errors.join(' • '));
    normalized.updatedAt = nowIso();
    const saved = await store.savePlan(normalized);
    await store.appendAudit(buildAuditEntry({
        actor, action: 'plan.save', tenantId: null,
        detail: `حفظ قالب الباقة ${normalized.name}`,
        meta: { features: normalized.features.length, limits: normalized.limits }
    }));
    return saved;
}

/**
 * نشر تحديث مركزي: يحدّث إصدار المطاعم المستهدفة فقط.
 * الترقية تتطلب نسخة احتياطية مسبقاً (تسجَّل في خطة كل مطعم).
 */
export async function pushUpdate({ actor, store, targetVersion, channel = 'stable', tenantIds = null, migrations = [] }) {
    requirePermission(actor, 'platform.versions.manage');
    assertInput(isValidVersion(targetVersion), 'إصدار غير صالح (مثال: 1.2.0)');
    const tenants = await store.listTenants();
    const selected = tenantIds ? tenants.filter(t => tenantIds.includes(t.id)) : tenants;
    assertInput(selected.length > 0, 'لا يوجد مطاعم مستهدفة');
    const rollout = buildRolloutPlan({ tenants: selected, target: targetVersion, channel, migrations });
    const applied = [];
    for (const plan of rollout.plans) {
        if (plan.action !== 'upgrade') continue;
        const tenant = selected.find(t => t.id === plan.tenantId);
        const updated = {
            ...tenant,
            version: {
                app: targetVersion,
                channel,
                updatedAt: nowIso(),
                previous: tenant.version?.app || null
            },
            updatedAt: nowIso()
        };
        await store.saveTenant(updated);
        applied.push(plan.tenantId);
    }
    await store.appendAudit(buildAuditEntry({
        actor, action: 'version.push', tenantId: null,
        detail: `نشر الإصدار ${targetVersion} على ${applied.length} مطعم`,
        meta: { channel, applied, skipped: rollout.plans.filter(p => p.action !== 'upgrade').map(p => p.tenantId) }
    }));
    return { targetVersion, channel, applied, rollout };
}

/** ملخص المنصة: أعداد، تراخيص قاربت الانتهاء، أوضاع تخزين، إصدارات */
export async function platformOverview({ actor, store, now = Date.now() }) {
    requirePermission(actor, 'platform.tenants.view');
    const tenants = await store.listTenants();
    const registry = await store.planRegistry();
    let active = 0;
    let expiringSoon = 0;
    let expired = 0;
    let suspended = 0;
    const storageModes = { local: 0, hybrid: 0, cloud: 0 };
    const versions = {};
    for (const tenant of tenants) {
        const license = licenseState(tenant, now);
        if (tenant.status === 'suspended') suspended += 1;
        else if (license.state === 'suspended') suspended += 1;
        else if (!license.active) expired += 1;
        else {
            active += 1;
            if (license.daysLeft !== null && license.daysLeft <= 14) expiringSoon += 1;
        }
        const mode = tenant.storage?.mode || 'cloud';
        storageModes[mode] = (storageModes[mode] || 0) + 1;
        const version = tenant.version?.app || '—';
        versions[version] = (versions[version] || 0) + 1;
    }
    return {
        totals: { tenants: tenants.length, active, expiringSoon, expired, suspended },
        storageModes,
        versions,
        plans: Object.values(registry).map(p => ({ id: p.id, name: p.name, priceMonthly: p.priceMonthly })),
        generatedAt: new Date(now).toISOString()
    };
}

/**
 * خطة تجهيز المطعم (Onboarding manifest) — خطوات قابلة للتنفيذ
 * دون أي بيانات وهمية أو حسابات مسبقة.
 */
export function buildProvisioningPlan({ tenant, plan }) {
    if (!tenant) throw new PlatformError(DENY.INVALID_INPUT, 'المطعم مطلوب');
    const ent = resolveEntitlements({ tenant, plan });
    return {
        tenantId: tenant.id,
        version: PLATFORM_VERSION,
        steps: [
            { id: 'tenant-doc', label: 'إنشاء مستند المطعم والإعدادات', status: 'pending' },
            { id: 'branding', label: 'تطبيق الهوية والقالب', status: tenant.branding ? 'done' : 'pending' },
            { id: 'branch', label: 'إنشاء الفرع الأول', status: 'pending' },
            { id: 'owner-invite', label: 'دعوة مالك المطعم (بريد/هاتف)', status: tenant.contact?.email ? 'pending' : 'blocked' },
            { id: 'menu-base', label: 'تهيئة القائمة الفارغة والأقسام الأساسية', status: 'pending' },
            { id: 'storage', label: `تهيئة التخزين (${STORAGE_MODES[tenant.storage?.mode || 'cloud'].label})`, status: 'pending' },
            { id: 'license', label: 'تفعيل الترخيص', status: ent.license.active ? 'done' : 'blocked' },
            { id: 'handover', label: 'تسليم النظام جاهزاً', status: 'pending' }
        ],
        entitlements: { enabled: ent.enabled, limits: ent.limits, license: ent.license.state }
    };
}

export { buildPlanRegistry, DEFAULT_PLANS, PLATFORM_PERMISSIONS };
