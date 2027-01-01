// ============================================================
//  Lamsa Ops — مخزن التشغيل فوق خدمة المطعم المحلية
//  ------------------------------------------------------------
//  * لا LocalStorage ولا كاش متصفح لبيانات التشغيل: الحالة تأتي من
//    قاعدة SQLite في خدمة المطعم، وكل تغيير يُرسل كعمليات ذرّية.
//  * كل تعديل يمر عبر محرك المزامنة (طابور دائم + idempotency +
//    إعادة محاولة + كشف تعارضات) قبل/بعد التثبيت على السيرفر.
//  * الحالة المحلية في الذاكرة نسخة عرض فقط، وتُعاد من السيرفر.
// ============================================================

import { validateImport, applyImportOps, buildExport } from '../domain/import-schema.js';
import { docIdFor } from '../core/doc-id.js';
import { canonicalJson } from '../core/canonical-json.js';
import { mergeChartOfAccounts } from '../domain/coa.js';

const STATE_STORES = {
    branches: 'branches',
    members: 'members',
    products: 'products',
    categories: 'categories',
    items: 'items',
    levels: 'levels',
    stockMoves: 'stockMoves',
    suppliers: 'suppliers',
    zones: 'zones',
    expenses: 'expenses',
    purchaseOrders: 'purchaseOrders',
    fees: 'fees',
    employeeAdvances: 'employeeAdvances',
    payrollRuns: 'payrollRuns',
    financialAccounts: 'financialAccounts',
    financialTransfers: 'financialTransfers',
    reconciliations: 'reconciliations',
    financialPeriods: 'financialPeriods',
    costCenters: 'costCenters',
    costAllocations: 'costAllocations',
    recipes: 'recipes',
    accounts: 'accounts',
    journals: 'journals',
    sales: 'sales',
    payments: 'payments',
    refunds: 'refunds',
    customers: 'customers',
    coupons: 'coupons',
    drivers: 'drivers',
    deliveries: 'deliveries',
    sessions: 'sessions',
    diningZones: 'diningZones',
    diningTables: 'diningTables',
    tableSessions: 'tableSessions',
    reservations: 'reservations',
    kitchenTickets: 'kitchenTickets',
    kitchenPrinters: 'kitchenPrinters',
    domains: 'domains'
};

export function stateFromDocs(docs = []) {
    const state = {
        tenant: {},
        settings: {},
        counters: {},
        meta: { version: 1, service: true },
        auditLog: []
    };
    for (const key of Object.keys(STATE_STORES)) state[key] = [];
    for (const doc of docs) {
        if (doc.store === 'settings' && doc.id === 'ops') { state.settings = doc.data || {}; continue; }
        if (doc.store === 'tenant' && doc.id === 'ops') { state.tenant = doc.data || {}; continue; }
        if (doc.store === 'auditLog') { state.auditLog.push({ id: doc.id, ...(doc.data || {}) }); continue; }
        const key = Object.keys(STATE_STORES).find(k => STATE_STORES[k] === doc.store);
        if (!key) continue;
        state[key].push({ id: doc.id || docIdFor(doc.store, doc.data || {}), ...(doc.data || {}) });
    }
    for (const key of Object.keys(STATE_STORES)) {
        state[key].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }
    state.auditLog.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    // إضافة الحسابات النظامية الجديدة للمستأجرين القدامى دون حذف حساباتهم المخصصة.
    state.accounts = mergeChartOfAccounts(state.accounts);
    return state;
}

function docMap(state) {
    const map = new Map();
    for (const [key, store] of Object.entries(STATE_STORES)) {
        for (const doc of state[key] || []) {
            const docId = docIdFor(store, doc);
            if (!docId) continue;
            const { id: _ignored, ...payload } = doc;
            map.set(`${store}|${docId}`, { store, id: docId, payload });
        }
    }
    const { id: _settingsId, ...settingsPayload } = state.settings || {};
    map.set('settings|ops', { store: 'settings', id: 'ops', payload: settingsPayload });
    const { id: _tenantId, ...tenantPayload } = state.tenant || {};
    map.set('tenant|ops', { store: 'tenant', id: 'ops', payload: tenantPayload });
    return map;
}

/** فروقات الحالة → عمليات CRUD (لا نشمل auditLog: السيرفر يكتبه) */
export function diffState(previous, next) {
    const before = docMap(previous || {});
    const after = docMap(next || {});
    const ops = [];
    for (const [key, doc] of after) {
        const old = before.get(key);
        if (!old || canonicalJson(old.payload) !== canonicalJson(doc.payload)) {
            ops.push({ type: 'set', store: doc.store, id: doc.id, payload: doc.payload, baseVersion: null });
        }
    }
    for (const [key, doc] of before) {
        if (after.has(key)) continue;
        if (doc.store === 'settings' || doc.store === 'tenant') continue;
        ops.push({ type: 'delete', store: doc.store, id: doc.id });
    }
    return ops;
}

