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
        async listAdmins() { return [...admins.values()].map(clone); }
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
