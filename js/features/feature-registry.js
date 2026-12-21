// ============================================================
//  كتالوج المزايا (Feature Registry) — نسخة مطابقة لـ PRD
//  Core (defaultEnabled: true):
//    digitalMenu, restaurantInfo, categoriesProducts,
//    pricingSizes, basicAddons, menuLink, qrCode,
//    identityCustomization, contactInfo, languageSettings
//  Optional (defaultEnabled: false):
//    onlineOrders, kitchenDisplay, tableOrdering, loyalty,
//    coupons, branches, inventory, recipeCosting,
//    analyticsPro, staffManagement, customDomain, aiAssistant
//  ملاحظة: showOffers/showSocialLinks/showRestaurantInfo أصبحت
//  جزءاً من design.visibility فقط (لم تعد ميزات مستقلة).
// ============================================================

export const FEATURES = {
    // ---------------- Core ----------------
    digitalMenu: {
        id: 'digitalMenu',
        label: 'القائمة الرقمية',
        category: 'Core',
        defaultEnabled: true,
        description: 'عرض الأقسام والأصناف وتفاعلها في الصفحة العامة'
    },
    restaurantInfo: {
        id: 'restaurantInfo',
        label: 'معلومات المطعم',
        category: 'Core',
        defaultEnabled: true,
        description: 'عرض معلومات المطعم من بيانات tenants/{slug}'
    },
    categoriesProducts: {
        id: 'categoriesProducts',
        label: 'الأقسام والأصناف',
        category: 'Core',
        defaultEnabled: true,
        description: 'إدارة الأقسام والأصناف وتفاصيل كل منهما'
    },
    pricingSizes: {
        id: 'pricingSizes',
        label: 'الأسعار والأحجام',
        category: 'Core',
        defaultEnabled: true,
        description: 'الأسعار حسب الحجم (S/M/L) أو السعر الموحد'
    },
    basicAddons: {
        id: 'basicAddons',
        label: 'إضافات أساسية',
        category: 'Core',
        defaultEnabled: true,
        description: 'الإضافات الأساسية المتاحة للصنف'
    },
    menuLink: {
        id: 'menuLink',
        label: 'روابط القوالب/المنيو',
        category: 'Core',
        defaultEnabled: true,
        description: 'روابط قابلة للنقل بين الصفحات والقوالب'
    },
    qrCode: {
        id: 'qrCode',
        label: 'QR للروابط',
        category: 'Core',
        defaultEnabled: true,
        description: 'رموز QR للروابط العامة'
    },
    identityCustomization: {
        id: 'identityCustomization',
        label: 'تخصيص الهوية',
        category: 'Core',
        defaultEnabled: true,
        description: 'تعديل اسم المطاعم، الشعار، الواجهة والتسويق'
    },
    contactInfo: {
        id: 'contactInfo',
        label: 'معلومات التواصل',
        category: 'Core',
        defaultEnabled: true,
        description: 'الهاتف، واتساب، الخرائط، وسائل التواصل الاجتماعي'
    },
    languageSettings: {
        id: 'languageSettings',
        label: 'إعدادات اللغة',
        category: 'Core',
        defaultEnabled: true,
        description: 'اتجاه RTL وخيارات اللغة'
    },
    // ---------------- Optional ----------------
    onlineOrders: {
        id: 'onlineOrders',
        label: 'الطلبات الإلكترونية',
        category: 'Optional',
        defaultEnabled: false,
        description: 'إنشاء طلبات إلكترونية من المنيو'
    },
    kitchenDisplay: {
        id: 'kitchenDisplay',
        label: 'لوحة الطبخ',
        category: 'Optional',
        defaultEnabled: false,
        description: 'لوحة طبخ مشتركة للطلبات'
    },
    tableOrdering: {
        id: 'tableOrdering',
        label: 'طلب من الطاولة',
        category: 'Optional',
        defaultEnabled: false,
        description: 'طلب عبر الطاولة'
    },
    loyalty: {
        id: 'loyalty',
        label: 'الولاء',
        category: 'Optional',
        defaultEnabled: false,
        description: 'برنامج ولاء العملاء'
    },
    coupons: {
        id: 'coupons',
        label: 'الكوبونات',
        category: 'Optional',
        defaultEnabled: false,
        description: 'قسائم وخصومات'
    },
    branches: {
        id: 'branches',
        label: 'الفروع',
        category: 'Optional',
        defaultEnabled: false,
        description: 'إدارة فروع متعددة'
    },
    inventory: {
        id: 'inventory',
        label: 'المخزون',
        category: 'Optional',
        defaultEnabled: false,
        description: 'إدارة المخزون والتنبيهات'
    },
    recipeCosting: {
        id: 'recipeCosting',
        label: 'تكلفة الوصفات',
        category: 'Optional',
        defaultEnabled: false,
        description: 'حساب تكلفة الوصفات'
    },
    analyticsPro: {
        id: 'analyticsPro',
        label: 'التحليلات المتقدمة',
        category: 'Optional',
        defaultEnabled: false,
        description: 'تحليلات متقدمة للطلبات والمالية'
    },
    staffManagement: {
        id: 'staffManagement',
        label: 'إدارة الموظفين',
        category: 'Optional',
        defaultEnabled: false,
        description: 'إدارة حسابات الموظفين والصلاحيات'
    },
    customDomain: {
        id: 'customDomain',
        label: 'نطاق مخصص',
        category: 'Optional',
        defaultEnabled: false,
        description: 'نطاق مخصص للمنصة'
    },
    aiAssistant: {
        id: 'aiAssistant',
        label: 'المساعد الذكي',
        category: 'Optional',
        defaultEnabled: false,
        description: 'مساعد ذكي للأسئلة والطلب'
    }
};

export function listFeatures() {
    return Object.values(FEATURES);
}

export function getFeature(id) {
    return FEATURES[id] || null;
}
