// ============================================================
//  Lamsa Platform — كتالوج الأنظمة والميزات (Entitlements Catalog)
//  مصدر واحد للحقيقة يستخدمه: السيرفر (Functions)، لوحة المالك،
//  ولوحة المطعم. كل معرّف هنا قابل للتفعيل/التعطيل لكل مطعم على حدة.
//  لا يحتوي هذا الملف أي بيانات عميل ولا مفاتيح.
// ============================================================

export const SYSTEM_GROUPS = {
    menu: 'القائمة الرقمية',
    sales: 'المبيعات ونقطة البيع',
    inventory: 'المخزون والمشتريات',
    finance: 'المحاسبة والتقارير',
    growth: 'الولاء والتسويق',
    delivery: 'التوصيل والسائقون',
    platform: 'المنصة والبنية'
};

/**
 * features: خريطة id → { group, label, description, requires[], core }
 * requires: ميزات يجب تفعيلها تلقائياً عند تفعيل هذه (اعتماديات).
 */
export const SYSTEMS = {
    // ---------------- القائمة الرقمية ----------------
    digitalMenu: { group: 'menu', label: 'القائمة الرقمية', description: 'صفحة المنيو العامة /r/{slug}', core: true },
    restaurantInfo: { group: 'menu', label: 'معلومات المطعم', description: 'بيانات التواصل والموقع', core: true },
    categoriesProducts: { group: 'menu', label: 'الأقسام والأصناف', description: 'إدارة الأصناف والأقسام', core: true, requires: ['digitalMenu'] },
    pricingSizes: { group: 'menu', label: 'الأسعار والأحجام', description: 'أحجام S/M/L وإضافات', core: true },
    basicAddons: { group: 'menu', label: 'الإضافات', description: 'إضافات الأصناف', core: true },
    menuLink: { group: 'menu', label: 'روابط المنيو', description: 'روابط وQR قابلة للمشاركة', core: true },
    qrCode: { group: 'menu', label: 'رمز QR', description: 'توليد رمز QR للمنيو', core: true },
    identityCustomization: { group: 'menu', label: 'الهوية البصرية', description: 'شعار وألوان وقوالب', core: true },
    contactInfo: { group: 'menu', label: 'بيانات التواصل', description: 'هاتف وعنوان وساعات العمل', core: true },
    languageSettings: { group: 'menu', label: 'إعدادات اللغة', description: 'لغة الواجهة العامة', core: true },
    onlineOrders: { group: 'menu', label: 'الطلبات أونلاين', description: 'سلة وطلب واتساب', requires: ['digitalMenu'] },
    kitchenDisplay: { group: 'menu', label: 'شاشة المطبخ', description: 'عرض الطلبات للمطبخ', requires: ['onlineOrders'] },
    tableOrdering: { group: 'menu', label: 'الطلب من الطاولة', description: 'طلب عبر QR الطاولة', requires: ['digitalMenu'] },

    // ---------------- المبيعات ----------------
    // سجل المبيعات لا يعتمد على نقطة البيع (طلبات أونلاين تُنتج مبيعات أيضاً)
    sales: { group: 'sales', label: 'سجل المبيعات', description: 'الفواتير والاسترداد', requires: ['categoriesProducts'] },
    pos: { group: 'sales', label: 'نقطة البيع', description: 'شاشة كاشير كاملة', requires: ['sales'] },
    discounts: { group: 'sales', label: 'الخصومات والكوبونات', description: 'خصم طلب/أصناف وكوبونات', requires: ['sales'] },
    payments: { group: 'sales', label: 'تسجيل الدفعات', description: 'نقد/بطاقة/محفظة/آجل', requires: ['sales'] },

    // ---------------- المخزون ----------------
    inventory: { group: 'inventory', label: 'المخزون', description: 'أرصدة وحركات وتقييم', requires: ['categoriesProducts'] },
    purchasing: { group: 'inventory', label: 'المشتريات', description: 'أوامر شراء واستلام وموردون', requires: ['inventory'] },
    recipes: { group: 'inventory', label: 'الوصفات والتكلفة', description: 'تكلفة الحصة والهامش', requires: ['inventory'] },
    wasteCount: { group: 'inventory', label: 'الهدر والجرد', description: 'تالف وجرد وتحويل', requires: ['inventory'] },

    // ---------------- المالية ----------------
    accounting: { group: 'finance', label: 'المحاسبة', description: 'قيود ودفاتر وميزان', requires: ['sales'] },
    vat: { group: 'finance', label: 'الضريبة', description: 'تقرير وإقفال ضريبة', requires: ['accounting'] },
    reports: { group: 'finance', label: 'التقارير', description: 'تقارير تشغيلية ومالية' },
    analyticsPro: { group: 'finance', label: 'تحليلات متقدمة', description: 'مؤشرات ومقارنات', requires: ['reports'] },

    // ---------------- النمو ----------------
    loyalty: { group: 'growth', label: 'الولاء', description: 'نقاط وشرائح', requires: ['sales'] },
    coupons: { group: 'growth', label: 'الكوبونات', description: 'كوبونات وحملات' },
    staffManagement: { group: 'growth', label: 'إدارة الفريق', description: 'مستخدمون وأدوار' },

    // ---------------- التوصيل ----------------
    delivery: { group: 'delivery', label: 'التوصيل', description: 'مناطق وطلبات توصيل', requires: ['sales'] },
    drivers: { group: 'delivery', label: 'السائقون', description: 'إسناد وعمولات وتحصيل', requires: ['delivery'] },

    // ---------------- المنصة ----------------
    branches: { group: 'platform', label: 'تعدد الفروع', description: 'فروع متعددة وعزل بيانات' },
    customDomain: { group: 'platform', label: 'النطاق الخاص', description: 'ربط دومين للمطعم' },
    aiAssistant: { group: 'platform', label: 'مساعد الذكاء الاصطناعي', description: 'تنبؤ ورؤى وأسئلة' },
    auditLog: { group: 'platform', label: 'سجل التدقيق', description: 'تتبع العمليات الحساسة' },
    customRoles: { group: 'platform', label: 'أدوار مخصصة', description: 'إنشاء أدوار بصلاحيات محددة' },
    backups: { group: 'platform', label: 'النسخ الاحتياطي', description: 'نسخ واستعادة' },
    cloudSync: { group: 'platform', label: 'المزامنة السحابية', description: 'مزامنة محلي ↔ سحابة' },
    apiAccess: { group: 'platform', label: 'واجهة API', description: 'تكامل خارجي' }
};