/** دمج تغييرات السيرفر في الحالة المعروضة */
export function applyChanges(state, changes = []) {
    const next = {
        ...state,
        settings: { ...(state.settings || {}) },
        auditLog: [...(state.auditLog || [])]
    };
    const keyFor = store => Object.keys(STATE_STORES).find(key => STATE_STORES[key] === store) || null;
    for (const change of changes) {
        if (change.store === 'settings' && change.id === 'ops') {
            next.settings = change.data || {};
            continue;
        }
        if (change.store === 'tenant' && change.id === 'ops') {
            next.tenant = change.data || {};
            continue;
        }
        if (change.store === 'auditLog') {
            if (change.deleted) next.auditLog = next.auditLog.filter(entry => entry.id !== change.id);
            else next.auditLog = [{ id: change.id, ...(change.data || {}) }, ...next.auditLog.filter(entry => entry.id !== change.id)];
            continue;
        }
        const key = keyFor(change.store);
        if (!key) continue;
        const list = (next[key] || []).filter(doc => doc.id !== change.id);
        if (!change.deleted) list.push({ id: change.id, ...(change.data || {}) });
        next[key] = list;
    }
    return next;
}

export function createServiceStore({
    engine,
    transport = null,
    initialState,
    tenantId,
    deviceId = 'device',
    debounceMs = 250,
    onStatus = null
}) {
    let state = initialState || stateFromDocs([]);
    const listeners = new Set();
    let timer = null;
    let flushing = null;
    let pendingCount = 0;

    function emit() {
        for (const listener of listeners) {
            try { listener(state); } catch (err) { console.error('[ops] listener', err); }
        }
    }

    function scheduleFlush() {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            flush().catch(err => console.warn('[ops] sync failed', err?.message));
        }, debounceMs);
    }

    async function flush() {
        if (flushing) return flushing;
        flushing = (async () => {
            const result = await engine.syncNow();
            pendingCount = engine.snapshot().queue.length;
            onStatus?.({ ...result, queue: pendingCount });
            return result;
        })();
        try { return await flushing; } finally { flushing = null; }
    }

    function enqueueOps(ops) {
        const queued = [];
        for (const op of ops) {
            queued.push(engine.enqueue({
                type: op.type,
                store: op.store,
                id: op.id,
                payload: op.payload ?? null,
                baseVersion: op.baseVersion ?? null
            }));
        }
        return Promise.all(queued);
    }

    /** إعادة تحميل كاملة أو تدريجية من السيرفر */
    async function reloadState({ full = false } = {}) {
        if (full) {
            if (!transport?.pull) throw new Error('إعادة التحميل الكامل تتطلب خدمة مطعم محلية');
            const result = await transport.pull({ cursor: 0 });
            state = stateFromDocs((result.changes || []).map(change => ({
                store: change.store,
                id: change.id,
                data: change.data
            })));
            await engine.resetCursor?.(result.cursor || 0);
            emit();
            return state;
        }
        const result = await engine.pullOnce();
        if (result.ok && result.changes?.length) {
            state = applyChanges(state, result.changes);
        }
        emit();
        return state;
    }

    const store = {
        mode: 'service',
        tenantId,
        deviceId,

        getState: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },

        /** تعديل حالة محلية + إرسال الفروقات كعمليات إلى خدمة المطعم */
        setState(updater) {
            const next = typeof updater === 'function' ? updater(state) : updater;
            if (!next) return state;
            const ops = diffState(state, next);
            state = next;
            emit();
            if (ops.length) {
                enqueueOps(ops).catch(err => console.warn('[ops] enqueue failed', err?.message));
                scheduleFlush();
            }
            return state;
        },

        replaceState(next) {
            const ops = diffState(state, next);
            state = next;
            emit();
            if (ops.length) {
                enqueueOps(ops).catch(err => console.warn('[ops] enqueue failed', err?.message));
                scheduleFlush();
            }
            return state;
        },

        /** إعادة تحميل التغييرات الجديدة من السيرفر (بعد التعارضات أو أجهزة أخرى) */
        reload: reloadState,

        /** تطبيق حدث SSE في الذاكرة دون أي إعادة إرسال أو كتابة */
        applyRemoteChanges(changes = []) {
            if (!Array.isArray(changes) || !changes.length) return state;
            state = applyChanges(state, changes);
            emit();
            return state;
        },

        flush,
        pending: () => engine.snapshot().queue.length,
        conflicts: () => engine.snapshot().conflicts,
        status: () => engine.snapshot().status,
        dead: () => engine.snapshot().dead,
        retryDead: () => engine.retryDead(),
        syncNow: () => flush(),

        /** بيع خادمي: يرسل نية العميل فقط ثم يعيد تحميل الحالة المثبتة */
        async commitSale(draft = {}) {
            if (!transport?.request) throw new Error('البيع الخادمي يتطلب خدمة مطعم محلية');
            const idempotencyKey = draft.idempotencyKey
                || globalThis.crypto?.randomUUID?.()
                || `sale-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const payload = {
                idempotencyKey,
                branchId: draft.branchId,
                channel: draft.channel,
                lines: (draft.lines || []).map(line => ({
                    productId: line.productId,
                    qty: line.qty,
                    size: line.size || null,
                    extras: (line.modifiers || []).map(modifier => modifier.name).filter(Boolean)
                })),
                payments: (draft.payments || []).map(payment => ({ method: payment.method, amount: payment.amount })),
                orderDiscountMinor: draft.orderDiscountMinor || 0,
                orderDiscountPct: draft.orderDiscountPct || 0,
                couponCode: draft.couponCode || null,
                customerPhone: draft.customerPhone || null,
                customerName: draft.customerName || null,
                notes: draft.notes || '',
                orderId: draft.orderId || null,
                table: draft.table || null,
                tableId: draft.tableId || null,
                guestCount: draft.guestCount || null,
                allowCredit: draft.allowCredit === true
            };
            const result = await transport.request('POST', '/api/v1/sales', payload);
            await reloadState();
            return result;
        },

        /** عملية صالة/حجز/مطبخ على السيرفر — نفس الموزّع المستخدم محلياً */
        async tableAction(action, input = {}, { by = null } = {}) {
            if (!transport?.request) throw new Error('عمليات الصالة تتطلب خدمة مطعم محلية');
            const idempotencyKey = input.idempotencyKey
                || globalThis.crypto?.randomUUID?.()
                || `table-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/tables/actions', {
                ...input,
                action,
                idempotencyKey,
                ...(by ? { by } : {})
            });
            // التحديث يتم في طبقة الإجراءات بعد نجاح العملية حتى لا يفشل
            // الطلب الناجح لمجرد تعذر إعادة تحميل الحالة بعده.
            return result?.duplicate && result?.result ? result.result : result;
        },

        /** حفظ حقول المنشأة (اسم، هاتف، ضريبة، شعار…) على الخادم */
        async saveTenantProfile(patch = {}) {
            if (!transport?.request) throw new Error('حفظ بيانات المنشأة يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `tenant-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('PATCH', '/api/v1/tenant/profile', { idempotencyKey, patch });
            await reloadState({ full: true });
            return result;
        },

        /** حفظ إعدادات النظام (ضريبة، إيصال، فاتورة، ولاء، مخزون) على الخادم */
        async saveSettingsPatch(patch = {}) {
            if (!transport?.request) throw new Error('حفظ الإعدادات يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `settings-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('PATCH', '/api/v1/settings', { idempotencyKey, patch });
            await reloadState({ full: true });
            return result;
        },

        /** إضافة/تعديل فرع — يفرض الخادم المدير الموجود وحدود الخطة */
        async saveBranch(draft = {}) {
            if (!transport?.request) throw new Error('حفظ الفرع يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `branch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/branches', { idempotencyKey, ...draft });
            await reloadState({ full: true });
            return result;
        },

        /** إضافة/تعديل عميل — الخادم يمنع التكرار برقم الهاتف */
        async saveCustomer(draft = {}) {
            if (!transport?.request) throw new Error('حفظ العميل يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `customer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/customers', { idempotencyKey, ...draft });
            await reloadState({ full: true });
            return result;
        },

        // ---------------- كتالوج المنيو الخادمي (Phase 1) ----------------
        async categories() {
            if (!transport?.request) throw new Error('التصنيفات تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/categories');
        },

        async products({ categoryId = null, active = null, limit = 500, cursor = 0 } = {}) {
            if (!transport?.request) throw new Error('الأصناف تتطلب خدمة مطعم محلية');
            const params = new URLSearchParams({ limit: String(limit), cursor: String(cursor) });
            if (categoryId) params.set('categoryId', categoryId);
            if (active !== null) params.set('active', active ? '1' : '0');
            return transport.request('GET', `/api/v1/products?${params.toString()}`);
        },

        async saveCategory(draft = {}) {
            if (!transport?.request) throw new Error('حفظ التصنيف يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.() || `cat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const method = draft.id ? 'PATCH' : 'POST';
            const path = draft.id ? `/api/v1/categories/${encodeURIComponent(draft.id)}` : '/api/v1/categories';
            const result = await transport.request(method, path, { idempotencyKey, name: draft.name, order: draft.order, active: draft.active });
            await reloadState({ full: true });
            return result;
        },

        async deleteCategory(categoryId) {
            if (!transport?.request) throw new Error('حذف التصنيف يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.() || `cat-del-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('DELETE', `/api/v1/categories/${encodeURIComponent(categoryId)}?idempotencyKey=${encodeURIComponent(idempotencyKey)}`, {});
            await reloadState({ full: true });
            return result;
        },

        async saveProduct(draft = {}) {
            if (!transport?.request) throw new Error('حفظ الصنف يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.() || `prd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const method = draft.id ? 'PATCH' : 'POST';
            const path = draft.id ? `/api/v1/products/${encodeURIComponent(draft.id)}` : '/api/v1/products';
            const result = await transport.request(method, path, { idempotencyKey, ...draft });
            await reloadState({ full: true });
            return result;
        },

        async deleteProduct(productId) {
            if (!transport?.request) throw new Error('حذف الصنف يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.() || `prd-del-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('DELETE', `/api/v1/products/${encodeURIComponent(productId)}?idempotencyKey=${encodeURIComponent(idempotencyKey)}`, {});
            await reloadState({ full: true });
            return result;
        },

        async publishMenu({ force = false } = {}) {
            if (!transport?.request) throw new Error('نشر المنيو يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/publishing/menu', { force });
            await reloadState({ full: true });
            return result;
        },

        async publishingStatus() {
            if (!transport?.request) throw new Error('حالة النشر تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/publishing/status');
        },

        async publishingHistory() {
            if (!transport?.request) throw new Error('سجل النشر يتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/publishing/history');
        },

        async rollbackMenu(version) {
            if (!transport?.request) throw new Error('التراجع عن النشر يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/publishing/rollback', { version: Number(version) });
            await reloadState({ full: true });
            return result;
        },

        // ---------------- المحاسبة والضريبة الخادمية (M1.7/M1.8) ----------------
        async journals({ branchId = null, from = null, to = null, limit = 50, cursor = 0 } = {}) {
            if (!transport?.request) throw new Error('القيود تتطلب خدمة مطعم محلية');
            const params = new URLSearchParams({ limit: String(limit), cursor: String(cursor) });
            if (branchId) params.set('branchId', branchId);
            if (from) params.set('from', from);
            if (to) params.set('to', to);
            return transport.request('GET', `/api/v1/journals?${params.toString()}`);
        },

        async addJournal({ date, memo = '', lines = [], branchId = null, supplierId = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('ترحيل القيد يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `journal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/journals', {
                idempotencyKey: token, date, memo, lines, branchId,
                ...(supplierId ? { supplierId } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        async trialBalance(branchId = null) {
            if (!transport?.request) throw new Error('ميزان المراجعة يتطلب خدمة مطعم محلية');
            const params = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
            return transport.request('GET', `/api/v1/accounting/trial-balance${params}`);
        },

        async vatSummary({ from = null, to = null, branchId = null } = {}) {
            if (!transport?.request) throw new Error('ملخص الضريبة يتطلب خدمة مطعم محلية');
            const params = new URLSearchParams();
            if (from) params.set('from', from);
            if (to) params.set('to', to);
            if (branchId) params.set('branchId', branchId);
            return transport.request('GET', `/api/v1/vat/summary${params.toString() ? `?${params}` : ''}`);
        },

        async settleVat({ from, to, branchId = null } = {}) {
            if (!transport?.request) throw new Error('إقفال الضريبة يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `vat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/vat/settlements', {
                idempotencyKey, from, to, branchId
            });
            await reloadState({ full: true });
            return result;
        },

        async fiscalPeriods() {
            if (!transport?.request) throw new Error('الفترات المالية تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/fiscal-periods');
        },

        // ---------------- المالية الموحدة (Batch 03) ----------------
        async financeAccounts() {
            if (!transport?.request) throw new Error('الحسابات المالية تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/finance/accounts');
        },
        async financeAccountStatement(accountId, { from = null, to = null } = {}) {
            if (!transport?.request) throw new Error('كشف الحساب يتطلب خدمة مطعم محلية');
            const params = new URLSearchParams();
            if (from) params.set('from', from);
            if (to) params.set('to', to);
            return transport.request('GET', `/api/v1/finance/accounts/${encodeURIComponent(accountId)}/statement?${params}`);
        },
        async saveFinanceAccount(payload = {}) {
            if (!transport?.request) throw new Error('إدارة الحسابات المالية تتطلب خدمة مطعم محلية');
            const token = payload.idempotencyKey || `fa-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = payload.id
                ? await transport.request('PATCH', `/api/v1/finance/accounts/${encodeURIComponent(payload.id)}`, { ...payload, idempotencyKey: token })
                : await transport.request('POST', '/api/v1/finance/accounts', { ...payload, idempotencyKey: token });
            await reloadState({ full: true });
            return result;
        },
        async toggleFinanceAccount(accountId, active = null) {
            if (!transport?.request) throw new Error('إدارة الحسابات المالية تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/accounts/${encodeURIComponent(accountId)}/toggle`, {
                active, idempotencyKey: `fa-toggle-${accountId}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async financeTransfers(params = {}) {
            if (!transport?.request) throw new Error('التحويلات المالية تتطلب خدمة مطعم محلية');
            const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
            return transport.request('GET', `/api/v1/finance/transfers?${query}`);
        },
        async createFinanceTransfer(payload = {}) {
            if (!transport?.request) throw new Error('التحويلات المالية تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/finance/transfers', {
                ...payload, idempotencyKey: payload.idempotencyKey || `trf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
            });
            await reloadState({ full: true });
            return result;
        },
        async approveFinanceTransfer(id, payload = {}) {
            if (!transport?.request) throw new Error('اعتماد التحويل يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/transfers/${encodeURIComponent(id)}/approve`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `trf-approve-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async cancelFinanceTransfer(id, payload = {}) {
            if (!transport?.request) throw new Error('إلغاء التحويل يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/transfers/${encodeURIComponent(id)}/cancel`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `trf-cancel-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async walletFee(id, payload = {}) {
            if (!transport?.request) throw new Error('عمولة المحفظة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/wallets/${encodeURIComponent(id)}/fee`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `wallet-fee-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async walletMove(id, action = 'deposit', payload = {}) {
            if (!transport?.request) throw new Error('حركة المحفظة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/wallets/${encodeURIComponent(id)}/${action === 'withdraw' ? 'withdraw' : 'deposit'}`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `wallet-${action}-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async reconciliations() {
            if (!transport?.request) throw new Error('المطابقة تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/finance/reconciliations');
        },
        async reconciliation(id) {
            if (!transport?.request) throw new Error('المطابقة تتطلب خدمة مطعم محلية');
            return transport.request('GET', `/api/v1/finance/reconciliations/${encodeURIComponent(id)}`);
        },
        async previewReconciliation(payload = {}) {
            if (!transport?.request) throw new Error('المطابقة تتطلب خدمة مطعم محلية');
            return transport.request('POST', '/api/v1/finance/reconciliations/preview', payload);
        },
        async saveReconciliation(payload = {}) {
            if (!transport?.request) throw new Error('المطابقة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/finance/reconciliations', {
                ...payload, idempotencyKey: payload.idempotencyKey || `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
            });
            await reloadState({ full: true });
            return result;
        },
        async reconciliationAction(id, action, payload = {}) {
            if (!transport?.request) throw new Error('المطابقة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/reconciliations/${encodeURIComponent(id)}/${action}`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `rec-${action}-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async financePeriods() {
            if (!transport?.request) throw new Error('الفترات المالية تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/finance/periods');
        },
        async ensureFinancePeriods(year) {
            if (!transport?.request) throw new Error('الفترات المالية تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/finance/periods/ensure', {
                year, idempotencyKey: `fp-ensure-${year}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async closeFinancePeriod(id, payload = {}) {
            if (!transport?.request) throw new Error('إقفال الفترة يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/periods/${encodeURIComponent(id)}/close`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `fp-close-${id}`
            });
            await reloadState({ full: true });
            return result;
        },
        async reopenFinancePeriod(id, payload = {}) {
            if (!transport?.request) throw new Error('إعادة فتح الفترة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/periods/${encodeURIComponent(id)}/reopen`, {
                ...payload, idempotencyKey: payload.idempotencyKey || `fp-reopen-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async costCenters() {
            if (!transport?.request) throw new Error('مراكز التكلفة تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/finance/cost-centers');
        },
        async saveCostCenter(payload = {}) {
            if (!transport?.request) throw new Error('مراكز التكلفة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/finance/cost-centers', {
                ...payload, idempotencyKey: payload.idempotencyKey || `cc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
            });
            await reloadState({ full: true });
            return result;
        },
        async toggleCostCenter(id) {
            if (!transport?.request) throw new Error('مراكز التكلفة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/finance/cost-centers/${encodeURIComponent(id)}/toggle`, {
                idempotencyKey: `cc-toggle-${id}-${Date.now()}`
            });
            await reloadState({ full: true });
            return result;
        },
        async costAllocations() {
            if (!transport?.request) throw new Error('توزيعات التكلفة تتطلب خدمة مطعم محلية');
            return transport.request('GET', '/api/v1/finance/cost-allocations');
        },
        async saveCostAllocation(payload = {}) {
            if (!transport?.request) throw new Error('توزيع التكلفة يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/v1/finance/cost-allocations', {
                ...payload, idempotencyKey: payload.idempotencyKey || `alloc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
            });
            await reloadState({ full: true });
            return result;
        },
        async costCenterReport(params = {}) {
            if (!transport?.request) throw new Error('تقارير مراكز التكلفة تتطلب خدمة مطعم محلية');
            const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
            return transport.request('GET', `/api/v1/finance/cost-centers/report?${query}`);
        },
        async financeReport(params = {}) {
            if (!transport?.request) throw new Error('التقرير المالي يتطلب خدمة مطعم محلية');
            const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
            return transport.request('GET', `/api/v1/finance/reports?${query}`);
        },

        async reopenFiscalPeriod(periodId) {
            if (!transport?.request) throw new Error('إعادة فتح الفترة تتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/fiscal-periods/${encodeURIComponent(periodId)}/reopen`, {});
            await reloadState({ full: true });
            return result;
        },

        // ---------------- الوصفات الخادمية (M1.6) ----------------
        async recipes(branchId = null) {
            if (!transport?.request) throw new Error('الوصفات تتطلب خدمة مطعم محلية');
            const params = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
            return transport.request('GET', `/api/v1/recipes${params}`);
        },

        async saveRecipe(productId, draft = {}) {
            if (!transport?.request) throw new Error('حفظ الوصفة يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('PUT', `/api/v1/recipes/${encodeURIComponent(productId)}`, {
                idempotencyKey,
                lines: draft.lines || [],
                yieldQty: draft.yieldQty,
                packagingItemId: draft.packagingItemId,
                packagingQty: draft.packagingQty,
                laborMinutes: draft.laborMinutes,
                laborRatePerHour: draft.laborRatePerHour,
                overheadPct: draft.overheadPct,
                targetMarginPct: draft.targetMarginPct,
                branchId: draft.branchId || null
            });
            await reloadState({ full: true });
            return result;
        },

        // ---------------- المشتريات الخادمية (M1.5) ----------------
        async purchaseOrders({ branchId = null, status = null, supplierId = null, limit = 50, cursor = 0 } = {}) {
            if (!transport?.request) throw new Error('أوامر الشراء تتطلب خدمة مطعم محلية');
            const params = new URLSearchParams({ limit: String(limit), cursor: String(cursor) });
            if (branchId) params.set('branchId', branchId);
            if (status) params.set('status', status);
            if (supplierId) params.set('supplierId', supplierId);
            return transport.request('GET', `/api/v1/purchase-orders?${params.toString()}`);
        },

        async createPurchaseOrder(draft = {}) {
            if (!transport?.request) throw new Error('إنشاء أمر الشراء يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `po-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/purchase-orders', { idempotencyKey, ...draft });
            await reloadState({ full: true });
            return result;
        },

        async sendPurchaseOrder(poId) {
            if (!transport?.request) throw new Error('إرسال أمر الشراء يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/purchase-orders/${encodeURIComponent(poId)}/send`, {});
            await reloadState({ full: true });
            return result;
        },

        async receivePurchaseOrder(poId, { receivedLines = null, paid = 0, paymentMethod = 'cash', invoiceNo = '' } = {}) {
            if (!transport?.request) throw new Error('استلام أمر الشراء يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `po-receive-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/purchase-orders/${encodeURIComponent(poId)}/receive`, {
                idempotencyKey, receivedLines, paid, paymentMethod, invoiceNo
            });
            await reloadState({ full: true });
            return result;
        },

        // ---------------- المخزون الخادمي (M1.4) ----------------
        async inventoryBalances(branchId = null, { lowOnly = false } = {}) {
            if (!transport?.request) throw new Error('أرصدة المخزون تتطلب خدمة مطعم محلية');
            const params = new URLSearchParams();
            if (branchId) params.set('branchId', branchId);
            if (lowOnly) params.set('low', '1');
            return transport.request('GET', `/api/v1/inventory/balances${params.toString() ? `?${params}` : ''}`);
        },

        async inventoryMovements({ branchId = null, itemId = null, limit = 100, cursor = 0 } = {}) {
            if (!transport?.request) throw new Error('حركات المخزون تتطلب خدمة مطعم محلية');
            const params = new URLSearchParams({ limit: String(limit), cursor: String(cursor) });
            if (branchId) params.set('branchId', branchId);
            if (itemId) params.set('itemId', itemId);
            return transport.request('GET', `/api/v1/inventory/movements?${params.toString()}`);
        },

        async addInventoryItem(itemDraft = {}, { branchId = null, openingQty = 0 } = {}) {
            if (!transport?.request) throw new Error('إضافة المواد تتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `item-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/inventory/items', {
                idempotencyKey, ...itemDraft, branchId, openingQty
            });
            await reloadState({ full: true });
            return result;
        },

        async quickReceive({ itemId, qty, unitCost, supplierId = null, branchId, invoiceNo = '' } = {}) {
            if (!transport?.request) throw new Error('الاستلام يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `receive-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/inventory/receipts', {
                idempotencyKey, branchId, supplierId, invoiceNo,
                lines: [{ itemId, qty, unitCost }],
                paid: Math.round((Number(qty) || 0) * (Number(unitCost) || 0)),
                paymentMethod: 'cash'
            });
            await reloadState({ full: true });
            return result;
        },

        async recordWaste({ itemId, qty, reason = '', branchId } = {}) {
            if (!transport?.request) throw new Error('تسجيل التالف يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `waste-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/inventory/waste', {
                idempotencyKey, branchId, itemId, qty, reason
            });
            await reloadState({ full: true });
            return result;
        },

        async stockCount(rows = [], branchId = null) {
            if (!transport?.request) throw new Error('الجرد يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `count-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/inventory/count', {
                idempotencyKey, branchId, counts: rows
            });
            await reloadState({ full: true });
            return result;
        },

        async transferStock({ fromBranchId, toBranchId, lines = [], note = '' } = {}) {
            if (!transport?.request) throw new Error('تحويل المخزون يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `transfer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/inventory/transfers', {
                idempotencyKey, fromBranchId, toBranchId, lines, note
            });
            await reloadState({ full: true });
            return result;
        },

        /** وردية خادمية: السيرفر يفتح/يقفل ويحسب الفرق ويقيّد */
        async openShift(branchId, openingFloat = 0) {
            if (!transport?.request) throw new Error('فتح الوردية يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `shift-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/shifts', {
                idempotencyKey, branchId, openingFloat
            });
            await reloadState({ full: true });
            return result;
        },

        async closeShift(sessionId, countedCash, notes = '') {
            if (!transport?.request) throw new Error('إقفال الوردية يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', `/api/v1/shifts/${encodeURIComponent(sessionId)}/close`, {
                countedCash, notes
            });
            await reloadState({ full: true });
            return result;
        },

        /** حركة نقدية صريحة داخل الوردية: السيرفر يقيّدها ويحتسبها في Z */
        async shiftCashMove({ sessionId, direction, amount, counterAccount, memo = '', idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('حركة نقدية داخل الوردية تتطلب خدمة مطعم محلية');
            if (!sessionId) throw new Error('الوردية مطلوبة');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `shift-cash-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/shifts/${encodeURIComponent(sessionId)}/cash`, {
                idempotencyKey: token,
                direction,
                amount: Number(amount),
                counterAccount,
                memo
            });
            await reloadState({ full: true });
            return result;
        },

        async zReport(sessionId) {
            if (!transport?.request) throw new Error('تقرير Z يتطلب خدمة مطعم محلية');
            return transport.request('GET', `/api/v1/shifts/${encodeURIComponent(sessionId)}/z-report`);
        },

        /** تحصيل فاتورة آجلة: القيد وتحديث الرصيد على السيرفر */
        async collectReceivable(saleId, { amount, paymentAccount = '1000', date = null, memo = '', idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('تحصيل الفواتير يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `receivable-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/sales/${encodeURIComponent(saleId)}/collect`, {
                idempotencyKey: token,
                amount: Number(amount),
                paymentAccount,
                ...(date ? { date } : {}),
                ...(memo ? { memo } : {})
            });
            await reloadState();
            return result;
        },

        async recordCustomerAdvance(customerId, { amount, paymentAccount = '1000', date = null, memo = '', branchId = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('الدفعة المقدمة تتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `advance-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/customers/${encodeURIComponent(customerId)}/advance`, {
                idempotencyKey: token,
                amount: Number(amount),
                paymentAccount,
                ...(branchId ? { branchId } : {}),
                ...(date ? { date } : {}),
                ...(memo ? { memo } : {})
            });
            await reloadState();
            return result;
        },

        async applyCustomerCredit(customerId, saleId, { amount, date = null, memo = '', idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('خصم الرصيد الدائن يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `credit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/customers/${encodeURIComponent(customerId)}/credit-apply`, {
                idempotencyKey: token,
                saleId,
                amount: Number(amount),
                ...(date ? { date } : {}),
                ...(memo ? { memo } : {})
            });
            await reloadState();
            return result;
        },

        async recordSupplierPrepayment(supplierId, { amount, paymentAccount = '1000', date = null, memo = '', branchId = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('دفعة المورد المقدمة تتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `prepay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/suppliers/${encodeURIComponent(supplierId)}/prepay`, {
                idempotencyKey: token, amount: Number(amount), paymentAccount,
                ...(branchId ? { branchId } : {}),
                ...(date ? { date } : {}), ...(memo ? { memo } : {})
            });
            await reloadState();
            return result;
        },

        async applySupplierPrepayment(supplierId, { amount, date = null, memo = '', branchId = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('خصم دفعة المورد يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `prepay-apply-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/suppliers/${encodeURIComponent(supplierId)}/prepay-apply`, {
                idempotencyKey: token, amount: Number(amount),
                ...(branchId ? { branchId } : {}),
                ...(date ? { date } : {}), ...(memo ? { memo } : {})
            });
            await reloadState();
            return result;
        },

        async createStaffAdvance({ employeeId, amount, date = null, dueDate = null, reason = '', notes = '', branchId = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('سلف الموظفين تتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `staff-advance-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/staff/advances', {
                idempotencyKey: token, employeeId, amount: Number(amount),
                ...(date ? { date } : {}), ...(dueDate ? { dueDate } : {}),
                ...(reason ? { reason } : {}), ...(notes ? { notes } : {}),
                ...(branchId ? { branchId } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        async updateStaffAdvance(advanceId, { amount = null, date = null, dueDate = undefined, reason = null, notes = null, branchId = undefined, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('تعديل السلف يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `staff-advance-edit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/staff/advances/${encodeURIComponent(advanceId)}/edit`, {
                idempotencyKey: token, amount, date, dueDate, reason, notes, branchId
            });
            await reloadState({ full: true });
            return result;
        },

        async approveStaffAdvance(advanceId, { idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('اعتماد السلف يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `staff-advance-approve-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/staff/advances/${encodeURIComponent(advanceId)}/approve`, { idempotencyKey: token });
            await reloadState({ full: true });
            return result;
        },

        async payStaffAdvance(advanceId, { paymentAccount = '1000', date = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('صرف السلف يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `staff-advance-pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/staff/advances/${encodeURIComponent(advanceId)}/pay`, {
                idempotencyKey: token, paymentAccount, ...(date ? { date } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        async settleStaffAdvance(advanceId, { amount, method = 'cash', date = null, notes = '', idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('تسوية السلف تتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `staff-advance-settle-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/staff/advances/${encodeURIComponent(advanceId)}/settle`, {
                idempotencyKey: token, amount: Number(amount), method,
                ...(date ? { date } : {}), ...(notes ? { notes } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        async cancelStaffAdvance(advanceId, { reason = '', idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('إلغاء السلف يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `staff-advance-cancel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/staff/advances/${encodeURIComponent(advanceId)}/cancel`, {
                idempotencyKey: token, ...(reason ? { reason } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        async payrollPreview({ month, branchId = null } = {}) {
            if (!transport?.request) throw new Error('الرواتب تتطلب خدمة مطعم محلية');
            const query = new URLSearchParams();
            if (month) query.set('month', month);
            if (branchId) query.set('branchId', branchId);
            return transport.request('GET', `/api/v1/payroll?${query.toString()}`);
        },

        async runPayroll({ month, branchId = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('تشغيل الرواتب يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `payroll-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/payroll/run', {
                idempotencyKey: token, month, ...(branchId ? { branchId } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        async payPayroll(runId, { paymentAccount = '1010', date = null, idempotencyKey = null } = {}) {
            if (!transport?.request) throw new Error('صرف الرواتب يتطلب خدمة مطعم محلية');
            const token = idempotencyKey || globalThis.crypto?.randomUUID?.()
                || `payroll-pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', `/api/v1/payroll/${encodeURIComponent(runId)}/pay`, {
                idempotencyKey: token, paymentAccount, ...(date ? { date } : {})
            });
            await reloadState({ full: true });
            return result;
        },

        /** استرداد خادمي: المبلغ والقيود وعكس المخزون كلها على السيرفر */
        async refundSale(saleId, amount, reason, refundAccount = null) {
            if (!transport?.request) throw new Error('الاسترداد الخادمي يتطلب خدمة مطعم محلية');
            const idempotencyKey = globalThis.crypto?.randomUUID?.()
                || `refund-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            const result = await transport.request('POST', '/api/v1/refunds', {
                idempotencyKey,
                saleId,
                amount: amount == null ? null : Number(amount),
                reason: String(reason || '').slice(0, 200),
                ...(refundAccount ? { refundAccount: String(refundAccount) } : {})
            });
            await reloadState();
            return result;
        },

        /** نسخة SQLite حقيقية من الخدمة المحلية (لا تُستبدل بتصدير JSON) */
        async backup({ encrypt = false } = {}) {
            if (!transport?.backup) throw new Error('النسخ الاحتياطي يتطلب خدمة مطعم محلية');
            return transport.backup({ encrypt });
        },

        async backups() {
            if (!transport?.backups) throw new Error('قائمة النسخ تتطلب خدمة مطعم محلية');
            return transport.backups();
        },

        async downloadBackup(name) {
            if (!transport?.downloadBackup) throw new Error('تنزيل النسخة يتطلب خدمة مطعم محلية');
            return transport.downloadBackup(name);
        },

        async verifyBackup(name, { encrypted = false } = {}) {
            if (!transport?.verifyBackup && !transport?.request) throw new Error('التحقق من النسخ يتطلب خدمة مطعم محلية');
            if (transport.verifyBackup) return transport.verifyBackup(name, { encrypted });
            return transport.request('POST', '/api/backups/verify', { name, encrypted: encrypted === true });
        },

        async restoreBackup(name, { encrypted = false } = {}) {
            if (!transport?.restore) throw new Error('الاستعادة تتطلب خدمة مطعم محلية');
            const queued = engine.snapshot().queue.length;
            if (queued > 0) throw new Error(`توجد ${queued} عملية غير مثبتة — انتظر المزامنة قبل الاستعادة`);
            const result = await transport.restore(name, { encrypted });
            await reloadState({ full: true });
            return result;
        },

        exportJson() {
            return JSON.stringify(buildExport(state), null, 2);
        },

        async previewImport(json) {
            if (!transport?.request) throw new Error('معاينة الاستيراد تتطلب خدمة مطعم محلية');
            return transport.request('POST', '/api/import/preview', { json }, { allowStatus: [422] });
        },

        async applyImport(json, backupName) {
            if (!transport?.request) throw new Error('تطبيق الاستيراد يتطلب خدمة مطعم محلية');
            const result = await transport.request('POST', '/api/import/apply', { json, backupName });
            await reloadState({ full: true });
            return result;
        },

        /** استيراد محلي/قديم: يمر بالتحقق نفسه، والسيرفر يبقى السلطة عند التطبيق */
        importJson(json) {
            const report = validateImport(json, { currentState: state });
            if (!report.ok) {
                const first = report.errors[0];
                throw new Error(first ? `${first.path}: ${first.message}` : 'ملف استيراد غير صالح');
            }
            store.replaceState(applyImportOps(state, report.ops));
            return state;
        },

        dispose() {
            if (timer) clearTimeout(timer);
            listeners.clear();
        }
    };

    return store;
}
