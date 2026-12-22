import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SYSTEMS, SYSTEM_IDS, expandDependencies, groupedSystems, STORAGE_MODES, canonicalSystemId
} from '../js/platform/catalog.js';
import {
    PLATFORM_ROLES, TENANT_ROLES, PERMISSIONS, resolveRolePermissions,
    validatePermissions, hasPermission
} from '../js/platform/roles.js';
import {
    licenseState, resolveEntitlements, checkLimit, validateLicense, mergePlan,
    resolveMemberPermissions, OPERATION_GATES, gateForOperation
} from '../js/platform/licensing.js';
import {
    DEFAULT_PLANS, PLAN_IDS, normalizePlan, buildPlanRegistry, validatePlan, getPlan
} from '../js/platform/plans.js';
import {
    buildActor, authorizePlatform, authorizeTenant, assertAuthorized, DENY, PolicyError
} from '../js/platform/policy.js';
import { PLANS as OPS_PLANS } from '../js/ops/domain/subscription.js';

const DAY = 86400000;

function tenant(overrides = {}) {
    return {
        id: 't1',
        slug: 't1',
        name: 'مطعم',
        status: 'active',
        planId: 'growth',
        license: { startsAt: new Date(Date.now() - 10 * DAY).toISOString(), endsAt: new Date(Date.now() + 20 * DAY).toISOString(), graceDays: 7 },
        features: {},
        limits: {},
        storage: { mode: 'cloud' },
        ...overrides
    };
}

const plans = buildPlanRegistry();

test('catalog: كل ميزة معروفة لها مجموعة واعتماديات سليمة', () => {
    for (const id of SYSTEM_IDS) {
        assert.ok(SYSTEMS[id].group, `الميزة ${id} بلا مجموعة`);
        assert.equal(typeof SYSTEMS[id].label, 'string');
        for (const dep of SYSTEMS[id].requires || []) assert.ok(SYSTEMS[dep], `اعتمادية غير معروفة ${dep}`);
    }
    assert.ok(expandDependencies(['accounting']).includes('sales'));
    assert.ok(expandDependencies(['accounting']).includes('categoriesProducts'));
    assert.ok(expandDependencies(['pos']).includes('sales'));
    assert.equal(groupedSystems().length, 7);
    assert.equal(STORAGE_MODES.local.requiresCloud, false);
    assert.equal(STORAGE_MODES.hybrid.requiresCloud, true);
});

test('catalog: تغطية ميزات الخطط القديمة (توافق خلفي)', () => {
    // كل ميزة في PLANS القديمة يجب أن تكون معروفة في الكتالوج الجديد
    for (const plan of Object.values(OPS_PLANS)) {
        for (const feature of plan.features || []) {
            assert.ok(canonicalSystemId(feature), `ميزة قديمة غير مغطاة في الكتالوج: ${feature}`);
        }
    }
});

test('roles: الأدوار القياسية والأدوار المخصصة', () => {
    const owner = resolveRolePermissions({ role: 'owner' });
    assert.ok(owner.length >= Object.keys(PERMISSIONS).length);
    const cashier = resolveRolePermissions({ role: 'cashier' });
    assert.ok(cashier.includes('sales.create'));
    assert.ok(!cashier.includes('accounting.view'));
    assert.ok(!cashier.includes('staff.manage'));

    const custom = validatePermissions(['sales.view', 'sales.create', 'accounting.view', 'hack.admin', 'sales.view']);
    assert.deepEqual(custom.sort(), ['accounting.view', 'sales.create', 'sales.view']);

    const resolved = resolveMemberPermissions({ role: 'custom:auditor', customRoles: [{ id: 'auditor', permissions: ['audit.view', 'reports.view'], active: true }] });
    assert.deepEqual(resolved.sort(), ['audit.view', 'reports.view']);
    const inactive = resolveMemberPermissions({ role: 'custom:auditor', customRoles: [{ id: 'auditor', permissions: ['audit.view'], active: false }] });
    assert.deepEqual(inactive, []);

    assert.equal(hasPermission(['*'], 'anything'), true);
    assert.equal(hasPermission(['sales.view'], 'sales.refund'), false);
    assert.ok(PLATFORM_ROLES.platform_admin.permissions.includes('platform.license.manage'));
    assert.ok(!PLATFORM_ROLES.platform_support.permissions.includes('platform.license.manage'));
});

