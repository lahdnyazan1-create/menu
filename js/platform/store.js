// ============================================================
//  Lamsa Platform — مخزن المنصة (واجهة موحّدة)
//  memory: للاختبارات وللمعاينة المحلية (تبدأ فارغة دائماً)
//  cloud:  يقرأ عبر callables فقط — لا كتابة مباشرة على Firestore
// ============================================================

import { buildPlanRegistry } from './plans.js';

export function createMemoryPlatformStore(seed = {}) {
    const tenants = new Map((seed.tenants || []).map(t => [t.id, clone(t)]));
    const plans = new Map((seed.plans || []).map(p => [p.id, clone(p)]));
    let audit = clone(seed.audit || []);
    const admins = new Map((seed.admins || []).map(a => [a.uid, clone(a)]));
    const branches = new Map();
    for (const branch of seed.branches || []) {
        const list = branches.get(branch.tenantId) || new Map();
        list.set(branch.id, clone(branch));
        branches.set(branch.tenantId, list);
    }
    const members = new Map();
    for (const member of seed.members || []) {
        const list = members.get(member.tenantId) || new Map();
        list.set(member.uid, clone(member));
        members.set(member.tenantId, list);
    }
    const invoices = new Map((seed.invoices || []).map(i => [i.id, clone(i)]));
    const templates = new Map((seed.templates || []).map(t => [t.id, clone(t)]));
    const addons = new Map((seed.addons || []).map(a => [a.id, clone(a)]));
    let releases = clone(seed.releases || []);
    const notifications = new Map((seed.notifications || []).map(n => [n.id, clone(n)]));

    function clone(value) {
        return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    }

    return {
        mode: 'memory',
        async listTenants() { return [...tenants.values()].map(clone); },
        async getTenant(id) { return tenants.has(id) ? clone(tenants.get(id)) : null; },
        async saveTenant(tenant) {
            if (!tenant?.id) throw new Error('المطعم بلا معرّف');
            tenants.set(tenant.id, clone(tenant));
            return clone(tenant);
        },
        async listPlans() { return [...plans.values()].map(clone); },
        async getPlan(id) { return plans.has(id) ? clone(plans.get(id)) : null; },
        async savePlan(plan) {
            plans.set(plan.id, clone(plan));
            return clone(plan);
        },
        async planRegistry() { return buildPlanRegistry([...plans.values()]); },
        async appendAudit(entry) {
            audit = [clone(entry), ...audit].slice(0, 2000);
            return clone(entry);
        },
        async listAudit({ limit = 200, tenantId = null } = {}) {
            return audit.filter(a => !tenantId || a.tenantId === tenantId).slice(0, limit).map(clone);
        },
        async getAdmin(uid) { return admins.has(uid) ? clone(admins.get(uid)) : null; },
        async listAdmins() { return [...admins.values()].map(clone); },

        async listBranches(tenantId) { return [...(branches.get(tenantId)?.values() || [])].map(clone); },
        async saveBranch(tenantId, branch) {
            const list = branches.get(tenantId) || new Map();
            list.set(branch.id, clone(branch));
            branches.set(tenantId, list);
            return clone(branch);
        },
        async deleteBranch(tenantId, branchId) {
            branches.get(tenantId)?.delete(branchId);
            return true;
        },

        async listMembers(tenantId) { return [...(members.get(tenantId)?.values() || [])].map(clone); },
        async saveMember(tenantId, member) {
            const list = members.get(tenantId) || new Map();
            list.set(member.uid, clone(member));
            members.set(tenantId, list);
            return clone(member);
        },
        async deleteMember(tenantId, uid) {
            members.get(tenantId)?.delete(uid);
            return true;
        },

        async listInvoices({ tenantId = null, limit = 500 } = {}) {
            return [...invoices.values()]
                .filter(item => !tenantId || item.tenantId === tenantId)
                .sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)))
                .slice(0, limit).map(clone);
        },
        async getInvoice(invoiceId) { return invoices.has(invoiceId) ? clone(invoices.get(invoiceId)) : null; },
        async saveInvoice(invoice) {
            invoices.set(invoice.id, clone(invoice));
            return clone(invoice);
        },

        async listTemplates() { return [...templates.values()].map(clone); },
        async saveTemplate(template) {
            templates.set(template.id, clone(template));
            return clone(template);
        },

        async listAddons() { return [...addons.values()].map(clone); },
        async saveAddon(addon) {
            addons.set(addon.id, clone(addon));
            return clone(addon);
        },

        async listReleases({ limit = 50 } = {}) {
            return releases.slice(0, limit).map(clone);
        },
        async saveRelease(release) {
            releases = [clone(release), ...releases.filter(item => item.id !== release.id)].slice(0, 500);
            return clone(release);
        },

        async listNotifications({ limit = 100, tenantId = null } = {}) {
            return [...notifications.values()]
                .filter(item => !tenantId || item.audience === 'all' || item.tenantId === tenantId)
                .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
                .slice(0, limit).map(clone);
        },
        async getNotification(notificationId) { return notifications.has(notificationId) ? clone(notifications.get(notificationId)) : null; },
        async saveNotification(notification) {
            notifications.set(notification.id, clone(notification));
            return clone(notification);
        }
    };
}

