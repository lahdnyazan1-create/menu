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
const INVOICES = 'platformInvoices';
const TEMPLATES = 'platformTemplates';
const ADDONS = 'platformAddons';
const RELEASES = 'platformReleases';
const NOTIFICATIONS = 'platformNotifications';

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
        },

        async listBranches(tenantId) {
            const snap = await db.collection(TENANT_COLLECTION).doc(tenantId).collection('branches').limit(200).get();
            return snap.docs.map(d => ({ id: d.id, tenantId, ...d.data() }));
        },
        async saveBranch(tenantId, branch) {
            await db.doc(`${TENANT_COLLECTION}/${tenantId}/branches/${branch.id}`).set({ ...branch, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            return branch;
        },
        async deleteBranch(tenantId, branchId) {
            await db.doc(`${TENANT_COLLECTION}/${tenantId}/branches/${branchId}`).delete();
            return true;
        },

        async listMembers(tenantId) {
            const snap = await db.collection(TENANT_COLLECTION).doc(tenantId).collection('members').limit(200).get();
            return snap.docs.map(d => ({ uid: d.id, tenantId, ...d.data() }));
        },
        async saveMember(tenantId, member) {
            const { uid, ...data } = member;
            await db.doc(`${TENANT_COLLECTION}/${tenantId}/members/${uid}`).set({ ...data, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            await db.doc(`tenants/${tenantId}/members/${uid}`).set({ ...data, uid, updatedAt: now() }, { merge: true });
            return member;
        },
        async deleteMember(tenantId, uid) {
            await db.doc(`${TENANT_COLLECTION}/${tenantId}/members/${uid}`).delete();
            await db.doc(`tenants/${tenantId}/members/${uid}`).delete();
            return true;
        },

        async listInvoices({ tenantId = null, limit = 500 } = {}) {
            let query = db.collection(INVOICES).orderBy('issuedAt', 'desc').limit(Math.min(limit, 500));
            if (tenantId) query = db.collection(INVOICES).where('tenantId', '==', tenantId).limit(Math.min(limit, 500));
            const snap = await query.get();
            return snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt))).slice(0, limit);
        },
        async getInvoice(invoiceId) {
            const snap = await db.doc(`${INVOICES}/${invoiceId}`).get();
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
        },
        async saveInvoice(invoice) {
            await db.doc(`${INVOICES}/${invoice.id}`).set({ ...invoice, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            return invoice;
        },

        async listTemplates() {
            const snap = await db.collection(TEMPLATES).limit(200).get();
            return snap.docs.map(d => ({ id: d.id, ...d.data() }));
        },
        async saveTemplate(template) {
            await db.doc(`${TEMPLATES}/${template.id}`).set({ ...template, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            return template;
        },

        async listAddons() {
            const snap = await db.collection(ADDONS).limit(200).get();
            return snap.docs.map(d => ({ id: d.id, ...d.data() }));
        },
        async saveAddon(addon) {
            await db.doc(`${ADDONS}/${addon.id}`).set({ ...addon, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            return addon;
        },

        async listReleases({ limit = 50 } = {}) {
            const snap = await db.collection(RELEASES).orderBy('createdAt', 'desc').limit(Math.min(limit, 200)).get();
            return snap.docs.map(d => ({ id: d.id, ...d.data() }));
        },
        async saveRelease(release) {
            await db.doc(`${RELEASES}/${release.id}`).set({ ...release, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            return release;
        },

        async listNotifications({ limit = 100, tenantId = null } = {}) {
            const snap = await db.collection(NOTIFICATIONS).orderBy('createdAt', 'desc').limit(Math.min(limit, 300)).get();
            return snap.docs.map(d => ({ id: d.id, ...d.data() }))
                .filter(item => !tenantId || item.audience === 'all' || item.tenantId === tenantId)
                .slice(0, limit);
        },
        async getNotification(notificationId) {
            const snap = await db.doc(`${NOTIFICATIONS}/${notificationId}`).get();
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
        },
        async saveNotification(notification) {
            await db.doc(`${NOTIFICATIONS}/${notification.id}`).set({ ...notification, savedAt: FieldValue.serverTimestamp() }, { merge: true });
            return notification;
        }
    };
}
