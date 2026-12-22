import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createTenant, updateTenant, setLicense, setEntitlements, setLimits,
    setStorage, setTenantStatus, savePlanTemplate, platformOverview,
    buildProvisioningPlan, pushUpdate, PlatformError
} from '../js/platform/api.js';
import { createMemoryPlatformStore } from '../js/platform/store.js';
import { buildPlanRegistry, DEFAULT_PLANS, normalizePlan } from '../js/platform/plans.js';
import { resolveEntitlements, licenseState } from '../js/platform/licensing.js';
import { buildActor } from '../js/platform/policy.js';

const owner = buildActor({ uid: 'admin-1', userDoc: { platformAdmin: true, platformRole: 'platform_owner', name: 'مالك' } });
const operator = buildActor({ uid: 'admin-2', userDoc: { platformAdmin: true, platformRole: 'platform_admin', name: 'مشغّل' } });
const support = buildActor({ uid: 'supp-1', userDoc: { platformAdmin: true, platformRole: 'platform_support' } });
const stranger = buildActor({ uid: 'user-1', userDoc: { name: 'مستخدم' } });

async function freshStore() {
    return createMemoryPlatformStore();
}

const baseInput = {
    name: 'مطعم الشام',
    slug: 'al-sham',
    planId: 'growth',
    contact: { ownerName: 'أحمد', email: 'owner@example.com' },
    license: {
        startsAt: new Date(Date.now() - 86400000).toISOString(),
        endsAt: new Date(Date.now() + 30 * 86400000).toISOString(),
        graceDays: 7
    },
    storage: { mode: 'cloud' }
};

test('api: إنشاء مطعم كامل مع ترخيص وتخزين', async () => {
    const store = await freshStore();
    const tenant = await createTenant({ actor: operator, store, input: baseInput });
    assert.equal(tenant.id, 'al-sham');
    assert.equal(tenant.status, 'active');
    assert.equal(tenant.license.graceDays, 7);
    assert.equal(tenant.storage.mode, 'cloud');
    assert.equal(licenseState(tenant).state, 'active');

    const audit = await store.listAudit();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'tenant.create');
    assert.equal(audit[0].actor, 'admin-2');
});

test('api: رفض المدخلات غير الصالحة وعدم الإنشاء المكرر', async () => {
    const store = await freshStore();
    await assert.rejects(() => createTenant({ actor: operator, store, input: { ...baseInput, slug: 'Bad Slug!' } }), /slug/);
    await assert.rejects(() => createTenant({ actor: operator, store, input: { ...baseInput, name: 'x' } }), /اسم/);
    await assert.rejects(() => createTenant({ actor: operator, store, input: { ...baseInput, planId: 'mega' } }), /باقة/);
    await createTenant({ actor: operator, store, input: baseInput });
    await assert.rejects(() => createTenant({ actor: operator, store, input: baseInput }), /نفس الرابط/);
});

test('api: الصلاحيات تُفرض على السيرفر وليس الواجهة', async () => {
    const store = await freshStore();
    await assert.rejects(() => createTenant({ actor: support, store, input: baseInput }), /صلاحية|دورك|متاحة/);
    await assert.rejects(() => createTenant({ actor: stranger, store, input: baseInput }), /مالك|متاحة/);
    await assert.rejects(() => setLicense({ actor: support, store, tenantId: 'x', license: {} }), /صلاحية|دورك/);

    // الدعم يستطيع القراءة فقط
    const overview = await platformOverview({ actor: support, store });
    assert.equal(overview.totals.tenants, 0);
});