test('licensing: حالات الترخيص', () => {
    const now = Date.now();
    assert.equal(licenseState(tenant(), now).state, 'active');
    const future = tenant({ license: { startsAt: new Date(now + 5 * DAY).toISOString(), endsAt: new Date(now + 30 * DAY).toISOString() } });
    assert.equal(licenseState(future, now).state, 'scheduled');
    assert.equal(licenseState(future, now).active, false);

    const expired = tenant({ license: { endsAt: new Date(now - 30 * DAY).toISOString(), graceDays: 3 } });
    assert.equal(licenseState(expired, now).state, 'expired');

    const inGrace = tenant({ license: { endsAt: new Date(now - 2 * DAY).toISOString(), graceDays: 7 } });
    const grace = licenseState(inGrace, now);
    assert.equal(grace.state, 'grace');
    assert.equal(grace.active, true);
    assert.ok(grace.graceLeftDays > 0);

    const suspended = tenant({ status: 'suspended' });
    assert.equal(licenseState(suspended, now).state, 'suspended');
    assert.equal(licenseState(suspended, now).writable, false);

    const noEnd = tenant({ license: { startsAt: new Date(now - DAY).toISOString() } });
    assert.equal(licenseState(noEnd, now).active, true);
    assert.equal(licenseState(noEnd, now).daysLeft, null);
});

test('licensing: دمج الباقة والتخصيصات والاعتماديات', () => {
    const merged = mergePlan({
        plan: DEFAULT_PLANS.growth,
        tenant: { features: { aiAssistant: true, inventory: false } }
    });
    assert.ok(merged.features.includes('aiAssistant'));
    assert.ok(!merged.features.includes('inventory'));
    // السحب والوصفات تعتمد على inventory أُوقفت — لا تُفرض تلقائياً
    assert.ok(!merged.features.includes('recipes'));
    const custom = mergePlan({ plan: DEFAULT_PLANS.starter, tenant: { limits: { users: 99 } } });
    assert.equal(custom.limits.users, 99);
    assert.equal(custom.limits.branches, 1);
});

test('licensing: ميزات الملحق تفعّل اعتمادياتها تلقائياً', () => {
    const ent = resolveEntitlements({
        tenant: { ...tenant({ planId: 'trial' }), features: { drivers: true } },
        plan: DEFAULT_PLANS.trial
    });
    assert.equal(ent.features.drivers, true);
    assert.equal(ent.features.delivery, true, 'drivers يجب أن تجرّ delivery');
    assert.equal(ent.features.sales, true, 'delivery يجب أن تجرّ sales');
});

test('licensing: الترخيص المنتهي يلغي كل الميزات والكتابة', () => {
    const ent = resolveEntitlements({
        tenant: tenant({ license: { endsAt: new Date(Date.now() - 60 * DAY).toISOString(), graceDays: 0 } }),
        plan: DEFAULT_PLANS.pro
    });
    assert.equal(ent.writable, false);
    assert.equal(ent.features.pos, false);
    assert.equal(ent.features.inventory, false);
    // القائمة العامة تبقى متاحة للقراءة حتى لا ينكسر رابط المنيو أثناء التجديد
    assert.equal(ent.features.digitalMenu, true);
    assert.equal(ent.features.qrCode, true);
});

test('licensing: حدود الخطة', () => {
    const ent = resolveEntitlements({ tenant: tenant(), plan: DEFAULT_PLANS.growth });
    assert.equal(checkLimit(ent, 'branches', 3).exceeded, false);
    assert.equal(checkLimit(ent, 'branches', 3).atLimit, true);
    assert.equal(checkLimit(ent, 'branches', 4).exceeded, true);
    assert.equal(checkLimit(ent, 'unknown', 5).exceeded, false);
});

