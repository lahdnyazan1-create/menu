// ============================================================
//  Lamsa Ops — نواة النقود (Money Core)
//  كل المبالغ في المنصة تُخزَّن كأعداد صحيحة (minor units) لتجنب
//  أخطاء الفاصلة العائمة في المحاسبة ونقاط البيع.
//  مثال: 12.50 ₪  →  1250
// ============================================================

export const CURRENCIES = {
    ILS: { code: 'ILS', symbol: '₪', decimals: 2, locale: 'ar-PS' },
    JOD: { code: 'JOD', symbol: 'JD', decimals: 3, locale: 'ar-JO' },
    SAR: { code: 'SAR', symbol: 'SAR', decimals: 2, locale: 'ar-SA' },
    AED: { code: 'AED', symbol: 'AED', decimals: 2, locale: 'ar-AE' },
    USD: { code: 'USD', symbol: '$', decimals: 2, locale: 'en-US' },
    EUR: { code: 'EUR', symbol: '€', decimals: 2, locale: 'de-DE' },
    TRY: { code: 'TRY', symbol: '₺', decimals: 2, locale: 'tr-TR' }
};

export const DEFAULT_CURRENCY = 'ILS';

export function getCurrency(code) {
    return CURRENCIES[code] || CURRENCIES[DEFAULT_CURRENCY];
}

export function decimalsFor(currencyCode) {
    return getCurrency(currencyCode).decimals;
}

/** تحويل مبلغ عشري إلى minor units (أعداد صحيحة) */
export function toMinor(amount, currencyCode = DEFAULT_CURRENCY) {
    const d = decimalsFor(currencyCode);
    const n = Number(amount);
    if (!Number.isFinite(n)) return 0;
    // تقريب أربع خانات قبل التحويل لمنع أخطاء الفاصلة العائمة (1.005 → 101)
    const scaled = Number((n * Math.pow(10, d)).toFixed(4));
    return Math.round(scaled);
}

/** تحويل minor units إلى مبلغ عشري */
export function fromMinor(minor, currencyCode = DEFAULT_CURRENCY) {
    const d = decimalsFor(currencyCode);
    const n = Number(minor);
    if (!Number.isFinite(n)) return 0;
    return n / Math.pow(10, d);
}

/** تنسيق مبلغ minor units للعرض */
export function format(minor, options = {}) {
    const { currencyCode = DEFAULT_CURRENCY, withSymbol = true, locale } = options;
    const cur = getCurrency(currencyCode);
    const value = fromMinor(minor, currencyCode);
    const digits = cur.decimals;
    let text;
    try {
        text = new Intl.NumberFormat(locale || 'en-US', {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits
        }).format(value);
    } catch {
        text = value.toFixed(digits);
    }
    if (!withSymbol) return text;
    return `${text} ${cur.symbol}`;
}

/** تنسيق مختصر للوحات المعلومات: 12.4K */
export function formatCompact(minor, options = {}) {
    const cur = getCurrency(options.currencyCode || DEFAULT_CURRENCY);
    const value = fromMinor(minor, cur.code);
    if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(1)}M ${cur.symbol}`;
    if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}K ${cur.symbol}`;
    return format(minor, { ...options, currencyCode: cur.code });
}

/** تحليل نص مبلغ أدخله المستخدم إلى minor units */
export function parseAmount(input, currencyCode = DEFAULT_CURRENCY) {
    if (input == null) return 0;
    const cleaned = String(input)
        .replace(/[^\d.,\-]/g, '')
        .replace(/,/g, '.');
    if (!cleaned) return 0;
    const n = Number(cleaned);
    if (!Number.isFinite(n)) return 0;
    return toMinor(n, currencyCode);
}

export function clampMinor(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
    const n = Math.round(Number(value) || 0);
    return Math.min(max, Math.max(min, n));
}

/** نسبة مئوية من مبلغ، بتقريب نصفي للأعلى */
export function pct(amountMinor, ratePercent) {
    const amount = Number(amountMinor) || 0;
    const rate = Number(ratePercent) || 0;
    return Math.round((amount * rate) / 100);
}

export function sum(values) {
    return (values || []).reduce((acc, v) => acc + (Number(v) || 0), 0);
}

export function multiply(unitMinor, qty) {
    return Math.round((Number(unitMinor) || 0) * (Number(qty) || 0));
}

/**
 * توزيع مبلغ (خصم/ضريبة) على أسطر بنسب قيمتها، بحيث يكون مجموع
 * الحصص مساوياً تماماً للمبلغ الأصلي (تجنب فروق التقريب).
 */
export function allocate(totalMinor, weights) {
    const total = Math.round(Number(totalMinor) || 0);
    const list = (weights || []).map(w => Math.max(0, Number(w) || 0));
    const weightSum = list.reduce((a, b) => a + b, 0);
    if (list.length === 0) return [];
    if (weightSum <= 0) {
        // توزيع بالتساوي مع وضع الباقي في آخر سطر
        const base = Math.trunc(total / list.length);
        return list.map((_, i) => (i === list.length - 1 ? total - base * (list.length - 1) : base));
    }
    const raw = list.map(w => (total * w) / weightSum);
    const floors = raw.map(v => Math.trunc(v));
    let remainder = total - floors.reduce((a, b) => a + b, 0);
    // نوزع الباقي على أكبر الكسور
    const order = raw
        .map((v, i) => ({ i, frac: v - Math.floor(v) }))
        .sort((a, b) => b.frac - a.frac);
    const result = floors.slice();
    for (let k = 0; k < order.length && remainder !== 0; k++) {
        result[order[k].i] += 1;
        remainder -= 1;
    }
    return result;
}

/** تقريب المجموع النهائي لأقرب وحدة (مثلاً أقرب 0.05) */
export function roundTotal(minor, stepMinor = 0) {
    const step = Math.round(Number(stepMinor) || 0);
    if (step <= 1) return Math.round(Number(minor) || 0);
    return Math.round((Number(minor) || 0) / step) * step;
}

/** حساب النسبة الآمنة (تجنب القسمة على صفر) */
export function safeRatio(numerator, denominator, fallback = 0) {
    const d = Number(denominator) || 0;
    if (d === 0) return fallback;
    const r = (Number(numerator) || 0) / d;
    return Number.isFinite(r) ? r : fallback;
}
