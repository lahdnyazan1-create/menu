// ============================================================
//  Lamsa Platform — نظام الصلاحيات (RBAC)
//  الصلاحيات تُحسب على السيرفر دائماً؛ ما ترسله الواجهة يُعتبر
//  طلباً لا دليلاً. الأدوار القياسية ثابتة في الكود، والأدوار
//  المخصصة تُخزّن لكل مطعم وتُتحقق من مجموعة الصلاحيات المسموحة.
// ============================================================

export const PLATFORM_ROLES = {
    platform_owner: { label: 'مالك المنصة', permissions: ['*'] },
    platform_admin: {
        label: 'مسؤول منصة',
        permissions: [
            'platform.tenants.view', 'platform.tenants.manage',
            'platform.plans.view', 'platform.plans.manage',
            'platform.license.manage', 'platform.entitlements.manage',
            'platform.audit.view', 'platform.versions.manage',
            'platform.storage.manage', 'platform.billing.view',
            'platform.billing.manage', 'platform.devices.view',
            'platform.devices.manage', 'platform.templates.manage',
            'platform.addons.manage', 'platform.notifications.manage',
            'platform.onboarding.manage', 'platform.menu.manage'
        ]
    },
    platform_support: {
        label: 'دعم فني (قراءة)',
        permissions: [
            'platform.tenants.view', 'platform.audit.view', 'platform.plans.view',
            'platform.billing.view', 'platform.devices.view'
        ]
    }
};

export const TENANT_ROLES = {
    owner: {
        label: 'مالك المطعم',
        permissions: ['*']
    },
    manager: {
        label: 'مدير',
        permissions: [
            'pos.use', 'sales.view', 'sales.create', 'sales.refund', 'sales.discount',
            'shift.manage', 'inventory.view', 'inventory.receive', 'inventory.count',
            'inventory.waste', 'inventory.transfer', 'inventory.items.manage',
            'purchasing.view', 'purchasing.manage', 'recipes.view', 'recipes.manage',
            'accounting.view', 'accounting.journal', 'reports.view', 'reports.export',
            'finance.accounts.view', 'finance.accounts.manage',
            'finance.transfers.create', 'finance.transfers.approve',
            'finance.reconciliation.view', 'finance.reconciliation.manage', 'finance.reconciliation.close',
            'finance.periods.view', 'finance.periods.close', 'finance.periods.reopen',
            'finance.cost-centers.view', 'finance.cost-centers.manage', 'finance.reports.view',
            'customers.view', 'customers.manage', 'loyalty.manage',
            'delivery.view', 'delivery.assign', 'delivery.status', 'driver.settle', 'driver.pay',
            'branches.view', 'branches.manage', 'staff.view', 'staff.manage',
            'staff.advances.view', 'staff.advances.create', 'staff.advances.approve',
            'staff.advances.pay', 'staff.advances.settle', 'staff.advances.cancel',
            'staff.advances.report', 'staff.payroll.view', 'staff.payroll.manage',
            'fees.view', 'fees.manage', 'fees.report',
            'menu.manage', 'settings.view', 'settings.manage', 'domains.manage', 'audit.view',
            'tables.view', 'tables.manage', 'tables.operate', 'reservations.view', 'reservations.manage',
            'kitchen.view', 'kitchen.update', 'kitchen.manage', 'kitchen.print',
            'kitchen.reprint', 'kitchen.printers.manage',
            'devices.view', 'devices.manage', 'sync.view', 'sync.manage'
        ]
    },
    cashier: {
        label: 'كاشير',
        permissions: [
            'pos.use', 'sales.view', 'sales.create', 'sales.discount',
            'customers.view', 'delivery.status', 'staff.advances.view', 'staff.advances.pay',
            'tables.view', 'tables.operate', 'reservations.view', 'reservations.manage',
            'kitchen.view', 'kitchen.print', 'finance.accounts.view', 'finance.transfers.create'
        ]
    },
    accountant: {
        label: 'محاسب',
        permissions: [
            'sales.view', 'inventory.view', 'purchasing.view', 'recipes.view',
            'accounting.view', 'accounting.journal', 'accounting.vat',
            'reports.view', 'reports.export', 'driver.settle', 'driver.pay',
            'finance.accounts.view', 'finance.accounts.manage',
            'finance.transfers.create', 'finance.transfers.approve',
            'finance.reconciliation.view', 'finance.reconciliation.manage', 'finance.reconciliation.close',
            'finance.periods.view', 'finance.periods.close', 'finance.periods.reopen',
            'finance.cost-centers.view', 'finance.cost-centers.manage', 'finance.reports.view',
            'staff.view', 'staff.advances.view', 'staff.advances.approve',
            'staff.advances.settle', 'staff.advances.report',
            'staff.payroll.view', 'staff.payroll.manage',
            'fees.view', 'fees.manage', 'fees.report', 'settings.view'
        ]
    },
    storekeeper: {
        label: 'أمين مخزن',
        permissions: [
            'inventory.view', 'inventory.receive', 'inventory.count',
            'inventory.waste', 'inventory.transfer', 'inventory.items.manage',
            'purchasing.view', 'purchasing.manage', 'recipes.view'
        ]
    },
    dispatcher: {
        label: 'موزّع توصيل',
        permissions: ['delivery.view', 'delivery.assign', 'delivery.status', 'sales.view', 'customers.view']
    },
    driver: {
        label: 'سائق',
        permissions: ['delivery.status']
    },
    waiter: {
        label: 'نادل',
        permissions: [
            'tables.view', 'tables.operate', 'reservations.view', 'reservations.manage',
            'kitchen.view', 'customers.view'
        ]
    },
    kitchen: {
        label: 'مطبخ',
        permissions: ['kitchen.view', 'kitchen.update', 'kitchen.print']
    }
};