test('licensing: التحقق من تواريخ الترخيص', () => {
    assert.equal(validateLicense({ startsAt: new Date().toISOString(), endsAt: new Date(Date.now() - DAY).toISOString() }).ok, false);
    assert.equal(validateLicense({ startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + DAY).toISOString(), graceDays: 5 }).ok, true);
    assert.equal(validateLicense({ graceDays: 1000 }).ok, false);
    assert.equal(validateLicense({ status: 'whatever' }).ok, false);
});

test('plans: الباقات الافتراضية قابلة للتعديل والتحقق', () => {
    assert.ok(PLAN_IDS.length >= 4);
    for (const plan of Object.values(DEFAULT_PLANS)) {
        assert.equal(validatePlan(plan).ok, true, `الباقة ${plan.id} غير صالحة`);
    }
    const edited = normalizePlan({ id: 'growth', name: 'نمو+', features: ['pos', 'aiAssistant'], limits: { branches: 5 } });
    assert.ok(edited.features.includes('sales')); // pos تعتمد على sales
    assert.ok(edited.features.includes('categoriesProducts'));
    assert.ok(edited.features.includes('digitalMenu'));
    const registry = buildPlanRegistry([edited]);
    assert.equal(registry.growth.name, 'نمو+');
    assert.equal(registry.growth.limits.branches, 5);
    assert.equal(getPlan(registry, 'missing').id, 'starter');

    const broken = buildPlanRegistry([{ id: 'bad id!', features: ['nope'] }, { ...DEFAULT_PLANS.pro, name: 'برو' }]);
    assert.equal(broken.pro.name, 'برو', 'قالب تالف يجب ألا يُسقط البقية');

    const domainPlan = normalizePlan({ id: 'x', features: ['customDomain'], limits: {} });
    assert.ok(domainPlan.features.includes('customDomain'));
    assert.equal(domainPlan.features.includes('pos'), false);
});

test('policy: الهوية والعزل والميزات والصلاحيات', () => {
    const t = tenant();
    const memberActor = buildActor({ uid: 'u1', memberDoc: { tenantId: 't1', role: 'cashier', active: true } });
    const ok = authorizeTenant({ actor: memberActor, tenant: t, plans, permission: 'sales.create', feature: 'pos', write: true });
    assert.equal(ok.allowed, true);
    assert.ok(ok.entitlements.features.pos);

    const wrongPermission = authorizeTenant({ actor: memberActor, tenant: t, plans, permission: 'accounting.view', feature: 'accounting' });
    assert.equal(wrongPermission.allowed, false);
    assert.equal(wrongPermission.code, DENY.PERMISSION_DENIED);

    const crossTenant = authorizeTenant({ actor: memberActor, tenant: t, tenantId: 't2', plans, permission: 'sales.create' });
    assert.equal(crossTenant.allowed, false);
    assert.equal(crossTenant.code, DENY.TENANT_MISMATCH);

    const outsider = buildActor({ uid: 'u2', memberDoc: { tenantId: 't2', role: 'owner' } });
    assert.equal(authorizeTenant({ actor: outsider, tenant: t, plans }).code, DENY.FORBIDDEN);

    const anonymous = buildActor({ uid: null });
    assert.equal(authorizeTenant({ actor: anonymous, tenant: t, plans }).code, DENY.UNAUTHENTICATED);
});

test('policy: الميزة غير المشمولة تُرفض حتى لمالك المطعم', () => {
    const t = tenant({ planId: 'starter' });
    const owner = buildActor({ uid: 'u1', memberDoc: { tenantId: 't1', role: 'owner' } });
    const denied = authorizeTenant({ actor: owner, tenant: t, plans, permission: 'pos.use', feature: 'pos' });
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, DENY.FEATURE_NOT_ENTITLED);
    assert.equal(denied.entitlements.features.pos, false);

    // بعد تفعيل الميزة كتخصيص للمطعم تصبح مسموحة
    const withOverride = tenant({ planId: 'starter', features: { pos: true } });
    assert.equal(authorizeTenant({ actor: owner, tenant: withOverride, plans, permission: 'pos.use', feature: 'pos' }).allowed, true);
});