/**
 * مخزن سحابي عبر Cloud Functions.
 * كل عمليات الكتابة تمر بدوال المنصة (تحقق على السيرفر).
 * authActor: دالة تعيد { uid, token } بعد تسجيل الدخول.
 */
export function createCloudPlatformStore({ callFunction, sdk, auth }) {
    if (!callFunction) throw new Error('callFunction مطلوب');
    const cache = { tenants: [], plans: [], audit: [] };

    async function call(name, payload = {}) {
        const result = await callFunction(name, payload);
        if (!result?.ok) throw new Error(result?.error || 'فشل الاتصال بالمنصة');
        return result;
    }

    return {
        mode: 'cloud',
        async listTenants() {
            const result = await call('platformListTenants');
            cache.tenants = result.tenants || [];
            return cache.tenants;
        },
        async getTenant(id) {
            const result = await call('platformGetTenant', { tenantId: id });
            return result.tenant;
        },
        async saveTenant(tenant) {
            const result = await call('platformUpdateTenant', { tenantId: tenant.id, patch: tenant });
            return result.tenant;
        },
        async createTenant(input) {
            const result = await call('platformCreateTenant', { input });
            return result.tenant;
        },
        async setLicense(tenantId, license) {
            return (await call('platformSetLicense', { tenantId, license })).tenant;
        },
        async setEntitlements(tenantId, features) {
            return (await call('platformSetEntitlements', { tenantId, features })).tenant;
        },
        async setStorage(tenantId, storage) {
            return (await call('platformSetStorage', { tenantId, storage })).tenant;
        },
        async setStatus(tenantId, status, note = '') {
            return (await call('platformSetStatus', { tenantId, status, note })).tenant;
        },
        async listPlans() {
            const result = await call('platformListPlans');
            cache.plans = result.plans || [];
            return cache.plans;
        },
        async savePlan(plan) {
            const result = await call('platformSavePlan', { plan });
            return result.plan;
        },
        async planRegistry() {
            return buildPlanRegistry(await this.listPlans());
        },
        async listAudit({ limit = 200, tenantId = null } = {}) {
            const result = await call('platformListAudit', { limit, tenantId });
            cache.audit = result.entries || [];
            return cache.audit;
        },
        async appendAudit() {
            throw new Error('سجل التدقيق يُكتب على السيرفر فقط');
        },
        async getAdmin(uid) {
            const result = await call('platformGetAdmin', { uid }).catch(() => ({ admin: null }));
            return result.admin;
        },
        async listAdmins() {
            return (await call('platformListAdmins')).admins || [];
        }
    };
}
