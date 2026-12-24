import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPlatformStore } from '../js/platform/store.js';
import { createTenant } from '../js/platform/api.js';
import { buildActor, authorizeTenant } from '../js/platform/policy.js';
import {
    listBranches, saveBranch, deleteBranch,
    listMembers, saveMember, removeMember,
    setSubscription, listInvoices, createInvoice, setInvoiceStatus,
    listTemplates, saveTemplate, assignTemplate,
    getMenuExperience, saveMenuExperience,
    listAddons, saveAddon, setTenantAddon,
    listNotifications, createNotification, markNotificationRead,
    listReleases, createRelease, getOnboarding, setOnboardingStep,
    saasOverview, buildAlerts, BILLING_CYCLES, SUBSCRIPTION_STATUSES
} from '../js/platform/saas.js';

const owner = buildActor({ uid: 'admin-1', userDoc: { platformAdmin: true, platformRole: 'platform_owner', name: 'مالك' } });
const support = buildActor({ uid: 'supp-1', userDoc: { platformAdmin: true, platformRole: 'platform_support', name: 'دعم' } });
const stranger = buildActor({ uid: 'u-1', userDoc: { name: 'مستخدم' } });

const baseInput = {
    name: 'مطعم الشام',
    slug: 'al-sham',
    planId: 'growth',
    contact: { ownerName: 'أحمد', email: 'owner@example.com' },
    license: { startsAt: new Date(Date.now() - 86400000).toISOString(), endsAt: new Date(Date.now() + 60 * 86400000).toISOString(), graceDays: 7 },
    storage: { mode: 'cloud' }
};

async function seeded() {
    const store = createMemoryPlatformStore();
    const tenant = await createTenant({ actor: owner, store, input: baseInput });
    await store.saveMember(tenant.id, {
        uid: 'owner-uid', tenantId: tenant.id, name: 'أحمد', email: 'owner@example.com',
        role: 'owner', permissions: ['*'], active: true, branchIds: [], createdAt: new Date().toISOString()
    });
    return { store, tenant };
}

test('saas: الفروع تُتحقق وتُفرض حدود الباقة', async () => {
    const { store, tenant } = await seeded();
    const main = await saveBranch({ actor: owner, store, tenantId: tenant.id, branch: { name: 'الفرع الرئيسي', code: 'MAIN', address: 'رام الله' } });
    assert.equal(main.isDefault, true);
    assert.equal(main.status, 'active');
    const second = await saveBranch({ actor: owner, store, tenantId: tenant.id, branch: { name: 'فرع البالوع', code: 'BAL', isDefault: true } });
    assert.equal(second.isDefault, true);
    const branches = await listBranches({ actor: support, store, tenantId: tenant.id });
    assert.equal(branches.filter(item => item.isDefault).length, 1);
    assert.equal(branches.find(item => item.id === main.id).isDefault, false);
    await assert.rejects(() => saveBranch({ actor: support, store, tenantId: tenant.id, branch: { name: 'x', code: 'X' } }), /صلاحية|دورك|متاحة/);
    await assert.rejects(() => saveBranch({ actor: owner, store, tenantId: tenant.id, branch: { name: 'فرع', code: 'bad code' } }), /رمز/);
    await assert.rejects(() => saveBranch({ actor: owner, store, tenantId: tenant.id, branch: { name: 'مكرر', code: 'MAIN' } }), /مستخدم مسبقاً/);
    await deleteBranch({ actor: owner, store, tenantId: tenant.id, branchId: main.id });
    await assert.rejects(() => deleteBranch({ actor: owner, store, tenantId: tenant.id, branchId: second.id }), /الفرع الوحيد/);
});

test('saas: المستخدمون والأدوار ومنع إزالة المالك الوحيد', async () => {
    const { store, tenant } = await seeded();
    const cashier = await saveMember({ actor: owner, store, tenantId: tenant.id, member: {
        name: 'سالم', email: 'cashier@example.com', role: 'cashier'
    } });
    assert.equal(cashier.role, 'cashier');
    await assert.rejects(() => saveMember({ actor: owner, store, tenantId: tenant.id, member: {
        name: 'مكرر', email: 'cashier@example.com', role: 'manager'
    } }), /مستخدم مسبقاً/);
    assert.ok(cashier.permissions.includes('sales.create'));
    assert.ok(!cashier.permissions.includes('accounting.view'));
    const members = await listMembers({ actor: owner, store, tenantId: tenant.id });
    assert.equal(members.length, 2);
    await assert.rejects(() => removeMember({ actor: owner, store, tenantId: tenant.id, uid: 'owner-uid' }), /مالك.*الوحيد/);
    await removeMember({ actor: owner, store, tenantId: tenant.id, uid: cashier.uid });
    assert.equal((await listMembers({ actor: owner, store, tenantId: tenant.id })).length, 1);
});

