// ============================================================
//  Lamsa Ops — طبقة العمليات (Operations Orchestrator)
//  تربط نقطة البيع بالمخزون والوصفات والولاء والمحاسبة في عملية
//  واحدة قابلة للاختبار: بيع، أمر شراء، تالف، جرد، تحويل، وردية،
//  توصيل، وإقفال ضريبة. كل الدوال نقية (تعيد حالة جديدة).
// ============================================================
import { sum, pct } from '../core/money.js';
import { dayKey, addDays } from '../core/dates.js';
import { newId, sequenceRef } from '../core/id.js';
import { ACCOUNTS, DEFAULT_COA, mergeChartOfAccounts } from './coa.js';
import {
    createJournal, journalForSale, journalForPurchase, journalForWaste,
    journalForDriverCommission, journalForVatSettlement
} from './ledger.js';
import {
    priceCart, buildSale, validatePayments, shiftTotals, CHANNELS
} from './sales.js';
import { findLevel, newLevel, receive, issue, adjustToCount, transfer as transferLevel, createMove, roundQty } from './inventory.js';
import { computeRecipeCost, marginAnalysis } from './recipes.js';
import { DEFAULT_LOYALTY, normalizeLoyalty, validateCoupon, applyPurchaseToCustomer, maxRedeemable, pointsForDiscount, pointsValue, tierFor } from './loyalty.js';
import { quoteDelivery, driverCommission, assignDriver, canTransition } from './delivery.js';
import { DEFAULT_CURRENCY } from '../core/money.js';
import { appendKitchenTickets } from './kitchen.js';

export const DEFAULT_SETTINGS = {
    currency: DEFAULT_CURRENCY,
    vatRate: 17,
    taxMode: 'inclusive',
    serviceChargePct: 0,
    roundTo: 0,
    inventory: { leadTimeDays: 3, safetyDays: 2 },
    delivery: { perOrderFlat: 300, commissionPct: 10, tipGoesToDriver: true, minutesPerKm: 4 },
    loyalty: DEFAULT_LOYALTY,
    receipt: { header: '', footer: 'شكراً لزيارتكم', showVat: true },
    invoice: { title: 'فاتورة', header: '', footer: 'شكراً لزيارتكم', copies: 1, showLogo: true, showQr: false, autoPrint: false, showVat: true },
    shift: { requireOpen: true, autoOpen: false, openingFloat: 20000 },
    tableLongMinutes: 120,
    kitchenLateMinutes: 15,
    negativeStockAllowed: false
};

/**
 * رصيد المورد = المستحق من أوامر الشراء (الإجمالي − المسدد) − سدادات قيود المورد.
 * يُستخدم كمرجع عند غياب رصيد مخزّن، ويُحدَّث الرصيد المخزّن عند الاستلام والسداد.
 */
export function supplierBalance(state, supplierId) {
    const supplier = (state.suppliers || []).find(entry => entry.id === supplierId);
    // أوامر الشراء غير المستلمة (مسودة/مرسلة) ليست التزاماً بعد. الجزئي يُحتسب
    // من إجمالي استلاماته الفعلية، والمستلم القديم بلا receipts يُحتسب إجماليه.
    const owed = (state.purchaseOrders || [])
        .filter(po => po.supplierId === supplierId && po.status !== 'cancelled')
        .reduce((total, po) => {
            const receipts = Array.isArray(po.receipts) ? po.receipts : [];
            if (receipts.length) {
                return total + receipts.reduce((sumValue, entry) => sumValue
                    + Math.max(0, Math.round((Number(entry.total) || 0) - (Number(entry.paid) || 0))), 0);
            }
            if (!['received', 'partially_received'].includes(po.status)) return total;
            return total + Math.max(0, Math.round((Number(po.total) || 0) - (Number(po.paid) || 0)));
        }, 0);
    // صافي أثر قيود المورد على الذمم الدائنة: مدين السداد يخفّض، دائن التسوية يرفع.
    const settled = (state.journals || [])
        .filter(journal => journal.refType === 'supplier' && journal.refId === supplierId
            && journal.status !== 'void' && journal.status !== 'draft')
        .reduce((total, journal) => total + (journal.lines || [])
            .filter(line => line.account === ACCOUNTS.PAYABLE)
            .reduce((sumValue, line) => sumValue + (Number(line.debit) || 0) - (Number(line.credit) || 0), 0), 0);
    const movements = owed - settled;
    const stored = supplier?.balance;
    const hasStored = stored !== undefined && stored !== null && stored !== '' && Number.isFinite(Number(stored));
    // الرصيد المخزّن تراكمي (افتتاحي + حركات). نستعيد منه الرصيد الافتتاحي كي لا يضيع
    // عند أول استلام أو سداد، مع دعم openingBalance الصريح للموردين الجدد.
    const explicitOpening = supplier?.openingBalance;
    const opening = explicitOpening !== undefined && explicitOpening !== null && explicitOpening !== ''
        && Number.isFinite(Number(explicitOpening))
        ? Math.max(0, Math.round(Number(explicitOpening)))
        : hasStored ? Math.max(0, Math.round(Number(stored) - movements)) : 0;
    return Math.max(0, opening + movements);
}

/**
 * ملخص ائتمان العميل من نفس مصدر الذمم: الفواتير غير المسددة ناقص الرصيد الدائن.
 * الحد صفر يعني «غير محدود» للحفاظ على توافق العملاء القدامى.
 */
export function customerCreditSummary(state, customerId, { now = new Date() } = {}) {
    const customer = (state.customers || []).find(entry => entry.id === customerId) || null;
    const limit = Math.max(0, Math.round(Number(customer?.creditLimit) || 0));
    const creditBalance = Math.max(0, Math.round(Number(customer?.creditBalance) || 0));
    const dueSales = (state.sales || []).filter(sale => sale.customerId === customerId
        && sale.status !== 'void' && Number(sale.due) > 0);
    const outstanding = dueSales.reduce((total, sale) => total + Math.max(0, Math.round(Number(sale.due) || 0)), 0);
    let overdue = 0;
    for (const sale of dueSales) {
        if (!sale.dueDate) {
            const age = Math.floor((new Date(now) - new Date(sale.createdAt || now)) / 86400000);
            if (age > 30) overdue += Math.max(0, Math.round(Number(sale.due) || 0));
            continue;
        }
        const lateDays = Math.floor((new Date(now) - new Date(`${sale.dueDate}T23:59:59`)) / 86400000);
        if (lateDays > 0) overdue += Math.max(0, Math.round(Number(sale.due) || 0));
    }
    const exposure = Math.max(0, outstanding - creditBalance);
    return {
        customerId: customer?.id || customerId,
        limit,
        limited: limit > 0,
        outstanding,
        overdue,
        creditBalance,
        exposure,
        available: limit > 0 ? Math.max(0, limit - exposure) : null,
        overLimit: limit > 0 && exposure > limit
    };
}

/** سدادات المورد المسجلة كقيود مرتبطة به (مرجع supplier/refId). */
/** دفعة مقدمة لمورد: أصل (1150) لا تخفيض ذمة قبل وجود فاتورة/استلام. */
export function recordSupplierPrepayment(state, {
    supplierId, amount = 0, paymentAccount = ACCOUNTS.CASH, date = null, memo = '',
    branchId = null, by = 'manager', token = null, fingerprint = null
} = {}) {
    const next = cloneState(state);
    const supplier = (next.suppliers || []).find(entry => entry.id === supplierId);
    if (!supplier) throw new Error('المورد غير موجود');
    const ledger = Array.isArray(supplier.prepaidLedger) ? supplier.prepaidLedger : [];
    if (token) {
        const existing = ledger.find(entry => entry.token === token);
        if (existing) {
            if (fingerprint && existing.fingerprint && existing.fingerprint !== fingerprint) {
                throw new Error('مفتاح الدفعة المقدمة مرتبط بطلب مختلف');
            }
            return { state, supplier, journal: (next.journals || []).find(entry => entry.id === existing.journalId) || null, entry: existing, duplicate: true };
        }
    }
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value || value > 100_000_000) throw new Error('قيمة الدفعة المقدمة غير صالحة');
    if (![ACCOUNTS.CASH, ACCOUNTS.BANK, ACCOUNTS.WALLET].includes(paymentAccount)) {
        throw new Error('حساب الدفع غير مدعوم');
    }
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ الدفعة غير صالح');
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${day}T12:00:00.000Z`),
        memo: String(memo || `دفعة مقدمة لمورد — ${supplier.name}`).slice(0, 240),
        lines: [
            { account: ACCOUNTS.SUPPLIER_ADVANCES, debit: value, credit: 0, memo: 'دفعة مقدمة لمورد' },
            { account: paymentAccount, debit: 0, credit: value, memo: 'دفع دفعة مقدمة' }
        ],
        refType: 'supplier_advance', refId: supplier.id, branchId: branchId || null, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
    next.journals.push(journal);
    const before = Math.max(0, Math.round(Number(supplier.prepaidBalance) || 0));
    const entry = {
        id: newId('supadv'), token, fingerprint, type: 'advance', amount: value,
        balance: before + value, journalId: journal.id,
        at: new Date(`${day}T12:00:00.000Z`).toISOString(), date: day, memo: journal.memo, by
    };
    supplier.prepaidBalance = before + value;
    supplier.prepaidLedger = [...ledger, entry];
    audit(next, { action: 'supplier.prepay', entity: 'supplier', entityId: supplier.id, by, detail: `${(value / 100).toFixed(2)} • رصيد ${(supplier.prepaidBalance / 100).toFixed(2)}` });
    return { state: next, supplier, journal, entry, duplicate: false };
}

/** خصم دفعة مقدمة من مستحقات المورد: 2000 مدين مقابل 1150 دائن. */
export function applySupplierPrepayment(state, {
    supplierId, amount = 0, date = null, memo = '', branchId = null, by = 'manager',
    token = null, fingerprint = null
} = {}) {
    const next = cloneState(state);
    const supplier = (next.suppliers || []).find(entry => entry.id === supplierId);
    if (!supplier) throw new Error('المورد غير موجود');
    const ledger = Array.isArray(supplier.prepaidLedger) ? supplier.prepaidLedger : [];
    if (token) {
        const existing = ledger.find(entry => entry.token === token);
        if (existing) {
            if (fingerprint && existing.fingerprint && existing.fingerprint !== fingerprint) {
                throw new Error('مفتاح خصم الدفعة مرتبط بطلب مختلف');
            }
            return { state, supplier, journal: (next.journals || []).find(entry => entry.id === existing.journalId) || null, entry: existing, duplicate: true };
        }
    }
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value) throw new Error('قيمة الخصم غير صالحة');
    const balance = Math.max(0, Math.round(Number(supplier.prepaidBalance) || 0));
    if (value > balance) throw new Error('رصيد الدفعات المقدمة غير كافٍ');
    const payable = supplierBalance(next, supplierId);
    if (value > payable) throw new Error('قيمة الخصم تتجاوز مستحقات المورد');
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ الخصم غير صالح');
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${day}T12:00:00.000Z`),
        memo: String(memo || `خصم دفعة مقدمة — ${supplier.name}`).slice(0, 240),
        lines: [
            { account: ACCOUNTS.PAYABLE, debit: value, credit: 0, memo: 'تخفيض ذمم المورد' },
            { account: ACCOUNTS.SUPPLIER_ADVANCES, debit: 0, credit: value, memo: 'استهلاك دفعة مقدمة' }
        ],
        refType: 'supplier', refId: supplier.id, branchId: branchId || null, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
    next.journals.push(journal);
    const entry = {
        id: newId('supadv'), token, fingerprint, type: 'apply', amount: value,
        balance: balance - value, journalId: journal.id,
        at: new Date(`${day}T12:00:00.000Z`).toISOString(), date: day, memo: journal.memo, by
    };
    supplier.prepaidBalance = balance - value;
    supplier.prepaidLedger = [...ledger, entry];
    // الرصيد المخزّن هو ما تقرأه الشاشات؛ يجب أن ينخفض مع قيد الخصم.
    supplier.balance = Math.max(0, payable - value);
    audit(next, { action: 'supplier.prepay_apply', entity: 'supplier', entityId: supplier.id, by, detail: `${(value / 100).toFixed(2)}` });
    return { state: next, supplier, journal, entry, duplicate: false };
}

/**
 * أعمار مستحقات المورد بتخصيص السدادات على الأقدم أولاً (FIFO).
 * المصدر هو استلامات أوامر الشراء والرصيد الافتتاحي، لا جدول موازٍ.
 */