test('policy: الترخيص المنتهي يمنع الكتابة ويسمح بالقراءة', () => {
    const t = tenant({ license: { endsAt: new Date(Date.now() - 60 * DAY).toISOString(), graceDays: 0 } });
    const owner = buildActor({ uid: 'u1', memberDoc: { tenantId: 't1', role: 'owner' } });
    const write = authorizeTenant({ actor: owner, tenant: t, plans, permission: 'sales.view', feature: 'sales', write: true });
    assert.equal(write.allowed, false);
    assert.equal(write.code, DENY.LICENSE_INACTIVE);

    const read = authorizeTenant({ actor: owner, tenant: t, plans, permission: 'sales.view', feature: null, write: false });
    assert.equal(read.allowed, true, 'القراءة للتصدير تبقى متاحة للمالك');
});

test('policy: المطعم الموقوف لا يسمح حتى للمالك', () => {
    const t = tenant({ status: 'suspended' });
    const owner = buildActor({ uid: 'u1', memberDoc: { tenantId: 't1', role: 'owner' } });
    const result = authorizeTenant({ actor: owner, tenant: t, plans, permission: 'sales.view', write: false });
    assert.equal(result.allowed, false);
    assert.equal(result.code, DENY.TENANT_INACTIVE);
});

test('policy: عضوية موقوفة', () => {
    const t = tenant();
    const actor = buildActor({ uid: 'u1', memberDoc: { tenantId: 't1', role: 'manager', active: false } });
    const result = authorizeTenant({ actor, tenant: t, plans, permission: 'sales.view' });
    assert.equal(result.code, DENY.MEMBERSHIP_INACTIVE);
});

test('policy: لوحة المنصة لا تُفتح بالدور المدموج في التوكن', () => {
    const fake = { authenticated: true, uid: 'x', platformAdmin: false, platformRole: 'platform_owner', memberships: [] };
    const denied = authorizePlatform({ actor: fake, permission: 'platform.tenants.manage' });
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, DENY.FORBIDDEN);

    const support = buildActor({ uid: 's', userDoc: { platformAdmin: true, platformRole: 'platform_support' } });
    assert.equal(authorizePlatform({ actor: support, permission: 'platform.tenants.view' }).allowed, true);
    assert.equal(authorizePlatform({ actor: support, permission: 'platform.license.manage' }).allowed, false);

    const owner = buildActor({ uid: 'o', userDoc: { platformAdmin: true, platformRole: 'platform_owner' } });
    assert.equal(authorizePlatform({ actor: owner, permission: 'platform.license.manage' }).allowed, true);

    assert.equal(authorizePlatform({ actor: owner, permission: 'sales.view' }).code, DENY.INVALID_INPUT);
});

test('policy: مسؤول المنصة يتجاوز صلاحيات المطعم لكن ليس قيود الترخيص الكتابية', () => {
    const t = tenant({ status: 'suspended' });
    const admin = buildActor({ uid: 'o', userDoc: { platformAdmin: true, platformRole: 'platform_owner' } });
    const result = authorizeTenant({ actor: admin, tenant: t, plans, permission: null, feature: 'pos' });
    assert.equal(result.allowed, true);
});

test('policy: أوضاع التخزين تحكم ميزات المزامنة', () => {
    const t = tenant({ storage: { mode: 'local' } });
    const owner = buildActor({ uid: 'u1', memberDoc: { tenantId: 't1', role: 'owner' } });
    const denied = authorizeTenant({ actor: owner, tenant: t, plans, permission: null, feature: 'cloudSync' });
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, DENY.FEATURE_NOT_ENTITLED);
});

test('policy: بوابات العمليات معرّفة بالكامل', () => {
    for (const [operation, gate] of Object.entries(OPERATION_GATES)) {
        assert.ok(gate.permission, `${operation} بلا صلاحية`);
        assert.ok(SYSTEMS[gate.feature], `${operation} بميزة غير معروفة`);
        assert.equal(gateForOperation(operation).permission, gate.permission);
    }
    assert.equal(gateForOperation('unknown.op'), null);
});

test('policy: assertAuthorized يرمي PolicyError برمز', () => {
    assert.throws(() => assertAuthorized({ allowed: false, code: 'X', reason: 'no' }), err => {
        assert.ok(err instanceof PolicyError);
        assert.equal(err.code, 'X');
        return true;
    });
    assert.equal(assertAuthorized({ allowed: true }).allowed, true);
});
