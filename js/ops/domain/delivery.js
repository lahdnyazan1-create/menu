// ============================================================
//  Lamsa Ops — إدارة السائقين والتوصيل
//  تسعير التوصيل حسب المنطقة، إسناد ذكي، عمولات، تسوية نقدية،
//  متابعة حالة التوصيل، وتقييم أداء السائق.
// ============================================================
import { pct, sum, safeRatio } from '../core/money.js';
import { toDate } from '../core/dates.js';

export const DELIVERY_STATUS = {
    pending: 'بانتظار الإسناد',
    assigned: 'مُسند',
    picked_up: 'تم الاستلام',
    on_the_way: 'في الطريق',
    delivered: 'تم التسليم',
    failed: 'فشل التسليم',
    cancelled: 'ملغى'
};

export const DRIVER_STATUS = {
    available: 'متاح',
    busy: 'مشغول',
    offline: 'غير متصل',
    break: 'استراحة'
};

export function createZone(input = {}) {
    return {
        id: input.id || null,
        name: input.name || 'منطقة',
        baseFee: Math.max(0, Math.round(Number(input.baseFee) || 0)),
        perKm: Math.max(0, Math.round(Number(input.perKm) || 0)),
        minOrder: Math.max(0, Math.round(Number(input.minOrder) || 0)),
        freeAbove: Math.max(0, Math.round(Number(input.freeAbove) || 0)),
        etaMinutes: Math.max(0, Number(input.etaMinutes) || 30),
        polygon: input.polygon || null,
        active: input.active !== false
    };
}

/** تسعير توصيل لطلب */
export function quoteDelivery({ zone, distanceKm = 0, orderSubtotal = 0, freeDeliveryCoupon = false, settings = {} }) {
    if (!zone) return { fee: 0, eta: null, reason: 'لا منطقة محددة' };
    if (zone.minOrder > 0 && orderSubtotal < zone.minOrder) {
        return { fee: 0, eta: zone.etaMinutes, reason: `الحد الأدنى للتوصيل ${(zone.minOrder / 100).toFixed(2)}`, belowMin: true };
    }
    let fee = (zone.baseFee || 0) + Math.round((zone.perKm || 0) * Math.max(0, Number(distanceKm) || 0));
    let reason = null;
    if (zone.freeAbove && orderSubtotal >= zone.freeAbove) { fee = 0; reason = 'توصيل مجاني'; }
    if (freeDeliveryCoupon) { fee = 0; reason = 'كوبون توصيل مجاني'; }
    const extraMin = Math.round((Number(distanceKm) || 0) * (Number(settings.minutesPerKm) || 4));
    return { fee, eta: (zone.etaMinutes || 0) + extraMin, reason, free: fee === 0, belowMin: false };
}

/** عمولة السائق على طلب توصيل */
export function driverCommission(delivery, settings = {}) {
    const fee = Math.max(0, Math.round(Number(delivery.deliveryFee) || 0));
    const flat = Math.max(0, Math.round(Number(settings.perOrderFlat) || 0));
    const rate = Math.max(0, Number(settings.commissionPct) || 0);
    const tip = Math.max(0, Math.round(Number(delivery.tip) || 0));
    const fuel = Math.max(0, Math.round(Number(delivery.fuelCost) || 0));
    const commission = flat + pct(fee, rate);
    return {
        commission,
        tip: settings.tipGoesToDriver === false ? 0 : tip,
        fuel,
        payout: Math.max(0, commission + (settings.tipGoesToDriver === false ? 0 : tip) - (settings.fuelDeducted ? fuel : 0))
    };
}

/**
 * إسناد أذكى سائق متاح.
 * drivers: [{ id, status, activeDeliveries, maxConcurrent, zoneIds, rating, shiftEndsAt }]
 */