export const SYSTEM_IDS = Object.keys(SYSTEMS);

/** أسماء قديمة مستخدمة في feature-registry/الخطط السابقة */
export const SYSTEM_ALIASES = {
    recipeCosting: 'recipes',
    orders: 'onlineOrders',
    qr: 'qrCode',
    search: 'digitalMenu',
    menuLink: 'menuLink'
};

export function canonicalSystemId(id) {
    if (!id) return null;
    if (SYSTEMS[id]) return id;
    const alias = SYSTEM_ALIASES[id];
    return alias && SYSTEMS[alias] ? alias : null;
}

export const STORAGE_MODES = {
    local: {
        id: 'local',
        label: 'محلي فقط',
        description: 'قاعدة البيانات داخل جهاز/خادم المطعم. لا تُرسل بيانات التشغيل للسحابة.',
        requiresCloud: false,
        remoteMonitoring: false
    },
    hybrid: {
        id: 'hybrid',
        label: 'محلي + سحابة',
        description: 'العمليات محلياً بسرعة، ومزامنة للسحابة عند توفر الإنترنت للمتابعة والنسخ.',
        requiresCloud: true,
        remoteMonitoring: true
    },
    cloud: {
        id: 'cloud',
        label: 'سحابي',
        description: 'البيانات الأساسية في السحابة مع تخزين مؤقت محلي للعمل عند الانقطاع.',
        requiresCloud: true,
        remoteMonitoring: true
    }
};

export const LICENSE_STATES = {
    active: 'نشط',
    grace: 'فترة سماح',
    trial: 'تجربة',
    scheduled: 'لم يبدأ',
    expired: 'منتهي',
    suspended: 'موقوف'
};

/** ترتيب عرض المجموعات */
export const GROUP_ORDER = ['menu', 'sales', 'inventory', 'finance', 'growth', 'delivery', 'platform'];

/** كل ميزة تتطلب سلسلة اعتماديات — تُرجع القائمة النهائية المغلقة */
export function expandDependencies(featureIds = []) {
    const result = new Set();
    const visit = (id, stack = new Set()) => {
        if (!SYSTEMS[id] || stack.has(id)) return;
        stack.add(id);
        result.add(id);
        for (const dep of SYSTEMS[id].requires || []) visit(dep, stack);
    };
    for (const id of featureIds) {
        const canonical = canonicalSystemId(id);
        if (canonical) visit(canonical);
    }
    return [...result];
}

/**
 * إبقاء الميزات التي تحققت اعتمادياتها فقط.
 * تُستخدم بعد دمج الباقة والتخصيصات: تعطيل المخزون يُسقط الوصفات
 * والمشتريات ولا يُعاد تفعيله بسبب ميزة تابعة.
 */
export function pruneUnsatisfied(featureIds = []) {
    const enabled = new Set(featureIds.filter(id => SYSTEMS[id]));
    let changed = true;
    while (changed) {
        changed = false;
        for (const id of [...enabled]) {
            const requires = SYSTEMS[id].requires || [];
            if (requires.some(dep => !enabled.has(dep))) {
                enabled.delete(id);
                changed = true;
            }
        }
    }
    return [...enabled];
}

/** ميزات أساسية لا يمكن تعطيلها (تبقى حتى لو أُوقف الاشتراك؟ لا — تُعطّل كلها عند الإيقاف) */
export function coreSystems() {
    return SYSTEM_IDS.filter(id => SYSTEMS[id].core);
}

/** ترتيب/تجميع لعرض المصفوفة في اللوحة */
export function groupedSystems() {
    return GROUP_ORDER.map(group => ({
        group,
        label: SYSTEM_GROUPS[group],
        items: SYSTEM_IDS.filter(id => SYSTEMS[id].group === group).map(id => ({ id, ...SYSTEMS[id] }))
    }));
}