test('saas: الاشتراك والفوترة وحالات الفاتورة', async () => {
    const { store, tenant } = await seeded();
    const subscription = await setSubscription({ actor: owner, store, tenantId: tenant.id, subscription: {
        planId: 'pro', cycle: 'yearly', status: 'active', priceMinor: 120000
    } });
    assert.equal(subscription.planId, 'pro');
    assert.equal(subscription.subscription.cycle, 'yearly');
    assert.equal(BILLING_CYCLES.yearly.months, 12);
    assert.equal(SUBSCRIPTION_STATUSES.active.active, true);

    const invoice = await createInvoice({ actor: owner, store, tenantId: tenant.id, invoice: {
        amountMinor: 120000, currency: 'ILS', lines: [{ label: 'اشتراك سنوي', amountMinor: 120000 }]
    } });
    assert.equal(invoice.status, 'draft');
    const sent = await setInvoiceStatus({ actor: owner, store, invoiceId: invoice.id, status: 'sent' });
    assert.equal(sent.status, 'sent');
    const paid = await setInvoiceStatus({ actor: owner, store, invoiceId: invoice.id, status: 'paid', method: 'bank' });
    assert.equal(paid.status, 'paid');
    assert.ok(paid.paidAt);
    await assert.rejects(() => setInvoiceStatus({ actor: owner, store, invoiceId: invoice.id, status: 'sent' }), /المدفوعة/);
    await assert.rejects(() => listInvoices({ actor: stranger, store }), /صلاحية|دورك|متاحة/);
    assert.equal((await listInvoices({ actor: support, store, tenantId: tenant.id })).length, 1);
});

test('saas: القوالب والهوية واستوديو المنيو', async () => {
    const { store, tenant } = await seeded();
    const template = await saveTemplate({ actor: owner, store, template: {
        id: 'modern-gold', name: 'عصري ذهبي', category: 'modern',
        design: { primaryColor: '#AA8800', accentColor: '#112233', backgroundColor: '#FFFFFF', surfaceColor: '#FAFAFA', textColor: '#111111', radius: 22 }
    } });
    assert.equal(template.id, 'modern-gold');
    assert.equal(template.design.primaryColor, '#AA8800');
    await assert.rejects(() => saveTemplate({ actor: owner, store, template: { id: 'bad', name: 'خاطئ', design: { primaryColor: 'red' } } }), /لون/);
    const assigned = await assignTemplate({ actor: owner, store, tenantId: tenant.id, templateId: 'modern-gold' });
    assert.equal(assigned.branding.menuTemplate, 'modern-gold');
    assert.equal(assigned.menuExperience.templateId, 'modern-gold');

    const saved = await saveMenuExperience({ actor: owner, store, tenantId: tenant.id, experience: {
        templateId: 'modern-gold', layout: { headerStyle: 'minimal', productsStyle: 'list', cartStyle: 'drawer' },
        visibility: { showSearch: false }, headline: 'منيو الشام'
    } });
    assert.equal(saved.menuExperience.layout.productsStyle, 'list');
    assert.equal(saved.menuExperience.visibility.showSearch, false);
    const experience = await getMenuExperience({ actor: support, store, tenantId: tenant.id });
    assert.equal(experience.source, 'local');
    assert.equal(experience.previewUrl, `/r/${tenant.id}`);
});