export function supplierDueRows(state, supplierId, { now = new Date() } = {}) {
    const supplier = (state.suppliers || []).find(entry => entry.id === supplierId) || null;
    const terms = Math.max(0, Math.min(365, Math.round(Number(supplier?.paymentTermsDays ?? 30) || 0)));
    const rows = [];
    const opening = Math.max(0, Math.round(Number(supplier?.openingBalance) || 0));
    if (opening > 0) {
        rows.push({ type: 'opening', ref: 'رصيد افتتاحي', at: null, dueDate: null, total: opening, paid: 0, due: opening });
    }
    for (const po of state.purchaseOrders || []) {
        if (!po || po.supplierId !== supplierId || po.status === 'cancelled') continue;
        const receipts = Array.isArray(po.receipts) ? po.receipts : [];
        if (receipts.length) {
            for (const receipt of receipts) {
                const total = Math.max(0, Math.round(Number(receipt.total) || 0));
                const paid = Math.max(0, Math.round(Number(receipt.paid) || 0));
                if (total - paid <= 0) continue;
                const at = receipt.at || po.receivedAt || po.createdAt;
                rows.push({
                    type: 'receipt', ref: po.number || po.id, poId: po.id, invoiceNo: receipt.invoiceNo || po.invoiceNo || '',
                    at, dueDate: receipt.dueDate || addDays(at, terms).toISOString().slice(0, 10),
                    total, paid, due: total - paid
                });
            }
            continue;
        }
        if (!['received', 'partially_received'].includes(po.status)) continue;
        const total = Math.max(0, Math.round(Number(po.total) || 0));
        const paid = Math.max(0, Math.round(Number(po.paid) || 0));
        if (total - paid <= 0) continue;
        const at = po.receivedAt || po.createdAt;
        rows.push({
            type: 'receipt', ref: po.number || po.id, poId: po.id, invoiceNo: po.invoiceNo || '',
            at, dueDate: po.dueDate || addDays(at, terms).toISOString().slice(0, 10),
            total, paid, due: total - paid
        });
    }
    rows.sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0));
    let remainingPayment = supplierPayments(state, supplierId)
        .reduce((total, entry) => total + Math.max(0, Number(entry.amount) || 0), 0);
    for (const row of rows) {
        const applied = Math.min(row.due, remainingPayment);
        row.paidAllocated = applied;
        remainingPayment -= applied;
        row.due = Math.max(0, row.due - applied);
    }
    const overdueRows = [];
    const aging = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
    for (const row of rows) {
        if (row.due <= 0) continue;
        const lateDays = row.dueDate
            ? Math.max(0, Math.floor((new Date(now) - new Date(`${row.dueDate}T23:59:59`)) / 86400000))
            : 0;
        row.overdueDays = lateDays;
        row.isOverdue = Boolean(row.dueDate && lateDays > 0);
        row.bucket = lateDays <= 30 ? 'd0_30' : lateDays <= 60 ? 'd31_60' : lateDays <= 90 ? 'd61_90' : 'd90_plus';
        aging[row.bucket] += row.due;
        if (row.isOverdue) overdueRows.push(row);
    }
    const outstanding = rows.reduce((total, row) => total + row.due, 0);
    const overdue = overdueRows.reduce((total, row) => total + row.due, 0);
    return {
        rows: rows.filter(row => row.due > 0),
        aging,
        terms,
        totals: {
            outstanding,
            overdue,
            current: Math.max(0, outstanding - overdue),
            unapplied: Math.max(0, Math.round(remainingPayment))
        }
    };
}

export function supplierPayments(state, supplierId) {
    return (state.journals || [])
        .filter(journal => journal.refType === 'supplier' && journal.refId === supplierId
            && journal.status !== 'void' && journal.status !== 'draft')
        .map(journal => {
            const payable = (journal.lines || []).filter(line => line.account === ACCOUNTS.PAYABLE);
            const amount = payable.reduce((total, line) => total + (Number(line.debit) || 0) - (Number(line.credit) || 0), 0);
            return {
                journalId: journal.id,
                at: journal.date,
                memo: journal.memo || '',
                amount: Math.max(0, Math.round(amount))
            };
        })
        .filter(entry => entry.amount > 0);
}

export function createEmptyState(tenant = {}) {
    return {
        tenant: {
            slug: tenant.slug || 'restaurant',
            name: tenant.name || 'مطعم',
            currency: tenant.currency || 'ILS',
            plan: tenant.plan || 'trial',
            ...tenant
        },
        settings: { ...DEFAULT_SETTINGS, ...(tenant.settings || {}) },
        branches: [],
        members: [],
        categories: [],
        products: [],
        items: [],
        levels: [],
        stockMoves: [],
        suppliers: [],
        zones: [],
        expenses: [],
        purchaseOrders: [],
        recipes: [],
        fees: [],
        employeeAdvances: [],
        payrollRuns: [],
        financialAccounts: [],
        financialTransfers: [],
        reconciliations: [],
        financialPeriods: [],
        costCenters: [],
        costAllocations: [],
        accounts: mergeChartOfAccounts(DEFAULT_COA),
        journals: [],
        sales: [],
        payments: [],
        refunds: [],
        customers: [],
        coupons: [],
        drivers: [],
        deliveries: [],
        sessions: [],
        diningZones: [],
        diningTables: [],
        tableSessions: [],
        reservations: [],
        kitchenTickets: [],
        domains: [],
        auditLog: [],
        counters: { sales: 0, purchase: 0, journal: 0, delivery: 0, advance: 0, settlement: 0, transfer: 0, session: 0, reservation: 0, ticket: 0 },
        meta: { version: 1, createdAt: new Date().toISOString() }
    };
}

// ---------------- أدوات مساعدة ----------------

function cloneState(state) {
    return {
        ...state,
        branches: [...(state.branches || [])],
        products: [...(state.products || [])],
        items: [...(state.items || [])],
        levels: (state.levels || []).map(l => ({ ...l })),
        stockMoves: [...(state.stockMoves || [])],
        recipes: (state.recipes || []).map(r => ({ ...r, lines: [...(r.lines || [])] })),
        journals: [...(state.journals || [])],
        sales: [...(state.sales || [])],
        payments: [...(state.payments || [])],
        customers: (state.customers || []).map(c => ({ ...c })),
        suppliers: (state.suppliers || []).map(supplier => ({ ...supplier })),
        fees: (state.fees || []).map(fee => ({ ...fee })),
        employeeAdvances: (state.employeeAdvances || []).map(advance => ({
            ...advance,
            settlements: (advance.settlements || []).map(entry => ({ ...entry })),
            history: (advance.history || []).map(entry => ({ ...entry }))
        })),
        financialAccounts: (state.financialAccounts || []).map(account => ({ ...account, history: (account.history || []).map(entry => ({ ...entry })) })),
        financialTransfers: (state.financialTransfers || []).map(transfer => ({ ...transfer, history: (transfer.history || []).map(entry => ({ ...entry })) })),
        reconciliations: (state.reconciliations || []).map(record => ({ ...record, rows: (record.rows || []).map(row => ({ ...row })), internals: (record.internals || []).map(row => ({ ...row })), variances: (record.variances || []).map(row => ({ ...row })) })),
        financialPeriods: (state.financialPeriods || []).map(period => ({ ...period, history: (period.history || []).map(entry => ({ ...entry })) })),
        costCenters: (state.costCenters || []).map(center => ({ ...center })),
        costAllocations: (state.costAllocations || []).map(allocation => ({ ...allocation, targets: (allocation.targets || []).map(target => ({ ...target })) })),
        couponUses: { ...(state.couponUses || {}) },
        coupons: [...(state.coupons || [])],
        deliveries: [...(state.deliveries || [])],
        sessions: (state.sessions || []).map(session => ({ ...session })),
        diningZones: (state.diningZones || []).map(zone => ({ ...zone })),
        diningTables: (state.diningTables || []).map(table => ({ ...table })),
        tableSessions: (state.tableSessions || []).map(session => ({
            ...session,
            lines: (session.lines || []).map(line => ({ ...line })),
            kitchenTicketIds: [...(session.kitchenTicketIds || [])],
            history: (session.history || []).map(entry => ({ ...entry }))
        })),
        reservations: (state.reservations || []).map(reservation => ({ ...reservation, history: (reservation.history || []).map(entry => ({ ...entry })) })),
        kitchenTickets: (state.kitchenTickets || []).map(ticket => ({
            ...ticket,
            items: (ticket.items || []).map(item => ({ ...item })),
            history: (ticket.history || []).map(entry => ({ ...entry }))
        })),
        kitchenPrinters: (state.kitchenPrinters || []).map(printer => ({ ...printer })),
        drivers: [...(state.drivers || [])],
        purchaseOrders: (state.purchaseOrders || []).map(order => {
            const copy = {
                ...order,
                lines: (order.lines || []).map(line => ({ ...line }))
            };
            // لا نضيف receipts فارغة لأمر قديم بلا استلامات: الإضافة كانت تجعل
            // diffState يعتبر الأمر القديم معدّلاً فيرفضه append-only.
            if (Array.isArray(order.receipts)) {
                copy.receipts = order.receipts.map(receipt => ({
                    ...receipt,
                    lines: (receipt.lines || []).map(line => ({ ...line }))
                }));
            }
            return copy;
        }),
        domains: [...(state.domains || [])],
        auditLog: [...(state.auditLog || [])],
        counters: { ...(state.counters || {}) }
    };
}

function audit(next, { action, entity, entityId, by = 'system', detail = '' }) {
    if (by === 'seed') return; // لا نملأ سجل التدقيق ببيانات تجريبية
    next.auditLog.unshift({
        id: newId('log'),
        at: new Date().toISOString(),
        action,
        entity,
        entityId: entityId || null,
        by,
        detail
    });
    if (next.auditLog.length > 800) next.auditLog.length = 800;
}

export function getLevel(state, branchId, itemId) {
    return findLevel(state.levels, branchId, itemId);
}

function upsertLevel(next, level) {
    const idx = next.levels.findIndex(l => l.branchId === level.branchId && l.itemId === level.itemId);
    if (idx >= 0) next.levels[idx] = level;
    else next.levels.push(level);
}