test('api: تعديل الترخيص والتمديد والإيقاف', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: baseInput });
    const extended = await setLicense({
        actor: operator, store, tenantId: 'al-sham',
        license: { endsAt: new Date(Date.now() + 90 * 86400000).toISOString() }
    });
    assert.ok(licenseState(extended).daysLeft > 80);

    const suspended = await setTenantStatus({ actor: operator, store, tenantId: 'al-sham', status: 'suspended', note: 'عدم سداد' });
    assert.equal(suspended.status, 'suspended');
    const ent = resolveEntitlements({ tenant: suspended, plan: DEFAULT_PLANS.growth });
    assert.equal(ent.writable, false);

    const reactivated = await setTenantStatus({ actor: operator, store, tenantId: 'al-sham', status: 'active' });
    assert.equal(reactivated.status, 'active');
    assert.equal(resolveEntitlements({ tenant: reactivated, plan: DEFAULT_PLANS.growth }).writable, true);

    await assert.rejects(() => setTenantStatus({ actor: operator, store, tenantId: 'al-sham', status: 'hacked' }), /حالة/);
});

test('api: تعطيل ميزة للمطعم يسري فوراً في الاستحقاقات', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: baseInput });
    const updated = await setEntitlements({ actor: operator, store, tenantId: 'al-sham', features: { inventory: false, aiAssistant: true } });
    const ent = resolveEntitlements({ tenant: updated, plan: DEFAULT_PLANS.growth });
    assert.equal(ent.features.inventory, false);
    assert.equal(ent.features.recipes, false, 'الوصفات تعتمد على المخزون');
    assert.equal(ent.features.aiAssistant, true);

    await assert.rejects(() => setEntitlements({
        actor: operator, store, tenantId: 'al-sham', features: { notAFeature: true }
    }), /غير معروفة/);
    await assert.rejects(() => setEntitlements({
        actor: operator, store, tenantId: 'al-sham', features: { pos: 'yes' }
    }), /boolean/);
});

test('api: حدود مخصصة لكل مطعم', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: baseInput });
    const updated = await setLimits({ actor: operator, store, tenantId: 'al-sham', limits: { branches: 7, users: 33, devices: 9 } });
    const ent = resolveEntitlements({ tenant: updated, plan: DEFAULT_PLANS.growth });
    assert.equal(ent.limits.branches, 7);
    assert.equal(ent.limits.users, 33);
    assert.equal(ent.limits.monthlyOrders, DEFAULT_PLANS.growth.limits.monthlyOrders);
});

test('api: أوضاع التخزين تتحقق من ميزة المزامنة', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: { ...baseInput, planId: 'starter', slug: 'local-only', storage: { mode: 'local' } } });
    await assert.rejects(() => setStorage({
        actor: operator, store, tenantId: 'local-only', storage: { mode: 'hybrid' }
    }), /المزامنة/);

    const withSync = await setEntitlements({
        actor: operator, store, tenantId: 'local-only', features: { cloudSync: true }
    });
    const hybrid = await setStorage({ actor: operator, store, tenantId: 'local-only', storage: { mode: 'hybrid', serviceUrl: 'http://192.168.1.20:8787' } });
    assert.equal(hybrid.storage.mode, 'hybrid');
    assert.equal(hybrid.storage.serviceUrl, 'http://192.168.1.20:8787');
});

test('api: تعديل الباقة والقالب', async () => {
    const store = await freshStore();
    const plan = normalizePlan({
        ...DEFAULT_PLANS.starter,
        name: 'بداية معدّلة',
        limits: { ...DEFAULT_PLANS.starter.limits, users: 8 },
        features: [...DEFAULT_PLANS.starter.features, 'pos']
    });
    const saved = await savePlanTemplate({ actor: owner, store, plan });
    assert.equal(saved.name, 'بداية معدّلة');

    const registry = buildPlanRegistry(await store.listPlans());
    assert.equal(registry.starter.name, 'بداية معدّلة');
    assert.ok(registry.starter.features.includes('pos'));

    await assert.rejects(() => savePlanTemplate({
        actor: operator, store, plan: { id: 'BAD ID', name: '' }
    }), /معرّف|اسم/);
});

