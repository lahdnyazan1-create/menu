// ============================================================
//  Lamsa Ops — نظام الولاء الكامل (Loyalty)
//  نقاط، مستويات، استبدال، كوبونات، انتهاء صلاحية، تحليلات،
//  وتقييم التزام المحاسبة (قيمة النقاط = التزام مالي).
// ============================================================
import { pct, safeRatio } from '../core/money.js';
import { toDate, addDays } from '../core/dates.js';

export const DEFAULT_LOYALTY = {
    enabled: true,
    // كسب: نقطة لكل وحدة عملة (1 ₪ = 1 نقطة)
    pointsPerCurrency: 1,
    // استبدال: 100 نقطة = 1 وحدة عملة
    pointsPerCurrencyValue: 100,
    minRedeemPoints: 200,
    maxRedeemPctOfBill: 50,
    expiryDays: 365,
    excludedChannels: [],
    // مستويات
    tiers: [
        { id: 'bronze', name: 'فضي', minSpend: 0, multiplier: 1, perks: ['كسب نقاط على كل طلب'] },
        { id: 'silver', name: 'ذهبي', minSpend: 50000, multiplier: 1.25, perks: ['نقاط ×1.25', 'هدية عيد ميلاد'] },
        { id: 'gold', name: 'بلاتيني', minSpend: 200000, multiplier: 1.5, perks: ['نقاط ×1.5', 'توصيل مجاني', 'أولوية في الطلبات'] }
    ],
    // ساعات مكافأة مزدوجة (اختياري)
    happyHours: [],
    referralPoints: 500,
    welcomePoints: 0,
    // مكافأة عيد الميلاد: تُمنح مرة واحدة في سنة الميلاد عند أول فاتورة
    birthdayRewardEnabled: false,
    birthdayRewardPoints: 100,
    // نافذة الاستحقاق بعد يوم الميلاد (0 = يوم الميلاد فقط)
    birthdayRewardWindowDays: 7
};

export function normalizeLoyalty(settings) {
    const s = settings || {};
    return {
        ...DEFAULT_LOYALTY,
        ...s,
        tiers: (s.tiers && s.tiers.length ? s.tiers : DEFAULT_LOYALTY.tiers)
            .map(t => ({ ...t, minSpend: Math.round(Number(t.minSpend) || 0), multiplier: Number(t.multiplier) || 1 }))
            .sort((a, b) => a.minSpend - b.minSpend)
    };
}

/** المستوى الحالي حسب إجمالي إنفاق العميل (lifetime، minor units) */
export function tierFor(totalSpendMinor, settings) {
    const s = normalizeLoyalty(settings);
    let tier = s.tiers[0];
    for (const t of s.tiers) {
        if (Number(totalSpendMinor) >= t.minSpend) tier = t;
    }
    return tier;
}

export function nextTier(totalSpendMinor, settings) {
    const s = normalizeLoyalty(settings);
    const current = tierFor(totalSpendMinor, s);
    const idx = s.tiers.findIndex(t => t.id === current.id);
    const next = s.tiers[idx + 1] || null;
    if (!next) return { next: null, remaining: 0, progressPct: 100 };
    const span = next.minSpend - current.minSpend;
    const done = Number(totalSpendMinor) - current.minSpend;
    return {
        next,
        remaining: next.minSpend - Number(totalSpendMinor),
        progressPct: span > 0 ? Math.min(100, Math.round((done / span) * 100)) : 100
    };
}

/** نقاط مكتسبة على فاتورة */
export function earnPoints({ totalMinor, settings, totalSpendMinor = 0, channel = null, at = new Date() }) {
    const s = normalizeLoyalty(settings);
    if (!s.enabled) return 0;
    if (channel && s.excludedChannels.includes(channel)) return 0;
    const tier = tierFor(totalSpendMinor, s);

    // ساعات مزدوجة
    let multiplier = tier.multiplier;
    const hour = toDate(at).getHours();
    for (const hh of s.happyHours || []) {
        if (hour >= hh.fromHour && hour < hh.toHour) multiplier *= Number(hh.multiplier) || 1;
    }

    // 1 وحدة عملة = pointsPerCurrency نقطة
    const units = totalMinor / 100; // minor له عملات بخانتين — نستخدم القيمة العشرية
    return Math.floor(units * (Number(s.pointsPerCurrency) || 0) * multiplier);
}

