// ============================================================
//  Lamsa Ops — مخزن سحابي (Firebase / Firestore) — معطّل عمداً
//
//  الحالة (M0.5): هذا الملف **غير مستورد** في إقلاع التطبيق
//  (js/ops/ui/app.js يستخدم service-store عبر LAN). أُبقي كمسار
//  مرجعي موثّق للمرحلة السحابية، وأي تفعيل يتطلب مراجعة أمنية
//  كاملة أولاً. لا تعده للواجهة دون اختبار صلاحيات/قواعد.
// ============================================================
//  يقرأ مستأجراً واحداً من tenants/{slug} ويشترك حياً في مجموعات
//  التشغيل، ويكتب عبر Cloud Functions (المسار الآمن للعمليات
//  المركّبة مثل البيع) مع fallback لكتابة المستندات المباشرة.
//
//  متطلبات النشر:
//   1) firestore.rules + firestore.indexes.json (مرفقة في المستودع)
//   2) Functions: opsCommitSale / opsReceivePurchaseOrder / ... (functions/)
//   3) تفعيل المزايا: tenants/{slug}.features / plan
// ============================================================

export const CLOUD_STORE_STATUS = 'legacy-disabled';

const COLLECTIONS = [
    'branches', 'members', 'categories', 'products', 'inventoryItems', 'stockLevels',
    'stockMoves', 'suppliers', 'purchaseOrders', 'recipes', 'accounts', 'journals',
    'sales', 'payments', 'refunds', 'customers', 'coupons', 'drivers', 'deliveries',
    'sessions', 'zones', 'domains', 'auditLog', 'fees', 'employeeAdvances', 'payrollRuns',
    'financialAccounts', 'financialTransfers', 'reconciliations', 'financialPeriods',
    'costCenters', 'costAllocations'
];

const STATE_KEYS = {
    inventoryItems: 'items',
    stockLevels: 'levels'
};

function stateKeyFor(collection) {
    return STATE_KEYS[collection] || collection;
}

/**
 * @param {object} opts { db, functions, slug, sdk } حيث sdk = كائن دوال Firestore
 */
export async function createCloudStore({ db, functions, slug, sdk }) {
    const {
        collection, doc, getDoc, getDocs, setDoc, onSnapshot, query, orderBy, limit
    } = sdk;
    const listeners = new Set();
    let state = null;
    let ready = false;
    const unsubs = [];

    function notify() {
        for (const fn of listeners) {
            try { fn(state); } catch (err) { console.error(err); }
        }
    }

    async function loadTenantDoc() {
        const snap = await getDoc(doc(db, 'tenants', slug));
        if (!snap.exists()) throw new Error('المطعم غير موجود');
        const tenant = { slug, ...snap.data() };
        const settingsSnap = await getDoc(doc(db, 'tenants', slug, 'settings', 'ops')).catch(() => null);
        const settings = settingsSnap?.exists?.() ? settingsSnap.data() : {};
        return { tenant, settings };
    }

    async function loadCollection(name) {
        try {
            const snap = await getDocs(collection(db, 'tenants', slug, name));
            return snap.docs.map(d => ({ id: d.id, ...d.data() }));
        } catch (err) {
            console.warn(`[ops] تعذر قراءة ${name}`, err?.code || err);
            return [];
        }
    }

    const base = await loadTenantDoc();
    const loaded = {};
    await Promise.all(COLLECTIONS.map(async name => { loaded[name] = await loadCollection(name); }));

    state = {
        tenant: base.tenant,
        settings: {
            // القيم الافتراضية تُدمج في طبقة العمليات
            ...base.settings,
            currency: base.settings.currency || (base.tenant.currency === '₪' ? 'ILS' : undefined)
        },
        branches: loaded.branches,
        members: loaded.members,
        categories: loaded.categories,
        products: loaded.products,
        items: loaded.inventoryItems,
        levels: loaded.stockLevels,
        stockMoves: loaded.stockMoves,
        suppliers: loaded.suppliers,
        purchaseOrders: loaded.purchaseOrders,
        recipes: loaded.recipes,
        accounts: loaded.accounts,
        journals: loaded.journals,
        sales: loaded.sales,
        payments: loaded.payments,
        refunds: loaded.refunds,
        customers: loaded.customers,
        coupons: loaded.coupons,
        drivers: loaded.drivers,
        deliveries: loaded.deliveries,
        sessions: loaded.sessions,
        zones: loaded.zones,
        domains: loaded.domains,
        auditLog: loaded.auditLog,
        counters: base.tenant.counters || {},
        meta: { version: 1, cloud: true }
    };
    ready = true;

    // الاشتراك الحي في المجموعات الأكثر حركة
    for (const name of ['sales', 'deliveries', 'stockLevels', 'journals']) {
        try {
            const q = query(collection(db, 'tenants', slug, name), orderBy('createdAt', 'desc'), limit(500));
            const unsub = onSnapshot(q, snapshot => {
                const key = stateKeyFor(name);
                state = {
                    ...state,
                    [key]: snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
                };
                notify();
            }, err => console.warn(`[ops] live ${name}`, err?.code));
            unsubs.push(unsub);
        } catch (err) {
            console.warn('[ops] live subscribe failed', name, err);
        }
    }

    async function callFunction(name, payload) {
        if (!functions) throw new Error('Cloud Functions غير مهيأة');
        const { httpsCallable } = sdk;
        const fn = httpsCallable(functions, name);
        const result = await fn({ slug, ...payload });
        return result.data;
    }

    function applyState(updater) {
        state = typeof updater === 'function' ? updater(state) : updater;
        notify();
    }

    return {
        mode: 'cloud',
        slug,
        ready,
        getState: () => state,
        subscribe(fn) {
            listeners.add(fn);
            if (ready && state) fn(state);
            return () => listeners.delete(fn);
        },
        applyState,
        /** كتابة مستند مفرد */
        async saveDoc(collectionName, docId, data, { merge = true } = {}) {
            await setDoc(doc(db, 'tenants', slug, collectionName, docId), data, { merge });
        },
        /** الالتزام ببيع عبر السيرفر (ذرّي) */
        async commitSale(draft, options = {}) {
            const result = await callFunction('opsCommitSale', { draft, options });
            return result;
        },
        async runOperation(operation, payload) {
            return callFunction('opsRunOperation', { operation, payload });
        },
        async reload() {
            const fresh = {};
            await Promise.all(COLLECTIONS.map(async name => { fresh[name] = await loadCollection(name); }));
            applyState(prev => ({
                ...prev,
                branches: fresh.branches,
                products: fresh.products,
                categories: fresh.categories,
                items: fresh.inventoryItems,
                levels: fresh.stockLevels,
                stockMoves: fresh.stockMoves,
                purchaseOrders: fresh.purchaseOrders,
                suppliers: fresh.suppliers,
                recipes: fresh.recipes,
                accounts: fresh.accounts,
                journals: fresh.journals,
                sales: fresh.sales,
                customers: fresh.customers,
                coupons: fresh.coupons,
                drivers: fresh.drivers,
                deliveries: fresh.deliveries,
                sessions: fresh.sessions,
                zones: fresh.zones,
                payments: fresh.payments
            }));
            return state;
        },
        dispose() {
            for (const unsub of unsubs) { try { unsub(); } catch { /* ignore */ } }
        }
    };
}

export { COLLECTIONS };