export function assignDriver(deliveries, drivers, { zoneId = null, now = new Date(), requireAvailable = true } = {}) {
    const nowD = toDate(now);
    const candidates = (drivers || []).filter(d => {
        if (d.active === false) return false;
        if (requireAvailable && d.status !== 'available') return false;
        if ((d.activeDeliveries || 0) >= (d.maxConcurrent || 3)) return false;
        if (zoneId && d.zoneIds && d.zoneIds.length && !d.zoneIds.includes(zoneId)) return false;
        if (d.shiftEndsAt && toDate(d.shiftEndsAt) < nowD) return false;
        return true;
    });
    if (!candidates.length) return { driver: null, reason: 'لا يوجد سائق متاح حالياً' };

    const scored = candidates.map(d => {
        const load = safeRatio(d.activeDeliveries || 0, d.maxConcurrent || 3, 0);
        const rating = Number(d.rating) || 4;
        const zoneBonus = zoneId && (d.zoneIds || []).includes(zoneId) ? 1 : 0;
        // نقاط أعلى = أفضل: حمل أقل + تقييم أعلى + معرفة المنطقة
        const score = (1 - load) * 50 + rating * 8 + zoneBonus * 15;
        return { driver: d, score };
    }).sort((a, b) => b.score - a.score);

    return { driver: scored[0].driver, score: Math.round(scored[0].score), alternatives: scored.slice(1, 3).map(s => s.driver.id) };
}

/** حالات التوصيل المسموحة */
const TRANSITIONS = {
    pending: ['assigned', 'cancelled'],
    assigned: ['picked_up', 'cancelled'],
    picked_up: ['on_the_way', 'failed'],
    on_the_way: ['delivered', 'failed'],
    delivered: [],
    failed: ['assigned', 'cancelled'],
    cancelled: []
};

export function canTransition(from, to) {
    return (TRANSITIONS[from] || []).includes(to);
}

export function nextStatuses(from) {
    return TRANSITIONS[from] || [];
}

/** تسوية نقدية ليوم السائق: الطلبات النقدية التي حصّلها vs ما سلّمه */
export function reconcileDriverCash({ deliveries = [], handovers = [], openingFloat = 0 }) {
    const cashOrders = deliveries.filter(d => d.status === 'delivered' && (d.paymentMethod === 'cash' || d.cod));
    const collected = sum(cashOrders.map(d => (d.orderTotal || 0) - (d.deliveryFee || 0)));
    const fees = sum(deliveries.filter(d => d.status === 'delivered').map(d => d.deliveryFee || 0));
    const handed = sum(handovers.map(h => h.amount || 0));
    const expected = openingFloat + collected;
    return {
        orders: cashOrders.length,
        collected,
        deliveryFees: fees,
        expected,
        handed,
        variance: handed - expected,
        status: Math.abs(handed - expected) <= 100 ? 'مطابق' : handed > expected ? 'زيادة' : 'نقص'
    };
}

/** أداء السائق من طلباته */
export function driverPerformance(driver, deliveries, { from, to } = {}) {
    const list = (deliveries || []).filter(d => d.driverId === driver.id)
        .filter(d => {
            const at = toDate(d.deliveredAt || d.createdAt);
            if (from && at < toDate(from)) return false;
            if (to && at > toDate(to)) return false;
            return true;
        });
    const delivered = list.filter(d => d.status === 'delivered');
    const failed = list.filter(d => d.status === 'failed');
    const minutes = delivered.map(d => {
        const a = toDate(d.assignedAt);
        const b = toDate(d.deliveredAt);
        return a && b ? Math.round((b - a) / 60000) : null;
    }).filter(v => v != null);
    return {
        total: list.length,
        delivered: delivered.length,
        failed: failed.length,
        successRate: list.length ? Math.round((delivered.length / list.length) * 1000) / 10 : 0,
        avgMinutes: minutes.length ? Math.round(sum(minutes) / minutes.length) : null,
        earnings: sum(delivered.map(d => d.commission || 0)),
        tips: sum(delivered.map(d => d.tip || 0)),
        rating: Number(driver.rating) || null
    };
}

/** خريطة توزيع الطلبات على السائقين الآن */
export function dispatchBoard(deliveries, drivers) {
    return (drivers || []).map(d => ({
        driver: d,
        active: (deliveries || []).filter(x => x.driverId === d.id && ['assigned', 'picked_up', 'on_the_way'].includes(x.status)),
        doneToday: (deliveries || []).filter(x => x.driverId === d.id && x.status === 'delivered').length
    }));
}
