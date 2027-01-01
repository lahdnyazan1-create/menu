// ============================================================
//  Lamsa — المخطط العلائقي التشغيلي (SQLite source of truth)
//  ------------------------------------------------------------
//  * كل مخزن تشغيلي له جدول حقيقي، وليس سجلاً داخل docs.
//  * الحقول القابلة للاستعلام أعمدة صريحة؛ الحقول التوسعية فقط
//    تُحفظ في extra (JSON) ولا تُستخدم كمصدر للحقيقة.
//  * المصفوفات التشغيلية الأساسية (سطور الفاتورة، الدفع، القيد،
//    أمر الشراء، الوصفة، الرواتب، السلف، تذاكر المطبخ) جداول أبناء.
//  * الهوية doc_id محفوظة كما هي؛ والمفاتيح الطبيعية (وصفة/رصيد/حساب)
//    تُشتق من docIdFor بدل إسقاطها.
//  * docs يُستبدل بـ VIEW توافقي مشتق من هذه الجداول — للقراءة فقط.
// ============================================================

import { docIdFor } from '../js/ops/core/doc-id.js';
import { canonicalJson } from '../js/ops/core/canonical-json.js';

export const RELATIONAL_MIGRATION_ID = '007-relational-core';
export const LEGACY_TABLE = 'legacy_docs_v5';

const RESERVED = new Set([
    'all', 'and', 'as', 'asc', 'between', 'by', 'case', 'cast', 'check', 'collate', 'commit',
    'constraint', 'create', 'cross', 'current', 'default', 'deferrable', 'delete', 'desc',
    'distinct', 'drop', 'else', 'end', 'escape', 'except', 'exists', 'filter', 'for', 'foreign',
    'from', 'full', 'glob', 'group', 'having', 'in', 'index', 'inner', 'insert', 'intersect',
    'into', 'is', 'isnull', 'join', 'key', 'left', 'like', 'limit', 'natural', 'not', 'notnull',
    'null', 'offset', 'on', 'or', 'order', 'outer', 'over', 'primary', 'references', 'returning',
    'right', 'rollback', 'row', 'rows', 'select', 'set', 'table', 'then', 'to', 'transaction',
    'trigger', 'union', 'unique', 'update', 'using', 'values', 'view', 'when', 'where', 'window', 'with'
]);

const ALIASES = Object.freeze({ order: 'order_num', by: 'by_actor', from: 'from_value', to: 'to_value', key: 'key_value', group: 'group_value' });

const BOOLEAN_FIELDS = new Set([
    'active', 'hasSizes', 'hasExtras', 'soldOut', 'available', 'hasRecipe',
    'system', 'stackable', 'primary', 'ssl', 'isDefault', 'cod', 'cancelled', 'waived', 'taxable', 'builtin', 'totalsStored', 'waivable', 'autoApply'
]);
const INTEGER_FIELDS = new Set(['guestCount', 'paymentTermsDays', 'salesCount', 'ordersCount', 'visits', 'maxConcurrent', 'activeDeliveries', 'deliveriesToday', 'maxUses', 'uses', 'perCustomerLimit', 'durationMinutes', 'partySize', 'capacity', 'printSeq', 'copies', 'width', 'port', 'seq', 'version']);
const REAL_FIELDS = new Set([
    'qty', 'balanceAfter', 'quantity', 'receivedQty', 'yieldQty', 'packagingQty', 'rating', 'overheadPct',
    'targetMarginPct', 'commissionPct', 'wastePct', 'laborMinutes', 'laborRatePerHour',
    'durationMinutes', 'perKm', 'pct', 'percent', 'rate', 'capacity', 'x', 'y', 'w', 'h'
]);
const MONEY_FIELDS = new Set([
    'amount', 'total', 'subtotal', 'vat', 'tax', 'taxTotal', 'taxRate', 'price', 'unitPrice',
    'unitCost', 'avgCost', 'cost', 'costTotal', 'fee', 'feeTotal', 'costFeeTotal', 'deliveryFee',
    'serviceCharge', 'tip', 'tipBack', 'taxBack', 'discount', 'discountTotal', 'gross', 'net',
    'salary', 'allowances', 'salaryMonthly', 'salaryAllowances', 'advanceDeduction', 'advanceOutstanding', 'advanceOutstanding', 'creditLimit', 'creditBalance', 'balance', 'prepaidBalance',
    'openingFloat', 'countedCash', 'expectedCash', 'variance', 'cashIn', 'cashOut', 'cashOnHand',
    'earningsPending', 'paid', 'paidAmount', 'remaining', 'change', 'due', 'debit', 'credit',
    'points', 'totalSpend', 'totalSaved', 'value', 'openingBalance', 'baseFee',
    'perKm', 'minOrder', 'freeAbove', 'maxDiscount', 'commission', 'orderTotal', 'deliveryFee'
]);
const TEXT_FIELDS = new Set([
    'id', 'number', 'code', 'name', 'status', 'role', 'type', 'normal', 'memo', 'note', 'notes',
    'reason', 'detail', 'address', 'phone', 'email', 'date', 'at', 'createdAt', 'updatedAt',
    'deletedAt', 'paidAt', 'closedAt', 'openedAt', 'assignedAt', 'deliveredAt', 'startedAt',
    'readyAt', 'servedAt', 'cancelledAt', 'reopenedAt', 'expectedAt', 'receivedAt', 'dueDate',
    'expiresAt', 'lastVisitAt', 'lastEarnAt', 'birthday', 'verifiedAt', 'shiftEndsAt', 'joinedAt', 'approvedAt',
    'journalId', 'branchId', 'supplierId', 'customerId', 'driverId', 'sessionId', 'tableId',
    'tableSessionId', 'reservationId', 'saleId', 'productId', 'itemId', 'employeeId', 'memberId',
    'categoryId', 'cat', 'zoneId', 'parentId', 'costCenterId', 'glAccount', 'account', 'accountCode',
    'method', 'methodLabel', 'channel', 'source', 'station', 'sku', 'unit', 'storage', 'size',
    'currency', 'tenantId', 'orderId', 'sourceOrderId', 'dedupeKey', 'idempotencyKey', 'token',
    'fingerprint', 'refType', 'refId', 'createdBy', 'updatedBy', 'by', 'cashier', 'waiter',
    'customerName', 'customerPhone', 'employeeName', 'memberName', 'driverName', 'tableNumber',
    'tableName', 'saleNumber', 'reasonCode', 'place', 'shape', 'color', 'vehicle', 'host',
    'commissionModel', 'tier', 'terms', 'couponCode', 'deliveryZone', 'paymentMethod', 'offsetAccount', 'accountRef', 'reference', 'ref', 'externalId', 'matchType', 'matchReason', 'matchedBy', 'direction', 'refType', 'sourceCenterId', 'provider'
]);

function snake(value) {
    return String(value)
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[^A-Za-z0-9_]/g, '_')
        .toLowerCase();
}

export function columnName(field) {
    const raw = String(field);
    if (ALIASES[raw]) return ALIASES[raw];
    const base = snake(raw);
    if (!base) return 'value';
    if (/^[0-9]/.test(base) || RESERVED.has(base)) return `f_${base}`;
    return base;
}

export function columnType(field, { money = true } = {}) {
    if (money && MONEY_FIELDS.has(field)) return 'INTEGER';
    if (BOOLEAN_FIELDS.has(field)) return 'INTEGER';
    if (INTEGER_FIELDS.has(field)) return 'INTEGER';
    if (REAL_FIELDS.has(field)) return 'REAL';
    if (TEXT_FIELDS.has(field)) return 'TEXT';
    return 'ANY';
}


// فهارس مقصودة فقط: مسارات POS/التقارير/الاستعلام اليومي، لا فهرس لكل حقل.
const INDEXED_FIELDS = Object.freeze({
    sales: ['branch_id', 'created_at', 'customer_id', 'status'],
    sale_lines: ['product_id'],
    stock_moves: ['item_id', 'at', 'branch_id', 'ref_id'],
    inventory_levels: ['item_id'],
    journals: ['date', 'branch_id'],
    journal_lines: ['account'],
    customers: ['phone', 'last_visit_at'],
    products: ['cat', 'category_id'],
    purchase_orders: ['supplier_id', 'branch_id', 'status'],
    deliveries: ['branch_id', 'status', 'driver_id'],
    kitchen_tickets: ['branch_id', 'status', 'table_session_id'],
    reservations: ['branch_id', 'date', 'status'],
    table_sessions: ['table_id', 'branch_id', 'status'],
    payments: ['sale_id', 'branch_id', 'at'],
    refunds: ['sale_id', 'branch_id', 'at'],
    sessions: ['branch_id', 'opened_at'],
    employee_advances: ['employee_id', 'status', 'branch_id'],
    payroll_runs: ['branch_id', 'month', 'status'],
    expenses: ['branch_id', 'date', 'account_code'],
    dining_tables: ['branch_id', 'zone_id']
});

const child = (field, table, fields = [], { kind = 'objects', value = null, parentTable = null, nested = null } = {}) =>
    ({ field, table, fields, kind, value, parentTable, nested });

const entry = (table, fields, { children = {}, flatten = null, unique = [], checks = [], order = 100 } = {}) =>
    ({ table, fields, children, flatten, unique, checks, order });

const SALE_FEE_FIELDS = ['code', 'name', 'amount', 'type', 'account', 'id', 'kind', 'method', 'value', 'taxable', 'builtin', 'totalsStored', 'waivable', 'autoApply', 'taxAmount'];