/** قيمة النقاط نقداً (minor) */
export function pointsValue(points, settings) {
    const s = normalizeLoyalty(settings);
    const rate = Math.max(1, Number(s.pointsPerCurrencyValue) || 100);
    return Math.floor((Math.max(0, Number(points) || 0) / rate) * 100);
}

/** كم نقطة تلزم لخصم مبلغ */
export function pointsForDiscount(amountMinor, settings) {
    const s = normalizeLoyalty(settings);
    const rate = Math.max(1, Number(s.pointsPerCurrencyValue) || 100);
    return Math.ceil(((Number(amountMinor) || 0) / 100) * rate);
}

/** أقصى نقاط يمكن استخدامها على فاتورة */
export function maxRedeemable({ customerPoints = 0, netSubtotal = 0, settings }) {
    const s = normalizeLoyalty(settings);
    const maxDistinctValue = pct(netSubtotal, Math.min(100, Number(s.maxRedeemPctOfBill) || 0));
    const byBalance = pointsValue(customerPoints, s);
    const cap = Math.min(maxDistinctValue, byBalance);
    const pointsNeeded = pointsForDiscount(cap, s);
    const eligible = customerPoints >= Number(s.minRedeemPoints);
    return {
        maxValue: eligible ? Math.min(cap, pointsValue(customerPoints, s)) : 0,
        maxPoints: eligible ? Math.min(customerPoints, pointsNeeded) : 0,
        eligible,
        reason: eligible ? null : `الحد الأدنى للاستبدال ${s.minRedeemPoints} نقطة`
    };
}

/** صلاحية/انتهاء نقاط عميل */
export function pointsExpiry(customer, settings) {
    const s = normalizeLoyalty(settings);
    if (!s.expiryDays) return null;
    const last = toDate(customer?.lastEarnAt || customer?.lastVisitAt || customer?.createdAt);
    if (!last) return null;
    return addDays(last, s.expiryDays);
}

export function loyaltyLiability(customers, settings) {
    const totalPoints = (customers || []).reduce((a, c) => a + (Number(c.points) || 0), 0);
    return { totalPoints, value: pointsValue(totalPoints, settings) };
}

/** توليد كود كوبون */
export function generateCouponCode(prefix = 'LAMSA') {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return `${prefix}-${code}`;
}

/**
 * التحقق من كوبون مقابل فاتورة.
 * coupon: { code, type: 'percent'|'amount'|'free_delivery', value, minSubtotal,
 *           maxUses, uses, perCustomerLimit, startsAt, expiresAt, branchIds[], productIds[],
 *           channels[], active, stackable }
 */