export function settingsOf(state) {
    return { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
}

export function recipeFor(state, productId) {
    return (state.recipes || []).find(r => r.productId === productId) || null;
}

/** تكلفة مادة الصنف (بدون عمالة/مصاريف) للفرع */
export function materialCostFor(state, productId, branchId) {
    const recipe = recipeFor(state, productId);
    if (!recipe) {
        const product = (state.products || []).find(p => p.id === productId);
        return Number(product?.cost) || 0;
    }
    const cost = computeRecipeCost(recipe, state.items, state.levels, branchId);
    return cost.materialPerPortion;
}

/** تسعير سلة مع كوبون ونقاط ولاء */
export function priceDraft(state, draft, { branchId = null } = {}) {
    const settings = settingsOf(state);
    const lines = draft.lines || [];
    const grossSubtotal = sum(lines.map(l => {
        const base = l.priceOverride != null ? l.priceOverride : l.unitPrice;
        return (base + sum((l.modifiers || []).map(m => m.price))) * l.qty;
    }));
    const warnings = [];

    // ---------- كوبون ----------
    let couponDiscount = 0;
    let coupon = null;
    if (draft.couponCode) {
        coupon = (state.coupons || []).find(c => c.code === draft.couponCode && c.active !== false) || null;
        const customer = draft.customerId ? (state.customers || []).find(c => c.id === draft.customerId) : null;
        const result = validateCoupon(coupon, {
            subtotal: grossSubtotal,
            branchId,
            channel: draft.channel,
            customer,
            lines: lines.map(l => ({ ...l, total: (l.priceOverride ?? l.unitPrice) * l.qty })),
            deliveryFee: draft.deliveryFee,
            hasOtherDiscounts: (draft.orderDiscountMinor || 0) > 0 || (draft.orderDiscountPct || 0) > 0,
            now: new Date()
        });
        if (result.valid) couponDiscount = result.discount;
        else warnings.push(result.reason);
    }

    // ---------- نقاط الولاء ----------
    let loyaltyValue = 0;
    let redeemedPoints = 0;
    if (draft.customerId && draft.redeemPoints > 0) {
        const customer = (state.customers || []).find(c => c.id === draft.customerId);
        const loyalty = normalizeLoyalty(settings.loyalty);
        const max = maxRedeemable({ customerPoints: customer?.points || 0, netSubtotal: grossSubtotal - couponDiscount, settings: loyalty });
        const requestedPoints = Math.min(Number(draft.redeemPoints) || 0, max.maxPoints);
        if (requestedPoints < Number(draft.redeemPoints || 0)) warnings.push(`الحد الأقصى للاستبدال ${max.maxPoints} نقطة`);
        redeemedPoints = requestedPoints;
        loyaltyValue = Math.min(pointsValue(requestedPoints, loyalty), max.maxValue);
    }

    const totals = priceCart({
        lines: lines.map(l => ({
            ...l,
            cost: materialCostFor(state, l.productId, branchId)
        })),
        orderDiscountPct: draft.orderDiscountPct || 0,
        orderDiscountMinor: draft.orderDiscountMinor || 0,
        couponDiscountMinor: couponDiscount,
        loyaltyRedeemedMinor: loyaltyValue,
        serviceChargePct: draft.serviceChargePct ?? settings.serviceChargePct,
        deliveryFee: draft.deliveryFee || 0,
        tip: draft.tip || 0
    }, {
        taxRate: settings.vatRate,
        taxMode: settings.taxMode,
        roundTo: settings.roundTo,
        taxDelivery: false,
        taxService: true,
        fees: state.fees || [],
        feeContext: {
            branchId,
            channel: draft.channel,
            at: new Date(),
            waivedCodes: draft.waivedFeeCodes || [],
            selectedCodes: draft.selectedFeeCodes || []
        }
    });

    return { totals, coupon, couponDiscount, loyaltyValue, redeemedPoints, warnings };
}

function ensureCustomer(state, next, { customerId, phone, name }) {
    if (customerId) {
        const existing = next.customers.find(c => c.id === customerId);
        if (existing) return existing;
    }
    const cleanPhone = String(phone || '').replace(/[^\d+]/g, '');
    if (cleanPhone) {
        const byPhone = next.customers.find(c => c.phone === cleanPhone);
        if (byPhone) return byPhone;
    }
    // لا ننشئ ملف ولاء إلا برقم هاتف — الأسماء العابرة لا تُلوّث قاعدة العملاء
    if (!cleanPhone) return null;
    const customer = {
        id: newId('cust'),
        name: name || 'عميل',
        phone: cleanPhone || null,
        points: 0,
        totalSpend: 0,
        visits: 0,
        ordersCount: 0,
        totalSaved: 0,
        tier: 'bronze',
        createdAt: new Date().toISOString(),
        lastVisitAt: new Date().toISOString(),
        source: 'pos',
        notes: '',
        couponUses: {}
    };
    next.customers.push(customer);
    return customer;
}

/**
 * تنفيذ بيع كامل.
 * draft: { lines, channel, branchId, customerId?, customerPhone?, customerName?,
 *          payments[], couponCode?, redeemPoints?, orderDiscountPct/Minor,
 *          deliveryFee?, tip?, driverId?, table?, notes?, sessionId? }
 */
export function commitSale(state, draft, { by = 'cashier', now = new Date() } = {}) {
    const next = cloneState(state);
    const settings = settingsOf(next);
    const branchId = draft.branchId || next.branches[0]?.id || 'main';
    if (!(draft.lines || []).length) throw new Error('السلة فارغة');
    if (draft.tableId) {
        const table = (next.diningTables || []).find(entry => entry.id === draft.tableId);
        if (!table || table.branchId !== branchId || table.active === false) {
            throw new Error('الطاولة غير معروفة أو لا تتبع هذا الفرع');
        }
        // لا نسمح ببيع POS منفصل على طاولة لها جلسة مفتوحة؛ التسوية تمر عبر
        // tableSessionId من شاشة النادل حتى لا تتكرر الفاتورة أو يضيع الطلب.
        const openSession = (next.tableSessions || []).find(session => session.tableId === table.id
            && ['open', 'billing'].includes(session.status));
        if (openSession && draft.tableSessionId !== openSession.id) {
            throw new Error('الطاولة عليها جلسة مفتوحة — سوِّ الفاتورة من شاشة النادل');
        }
    }

    const pricing = priceDraft(next, draft, { branchId });
    const { totals } = pricing;
    const warnings = [...pricing.warnings];

    const customer = ensureCustomer(next, next, {
        customerId: draft.customerId,
        phone: draft.customerPhone,
        name: draft.customerName
    });

    // البيع الآجل بلا دفعات لا يُحوَّل تلقائياً إلى نقد — وإلا صار مدفوعاً زوراً
    let payments = draft.payments && draft.payments.length
        ? draft.payments
        : (draft.allowCredit ? [] : [{ method: draft.paymentMethod || 'cash', amount: totals.total }]);
    const beforeCredit = validatePayments(payments, totals.total);
    // أي متبقٍ في فاتورة آجلة يُسجَّل كسطر «آجل» واحد، حتى يُقيَّد في الذمم
    // المدينة بدل أن يختفي أو يُقيَّد نقداً. الفواتير غير المسموح لها بالآجل
    // تُرفَض لاحقاً في الواجهة/السيرفر إذا بقي متبقٍ.
    if (draft.allowCredit && beforeCredit.due > 0) {
        payments = [
            ...payments.filter(p => p.method !== 'credit'),
            { method: 'credit', amount: beforeCredit.due }
        ];
    }
    const pay = validatePayments(payments, totals.total);
    if (pay.due > 0 && !draft.allowCredit) warnings.push(`المتبقي ${(pay.due / 100).toFixed(2)} غير مدفوع`);

    // حد الائتمان يُفحص قبل أي كتابة، من نفس ذمم العميل. الصفر = بلا حد.
    if (pay.due > 0 && customer) {
        const credit = customerCreditSummary(next, customer.id, { now });
        if (credit.limited && credit.exposure + pay.due > credit.limit) {
            const available = Math.max(0, credit.limit - credit.exposure);
            throw new Error(`تجاوز حد الائتمان — المتاح ${(available / 100).toFixed(2)} والمطلوب ${(pay.due / 100).toFixed(2)}`);
        }
    }
    // تاريخ الاستحقاق يُحسب من شروط العميل، ويُحفظ على الفاتورة للتقادم والتنبيهات.
    const termsDays = Math.max(0, Math.min(365, Math.round(Number(
        customer?.paymentTermsDays ?? draft.paymentTermsDays ?? 30
    ) || 0)));
    const dueDate = pay.due > 0 ? addDays(now, termsDays).toISOString().slice(0, 10) : null;
    // الحالة المخزّنة لا تستخدم 'partial' (حالة تحليلية داخل validatePayments)؛
    // أي متبقٍ يظهر 'open' ليتوافق مع شاشات المبيعات والآجل.
    const status = pay.due === 0 ? 'paid' : 'open';

    next.counters.sales = (next.counters.sales || 0) + 1;
    const sale = buildSale({
        totals,
        meta: {
            number: sequenceRef('INV', next.counters.sales, new Date(now).getFullYear()),
            branchId,
            sessionId: draft.sessionId || null,
            channel: draft.channel || 'dine_in',
            table: draft.table || null,
            tableId: draft.tableId || null,
            guestCount: draft.guestCount || null,
            reservationId: draft.reservationId || null,
            tableSessionId: draft.tableSessionId || null,
            customerId: customer?.id || null,
            customerName: customer?.name || draft.customerName || null,
            customerPhone: customer?.phone || null,
            payments: pay.payments,
            paid: pay.paid,
            change: pay.change,
            due: pay.due,
            dueDate,
            paymentTermsDays: termsDays,
            status,
            couponCode: pricing.coupon?.code || null,
            loyaltyRedeemedPoints: pricing.redeemedPoints,
            driverId: draft.driverId || null,
            deliveryZone: draft.deliveryZone || null,
            cashier: by,
            notes: draft.notes || '',
            id: draft.saleId || newId('sale')
        }
    });

    // ---------- استهلاك المخزون حسب الوصفة ----------
    const cashAccount = draft.channel === 'delivery' && (draft.payments || []).some(p => p.method === 'cash');
    let actualCost = 0;
    for (const line of totals.lines) {
        const recipe = recipeFor(next, line.productId);
        if (!recipe) {
            warnings.push(`لا توجد وصفة لـ ${line.name} — لم يُخصم مخزون`);
            continue;
        }
        const recipeCost = computeRecipeCost(recipe, next.items, next.levels, branchId);
        // التغليف جزء من التكلفة الفعلية ويجب أن يُخصم من المخزون أيضاً
        const consumption = [...(recipe.lines || [])];
        if (recipe.packagingItemId && (Number(recipe.packagingQty) || 0) > 0 && line.qty > 0) {
            const packQty = (Number(recipe.packagingQty) || 0) / (Number(recipe.yieldQty) || 1);
            consumption.push({ itemId: recipe.packagingItemId, qty: packQty, wastePct: 0 });
        }
        for (const rl of consumption) {
            const qtyPerPortion = (Number(rl.qty) || 0) * (1 + (Number(rl.wastePct) || 0) / 100);
            const qty = roundQty(qtyPerPortion * line.qty);
            if (qty <= 0) continue;
            const level = getLevel(next, branchId, rl.itemId) || newLevel(branchId, rl.itemId, 0, next.items.find(i => i.id === rl.itemId)?.unitCost || 0);
            const result = issue(level, { qty, allowNegative: !!settings.negativeStockAllowed, at: now });
            upsertLevel(next, result.level);
            actualCost += result.value;
            next.stockMoves.push(createMove({
                itemId: rl.itemId,
                branchId,
                type: 'sale',
                qty: -qty,
                unitCost: result.unitCost,
                value: -result.value,
                refType: 'sale',
                refId: sale.id,
                note: `${sale.number} — ${line.name}`,
                by,
                at: now,
                balanceAfter: result.level.qty
            }));
            if (result.shortage > 0) warnings.push(`نقص مخزون: ${next.items.find(i => i.id === rl.itemId)?.name || rl.itemId} (-${result.shortage})`);
        }
    }
    // نستخدم التكلفة الفعلية للصرف إن توفرت، وإلا تقدير الوصفة
    sale.costTotal = actualCost > 0 ? actualCost : totals.costTotal;

    // ---------- قيد البيع ----------
    let journalLines = journalForSale(sale, { accounts: next.accounts, vatRate: settings.vatRate });
    if (cashAccount) {
        journalLines = journalLines.map(l => l.account === ACCOUNTS.CASH ? { ...l, account: ACCOUNTS.DRIVER_CASH } : l);
    }
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: now,
        memo: `فاتورة ${sale.number} — ${CHANNELS[sale.channel] || sale.channel}`,
        lines: journalLines,
        refType: 'sale',
        refId: sale.id,
        branchId,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
    next.journals.push(journal);
    sale.journalId = journal.id;

    // ---------- الولاء ----------
    if (customer) {
        const loyalty = normalizeLoyalty(settings.loyalty);
        const result = applyPurchaseToCustomer(customer, { sale, settings: loyalty });
        Object.assign(customer, result.customer);
        sale.loyaltyEarned = result.earned;
        sale.loyaltyBirthdayBonus = result.birthdayBonus || 0;
        sale.customerId = customer.id;
    }

    // ---------- الكوبون ----------
    if (pricing.coupon) {
        const idx = next.coupons.findIndex(c => c.code === pricing.coupon.code);
        if (idx >= 0) next.coupons[idx] = { ...next.coupons[idx], uses: (next.coupons[idx].uses || 0) + 1 };
    }

    // ---------- التوصيل ----------
    if (sale.channel === 'delivery') {
        next.counters.delivery = (next.counters.delivery || 0) + 1;
        const delivery = {
            id: newId('dlv'),
            number: sequenceRef('DLV', next.counters.delivery, new Date(now).getFullYear()),
            saleId: sale.id,
            saleNumber: sale.number,
            branchId,
            customerName: sale.customerName,
            customerPhone: sale.customerPhone,
            address: draft.address || '',
            driverId: draft.driverId || null,
            status: draft.driverId ? 'assigned' : 'pending',
            deliveryFee: sale.deliveryFee,
            orderTotal: sale.total,
            paymentMethod: sale.payments[0]?.method || 'cash',
            cod: (sale.payments || []).some(p => p.method === 'cash'),
            tip: sale.tip,
            commission: 0,
            createdAt: new Date(now).toISOString(),
            assignedAt: draft.driverId ? new Date(now).toISOString() : null,
            deliveredAt: null,
            zoneId: draft.deliveryZone || null
        };
        next.deliveries.push(delivery);
        sale.deliveryId = delivery.id;
        if (draft.driverId) {
            const driverIdx = next.drivers.findIndex(d => d.id === draft.driverId);
            if (driverIdx >= 0) {
                next.drivers[driverIdx] = {
                    ...next.drivers[driverIdx],
                    activeDeliveries: (next.drivers[driverIdx].activeDeliveries || 0) + 1,
                    status: 'busy'
                };
            }
        }
    }

    // تذاكر المطبخ تُبنى داخل نفس الحالة/المعاملة التي بُنيت فيها الفاتورة.
    // settlement الطاولة يمر هنا أيضاً لكنه سبق أن أرسل تذاكر الأسطر، لذلك
    // skipKitchen يمنع تذكرة ثانية لنفس الأصناف. فشل الطباعة لاحقاً لا يمس البيع.
    if (draft.skipKitchen !== true) {
        const kitchenTickets = appendKitchenTickets(next, {
            items: (sale.items || []).map(line => ({
                productId: line.productId,
                name: line.name,
                qty: line.qty,
                note: line.note || '',
                modifiers: line.modifiers || [],
                station: line.station || null
            })),
            branchId,
            source: draft.channel === 'delivery' ? 'delivery'
                : draft.tableSessionId ? 'table'
                    : draft.orderId ? 'online' : 'pos',
            orderId: draft.orderId || null,
            saleId: sale.id,
            tableSessionId: draft.tableSessionId || null,
            tableId: draft.tableId || null,
            tableNumber: draft.table || null,
            tableName: draft.table || null,
            waiter: draft.waiter || by,
            customerName: sale.customerName || null,
            tenantId: next.tenant?.slug || null
        }, { by, now, dedupeKey: draft.orderId ? `order:${draft.orderId}` : `sale:${sale.id}` });
        sale.kitchenTicketIds = kitchenTickets.map(ticket => ticket.id);
    }
    next.sales.push(sale);
    audit(next, { action: 'sale', entity: 'sale', entityId: sale.id, by, detail: `${sale.number} • ${(sale.total / 100).toFixed(2)}` });

    return { state: next, sale, journal, totals, warnings };
}

/**
 * استرداد فاتورة مع إرجاع المخزون وعكس القيد.
 * يدعم استردادات جزئية متعددة حتى المتبقي، ويحفظ لكل استرداد بصمته
 * ومفتاحه. إرجاع المخزون يعتمد على كميات الأصناف المُرجعة فعلياً، لا على
 * نسبة المبلغ. إن لم تُحدَّد أصناف لاسترداد جزئي فلا يُعاد مخزون.
 */
export function refundSaleCompletely(state, saleId, {
    amount = null, reason = '', by = 'manager', items = null, token = null, fingerprint = null,
    refundAccount = null
} = {}) {
    const next = cloneState(state);
    const idx = next.sales.findIndex(s => s.id === saleId);
    if (idx < 0) throw new Error('الفاتورة غير موجودة');
    const sale = next.sales[idx];
    if (sale.status === 'void') throw new Error('فاتورة ملغاة لا تُسترد');

    const total = Math.round(Number(sale.total) || 0);
    const previousRefunds = Array.isArray(sale.refunds) ? sale.refunds : [];
    const refundedTotal = Math.max(
        Number(sale.refundedTotal) || 0,
        previousRefunds.reduce((sum, refund) => sum + (Number(refund.amount) || 0), 0),
        Number(sale.refund?.amount) || 0
    );
    const remaining = total - refundedTotal;

    const refundValue = amount == null ? remaining : Math.round(Number(amount));
    if (!Number.isFinite(refundValue) || refundValue <= 0) throw new Error('قيمة الاسترداد غير صالحة');
    if (remaining <= 0) throw new Error('الفاتورة مستردة بالكامل');
    if (refundValue > remaining) throw new Error('قيمة الاسترداد تتجاوز المتبقي القابل للاسترداد');

    // ---- تحديد الأصناف المُرجعة فعلياً ----
    const saleItems = (sale.items || []).map(item => ({
        ...item,
        refundedQty: Math.max(0, Math.min(Number(item.qty) || 0, Number(item.refundedQty) || 0))
    }));
    const requested = Array.isArray(items) ? items : null;
    const returned = [];

    if (requested && requested.length) {
        for (const raw of requested) {
            const qty = Number(raw?.qty);
            if (!Number.isInteger(qty) || qty <= 0) throw new Error('كمية إرجاع غير صالحة');
            let item = null;
            if (Number.isInteger(raw?.lineIndex) && saleItems[raw.lineIndex]) {
                item = saleItems[raw.lineIndex];
            } else {
                item = saleItems.find(line => String(line.productId) === String(raw?.productId)
                    && (!raw?.size || String(line.size || '') === String(raw.size)));
            }
            if (!item) throw new Error('صنف الإرجاع غير موجود في الفاتورة');
            const capacity = (Number(item.qty) || 0) - (Number(item.refundedQty) || 0);
            if (qty > capacity) throw new Error('كمية الإرجاع تتجاوز الكمية المتبقية من الصنف');
            const existing = returned.find(entry => entry.item === item);
            if (existing) existing.qty += qty;
            else returned.push({ item, qty });
            item.refundedQty += qty;
        }
    } else if (refundValue === remaining) {
        // استرداد كامل للمتبقي: يُعاد كل ما لم يُرجع بعد
        for (const item of saleItems) {
            const qty = (Number(item.qty) || 0) - (Number(item.refundedQty) || 0);
            if (qty > 0) {
                returned.push({ item, qty });
                item.refundedQty += qty;
            }
        }
    }

    // ---- الضريبة والبقشيش: تُعكس نسبياً للمبلغ، مع تسوية آخر استرداد ----
    const proportion = refundValue / Math.max(1, total);
    const priorTax = previousRefunds.reduce((sum, refund) => sum + (Number(refund.taxBack) || 0), 0);
    const priorTip = previousRefunds.reduce((sum, refund) => sum + (Number(refund.tipBack) || 0), 0);
    const vatBack = refundValue === remaining
        ? Math.max(0, (Number(sale.taxTotal) || 0) - priorTax)
        : Math.min(Math.max(0, (Number(sale.taxTotal) || 0) - priorTax), Math.round((Number(sale.taxTotal) || 0) * proportion));
    const tipBack = refundValue === remaining
        ? Math.max(0, (Number(sale.tip) || 0) - priorTip)
        : Math.min(Math.max(0, (Number(sale.tip) || 0) - priorTip), Math.round((Number(sale.tip) || 0) * proportion));
    const revenueBack = refundValue - vatBack - tipBack;

    // ---- إرجاع المخزون حسب الكميات الفعلية ----
    let stockRestoredValue = 0;
    for (const entry of returned) {
        const line = entry.item;
        const recipe = recipeFor(next, line.productId);
        if (!recipe) continue;
        const consumption = [...(recipe.lines || [])];
        if (recipe.packagingItemId && (Number(recipe.packagingQty) || 0) > 0) {
            consumption.push({ itemId: recipe.packagingItemId, qty: (Number(recipe.packagingQty) || 0) / (Number(recipe.yieldQty) || 1), wastePct: 0 });
        }
        for (const rl of consumption) {
            const qty = roundQty((Number(rl.qty) || 0) * (1 + (Number(rl.wastePct) || 0) / 100) * entry.qty);
            if (qty <= 0) continue;
            const level = getLevel(next, sale.branchId, rl.itemId) || newLevel(sale.branchId, rl.itemId, 0, next.items.find(i => i.id === rl.itemId)?.unitCost || 0);
            const res = receive(level, { qty, unitCost: level?.avgCost || 0 });
            upsertLevel(next, res.level);
            stockRestoredValue += res.value;
            next.stockMoves.push(createMove({
                itemId: rl.itemId, branchId: sale.branchId, type: 'adjustment',
                qty, unitCost: res.level.avgCost, value: res.value,
                refType: 'refund', refId: sale.id, note: 'إرجاع بعد استرداد', by
            }));
        }
    }

    // ---- القيد ----
    // إذا كانت الفاتورة آجلة/غير مسددة، يُخصم الاسترداد من ذمم العميل أولاً،
    // والنقدي يُرد فقط عن الجزء الذي دُفع فعلاً.
    const dueBefore = Math.max(0, Number(sale.due) || 0);
    const paidBefore = Math.max(0, Number(sale.paid) || 0);
    const receivableBack = Math.min(refundValue, dueBefore);
    const paidBack = Math.max(0, refundValue - receivableBack);
    const requestedAccount = refundAccount == null || refundAccount === '' ? null : String(refundAccount);
    if (requestedAccount && ![ACCOUNTS.CASH, ACCOUNTS.BANK, ACCOUNTS.WALLET, ACCOUNTS.DRIVER_CASH].includes(requestedAccount)) {
        throw new Error('حساب رد المبلغ غير مدعوم');
    }
    // الجزء المدفوع يُرد إلى الوسيلة التي يختارها المستخدم؛ الافتراضي هو
    // سلوك النظام القديم: نقد الدرج، أو نقد السائق للتوصيل.
    const targetAccount = requestedAccount
        || (sale.channel === 'delivery' && (sale.payments || []).some(p => p.method === 'cash')
            ? ACCOUNTS.DRIVER_CASH
            : ACCOUNTS.CASH);
    const cashBack = targetAccount === ACCOUNTS.CASH ? paidBack : 0;

    // رد نقد التوصيل يجب أن يخفّض عهدة السائق أيضاً، لا حساب الأصل فقط.
    if (targetAccount === ACCOUNTS.DRIVER_CASH && paidBack > 0) {
        const delivery = (next.deliveries || []).find(entry => entry.id === sale.deliveryId);
        if (!delivery) throw new Error('لا يوجد توصيل مرتبط بهذه الفاتورة لرد نقد العهدة');
        delivery.cashRefunded = Math.max(0, Math.round(Number(delivery.cashRefunded) || 0) + paidBack);
        if (delivery.status === 'delivered') {
            const driver = (next.drivers || []).find(entry => entry.id === delivery.driverId);
            if (!driver) throw new Error('السائق غير موجود لرد نقد العهدة');
            const onHand = Math.max(0, Math.round(Number(driver.cashOnHand) || 0));
            if (onHand < paidBack) {
                throw new Error('نقد عهدة السائق غير كافٍ — اختر الصندوق أو البنك لرد المبلغ');
            }
            delivery.cashCollected = Math.max(0, Math.round(Number(delivery.cashCollected) || 0) - paidBack);
            const driverIdx = next.drivers.findIndex(entry => entry.id === driver.id);
            next.drivers[driverIdx] = { ...driver, cashOnHand: onHand - paidBack };
        }
    }

    const lines = [
        { account: ACCOUNTS.SALES_DISCOUNTS, debit: revenueBack, credit: 0, memo: 'مردودات مبيعات' },
        { account: ACCOUNTS.VAT_OUTPUT, debit: vatBack, credit: 0, memo: 'عكس ضريبة' }
    ];
    if (tipBack > 0) lines.push({ account: ACCOUNTS.DRIVER_COMMISSION_PAYABLE, debit: tipBack, credit: 0, memo: 'عكس بقشيش' });
    if (receivableBack > 0) {
        lines.push({ account: ACCOUNTS.RECEIVABLE, debit: 0, credit: receivableBack, memo: 'إلغاء ذمم عميل' });
    }
    if (paidBack > 0) {
        lines.push({
            account: targetAccount, debit: 0, credit: paidBack,
            memo: targetAccount === ACCOUNTS.CASH ? 'استرداد نقدي' : 'استرداد من حساب دفع'
        });
    }
    if (stockRestoredValue > 0) {
        lines.push({ account: ACCOUNTS.INVENTORY, debit: stockRestoredValue, credit: 0, memo: 'إرجاع مخزون' });
        lines.push({ account: ACCOUNTS.COGS, debit: 0, credit: stockRestoredValue, memo: 'عكس تكلفة' });
    }

    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(),
        memo: `استرداد ${sale.number} — ${reason || 'بدون سبب'}`,
        lines,
        refType: 'refund',
        refId: sale.id,
        branchId: sale.branchId,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date().getFullYear());
    next.journals.push(journal);

    const refundEntry = {
        id: newId('refund'),
        token: token || null,
        fingerprint: fingerprint || null,
        amount: refundValue,
        paidRefund: paidBack,
        cashRefund: cashBack,
        refundAccount: targetAccount,
        receivableRefund: receivableBack,
        taxBack: vatBack,
        tipBack: tipBack,
        revenueBack,
        items: returned.map(entry => ({
            productId: entry.item.productId,
            name: entry.item.name,
            qty: entry.qty,
            size: entry.item.size || null
        })),
        reason: String(reason || '').slice(0, 200),
        by,
        at: new Date().toISOString(),
        journalId: journal.id
    };
    const refundedTotalNext = refundedTotal + refundValue;
    next.sales[idx] = {
        ...sale,
        items: saleItems,
        refunds: [...previousRefunds, refundEntry],
        refundedTotal: refundedTotalNext,
        refund: {
            amount: refundedTotalNext,
            latestAmount: refundValue,
            reason: refundEntry.reason,
            by,
            at: refundEntry.at,
            journalId: journal.id
        },
        due: Math.max(0, dueBefore - receivableBack),
        paid: Math.max(0, paidBefore - paidBack),
        status: refundedTotalNext >= total ? 'refunded' : 'partial_refund',
        refundJournalId: journal.id
    };

    // ---- الولاء ----
    if (sale.customerId) {
        const c = next.customers.find(x => x.id === sale.customerId);
        if (c) {
            const priorEarned = previousRefunds.reduce((sum, refund) => sum + (Number(refund.loyaltyEarnedBack) || 0), 0);
            const priorRedeemed = previousRefunds.reduce((sum, refund) => sum + (Number(refund.loyaltyRedeemedBack) || 0), 0);
            const earnedBack = refundValue === remaining
                ? Math.max(0, (sale.loyaltyEarned || 0) - priorEarned)
                : Math.round((sale.loyaltyEarned || 0) * proportion);
            const redeemedBack = refundValue === remaining
                ? Math.max(0, (sale.loyaltyRedeemedPoints || 0) - priorRedeemed)
                : Math.round((sale.loyaltyRedeemedPoints || 0) * proportion);
            c.points = Math.max(0, c.points - earnedBack) + redeemedBack;
            c.totalSpend = Math.max(0, c.totalSpend - refundValue);
            refundEntry.loyaltyEarnedBack = earnedBack;
            refundEntry.loyaltyRedeemedBack = redeemedBack;
            next.sales[idx].refunds[next.sales[idx].refunds.length - 1] = refundEntry;
        }
    }

    audit(next, { action: 'refund', entity: 'sale', entityId: sale.id, by, detail: `${refundValue / 100}` });
    return { state: next, sale: next.sales[idx], journal, refund: refundEntry };
}

