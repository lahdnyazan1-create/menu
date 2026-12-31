// ============================================================
//  Lamsa Platform — خريطة الوصول لكل نوع بيانات
//  تُستخدم على السيرفر (Functions وخدمة المطعم) لتحديد الصلاحية
//  والميزة المطلوبتين لأي عملية كتابة. لا تعتمد على الواجهة.
// ============================================================

import { canonicalSystemId } from './catalog.js';
import { gateForOperation } from './licensing.js';

export const STORE_ACCESS = {
    products: { feature: 'categoriesProducts', permission: 'menu.manage' },
    categories: { feature: 'categoriesProducts', permission: 'menu.manage' },
    menu: { feature: 'digitalMenu', permission: 'menu.manage' },
    sales: { feature: 'sales', permission: 'sales.create' },
    refunds: { feature: 'sales', permission: 'sales.refund' },
    shifts: { feature: 'pos', permission: 'shift.manage' },
    items: { feature: 'inventory', permission: 'inventory.items.manage' },
    stockMoves: { feature: 'inventory', permission: 'inventory.receive' },
    recipes: { feature: 'recipes', permission: 'recipes.manage' },
    purchaseOrders: { feature: 'purchasing', permission: 'purchasing.manage' },
    suppliers: { feature: 'purchasing', permission: 'purchasing.manage' },
    journals: { feature: 'accounting', permission: 'accounting.journal' },
    accounts: { feature: 'accounting', permission: 'accounting.journal' },
    expenses: { feature: 'accounting', permission: 'accounting.journal' },
    customers: { feature: 'customers', permission: 'customers.manage' },
    loyalty: { feature: 'loyalty', permission: 'loyalty.manage' },
    deliveries: { feature: 'delivery', permission: 'delivery.status' },
    drivers: { feature: 'drivers', permission: 'delivery.assign' },
    branches: { feature: 'branches', permission: 'branches.manage' },
    users: { feature: null, permission: 'staff.manage' },
    members: { feature: null, permission: 'staff.manage' },
    employeeAdvances: { feature: 'accounting', permission: 'staff.advances.create' },
    payrollRuns: { feature: 'accounting', permission: 'staff.payroll.manage' },
    fees: { feature: 'pos', permission: 'fees.manage' },
    roles: { feature: null, permission: 'roles.manage' },
    settings: { feature: null, permission: 'settings.manage' },
    auditLog: { feature: null, permission: 'audit.view' },
    forecasts: { feature: 'aiAssistant', permission: 'reports.view' },
    payments: { feature: 'payments', permission: 'sales.create' },
    levels: { feature: 'inventory', permission: 'inventory.count' },
    coupons: { feature: 'loyalty', permission: 'loyalty.manage' },
    zones: { feature: 'delivery', permission: 'delivery.assign' },
    domains: { feature: 'customDomain', permission: 'domains.manage' },
    financialAccounts: { feature: 'accounting', permission: 'finance.accounts.manage' },
    financialTransfers: { feature: 'accounting', permission: 'finance.transfers.create' },
    reconciliations: { feature: 'accounting', permission: 'finance.reconciliation.manage' },
    financialPeriods: { feature: 'accounting', permission: 'finance.periods.close' },
    costCenters: { feature: 'accounting', permission: 'finance.cost-centers.manage' },
    costAllocations: { feature: 'accounting', permission: 'finance.cost-centers.manage' },
    diningZones: { feature: 'tableOrdering', permission: 'tables.manage' },
    diningTables: { feature: 'tableOrdering', permission: 'tables.operate' },
    tableSessions: { feature: 'tableOrdering', permission: 'tables.operate' },
    reservations: { feature: 'tableOrdering', permission: 'reservations.manage' },
    kitchenTickets: { feature: 'kitchenDisplay', permission: 'kitchen.view' },
    kitchenPrinters: { feature: 'kitchenDisplay', permission: 'kitchen.printers.manage' }
};

const DEFAULT_ACCESS = { feature: null, permission: 'settings.manage' };

/** وصول مطلوب لعملية واحدة، مع دعم بوابة العملية الأدق إن وُجدت */
export function accessForOperation(op = {}) {
    const gate = op.operation ? gateForOperation(op.operation) : null;
    const base = STORE_ACCESS[op.store] || DEFAULT_ACCESS;
    if (!gate) return { feature: base.feature, permission: base.permission, gate: null };
    return {
        feature: gate.feature ? canonicalSystemId(gate.feature) : base.feature,
        permission: gate.permission || base.permission,
        gate: op.operation
    };
}

/** كل الصلاحيات/الميزات المطلوبة لدفعة، بلا تكرار */
export function accessForBatch(ops = []) {
    const required = [];
    for (const op of ops) {
        const access = accessForOperation(op);
        required.push({ ...access, store: op.store, id: op.id });
    }
    return required;
}
