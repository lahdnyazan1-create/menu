// ============================================================
//  Lamsa Ops — الاشتراكات والخطط (SaaS Billing)
//  تعريف الخطط، الحدود، تجربة مجانية، بوابة المزايا، وفاتورة المنصة.
//  مزايا الخطط تستخدم معرّفات feature-registry الرسمية.
// ============================================================
import { toDate, addDays, diffDays } from '../core/dates.js';

export const PLAN_IDS = ['trial', 'starter', 'growth', 'pro', 'enterprise'];

/**
 * الأسعار شهرية بالدولار (minor) — قابلة للتعديل من إعدادات المنصة.
 */
export const PLANS = {
    trial: {
        id: 'trial',
        name: 'تجربة',
        tagline: '14 يوم لتجربة كل شيء',
        priceMonthly: 0,
        priceYearly: 0,
        trialDays: 14,
        limits: { branches: 1, users: 3, products: 40, monthlyOrders: 300, storageMb: 200 },
        features: [
            'digitalMenu', 'restaurantInfo', 'categoriesProducts', 'pricingSizes', 'basicAddons',
            'menuLink', 'qrCode', 'identityCustomization', 'contactInfo', 'languageSettings',
            'onlineOrders', 'loyalty', 'inventory', 'recipeCosting'
        ]
    },
    starter: {
        id: 'starter',
        name: 'البداية',
        tagline: 'مطعم واحد، فرع واحد',
        priceMonthly: 2900,
        priceYearly: 29000,
        limits: { branches: 1, users: 5, products: 80, monthlyOrders: 800, storageMb: 500 },
        features: [
            'digitalMenu', 'restaurantInfo', 'categoriesProducts', 'pricingSizes', 'basicAddons',
            'menuLink', 'qrCode', 'identityCustomization', 'contactInfo', 'languageSettings',
            'onlineOrders', 'loyalty', 'coupons', 'inventory', 'recipeCosting', 'analyticsPro'
        ]
    },
    growth: {
        id: 'growth',
        name: 'النمو',
        tagline: 'نقاط بيع + محاسبة + توصيل',
        priceMonthly: 7900,
        priceYearly: 79000,
        limits: { branches: 3, users: 20, products: 400, monthlyOrders: 6000, storageMb: 2000 },
        features: [
            'digitalMenu', 'restaurantInfo', 'categoriesProducts', 'pricingSizes', 'basicAddons',
            'menuLink', 'qrCode', 'identityCustomization', 'contactInfo', 'languageSettings',
            'onlineOrders', 'kitchenDisplay', 'tableOrdering', 'loyalty', 'coupons', 'branches',
            'inventory', 'recipeCosting', 'analyticsPro', 'staffManagement'
        ]
    },
    pro: {
        id: 'pro',
        name: 'الاحترافي',
        tagline: 'كل شيء + ذكاء اصطناعي + نطاق خاص',
        priceMonthly: 14900,
        priceYearly: 149000,
        limits: { branches: 10, users: 100, products: 2000, monthlyOrders: 30000, storageMb: 10000 },
        features: [
            'digitalMenu', 'restaurantInfo', 'categoriesProducts', 'pricingSizes', 'basicAddons',
            'menuLink', 'qrCode', 'identityCustomization', 'contactInfo', 'languageSettings',
            'onlineOrders', 'kitchenDisplay', 'tableOrdering', 'loyalty', 'coupons', 'branches',
            'inventory', 'recipeCosting', 'analyticsPro', 'staffManagement', 'customDomain', 'aiAssistant'
        ]
    },
    enterprise: {
        id: 'enterprise',
        name: 'المؤسسات',
        tagline: 'سلاسل وفروع غير محدودة',
        priceMonthly: 29900,
        priceYearly: 299000,
        limits: { branches: 100, users: 1000, products: 20000, monthlyOrders: 500000, storageMb: 100000 },
        features: [
            'digitalMenu', 'restaurantInfo', 'categoriesProducts', 'pricingSizes', 'basicAddons',
            'menuLink', 'qrCode', 'identityCustomization', 'contactInfo', 'languageSettings',
            'onlineOrders', 'kitchenDisplay', 'tableOrdering', 'loyalty', 'coupons', 'branches',
            'inventory', 'recipeCosting', 'analyticsPro', 'staffManagement', 'customDomain', 'aiAssistant'
        ]
    }
};

export const LIMIT_LABELS = {
    branches: 'الفروع',
    users: 'المستخدمون',
    products: 'الأصناف',
    monthlyOrders: 'الطلبات الشهرية',
    storageMb: 'التخزين (MB)'
};

export function getPlan(id) {
    return PLANS[id] || PLANS.trial;
}

