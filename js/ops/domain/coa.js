// ============================================================
//  Lamsa Ops — دليل الحسابات الافتراضي (Chart of Accounts)
//  مبنى على هيكل محاسبي مبسط مناسب لمطاعم/كافيهات (SME) مع ضريبة
//  القيمة المضافة، ومخزون، ونقاط ولاء كالتزام.
// ============================================================

export const ACCOUNT_TYPES = {
    asset: 'أصول',
    liability: 'التزامات',
    equity: 'حقوق ملكية',
    revenue: 'إيرادات',
    expense: 'مصروفات'
};

export const NORMAL_SIDE = {
    asset: 'debit',
    expense: 'debit',
    liability: 'credit',
    equity: 'credit',
    revenue: 'credit'
};

export function account(code, name, type, extra = {}) {
    return {
        code: String(code),
        name,
        type,
        normal: NORMAL_SIDE[type] || 'debit',
        system: true,
        active: true,
        ...extra
    };
}

export const DEFAULT_COA = [
    // ---------------- الأصول ----------------
    account('1000', 'النقدية في الصندوق', 'asset'),
    account('1010', 'البنك', 'asset'),
    account('1020', 'محافظ الدفع الإلكتروني', 'asset'),
    account('1030', 'نقدية السائقين (عهدة)', 'asset'),
    account('1100', 'ذمم العملاء', 'asset'),
    account('1120', 'سلف وعُهد الموظفين', 'asset'),
    account('1150', 'سلف ومقدمات الموردين', 'asset'),
    account('1200', 'المخزون', 'asset'),
    account('1250', 'مخزون قيد الطريق', 'asset'),
    account('1290', 'تحويلات مالية معلقة', 'asset'),
    account('1300', 'ضريبة القيمة المضافة — مشتريات', 'asset'),
    account('1400', 'أثاث ومعدات', 'asset'),
    account('1450', 'مجمع الإهلاك', 'asset'),

    // ---------------- الالتزامات ----------------
    account('2000', 'ذمم الموردين', 'liability'),
    account('2100', 'ضريبة القيمة المضافة — مبيعات', 'liability'),
    account('2150', 'ضريبة مستحقة الدفع', 'liability'),
    account('2200', 'رواتب مستحقة', 'liability'),
    account('2250', 'التزام نقاط الولاء', 'liability'),
    account('2300', 'بطاقات هدايا / عربون عملاء', 'liability'),
    account('2350', 'عمولات مستحقة للسائقين', 'liability'),
    account('2400', 'قروض وتسهيلات', 'liability'),

    // ---------------- حقوق الملكية ----------------
    account('3000', 'رأس المال', 'equity'),
    account('3100', 'الأرباح المحتجزة', 'equity'),
    account('3200', 'مسحوبات المالك', 'equity'),

    // ---------------- الإيرادات ----------------
    account('4000', 'مبيعات الطعام والمشروبات', 'revenue'),
    account('4010', 'إيراد التوصيل', 'revenue'),
    account('4020', 'إيراد خدمة الطاولات', 'revenue'),
    account('4030', 'إيراد القاعات والمناسبات', 'revenue'),
    account('4040', 'رسوم خدمة وإضافات محصلة', 'revenue'),
    account('4900', 'خصومات ومردودات المبيعات', 'revenue', { normal: 'debit', contra: true }),

    // ---------------- المصروفات ----------------
    account('5000', 'تكلفة المواد المستهلكة (COGS)', 'expense'),
    account('5010', 'الهدر والتالف', 'expense'),
    account('5100', 'رواتب وأجور', 'expense'),
    account('5110', 'تأمينات وضرائب رواتب', 'expense'),
    account('5200', 'إيجار', 'expense'),
    account('5250', 'كهرباء وماء وغاز', 'expense'),
    account('5300', 'تسويق وإعلان', 'expense'),
    account('5400', 'رسوم بوابات الدفع', 'expense'),
    account('5450', 'عمولات التوصيل والسائقين', 'expense'),
    account('5500', 'صيانة ونظافة', 'expense'),
    account('5600', 'مستلزمات تشغيل وتغليف', 'expense'),
    account('5700', 'برامج واشتراكات', 'expense'),
    account('5800', 'مصروفات متنوعة', 'expense')
];

// أكواد الحسابات المستخدمة آلياً في القيود — مكان واحد للتغيير
export const ACCOUNTS = {
    CASH: '1000',
    BANK: '1010',
    WALLET: '1020',
    DRIVER_CASH: '1030',
    RECEIVABLE: '1100',
    SUPPLIER_ADVANCES: '1150',
    EMPLOYEE_ADVANCES: '1120',
    TRANSIT: '1290',
    INVENTORY: '1200',
    VAT_INPUT: '1300',
    PAYABLE: '2000',
    VAT_OUTPUT: '2100',
    VAT_DUE: '2150',
    PAYROLL_PAYABLE: '2200',
    LOYALTY_LIABILITY: '2250',
    GIFT_CARD_LIABILITY: '2300',
    DRIVER_COMMISSION_PAYABLE: '2350',
    EQUITY: '3000',
    RETAINED: '3100',
    SALES: '4000',
    DELIVERY_REVENUE: '4010',
    SERVICE_REVENUE: '4020',
    FEE_REVENUE: '4040',
    SALES_DISCOUNTS: '4900',
    COGS: '5000',
    WASTE: '5010',
    PAYROLL: '5100',
    RENT: '5200',
    UTILITIES: '5250',
    MARKETING: '5300',
    PAYMENT_FEES: '5400',
    DRIVER_COMMISSIONS: '5450',
    SOFTWARE: '5700',
    MISC: '5800'
};

export function findAccount(accounts, code) {
    return (accounts || []).find(a => a.code === String(code)) || null;
}

export function accountsOfType(accounts, type) {
    return (accounts || []).filter(a => a.type === type && a.active !== false);
}

/** دمج دليل حسابات المستأجر مع الافتراضي (لا نحذف حسابات نظامية) */
export function mergeChartOfAccounts(customAccounts) {
    const map = new Map(DEFAULT_COA.map(a => [a.code, { ...a }]));
    for (const acc of customAccounts || []) {
        if (!acc || !acc.code) continue;
        map.set(String(acc.code), { ...(map.get(String(acc.code)) || {}), ...acc, system: false });
    }
    return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
}
