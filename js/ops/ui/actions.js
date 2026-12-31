// ============================================================
//  Lamsa Ops — إجراءات التشغيل (Actions)
//  تجمع محرك العمليات مع المخزن والواجهة: تنفيذ، حفظ، تنبيه.
//  في الوضع السحابي تُنفّذ العمليات المركّبة على السيرفر أولاً،
//  وإن لم تتوفر Functions نعود للتنفيذ المحلي مع تنبيه.
// ============================================================
import * as ops from '../domain/operations.js';
import { createRecipe, computeRecipeCost } from '../domain/recipes.js';
import { createJournal } from '../domain/ledger.js';
import { DEFAULT_LOYALTY } from '../domain/loyalty.js';
import { buildInsights, answerLocally } from '../domain/forecast.js';
import { GATEWAYS } from '../domain/payments.js';
import { getPlan, checkLimit, PLAN_IDS, PLANS } from '../domain/subscription.js';
import { newId, normalizeHostname, isValidHostname } from '../core/id.js';
import { pct } from '../core/money.js';
import { createEmployeeAdvance, updateEmployeeAdvance, approveEmployeeAdvance, payEmployeeAdvance, settleEmployeeAdvance, cancelEmployeeAdvance } from '../domain/employee-advances.js';
import { normalizeFee } from '../domain/fees.js';
import { previewPayroll, commitPayrollRun, payPayrollRun, normalizePayrollMonth } from '../domain/payroll.js';
import {
    createFinancialAccount, updateFinancialAccount, toggleFinancialAccount, createTransfer,
    approveTransfer, cancelTransfer, recordWalletFee, assertGlAccountActive, assertPaymentMethodActive
} from '../domain/financial-accounts.js';
import {
    buildReconciliation, saveReconciliation, manualMatch, unmatch, recordVariance,
    closeReconciliation
} from '../domain/reconciliation.js';
import {
    ensureFinancialPeriods, closeFinancialPeriod, reopenFinancialPeriod, assertFinancialPeriodOpen
} from '../domain/periods.js';
import { saveCostCenter, toggleCostCenter, saveAllocation } from '../domain/cost-centers.js';
import { dispatchTableAction } from '../domain/tables.js';
import { saveKitchenPrinter as savePrinterState, deleteKitchenPrinter as deletePrinterState, saveKitchenStations as saveStationsState } from '../domain/printers.js';