export function planAllows(planId, featureId) {
    return getPlan(planId).features.includes(featureId);
}

export function limitFor(planId, resource) {
    return getPlan(planId).limits[resource] ?? 0;
}

export function checkLimit(planId, resource, currentCount) {
    const limit = limitFor(planId, resource);
    const used = Number(currentCount) || 0;
    return {
        resource,
        limit,
        used,
        remaining: Math.max(0, limit - used),
        // تجاوز الحد يعني أن الاستخدام أصبح أكبر من المسموح (الوصول للحد مسموح)
        exceeded: limit > 0 && used > limit,
        nearLimit: limit > 0 && used / limit >= 0.8,
        pct: limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0
    };
}

/** حالة الاشتراك (تجربة/نشط/منتهي/موقوف) */
export function subscriptionState(subscription, now = new Date()) {
    const sub = subscription || {};
    const plan = getPlan(sub.planId || 'trial');
    const current = toDate(now);
    const trialEnd = toDate(sub.trialEndsAt);
    const periodEnd = toDate(sub.currentPeriodEnd);
    const cancelled = sub.status === 'cancelled';

    if (sub.status === 'suspended') {
        return { status: 'suspended', active: false, plan, label: 'موقوف', daysLeft: 0 };
    }
    if (plan.id === 'trial' || sub.status === 'trialing') {
        const daysLeft = trialEnd ? diffDays(current, trialEnd) : 0;
        return {
            status: daysLeft >= 0 ? 'trialing' : 'expired',
            active: daysLeft >= 0,
            plan,
            label: daysLeft >= 0 ? `تجربة (${daysLeft} يوم)` : 'انتهت التجربة',
            daysLeft: Math.max(0, daysLeft),
            trialEndsAt: trialEnd
        };
    }
    if (periodEnd && current > periodEnd) {
        const grace = toDate(sub.graceEndsAt);
        const inGrace = grace && current <= grace;
        return {
            status: inGrace ? 'grace' : 'past_due',
            active: !!inGrace,
            expired: !inGrace,
            plan,
            label: inGrace ? 'فترة سماح' : 'متأخر السداد',
            daysLeft: 0,
            currentPeriodEnd: periodEnd
        };
    }
    if (cancelled) {
        return { status: 'cancelled', active: periodEnd ? current <= periodEnd : false, plan, label: 'ملغى (حتى نهاية الفترة)', daysLeft: periodEnd ? Math.max(0, diffDays(current, periodEnd)) : 0 };
    }
    return {
        status: 'active',
        active: true,
        plan,
        label: 'نشط',
        daysLeft: periodEnd ? Math.max(0, diffDays(current, periodEnd)) : null,
        currentPeriodEnd: periodEnd
    };
}

export function startTrial(now = new Date(), days = 14) {
    const start = toDate(now);
    return {
        planId: 'trial',
        status: 'trialing',
        startedAt: start.toISOString(),
        trialEndsAt: addDays(start, days).toISOString(),
        currentPeriodEnd: null
    };
}

export function nextBillingDate(subscription) {
    return toDate(subscription?.currentPeriodEnd);
}

/** حساب فاتورة المنصة (اشتراك + فروع إضافية + رسائل/طلبات إضافية) */
export function platformInvoice({ planId, cycle = 'monthly', extraBranches = 0, branchPrice = 1900, discountPct = 0, taxRate = 0 }) {
    const plan = getPlan(planId);
    const base = cycle === 'yearly' ? plan.priceYearly : plan.priceMonthly;
    const extra = Math.max(0, Number(extraBranches) || 0) * Math.round(Number(branchPrice) || 0) * (cycle === 'yearly' ? 12 : 1);
    const subtotal = base + extra;
    const discount = Math.round((subtotal * Math.max(0, Math.min(100, Number(discountPct) || 0))) / 100);
    const taxable = subtotal - discount;
    const tax = Math.round((taxable * Math.max(0, Number(taxRate) || 0)) / 100);
    return { plan, cycle, base, extra, subtotal, discount, tax, total: taxable + tax };
}

/** مقارنة خطط للعرض في صفحة الأسعار */
export function comparePlans() {
    return PLAN_IDS.map(id => {
        const p = PLANS[id];
        return {
            ...p,
            monthlyLabel: p.priceMonthly ? (p.priceMonthly / 100).toFixed(0) : '0',
            yearlyLabel: p.priceYearly ? (p.priceYearly / 100).toFixed(0) : '0',
            savingsPct: p.priceMonthly ? Math.round((1 - p.priceYearly / (p.priceMonthly * 12)) * 100) : 0
        };
    });
}