export const STORE_SCHEMA = Object.freeze({
    branches: entry('branches', ['name', 'code', 'address', 'phone', 'activeDeliveries', 'warehouse', 'active', 'managerId', 'createdAt', 'updatedAt'], { order: 10 }),
    members: entry('members', ['name', 'role', 'active', 'email', 'phone', 'salary', 'allowances', 'salaryMonthly', 'salaryAllowances', 'commissionPct', 'branchIds', 'createdAt', 'updatedAt'], {
        order: 20,
        children: { branchIds: child('branchIds', 'member_branches', [], { kind: 'values', value: 'branch_id' }) }
    }),
    categories: entry('categories', ['name', 'order', 'active', 'updatedAt'], { order: 30 }),
    products: entry('products', ['name', 'cat', 'categoryId', 'hasSizes', 'hasExtras', 'desc', 'img', 'badge', 'station', 'active', 'available', 'soldOut', 'sku', 'unit', 'order', 'hasRecipe', 'recipeUpdatedAt', 'popularity', 'createdAt', 'cost'], {
        order: 40,
        children: {
            prices: child('prices', 'product_prices', ['size', 'price'], { kind: 'map' }),
            extras: child('extras', 'product_extras', ['name', 'price'])
        }
    }),
    items: entry('items', ['name', 'unit', 'unitCost', 'category', 'parLevel', 'reorderPoint', 'shelfLifeDays', 'storage', 'supplierId', 'sku', 'active', 'packSize', 'notes', 'createdAt', 'updatedAt'], { order: 45 }),
    levels: entry('inventory_levels', ['branchId', 'itemId', 'qty', 'avgCost', 'updatedAt'], { order: 50 }),
    stockMoves: entry('stock_moves', ['itemId', 'branchId', 'type', 'qty', 'unitCost', 'value', 'refType', 'refId', 'note', 'by', 'at', 'balanceAfter', 'createdAt'], { order: 55 }),
    suppliers: entry('suppliers', ['name', 'phone', 'terms', 'rating', 'email', 'address', 'active', 'balance', 'openingBalance', 'prepaidBalance', 'notes', 'createdAt', 'updatedAt'], {
        order: 60,
        children: { prepaidLedger: child('prepaidLedger', 'supplier_prepayments', ['id', 'token', 'fingerprint', 'type', 'amount', 'balance', 'journalId', 'at', 'date', 'memo', 'by']) }
    }),
    purchaseOrders: entry('purchase_orders', ['number', 'supplierId', 'branchId', 'subtotal', 'vat', 'total', 'status', 'expectedAt', 'notes', 'createdBy', 'createdAt', 'receivedAt', 'journalId', 'paid'], {
        order: 70,
        children: { lines: child('lines', 'purchase_order_lines', ['itemId', 'qty', 'unitCost', 'taxPct', 'receivedQty']) },
        unique: [['number']]
    }),
    fees: entry('fees', ['code', 'name', 'description', 'kind', 'method', 'value', 'active', 'startDate', 'endDate', 'account', 'offsetAccount', 'minSubtotal', 'maxSubtotal', 'minAmount', 'maxAmount', 'order', 'waivable', 'autoApply', 'taxable', 'system', 'updatedAt'], {
        order: 75,
        children: {
            branches: child('branches', 'fee_branches', [], { kind: 'values', value: 'value' }),
            channels: child('channels', 'fee_channels', [], { kind: 'values', value: 'value' })
        }
    }),
    employeeAdvances: entry('employee_advances', ['number', 'employeeId', 'employeeName', 'amount', 'reason', 'status', 'date', 'dueDate', 'approvedBy', 'approvedAt', 'paidAt', 'paymentAccount', 'journalId', 'branchId', 'notes', 'budget', 'createdAt', 'updatedAt'], {
        order: 80,
        children: { settlements: child('settlements', 'advance_settlements', ['number', 'advanceId', 'employeeId', 'amount', 'method', 'methodLabel', 'account', 'date', 'at', 'notes', 'by', 'approvedBy', 'status', 'journalId', 'payrollRunId', 'cancelledAt', 'cancelledBy', 'cancelledReason', 'token', 'fingerprint']) },
        unique: [['number']]
    }),
    payrollRuns: entry('payroll_runs', ['number', 'month', 'branchId', 'status', 'paidAt', 'journalId', 'paidAmount', 'remaining', 'createdAt', 'createdBy', 'token'], {
        order: 85,
        children: { rows: child('rows', 'payroll_lines', ['memberId', 'memberName', 'role', 'salary', 'allowances', 'gross', 'advanceDeduction', 'advanceOutstanding', 'net'], { nested: { field: 'deductions', table: 'payroll_deductions', fields: ['advanceId', 'advanceNumber', 'amount'] } }) },
        unique: [['number']]
    }),
    financialAccounts: entry('financial_accounts', ['code', 'name', 'kind', 'glAccount', 'currency', 'system', 'branchId', 'active', 'openingBalance', 'provider', 'accountRef', 'notes', 'createdBy', 'createdAt', 'updatedAt'], { order: 90 }),
    financialTransfers: entry('financial_transfers', ['number', 'kind', 'fromAccountId', 'toAccountId', 'fromAccountName', 'toAccountName', 'amount', 'fee', 'total', 'currency', 'date', 'branchId', 'reference', 'reason', 'status', 'createdBy', 'approvedBy', 'cancelledBy', 'createdAt', 'updatedAt', 'postedAt', 'notes', 'journalId', 'pendingJournalId', 'reversalJournalId', 'token', 'fingerprint'], { order: 95 }),
    reconciliations: entry('reconciliations', ['accountId', 'accountName', 'from', 'to', 'openingBalance', 'status', 'notes', 'createdBy', 'createdAt', 'updatedAt', 'closedAt', 'closedBy'], {
        order: 96,
        children: {
            rows: child('rows', 'reconciliation_rows', ['id', 'date', 'description', 'amount', 'direction', 'balance', 'ref', 'externalId', 'status', 'matchType', 'matchReason', 'matchedBy', 'matchedAt', 'difference', 'varianceId']),
            internals: child('internals', 'reconciliation_internals', ['id', 'journalId', 'date', 'description', 'amount', 'direction', 'ref', 'refType', 'status', 'matchedAt', 'matchedExternalId']),
            importErrors: child('importErrors', 'reconciliation_import_errors', [], { kind: 'values', value: 'value' })
        }
    }),
    financialPeriods: entry('financial_periods', ['from', 'to', 'status', 'closedAt', 'closedBy', 'reason', 'exceptionReason', 'exceptionApprovedBy', 'reopenedAt', 'reopenedBy', 'reopenReason', 'notes'], { order: 97 }),
    costCenters: entry('cost_centers', ['code', 'name', 'parentId', 'branchId', 'active', 'notes', 'createdAt'], { order: 98 }),
    costAllocations: entry('cost_allocations', ['sourceCenterId', 'method', 'from', 'to', 'notes', 'createdAt', 'createdBy'], {
        order: 99,
        children: { targets: child('targets', 'cost_allocation_targets', ['costCenterId', 'value', 'weight']) }
    }),
    recipes: entry('recipes', ['productId', 'name', 'yieldQty', 'packagingItemId', 'packagingQty', 'laborMinutes', 'laborRatePerHour', 'overheadPct', 'targetMarginPct', 'active', 'updatedAt'], {
        order: 100,
        children: { lines: child('lines', 'recipe_lines', ['itemId', 'qty', 'wastePct', 'unit', 'note']) }
    }),
    accounts: entry('accounts', ['code', 'name', 'type', 'normal', 'system', 'active'], { order: 105 }),
    journals: entry('journals', ['date', 'memo', 'refType', 'refId', 'branchId', 'createdBy', 'status', 'createdAt'], {
        order: 110,
        children: { lines: child('lines', 'journal_lines', ['account', 'debit', 'credit', 'memo', 'branchId', 'costCenterId']) }
    }),
    sales: entry('sales', ['number', 'branchId', 'sessionId', 'channel', 'table', 'tableId', 'guestCount', 'reservationId', 'tableSessionId', 'customerId', 'customerName', 'customerPhone', 'subtotal', 'discountTotal', 'couponCode', 'serviceCharge', 'deliveryFee', 'tip', 'feeTotal', 'costFeeTotal', 'taxRate', 'taxMode', 'taxTotal', 'total', 'costTotal', 'paid', 'change', 'due', 'status', 'loyaltyEarned', 'loyaltyRedeemedPoints', 'loyaltyRedeemedValue', 'driverId', 'deliveryZone', 'notes', 'cashier', 'dueDate', 'paymentTermsDays', 'createdAt', 'paidAt', 'journalId'], {
        order: 120,
        children: {
            items: child('items', 'sale_lines', ['productId', 'name', 'qty', 'unitPrice', 'size', 'gross', 'discount', 'total', 'cost', 'note'], { nested: { field: 'modifiers', table: 'sale_line_modifiers', fields: ['name', 'price', 'qty', 'group', 'id'] } }),
            payments: child('payments', 'sale_payments', ['method', 'amount', 'tendered', 'change', 'reference', 'ref', 'status', 'at']),
            fees: child('fees', 'sale_fees', SALE_FEE_FIELDS, { parentTable: 'sale_fees' }),
            costFees: child('costFees', 'sale_fees', SALE_FEE_FIELDS, { parentTable: 'sale_fees' }),
            waivedFees: child('waivedFees', 'sale_fees', SALE_FEE_FIELDS, { parentTable: 'sale_fees' }),
            discountBreakdown: child('discountBreakdown', 'sale_discount_breakdown', [], { kind: 'map' })
        },
        unique: [['number']],
        checks: ['CHECK (total IS NULL OR total >= 0)']
    }),
    payments: entry('payments', ['saleId', 'branchId', 'method', 'amount', 'tendered', 'change', 'status', 'at', 'createdAt', 'by', 'reference', 'journalId', 'customerId'], { order: 125 }),
    refunds: entry('refunds', ['saleId', 'branchId', 'amount', 'taxBack', 'tipBack', 'reason', 'status', 'at', 'by', 'journalId', 'method', 'createdAt'], { order: 130 }),
    customers: entry('customers', ['name', 'phone', 'email', 'address', 'birthday', 'points', 'totalSpend', 'visits', 'ordersCount', 'totalSaved', 'tier', 'creditLimit', 'creditBalance', 'paymentTermsDays', 'createdAt', 'lastVisitAt', 'lastEarnAt', 'lastBirthdayRewardYear', 'source', 'notes'], {
        order: 140,
        children: {
            couponUses: child('couponUses', 'customer_coupon_uses', [], { kind: 'map' }),
            tags: child('tags', 'customer_tags', [], { kind: 'values', value: 'value' })
        }
    }),
    coupons: entry('coupons', ['code', 'type', 'value', 'minSubtotal', 'maxDiscount', 'maxUses', 'uses', 'active', 'stackable', 'expiresAt', 'perCustomerLimit', 'description', 'createdAt', 'updatedAt'], { order: 145 }),
    drivers: entry('drivers', ['name', 'phone', 'vehicle', 'status', 'active', 'maxConcurrent', 'activeDeliveries', 'rating', 'cashOnHand', 'earningsPending', 'deliveriesToday', 'shiftEndsAt', 'commissionModel', 'joinedAt', 'zoneIds'], {
        order: 150,
        children: { zoneIds: child('zoneIds', 'driver_zones', [], { kind: 'values', value: 'zone_id' }) }
    }),
    deliveries: entry('deliveries', ['number', 'saleId', 'saleNumber', 'branchId', 'customerName', 'customerPhone', 'address', 'driverId', 'status', 'deliveryFee', 'orderTotal', 'paymentMethod', 'cod', 'tip', 'commission', 'createdAt', 'assignedAt', 'deliveredAt', 'zoneId', 'updatedAt'], { order: 160, unique: [['number']] }),
    sessions: entry('sessions', ['branchId', 'cashier', 'openedAt', 'closedAt', 'openingFloat', 'countedCash', 'expectedCash', 'variance', 'status', 'salesCount', 'cashIn', 'cashOut', 'notes', 'createdAt', 'updatedAt'], {
        order: 170,
        flatten: {
            field: 'totals',
            columns: {
                totalsCount: 'count', totalsGross: 'gross', totalsRefunds: 'refunds',
                totalsCashRefunds: 'cashRefunds', totalsNetSales: 'netSales', totalsCashSales: 'cashSales',
                totalsDriverCash: 'driverCash', totalsChangeGiven: 'changeGiven',
                totalsExpectedCash: 'expectedCash', totalsAvgTicket: 'avgTicket', totalsCashIn: 'cashIn',
                totalsCashOut: 'cashOut', totalsNet: 'net', totalsStored: 'stored'
            },
            maps: { byMethod: 'session_payment_methods' },
            extraColumn: 'totalsExtra'
        }
    }),
    diningZones: entry('dining_zones', ['branchId', 'name', 'color', 'order', 'active', 'createdAt', 'updatedAt'], { order: 175 }),
    diningTables: entry('dining_tables', ['branchId', 'zoneId', 'number', 'name', 'capacity', 'shape', 'x', 'y', 'w', 'h', 'status', 'active', 'createdAt', 'updatedAt'], { order: 180 }),
    tableSessions: entry('table_sessions', ['tableId', 'branchId', 'tableNumber', 'status', 'openedAt', 'closedAt', 'guests', 'guestCount', 'waiter', 'customerName', 'subtotal', 'total', 'saleId', 'reservationId', 'cancelReason', 'createdAt', 'updatedAt'], {
        order: 185,
        children: {
            lines: child('lines', 'table_session_lines', ['lineId', 'productId', 'name', 'qty', 'unitPrice', 'size', 'sentQty', 'note', 'status'], { nested: { field: 'modifiers', table: 'table_session_line_modifiers', fields: ['name', 'price', 'qty', 'group', 'id'] } }),
            kitchenTicketIds: child('kitchenTicketIds', 'table_session_kitchen_tickets', [], { kind: 'values', value: 'ticket_id' })
        }
    }),
    reservations: entry('reservations', ['number', 'branchId', 'tableId', 'tableNumber', 'customerName', 'phone', 'date', 'time', 'durationMinutes', 'partySize', 'status', 'notes', 'source', 'createdAt', 'createdBy'], { order: 190, unique: [['number']] }),
    kitchenTickets: entry('kitchen_tickets', ['number', 'tenantId', 'branchId', 'source', 'orderId', 'sourceOrderId', 'saleId', 'tableSessionId', 'tableId', 'tableNumber', 'tableName', 'waiter', 'customerName', 'guestCount', 'station', 'status', 'notes', 'dedupeKey', 'printSeq', 'idempotencyKey', 'createdBy', 'updatedBy', 'createdAt', 'startedAt', 'readyAt', 'servedAt', 'cancelledAt', 'cancelReason', 'reopenedAt', 'updatedAt'], {
        order: 195,
        children: { items: child('items', 'kitchen_ticket_items', ['lineId', 'productId', 'name', 'qty', 'note', 'station', 'status', 'cancelled', 'change'], { nested: { field: 'modifiers', table: 'kitchen_ticket_item_modifiers', fields: ['name', 'price', 'qty', 'group', 'id'] } }) },
        unique: [['number']]
    }),
    kitchenPrinters: entry('kitchen_printers', ['name', 'station', 'host', 'port', 'width', 'charset', 'active', 'isDefault', 'copies', 'createdAt', 'updatedAt'], { order: 200 }),
    zones: entry('delivery_zones', ['name', 'baseFee', 'perKm', 'minOrder', 'freeAbove', 'etaMinutes', 'active', 'branchId', 'createdAt', 'updatedAt'], { order: 152 }),
    expenses: entry('expenses', ['date', 'branchId', 'accountCode', 'amount', 'note', 'by', 'createdAt', 'journalId', 'supplierId'], { order: 115 }),
    domains: entry('domains', ['host', 'status', 'verifiedAt', 'ssl', 'primary', 'createdAt', 'updatedAt'], { order: 205 }),
    auditLog: entry('operational_audit', ['at', 'action', 'entity', 'entityId', 'by', 'detail'], { order: 210 })
});

