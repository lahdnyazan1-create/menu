// ============================================================
//  مخزن المنصة على Firestore (يُستخدم داخل Cloud Functions فقط)
//  يطبّق نفس واجهة createMemoryPlatformStore حتى تعمل نفس طبقة
//  القواعد (js/platform/api.js) على السيرفر بلا نسخة ثانية.
// ============================================================

import { FieldValue } from 'firebase-admin/firestore';
import { buildPlanRegistry } from './platform/plans.js';

const TENANT_COLLECTION = 'platformTenants';
const PLANS_DOC = 'platformConfig/plans';
const AUDIT_COLLECTION = 'platformAudit';

export function createFirestorePlatformStore({ db }) {
    const now = () => new Date().toISOString();

    async function mirrorTenant(tenant) {
        // نسخة محدودة على بطاقة المطعم العامة/التشغيلية (بدون أسرار)
        await db.doc(`tenants/${tenant.id}`).set({
            slug: tenant.id,
            name: tenant.name,
            active: tenant.status === 'active',
            status: tenant.status,
            planId: tenant.planId,
            license: tenant.license || null,
            features: tenant.features || {},
            limits: tenant.limits || {},
            storage: tenant.storage || null,
            version: tenant.version || null,
            branding: tenant.branding || null,
            contact: tenant.contact || null,
            updatedAt: now()
        }, { merge: true });
    }

    return {
        mode: 'cloud',

        async listTenants() {
            const snap = await db.collection(TENANT_COLLECTION).orderBy('createdAt', 'desc').limit(500).get();
            return snap.docs.map(d => ({ id: d.id, ...d.data() }));
        },

        async getTenant(id) {
            const snap = await db.doc(`${TENANT_COLLECTION}/${id}`).get();
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
        },

        async saveTenant(tenant) {
            if (!tenant?.id) throw new Error('المطعم بلا معرّف');
            await db.doc(`${TENANT_COLLECTION}/${tenant.id}`).set({ ...tenant, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            await mirrorTenant(tenant);
            return tenant;
        },

        async listPlans() {
            const snap = await db.doc(PLANS_DOC).get();
            if (!snap.exists) return [];
            return Object.values(snap.data().items || {});
        },

        async getPlan(id) {
            const plans = await this.listPlans();
            return plans.find(p => p.id === id) || null;
        },

        async savePlan(plan) {
            await db.doc(PLANS_DOC).set({
                items: { [plan.id]: plan },
                updatedAt: now()
            }, { merge: true });
            return plan;
        },

        async planRegistry() {
            return buildPlanRegistry(await this.listPlans());
        },

        async appendAudit(entry) {
            await db.collection(AUDIT_COLLECTION).doc(entry.id).set(entry);
            return entry;
        },

        async listAudit({ limit = 200, tenantId = null } = {}) {
            let query = db.collection(AUDIT_COLLECTION).orderBy('at', 'desc').limit(Math.min(limit, 500));
            if (tenantId) query = db.collection(AUDIT_COLLECTION).where('tenantId', '==', tenantId).limit(Math.min(limit, 500));
            const snap = await query.get();
            return snap.docs.map(d => d.data()).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
        },

        async getAdmin(uid) {
            const snap = await db.doc(`users/${uid}`).get();
            if (!snap.exists || snap.data().platformAdmin !== true) return null;
            return { uid, ...snap.data() };
        },

        async listAdmins() {
            const snap = await db.collection('users').where('platformAdmin', '==', true).limit(100).get();
            return snap.docs.map(d => ({ uid: d.id, ...d.data() }));
        }
    };
}