export function createActions(app) {
    const get = () => app.store.getState();
    const set = (updater) => app.store.setState(updater);

    function ok(message) { app.toast(message, 'ok'); }
    function fail(err) { app.toast(err?.message || String(err), 'danger'); }
    function failOnly(message) { app.toast(message, 'danger'); return null; }

    function perform(fn, success, { silent = false } = {}) {
        try {
            const result = fn();
            if (success) ok(success);
            if (!silent) app.rerender();
            return result;
        } catch (err) {
            console.error('[ops action]', err);
            fail(err);
            return null;
        }
    }

    function touch(entity, detail) {
        set(state => ({
            ...state,
            auditLog: [{
                id: newId('log'), at: new Date().toISOString(), action: entity, entity,
                entityId: null, by: app.user?.name || 'manager', detail
            }, ...(state.auditLog || [])].slice(0, 500)
        }));
    }

    return {
        toast: app.toast,

        // ---------------- البيع ----------------
        async commitSale(draft) {
            try {
                assertFinancialPeriodOpen(get(), new Date(`${String(draft?.date || new Date().toISOString().slice(0, 10)).slice(0, 10)}T12:00:00`));
                for (const payment of draft?.payments || []) assertPaymentMethodActive(get(), payment.method);
                // خدمة محلية: السيرفر هو من يسعّر ويكتب. لا سقوط لحفظ محلي
                // بعد فشل الطلب حتى لا تُنشأ فاتورة مزدوجة.
                if (app.store.mode === 'service' && app.store.commitSale) {
                    try {
                        const result = await app.store.commitSale(draft);
                        await app.store.reload();
                        ok(`تم تسجيل الفاتورة ${result?.sale?.number || ''}`.trim());
                        app.rerender();
                        return result?.sale || null;
                    } catch (err) {
                        console.error('[ops] server sale failed', err);
                        app.toast(err.message || 'تعذر تسجيل الفاتورة على السيرفر — لم تُحفظ', 'danger');
                        return null;
                    }
                }
                if (app.store.mode === 'cloud' && app.store.commitSale) {
                    try {
                        const result = await app.store.commitSale(draft, { by: app.user?.name || 'cashier' });
                        await app.store.reload();
                        ok('تم تسجيل الفاتورة');
                        app.rerender();
                        return result?.sale || null;
                    } catch (err) {
                        console.warn('[ops] cloud sale failed, falling back local', err);
                        app.toast('تعذر الاتصال بالسيرفر — تم الحفظ محلياً', 'warn');
                    }
                }
                const result = ops.commitSale(get(), draft, { by: app.user?.name || 'cashier' });
                if (result.sale.due > 0 && !draft.allowCredit) {
                    throw new Error('المبلغ المدفوع أقل من إجمالي الفاتورة');
                }
                set(result.state);
                ok(`تم تسجيل الفاتورة ${result.sale.number}`);
                app.rerender();
                return result;
            } catch (err) {
                fail(err);
                return null;
            }
        },

        // ---------------- طابعات المطبخ وطابور الطباعة ----------------
        async saveKitchenPrinter(input = {}) {
            const by = app.user?.name || app.user?.role || 'manager';
            if (app.store.mode === 'service') {
                try {
                    const result = await app.transport.request('POST', '/api/v1/kitchen/printers', {
                        action: 'save',
                        printer: input,
                        idempotencyKey: globalThis.crypto?.randomUUID?.() || `prn-${Date.now()}`
                    });
                    await app.store.reload();
                    app.toast('حُفظت الطابعة', 'ok');
                    return result?.printer || null;
                } catch (error) {
                    app.toast(error?.message || 'تعذر حفظ الطابعة', 'danger');
                    return null;
                }
            }
            try {
                set(state => savePrinterState(state, input, { by }));
                app.toast('حُفظت الطابعة (وضع محلي)', 'ok');
                return input;
            } catch (error) {
                app.toast(error?.message || 'بيانات الطابعة غير صالحة', 'danger');
                return null;
            }
        },

        async deleteKitchenPrinter(id) {
            const by = app.user?.name || app.user?.role || 'manager';
            if (app.store.mode === 'service') {
                try {
                    await app.transport.request('POST', '/api/v1/kitchen/printers', { action: 'delete', id });
                    await app.store.reload();
                    app.toast('حُذفت الطابعة', 'ok');
                    return true;
                } catch (error) {
                    app.toast(error?.message || 'تعذر حذف الطابعة', 'danger');
                    return false;
                }
            }
            try {
                set(state => deletePrinterState(state, id, { by }));
                app.toast('حُذفت الطابعة (وضع محلي)', 'ok');
                return true;
            } catch (error) {
                app.toast(error?.message || 'تعذر حذف الطابعة', 'danger');
                return false;
            }
        },

        async saveKitchenStations(stations = []) {
            const by = app.user?.name || app.user?.role || 'manager';
            if (app.store.mode === 'service') {
                try {
                    await app.transport.request('POST', '/api/v1/kitchen/stations', {
                        stations,
                        idempotencyKey: globalThis.crypto?.randomUUID?.() || `stations-${Date.now()}`
                    });
                    await app.store.reload();
                    app.toast('حُفظت محطات المطبخ', 'ok');
                    return true;
                } catch (error) {
                    app.toast(error?.message || 'تعذر حفظ المحطات', 'danger');
                    return false;
                }
            }
            try {
                set(state => saveStationsState(state, stations, { by }));
                app.toast('حُفظت محطات المطبخ (وضع محلي)', 'ok');
                return true;
            } catch (error) {
                app.toast(error?.message || 'بيانات المحطات غير صالحة', 'danger');
                return false;
            }
        },

        async printerJobAction(action, id, { branchId = null } = {}) {
            if (app.store.mode !== 'service') {
                app.toast('طابور الطباعة الدائم يعمل في وضع خدمة المطعم فقط', 'warn');
                return null;
            }
            try {
                const result = await app.transport.request('POST', '/api/v1/kitchen/print-jobs', { action, id, branchId });
                app.toast('تم تنفيذ إجراء الطباعة', 'ok');
                return result?.job || null;
            } catch (error) {
                app.toast(error?.message || 'تعذر تنفيذ إجراء الطباعة', 'danger');
                return null;
            }
        },

        async testKitchenPrinter(id, { branchId = null } = {}) {
            if (app.store.mode !== 'service') {
                app.toast('اختبار الطابعة يتطلب خدمة المطعم المحلية', 'warn');
                return null;
            }
            try {
                const result = await app.transport.request('POST', '/api/v1/kitchen/printers', { action: 'test', id, branchId });
                app.toast('أُرسلت ورقة اختبار إلى الطابور', 'ok');
                return result?.job || null;
            } catch (error) {
                app.toast(error?.message || 'تعذر إرسال الاختبار', 'danger');
                return null;
            }
        },

        // ---------------- الصالة والطاولات والمطبخ ----------------
        async tableAction(action, input = {}) {
            const by = app.user?.name || app.user?.role || 'manager';
            const required = action.startsWith('zone.') || ['table.save', 'table.delete'].includes(action) ? ['tables.manage']
                : action.startsWith('reservation.') ? ['reservations.manage']
                : action === 'ticket.status' ? ['kitchen.update']
                : action === 'ticket.reopen' ? ['kitchen.update', 'kitchen.manage']
                : action === 'ticket.item.cancel' ? ['kitchen.update']
                : action === 'session.settle' ? ['tables.operate', 'sales.create']
                : ['tables.operate'];
            if (typeof app.canWrite === 'function' && required.some(permission => !app.canWrite(permission))) {
                app.toast(app.writable === false ? 'الترخيص غير فعّال — العمليات متوقفة' : 'لا تملك صلاحية هذا الإجراء', 'danger');
                return null;
            }
            if (app.store.mode === 'service' && app.store.tableAction) {
                let result;
                try {
                    result = await app.store.tableAction(action, input, { by });
                } catch (err) {
                    console.error('[ops] table action failed', err);
                    app.toast(err?.message || 'تعذر تنفيذ عملية الصالة على السيرفر', 'danger');
                    return null;
                }
                try {
                    if (app.store.reload) await app.store.reload();
                    else app.rerender();
                } catch (err) {
                    // العملية نجحت على السيرفر؛ فشل التحديث لا يجعلها فاشلة.
                    console.error('[ops] table action reload failed', err);
                    app.toast('تم تنفيذ العملية لكن تعذّر تحديث الشاشة', 'warn');
                }
                return result;
            }
            try {
                const result = dispatchTableAction(get(), action, input, { by });
                set(result.state);
                app.rerender();
                return result;
            } catch (err) {
                console.error('[ops action] table', err);
                app.toast(err?.message || String(err), 'danger');
                return null;
            }
        },

        async collectReceivable(saleId, { amount, paymentAccount = '1000', date = null, memo = '', idempotencyKey = null } = {}) {
            if (app.store.mode === 'service' && app.store.collectReceivable) {
                try {
                    const result = await app.store.collectReceivable(saleId, { amount, paymentAccount, date, memo, idempotencyKey });
                    ok('تم تسجيل التحصيل على السيرفر');
                    app.rerender();
                    return result?.sale || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.collectReceivable(get(), saleId, {
                        amount, paymentAccount, date, memo,
                        by: app.user?.name || 'cashier',
                        token: idempotencyKey
                    });
                    set(result.state);
                    return result;
                },
                'تم تسجيل التحصيل'
            );
        },

        async recordCustomerAdvance(customerId, { amount, paymentAccount = '1000', date = null, memo = '', branchId = null, idempotencyKey = null } = {}) {
            if (app.store.mode === 'service' && app.store.recordCustomerAdvance) {
                try {
                    const result = await app.store.recordCustomerAdvance(customerId, { amount, paymentAccount, date, memo, branchId, idempotencyKey });
                    ok('تم تسجيل الدفعة المقدمة على السيرفر');
                    app.rerender();
                    return result?.entry || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.recordCustomerAdvance(get(), {
                        customerId, amount, paymentAccount, date, memo, branchId,
                        by: app.user?.name || 'cashier',
                        token: idempotencyKey || newId('cred')
                    });
                    set(result.state);
                    return result;
                },
                'تم تسجيل الدفعة المقدمة'
            );
        },

        async applyCustomerCredit(customerId, saleId, { amount, date = null, memo = '', idempotencyKey = null } = {}) {
            if (app.store.mode === 'service' && app.store.applyCustomerCredit) {
                try {
                    const result = await app.store.applyCustomerCredit(customerId, saleId, { amount, date, memo, idempotencyKey });
                    ok('تم خصم الرصيد الدائن على السيرفر');
                    app.rerender();
                    return result?.collection || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.applyCustomerCredit(get(), {
                        customerId, saleId, amount, date, memo,
                        by: app.user?.name || 'cashier',
                        token: idempotencyKey || newId('cred')
                    });
                    set(result.state);
                    return result;
                },
                'تم خصم الرصيد الدائن'
            );
        },

        async refundSale(saleId, amount, reason, refundAccount = null) {
            if (app.store.mode === 'service' && app.store.refundSale) {
                try {
                    const result = await app.store.refundSale(saleId, amount, reason, refundAccount);
                    await app.store.reload();
                    ok('تم تنفيذ الاسترداد وعكس القيد');
                    app.rerender();
                    return result?.sale || null;
                } catch (err) {
                    console.error('[ops] server refund failed', err);
                    app.toast(err.message || 'تعذر تنفيذ الاسترداد — لم يُحفظ', 'danger');
                    return null;
                }
            }
            return perform(
                () => {
                    assertFinancialPeriodOpen(get());
                    assertPaymentMethodActive(get(), refundAccount || 'cash');
                    const result = ops.refundSaleCompletely(get(), saleId, {
                        amount, reason, refundAccount, by: app.user?.name || 'manager'
                    });
                    set(result.state);
                    return result;
                },
                'تم تنفيذ الاسترداد وعكس القيد'
            );
        },

        async recordSupplierPrepayment(supplierId, { amount, paymentAccount = '1000', date = null, memo = '', branchId = null, idempotencyKey = null } = {}) {
            if (app.store.mode === 'service' && app.store.recordSupplierPrepayment) {
                try {
                    const result = await app.store.recordSupplierPrepayment(supplierId, { amount, paymentAccount, date, memo, branchId, idempotencyKey });
                    ok('تم تسجيل الدفعة المقدمة للمورد على السيرفر');
                    app.rerender();
                    return result?.entry || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.recordSupplierPrepayment(get(), {
                        supplierId, amount, paymentAccount, date, memo, branchId,
                        by: app.user?.name || 'manager',
                        token: idempotencyKey || newId('supadv')
                    });
                    set(result.state);
                    return result;
                },
                'تم تسجيل الدفعة المقدمة للمورد'
            );
        },

        async applySupplierPrepayment(supplierId, { amount, date = null, memo = '', branchId = null, idempotencyKey = null } = {}) {
            if (app.store.mode === 'service' && app.store.applySupplierPrepayment) {
                try {
                    const result = await app.store.applySupplierPrepayment(supplierId, { amount, date, memo, branchId, idempotencyKey });
                    ok('تم خصم الدفعة المقدمة على السيرفر');
                    app.rerender();
                    return result?.entry || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.applySupplierPrepayment(get(), {
                        supplierId, amount, date, memo, branchId,
                        by: app.user?.name || 'manager',
                        token: idempotencyKey || newId('supadv')
                    });
                    set(result.state);
                    return result;
                },
                'تم خصم الدفعة المقدمة من مستحقات المورد'
            );
        },

        // ---------------- المخزون ----------------
        async addItem(itemDraft, branchId, openingQty) {
            if (app.store.mode === 'service' && app.store.addInventoryItem) {
                try {
                    const result = await app.store.addInventoryItem(itemDraft, { branchId, openingQty });
                    ok('تمت إضافة المادة للمخزون على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.addInventoryItem(get(), itemDraft, { branchId, openingQty, by: app.user?.name });
                    set(result.state);
                    return result;
                },
                'تمت إضافة المادة للمخزون'
            );
        },

        async quickReceive({ itemId, qty, unitCost, supplierId, branchId, invoiceNo }) {
            if (app.store.mode === 'service' && app.store.quickReceive) {
                try {
                    const result = await app.store.quickReceive({ itemId, qty, unitCost, supplierId, branchId, invoiceNo });
                    ok('تم استلام الكمية على السيرفر وتحديث متوسط التكلفة');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const state = get();
                    const result = ops.receiveDirect(state, {
                        supplierId, branchId, invoiceNo,
                        lines: [{ itemId, qty, unitCost }],
                        paid: Math.round(qty * unitCost),
                        paymentMethod: 'cash',
                        by: app.user?.name || 'storekeeper'
                    });
                    set(result.state);
                    return result;
                },
                'تم استلام الكمية وتحديث متوسط التكلفة'
            );
        },

        async recordWaste({ itemId, qty, reason, branchId }) {
            if (app.store.mode === 'service' && app.store.recordWaste) {
                try {
                    const result = await app.store.recordWaste({ itemId, qty, reason, branchId });
                    ok('تم تسجيل التالف على السيرفر وقيده محاسبياً');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.recordWaste(get(), { itemId, qty, reason, branchId, by: app.user?.name || 'staff' });
                    set(result.state);
                    return result;
                },
                'تم تسجيل التالف وقيده محاسبياً'
            );
        },

        async stockCount(rows, branchId) {
            if (app.store.mode === 'service' && app.store.stockCount) {
                try {
                    const result = await app.store.stockCount(rows, branchId);
                    ok('تم حفظ الجرد على السيرفر وتسوية الفروقات');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.stockCount(get(), { branchId, counts: rows, by: app.user?.name });
                    set(result.state);
                    return result;
                },
                'تم حفظ الجرد وتسوية الفروقات'
            );
        },

        async transferStock({ fromBranchId, toBranchId, lines, note }) {
            if (app.store.mode === 'service' && app.store.transferStock) {
                try {
                    const result = await app.store.transferStock({ fromBranchId, toBranchId, lines, note });
                    ok('تم تحويل المخزون بين الفرعين على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.transferStock(get(), { fromBranchId, toBranchId, lines, note, by: app.user?.name });
                    set(result.state);
                    return result;
                },
                'تم تحويل المخزون بين الفرعين'
            );
        },

        updateItem(itemId, patch) {
            return perform(() => {
                set(state => ({
                    ...state,
                    items: state.items.map(i => i.id === itemId ? { ...i, ...patch } : i)
                }));
            }, 'تم تحديث بيانات المادة', { silent: true });
        },

        async createPO(draft) {
            if (app.store.mode === 'service' && app.store.createPurchaseOrder) {
                try {
                    const result = await app.store.createPurchaseOrder(draft);
                    ok('تم إنشاء أمر الشراء على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.createPurchaseOrder(get(), draft);
                    set(result.state);
                    return result;
                },
                'تم إنشاء أمر الشراء'
            );
        },

        async sendPO(poId) {
            if (app.store.mode === 'service' && app.store.sendPurchaseOrder) {
                try {
                    const result = await app.store.sendPurchaseOrder(poId);
                    ok('تم إرسال أمر الشراء على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.sendPurchaseOrder(get(), poId, app.user?.name);
                    set(result.state);
                    return result;
                },
                'تم إرسال أمر الشراء للمورد'
            );
        },

        async receivePO(poId, { receivedLines, paid, paymentMethod, invoiceNo }) {
            if (app.store.mode === 'service' && app.store.receivePurchaseOrder) {
                try {
                    const result = await app.store.receivePurchaseOrder(poId, { receivedLines, paid, paymentMethod, invoiceNo });
                    ok('تم الاستلام على السيرفر وتحديث المخزون والقيود');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.receivePurchaseOrder(get(), poId, {
                        receivedLines, paid, paymentMethod, invoiceNo,
                        by: app.user?.name || 'storekeeper'
                    });
                    set(result.state);
                    return result;
                },
                'تم الاستلام وتحديث المخزون والقيود'
            );
        },

        addSupplier(draft) {
            return perform(() => {
                const openingBalance = Math.max(0, Math.round(Number(draft.openingBalance) || 0));
                set(state => ({
                    ...state,
                    suppliers: [...state.suppliers, {
                        ...draft,
                        id: newId('sup'),
                        paymentTermsDays: Math.max(0, Math.min(365, Math.round(Number(draft.paymentTermsDays ?? 30) || 0))),
                        rating: 4,
                        balance: openingBalance,
                        openingBalance,
                        payments: []
                    }]
                }));
            }, 'تمت إضافة المورد');
        },

        // ---------------- الوصفات ----------------
        async saveRecipe(recipeDraft) {
            if (app.store.mode === 'service' && app.store.saveRecipe && recipeDraft?.productId) {
                try {
                    const result = await app.store.saveRecipe(recipeDraft.productId, recipeDraft);
                    ok('تم حفظ الوصفة على السيرفر وإعادة حساب التكلفة');
                    app.rerender();
                    return result?.recipe || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const recipe = createRecipe(recipeDraft);
                    set(state => {
                        const idx = state.recipes.findIndex(r => r.productId === recipe.productId);
                        const recipes = idx >= 0
                            ? state.recipes.map((r, i) => (i === idx ? recipe : r))
                            : [...state.recipes, recipe];
                        return {
                            ...state,
                            recipes,
                            products: state.products.map(p => p.id === recipe.productId
                                ? { ...p, hasRecipe: true, recipeUpdatedAt: recipe.updatedAt }
                                : p)
                        };
                    });
                    return recipe;
                },
                'تم حفظ الوصفة وإعادة حساب التكلفة'
            );
        },

        applyPrice(productId, priceMajor) {
            return perform(() => {
                set(state => ({
                    ...state,
                    products: state.products.map(p => p.id === productId
                        ? { ...p, prices: { ...(p.prices || {}), 'عادي': Number(priceMajor) }, updatedAt: new Date().toISOString() }
                        : p)
                }));
            }, 'تم تحديث سعر البيع');
        },

        // ---------------- المحاسبة ----------------
        async addJournal({ date, memo, lines, branchId = null, refType = 'manual', supplierId = null, idempotencyKey = null }) {
            if (app.store.mode === 'service' && app.store.addJournal) {
                try {
                    const result = await app.store.addJournal({ date, memo, lines, branchId, supplierId, idempotencyKey });
                    ok('تم ترحيل القيد على السيرفر');
                    app.rerender();
                    return result?.journal || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const state = get();
                    assertFinancialPeriodOpen(state, new Date(`${String(date || new Date().toISOString().slice(0, 10)).slice(0, 10)}T12:00:00`));
                    for (const line of lines || []) assertGlAccountActive(state, line.account);
                    const journal = createJournal({ date, memo, lines, refType: supplierId ? 'supplier' : refType, refId: supplierId, createdBy: app.user?.name });
                    journal.id = `JV-M-${newId('')}`.slice(0, 18).toUpperCase();
                    if (branchId) journal.branchId = branchId;
                    let suppliers = state.suppliers || [];
                    if (supplierId) {
                        const supplier = suppliers.find(entry => entry.id === supplierId);
                        if (!supplier) throw new Error('المورد غير موجود');
                        const payable = (lines || []).filter(line => line.account === '2000');
                        const settled = payable.reduce((sumValue, line) => sumValue + (Number(line.debit) || 0) - (Number(line.credit) || 0), 0);
                        const base = ops.supplierBalance(state, supplierId);
                        suppliers = suppliers.map(entry => entry.id === supplierId
                            ? {
                                ...entry,
                                balance: Math.max(0, Math.round(base - settled)),
                                payments: settled > 0
                                    ? [...(entry.payments || []), { journalId: journal.id, at: journal.date, amount: settled, memo }]
                                    : (entry.payments || [])
                            }
                            : entry);
                    }
                    set({
                        ...state,
                        suppliers,
                        journals: [...state.journals, journal],
                        auditLog: [{
                            id: newId('log'), at: new Date().toISOString(), action: 'journal.add',
                            entity: 'journal', entityId: journal.id, by: app.user?.name || 'accountant', detail: memo
                        }, ...(state.auditLog || [])].slice(0, 500)
                    });
                    return journal;
                },
                'تم ترحيل القيد بنجاح'
            );
        },

        async paySupplier({ supplierId, amount, paymentAccount = '1000', date, memo = '', branchId = null, idempotencyKey = null }) {
            const cents = Math.max(0, Math.round(Number(amount) || 0));
            if (!supplierId) return failOnly('اختر المورد');
            if (cents <= 0) return failOnly('أدخل مبلغاً صحيحاً');
            const supplier = (get().suppliers || []).find(entry => entry.id === supplierId);
            if (!supplier) return failOnly('المورد غير موجود');
            const available = ops.supplierBalance(get(), supplierId);
            if (cents > available) {
                return failOnly(`المبلغ يتجاوز الرصيد المستحق (${(available / 100).toFixed(2)})`);
            }
            const result = await app.actions.addJournal({
                date: date || new Date().toISOString().slice(0, 10),
                memo: memo || `سداد مورد: ${supplier.name}`,
                lines: [
                    { account: '2000', debit: cents, credit: 0 },
                    { account: paymentAccount, debit: 0, credit: cents }
                ],
                branchId,
                refType: 'supplier',
                supplierId,
                idempotencyKey
            });
            return result;
        },

        async settleVat(options = {}) {
            if (app.store.mode === 'service' && app.store.settleVat) {
                const today = new Date().toISOString().slice(0, 10);
                const from = options.from || `${today.slice(0, 7)}-01`;
                const to = options.to || today;
                try {
                    const result = await app.store.settleVat({ from, to, branchId: options.branchId || app.state?.branchId || null });
                    ok('تم إقفال ضريبة القيمة المضافة على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.settleVat(get(), { by: app.user?.name || 'accountant' });
                    set(result.state);
                    return result;
                },
                'تم إقفال ضريبة القيمة المضافة'
            );
        },

        // ---------------- نشر المنيو ----------------
        async publishMenu({ force = false } = {}) {
            if (app.store.mode !== 'service' || !app.store.publishMenu) {
                fail(new Error('النشر السحابي متاح فقط عند الاتصال بخدمة المطعم'));
                return null;
            }
            try {
                const result = await app.store.publishMenu({ force });
                if (result?.unchanged) ok('المنيو منشور مسبقاً — لا تغييرات');
                else ok(`تم نشر المنيو — الإصدار ${result?.version ?? ''}`);
                app.rerender();
                return result;
            } catch (err) {
                fail(err);
                return null;
            }
        },

        async rollbackMenu(version) {
            if (app.store.mode !== 'service' || !app.store.rollbackMenu) {
                fail(new Error('التراجع عن النشر متاح فقط عند الاتصال بخدمة المطعم'));
                return null;
            }
            try {
                const result = await app.store.rollbackMenu(version);
                ok(`تم التراجع ونشر الإصدار ${result?.version ?? ''}`);
                app.rerender();
                return result;
            } catch (err) {
                fail(err);
                return null;
            }
        },

        // ---------------- المالية الموحدة (Batch 03) ----------------
        async saveFinanceAccount(payload = {}) {
            if (app.store.mode === 'service' && app.store.saveFinanceAccount) {
                try { const result = await app.store.saveFinanceAccount(payload); ok(payload.id ? 'تم تحديث الحساب المالي' : 'تم إنشاء الحساب المالي'); app.rerender(); return result?.account || result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = payload.id ? updateFinancialAccount(get(), payload.id, { ...payload, by: app.user?.name || 'manager' }) : createFinancialAccount(get(), { ...payload, by: app.user?.name || 'manager' });
                set(result.state);
                return result.account;
            }, payload.id ? 'تم تحديث الحساب المالي' : 'تم إنشاء الحساب المالي');
        },

        async toggleFinanceAccount(accountId, active = null) {
            if (app.store.mode === 'service' && app.store.toggleFinanceAccount) {
                try { const result = await app.store.toggleFinanceAccount(accountId, active); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = toggleFinancialAccount(get(), accountId, { by: app.user?.name || 'manager', active });
                set(result.state);
                return result.account;
            }, 'تم تغيير حالة الحساب المالي');
        },

        async createFinanceTransfer(payload = {}) {
            if (app.store.mode === 'service' && app.store.createFinanceTransfer) {
                try { const result = await app.store.createFinanceTransfer(payload); ok(`تم تسجيل التحويل ${result?.transfer?.number || ''}`.trim()); app.rerender(); return result?.transfer || result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = createTransfer(get(), { ...payload, by: app.user?.name || 'cashier' });
                set(result.state);
                return result.transfer;
            }, 'تم تسجيل التحويل المالي');
        },

        async approveFinanceTransfer(transferId) {
            if (app.store.mode === 'service' && app.store.approveFinanceTransfer) {
                try { const result = await app.store.approveFinanceTransfer(transferId); ok('تم اعتماد التحويل'); app.rerender(); return result?.transfer || result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = approveTransfer(get(), transferId, { by: app.user?.name || 'manager' });
                set(result.state);
                return result.transfer;
            }, 'تم اعتماد التحويل');
        },

        async cancelFinanceTransfer(transferId, reason = '', status = 'cancelled') {
            if (app.store.mode === 'service' && app.store.cancelFinanceTransfer) {
                try { const result = await app.store.cancelFinanceTransfer(transferId, { reason, status }); ok('تم عكس التحويل'); app.rerender(); return result?.transfer || result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = cancelTransfer(get(), transferId, { by: app.user?.name || 'manager', reason, status });
                set(result.state);
                return result.transfer;
            }, 'تم عكس التحويل');
        },

        async walletFee(accountId, payload = {}) {
            if (app.store.mode === 'service' && app.store.walletFee) {
                try { const result = await app.store.walletFee(accountId, payload); ok('تم تسجيل عمولة المحفظة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = recordWalletFee(get(), accountId, { ...payload, by: app.user?.name || 'cashier' });
                set(result.state);
                return result.transfer;
            }, 'تم تسجيل عمولة المحفظة');
        },

        async walletMove(accountId, action, payload = {}) {
            if (app.store.mode === 'service' && app.store.walletMove) {
                try { const result = await app.store.walletMove(accountId, action, payload); ok('تم تسجيل حركة المحفظة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const fromAccountId = action === 'deposit' ? payload.accountId : accountId;
                const toAccountId = action === 'deposit' ? accountId : payload.accountId;
                const result = createTransfer(get(), {
                    ...payload, fromAccountId, toAccountId,
                    reason: payload.reason || (action === 'deposit' ? 'إيداع في المحفظة' : 'سحب من المحفظة'),
                    kind: 'wallet_transfer', by: app.user?.name || 'cashier'
                });
                set(result.state);
                return result.transfer;
            }, 'تم تسجيل حركة المحفظة');
        },

        async previewReconciliation(payload = {}) {
            if (app.store.mode === 'service' && app.store.previewReconciliation) {
                try { return await app.store.previewReconciliation(payload); }
                catch (err) { fail(err); return null; }
            }
            try {
                const built = buildReconciliation(get(), { ...payload, by: app.user?.name || 'accountant' });
                return { ok: true, ...built };
            } catch (err) { fail(err); return null; }
        },

        async saveReconciliation(payload = {}) {
            if (app.store.mode === 'service' && app.store.saveReconciliation) {
                try { const result = await app.store.saveReconciliation(payload); ok('تم حفظ سجل المطابقة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const built = buildReconciliation(get(), { ...payload, by: app.user?.name || 'accountant' });
                set(saveReconciliation(get(), built.reconciliation, { by: app.user?.name || 'accountant' }));
                return built.reconciliation;
            }, 'تم حفظ سجل المطابقة');
        },

        async reconciliationAction(reconciliationId, action, payload = {}) {
            if (app.store.mode === 'service' && app.store.reconciliationAction) {
                try { const result = await app.store.reconciliationAction(reconciliationId, action, payload); ok('تم تنفيذ إجراء المطابقة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const state = get();
                if (action === 'match') return set(manualMatch(state, reconciliationId, payload.externalRowId, { ...payload, by: app.user?.name || 'accountant' }));
                if (action === 'unmatch') return set(unmatch(state, reconciliationId, payload.externalRowId, { ...payload, by: app.user?.name || 'accountant' }));
                if (action === 'variance') {
                    const result = recordVariance(state, reconciliationId, { ...payload, by: app.user?.name || 'accountant' });
                    set(result.state);
                    return result;
                }
                if (action === 'close') return set(closeReconciliation(state, reconciliationId, { ...payload, by: app.user?.name || 'accountant' }));
                throw new Error('إجراء مطابقة غير معروف');
            }, 'تم تنفيذ إجراء المطابقة');
        },

        async ensureFinancePeriods(year) {
            if (app.store.mode === 'service' && app.store.ensureFinancePeriods) {
                try { const result = await app.store.ensureFinancePeriods(year); ok('تم تجهيز فترات السنة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const next = { ...get(), financialPeriods: ensureFinancialPeriods(get(), year) };
                set(next);
                return next.financialPeriods;
            }, 'تم تجهيز فترات السنة');
        },

        async closeFinancePeriod(periodId, payload = {}) {
            if (app.store.mode === 'service' && app.store.closeFinancePeriod) {
                try { const result = await app.store.closeFinancePeriod(periodId, payload); ok('تم إقفال الفترة المالية'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const next = closeFinancialPeriod(get(), periodId, { ...payload, by: app.user?.name || 'manager', exceptionApprovedBy: payload.exceptionApprovedBy || app.user?.name || 'manager' });
                set(next);
                return next.financialPeriods.find(period => period.id === periodId);
            }, 'تم إقفال الفترة المالية');
        },

        async reopenFinancePeriod(periodId, reason) {
            if (app.store.mode === 'service' && app.store.reopenFinancePeriod) {
                try { const result = await app.store.reopenFinancePeriod(periodId, { reason }); ok('تمت إعادة فتح الفترة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const next = reopenFinancialPeriod(get(), periodId, { by: app.user?.name || 'manager', reason });
                set(next);
                return next.financialPeriods.find(period => period.id === periodId);
            }, 'تمت إعادة فتح الفترة');
        },

        async saveCostCenter(payload = {}) {
            if (app.store.mode === 'service' && app.store.saveCostCenter) {
                try { const result = await app.store.saveCostCenter(payload); ok('تم حفظ مركز التكلفة'); app.rerender(); return result?.center || result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const next = saveCostCenter(get(), payload);
                set(next);
                return next.costCenters.find(center => center.code === String(payload.code || '').trim().toUpperCase());
            }, 'تم حفظ مركز التكلفة');
        },

        async toggleCostCenter(centerId) {
            if (app.store.mode === 'service' && app.store.toggleCostCenter) {
                try { const result = await app.store.toggleCostCenter(centerId); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const next = toggleCostCenter(get(), centerId);
                set(next);
                return next.costCenters.find(center => center.id === centerId);
            }, 'تم تغيير حالة مركز التكلفة');
        },

        async saveCostAllocation(payload = {}) {
            if (app.store.mode === 'service' && app.store.saveCostAllocation) {
                try { const result = await app.store.saveCostAllocation(payload); ok('تم حفظ توزيع التكلفة'); app.rerender(); return result; }
                catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const next = saveAllocation(get(), { ...payload, by: app.user?.name || 'manager' });
                set(next);
                return next.costAllocations.slice(-1)[0];
            }, 'تم حفظ توزيع التكلفة');
        },

        // ---------------- الورديات ----------------
        async openShift(branchId, openingFloat) {
            if (app.store.mode === 'service' && app.store.openShift) {
                try {
                    const result = await app.store.openShift(branchId, openingFloat);
                    ok(result?.duplicate ? 'الوردية مفتوحة مسبقاً' : 'تم فتح الوردية على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.openShift(get(), { branchId, cashier: app.user?.name || 'cashier', openingFloat });
                    set(result.state);
                    return result;
                },
                'تم فتح الوردية'
            );
        },

        async closeShift(sessionId, countedCash, notes) {
            if (app.store.mode === 'service' && app.store.closeShift) {
                try {
                    const result = await app.store.closeShift(sessionId, countedCash, notes);
                    ok(result?.duplicate ? 'الوردية مقفلة مسبقاً' : 'تم إقفال الوردية على السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.closeShift(get(), { sessionId, countedCash, notes, by: app.user?.name || 'cashier' });
                    set(result.state);
                    return result;
                },
                'تم إقفال الوردية'
            );
        },

        async shiftCashMove({ sessionId, direction, amount, counterAccount, memo = '', idempotencyKey = null }) {
            if (app.store.mode === 'service' && app.store.shiftCashMove) {
                try {
                    const result = await app.store.shiftCashMove({ sessionId, direction, amount, counterAccount, memo, idempotencyKey });
                    ok(result?.duplicate ? 'الحركة النقدية مسجلة مسبقاً' : 'تم تسجيل الحركة النقدية وترحيل القيد');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = ops.recordShiftCashMovement(get(), {
                        sessionId, direction, amount, counterAccount, memo,
                        by: app.user?.name || 'cashier'
                    });
                    set(result.state);
                    return result;
                },
                'تم تسجيل الحركة النقدية وترحيل القيد'
            );
        },

        // ---------------- التوصيل ----------------
        assignDelivery(deliveryId, driverId) {
            return perform(
                () => {
                    const result = ops.assignDelivery(get(), { deliveryId, driverId, by: app.user?.name || 'dispatcher' });
                    set(result.state);
                    return result;
                },
                'تم إسناد التوصيل'
            );
        },

        updateDeliveryStatus(deliveryId, status) {
            return perform(
                () => {
                    const result = ops.updateDeliveryStatus(get(), { deliveryId, status, by: app.user?.name });
                    set(result.state);
                    return result;
                },
                'تم تحديث حالة التوصيل'
            );
        },

        settleDriverCash(driverId, amount) {
            return perform(
                () => {
                    const result = ops.settleDriverCash(get(), { driverId, amount, by: app.user?.name || 'accountant' });
                    set(result.state);
                    return result;
                },
                'تمت تسوية عهدة السائق'
            );
        },

        payDriverCommission(driverId, amount) {
            return perform(
                () => {
                    const result = ops.payDriverCommission(get(), { driverId, amount, by: app.user?.name || 'accountant' });
                    set(result.state);
                    return result;
                },
                'تم صرف مستحقات السائق'
            );
        },

        saveDriver(draft) {
            return perform(() => {
                set(state => {
                    if (draft.id) {
                        return { ...state, drivers: state.drivers.map(d => d.id === draft.id ? { ...d, ...draft } : d) };
                    }
                    return {
                        ...state,
                        drivers: [...state.drivers, {
                            id: newId('drv'), status: 'available', active: true, maxConcurrent: 3,
                            activeDeliveries: 0, cashOnHand: 0, earningsPending: 0, deliveriesToday: 0,
                            rating: 4.5, zoneIds: [], commissionModel: 'flat_plus_pct',
                            joinedAt: new Date().toISOString(), ...draft
                        }]
                    };
                });
            }, draft.id ? 'تم تحديث السائق' : 'تمت إضافة السائق');
        },

        // ---------------- الولاء ----------------
        adjustPoints(customerId, deltaPoints, reason = 'تعديل يدوي') {
            return perform(() => {
                const delta = Math.round(Number(deltaPoints) || 0);
                if (!delta) throw new Error('أدخل عدد نقاط موجباً أو سالباً');
                const state = get();
                const customer = (state.customers || []).find(c => c.id === customerId);
                if (!customer) throw new Error('العميل غير موجود');
                const after = Math.max(0, (customer.points || 0) + delta);
                const applied = after - (customer.points || 0);
                set(current => ({
                    ...current,
                    customers: current.customers.map(c => c.id === customerId ? { ...c, points: after } : c),
                    auditLog: [{
                        id: newId('log'),
                        at: new Date().toISOString(),
                        action: 'loyalty.adjust',
                        entity: 'customer',
                        entityId: customerId,
                        by: app.user?.name || 'manager',
                        detail: `${applied > 0 ? '+' : ''}${applied} • ${String(reason || 'تعديل يدوي').slice(0, 120)}`,
                        meta: { delta: applied, balanceAfter: after }
                    }, ...(current.auditLog || [])].slice(0, 500)
                }));
                return { customerId, delta: applied, points: after };
            }, 'تم تعديل نقاط العميل وتسجيله في السجل');
        },

        saveCoupon(couponDraft) {
            return perform(() => {
                set(state => {
                    const code = String(couponDraft.code || '').toUpperCase().trim();
                    if (!code) throw new Error('كود الكوبون مطلوب');
                    const exists = state.coupons.find(c => c.code === code);
                    const coupon = {
                        code,
                        type: couponDraft.type || 'percent',
                        value: Number(couponDraft.value) || 0,
                        minSubtotal: Math.round((Number(couponDraft.minSubtotal) || 0) * 100),
                        maxDiscount: couponDraft.maxDiscount ? Math.round(Number(couponDraft.maxDiscount) * 100) : null,
                        maxUses: Number(couponDraft.maxUses) || null,
                        uses: exists ? exists.uses : 0,
                        perCustomerLimit: Number(couponDraft.perCustomerLimit) || null,
                        active: couponDraft.active !== false,
                        stackable: !!couponDraft.stackable,
                        expiresAt: couponDraft.expiresAt || null,
                        description: couponDraft.description || '',
                        channels: couponDraft.channels || [],
                        productIds: couponDraft.productIds || []
                    };
                    return {
                        ...state,
                        coupons: exists
                            ? state.coupons.map(c => c.code === code ? coupon : c)
                            : [...state.coupons, coupon]
                    };
                });
            }, 'تم حفظ الكوبون');
        },

        toggleCoupon(code) {
            return perform(() => {
                set(state => ({
                    ...state,
                    coupons: state.coupons.map(c => c.code === code ? { ...c, active: !c.active } : c)
                }));
            }, 'تم تحديث حالة الكوبون');
        },

        async saveLoyaltySettings(patch) {
            if (app.store.mode === 'service' && app.store.saveSettingsPatch) {
                try {
                    await app.store.saveSettingsPatch({ loyalty: patch });
                    ok('تم حفظ إعدادات الولاء');
                    app.rerender();
                    return patch;
                } catch (err) {
                    console.error('[ops] loyalty save failed', err);
                    app.toast(err.message || 'تعذر حفظ إعدادات الولاء على الخادم', 'danger');
                    return null;
                }
            }
            return perform(() => {
                set(state => ({
                    ...state,
                    settings: {
                        ...state.settings,
                        loyalty: { ...DEFAULT_LOYALTY, ...(state.settings.loyalty || {}), ...patch }
                    }
                }));
            }, 'تم حفظ إعدادات الولاء');
        },

        // ---------------- الفروع ----------------
        async saveBranch(draft) {
            if (app.store.mode === 'service' && app.store.saveBranch) {
                try {
                    const result = await app.store.saveBranch(draft);
                    ok(draft.id ? 'تم تحديث الفرع' : 'تمت إضافة الفرع');
                    app.rerender();
                    return result?.branch || null;
                } catch (err) {
                    console.error('[ops] branch save failed', err);
                    app.toast(err.message || 'تعذر حفظ الفرع على الخادم', 'danger');
                    return null;
                }
            }
            return perform(() => {
                set(state => {
                    if (draft.id) {
                        return { ...state, branches: state.branches.map(b => b.id === draft.id ? { ...b, ...draft } : b) };
                    }
                    const branch = { id: newId('br'), active: true, ...draft };
                    return {
                        ...state,
                        branches: [...state.branches, branch],
                        levels: state.levels
                    };
                });
            }, draft.id ? 'تم تحديث الفرع' : 'تمت إضافة الفرع');
        },

        // ---------------- المدفوعات ----------------
        saveGateway(gatewayId, config) {
            return perform(() => {
                set(state => ({
                    ...state,
                    paymentSettings: {
                        ...(state.paymentSettings || {}),
                        gateways: {
                            ...(state.paymentSettings?.gateways || {}),
                            [gatewayId]: { ...(state.paymentSettings?.gateways?.[gatewayId] || {}), ...config }
                        }
                    }
                }));
            }, `تم حفظ إعدادات ${GATEWAYS[gatewayId]?.name || gatewayId}`);
        },

        createPaymentIntent({ amount, gateway = 'stripe', method = 'online', description = '' }) {
            return perform(() => {
                const intent = {
                    id: newId('pay'),
                    amount: Math.round(Number(amount) || 0),
                    currency: 'ILS',
                    method,
                    gateway,
                    status: 'requires_payment',
                    description,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    refunds: [],
                    attempts: [],
                    simulated: true
                };
                set(state => ({ ...state, payments: [...(state.payments || []), intent] }));
                return intent;
            }, 'تم تسجيل عملية الدفع');
        },

        setPaymentStatus(paymentId, status) {
            return perform(() => {
                set(state => ({
                    ...state,
                    payments: state.payments.map(p => p.id === paymentId
                        ? { ...p, status, updatedAt: new Date().toISOString(), ...(status === 'paid' ? { paidAt: new Date().toISOString() } : {}) }
                        : p)
                }));
            }, 'تم تحديث حالة الدفع');
        },

        // ---------------- الدومين ----------------
        addDomain(host) {
            return perform(() => {
                const clean = normalizeHostname(host);
                if (!isValidHostname(clean)) throw new Error('صيغة النطاق غير صحيحة');
                set(state => {
                    if (state.domains.some(d => d.host === clean)) throw new Error('النطاق مضاف مسبقاً');
                    return {
                        ...state,
                        domains: [...state.domains, {
                            host: clean, status: 'pending_dns', createdAt: new Date().toISOString(),
                            ssl: 'pending', primary: false
                        }]
                    };
                });
            }, 'تمت إضافة النطاق — أضف سجلات DNS للتحقق');
        },

        verifyDomain(host) {
            return perform(() => {
                set(state => ({
                    ...state,
                    domains: state.domains.map(d => d.host === host
                        ? { ...d, status: 'verified', ssl: 'active', verifiedAt: new Date().toISOString() }
                        : d)
                }));
            }, 'تم التحقق من النطاق وتفعيل شهادة SSL (محاكاة)');
        },

        removeDomain(host) {
            return perform(() => {
                set(state => ({ ...state, domains: state.domains.filter(d => d.host !== host) }));
            }, 'تم حذف النطاق');
        },

        // ---------------- الإعدادات ----------------
        async saveCategory(draft = {}) {
            if (app.store.mode === 'service' && app.store.saveCategory) {
                try {
                    const result = await app.store.saveCategory(draft);
                    ok(draft.id ? 'تم تحديث التصنيف على السيرفر' : 'تمت إضافة التصنيف على السيرفر');
                    app.rerender();
                    return result?.category || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(() => {
                const name = String(draft.name || '').trim();
                if (!name) throw new Error('اسم التصنيف مطلوب');
                set(state => {
                    const categories = [...(state.categories || [])];
                    if (draft.id) {
                        const index = categories.findIndex(c => c.id === draft.id);
                        if (index < 0) throw new Error('التصنيف غير موجود');
                        categories[index] = { ...categories[index], name, order: Number(draft.order) || categories[index].order || 1 };
                    } else {
                        const order = Math.max(0, ...categories.map(c => Number(c.order) || 0)) + 1;
                        categories.push({ id: newId('cat'), name, order });
                    }
                    return { ...state, categories };
                });
            }, 'تم حفظ التصنيف');
        },

        async deleteCategory(categoryId) {
            if (app.store.mode === 'service' && app.store.deleteCategory) {
                try {
                    const result = await app.store.deleteCategory(categoryId);
                    ok('تم حذف التصنيف من السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(() => {
                const state = get();
                if ((state.products || []).some(p => p.cat === categoryId)) {
                    throw new Error('لا يمكن حذف تصنيف يحتوي أصنافاً — انقل الأصناف أولاً');
                }
                set(current => ({ ...current, categories: (current.categories || []).filter(c => c.id !== categoryId) }));
            }, 'تم حذف التصنيف');
        },

        async saveProduct(draft = {}) {
            if (app.store.mode === 'service' && app.store.saveProduct) {
                try {
                    const current = get();
                    const existing = draft.id ? (current.products || []).find(product => product.id === draft.id) : null;
                    const price = Number(draft.price);
                    const parsedPrices = draft.prices && typeof draft.prices === 'object' && !Array.isArray(draft.prices)
                        ? Object.fromEntries(Object.entries(draft.prices)
                            .map(([name, value]) => [String(name).trim().slice(0, 40), Number(value)])
                            .filter(([name, value]) => name && Number.isFinite(value) && value >= 0))
                        : {};
                    const prices = Object.keys(parsedPrices).length ? parsedPrices : { ...(existing?.prices || {}) };
                    if (!Object.keys(parsedPrices).length && Number.isFinite(price) && price >= 0) prices['عادي'] = price;
                    if (!Object.keys(prices).length) throw new Error('سعر الصنف مطلوب');
                    const extras = Array.isArray(draft.extras)
                        ? draft.extras.map(extra => ({
                            name: String(extra?.name || '').trim().slice(0, 60),
                            price: Number(extra?.price) || 0
                        })).filter(extra => extra.name && Number.isFinite(extra.price) && extra.price >= 0)
                        : (existing?.extras || []);
                    const result = await app.store.saveProduct({
                        ...(draft.id ? { id: draft.id } : {}),
                        name: draft.name,
                        cat: draft.cat,
                        prices,
                        desc: draft.desc,
                        img: draft.img,
                        active: draft.active !== false,
                        station: draft.station || '',
                        hasSizes: draft.hasSizes !== undefined ? draft.hasSizes === true : Boolean(existing?.hasSizes),
                        extras
                    });
                    ok(draft.id ? 'تم تحديث الصنف على السيرفر' : 'تمت إضافة الصنف على السيرفر');
                    app.rerender();
                    return result?.product || result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(() => {
                const name = String(draft.name || '').trim();
                if (!name) throw new Error('اسم الصنف مطلوب');
                const price = Number(draft.price);
                const parsedPrices = draft.prices && typeof draft.prices === 'object' && !Array.isArray(draft.prices)
                    ? Object.fromEntries(Object.entries(draft.prices)
                        .map(([name, value]) => [String(name).trim().slice(0, 40), Number(value)])
                        .filter(([name, value]) => name && Number.isFinite(value) && value >= 0))
                    : {};
                if (!Object.keys(parsedPrices).length && (!Number.isFinite(price) || price < 0)) {
                    throw new Error('سعر الصنف غير صالح');
                }
                const category = String(draft.cat || '').trim();
                if (!category) throw new Error('التصنيف مطلوب');
                set(state => {
                    const products = [...(state.products || [])];
                    const index = draft.id ? products.findIndex(p => p.id === draft.id) : -1;
                    const existing = index >= 0 ? products[index] : null;
                    const extras = Array.isArray(draft.extras)
                        ? draft.extras.map(extra => ({
                            name: String(extra?.name || '').trim().slice(0, 60),
                            price: Number(extra?.price) || 0
                        })).filter(extra => extra.name && Number.isFinite(extra.price) && extra.price >= 0)
                        : (existing?.extras || []);
                    const product = {
                        ...(existing || {}),
                        id: existing?.id || newId('prod'),
                        name,
                        cat: category,
                        prices: Object.keys(parsedPrices).length
                            ? parsedPrices
                            : { ...(existing?.prices || {}), 'عادي': Math.round(price * 100) / 100 },
                        hasSizes: draft.hasSizes !== undefined ? draft.hasSizes === true : Boolean(existing?.hasSizes),
                        extras,
                        hasExtras: extras.length > 0,
                        desc: String(draft.desc || '').trim(),
                        img: String(draft.img || '').trim(),
                        popularity: Number(existing?.popularity) || 5,
                        active: draft.active !== false,
                        station: String(draft.station ?? existing?.station ?? '').slice(0, 30),
                        createdAt: existing?.createdAt || new Date().toISOString()
                    };
                    if (index >= 0) products[index] = product;
                    else products.push(product);
                    return { ...state, products };
                });
            }, draft.id ? 'تم تحديث الصنف' : 'تمت إضافة الصنف');
        },

        async toggleProduct(productId) {
            if (app.store.mode === 'service' && app.store.saveProduct) {
                try {
                    const product = (get().products || []).find(entry => entry.id === productId);
                    if (!product) throw new Error('الصنف غير موجود');
                    await app.store.saveProduct({
                        ...product,
                        id: productId,
                        active: product.active === false
                    });
                    ok('تم تحديث حالة الصنف على السيرفر');
                    app.rerender();
                    return true;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(() => {
                set(state => ({
                    ...state,
                    products: (state.products || []).map(p => p.id === productId ? { ...p, active: p.active !== false ? false : true } : p)
                }));
            }, 'تم تحديث حالة الصنف');
        },

        async deleteProduct(productId) {
            if (app.store.mode === 'service' && app.store.deleteProduct) {
                try {
                    const result = await app.store.deleteProduct(productId);
                    ok('تم حذف الصنف من السيرفر');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(() => {
                set(state => ({
                    ...state,
                    products: (state.products || []).filter(p => p.id !== productId),
                    recipes: (state.recipes || []).filter(r => r.productId !== productId)
                }));
            }, 'تم حذف الصنف');
        },

        async saveSettings(patch) {
            if (app.store.mode === 'service' && app.store.saveSettingsPatch) {
                try {
                    await app.store.saveSettingsPatch(patch);
                    ok('تم حفظ الإعدادات');
                    app.rerender();
                    return patch;
                } catch (err) {
                    console.error('[ops] settings save failed', err);
                    app.toast(err.message || 'تعذر حفظ الإعدادات على الخادم', 'danger');
                    return null;
                }
            }
            return perform(() => {
                set(state => ({ ...state, settings: { ...state.settings, ...patch } }));
            }, 'تم حفظ الإعدادات');
        },

        async saveTenantInfo(patch) {
            if (app.store.mode === 'service' && app.store.saveTenantProfile) {
                try {
                    await app.store.saveTenantProfile(patch);
                    ok('تم حفظ بيانات المطعم');
                    app.rerender();
                    return patch;
                } catch (err) {
                    console.error('[ops] tenant save failed', err);
                    app.toast(err.message || 'تعذر حفظ بيانات المطعم على الخادم', 'danger');
                    return null;
                }
            }
            return perform(() => {
                set(state => ({ ...state, tenant: { ...state.tenant, ...patch } }));
            }, 'تم حفظ بيانات المطعم');
        },

        async saveCustomer(draft = {}) {
            if (app.store.mode === 'service' && app.store.saveCustomer) {
                try {
                    const result = await app.store.saveCustomer(draft);
                    ok(draft.id ? 'تم تحديث العميل' : 'تمت إضافة العميل');
                    app.rerender();
                    return result?.customer || null;
                } catch (err) {
                    console.error('[ops] customer save failed', err);
                    app.toast(err.message || 'تعذر حفظ العميل', 'danger');
                    return null;
                }
            }
            return perform(() => {
                const cleanPhone = String(draft.phone || '').replace(/[^\d+]/g, '');
                const state = get();
                const existing = (draft.id && (state.customers || []).find(c => c.id === draft.id))
                    || (cleanPhone && (state.customers || []).find(c => c.phone === cleanPhone))
                    || null;
                if (!draft.name && !existing) throw new Error('اسم العميل مطلوب');
                const customer = {
                    ...(existing || {}),
                    id: existing?.id || newId('cust'),
                    name: String(draft.name || existing?.name || '').trim(),
                    phone: cleanPhone || existing?.phone || null,
                    email: String(draft.email || existing?.email || '').trim(),
                    birthday: draft.birthday || existing?.birthday || '',
                    notes: String(draft.notes || existing?.notes || '').slice(0, 500),
                    address: String(draft.address ?? existing?.address ?? '').slice(0, 240),
                    creditLimit: Math.max(0, Math.round(Number(draft.creditLimit ?? existing?.creditLimit) || 0)),
                    paymentTermsDays: Math.max(0, Math.min(365, Math.round(Number(draft.paymentTermsDays ?? existing?.paymentTermsDays ?? 30) || 0))),
                    creditBalance: Math.max(0, Math.round(Number(existing?.creditBalance) || 0)),
                    points: existing?.points || 0,
                    totalSpend: existing?.totalSpend || 0,
                    visits: existing?.visits || 0,
                    ordersCount: existing?.ordersCount || 0,
                    tier: existing?.tier || 'bronze',
                    active: true,
                    createdAt: existing?.createdAt || new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                };
                if (!customer.name) throw new Error('اسم العميل مطلوب');
                set(current => ({
                    ...current,
                    customers: [customer, ...(current.customers || []).filter(c => c.id !== customer.id)]
                }));
                return customer;
            }, draft.id ? 'تم تحديث العميل' : 'تمت إضافة العميل');
        },

        changePlan(planId) {
            return perform(() => {
                set(state => ({
                    ...state,
                    subscription: {
                        ...(state.subscription || {}),
                        planId,
                        status: planId === 'trial' ? 'trialing' : 'active',
                        changedAt: new Date().toISOString()
                    }
                }));
            }, `تم تفعيل خطة ${getPlan(planId).name}`);
        },

        saveMember(draft) {
            return perform(() => {
                set(state => {
                    if (draft.id) {
                        return { ...state, members: state.members.map(m => m.id === draft.id ? { ...m, ...draft } : m) };
                    }
                    return {
                        ...state,
                        members: [...state.members, {
                            id: newId('mem'), active: true, branchIds: [], ...draft
                        }]
                    };
                });
            }, 'تم حفظ عضو الفريق');
        },

        toggleMember(memberId) {
            return perform(() => {
                set(state => ({
                    ...state,
                    members: state.members.map(m => m.id === memberId ? { ...m, active: m.active === false } : m)
                }));
            }, 'تم تحديث حالة العضو');
        },

        // ---------------- الرواتب ----------------
        async previewPayroll({ month = null, branchId = null } = {}) {
            let monthKey;
            try {
                monthKey = normalizePayrollMonth(month || new Date().toISOString().slice(0, 7));
            } catch (err) { fail(err); return null; }
            if (app.store.mode === 'service' && app.store.payrollPreview) {
                try {
                    return await app.store.payrollPreview({ month: monthKey, branchId });
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            try {
                return previewPayroll(get(), { month: monthKey, branchId });
            } catch (err) {
                fail(err);
                return null;
            }
        },

        async runPayroll({ month = null, branchId = null, idempotencyKey = null } = {}) {
            let monthKey;
            try {
                monthKey = normalizePayrollMonth(month || new Date().toISOString().slice(0, 7));
            } catch (err) { fail(err); return null; }
            if (app.store.mode === 'service' && app.store.runPayroll) {
                try {
                    const result = await app.store.runPayroll({ month: monthKey, branchId, idempotencyKey });
                    ok(result?.duplicate ? 'كشف الرواتب مرحّل مسبقاً' : 'تم ترحيل كشف الرواتب');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = commitPayrollRun(get(), {
                        month: monthKey, branchId, by: app.user?.name || 'manager',
                        token: idempotencyKey
                    });
                    set(result.state);
                    return result;
                },
                'تم ترحيل كشف الرواتب'
            );
        },

        async payPayroll(runId, { paymentAccount = '1010', date = null, idempotencyKey = null } = {}) {
            if (app.store.mode === 'service' && app.store.payPayroll) {
                try {
                    const result = await app.store.payPayroll(runId, { paymentAccount, date, idempotencyKey });
                    ok(result?.duplicate ? 'صرف الرواتب مسجل مسبقاً' : 'تم صرف الرواتب');
                    app.rerender();
                    return result;
                } catch (err) {
                    fail(err);
                    return null;
                }
            }
            return perform(
                () => {
                    const result = payPayrollRun(get(), runId, {
                        paymentAccount, date, by: app.user?.name || 'manager', token: idempotencyKey
                    });
                    set(result.state);
                    return result;
                },
                'تم صرف الرواتب'
            );
        },

        // ---------------- سلف الموظفين ----------------
        async createStaffAdvance(payload = {}) {
            if (app.store.mode === 'service' && app.store.createStaffAdvance) {
                try {
                    const result = await app.store.createStaffAdvance(payload);
                    ok('تم إنشاء السلفة كمسودة');
                    app.rerender();
                    return result?.advance || result;
                } catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = createEmployeeAdvance(get(), { ...payload, by: app.user?.name || 'manager' });
                set(result.state);
                return result.advance;
            }, 'تم إنشاء السلفة كمسودة');
        },

        async updateStaffAdvance(advanceId, payload = {}) {
            if (app.store.mode === 'service' && app.store.updateStaffAdvance) {
                try {
                    const result = await app.store.updateStaffAdvance(advanceId, payload);
                    ok('تم تعديل السلفة');
                    app.rerender();
                    return result?.advance || result;
                } catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = updateEmployeeAdvance(get(), advanceId, { ...payload, by: app.user?.name || 'manager' });
                set(result.state);
                return result.advance;
            }, 'تم تعديل السلفة');
        },

        async approveStaffAdvance(advanceId) {
            if (app.store.mode === 'service' && app.store.approveStaffAdvance) {
                try {
                    const result = await app.store.approveStaffAdvance(advanceId);
                    ok('تم اعتماد السلفة');
                    app.rerender();
                    return result?.advance || result;
                } catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = approveEmployeeAdvance(get(), advanceId, { by: app.user?.name || 'manager' });
                set(result.state);
                return result.advance;
            }, 'تم اعتماد السلفة');
        },

        async payStaffAdvance(advanceId, { paymentAccount = '1000', date = null } = {}) {
            if (app.store.mode === 'service' && app.store.payStaffAdvance) {
                try {
                    const result = await app.store.payStaffAdvance(advanceId, { paymentAccount, date });
                    ok('تم صرف السلفة وترحيل القيد');
                    app.rerender();
                    return result?.advance || result;
                } catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = payEmployeeAdvance(get(), advanceId, {
                    paymentAccount, date, by: app.user?.name || 'cashier'
                });
                set(result.state);
                return result.advance;
            }, 'تم صرف السلفة وترحيل القيد');
        },

        async settleStaffAdvance(advanceId, { amount, method = 'cash', date = null, notes = '' } = {}) {
            if (app.store.mode === 'service' && app.store.settleStaffAdvance) {
                try {
                    const result = await app.store.settleStaffAdvance(advanceId, { amount, method, date, notes });
                    ok(method === 'payroll' ? 'سُجلت التسوية كطلب معلّق بانتظار كشف الرواتب' : 'تم تسجيل التسوية وترحيل القيد');
                    app.rerender();
                    return result?.settlement || result;
                } catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = settleEmployeeAdvance(get(), advanceId, {
                    amount, method, date, notes,
                    approvedBy: app.user?.name || 'manager',
                    by: app.user?.name || 'cashier'
                });
                set(result.state);
                return result.settlement;
            }, method === 'payroll' ? 'سُجلت التسوية كطلب معلّق بانتظار كشف الرواتب' : 'تم تسجيل التسوية وترحيل القيد');
        },

        async cancelStaffAdvance(advanceId, reason = '') {
            if (app.store.mode === 'service' && app.store.cancelStaffAdvance) {
                try {
                    const result = await app.store.cancelStaffAdvance(advanceId, { reason });
                    ok('تم إلغاء السلفة');
                    app.rerender();
                    return result?.advance || result;
                } catch (err) { fail(err); return null; }
            }
            return perform(() => {
                const result = cancelEmployeeAdvance(get(), advanceId, { by: app.user?.name || 'manager', reason });
                set(result.state);
                return result.advance;
            }, 'تم إلغاء السلفة');
        },

        // ---------------- الرسوم والتكاليف ----------------
        saveFee(draft = {}) {
            return perform(() => {
                const state = get();
                const existing = draft.id ? (state.fees || []).find(fee => fee.id === draft.id) : null;
                const fee = normalizeFee(draft, existing);
                if ((state.fees || []).some(item => item.code === fee.code && item.id !== fee.id)) {
                    throw new Error('كود الرسم مستخدم مسبقاً');
                }
                if (!(state.accounts || []).some(account => account.code === fee.account)) {
                    throw new Error('حساب الرسم غير موجود في دليل الحسابات');
                }
                if (fee.kind === 'cost' && !(state.accounts || []).some(account => account.code === fee.offsetAccount)) {
                    throw new Error('الحساب المقابل للتكلفة غير موجود');
                }
                const now = new Date().toISOString();
                const entry = { id: newId('log'), at: now, action: existing ? 'fees.update' : 'fees.create', entity: 'fee', entityId: fee.id, by: app.user?.name || 'manager', detail: `${fee.code} • ${fee.name}` };
                set(current => ({
                    ...current,
                    fees: existing
                        ? (current.fees || []).map(item => item.id === fee.id ? { ...fee, history: [...(item.history || []), entry], updatedAt: now } : item)
                        : [{ ...fee, history: [entry], createdAt: now }, ...(current.fees || [])],
                    auditLog: [entry, ...(current.auditLog || [])].slice(0, 800)
                }));
                return fee;
            }, draft.id ? 'تم تحديث الرسم' : 'تمت إضافة الرسم');
        },

        toggleFee(feeId) {
            return perform(() => {
                const fee = (get().fees || []).find(item => item.id === feeId);
                if (!fee) throw new Error('الرسم غير موجود');
                const entry = { id: newId('log'), at: new Date().toISOString(), action: 'fees.toggle', entity: 'fee', entityId: fee.id, by: app.user?.name || 'manager', detail: `${fee.code} • ${fee.active === false ? 'تفعيل' : 'إيقاف'}` };
                set(state => ({
                    ...state,
                    fees: (state.fees || []).map(item => item.id === feeId ? { ...item, active: item.active === false, updatedAt: entry.at, history: [...(item.history || []), entry] } : item),
                    auditLog: [entry, ...(state.auditLog || [])].slice(0, 800)
                }));
            }, 'تم تحديث حالة الرسم');
        },

        // ---------------- الذكاء الاصطناعي ----------------
        runInsights() {
            return buildInsights(get());
        },

        askAi(question) {
            return answerLocally(question, {
                ...get(),
                levels: get().levels,
                stockMoves: get().stockMoves
            });
        },

        // ---------------- البيانات ----------------

        exportData() {
            const json = app.store.exportJson ? app.store.exportJson() : JSON.stringify(get(), null, 2);
            const blob = new Blob([json], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `lamsa-ops-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(a.href);
            ok('تم تصدير نسخة كاملة من البيانات');
        },

        async importData(jsonText) {
            try {
                if (!app.store.previewImport) {
                    app.store.importJson(jsonText);
                    ok('تم استيراد بيانات JSON الأساسية');
                    app.rerender();
                    return;
                }
                const preview = await app.store.previewImport(jsonText);
                if (!preview?.ok) {
                    const details = (preview?.errors || []).slice(0, 3)
                        .map(error => `${error.path}: ${error.message}`).join(' • ');
                    throw new Error(`لم يُستورد شيء — ${details || 'ملف غير صالح'}`);
                }
                if (!preview.plan.additions && !preview.plan.updates) {
                    ok('لا تغييرات — كل السجلات مطابقة أو متجاهلة');
                    return;
                }
                const message = `معاينة الاستيراد:\nإضافات: ${preview.plan.additions}\nتحديثات: ${preview.plan.updates}\nبدون تغيير: ${preview.plan.unchanged}\nمتجاهل: ${(preview.skipped || []).length}\n\nسيتم إنشاء نسخة SQLite موثقة ثم التطبيق ذرّياً. هل تريد المتابعة؟`;
                const confirmed = typeof globalThis.confirm === 'function' ? globalThis.confirm(message) : false;
                if (!confirmed) return;
                const created = await app.store.backup();
                const backupName = created?.backup?.name;
                if (!backupName) throw new Error('تعذر إنشاء نسخة الأمان — لم يُستورد شيء');
                const verified = await app.store.verifyBackup(backupName);
                if (!verified?.ok) throw new Error('نسخة الأمان غير موثقة — لم يُستورد شيء');
                const result = await app.store.applyImport(jsonText, backupName);
                ok(`تم استيراد JSON بأمان • +${result.plan.additions} ~${result.plan.updates}`);
                app.rerender();
            } catch (err) {
                fail(err);
            }
        },

        // ---------------- نسخ SQLite الحقيقية ----------------

        async loadBackups() {
            try {
                const result = await app.store.backups();
                return [
                    ...(result?.backups || []),
                    ...(result?.encrypted || []).map(entry => ({ ...entry, encrypted: true }))
                ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
            } catch (err) {
                fail(err);
                return [];
            }
        },

        async createBackup({ encrypt = false } = {}) {
            try {
                const result = await app.store.backup({ encrypt: encrypt === true });
                const backup = result?.backup;
                ok(`تم إنشاء نسخة ${encrypt ? 'مشفرة ' : ''}موثّقة: ${backup?.name || ''} (${backup?.integrity || 'ok'})`);
                return backup || null;
            } catch (err) {
                fail(err);
                return null;
            }
        },

        async downloadBackup(name) {
            try {
                if (!app.store.downloadBackup) throw new Error('تنزيل النسخة يتطلب خدمة مطعم محلية');
                const blob = await app.store.downloadBackup(name);
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = name;
                document.body.appendChild(link);
                link.click();
                link.remove();
                URL.revokeObjectURL(url);
                ok('تم تنزيل النسخة الاحتياطية');
                return true;
            } catch (err) {
                fail(err);
                return false;
            }
        },

        async verifyBackup(name, encrypted = false) {
            try {
                const result = await app.store.verifyBackup(name, { encrypted: encrypted === true });
                ok(result?.ok ? `النسخة ${encrypted ? 'المشفرة ' : ''}سليمة • ${String(result.checksum || '').slice(0, 12)}` : 'النسخة غير صالحة');
                return result;
            } catch (err) {
                fail(err);
                return null;
            }
        },

        async restoreBackup(name, encrypted = false) {
            try {
                const result = await app.store.restoreBackup(name, { encrypted: encrypted === true });
                ok(`تمت الاستعادة من ${result?.restored || name} والتحقق من سلامتها${encrypted ? ' (نسخة مشفرة)' : ''}`);
                app.rerender();
                return result;
            } catch (err) {
                fail(err);
                return null;
            }
        },

        // ---------------- أدوات ----------------
        planInfo() {
            const state = get();
            const planId = state.subscription?.planId || 'pro';
            return {
                plan: getPlan(planId),
                branchLimit: checkLimit(planId, 'branches', state.branches.length),
                userLimit: checkLimit(planId, 'users', state.members.length),
                productLimit: checkLimit(planId, 'products', state.products.length)
            };
        },

        computeRecipe(productId) {
            const state = get();
            const recipe = state.recipes.find(r => r.productId === productId);
            if (!recipe) return null;
            return computeRecipeCost(recipe, state.items, state.levels, app.branchId === 'all' ? null : app.branchId);
        }
    };
}

// ---------------- بوابة الصلاحيات في الواجهة ----------------
// تحسين تجربة فقط: السيرفر (خدمة المطعم/Cloud Functions) يعيد التحقق دائماً
const ACTION_PERMISSIONS = {
    commitSale: 'sales.create',
    collectReceivable: 'sales.create',
    recordCustomerAdvance: 'sales.create',
    applyCustomerCredit: 'sales.create',
    refundSale: 'sales.refund',
    addItem: 'inventory.items.manage',
    quickReceive: 'inventory.receive',
    recordWaste: 'inventory.waste',
    stockCount: 'inventory.count',
    transferStock: 'inventory.transfer',
    updateItem: 'inventory.items.manage',
    createPO: 'purchasing.manage',
    sendPO: 'purchasing.manage',
    receivePO: 'purchasing.manage',
    addSupplier: 'purchasing.manage',
    saveRecipe: 'recipes.manage',
    applyPrice: 'menu.manage',
    addJournal: 'accounting.journal',
    saveFinanceAccount: 'finance.accounts.manage',
    toggleFinanceAccount: 'finance.accounts.manage',
    createFinanceTransfer: 'finance.transfers.create',
    approveFinanceTransfer: 'finance.transfers.approve',
    cancelFinanceTransfer: 'finance.transfers.approve',
    walletFee: 'finance.transfers.approve',
    walletMove: 'finance.transfers.create',
    saveReconciliation: 'finance.reconciliation.manage',
    reconciliationAction: 'finance.reconciliation.manage',
    ensureFinancePeriods: 'finance.periods.close',
    closeFinancePeriod: 'finance.periods.close',
    reopenFinancePeriod: 'finance.periods.reopen',
    saveCostCenter: 'finance.cost-centers.manage',
    toggleCostCenter: 'finance.cost-centers.manage',
    saveCostAllocation: 'finance.cost-centers.manage',
    paySupplier: 'accounting.journal',
    recordSupplierPrepayment: 'accounting.journal',
    applySupplierPrepayment: 'accounting.journal',
    settleVat: 'accounting.vat',
    openShift: 'shift.manage',
    closeShift: 'shift.manage',
    shiftCashMove: 'shift.manage',
    assignDelivery: 'delivery.assign',
    updateDeliveryStatus: 'delivery.status',
    settleDriverCash: 'driver.settle',
    payDriverCommission: 'driver.pay',
    saveDriver: 'delivery.assign',
    adjustPoints: 'loyalty.manage',
    saveCoupon: 'loyalty.manage',
    toggleCoupon: 'loyalty.manage',
    saveLoyaltySettings: 'loyalty.manage',
    saveBranch: 'branches.manage',
    saveGateway: 'settings.manage',
    createPaymentIntent: 'sales.create',
    setPaymentStatus: 'sales.create',
    addDomain: 'domains.manage',
    verifyDomain: 'domains.manage',
    removeDomain: 'domains.manage',
    saveSettings: 'settings.manage',
    saveTenantInfo: 'settings.manage',
    saveCustomer: 'customers.manage',
    changePlan: 'settings.manage',
    saveMember: 'staff.manage',
    toggleMember: 'staff.manage',
    previewPayroll: 'staff.payroll.view',
    runPayroll: 'staff.payroll.manage',
    payPayroll: 'staff.payroll.manage',
    createStaffAdvance: 'staff.advances.create',
    updateStaffAdvance: 'staff.advances.create',
    approveStaffAdvance: 'staff.advances.approve',
    payStaffAdvance: 'staff.advances.pay',
    settleStaffAdvance: 'staff.advances.settle',
    cancelStaffAdvance: 'staff.advances.cancel',
    saveFee: 'fees.manage',
    toggleFee: 'fees.manage',
    importData: 'settings.manage',
    exportData: 'reports.export',
    createBackup: 'settings.manage',
    restoreBackup: 'settings.manage',
    verifyBackup: 'settings.view',
    downloadBackup: 'settings.manage'
};

export function guardActions(actions, app) {
    const wrapped = {};
    for (const [name, fn] of Object.entries(actions)) {
        const permission = ACTION_PERMISSIONS[name];
        if (!permission || typeof fn !== 'function') {
            wrapped[name] = fn;
            continue;
        }
        wrapped[name] = (...args) => {
            if (!app.canWrite(permission)) {
                const reason = app.writable === false
                    ? 'الترخيص غير فعّال — العمليات الكتابية متوقفة'
                    : 'لا تملك صلاحية لهذه العملية';
                app.toast(reason, 'danger');
                return null;
            }
            return fn(...args);
        };
    }
    return wrapped;
}

export { PLAN_IDS, PLANS, pct };