export const STORE_ORDER = Object.values(STORE_SCHEMA)
    .slice()
    .sort((a, b) => a.order - b.order || a.table.localeCompare(b.table))
    .map(entry => Object.keys(STORE_SCHEMA).find(key => STORE_SCHEMA[key] === entry));

export function schemaFor(store) {
    return STORE_SCHEMA[store] || null;
}

export function isRelationalStore(store) {
    return store === 'settings' || store === 'tenant' || Boolean(STORE_SCHEMA[store]);
}

function typeFor(table, field) {
    if ((table === 'fees' || table === 'sale_fees') && field === 'value') return 'REAL';
    if (table === 'sessions' && /^totals[A-Z]/.test(field)) return 'INTEGER';
    return columnType(field);
}

function columnsFor(schema) {
    const seen = new Set(['doc_id']);
    const columns = [];
    for (const field of schema.fields || []) {
        if (field === 'id') continue;
        let name = columnName(field);
        if (seen.has(name)) name = `${name}_value`;
        seen.add(name);
        columns.push({ field, name, type: typeFor(schema.table, field) });
    }
    if (schema.flatten) {
        for (const [field, source] of Object.entries(schema.flatten.columns)) {
            columns.push({ field, name: columnName(field), type: typeFor(schema.table, field), flat: source });
        }
        columns.push({ field: schema.flatten.extraColumn, name: columnName(schema.flatten.extraColumn), type: 'TEXT', flatExtra: true });
    }
    return columns;
}

const COLUMN_CACHE = new WeakMap();
function cachedColumns(schema) {
    if (!COLUMN_CACHE.has(schema)) COLUMN_CACHE.set(schema, columnsFor(schema));
    return COLUMN_CACHE.get(schema);
}

function childColumns(definition) {
    return (definition.fields || []).map(field => ({ field, name: columnName(field), type: typeFor(definition.table, field) }));
}

function childMeta(schema, field) {
    const definition = schema.children?.[field];
    if (!definition) return null;
    const key = `${definition.table}:${field}`;
    if (!CHILD_CACHE.has(key)) {
        CHILD_CACHE.set(key, { ...definition, columns: childColumns(definition) });
    }
    return CHILD_CACHE.get(key);
}
const CHILD_CACHE = new Map();

const quote = value => `"${String(value).replace(/"/g, '""')}"`;
const sqlString = value => `'${String(value).replace(/'/g, "''")}'`;

function isPrimitive(value) {
    return value == null || ['string', 'number', 'boolean'].includes(typeof value);
}

function bindValue(value, type) {
    if (value === undefined) return null;
    if (value === null) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'number' && !Number.isFinite(value)) {
        throw Object.assign(new Error('قيمة رقمية غير منتهية لا يمكن حفظها'), { status: 400, code: 'INVALID_NUMBER' });
    }
    if (type === 'INTEGER' && typeof value === 'number') {
        const integer = Math.trunc(value);
        if (!Number.isSafeInteger(integer)) {
            throw Object.assign(new Error('قيمة عددية خارج نطاق SQLite الآمن'), { status: 400, code: 'INTEGER_OUT_OF_RANGE' });
        }
        return integer;
    }
    if (type === 'TEXT' && typeof value !== 'string') return JSON.stringify(value);
    return value;
}