export const PERMISSIONS = {
    'pos.use': 'استخدام نقطة البيع',
    'shift.manage': 'إدارة الورديات',
    'staff.payroll.view': 'عرض كشوف الرواتب',
    'staff.payroll.manage': 'تشغيل وصرف الرواتب',
    'sales.view': 'عرض المبيعات',
    'sales.create': 'إنشاء فاتورة',
    'sales.refund': 'استرداد فاتورة',
    'sales.discount': 'منح خصم',
    'tables.view': 'عرض الصالة والطاولات',
    'tables.manage': 'إدارة مناطق وطاولات الصالة',
    'tables.operate': 'فتح/نقل/دمج/تسوية الطاولات',
    'reservations.view': 'عرض الحجوزات',
    'reservations.manage': 'إدارة الحجوزات',
    'kitchen.view': 'عرض شاشة المطبخ',
    'kitchen.update': 'تحديث حالة تذاكر المطبخ',
    'kitchen.manage': 'إدارة محطات المطبخ وإعادة فتح التذاكر',
    'kitchen.print': 'عرض طابور الطباعة وتأكيد طباعة المتصفح',
    'kitchen.reprint': 'إعادة طباعة تذكرة مطبخ',
    'kitchen.printers.manage': 'إدارة طابعات المطبخ وربط المحطات',
    'inventory.view': 'عرض المخزون',
    'inventory.items.manage': 'إدارة الأصناف/المواد',
    'inventory.receive': 'استلام مخزون',
    'inventory.count': 'الجرد',
    'inventory.waste': 'تسجيل تالف',
    'inventory.transfer': 'تحويل بين الفروع',
    'purchasing.view': 'عرض المشتريات',
    'purchasing.manage': 'إدارة المشتريات',
    'recipes.view': 'عرض الوصفات',
    'recipes.manage': 'تعديل الوصفات',
    'accounting.view': 'عرض المحاسبة',
    'accounting.journal': 'قيود يدوية',
    'accounting.vat': 'إقفال الضريبة',
    'finance.accounts.view': 'عرض الحسابات المالية',
    'finance.accounts.manage': 'إدارة الحسابات المالية',
    'finance.transfers.create': 'إنشاء تحويل مالي',
    'finance.transfers.approve': 'اعتماد/إلغاء التحويلات المالية',
    'finance.reconciliation.view': 'عرض المطابقة المالية',
    'finance.reconciliation.manage': 'إدارة المطابقة والفروقات',
    'finance.reconciliation.close': 'إقفال المطابقة',
    'finance.periods.view': 'عرض الفترات المالية',
    'finance.periods.close': 'إقفال الفترات المالية',
    'finance.periods.reopen': 'إعادة فتح الفترات المالية',
    'finance.cost-centers.view': 'عرض مراكز التكلفة',
    'finance.cost-centers.manage': 'إدارة مراكز التكلفة',
    'finance.reports.view': 'عرض التقارير المالية الموحدة',
    'reports.view': 'عرض التقارير',
    'reports.export': 'تصدير التقارير',
    'customers.view': 'عرض العملاء',
    'customers.manage': 'إدارة العملاء',
    'loyalty.manage': 'إدارة الولاء والكوبونات',
    'delivery.view': 'عرض التوصيل',
    'delivery.assign': 'إسناد التوصيل',
    'delivery.status': 'تحديث حالة التوصيل',
    'driver.settle': 'تسوية نقد السائق',
    'driver.pay': 'صرف العمولات',
    'branches.view': 'عرض الفروع',
    'branches.manage': 'إدارة الفروع',
    'staff.view': 'عرض الفريق',
    'staff.manage': 'إدارة الفريق',
    'staff.advances.view': 'عرض سلف الموظفين',
    'staff.advances.create': 'إنشاء سلفة موظف',
    'staff.advances.approve': 'اعتماد سلفة موظف',
    'staff.advances.pay': 'صرف سلفة موظف',
    'staff.advances.settle': 'تسوية/تحصيل سلفة موظف',
    'staff.advances.cancel': 'إلغاء سلفة موظف',
    'staff.advances.report': 'تقارير سلف الموظفين',
    'fees.view': 'عرض الرسوم والتكاليف',
    'fees.manage': 'إدارة الرسوم والتكاليف',
    'fees.report': 'تقارير الرسوم والتكاليف',
    'roles.manage': 'إدارة الأدوار المخصصة',
    'menu.manage': 'إدارة القائمة والأصناف المعروضة',
    'settings.view': 'عرض الإعدادات',
    'settings.manage': 'تعديل الإعدادات',
    'domains.manage': 'إدارة النطاقات',
    'devices.view': 'عرض الأجهزة المتصلة',
    'devices.manage': 'إدارة الأجهزة وإلغاؤها',
    'audit.view': 'عرض سجل التدقيق',
    'sync.view': 'عرض حالة المزامنة (بيانات وصفية)',
    'sync.manage': 'إدارة المزامنة وتأكيد العمليات وكشف الحمولات'
};