export function validateCoupon(coupon, context = {}) {
    const now = toDate(context.now) || new Date();
    const { subtotal = 0, branchId = null, channel = null, customer = null, productIds = [], hasOtherDiscounts = false } = context;
    const fail = (reason) => ({ valid: false, reason, discount: 0 });

    if (!coupon) return fail('الكوبون غير موجود');
    if (coupon.active === false) return fail('الكوبون موقوف');
    if (!coupon.stackable && hasOtherDiscounts) return fail('لا يمكن دمج الكوبون مع خصومات أخرى');
    if (coupon.startsAt && now < toDate(coupon.startsAt)) return fail('لم يبدأ الكوبون بعد');
    if (coupon.expiresAt && now > toDate(coupon.expiresAt)) return fail('انتهت صلاحية الكوبون');
    if (coupon.maxUses && Number(coupon.uses || 0) >= Number(coupon.maxUses)) return fail('استُنفدت مرات استخدام الكوبون');
    if (coupon.branchIds && coupon.branchIds.length && branchId && !coupon.branchIds.includes(branchId)) return fail('الكوبون غير متاح لهذا الفرع');
    if (coupon.channels && coupon.channels.length && channel && !coupon.channels.includes(channel)) return fail('الكوبون غير متاح لقناة البيع هذه');
    if (coupon.minSubtotal && subtotal < coupon.minSubtotal) {
        return fail(`الحد الأدنى للكوبون ${(coupon.minSubtotal / 100).toFixed(2)}`);
    }

    if (coupon.perCustomerLimit && customer) {
        const used = Number(customer.couponUses?.[coupon.code] || 0);
        if (used >= Number(coupon.perCustomerLimit)) return fail('استخدمت هذا الكوبون بالحد الأقصى');
    }
    if (coupon.firstOrderOnly && customer && Number(customer.ordersCount || 0) > 0) {
        return fail('الكوبون للطلب الأول فقط');
    }

    // كوبون على أصناف محددة
    let eligibleBase = subtotal;
    if (coupon.productIds && coupon.productIds.length) {
        const needsProducts = context.lines || [];
        if (!needsProducts.length) return fail('الكوبون مخصص لأصناف محددة');
        eligibleBase = needsProducts
            .filter(l => coupon.productIds.includes(l.productId))
            .reduce((a, l) => a + (l.total || l.net || 0), 0);
        if (eligibleBase <= 0) return fail('الكوبون لا ينطبق على أصناف السلة');
    }

    let discount = 0;
    switch (coupon.type) {
        case 'percent':
            discount = pct(eligibleBase, Math.min(100, Number(coupon.value) || 0));
            if (coupon.maxDiscount) discount = Math.min(discount, Number(coupon.maxDiscount));
            break;
        case 'amount':
            discount = Math.min(eligibleBase, Math.max(0, Math.round(Number(coupon.value) || 0)));
            break;
        case 'free_delivery':
            discount = Math.max(0, Math.round(Number(context.deliveryFee) || 0));
            break;
        default:
            return fail('نوع كوبون غير معروف');
    }
    if (discount <= 0) return fail('لا يوجد خصم مستحق');
    return { valid: true, reason: null, discount, type: coupon.type, code: coupon.code };
}