test('saas: الإضافات تُفعّل الميزة وتحترم الصلاحيات', async () => {
    const { store, tenant } = await seeded();
    const addon = await saveAddon({ actor: owner, store, addon: {
        id: 'loyalty-plus', name: 'ولاء متقدم', featureId: 'loyalty', priceMinor: 1500
    } });
    assert.equal(addon.featureId, 'loyalty');
    const enabled = await setTenantAddon({ actor: owner, store, tenantId: tenant.id, addonId: 'loyalty-plus', enabled: true });
    assert.equal(enabled.features.loyalty, true);
    assert.equal(enabled.addons['loyalty-plus'].status, 'active');
    const disabled = await setTenantAddon({ actor: owner, store, tenantId: tenant.id, addonId: 'loyalty-plus', enabled: false });
    assert.equal(disabled.features.loyalty, false);
    assert.equal((await listAddons({ actor: support, store })).length, 1);
    await assert.rejects(() => saveAddon({ actor: support, store, addon: { id: 'x', name: 'x', featureId: 'loyalty' } }), /صلاحية|دورك/);
});

test('saas: الإشعارات والقراءة لكل مسؤول', async () => {
    const { store, tenant } = await seeded();
    const note = await createNotification({ actor: owner, store, notification: {
        type: 'warning', title: 'تجديد قريب', message: 'جدّد الترخيص', audience: 'tenant', tenantId: tenant.id
    } });
    assert.equal(note.audience, 'tenant');
    const forAdmin = await listNotifications({ actor: owner, store });
    assert.equal(forAdmin.length, 1);
    assert.equal(forAdmin[0].read, false);
    await markNotificationRead({ actor: owner, store, notificationId: note.id });
    assert.equal((await listNotifications({ actor: owner, store }))[0].read, true);
    assert.equal((await listNotifications({ actor: support, store }))[0].read, false);
});

test('saas: الإصدارات والتهيئة والملخص والتنبيهات', async () => {
    const { store, tenant } = await seeded();
    const release = await createRelease({ actor: owner, store, release: { version: '1.2.0', channel: 'stable', notes: 'تحسينات' } });
    assert.equal(release.status, 'published');
    assert.equal(release.version, '1.2.0');
    const releases = await listReleases({ actor: support, store });
    assert.equal(releases.length, 1);
    assert.equal((await store.getTenant(tenant.id)).version.app, '1.2.0');

    const onboarding = await getOnboarding({ actor: owner, store, tenantId: tenant.id });
    assert.ok(onboarding.steps.some(step => step.id === 'branch'));
    assert.equal(onboarding.steps.find(step => step.id === 'owner').done, true);
    assert.equal(onboarding.ready, false);
    const updated = await setOnboardingStep({ actor: owner, store, tenantId: tenant.id, stepId: 'menu', done: true });
    assert.equal(updated.steps.find(step => step.id === 'menu').done, true);

    await setSubscription({ actor: owner, store, tenantId: tenant.id, subscription: { planId: 'pro', cycle: 'yearly', status: 'active', priceMinor: 120000 } });
    const overview = await saasOverview({ actor: owner, store });
    assert.equal(overview.totals.tenants, 1);
    assert.equal(overview.totals.users, 1);
    assert.ok(overview.totals.mrrMinor > 0);
    assert.ok(overview.alerts.some(alert => alert.id === `branch:${tenant.id}`));

    const alerts = buildAlerts({
        tenants: [{ id: 't1', name: 't', status: 'active', license: { endsAt: new Date(Date.now() - 1000).toISOString() } }],
        branches: [], members: [], invoices: [], notifications: []
    });
    assert.ok(alerts.some(item => item.severity === 'critical'));
});


test('saas: صلاحيات المستخدم المخصّصة تُفرض على السيرفر وتُقصّ للمعروف فقط', async () => {
    const { store, tenant } = await seeded();
    const member = await saveMember({ actor: owner, store, tenantId: tenant.id, member: {
        name: 'مشرف مبيعات', email: 'limited@example.com', role: 'manager',
        permissions: ['sales.view', 'inventory.view', 'permission.unknown']
    } });
    assert.deepEqual(member.permissions.sort(), ['inventory.view', 'sales.view']);
    const actor = buildActor({
        uid: member.uid,
        memberDoc: { tenantId: tenant.id, role: 'manager', permissions: ['sales.view', 'permission.unknown'] }
    });
    const plans = await store.planRegistry();
    assert.equal(authorizeTenant({ actor, tenant, plans, permission: 'sales.view', write: false }).allowed, true);
    const denied = authorizeTenant({ actor, tenant, plans, permission: 'sales.create', write: false });
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, 'PERMISSION_DENIED');
});