export const TENANT_PERMISSION_IDS = Object.keys(PERMISSIONS);

/** صلاحيات لوحة المنصة منفصلة تماماً عن صلاحيات المطعم */
export const PLATFORM_PERMISSIONS = [
    'platform.tenants.view', 'platform.tenants.manage',
    'platform.plans.view', 'platform.plans.manage',
    'platform.license.manage', 'platform.entitlements.manage',
    'platform.audit.view', 'platform.versions.manage', 'platform.storage.manage',
    'platform.billing.view', 'platform.billing.manage',
    'platform.devices.view', 'platform.devices.manage',
    'platform.templates.manage', 'platform.addons.manage',
    'platform.notifications.manage', 'platform.onboarding.manage',
    'platform.menu.manage'
];

export const ADMIN_CUSTOM_CLAIM = 'platformAdmin';
export const ADMIN_ROLE_CLAIM = 'platformRole';

export function roleTemplate(role, scope = 'tenant') {
    const table = scope === 'platform' ? PLATFORM_ROLES : TENANT_ROLES;
    return table[role] || null;
}

/** الصلاحيات الفعلية لدور قياسي أو دور مخصص (يُتحقق منه) */
export function resolveRolePermissions({ role, customRole = null, scope = 'tenant' } = {}) {
    const template = roleTemplate(role, scope);
    if (template) {
        return template.permissions.includes('*')
            ? (scope === 'platform' ? [...PLATFORM_PERMISSIONS] : [...TENANT_PERMISSION_IDS])
            : [...template.permissions];
    }
    if (customRole && customRole.active !== false) {
        return validatePermissions(customRole.permissions || [], scope);
    }
    return [];
}

/** تنقية صلاحيات مخصصة إلى المسموح فقط */
export function validatePermissions(list = [], scope = 'tenant') {
    const allowed = new Set(scope === 'platform' ? PLATFORM_PERMISSIONS : TENANT_PERMISSION_IDS);
    return [...new Set((Array.isArray(list) ? list : [])
        .filter(p => typeof p === 'string' && allowed.has(p)))];
}

/** فحص صلاحية واحدة (بدون أي اعتماد على حالة الواجهة) */
export function hasPermission(permissions, permission) {
    if (!permission) return true;
    if (!Array.isArray(permissions)) return false;
    if (permissions.includes('*')) return true;
    return permissions.includes(permission);
}

/** وصف دور فريد مع لون/أيقونة لعرضه */
export function describeRole(role, customRole = null) {
    if (customRole) return { id: role, label: customRole.label || 'دور مخصص', custom: true, permissions: validatePermissions(customRole.permissions) };
    const found = TENANT_ROLES[role] || PLATFORM_ROLES[role];
    return found ? { id: role, label: found.label, custom: false, permissions: resolveRolePermissions({ role }) } : null;
}

/**
 * بناء قائمة المرشحين للتحقق من المفتاح/الدور.
 * لا تُستخدم للتحقق النهائي — التحقق يتم عبر policy.authorize.
 */
export function isTenantRole(role) {
    return Object.prototype.hasOwnProperty.call(TENANT_ROLES, role);
}
