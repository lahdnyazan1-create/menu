// ============================================================
//  Lamsa Platform — قوالب الباقات (قابلة للتعديل من لوحة المالك)
//  الباقات هنا "قوالب" فقط؛ لا بوابة دفع ولا تجديد تلقائي.
//  السعر مرجعي للعرض/التقارير، والتحصيل يتم خارج المنصة.
// ============================================================

import { SYSTEMS, expandDependencies } from './catalog.js';

const MENU_CORE = [
    'digitalMenu', 'restaurantInfo', 'categoriesProducts', 'pricingSizes',
    'basicAddons', 'menuLink', 'qrCode', 'identityCustomization', 'contactInfo', 'languageSettings'
];

export const DEFAULT_PLANS = {
    trial: {
        id: 'trial',
        name: 'تجربة',
        description: 'لتفعيل مطعم جديد قبل التعاقد',
        priceMonthly: 0,
        priceYearly: 0,
        trialDays: 14,
        limits: { branches: 1, users: 3, devices: 2, products: 40, monthlyOrders: 300, storageMb: 200 },
        features: [...MENU_CORE, 'onlineOrders', 'loyalty', 'inventory', 'recipes']
    },
    starter: {
        id: 'starter',
        name: 'البداية',
        description: 'مطعم واحد وقائمة رقمية + مخزون أساسي',
        priceMonthly: 2900,
        priceYearly: 29000,
        limits: { branches: 1, users: 5, devices: 2, products: 80, monthlyOrders: 800, storageMb: 500 },
        features: [...MENU_CORE, 'onlineOrders', 'loyalty', 'coupons', 'inventory', 'recipes', 'reports']
    },
    growth: {
        id: 'growth',
        name: 'النمو',
        description: 'نقطة بيع + محاسبة + توصيل',
        priceMonthly: 7900,
        priceYearly: 79000,
        limits: { branches: 3, users: 20, devices: 6, products: 400, monthlyOrders: 6000, storageMb: 2000 },
        features: [
            ...MENU_CORE, 'onlineOrders', 'kitchenDisplay', 'tableOrdering',
            'pos', 'sales', 'discounts', 'payments',
            'inventory', 'purchasing', 'recipes', 'wasteCount',
            'accounting', 'vat', 'reports',
            'loyalty', 'coupons', 'staffManagement',
            'delivery', 'drivers', 'branches', 'auditLog', 'backups', 'cloudSync'
        ]
    },
    pro: {
        id: 'pro',
        name: 'الاحترافي',
        description: 'كل شيء + ذكاء اصطناعي + نطاق خاص + أدوار مخصصة',
        priceMonthly: 14900,
        priceYearly: 149000,
        limits: { branches: 10, users: 60, devices: 20, products: 3000, monthlyOrders: 30000, storageMb: 10000 },
        features: [
            ...MENU_CORE, 'onlineOrders', 'kitchenDisplay', 'tableOrdering',
            'pos', 'sales', 'discounts', 'payments',
            'inventory', 'purchasing', 'recipes', 'wasteCount',
            'accounting', 'vat', 'reports', 'analyticsPro',
            'loyalty', 'coupons', 'staffManagement',
            'delivery', 'drivers', 'branches',
            'customDomain', 'aiAssistant', 'auditLog', 'customRoles', 'backups', 'cloudSync', 'apiAccess'
        ]
    },
    enterprise: {
        id: 'enterprise',
        name: 'المؤسسات',
        description: 'باقة تفصيلية تُبنى للمطعم حسب الاتفاق',
        priceMonthly: null,
        priceYearly: null,
        limits: { branches: 999, users: 999, devices: 999, products: 999999, monthlyOrders: 999999, storageMb: 100000 },
        features: Object.keys(SYSTEMS)
    }
};

export const PLAN_IDS = Object.keys(DEFAULT_PLANS);

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** تطبيع باقة قادمة من التخزين (لوحة المالك قد تعدّلها) */
export function normalizePlan(input = {}) {
    const id = String(input.id || '').trim();
    if (!id) throw new Error('الباقة تحتاج معرّفاً');
    const features = expandDependencies(
        (Array.isArray(input.features) ? input.features : []).filter(f => SYSTEMS[f])
    );
    const limits = {};
    const rawLimits = isPlainObject(input.limits) ? input.limits : {};
    for (const [key, value] of Object.entries(rawLimits)) {
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0) throw new Error(`حد غير صالح: ${key}`);
        limits[key] = Math.floor(num);
    }
    const priceMonthly = input.priceMonthly === null || input.priceMonthly === undefined
        ? null : Math.max(0, Math.round(Number(input.priceMonthly) || 0));
    const priceYearly = input.priceYearly === null || input.priceYearly === undefined
        ? null : Math.max(0, Math.round(Number(input.priceYearly) || 0));
    return {
        id,
        name: String(input.name || id).slice(0, 60),
        description: String(input.description || '').slice(0, 200),
        priceMonthly,
        priceYearly,
        trialDays: Number.isFinite(Number(input.trialDays)) ? Math.max(0, Math.floor(Number(input.trialDays))) : undefined,
        limits,
        features,
        updatedAt: input.updatedAt || null
    };
}

/** دمج تعديلات لوحة المالك على القوالب الافتراضية */
export function buildPlanRegistry(storedPlans = []) {
    const registry = { ...DEFAULT_PLANS };
    for (const plan of Array.isArray(storedPlans) ? storedPlans : []) {
        try {
            const normalized = normalizePlan(plan);
            registry[normalized.id] = normalized;
        } catch {
            // نتجاهل القالب التالف بدل إسقاط كل اللوحة
        }
    }
    return registry;
}

export function getPlan(registry, planId) {
    const plans = registry && registry.starter ? registry : DEFAULT_PLANS;
    return plans[planId] || plans.starter;
}

/** تحقق من اتساق الباقة قبل الحفظ */
export function validatePlan(plan) {
    const errors = [];
    if (!plan?.id || !/^[a-z0-9][a-z0-9_-]{1,30}$/.test(plan.id)) errors.push('معرّف الباقة يجب أن يكون لاتينياً صغيراً');
    if (!plan?.name) errors.push('اسم الباقة مطلوب');
    for (const feature of plan?.features || []) {
        if (!SYSTEMS[feature]) errors.push(`ميزة غير معروفة: ${feature}`);
    }
    for (const [key, value] of Object.entries(plan?.limits || {})) {
        if (!Number.isFinite(Number(value)) || Number(value) < 0) errors.push(`حد غير صالح: ${key}`);
    }
    if (plan?.priceMonthly !== null && !Number.isFinite(Number(plan?.priceMonthly))) errors.push('سعر شهري غير صالح');
    return { ok: errors.length === 0, errors };
}

/** مقارنة باقات لعرض الفروقات */
export function comparePlans(registry = DEFAULT_PLANS) {
    return Object.values(registry).map(plan => ({
        id: plan.id,
        name: plan.name,
        priceMonthly: plan.priceMonthly,
        limits: plan.limits,
        featuresCount: plan.features.length,
        features: plan.features
    }));
}