/** نافذة عيد الميلاد الفعلية لعميل في تاريخ معين (تشمل عبور رأس السنة). */
export function birthdayRewardWindow(customer, { settings, at = new Date() } = {}) {
    const s = normalizeLoyalty(settings);
    if (!s.enabled || !s.birthdayRewardEnabled) return null;
    const birthday = String(customer?.birthday || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return null;
    const date = toDate(at);
    if (!date) return null;
    const [, month, day] = birthday.split('-').map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const windowDays = Math.max(0, Math.min(60, Math.round(Number(s.birthdayRewardWindowDays) || 0)));
    // نفحص سنة التاريخ وسنة الميلاد السابقة لالتقاط النافذة العابرة لرأس السنة.
    for (const year of [date.getFullYear(), date.getFullYear() - 1]) {
        const start = new Date(year, month - 1, day, 0, 0, 0, 0);
        // تواريخ غير موجودة (29 فبراير في سنة غير كبيسة) تُرفض تلقائياً
        if (start.getMonth() !== month - 1 || start.getDate() !== day) continue;
        const end = new Date(year, month - 1, day + windowDays, 23, 59, 59, 999);
        if (date >= start && date <= end) return { year, start, end, points: Math.max(0, Math.round(Number(s.birthdayRewardPoints) || 0)) };
    }
    return null;
}

/** مكافأة عيد الميلاد المستحقة (أو null) — تُمنح مرة واحدة لكل سنة ميلاد. */
export function birthdayRewardFor(customer, { settings, at = new Date() } = {}) {
    const window = birthdayRewardWindow(customer, { settings, at });
    if (!window) return null;
    if (Number(customer?.lastBirthdayRewardYear) === window.year) return null;
    if (window.points <= 0) return null;
    return { ...window, granted: true };
}

export function birthdayBonusFor(customer, options = {}) {
    return birthdayRewardFor(customer, options)?.points || 0;
}

/** تجميع بيانات العميل بعد فاتورة (نقاط، مستوى، إنفاق) */
export function applyPurchaseToCustomer(customer, { sale, settings }) {
    const c = {
        points: 0,
        totalSpend: 0,
        visits: 0,
        ordersCount: 0,
        ...customer
    };
    const s = normalizeLoyalty(settings);
    const earned = earnPoints({
        totalMinor: sale.total,
        settings: s,
        totalSpendMinor: c.totalSpend,
        channel: sale.channel,
        at: sale.createdAt
    });
    const redeemed = Number(sale.loyaltyRedeemedPoints) || 0;
    const birthdayReward = birthdayRewardFor(c, { settings: s, at: sale.createdAt || new Date() });
    const birthdayBonus = birthdayReward?.points || 0;
    // سنة الاستحقاق هي سنة عيد الميلاد نفسها، وليس سنة الفاتورة (نافذة رأس السنة).
    const bonusYear = birthdayReward ? birthdayReward.year : c.lastBirthdayRewardYear;

    const nextSpend = c.totalSpend + (sale.total || 0);
    const next = {
        ...c,
        points: Math.max(0, c.points - redeemed + earned + birthdayBonus),
        totalSpend: nextSpend,
        visits: c.visits + 1,
        ordersCount: c.ordersCount + 1,
        totalSaved: (c.totalSaved || 0) + (sale.discountTotal || 0),
        lastVisitAt: sale.createdAt,
        lastEarnAt: (earned > 0 || birthdayBonus > 0) ? sale.createdAt : c.lastEarnAt,
        lastBirthdayRewardYear: bonusYear,
        tier: tierFor(nextSpend, s).id,
        couponUses: sale.couponCode
            ? { ...(c.couponUses || {}), [sale.couponCode]: Number(c.couponUses?.[sale.couponCode] || 0) + 1 }
            : (c.couponUses || {})
    };
    return { customer: next, earned, redeemed, birthdayBonus };
}

/** شريحة العملاء: VIP / نشط / معرض للتسرب / خامل */
export function segmentCustomer(customer, { now = new Date(), settings } = {}) {
    const last = toDate(customer.lastVisitAt || customer.createdAt);
    const days = last ? Math.floor((toDate(now) - last) / 86400000) : 999;
    const avgTicket = safeRatio(customer.totalSpend, customer.visits, 0);
    let segment = 'new';
    if (days > 90) segment = 'dormant';
    else if (days > 45) segment = 'at_risk';
    else if (days > 14) segment = 'active';
    else segment = 'loyal';

    const tier = tierFor(customer.totalSpend, settings);
    if (customer.totalSpend >= 100000 && days <= 45) segment = 'vip';
    return { segment, daysSinceVisit: days, avgTicket, tier };
}

export const SEGMENT_LABELS = {
    vip: 'VIP',
    loyal: 'مخلص',
    active: 'نشط',
    at_risk: 'معرض للتسرب',
    dormant: 'خامل',
    new: 'جديد'
};

/** تقسيم العملاء إلى شرائح للتسويق */
export function segmentCustomers(customers, options = {}) {
    const groups = {};
    for (const c of customers || []) {
        const info = segmentCustomer(c, options);
        if (!groups[info.segment]) groups[info.segment] = [];
        groups[info.segment].push({ ...c, ...info });
    }
    return groups;
}

/** عرض ترويجي مقترح لشريحة (تسويق آلي بسيط) */
export function suggestedCampaign(segment, customers, settings) {
    const count = customers.length;
    if (!count) return null;
    const avgSpend = Math.round(customers.reduce((a, c) => a + (c.totalSpend || 0), 0) / count);
    const offers = {
        vip: { type: 'percent', value: 15, title: 'شكراً لولائك — خصم 15%', expiryDays: 14 },
        loyal: { type: 'percent', value: 10, title: 'عرض خاص للعملاء المخلصين — 10%', expiryDays: 10 },
        active: { type: 'amount', value: pct(avgSpend, 8), title: 'خصم ترحيبي على طلبك القادم', expiryDays: 7 },
        at_risk: { type: 'percent', value: 20, title: 'اشتقنا لك — 20% على طلبك القادم', expiryDays: 7 },
        dormant: { type: 'percent', value: 25, title: 'عودة الأحباب — 25% خصم', expiryDays: 5 },
        new: { type: 'amount', value: pct(avgSpend, 10), title: 'أهلاً بك — خصم على طلبك الثاني', expiryDays: 21 }
    };
    const base = offers[segment] || offers.active;
    return {
        ...base,
        segment,
        audience: count,
        estimatedCost: base.type === 'percent' ? pct(avgSpend * count, base.value) : base.value * count
    };
}

/**
 * سجل نقاط قابل للتدقيق لعميل واحد — مشتق من الفواتير والاستردادات
 * وتعديلات الإدارة في auditLog، دون جدول موازٍ أو نسخ أرصدة.
 * @returns {{entries:Array, computed:number, stored:number, mismatch:number}}
 */
export function loyaltyLedger(state, customerId) {
    const customer = (state.customers || []).find(entry => entry.id === customerId);
    if (!customer) return { entries: [], computed: 0, stored: 0, mismatch: 0 };
    const entries = [];
    for (const sale of state.sales || []) {
        if (sale.customerId !== customerId || sale.status === 'void') continue;
        const earned = Number(sale.loyaltyEarned) || 0;
        const birthday = Number(sale.loyaltyBirthdayBonus) || 0;
        const redeemed = Number(sale.loyaltyRedeemedPoints) || 0;
        if (earned || birthday || redeemed) {
            const parts = [];
            if (earned) parts.push(`مكتسب ${earned}`);
            if (birthday) parts.push(`هدية ميلاد ${birthday}`);
            if (redeemed) parts.push(`مستبدل ${redeemed}`);
            entries.push({
                id: `sale-${sale.id}`,
                at: sale.createdAt,
                type: 'sale',
                delta: earned + birthday - redeemed,
                label: `فاتورة ${sale.number || sale.id}`,
                detail: parts.join(' • ')
            });
        }
        for (const refund of sale.refunds || []) {
            const earnedBack = Number(refund.loyaltyEarnedBack) || 0;
            const redeemedBack = Number(refund.loyaltyRedeemedBack) || 0;
            if (!earnedBack && !redeemedBack) continue;
            entries.push({
                id: `refund-${refund.id || `${sale.id}-${refund.at}`}`,
                at: refund.at,
                type: 'refund',
                delta: redeemedBack - earnedBack,
                label: `استرداد ${sale.number || sale.id}`,
                detail: [earnedBack ? `سحب ${earnedBack}` : '', redeemedBack ? `إعادة ${redeemedBack}` : ''].filter(Boolean).join(' • ')
            });
        }
    }
    for (const log of state.auditLog || []) {
        if (log.action !== 'loyalty.adjust' || log.entityId !== customerId) continue;
        const delta = Number(log.meta?.delta);
        if (!Number.isFinite(delta) || delta === 0) continue;
        entries.push({
            id: log.id,
            at: log.at,
            type: 'adjustment',
            delta,
            label: 'تعديل إداري',
            detail: `${log.detail || ''}${log.by ? ` • ${log.by}` : ''}`
        });
    }
    entries.sort((a, b) => new Date(a.at) - new Date(b.at));
    let running = 0;
    for (const entry of entries) {
        running += entry.delta;
        entry.balance = running;
    }
    const stored = Math.max(0, Number(customer.points) || 0);
    const mismatch = stored - running;
    if (mismatch) {
        entries.unshift({
            id: 'opening',
            at: null,
            type: 'opening',
            delta: mismatch,
            balance: stored,
            label: 'رصيد سابق/تسويات غير مسجلة',
            detail: 'فرق بين مجموع الحركة والرصيد الحالي — بيانات تاريخية قبل تفعيل السجل'
        });
        for (const entry of entries) entry.balance = undefined;
        let balance = 0;
        for (const entry of entries) { balance += entry.delta; entry.balance = balance; }
    }
    return { entries: entries.slice().reverse(), computed: running, stored, mismatch };
}