/** إنشاء الجداول والفهارس (بدون view). */
export function createRelationalTables(db) {
    for (const store of STORE_ORDER) {
        const schema = STORE_SCHEMA[store];
        const columns = cachedColumns(schema);
        const defs = ['doc_id TEXT PRIMARY KEY'];
        for (const column of columns) defs.push(`${quote(column.name)} ${column.type}`);
        defs.push('record_deleted INTEGER NOT NULL DEFAULT 0');
        defs.push('record_version INTEGER NOT NULL DEFAULT 1');
        defs.push('record_seq INTEGER NOT NULL DEFAULT 0');
        defs.push('record_updated_at TEXT NOT NULL');
        defs.push('record_extra TEXT');
        defs.push('record_nulls TEXT');
        for (const check of schema.checks || []) defs.push(check);
        db.exec(`CREATE TABLE IF NOT EXISTS ${quote(schema.table)} (\n  ${defs.join(',\n  ')}\n)`);
        db.exec(`CREATE INDEX IF NOT EXISTS ${quote(`idx_${schema.table}_seq`)} ON ${quote(schema.table)}(record_seq)`);
        const indexFields = (INDEXED_FIELDS[schema.table] || [])
            .map(field => columns.find(column => column.name === field || column.field === field))
            .filter(Boolean);
        for (const column of indexFields) {
            db.exec(`CREATE INDEX IF NOT EXISTS ${quote(`idx_${schema.table}_${column.name}`)} ON ${quote(schema.table)}(${quote(column.name)})`);
        }
        for (const group of schema.unique || []) {
            const names = group.map(field => columns.find(column => column.field === field)?.name).filter(Boolean);
            if (names.length !== group.length) continue;
            db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${quote(`uq_${schema.table}_${names.join('_')}`)} ON ${quote(schema.table)}(${names.map(quote).join(', ')})`);
        }
        for (const [field, definition] of Object.entries(schema.children || {})) {
            const meta = childMeta(schema, field);
            const childDefs = [`parent_id TEXT NOT NULL REFERENCES ${quote(schema.table)}(doc_id) ON DELETE RESTRICT`, 'pos INTEGER NOT NULL'];
            if (meta.kind === 'values') {
                childDefs.push(`${quote(meta.value)} ${columnType(meta.value)}`);
            } else if (meta.kind === 'map') {
                childDefs.push('map_key TEXT NOT NULL');
                childDefs.push(`value ${columnType(field === 'prices' ? 'price' : 'value')}`);
            } else {
                for (const column of meta.columns) childDefs.push(`${quote(column.name)} ${column.type}`);
            }
            if (field === 'fees' || field === 'costFees' || field === 'waivedFees') childDefs.push('bucket TEXT NOT NULL');
            childDefs.push('extra TEXT');
            childDefs.push('nulls TEXT');
            const table = field === 'fees' || field === 'costFees' || field === 'waivedFees' ? 'sale_fees' : meta.table;
            childDefs.push(table === 'sale_fees' ? 'PRIMARY KEY(parent_id, bucket, pos)' : 'PRIMARY KEY(parent_id, pos)');
            if (table === 'journal_lines') {
                childDefs.push('CHECK (COALESCE(debit,0) >= 0 AND COALESCE(credit,0) >= 0)');
                childDefs.push('CHECK (NOT (COALESCE(debit,0) > 0 AND COALESCE(credit,0) > 0))');
            }
            if (table === 'sale_lines') childDefs.push('CHECK (qty IS NULL OR qty > 0)');
            if (table === 'sale_payments') childDefs.push('CHECK (amount IS NULL OR amount > 0)');
            if (table === 'purchase_order_lines') childDefs.push('CHECK (qty IS NULL OR qty > 0)');
            db.exec(`CREATE TABLE IF NOT EXISTS ${quote(table)} (\n  ${childDefs.join(',\n  ')}\n)`);
            db.exec(`CREATE INDEX IF NOT EXISTS ${quote(`idx_${table}_parent`)} ON ${quote(table)}(parent_id, pos)`);
            if (meta.nested) {
                const nested = meta.nested;
                const nestedDefs = [
                    'parent_id TEXT NOT NULL',
                    'parent_pos INTEGER NOT NULL',
                    'pos INTEGER NOT NULL',
                    ...nested.fields.map(field => `${quote(columnName(field))} ${columnType(field)}`),
                    'extra TEXT',
                    'nulls TEXT',
                    'PRIMARY KEY(parent_id, parent_pos, pos)',
                    `FOREIGN KEY(parent_id, parent_pos) REFERENCES ${quote(table)}(parent_id, pos) ON DELETE RESTRICT`
                ];
                db.exec(`CREATE TABLE IF NOT EXISTS ${quote(nested.table)} (\n  ${nestedDefs.join(',\n  ')}\n)`);
                db.exec(`CREATE INDEX IF NOT EXISTS ${quote(`idx_${nested.table}_parent`)} ON ${quote(nested.table)}(parent_id, parent_pos, pos)`);
            }
        }
        for (const table of Object.values(schema.flatten?.maps || {})) {
            db.exec(`CREATE TABLE IF NOT EXISTS ${quote(table)} (
                parent_id TEXT NOT NULL REFERENCES ${quote(schema.table)}(doc_id) ON DELETE RESTRICT,
                map_key TEXT NOT NULL,
                value ANY,
                PRIMARY KEY(parent_id, map_key)
            )`);
        }
    }
    // جداول مساعدة: إعدادات مرنة (مسموح JSON) + سجل الترحيل.
    db.exec(`CREATE TABLE IF NOT EXISTS app_state (
        store TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        data TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        seq INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(store, doc_id)
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_app_state_seq ON app_state(seq)');
    db.exec(`CREATE TABLE IF NOT EXISTS migration_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        migration_id TEXT NOT NULL,
        store TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT,
        at TEXT NOT NULL,
        UNIQUE(migration_id, store, doc_id)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS migration_runs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        schema_from INTEGER,
        schema_to INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        counts TEXT,
        sums TEXT,
        detail TEXT
    )`);
}

function jsonObjectExpression(schema) {
    const columns = cachedColumns(schema);
    const parts = [];
    const nullPaths = [];
    for (const column of columns) {
        if (column.flat || column.flatExtra) continue;
        parts.push(`${sqlString(column.field)}, ${BOOLEAN_FIELDS.has(column.field) ? `CASE WHEN ${quote(column.name)} IS NULL THEN NULL WHEN ${quote(column.name)} <> 0 THEN json('true') ELSE json('false') END` : quote(column.name)}`);
        nullPaths.push(`CASE WHEN ${quote(column.name)} IS NULL THEN ${sqlString(`$.${column.field}`)} ELSE ${sqlString('$.__none__')} END`);
    }
    let base = `json_patch(json_remove(json_object(${parts.join(', ')}), ${nullPaths.join(', ')}), COALESCE(NULLIF(record_extra, ''), '{}'))`;
    if (schema.flatten) {
        const flatColumns = columns.filter(column => column.flat);
        const flatParts = [];
        const flatNulls = [];
        for (const column of flatColumns) {
            flatParts.push(`${sqlString(column.flat)}, ${BOOLEAN_FIELDS.has(column.field) ? `CASE WHEN ${quote(column.name)} IS NULL THEN NULL WHEN ${quote(column.name)} <> 0 THEN json('true') ELSE json('false') END` : quote(column.name)}`);
            flatNulls.push(`CASE WHEN ${quote(column.name)} IS NULL THEN ${sqlString(`$.${column.flat}`)} ELSE ${sqlString('$.__none__')} END`);
        }
        const extraName = quote(columnName(schema.flatten.extraColumn));
        let flatObject = `json_patch(json_remove(json_object(${flatParts.join(', ')}), ${flatNulls.join(', ')}), COALESCE(NULLIF(${extraName}, ''), '{}'))`;
        for (const [field, table] of Object.entries(schema.flatten.maps || {})) {
            flatObject = `CASE WHEN EXISTS (SELECT 1 FROM ${quote(table)} WHERE parent_id = doc_id) THEN json_set(${flatObject}, ${sqlString(`$.${field}`)}, json((SELECT json_group_object(map_key, value) FROM ${quote(table)} WHERE parent_id = doc_id))) ELSE ${flatObject} END`;
        }
        const present = `${flatColumns.map(column => `${quote(column.name)} IS NOT NULL`).join(' OR ')} OR ${extraName} IS NOT NULL`;
        base = `CASE WHEN ${present} THEN json_set(${base}, ${sqlString(`$.${schema.flatten.field}`)}, json(${flatObject})) ELSE ${base} END`;
    }
    return `CASE WHEN record_nulls IS NOT NULL AND record_nulls <> '[]' THEN json_set(${base}, '$.__nulls', json(record_nulls)) ELSE ${base} END`;
}

function childJsonExpression(parentAlias, schema, field) {
    const definition = schema.children[field];
    const meta = childMeta(schema, field);
    if (definition.kind === 'values') {
        return `(SELECT json_group_array(v) FROM (SELECT ${quote(meta.value)} AS v FROM ${quote(meta.table)} WHERE parent_id = ${parentAlias}.doc_id ORDER BY pos))`;
    }
    if (definition.kind === 'map') {
        return `(SELECT json_group_object(map_key, value) FROM ${quote(meta.table)} WHERE parent_id = ${parentAlias}.doc_id)`;
    }
    const parts = [];
    const nullPaths = [];
    for (const column of meta.columns) {
        parts.push(`${sqlString(column.field)}, ${BOOLEAN_FIELDS.has(column.field) ? `CASE WHEN ${quote(column.name)} IS NULL THEN NULL WHEN ${quote(column.name)} <> 0 THEN json('true') ELSE json('false') END` : quote(column.name)}`);
        nullPaths.push(`CASE WHEN ${quote(column.name)} IS NULL THEN ${sqlString(`$.${column.field}`)} ELSE ${sqlString('$.__none__')} END`);
    }
    let obj = `json_patch(json_remove(json_object(${parts.join(', ')}), ${nullPaths.join(', ')}), COALESCE(NULLIF(extra, ''), '{}'))`;
    obj = `CASE WHEN nulls IS NOT NULL AND nulls <> '[]' THEN json_set(${obj}, '$.__nulls', json(nulls)) ELSE ${obj} END`;
    if (meta.nested) {
        const nested = meta.nested;
        const nestedParts = [];
        const nestedRemoves = [];
        for (const fieldName of nested.fields) {
            const name = columnName(fieldName);
            nestedParts.push(`${sqlString(fieldName)}, ${quote(name)}`);
            nestedRemoves.push(`CASE WHEN ${quote(name)} IS NULL THEN ${sqlString(`$.${fieldName}`)} ELSE ${sqlString('$.__none__')} END`);
        }
        let nestedObj = `json_patch(json_remove(json_object(${nestedParts.join(', ')}), ${nestedRemoves.join(', ')}), COALESCE(NULLIF(n.extra, ''), '{}'))`;
        nestedObj = `CASE WHEN n.nulls IS NOT NULL AND n.nulls <> '[]' THEN json_set(${nestedObj}, '$.__nulls', json(n.nulls)) ELSE ${nestedObj} END`;
        const nestedJson = `(SELECT json_group_array(json(v)) FROM (SELECT ${nestedObj} AS v FROM ${quote(nested.table)} n WHERE n.parent_id = ${parentAlias}.doc_id AND n.parent_pos = c.pos ORDER BY n.pos))`;
        obj = `CASE WHEN json_type(COALESCE(c.extra, '{}'), ${sqlString(`$.${nested.field}`)}) IS NOT NULL OR EXISTS (SELECT 1 FROM ${quote(nested.table)} nx WHERE nx.parent_id = ${parentAlias}.doc_id AND nx.parent_pos = c.pos) THEN json_set(${obj}, ${sqlString(`$.${nested.field}`)}, json(${nestedJson})) ELSE ${obj} END`;
    }
    const bucket = field === 'fees' || field === 'costFees' || field === 'waivedFees' ? ` WHERE c.parent_id = ${parentAlias}.doc_id AND c.bucket = ${sqlString(field)}` : ` WHERE c.parent_id = ${parentAlias}.doc_id`;
    return `(SELECT json_group_array(json(v)) FROM (SELECT ${obj} AS v FROM ${quote(meta.table)} c${bucket} ORDER BY c.pos))`;
}

function childPresence(alias, schema, field) {
    const definition = schema.children[field];
    const meta = childMeta(schema, field);
    const table = definition.table;
    const bucket = field === 'fees' || field === 'costFees' || field === 'waivedFees';
    const bucketClause = bucket ? ` AND bucket = ${sqlString(field)}` : '';
    return `(json_type(COALESCE(${alias}.record_extra, '{}'), ${sqlString(`$.${field}`)}) IS NOT NULL OR EXISTS (SELECT 1 FROM ${quote(table)} WHERE parent_id = ${alias}.doc_id${bucketClause}))`;
}

function docDataExpression(schema, alias) {
    let expression = jsonObjectExpression(schema);
    for (const field of Object.keys(schema.children || {})) {
        const withChild = `json_set(${expression}, ${sqlString(`$.${field}`)}, json(${childJsonExpression(alias, schema, field)}))`;
        expression = `CASE WHEN ${childPresence(alias, schema, field)} THEN ${withChild} ELSE ${expression} END`;
    }
    return `CASE WHEN ${alias}.record_deleted = 1 THEN NULL ELSE ${expression} END`;
}

/** إنشاء VIEW docs التوافقي فوق الجداول العلائقية (قراءة فقط). */
export function createDocsView(db) {
    const parts = [];
    for (const store of STORE_ORDER) {
        const schema = STORE_SCHEMA[store];
        parts.push(`SELECT ${sqlString(store)} AS store, doc_id AS id, ${docDataExpression(schema, 't')} AS data, record_version AS version, record_seq AS seq, record_deleted AS deleted, record_updated_at AS updated_at FROM ${quote(schema.table)} t`);
    }
    parts.push(`SELECT store AS store, doc_id AS id, CASE WHEN deleted = 1 THEN NULL ELSE data END AS data, version, seq, deleted, updated_at FROM app_state`);
    db.exec('DROP VIEW IF EXISTS docs');
    db.exec(`CREATE VIEW docs AS ${parts.join('\nUNION ALL\n')}`);
}

/** حذف كل الصفوف التابعة لمستند — set تعني استبدال الوثيقة بالكامل. */
function purgeChildRows(db, schema, docId) {
    // الجداول المتداخلة أولاً لأن FK إليها RESTRICT: لا CASCADE يحذف مستنداً محاسبياً.
    const tables = [];
    for (const definition of Object.values(schema.children || {})) {
        if (definition.nested) tables.push(definition.nested.table);
        tables.push(definition.table);
    }
    for (const table of Object.values(schema.flatten?.maps || {})) tables.push(table);
    for (const table of new Set(tables)) {
        db.prepare(`DELETE FROM ${quote(table)} WHERE parent_id = ?`).run(docId);
    }
}

/** كتابة مستند واحد داخل الجداول العلائقية. يجب أن تُستدعى داخل معاملة. */
export function writeDoc(db, store, id, payload, { version = 1, seq = 0, deleted = false, updatedAt = new Date().toISOString() } = {}) {
    if (!isRelationalStore(store)) {
        throw Object.assign(new Error(`مخزن غير معروف للمخطط العلائقي: ${store}`), { status: 400, code: 'UNKNOWN_STORE' });
    }
    if (store === 'settings' || store === 'tenant') {
        db.prepare(`INSERT INTO app_state(store, doc_id, data, version, seq, deleted, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(store, doc_id) DO UPDATE SET data = excluded.data, version = excluded.version,
              seq = excluded.seq, deleted = excluded.deleted, updated_at = excluded.updated_at`)
            .run(store, String(id), deleted ? null : JSON.stringify(payload ?? {}), Number(version), Number(seq), deleted ? 1 : 0, updatedAt);
        return;
    }
    const schema = STORE_SCHEMA[store];
    const columns = cachedColumns(schema);
    if (deleted) {
        const existing = db.prepare(`SELECT doc_id FROM ${quote(schema.table)} WHERE doc_id = ?`).get(String(id));
        if (existing) {
            db.prepare(`UPDATE ${quote(schema.table)}
                SET record_deleted = 1, record_version = ?, record_seq = ?, record_updated_at = ?
                WHERE doc_id = ?`).run(Number(version), Number(seq), updatedAt, String(id));
            purgeChildRows(db, schema, String(id));
            return;
        }
    }
    const data = { ...(payload || {}) };
    delete data.id;
    delete data.__nulls;
    const docId = String(id || docIdFor(store, data) || '').trim();
    if (!docId) throw Object.assign(new Error(`مستند بلا معرّف في ${store}`), { status: 400, code: 'MISSING_DOC_ID' });
    const values = new Map();
    const nullFields = [];
    const extra = new Map(Object.entries(data));
    for (const column of columns) {
        if (column.flat || column.flatExtra) continue;
        if (!Object.prototype.hasOwnProperty.call(data, column.field)) continue;
        const value = data[column.field];
        if (!isPrimitive(value)) continue;
        if (value === null) { nullFields.push(column.field); extra.delete(column.field); continue; }
        values.set(column.name, bindValue(value, column.type));
        extra.delete(column.field);
    }
    const flattenMaps = [];
    if (schema.flatten && data[schema.flatten.field] && typeof data[schema.flatten.field] === 'object' && !Array.isArray(data[schema.flatten.field])) {
        const source = { ...data[schema.flatten.field] };
        for (const column of columns.filter(entry => entry.flat)) {
            if (!Object.prototype.hasOwnProperty.call(source, column.flat)) continue;
            const value = source[column.flat];
            if (isPrimitive(value) && value !== null) values.set(column.name, bindValue(value, column.type));
            delete source[column.flat];
        }
        for (const [field, table] of Object.entries(schema.flatten.maps || {})) {
            const map = source[field];
            if (map && typeof map === 'object' && !Array.isArray(map)) {
                const entries = Object.entries(map).filter(([, value]) => isPrimitive(value));
                if (entries.length) {
                    flattenMaps.push({ table, entries });
                    delete source[field];
                }
            }
        }
        const leftover = Object.keys(source).length ? JSON.stringify(source) : null;
        values.set(columnName(schema.flatten.extraColumn), leftover);
        extra.delete(schema.flatten.field);
    }
    const childRows = [];
    for (const [field, definition] of Object.entries(schema.children || {})) {
        if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
        const value = data[field];
        if (value == null) continue;
        if (definition.kind === 'map') {
            if (typeof value !== 'object' || Array.isArray(value)) continue;
            const entries = Object.entries(value).filter(([, entryValue]) => isPrimitive(entryValue));
            if (!entries.length) continue; // {} يبقى في extra للحفاظ على وجود الحقل
            childRows.push({ field, definition, kind: 'map', entries });
            extra.delete(field);
        } else if (Array.isArray(value)) {
            if (!value.length) continue; // [] يبقى في extra
            childRows.push({ field, definition, kind: definition.kind, entries: value });
            extra.delete(field);
        }
    }
    for (const [field, value] of [...extra.entries()]) {
        if (value === null) { nullFields.push(field); extra.delete(field); }
    }
    const extraJson = extra.size ? JSON.stringify(Object.fromEntries(extra)) : null;
    const allColumns = ['doc_id', ...columns.map(column => quote(column.name)), 'record_deleted', 'record_version', 'record_seq', 'record_updated_at', 'record_extra', 'record_nulls'];
    const placeholders = allColumns.map(() => '?');
    const update = allColumns.filter(name => name !== 'doc_id').map(name => `${name} = excluded.${name}`).join(', ');
    db.prepare(`INSERT INTO ${quote(schema.table)}(${allColumns.join(', ')})
        VALUES(${placeholders.join(', ')})
        ON CONFLICT(doc_id) DO UPDATE SET ${update}`)
        .run(
            docId,
            ...columns.map(column => values.get(column.name) ?? null),
            deleted ? 1 : 0, Number(version), Number(seq), updatedAt, extraJson, nullFields.length ? JSON.stringify(nullFields) : null
        );
    // set = استبدال كامل: أي حقل تابع غير موجود/فارغ/null لا يترك صفوفاً قديمة.
    purgeChildRows(db, schema, docId);
    for (const { table, entries } of flattenMaps) {
        db.prepare(`DELETE FROM ${quote(table)} WHERE parent_id = ?`).run(docId);
        const insert = db.prepare(`INSERT INTO ${quote(table)}(parent_id, map_key, value) VALUES(?, ?, ?)`);
        for (const [key, value] of entries) insert.run(docId, String(key), bindValue(value, 'ANY'));
    }
    for (const childRow of childRows) {
        const meta = childMeta(schema, childRow.field);
        const table = childRow.field === 'fees' || childRow.field === 'costFees' || childRow.field === 'waivedFees' ? 'sale_fees' : meta.table;
        if (childRow.field === 'fees' || childRow.field === 'costFees' || childRow.field === 'waivedFees') {
            db.prepare('DELETE FROM sale_fees WHERE parent_id = ? AND bucket = ?').run(docId, childRow.field);
        } else {
            db.prepare(`DELETE FROM ${quote(table)} WHERE parent_id = ?`).run(docId);
        }
        if (childRow.kind === 'values') {
            const statement = db.prepare(`INSERT INTO ${quote(table)}(parent_id, pos, ${quote(meta.value)}) VALUES(?, ?, ?)`);
            childRow.entries.forEach((entryValue, index) => {
                if (isPrimitive(entryValue)) statement.run(docId, index, bindValue(entryValue, columnType(meta.value)));
            });
            continue;
        }
        if (childRow.kind === 'map') {
            const statement = db.prepare(`INSERT INTO ${quote(table)}(parent_id, pos, map_key, value) VALUES(?, ?, ?, ?)`);
            childRow.entries.forEach(([key, entryValue], index) => statement.run(docId, index, String(key), bindValue(entryValue, 'ANY')));
            continue;
        }
        const cols = ['parent_id', 'pos', ...meta.columns.map(column => quote(column.name))];
        if (table === 'sale_fees') cols.push('bucket');
        cols.push('extra');
        cols.push('nulls');
        const statement = db.prepare(`INSERT INTO ${quote(table)}(${cols.join(', ')}) VALUES(${cols.map(() => '?').join(', ')})`);
        childRow.entries.forEach((entryValue, index) => {
            const object = entryValue && typeof entryValue === 'object' && !Array.isArray(entryValue) ? { ...entryValue } : {};
            const childExtra = new Map(Object.entries(object));
            const childNulls = [];
            const params = [docId, index];
            for (const column of meta.columns) {
                if (!Object.prototype.hasOwnProperty.call(object, column.field)) { params.push(null); continue; }
                const value = object[column.field];
                if (!isPrimitive(value)) { params.push(null); continue; }
                if (value === null) { params.push(null); childNulls.push(column.field); childExtra.delete(column.field); continue; }
                params.push(bindValue(value, column.type));
                childExtra.delete(column.field);
            }
            let nestedEntries = null;
            if (meta.nested) {
                const nestedValue = object[meta.nested.field];
                if (Array.isArray(nestedValue) && nestedValue.length) {
                    nestedEntries = nestedValue;
                    childExtra.delete(meta.nested.field);
                }
            }
            for (const [key, extraValue] of [...childExtra.entries()]) {
                if (extraValue === null) { childNulls.push(key); childExtra.delete(key); }
            }
            if (table === 'sale_fees') params.push(childRow.field);
            params.push(childExtra.size ? JSON.stringify(Object.fromEntries(childExtra)) : null);
            params.push(childNulls.length ? JSON.stringify(childNulls) : null);
            statement.run(...params);
            if (meta.nested) {
                db.prepare(`DELETE FROM ${quote(meta.nested.table)} WHERE parent_id = ? AND parent_pos = ?`).run(docId, index);
                if (nestedEntries) {
                    const nestedCols = ['parent_id', 'parent_pos', 'pos', ...meta.nested.fields.map(field => quote(columnName(field))), 'extra', 'nulls'];
                    const nestedStmt = db.prepare(`INSERT INTO ${quote(meta.nested.table)}(${nestedCols.join(', ')}) VALUES(${nestedCols.map(() => '?').join(', ')})`);
                    nestedEntries.forEach((entryValue, nestedIndex) => {
                        const nestedObject = entryValue && typeof entryValue === 'object' && !Array.isArray(entryValue) ? { ...entryValue } : {};
                        const nestedExtra = new Map(Object.entries(nestedObject));
                        const nestedNulls = [];
                        const nestedParams = [docId, index, nestedIndex];
                        for (const field of meta.nested.fields) {
                            const value = nestedObject[field];
                            if (isPrimitive(value) && value !== null) {
                                nestedParams.push(bindValue(value, columnType(field)));
                                nestedExtra.delete(field);
                            } else {
                                nestedParams.push(null);
                                if (value === null && Object.prototype.hasOwnProperty.call(nestedObject, field)) {
                                    nestedNulls.push(field);
                                    nestedExtra.delete(field);
                                }
                            }
                        }
                        for (const [key, extraValue] of [...nestedExtra.entries()]) {
                            if (extraValue === null) { nestedNulls.push(key); nestedExtra.delete(key); }
                        }
                        nestedParams.push(nestedExtra.size ? JSON.stringify(Object.fromEntries(nestedExtra)) : null);
                        nestedParams.push(nestedNulls.length ? JSON.stringify(nestedNulls) : null);
                        nestedStmt.run(...nestedParams);
                    });
                }
            }
        });
    }
}

/** قراءة مستند واحد مباشرة من جدوله (بلا UNION عبر view) مع رجوع آمن. */
export function readDoc(db, store, id) {
    const schema = STORE_SCHEMA[store];
    if (schema) {
        const row = db.prepare(`SELECT ${docDataExpression(schema, 't')} AS data, record_version AS version,
            record_deleted AS deleted, record_updated_at AS updated_at FROM ${quote(schema.table)} t WHERE doc_id = ?`)
            .get(String(id));
        if (!row || row.deleted) return null;
        return {
            store, id: String(id), data: row.data ? hydrateNulls(JSON.parse(row.data)) : {},
            version: row.version, updatedAt: row.updated_at
        };
    }
    const row = db.prepare('SELECT store, id, data, version, deleted, updated_at FROM docs WHERE store = ? AND id = ?').get(store, String(id));
    if (!row || row.deleted) return null;
    return { store: row.store, id: row.id, data: row.data ? hydrateNulls(JSON.parse(row.data)) : {}, version: row.version, updatedAt: row.updated_at };
}


/** إعادة القيم null الصريحة التي حُفظت كأعمدة NULL (بدل حذفها بصمت). */
export function hydrateNulls(value) {
    if (Array.isArray(value)) return value.map(hydrateNulls);
    if (!value || typeof value !== 'object') return value;
    const nulls = Array.isArray(value.__nulls) ? value.__nulls : [];
    delete value.__nulls;
    for (const field of nulls) if (typeof field === 'string') value[field] = null;
    for (const [key, entry] of Object.entries(value)) value[key] = hydrateNulls(entry);
    return value;
}

export function stableStringify(value) {
    return canonicalJson(value);
}


/** JSON قانوني صارم للمقارنة: يحفظ null ويرتب المفاتيح. */
function strictCanonical(value) {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) return `[${value.map(strictCanonical).join(',')}]`;
    if (typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${strictCanonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function jsonRoundTrip(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function storeDocs(rows, store) {
    return rows.filter(row => row.store === store && !row.deleted);
}

function sourcePayload(row) {
    if (row.deleted) return null;
    if (row.data == null) return {};
    return jsonRoundTrip(JSON.parse(row.data));
}

function sumField(items, field) {
    return (items || []).reduce((total, item) => total + (Number(item?.[field]) || 0), 0);
}

/** تحقق شامل من الترحيل قبل إعلان النجاح. يرمي MIGRATION_VALIDATION_FAILED. */
function validateMigration(db, sourceRows, runId) {
    const issues = [];
    const add = (scope, detail) => { issues.push({ scope, detail }); issueScopes[scope] = (issueScopes[scope] || 0) + 1; };
    const actualRows = db.prepare('SELECT store, id, data, version, seq, deleted, updated_at FROM docs').all();
    const sourceMap = new Map(sourceRows.map(row => [`${row.store}|${row.id}`, row]));
    const payloads = new Map();
    for (const [key, row] of sourceMap) {
        try { payloads.set(key, sourcePayload(row)); } catch { payloads.set(key, null); }
    }
    const payloadOf = (store, id) => payloads.get(`${store}|${id}`) || {};
    const actualMap = new Map(actualRows.map(row => [`${row.store}|${row.id}`, row]));
    if (sourceMap.size !== actualMap.size) add('documents', `count ${sourceMap.size} != ${actualMap.size}`);

    let active = 0; let deleted = 0;
    const failedStores = {};
    const issueScopes = {};
    for (const [key, source] of sourceMap) {
        const actual = actualMap.get(key);
        if (!actual) { add('document', `missing ${key}`); continue; }
        if (source.deleted) deleted++; else active++;
        for (const field of ['version', 'seq', 'deleted', 'updated_at']) {
            const left = field === 'deleted' ? (source.deleted ? 1 : 0) : source[field];
            const right = field === 'deleted' ? Number(actual.deleted) : actual[field];
            if (Number.isFinite(Number(left)) && Number(left) !== Number(right)) add('document', `${key}: ${field} ${left} != ${right}`);
        }
        const expectedData = sourcePayload(source);
        const actualData = !actual.deleted && actual.data ? hydrateNulls(JSON.parse(actual.data)) : null;
        if (strictCanonical(expectedData) !== strictCanonical(actualData)) {
            add('document-data', key);
            failedStores[source.store] = (failedStores[source.store] || 0) + 1;
        }
    }
    for (const key of actualMap.keys()) if (!sourceMap.has(key)) add('document', `unexpected ${key}`);

    const checkSum = (scope, expected, actual) => {
        if (Number(expected) !== Number(actual)) add(scope, `${expected} != ${actual}`);
    };
    const salesRows = storeDocs(sourceRows, 'sales').map(row => ({ ...row, ...payloadOf('sales', row.id) }));
    const paymentsRows = storeDocs(sourceRows, 'payments').map(row => ({ ...row, ...payloadOf('payments', row.id) }));
    const refundsRows = storeDocs(sourceRows, 'refunds').map(row => ({ ...row, ...payloadOf('refunds', row.id) }));
    const salesTable = db.prepare('SELECT COUNT(*) c, COALESCE(SUM(total),0) total, COALESCE(SUM(subtotal),0) subtotal, COALESCE(SUM(discount_total),0) discountTotal, COALESCE(SUM(tax_total),0) taxTotal, COALESCE(SUM(fee_total),0) feeTotal, COALESCE(SUM(cost_total),0) costTotal FROM sales WHERE record_deleted = 0').get();
    checkSum('sales.count', salesRows.length, salesTable.c);
    for (const field of ['total', 'subtotal', 'discountTotal', 'taxTotal', 'feeTotal', 'costTotal']) {
        checkSum(`sales.${field}`, sumField(salesRows, field), salesTable[field]);
    }
    checkSum('sales.lines', salesRows.reduce((total, sale) => total + (Array.isArray(sale.items) ? sale.items.length : 0), 0),
        db.prepare('SELECT COUNT(*) c FROM sale_lines').get().c);
    checkSum('sales.modifiers', salesRows.reduce((total, sale) => total + (sale.items || []).reduce((n, line) => n + (Array.isArray(line?.modifiers) ? line.modifiers.length : 0), 0), 0),
        db.prepare('SELECT COUNT(*) c FROM sale_line_modifiers').get().c);
    checkSum('sales.embeddedPayments', salesRows.reduce((total, sale) => total + (Array.isArray(sale.payments) ? sale.payments.reduce((n, payment) => n + (Number(payment?.amount) || 0), 0) : 0), 0),
        db.prepare('SELECT COALESCE(SUM(amount),0) v FROM sale_payments').get().v);
    checkSum('payments.count', paymentsRows.length, db.prepare('SELECT COUNT(*) c FROM payments WHERE record_deleted = 0').get().c);
    checkSum('payments.amount', paymentsRows.reduce((total, row) => total + (Number(row.amount) || 0), 0),
        db.prepare('SELECT COALESCE(SUM(amount),0) v FROM payments WHERE record_deleted = 0').get().v);
    checkSum('sales.refunds', refundsRows.reduce((total, row) => total + (Number(row.amount) || 0), 0),
        db.prepare('SELECT COALESCE(SUM(amount),0) v FROM refunds WHERE record_deleted = 0').get().v);
    checkSum('sales.fees', salesRows.reduce((total, sale) => total + (Array.isArray(sale.fees) ? sale.fees.length : 0) + (Array.isArray(sale.costFees) ? sale.costFees.length : 0) + (Array.isArray(sale.waivedFees) ? sale.waivedFees.length : 0), 0),
        db.prepare('SELECT COUNT(*) c FROM sale_fees').get().c);

    const journals = storeDocs(sourceRows, 'journals').map(row => ({ ...row, ...payloadOf('journals', row.id) }));
    checkSum('journals.count', journals.length, db.prepare('SELECT COUNT(*) c FROM journals WHERE record_deleted = 0').get().c);
    for (const journal of journals) {
        const lines = Array.isArray(journal.lines) ? journal.lines : [];
        const expectedDebit = sumField(lines, 'debit');
        const expectedCredit = sumField(lines, 'credit');
        if (expectedDebit !== expectedCredit) add('journal-source', `${journal.id}: unbalanced ${expectedDebit} != ${expectedCredit}`);
        const actual = db.prepare('SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c, COUNT(*) n FROM journal_lines WHERE parent_id = ?').get(String(journal.id));
        checkSum(`journal.${journal.id}.lines`, lines.length, actual.n);
        checkSum(`journal.${journal.id}.debit`, expectedDebit, actual.d);
        checkSum(`journal.${journal.id}.credit`, expectedCredit, actual.c);
    }
    const badLines = db.prepare('SELECT parent_id FROM journal_lines WHERE COALESCE(debit,0) > 0 AND COALESCE(credit,0) > 0 LIMIT 5').all();
    if (badLines.length) add('journal-lines', `both debit and credit: ${badLines.map(row => row.parent_id).join(',')}`);
    const warnings = [];
    const orphanAccounts = db.prepare("SELECT COUNT(*) c FROM journal_lines l WHERE l.account NOT IN (SELECT doc_id FROM accounts) AND l.account IS NOT NULL").get().c;
    if (orphanAccounts && db.prepare('SELECT COUNT(*) c FROM accounts').get().c) {
        warnings.push({ scope: 'journal-accounts', detail: `${orphanAccounts} line(s) reference missing accounts` });
    }

    const moves = storeDocs(sourceRows, 'stockMoves').map(row => ({ ...row, ...payloadOf('stockMoves', row.id) }));
    checkSum('stock.count', moves.length, db.prepare('SELECT COUNT(*) c FROM stock_moves WHERE record_deleted = 0').get().c);
    checkSum('stock.qty', moves.reduce((total, row) => total + (Number(row.qty) || 0), 0),
        db.prepare('SELECT COALESCE(SUM(qty),0) v FROM stock_moves WHERE record_deleted = 0').get().v);
    const levels = storeDocs(sourceRows, 'levels').map(row => ({ ...row, ...payloadOf('levels', row.id) }));
    const expectedLevels = new Map(levels.map(row => [`${row.branchId}|${row.itemId}`, Number(row.qty) || 0]));
    for (const row of db.prepare('SELECT branch_id, item_id, qty FROM inventory_levels WHERE record_deleted = 0').all()) {
        const key = `${row.branch_id}|${row.item_id}`;
        if (!expectedLevels.has(key) || Number(expectedLevels.get(key)) !== Number(row.qty)) add('inventory-level', `${key}: ${expectedLevels.get(key)} != ${row.qty}`);
        expectedLevels.delete(key);
    }
    for (const key of expectedLevels.keys()) add('inventory-level', `missing ${key}`);

    const integrity = db.prepare('PRAGMA integrity_check').all().map(row => Object.values(row)[0]);
    if (!(integrity.length === 1 && integrity[0] === 'ok')) add('integrity_check', integrity.slice(0, 5).join(' | '));
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeys.length) add('foreign_key_check', `${foreignKeys.length} violation(s)`);

    const summary = { documents: sourceMap.size, active, deleted, issues: issues.length, failedStores, issueScopes, warnings };
    if (issues.length) {
        const detail = issues.slice(0, 50);
        db.prepare('UPDATE migration_runs SET status = ?, detail = ? WHERE id = ?')
            .run('validation-failed', JSON.stringify({ summary, issues: detail }), runId);
        throw Object.assign(new Error(`فشل تحقق الترحيل: ${issues.length} اختلافاً — ${detail.map(issue => `${issue.scope}: ${issue.detail}`).join(' | ')}`), {
            status: 500, code: 'MIGRATION_VALIDATION_FAILED', issues: detail, summary
        });
    }
    return summary;
}

/** تصدير الحالة العلائقية إلى جدول docs قديم الشكل (مسار رجوع صريح). */
export function exportViewToDocs(db) {
    const current = db.prepare("SELECT type FROM sqlite_master WHERE name = 'docs'").get();
    if (!current || current.type !== 'view') throw new Error('الرجوع يحتاج docs View نشطاً');
    db.exec('DROP TABLE IF EXISTS docs_restore');
    db.exec(`CREATE TABLE docs_restore (
        store TEXT NOT NULL, id TEXT NOT NULL, data TEXT,
        version INTEGER NOT NULL DEFAULT 1, seq INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
        PRIMARY KEY(store, id)
    )`);
    // نصدّر JSON نظيفاً بلا علامة __nulls الداخلية: جدول docs يجب أن يطابق المستند الأصلي.
    const insert = db.prepare('INSERT INTO docs_restore(store, id, data, version, seq, deleted, updated_at) VALUES(?,?,?,?,?,?,?)');
    for (const row of db.prepare('SELECT store, id, data, version, seq, deleted, updated_at FROM docs').all()) {
        let data = null;
        if (row.data != null) {
            try { data = JSON.stringify(hydrateNulls(JSON.parse(row.data))); }
            catch { data = row.data; }
        }
        insert.run(row.store, row.id, data, row.version, row.seq, row.deleted, row.updated_at);
    }
    // لا نحذف الأرشيف الأصلي: ننقله باسم مؤرخ قبل إعادة docs.
    const legacy = db.prepare("SELECT type FROM sqlite_master WHERE name = ?").get(LEGACY_TABLE);
    if (legacy?.type === 'table') {
        const archive = `${LEGACY_TABLE}_archive_${new Date().toISOString().replace(/[:.]/g, '-')}`;
        db.exec(`ALTER TABLE ${quote(LEGACY_TABLE)} RENAME TO ${quote(archive)}`);
    }
    db.exec('DROP VIEW docs');
    db.exec('ALTER TABLE docs_restore RENAME TO docs');
    db.exec('CREATE INDEX IF NOT EXISTS idx_docs_seq ON docs(seq)');
}

/** ترحيل docs القديم إلى الجداول العلائقية — يرمي عند أي سجل غير قابل للقراءة. */
export function migrateLegacyDocs(db, { schemaFrom = 5, schemaTo = 6, ledger = true } = {}) {
    const table = db.prepare("SELECT type, name FROM sqlite_master WHERE name = 'docs'").get();
    if (!table || table.type !== 'table') return { skipped: true, migrated: 0, rejected: 0 };
    const rows = db.prepare('SELECT store, id, data, version, seq, deleted, updated_at FROM docs').all();
    const runId = `rel-${new Date().toISOString()}`;
    db.prepare(`INSERT INTO migration_runs(id, source, schema_from, schema_to, started_at, status)
        VALUES(?, 'docs-json', ?, ?, ?, 'running')`).run(runId, schemaFrom, schemaTo, new Date().toISOString());
    const rejected = [];
    const migrated = [];
    const rank = new Map(STORE_ORDER.map((store, index) => [store, index]));
    rows.sort((a, b) => (rank.get(a.store) ?? 999) - (rank.get(b.store) ?? 999) || String(a.id).localeCompare(String(b.id)));
    for (const row of rows) {
        let payload = null;
        try {
            payload = row.data == null ? {} : JSON.parse(row.data);
        } catch (error) {
            rejected.push({ store: row.store, id: row.id, reason: `JSON غير قابل للقراءة: ${error.message}` });
            continue;
        }
        if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
            rejected.push({ store: row.store, id: row.id, reason: 'بيانات المستند ليست كائناً' });
            continue;
        }
        try {
            writeDoc(db, row.store, row.id, payload, {
                version: row.version, seq: row.seq, deleted: !!row.deleted, updatedAt: row.updated_at
            });
            migrated.push({ store: row.store, id: row.id });
            if (ledger) {
                db.prepare(`INSERT OR IGNORE INTO migration_ledger(migration_id, store, doc_id, status, reason, at)
                    VALUES(?, ?, ?, 'migrated', NULL, ?)`).run(RELATIONAL_MIGRATION_ID, row.store, String(row.id), new Date().toISOString());
            }
        } catch (error) {
            rejected.push({ store: row.store, id: row.id, reason: error.message });
        }
    }
    if (rejected.length) {
        const detail = rejected.slice(0, 20).map(entry => `${entry.store}/${entry.id}: ${entry.reason}`).join(' | ');
        db.prepare('UPDATE migration_runs SET status = ?, detail = ? WHERE id = ?')
            .run('rejected', JSON.stringify(rejected), runId);
        throw Object.assign(new Error(`فشل الترحيل: ${rejected.length} سجلاً غير قابل للتحويل — ${detail}`), {
            status: 500, code: 'MIGRATION_REJECTED', rejected
        });
    }
    // إعادة تسمية جدول docs القديم (لا حذف) ثم إنشاء view التوافقي.
    db.exec('DROP TRIGGER IF EXISTS docs_sales_ai; DROP TRIGGER IF EXISTS docs_sales_au; DROP TRIGGER IF EXISTS docs_sales_ad;');
    db.exec('DROP TRIGGER IF EXISTS docs_journal_ai; DROP TRIGGER IF EXISTS docs_journal_au; DROP TRIGGER IF EXISTS docs_journal_ad;');
    db.exec('DROP TRIGGER IF EXISTS docs_stock_ai; DROP TRIGGER IF EXISTS docs_stock_au; DROP TRIGGER IF EXISTS docs_stock_ad;');
    db.exec(`DROP TABLE IF EXISTS sales_index; DROP TABLE IF EXISTS journal_index;
        DROP TABLE IF EXISTS journal_line_index; DROP TABLE IF EXISTS stock_move_index;`);
    db.exec(`ALTER TABLE docs RENAME TO ${LEGACY_TABLE}`);
    createDocsView(db);
    const counts = {};
    for (const store of Object.keys(STORE_SCHEMA).concat(['settings', 'tenant'])) {
        counts[store] = Number(db.prepare('SELECT COUNT(*) AS n FROM docs WHERE store = ? AND deleted = 0').get(store).n);
    }
    const sums = {
        salesTotal: Number(db.prepare('SELECT COALESCE(SUM(total),0) AS n FROM sales WHERE record_deleted = 0').get().n),
        journalDebit: Number(db.prepare('SELECT COALESCE(SUM(debit),0) AS n FROM journal_lines').get().n),
        journalCredit: Number(db.prepare('SELECT COALESCE(SUM(credit),0) AS n FROM journal_lines').get().n),
        stockQty: Number(db.prepare('SELECT COALESCE(SUM(qty),0) AS n FROM stock_moves WHERE record_deleted = 0').get().n)
    };
    const legacyCount = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${LEGACY_TABLE} WHERE deleted = 0`).get().n);
    const viewCount = Number(db.prepare('SELECT COUNT(*) AS n FROM docs WHERE deleted = 0').get().n);
    if (legacyCount !== viewCount) {
        db.prepare('UPDATE migration_runs SET status = ?, detail = ? WHERE id = ?')
            .run('count-mismatch', JSON.stringify({ legacyCount, viewCount }), runId);
        throw new Error(`فشل التحقق: عدد الوثائق القديمة ${legacyCount} لا يساوي العلائقية ${viewCount}`);
    }
    // لا يُسجّل complete قبل مقارنة كل وثيقة ومجاميع المبيعات/المحاسبة/المخزون.
    const validation = validateMigration(db, rows, runId);
    db.prepare(`UPDATE migration_runs SET finished_at = ?, status = 'complete', counts = ?, sums = ?, detail = ? WHERE id = ?`)
        .run(new Date().toISOString(), JSON.stringify(counts), JSON.stringify(sums), JSON.stringify({ validation }), runId);
    db.prepare("INSERT INTO meta(key, value) VALUES('relational_migration', 'complete') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    return { skipped: false, migrated: migrated.length, rejected: 0, runId, counts, sums, legacyCount, viewCount, validation };
}

export function relationalStats(db) {
    const tables = {};
    for (const store of STORE_ORDER) {
        const schema = STORE_SCHEMA[store];
        try {
            tables[store] = {
                table: schema.table,
                active: Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quote(schema.table)} WHERE record_deleted = 0`).get().n),
                total: Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quote(schema.table)}`).get().n)
            };
        } catch (error) {
            tables[store] = { table: schema.table, error: error.message };
        }
    }
    return tables;
}

/** حقول مسموح لها بالبقاء في record_extra/extra: تدقيق أو لقطة تقرير أو ارتباط صغير. */
export const EXTRA_ALLOWLIST = Object.freeze(new Set([
    'history', 'closeReport', 'preflight', 'lastAppend', 'variances',
    'internalIds', 'matchedInternalIds', 'importErrors'
]));

function extraKeys(raw) {
    if (!raw) return [];
    try {
        const value = JSON.parse(raw);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return ['<non-object>'];
        return Object.entries(value).filter(([, entry]) => {
            if (entry === null) return false;
            if (Array.isArray(entry) && entry.length === 0) return false;
            if (entry && typeof entry === 'object' && !Array.isArray(entry) && !Object.keys(entry).length) return false;
            return true;
        }).map(([key]) => key);
    } catch {
        return ['<invalid-json>'];
    }
}

/**
 * تدقيق شبكة extra: يكشف أي حقل غير مصنّف بدل اعتباره محوّلاً بصمت.
 * يعيد {clean, findings:[{table,docId,column,keys}]}.
 */
export function relationalExtraAudit(db) {
    const findings = [];
    const check = (table, column, docColumn = 'doc_id') => {
        let rows;
        try {
            rows = db.prepare(`SELECT ${quote(docColumn)} AS id, ${quote(column)} AS extra FROM ${quote(table)} WHERE ${quote(column)} IS NOT NULL AND ${quote(column)} <> '{}'`).all();
        } catch {
            return;
        }
        for (const row of rows) {
            const keys = extraKeys(row.extra).filter(key => !EXTRA_ALLOWLIST.has(key));
            if (keys.length) findings.push({ table, docId: row.id, column, keys });
        }
    };
    for (const schema of Object.values(STORE_SCHEMA)) {
        check(schema.table, 'record_extra');
        if (schema.flatten) check(schema.table, columnName(schema.flatten.extraColumn));
        for (const definition of Object.values(schema.children || {})) {
            check(definition.table, 'extra');
            if (definition.nested) check(definition.nested.table, 'extra');
        }
        for (const table of Object.values(schema.flatten?.maps || {})) check(table, 'extra');
    }
    return { clean: findings.length === 0, findings };
}