/**
 * تحصيل مبلغ من فاتورة آجلة/غير مسددة. ينشئ قيداً: مدين وسيلة التحصيل،
 * دائن ذمم العملاء (1100)، ويخفّض due الفاتورة. لا يمسّ sale.payments كي لا
 * يُحتسب التحصيل مرتين في تقارير وردية البيع الأصلية؛ النقد يدخل الوردية عبر
 * قيد التحصيل نفسه.
 */
export function collectReceivable(state, saleId, {
    amount = 0, paymentAccount = ACCOUNTS.CASH, date = null, memo = '',
    by = 'cashier', token = null, fingerprint = null
} = {}) {
    const next = cloneState(state);
    const idx = next.sales.findIndex(sale => sale.id === saleId);
    if (idx < 0) throw new Error('الفاتورة غير موجودة');
    const sale = next.sales[idx];
    const collections = Array.isArray(sale.collections) ? sale.collections : [];

    if (token) {
        const existing = collections.find(entry => entry.token === token);
        if (existing) {
            if (fingerprint && existing.fingerprint && existing.fingerprint !== fingerprint) {
                throw new Error('مفتاح التحصيل مرتبط بطلب مختلف');
            }
            return {
                state,
                sale,
                journal: (next.journals || []).find(entry => entry.id === existing.journalId) || null,
                collection: existing,
                duplicate: true
            };
        }
    }

    if (sale.status === 'void') throw new Error('فاتورة ملغاة لا تُحصَّل');
    if (sale.status === 'refunded') throw new Error('فاتورة مستردة بالكامل لا تُحصَّل');
    const due = Math.max(0, Math.round(Number(sale.due) || 0));
    if (due <= 0) throw new Error('لا يوجد مبلغ مستحق على هذه الفاتورة');
    const value = Math.round(Number(amount) || 0);
    if (!Number.isFinite(value) || value <= 0) throw new Error('قيمة التحصيل غير صالحة');
    if (value > due) throw new Error('قيمة التحصيل تتجاوز المتبقي على الفاتورة');
    if (![ACCOUNTS.CASH, ACCOUNTS.BANK, ACCOUNTS.WALLET].includes(paymentAccount)) {
        throw new Error('حساب التحصيل غير مدعوم');
    }

    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ التحصيل غير صالح');
    const memoText = String(memo || `تحصيل فاتورة ${sale.number || sale.id}`).slice(0, 240);

    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${day}T12:00:00.000Z`),
        memo: memoText,
        lines: [
            { account: paymentAccount, debit: value, credit: 0, memo: 'تحصيل من عميل' },
            { account: ACCOUNTS.RECEIVABLE, debit: 0, credit: value, memo: 'تخفيض ذمم العملاء' }
        ],
        refType: 'receivable',
        refId: sale.id,
        branchId: sale.branchId,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
    next.journals.push(journal);

    const total = Math.round(Number(sale.total) || 0);
    const dueAfter = Math.max(0, due - value);
    const paidAfter = Math.min(total, Math.max(0, Math.round(Number(sale.paid) || 0)) + value);
    const collection = {
        id: newId('rcpt'),
        token,
        fingerprint,
        journalId: journal.id,
        at: new Date().toISOString(),
        date: day,
        amount: value,
        paymentAccount,
        memo: memoText,
        by
    };
    next.sales[idx] = {
        ...sale,
        paid: paidAfter,
        due: dueAfter,
        status: dueAfter === 0
            ? (['refunded', 'partial_refund'].includes(sale.status) ? sale.status : 'paid')
            : (sale.status === 'paid' ? 'open' : sale.status),
        paidAt: dueAfter === 0 ? new Date().toISOString() : sale.paidAt || null,
        lastCollectionAt: collection.at,
        collections: [...collections, collection]
    };
    audit(next, {
        action: 'sale.collect', entity: 'sale', entityId: sale.id, by,
        detail: `${(value / 100).toFixed(2)} • ${dueAfter === 0 ? 'مكتمل' : 'جزئي'}`
    });
    return { state: next, sale: next.sales[idx], journal, collection, duplicate: false };
}

/**
 * دفعة مقدمة/رصيد دائن للعميل: نقد يدخل الخزينة مقابل التزام (2300)،
 * لا مقابل إيراد. يُستهلك لاحقاً على فاتورة عبر applyCustomerCredit.
 */
export function recordCustomerAdvance(state, {
    customerId, amount = 0, paymentAccount = ACCOUNTS.CASH, date = null, memo = '',
    branchId = null, by = 'cashier', token = null, fingerprint = null
} = {}) {
    const next = cloneState(state);
    const customer = (next.customers || []).find(entry => entry.id === customerId);
    if (!customer) throw new Error('العميل غير موجود');
    const ledger = Array.isArray(customer.creditLedger) ? customer.creditLedger : [];
    if (token) {
        const existing = ledger.find(entry => entry.token === token);
        if (existing) {
            if (fingerprint && existing.fingerprint && existing.fingerprint !== fingerprint) {
                throw new Error('مفتاح الدفعة المقدمة مرتبط بطلب مختلف');
            }
            return {
                state,
                customer,
                journal: (next.journals || []).find(entry => entry.id === existing.journalId) || null,
                entry: existing,
                duplicate: true
            };
        }
    }
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value || value > 100_000_000) throw new Error('قيمة الدفعة المقدمة غير صالحة');
    if (![ACCOUNTS.CASH, ACCOUNTS.BANK, ACCOUNTS.WALLET].includes(paymentAccount)) {
        throw new Error('حساب استلام الدفعة غير مدعوم');
    }
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ الدفعة غير صالح');
    const before = Math.max(0, Math.round(Number(customer.creditBalance) || 0));
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${day}T12:00:00.000Z`),
        memo: String(memo || `دفعة مقدمة — ${customer.name}`).slice(0, 240),
        lines: [
            { account: paymentAccount, debit: value, credit: 0, memo: 'دفعة مقدمة من عميل' },
            { account: ACCOUNTS.GIFT_CARD_LIABILITY, debit: 0, credit: value, memo: 'رصيد دائن للعميل' }
        ],
        refType: 'customer_advance',
        refId: customer.id,
        branchId: branchId || null,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
    next.journals.push(journal);
    const entry = {
        id: newId('cred'), token, fingerprint, type: 'advance', amount: value,
        balance: before + value, journalId: journal.id,
        at: new Date(`${day}T12:00:00.000Z`).toISOString(), date: day,
        memo: journal.memo, by
    };
    customer.creditBalance = before + value;
    customer.creditLedger = [...ledger, entry];
    audit(next, {
        action: 'customer.advance', entity: 'customer', entityId: customer.id, by,
        detail: `${(value / 100).toFixed(2)} • رصيد ${(customer.creditBalance / 100).toFixed(2)}`
    });
    return { state: next, customer, journal, entry, duplicate: false };
}