test('api: ملخص المنصة يحسب الحالات والتخزين والإصدارات', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: baseInput });
    await createTenant({
        actor: operator, store,
        input: {
            ...baseInput, slug: 'soon', name: 'ينتهي قريباً',
            license: { startsAt: new Date(Date.now() - 300 * 86400000).toISOString(), endsAt: new Date(Date.now() + 5 * 86400000).toISOString() },
            storage: { mode: 'local' }
        }
    });
    await createTenant({
        actor: operator, store,
        input: {
            ...baseInput, slug: 'gone', name: 'منتهي',
            license: {
                startsAt: new Date(Date.now() - 400 * 86400000).toISOString(),
                endsAt: new Date(Date.now() - 40 * 86400000).toISOString(),
                graceDays: 0
            }
        }
    });
    await setTenantStatus({ actor: operator, store, tenantId: 'gone', status: 'suspended' });

    const overview = await platformOverview({ actor: support, store });
    assert.equal(overview.totals.tenants, 3);
    assert.equal(overview.totals.suspended, 1);
    assert.equal(overview.totals.expiringSoon, 1);
    assert.equal(overview.storageModes.local, 1);
    assert.ok(overview.versions['1.1.0'] >= 3);
});

test('api: خطة التجهيز تُبنى من بيانات المطعم الفعلية', async () => {
    const store = await freshStore();
    const tenant = await createTenant({ actor: operator, store, input: baseInput });
    const manifest = buildProvisioningPlan({ tenant, plan: DEFAULT_PLANS.growth });
    assert.equal(manifest.tenantId, 'al-sham');
    assert.ok(manifest.steps.length >= 6);
    assert.ok(manifest.steps.some(s => s.id === 'license' && s.status === 'done'));
    assert.ok(manifest.entitlements.enabled.includes('inventory'));
    assert.equal(manifest.entitlements.license, 'active');
});

test('api: لا يوجد أي بيانات تجريبية أو أسرار في مستند المطعم', async () => {
    const store = await freshStore();
    const tenant = await createTenant({ actor: operator, store, input: baseInput });
    assert.equal(tenant.password, undefined);
    assert.equal(tenant.apiKey, undefined);
    assert.equal(tenant.secret, undefined);
    assert.equal(tenant.ownerUid, undefined);
    const serialized = JSON.stringify(tenant).toLowerCase();
    assert.ok(!serialized.includes('password'));
    assert.ok(!serialized.includes('secret'));
});

test('api: أخطاء المنصة تحمل رمزاً واضحاً', async () => {
    const store = await freshStore();
    await assert.rejects(() => createTenant({ actor: support, store, input: baseInput }), err => {
        assert.ok(err instanceof PlatformError);
        assert.ok(['PERMISSION_DENIED', 'FORBIDDEN'].includes(err.code));
        return true;
    });
});

test('api: نشر تحديث مركزي لا يخفّض الإصدارات ويخطط للنسخ الاحتياطي', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: baseInput });
    const updated = await updateTenant({
        actor: operator, store, tenantId: 'al-sham',
        patch: { version: { app: '1.3.0', channel: 'stable' } }
    });
    assert.equal(updated.version.app, '1.3.0');

    await assert.rejects(() => pushUpdate({
        actor: operator, store, targetVersion: '1.0', channel: 'stable'
    }), /إصدار/);

    const result = await pushUpdate({
        actor: owner, store, targetVersion: '1.4.0', channel: 'stable',
        migrations: [{ id: '012-sales-index', label: 'فهرس المبيعات' }]
    });
    assert.deepEqual(result.applied, ['al-sham']);
    const tenant = await store.getTenant('al-sham');
    assert.equal(tenant.version.app, '1.4.0');
    assert.equal(tenant.version.previous, '1.3.0');
    const plan = result.rollout.plans[0];
    assert.ok(plan.steps.some(step => step.id === 'backup'));
    assert.ok(plan.steps.some(step => step.id.startsWith('migration:')));

    const downgrade = await pushUpdate({
        actor: owner, store, targetVersion: '1.0.0', channel: 'stable'
    });
    assert.equal(downgrade.applied.length, 0);
    assert.equal(downgrade.rollout.blocked, 1);
});

test('api: الدعم الفني لا ينشر تحديثات', async () => {
    const store = await freshStore();
    await createTenant({ actor: operator, store, input: baseInput });
    await assert.rejects(() => pushUpdate({
        actor: support, store, targetVersion: '2.0.0'
    }), /صلاحية|دورك/);
});