/** استهلاك رصيد دائن على فاتورة آجلة — لا حركة نقدية، فقط 2300 مقابل 1100. */
export function applyCustomerCredit(state, {
    customerId, saleId, amount = 0, date = null, memo = '', by = 'cashier',
    token = null, fingerprint = null
} = {}) {
    const next = cloneState(state);
    const customer = (next.customers || []).find(entry => entry.id === customerId);
    if (!customer) throw new Error('العميل غير موجود');
    const idx = next.sales.findIndex(sale => sale.id === saleId);
    if (idx < 0) throw new Error('الفاتورة غير موجودة');
    const sale = next.sales[idx];
    if (sale.customerId !== customer.id) throw new Error('الفاتورة لا تخص هذا العميل');
    const collections = Array.isArray(sale.collections) ? sale.collections : [];
    if (token) {
        const existing = collections.find(entry => entry.token === token);
        if (existing) {
            if (fingerprint && existing.fingerprint && existing.fingerprint !== fingerprint) {
                throw new Error('مفتاح خصم الرصيد مرتبط بطلب مختلف');
            }
            return {
                state,
                customer,
                sale,
                journal: (next.journals || []).find(entry => entry.id === existing.journalId) || null,
                collection: existing,
                duplicate: true
            };
        }
    }
    if (sale.status === 'void' || sale.status === 'refunded') throw new Error('لا يمكن خصم رصيد على فاتورة ملغاة/مستردة');
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value || value > 100_000_000) throw new Error('قيمة الخصم غير صالحة');
    const balance = Math.max(0, Math.round(Number(customer.creditBalance) || 0));
    if (value > balance) throw new Error('الرصيد الدائن غير كافٍ');
    const due = Math.max(0, Math.round(Number(sale.due) || 0));
    if (value > due) throw new Error('قيمة الخصم تتجاوز المتبقي على الفاتورة');
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ الخصم غير صالح');

    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${day}T12:00:00.000Z`),
        memo: String(memo || `خصم رصيد دائن — ${sale.number || sale.id}`).slice(0, 240),
        lines: [
            { account: ACCOUNTS.GIFT_CARD_LIABILITY, debit: value, credit: 0, memo: 'استهلاك رصيد عميل' },
            { account: ACCOUNTS.RECEIVABLE, debit: 0, credit: value, memo: 'تخفيض ذمم العملاء' }
        ],
        refType: 'customer_credit',
        refId: sale.id,
        branchId: sale.branchId,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
    next.journals.push(journal);

    const total = Math.round(Number(sale.total) || 0);
    const dueAfter = Math.max(0, due - value);
    const paidAfter = Math.min(total, Math.max(0, Math.round(Number(sale.paid) || 0)) + value);
    const collection = {
        id: newId('rcpt'), token, fingerprint, journalId: journal.id,
        at: new Date().toISOString(), date: day, amount: value,
        paymentAccount: ACCOUNTS.GIFT_CARD_LIABILITY, source: 'customer_credit',
        memo: journal.memo, by
    };
    next.sales[idx] = {
        ...sale,
        paid: paidAfter,
        due: dueAfter,
        status: dueAfter === 0
            ? (['refunded', 'partial_refund'].includes(sale.status) ? sale.status : 'paid')
            : (sale.status === 'paid' ? 'open' : sale.status),
        paidAt: dueAfter === 0 ? new Date().toISOString() : sale.paidAt || null,
        lastCollectionAt: collection.at,
        collections: [...collections, collection]
    };
    const ledger = Array.isArray(customer.creditLedger) ? customer.creditLedger : [];
    const entry = {
        id: newId('cred'), token, fingerprint, type: 'apply', amount: value,
        balance: balance - value, journalId: journal.id, saleId: sale.id,
        at: collection.at, date: day, memo: journal.memo, by
    };
    customer.creditBalance = balance - value;
    customer.creditLedger = [...ledger, entry];
    audit(next, {
        action: 'customer.credit_apply', entity: 'customer', entityId: customer.id, by,
        detail: `${(value / 100).toFixed(2)} • ${sale.number || sale.id}`
    });
    return { state: next, customer, sale: next.sales[idx], journal, collection, duplicate: false };
}

/** أسعار الموردين لمادة من استلامات أوامر الشراء — مصدر واحد للمقارنة. */
export function itemSupplierPrices(state, itemId) {
    const map = new Map();
    for (const po of state.purchaseOrders || []) {
        if (!po || po.status === 'cancelled') continue;
        const receipts = Array.isArray(po.receipts) && po.receipts.length
            ? po.receipts
            : (po.status === 'received' || po.status === 'partially_received')
                ? [{ at: po.receivedAt || po.createdAt, lines: po.receivedLines || po.lines || [] }]
                : [];
        for (const receipt of receipts) {
            for (const line of receipt.lines || []) {
                if (line.itemId !== itemId) continue;
                const unitCost = Math.max(0, Math.round(Number(line.unitCost) || 0));
                if (!unitCost) continue;
                const key = po.supplierId || 'none';
                const row = map.get(key) || {
                    supplierId: po.supplierId || null,
                    supplierName: (state.suppliers || []).find(entry => entry.id === po.supplierId)?.name || 'بدون مورد',
                    lastCost: unitCost, lastAt: receipt.at || po.createdAt,
                    minCost: unitCost, maxCost: unitCost, qty: 0, orders: 0
                };
                if (new Date(receipt.at || po.createdAt) >= new Date(row.lastAt || 0)) {
                    row.lastCost = unitCost;
                    row.lastAt = receipt.at || po.createdAt;
                }
                row.minCost = Math.min(row.minCost, unitCost);
                row.maxCost = Math.max(row.maxCost, unitCost);
                row.qty += Number(line.qty) || 0;
                row.orders += 1;
                map.set(key, row);
            }
        }
    }
    return Array.from(map.values()).sort((a, b) => a.lastCost - b.lastCost);
}

// ---------------- أوامر الشراء والاستلام ----------------

export function createPurchaseOrder(state, draft) {
    const next = cloneState(state);
    next.counters.purchase = (next.counters.purchase || 0) + 1;
    const lines = (draft.lines || []).map(l => ({
        itemId: l.itemId,
        qty: roundQty(l.qty),
        unitCost: Math.max(0, Math.round(Number(l.unitCost) || 0)),
        taxPct: Number(l.taxPct) || 0,
        receivedQty: 0
    }));
    const subtotal = sum(lines.map(l => Math.round(l.qty * l.unitCost)));
    const po = {
        id: newId('po'),
        number: sequenceRef('PO', next.counters.purchase, new Date().getFullYear()),
        supplierId: draft.supplierId || null,
        branchId: draft.branchId || next.branches[0]?.id || 'main',
        lines,
        subtotal,
        vat: pct(subtotal, draft.vatRate ?? settingsOf(next).vatRate),
        total: subtotal + pct(subtotal, draft.vatRate ?? settingsOf(next).vatRate),
        status: 'draft',
        expectedAt: draft.expectedAt || null,
        notes: draft.notes || '',
        createdBy: draft.createdBy || 'manager',
        createdAt: new Date().toISOString(),
        receivedAt: null,
        journalId: null
    };
    next.purchaseOrders.push(po);
    audit(next, { action: 'po.create', entity: 'purchaseOrder', entityId: po.id, by: po.createdBy, detail: po.number });
    return { state: next, purchaseOrder: po };
}

export function sendPurchaseOrder(state, poId, by = 'manager') {
    const next = cloneState(state);
    const po = next.purchaseOrders.find(p => p.id === poId);
    if (!po) throw new Error('أمر الشراء غير موجود');
    po.status = 'sent';
    po.sentAt = new Date().toISOString();
    audit(next, { action: 'po.send', entity: 'purchaseOrder', entityId: po.id, by, detail: po.number });
    return { state: next, purchaseOrder: po };
}

/**
 * استلام أمر شراء: يزيد المخزون بمتوسط مرجّح ويُنشئ قيد المشتريات.
 */
export function receivePurchaseOrder(state, poId, { receivedLines = null, paid = 0, paymentMethod = 'cash', invoiceNo = '', by = 'storekeeper', now = new Date() } = {}) {
    const next = cloneState(state);
    const po = next.purchaseOrders.find(p => p.id === poId);
    if (!po) throw new Error('أمر الشراء غير موجود');
    if (po.status === 'received') throw new Error('تم استلام أمر الشراء مسبقاً');
    if (po.status === 'cancelled') throw new Error('أمر الشراء ملغى');

    const requested = receivedLines || po.lines.map(l => ({ itemId: l.itemId, qty: l.qty - (l.receivedQty || 0), unitCost: l.unitCost }));
    if (!Array.isArray(requested) || !requested.length) throw new Error('سطور الاستلام مطلوبة');
    if (requested.length > 200) throw new Error('عدد سطور الاستلام كبير');

    const receiptLines = [];
    let subtotal = 0;
    for (const line of requested) {
        const poLine = po.lines.find(item => item.itemId === line.itemId);
        if (!poLine) throw new Error('سطر استلام لا يخص أمر الشراء');
        const qty = roundQty(line.qty);
        if (qty <= 0) continue;
        const remaining = roundQty((Number(poLine.qty) || 0) - (Number(poLine.receivedQty) || 0));
        if (qty > remaining) throw new Error('كمية الاستلام تتجاوز المتبقي من أمر الشراء');
        const unitCost = Math.max(0, Math.round(Number(line.unitCost ?? poLine.unitCost) || 0));
        const level = getLevel(next, po.branchId, line.itemId) || newLevel(po.branchId, line.itemId, 0, unitCost);
        const res = receive(level, { qty, unitCost, at: now });
        upsertLevel(next, res.level);
        subtotal += res.value;
        receiptLines.push({ itemId: line.itemId, qty, unitCost, value: res.value });
        next.stockMoves.push(createMove({
            itemId: line.itemId,
            branchId: po.branchId,
            type: 'receipt',
            qty,
            unitCost,
            value: res.value,
            refType: 'purchaseOrder',
            refId: po.id,
            note: `${po.number}${invoiceNo ? ` • فاتورة ${invoiceNo}` : ''}`,
            by,
            at: now,
            balanceAfter: res.level.qty
        }));
        poLine.receivedQty = roundQty((Number(poLine.receivedQty) || 0) + qty);
    }
    if (!receiptLines.length) throw new Error('لا توجد كميات للاستلام');

    const vat = pct(subtotal, settingsOf(next).vatRate);
    const total = subtotal + vat;
    const paidMinor = Math.max(0, Math.round(Number(paid) || 0));
    // لا يُسمح بدفع أكثر من قيمة الاستلام: الفرق كان يُقيَّد سابقاً في حساب تسوية
    // عام بصمت. الدفعة المقدمة للمورد تحتاج مستنداً مستقلاً، لا استلاماً أكبر.
    if (paidMinor > total) {
        throw new Error('المبلغ المدفوع يتجاوز إجمالي قيمة الاستلام');
    }
    // «آجل» في الاستلام يعني أن المبلغ كله ذمة مورد؛ لا يجوز معه دفع الآن،
    // وإلا قُيّد الدفع في حساب غير الصندوق/البنك.
    if (paymentMethod === 'credit' && paidMinor > 0) {
        throw new Error('الاستلام الآجل لا يقبل مبلغاً مدفوعاً الآن');
    }

    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: now,
        memo: `استلام ${po.number}${invoiceNo ? ` — فاتورة ${invoiceNo}` : ''}`,
        lines: journalForPurchase({ subtotal, vat, total, paid: paidMinor, paymentMethod }),
        refType: 'purchase',
        refId: po.id,
        branchId: po.branchId,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
    next.journals.push(journal);

    const fullyReceived = po.lines.every(line => roundQty((Number(line.receivedQty) || 0) - (Number(line.qty) || 0)) >= 0);
    const supplierRecord = (next.suppliers || []).find(entry => entry.id === po.supplierId);
    const supplierTerms = Math.max(0, Math.min(365, Math.round(Number(supplierRecord?.paymentTermsDays ?? 30) || 0)));
    po.status = fullyReceived ? 'received' : 'partially_received';
    po.receivedAt = fullyReceived ? new Date(now).toISOString() : po.receivedAt || null;
    po.receivedLines = receiptLines;
    po.receipts = [...(po.receipts || []), {
        at: new Date(now).toISOString(),
        lines: receiptLines,
        subtotal, vat, total,
        paid: paidMinor,
        invoiceNo,
        dueDate: addDays(now, supplierTerms).toISOString().slice(0, 10),
        paymentTermsDays: supplierTerms,
        journalId: journal.id
    }];
    po.subtotal = po.receipts.reduce((sumValue, entry) => sumValue + entry.subtotal, 0);
    po.vat = po.receipts.reduce((sumValue, entry) => sumValue + entry.vat, 0);
    po.total = po.receipts.reduce((sumValue, entry) => sumValue + entry.total, 0);
    po.paid = po.receipts.reduce((sumValue, entry) => sumValue + entry.paid, 0);
    if (invoiceNo) po.invoiceNo = invoiceNo;
    po.journalId = journal.id;

    // ربط الاستلام برصيد المورد: الجزء غير المسدد يزيد الذمم الدائنة.
    const supplier = supplierRecord;
    if (supplier) {
        const onCredit = Math.max(0, total - paidMinor);
        const stored = supplier.balance;
        supplier.balance = stored !== undefined && stored !== null && stored !== '' && Number.isFinite(Number(stored))
            ? Math.max(0, Math.round(Number(stored) + onCredit))
            : supplierBalance(next, supplier.id);
        supplier.lastPurchaseAt = new Date(now).toISOString();
    }

    audit(next, { action: 'po.receive', entity: 'purchaseOrder', entityId: po.id, by, detail: `${po.number} • ${(total / 100).toFixed(2)}${fullyReceived ? '' : ' • جزئي'}` });
    return { state: next, purchaseOrder: po, journal, receipt: { lines: receiptLines, subtotal, vat, total, fullyReceived } };
}

/** استلام مباشر بلا أمر شراء (فاتورة مورد سريعة) */
export function receiveDirect(state, { supplierId, branchId, lines, paid = 0, paymentMethod = 'cash', invoiceNo = '', by = 'storekeeper', now = new Date() }) {
    const created = createPurchaseOrder(state, { supplierId, branchId, lines, createdBy: by });
    return receivePurchaseOrder(created.state, created.purchaseOrder.id, { paid, paymentMethod, invoiceNo, by, now });
}

// ---------------- حركات المخزون ----------------

export function recordWaste(state, { branchId, itemId, qty, reason = '', by = 'staff', now = new Date() }) {
    const next = cloneState(state);
    const level = getLevel(next, branchId, itemId) || newLevel(branchId, itemId, 0, next.items.find(i => i.id === itemId)?.unitCost || 0);
    const result = issue(level, { qty, at: now });
    if (result.shortage > 0) throw new Error('الكمية أكبر من المتاح في المخزون');
    upsertLevel(next, result.level);
    next.stockMoves.push(createMove({
        itemId, branchId, type: 'waste', qty: -Math.abs(qty), unitCost: result.unitCost,
        value: -result.value, refType: 'waste', refId: null, note: reason, by, at: now,
        balanceAfter: result.level.qty
    }));
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: now, memo: `تالف: ${next.items.find(i => i.id === itemId)?.name || itemId} — ${reason}`,
        lines: journalForWaste({ value: result.value }), refType: 'waste', refId: null,
        branchId, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
    next.journals.push(journal);
    audit(next, { action: 'stock.waste', entity: 'item', entityId: itemId, by, detail: `${qty} • ${reason}` });
    return { state: next, value: result.value, journal };
}

export function stockCount(state, { branchId, counts = [], by = 'storekeeper', now = new Date(), note = '' }) {
    const next = cloneState(state);
    let varianceValue = 0;
    const rows = [];
    for (const c of counts) {
        const level = getLevel(next, branchId, c.itemId) || newLevel(branchId, c.itemId, 0, next.items.find(i => i.id === c.itemId)?.unitCost || 0);
        const res = adjustToCount(level, { countedQty: c.countedQty, at: now });
        upsertLevel(next, res.level);
        if (res.varianceQty !== 0) {
            next.stockMoves.push(createMove({
                itemId: c.itemId, branchId, type: 'count', qty: res.varianceQty,
                unitCost: res.unitCost, value: res.varianceValue,
                refType: 'count', refId: null, note: note || 'تسوية جرد', by, at: now,
                balanceAfter: res.level.qty
            }));
            varianceValue += res.varianceValue;
            rows.push({ itemId: c.itemId, varianceQty: res.varianceQty, varianceValue: res.varianceValue });
        }
    }
    // قيد فرق الجرد (عجز = مصروف، زيادة = تخفيض مصروف)
    if (varianceValue !== 0) {
        next.counters.journal = (next.counters.journal || 0) + 1;
        const lines = varianceValue < 0
            ? [
                { account: ACCOUNTS.WASTE, debit: -varianceValue, credit: 0, memo: 'عجز جرد' },
                { account: ACCOUNTS.INVENTORY, debit: 0, credit: -varianceValue, memo: 'تسوية مخزون' }
            ]
            : [
                { account: ACCOUNTS.INVENTORY, debit: varianceValue, credit: 0, memo: 'زيادة جرد' },
                { account: ACCOUNTS.WASTE, debit: 0, credit: varianceValue, memo: 'عكس عجز' }
            ];
        const journal = createJournal({
            date: now, memo: `جرد ${next.branches.find(b => b.id === branchId)?.name || branchId}`,
            lines, refType: 'count', refId: null, branchId, createdBy: by
        });
        journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
        next.journals.push(journal);
    }
    audit(next, { action: 'stock.count', entity: 'branch', entityId: branchId, by, detail: `${counts.length} صنف • ${varianceValue}` });
    return { state: next, varianceValue, rows };
}

export function transferStock(state, { fromBranchId, toBranchId, lines = [], note = '', by = 'manager', now = new Date() }) {
    if (fromBranchId === toBranchId) throw new Error('لا يمكن التحويل لنفس الفرع');
    const next = cloneState(state);
    const results = [];
    for (const line of lines) {
        const qty = roundQty(line.qty);
        if (qty <= 0) continue;
        const from = getLevel(next, fromBranchId, line.itemId);
        if (!from) throw new Error('الصنف غير موجود في الفرع المصدر');
        const to = getLevel(next, toBranchId, line.itemId) || newLevel(toBranchId, line.itemId, 0, from.avgCost || 0);
        const res = transferLevel(from, to, { qty, at: now });
        if (res.shortage > 0) throw new Error('الكمية المطلوبة غير متاحة في الفرع المصدر');
        upsertLevel(next, res.from);
        upsertLevel(next, res.to);
        next.stockMoves.push(createMove({
            itemId: line.itemId, branchId: fromBranchId, type: 'transfer_out', qty: -qty,
            unitCost: res.unitCost, value: -res.value, refType: 'transfer', refId: toBranchId,
            note: note || `تحويل إلى ${toBranchId}`, by, at: now, balanceAfter: res.from.qty
        }));
        next.stockMoves.push(createMove({
            itemId: line.itemId, branchId: toBranchId, type: 'transfer_in', qty,
            unitCost: res.unitCost, value: res.value, refType: 'transfer', refId: fromBranchId,
            note: note || `تحويل من ${fromBranchId}`, by, at: now, balanceAfter: res.to.qty
        }));
        results.push({ itemId: line.itemId, qty, value: res.value });
    }
    audit(next, { action: 'stock.transfer', entity: 'branch', entityId: toBranchId, by, detail: `${lines.length} صنف` });
    return { state: next, results };
}

/** إضافة صنف مخزون جديد مع رصيد افتتاحي (اختياري) */
export function addInventoryItem(state, itemDraft, { branchId = null, openingQty = 0, by = 'manager', now = new Date() } = {}) {
    const next = cloneState(state);
    const item = {
        id: newId('itm'),
        active: true,
        unitCost: 0,
        reorderPoint: 0,
        parLevel: 0,
        shelfLifeDays: 0,
        category: 'عام',
        unit: 'piece',
        ...itemDraft
    };
    item.unitCost = Math.max(0, Math.round(Number(item.unitCost) || 0));
    next.items.push(item);
    if (branchId) {
        const current = getLevel(next, branchId, item.id) || newLevel(branchId, item.id, 0, item.unitCost);
        const res = receive(current, { qty: openingQty, unitCost: item.unitCost });
        upsertLevel(next, res.level);
        if (openingQty > 0) {
            next.stockMoves.push(createMove({
                itemId: item.id, branchId, type: 'receipt', qty: openingQty,
                unitCost: item.unitCost, value: res.value, refType: 'opening', refId: null,
                note: 'رصيد افتتاحي', by, balanceAfter: res.level.qty
            }));
            // قيد الرصيد الافتتاحي حتى لا يظهر المخزون بلا مقابل في الميزانية
            next.counters.journal = (next.counters.journal || 0) + 1;
            const journal = createJournal({
                date: new Date(),
                memo: `رصيد افتتاحي — ${item.name}`,
                lines: [
                    { account: ACCOUNTS.INVENTORY, debit: res.value, credit: 0, memo: 'رصيد افتتاحي' },
                    { account: ACCOUNTS.EQUITY, debit: 0, credit: res.value, memo: 'رصيد افتتاحي' }
                ],
                refType: 'opening', refId: item.id, branchId, createdBy: by
            });
            journal.id = sequenceRef('JV', next.counters.journal, new Date(now || Date.now()).getFullYear());
            next.journals.push(journal);
        }
    }
    audit(next, { action: 'item.create', entity: 'item', entityId: item.id, by, detail: item.name });
    return { state: next, item };
}

// ---------------- الورديات ----------------

export function openShift(state, { branchId, cashier, openingFloat = 0 }) {
    const next = cloneState(state);
    const exists = next.sessions.find(s => s.branchId === branchId && s.status === 'open');
    if (exists) throw new Error('هناك وردية مفتوحة لهذا الفرع');
    const session = {
        id: newId('shift'),
        branchId,
        cashier: cashier || 'cashier',
        openedAt: new Date().toISOString(),
        closedAt: null,
        openingFloat: Math.max(0, Math.round(Number(openingFloat) || 0)),
        countedCash: null,
        expectedCash: null,
        variance: null,
        status: 'open',
        salesCount: 0
    };
    next.sessions.push(session);
    audit(next, { action: 'shift.open', entity: 'session', entityId: session.id, by: cashier, detail: branchId });
    return { state: next, session };
}

/**
 * حركة النقد الخارجة من الدرج خلال وردية: مصروفات نقدية، سداد مورد نقداً،
 * ودفعات استلام أوامر الشراء. تُستثنى قيود البيع/الاسترداد لأن shiftTotals
 * يحتسبها من مدفوعات الفواتير، وقيود تسوية الوردية نفسها.
 */
export function shiftCashMovements(state, session) {
    if (!session) return { cashIn: 0, cashOut: 0, net: 0 };
    const from = new Date(session.openedAt || 0).getTime();
    const to = session.closedAt ? new Date(session.closedAt).getTime() : Date.now();
    let cashIn = 0;
    let cashOut = 0;
    for (const journal of state.journals || []) {
        if (!journal || journal.status === 'void' || journal.status === 'draft') continue;
        if (['sale', 'shift'].includes(journal.refType)) continue;
        // حركة نقدية صريحة تخص وردية أخرى لا تُحتسب في هذه الوردية حتى لو
        // تقاطعت تواريخها (ورديتان على فرعين/أجهزة مختلفة).
        if (journal.refType === 'shift_cash' && journal.refId && journal.refId !== session.id) continue;
        if (journal.refType === 'refund') {
            // استرداد فاتورة من نفس الوردية يُخصم أصلاً في shiftTotals من نقد
            // المبيعات؛ استرداد فاتورة قديمة أثناء الوردية يجب أن يخرج من الدرج.
            const sale = (state.sales || []).find(entry => entry.id === journal.refId);
            if (sale && sale.sessionId === session.id) continue;
        }
        if (session.branchId && journal.branchId && journal.branchId !== session.branchId) continue;
        const at = new Date(journal.createdAt || journal.date || 0).getTime();
        if (!Number.isFinite(at) || at < from || at > to) continue;
        for (const line of journal.lines || []) {
            if (line.account !== ACCOUNTS.CASH) continue;
            cashIn += Number(line.debit) || 0;
            cashOut += Number(line.credit) || 0;
        }
    }
    cashIn = Math.max(0, Math.round(cashIn));
    cashOut = Math.max(0, Math.round(cashOut));
    return { cashIn, cashOut, net: cashIn - cashOut };
}

/** صافي النقد الخارج من الدرج (متوافق مع الاستخدامات السابقة). */
export function shiftCashOut(state, session) {
    return shiftCashMovements(state, session).cashOut;
}

/**
 * ملخص وردية واحد لكل الشاشات والسيرفر: مبيعات + حركة نقد داخل/خارج +
 * النقد المتوقع. الوردية المقفلة تعيد الرقم المثبَّت إن وُجد، والجارية تُحسب
 * لحظياً من نفس المحرك.
 */
export function shiftSummary(state, session, { useStored = true } = {}) {
    if (!session) return null;
    const sales = (state.sales || []).filter(sale => sale.sessionId === session.id);
    const totals = shiftTotals(sales, { openingFloat: session.openingFloat || 0 });
    const stored = useStored && session.status === 'closed'
        && Number.isFinite(Number(session.cashOut));
    const movements = stored
        ? { cashIn: Number(session.cashIn) || 0, cashOut: Number(session.cashOut) || 0 }
        : shiftCashMovements(state, session);
    const expectedCash = stored && Number.isFinite(Number(session.expectedCash))
        ? Number(session.expectedCash)
        : Math.max(0, totals.expectedCash + movements.cashIn - movements.cashOut);
    return { ...totals, ...movements, expectedCash, stored };
}

/**
 * إيداع/سحب نقدي صريح داخل وردية مفتوحة.
 * ينشئ قيداً متوازناً مرتبطاً بالوردية (`refType='shift_cash'`) ليظهر في
 * تقرير Z ويُحتسب في النقد المتوقع، بدلاً من ترك فرق صندوق غير مبرر.
 * الاتجاه `in` = نقد يدخل الدرج، و`out` = نقد يخرج منه (إيداع بنكي/عهدة).
 */
export function recordShiftCashMovement(state, {
    sessionId, direction = 'out', amount, counterAccount = ACCOUNTS.BANK || '1020',
    memo = '', by = 'cashier'
}) {
    const next = cloneState(state);
    const session = next.sessions.find(item => item.id === sessionId);
    if (!session) throw new Error('الوردية غير موجودة');
    if (session.status !== 'open') throw new Error('الوردية مغلقة — لا يمكن تسجيل حركة نقدية');
    if (!['in', 'out'].includes(direction)) throw new Error('اتجاه الحركة غير صالح');
    const cents = Math.round(Number(amount));
    if (!Number.isInteger(cents) || cents <= 0 || cents > 100_000_000) {
        throw new Error('مبلغ الحركة النقدية غير صالح');
    }
    const code = String(counterAccount || '').trim();
    const account = (next.accounts || []).find(entry => entry.code === code);
    if (!account) throw new Error('الحساب المقابل غير موجود');
    if (account.code === ACCOUNTS.CASH) throw new Error('لا يمكن استخدام حساب الصندوق كحساب مقابل');
    if (account.active === false) throw new Error('الحساب المقابل غير مفعّل');
    if (!String(memo || '').trim()) throw new Error('سبب الحركة النقدية مطلوب');

    const note = String(memo).trim().slice(0, 240);
    const lines = direction === 'in'
        ? [
            { account: ACCOUNTS.CASH, debit: cents, credit: 0, memo: note },
            { account: code, debit: 0, credit: cents, memo: note }
        ]
        : [
            { account: code, debit: cents, credit: 0, memo: note },
            { account: ACCOUNTS.CASH, debit: 0, credit: cents, memo: note }
        ];
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(),
        memo: `${direction === 'in' ? 'إيداع نقدي' : 'سحب نقدي'} — ${note}`,
        lines,
        refType: 'shift_cash',
        refId: session.id,
        branchId: session.branchId,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date().getFullYear());
    next.journals.push(journal);
    audit(next, {
        action: direction === 'in' ? 'shift.cash_in' : 'shift.cash_out',
        entity: 'session', entityId: session.id, by,
        detail: `${cents} → ${code} • ${note}`
    });
    const updated = next.sessions.find(item => item.id === session.id);
    return { state: next, journal, session: updated, totals: shiftSummary(next, updated, { useStored: false }) };
}

export function closeShift(state, { sessionId, countedCash = 0, by = 'cashier', notes = '' }) {
    const next = cloneState(state);
    const session = next.sessions.find(s => s.id === sessionId);
    if (!session) throw new Error('الوردية غير موجودة');
    if (session.status !== 'open') throw new Error('الوردية مغلقة مسبقاً');

    const summary = shiftSummary(next, session, { useStored: false });
    const { cashIn, cashOut } = summary;
    const expectedCash = summary.expectedCash;
    const counted = Math.max(0, Math.round(Number(countedCash) || 0));
    const variance = counted - expectedCash;

    session.status = 'closed';
    session.closedAt = new Date().toISOString();
    session.countedCash = counted;
    session.cashIn = cashIn;
    session.cashOut = cashOut;
    session.expectedCash = expectedCash;
    session.salesCount = summary.count;
    session.variance = variance;
    session.totals = summary;
    session.notes = notes;

    if (variance !== 0) {
        next.counters.journal = (next.counters.journal || 0) + 1;
        const lines = variance < 0
            ? [
                { account: ACCOUNTS.MISC, debit: -variance, credit: 0, memo: 'عجز صندوق' },
                { account: ACCOUNTS.CASH, debit: 0, credit: -variance, memo: 'تسوية صندوق' }
            ]
            : [
                { account: ACCOUNTS.CASH, debit: variance, credit: 0, memo: 'زيادة صندوق' },
                { account: ACCOUNTS.MISC, debit: 0, credit: variance, memo: 'تسوية صندوق' }
            ];
        const journal = createJournal({
            date: new Date(), memo: `إقفال وردية ${session.id}`, lines,
            refType: 'shift', refId: session.id, branchId: session.branchId, createdBy: by
        });
        journal.id = sequenceRef('JV', next.counters.journal, new Date().getFullYear());
        next.journals.push(journal);
        session.journalId = journal.id;
    }
    audit(next, { action: 'shift.close', entity: 'session', entityId: session.id, by, detail: `فرق ${variance}` });
    return { state: next, session, totals: summary };
}

// ---------------- التوصيل ----------------

export function quoteForState(state, { zoneId, distanceKm = 0, orderSubtotal = 0 }) {
    const zone = (state.zones || []).find(z => z.id === zoneId) || (state.zones || [])[0];
    return quoteDelivery({ zone, distanceKm, orderSubtotal, settings: settingsOf(state).delivery });
}

export function assignDelivery(state, { deliveryId, driverId = null, by = 'dispatcher' }) {
    const next = cloneState(state);
    const delivery = next.deliveries.find(d => d.id === deliveryId);
    if (!delivery) throw new Error('التوصيل غير موجود');
    if (!canTransition(delivery.status, 'assigned') && delivery.status !== 'failed') {
        throw new Error('لا يمكن إسناد هذا التوصيل في حالته الحالية');
    }
    let driver = null;
    if (driverId) {
        driver = next.drivers.find(d => d.id === driverId);
        if (!driver) throw new Error('السائق غير موجود');
    } else {
        const pick = assignDriver(next.deliveries, next.drivers, { zoneId: delivery.zoneId });
        if (!pick.driver) throw new Error(pick.reason);
        driver = pick.driver;
    }
    delivery.driverId = driver.id;
    delivery.status = 'assigned';
    delivery.assignedAt = new Date().toISOString();
    const idx = next.drivers.findIndex(d => d.id === driver.id);
    next.drivers[idx] = {
        ...next.drivers[idx],
        activeDeliveries: (next.drivers[idx].activeDeliveries || 0) + 1,
        status: 'busy'
    };
    audit(next, { action: 'delivery.assign', entity: 'delivery', entityId: delivery.id, by, detail: `→ ${driver.name}` });
    return { state: next, delivery, driver };
}

export function updateDeliveryStatus(state, { deliveryId, status, note = '', by = 'driver', now = new Date() }) {
    const next = cloneState(state);
    const delivery = next.deliveries.find(d => d.id === deliveryId);
    if (!delivery) throw new Error('التوصيل غير موجود');
    if (!canTransition(delivery.status, status)) throw new Error(`انتقال غير مسموح: ${delivery.status} → ${status}`);

    delivery.status = status;
    delivery.updatedAt = new Date(now).toISOString();
    if (note) delivery.notes = note;
    let journal = null;
    let commission = null;

    if (status === 'delivered') {
        delivery.deliveredAt = new Date(now).toISOString();
        const settings = settingsOf(next);
        commission = driverCommission(delivery, settings.delivery);
        delivery.commission = commission.commission;
        delivery.tip = settings.delivery.tipGoesToDriver === false ? 0 : delivery.tip;
        delivery.tipPayout = commission.tip;
        delivery.payoutTotal = commission.payout;
        delivery.cashCollected = delivery.cod
            ? Math.max(0, Math.round((Number(delivery.orderTotal) || 0) - (Number(delivery.cashRefunded) || 0)))
            : 0;

        // عمولة السائق: مصروف مقابل التزام.
        // البقشيش سبق أن قُيّد التزاماً عند البيع، فلا نكرّر تحميله كمصروف.
        if (commission.commission > 0) {
            next.counters.journal = (next.counters.journal || 0) + 1;
            journal = createJournal({
                date: now,
                memo: `عمولة توصيل ${delivery.number}`,
                lines: journalForDriverCommission({ amount: commission.commission }),
                refType: 'delivery',
                refId: delivery.id,
                branchId: delivery.branchId,
                createdBy: by
            });
            journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
            next.journals.push(journal);
            delivery.commissionJournalId = journal.id;
        }
        if (delivery.driverId) {
            const idx = next.drivers.findIndex(d => d.id === delivery.driverId);
            if (idx >= 0) {
                const driver = next.drivers[idx];
                const remaining = Math.max(0, (driver.activeDeliveries || 0) - 1);
                next.drivers[idx] = {
                    ...driver,
                    activeDeliveries: remaining,
                    status: remaining > 0 ? 'busy' : 'available',
                    deliveriesToday: (driver.deliveriesToday || 0) + 1,
                    cashOnHand: (driver.cashOnHand || 0) + (delivery.cashCollected || 0),
                    earningsPending: (driver.earningsPending || 0) + (commission?.payout || 0)
                };
            }
            // كاش السائق: تحويل ذمة الطلب من عهدة السائق إلى النقدية عند التسليم
            // (يتم في تسوية التحصيل — انظر settleDriverCash)
        }
    }
    if (status === 'failed' && delivery.driverId) {
        const idx = next.drivers.findIndex(d => d.id === delivery.driverId);
        if (idx >= 0) {
            const driver = next.drivers[idx];
            const remaining = Math.max(0, (driver.activeDeliveries || 0) - 1);
            next.drivers[idx] = { ...driver, activeDeliveries: remaining, status: remaining ? 'busy' : 'available' };
        }
    }
    audit(next, { action: 'delivery.status', entity: 'delivery', entityId: delivery.id, by, detail: status });
    return { state: next, delivery, journal, commission };
}

/** تسوية نقد السائق: يسلّم المبلغ للمطعم وتُقفل عهدته */
export function settleDriverCash(state, { driverId, amount, by = 'accountant', now = new Date() }) {
    const next = cloneState(state);
    const idx = next.drivers.findIndex(d => d.id === driverId);
    if (idx < 0) throw new Error('السائق غير موجود');
    const driver = next.drivers[idx];
    const value = Math.max(0, Math.round(Number(amount) || 0));
    const cashOnHand = Math.round(Number(driver.cashOnHand) || 0);
    if (value > cashOnHand) throw new Error('المبلغ أكبر من نقد العهدة');

    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: now,
        memo: `تسوية عهدة ${driver.name}`,
        lines: [
            { account: ACCOUNTS.CASH, debit: value, credit: 0, memo: 'تحصيل من السائق' },
            { account: ACCOUNTS.DRIVER_CASH, debit: 0, credit: value, memo: 'إقفال عهدة' }
        ],
        refType: 'driver_settlement',
        refId: driver.id,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
    next.journals.push(journal);

    next.drivers[idx] = {
        ...driver,
        cashOnHand: cashOnHand - value,
        lastSettlementAt: new Date(now).toISOString(),
        settledTotal: (driver.settledTotal || 0) + value
    };
    audit(next, { action: 'driver.settle', entity: 'driver', entityId: driver.id, by, detail: `${value / 100}` });
    return { state: next, driver: next.drivers[idx], journal };
}

/** دفع مستحقات عمولات سائق */
export function payDriverCommission(state, { driverId, amount = null, by = 'accountant', method = 'cash', now = new Date() }) {
    const next = cloneState(state);
    const idx = next.drivers.findIndex(d => d.id === driverId);
    if (idx < 0) throw new Error('السائق غير موجود');
    const driver = next.drivers[idx];
    const due = Math.round(Number(driver.earningsPending) || 0);
    const value = Math.min(due, Math.max(0, Math.round(Number(amount == null ? due : amount) || 0)));
    if (value <= 0) throw new Error('لا توجد مستحقات');
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: now,
        memo: `صرف عمولات ${driver.name}`,
        lines: [
            { account: ACCOUNTS.DRIVER_COMMISSION_PAYABLE, debit: value, credit: 0, memo: 'صرف مستحقات' },
            { account: method === 'bank' ? ACCOUNTS.BANK : ACCOUNTS.CASH, debit: 0, credit: value, memo: 'دفع' }
        ],
        refType: 'driver_payout',
        refId: driver.id,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
    next.journals.push(journal);
    next.drivers[idx] = { ...driver, earningsPending: due - value, paidTotal: (driver.paidTotal || 0) + value };
    return { state: next, driver: next.drivers[idx], journal };
}

// ---------------- إقفال الفترة ----------------

export function settleVat(state, { from, to, by = 'accountant', now = new Date() }) {
    const next = cloneState(state);
    // الإقفال تراكمي على كل القيود السارية، لا على فترة الواجهة؛ القيود
    // الملغاة/المسودات لا تدخل في رصيد الضريبة.
    const journals = (next.journals || []).filter(j => j && j.status !== 'void' && j.status !== 'draft');
    const outputVat = sum(journals.flatMap(j => j.lines || []).filter(l => l.account === ACCOUNTS.VAT_OUTPUT).map(l => (l.credit || 0) - (l.debit || 0)));
    const inputVat = sum(journals.flatMap(j => j.lines || []).filter(l => l.account === ACCOUNTS.VAT_INPUT).map(l => (l.debit || 0) - (l.credit || 0)));
    if (outputVat === 0 && inputVat === 0) throw new Error('لا توجد ضريبة لإقفالها');
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: now,
        memo: `إقفال ضريبة القيمة المضافة حتى ${dayKey(now)}`,
        lines: journalForVatSettlement({ outputVat, inputVat }),
        refType: 'vat_settlement',
        refId: null,
        createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, new Date(now).getFullYear());
    next.journals.push(journal);
    audit(next, { action: 'vat.settle', entity: 'journal', entityId: journal.id, by, detail: `${outputVat - inputVat}` });
    const due = outputVat - inputVat;
    return { state: next, journal, outputVat, inputVat, due, amount: due };
}

// ---------------- أدوات التقارير ----------------

export function branchPerformance(state, { from, to } = {}) {
    return (state.branches || []).map(branch => {
        const sales = (state.sales || []).filter(s => s.branchId === branch.id && s.status !== 'void')
            .filter(s => {
                const at = new Date(s.createdAt);
                if (from && at < new Date(from)) return false;
                if (to && at > new Date(to)) return false;
                return true;
            });
        const revenue = sum(sales.map(s => s.total));
        const cost = sum(sales.map(s => s.costTotal || 0));
        const deliveries = (state.deliveries || []).filter(d => d.branchId === branch.id);
        const sessions = (state.sessions || []).filter(s => s.branchId === branch.id);
        const stockValue = sum((state.levels || []).filter(l => l.branchId === branch.id).map(l => l.qty * l.avgCost));
        return {
            branch,
            revenue,
            cost,
            profit: revenue - cost,
            marginPct: revenue ? ((revenue - cost) / revenue) * 100 : 0,
            orders: sales.length,
            avgTicket: sales.length ? Math.round(revenue / sales.length) : 0,
            deliveryOrders: deliveries.length,
            openSessions: sessions.filter(s => s.status === 'open').length,
            stockValue
        };
    }).sort((a, b) => b.revenue - a.revenue);
}

export function dashboardMetrics(state, { from, to, branchId = null } = {}) {
    const sales = (state.sales || []).filter(s => s.status !== 'void')
        .filter(s => !branchId || s.branchId === branchId)
        .filter(s => {
            const at = new Date(s.createdAt);
            if (from && at < new Date(from)) return false;
            if (to && at > new Date(to)) return false;
            return true;
        });
    const revenue = sum(sales.map(s => s.total));
    const cost = sum(sales.map(s => s.costTotal || 0));
    const tax = sum(sales.map(s => s.taxTotal || 0));
    const discounts = sum(sales.map(s => s.discountTotal || 0));
    const orders = sales.length;
    const guests = sum(sales.map(s => (s.items || []).reduce((a, i) => a + (i.qty || 0), 0)));
    const lowStock = (state.items || []).filter(i => {
        const levels = (state.levels || [])
            .filter(l => l.itemId === i.id && (!branchId || l.branchId === branchId));
        const qty = levels.reduce((total, l) => total + (Number(l.qty) || 0), 0);
        return levels.length > 0 && i.reorderPoint && qty <= i.reorderPoint;
    }).length;
    const openDeliveries = (state.deliveries || []).filter(d => ['pending', 'assigned', 'picked_up', 'on_the_way'].includes(d.status) && (!branchId || d.branchId === branchId)).length;
    return {
        revenue,
        cost,
        grossProfit: revenue - cost,
        marginPct: revenue ? ((revenue - cost) / revenue) * 100 : 0,
        tax,
        discounts,
        orders,
        avgTicket: orders ? Math.round(revenue / orders) : 0,
        itemsSold: guests,
        lowStock,
        openDeliveries,
        customers: (state.customers || []).length,
        loyaltyPoints: (state.customers || []).reduce((a, c) => a + (c.points || 0), 0),
        stockValue: sum((state.levels || []).filter(l => !branchId || l.branchId === branchId).map(l => l.qty * l.avgCost))
    };
}

export { tierFor, pointsForDiscount, marginAnalysis };
