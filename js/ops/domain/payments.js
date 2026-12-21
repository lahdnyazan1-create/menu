// ============================================================
//  Lamsa Ops — الدفع الإلكتروني (Payment Gateways)
//  كتالوج بوابات، قدرات كل بوابة، حساب الرسوم، ودورة حياة عملية
//  الدفع. المفاتيح السرية لا تُخزَّن في Firestore أبداً — تُحفظ
//  في Cloud Functions/Secret Manager وتُدار من لوحة المالك.
// ============================================================

export const PAYMENT_STATUS = {
    requires_payment: 'بانتظار الدفع',
    processing: 'قيد المعالجة',
    authorized: 'مُصرّح',
    paid: 'مدفوع',
    failed: 'فشل',
    refunded: 'مسترد',
    partially_refunded: 'استرداد جزئي',
    expired: 'منتهي',
    cancelled: 'ملغى'
};

export const GATEWAYS = {
    cash: {
        id: 'cash',
        name: 'الدفع عند الاستلام',
        region: 'global',
        methods: ['cash'],
        mode: 'offline',
        fees: { pct: 0, fixed: 0 },
        setup: [],
        capabilities: { refunds: false, partialRefunds: false, recurring: false, threeDS: false, wallets: false },
        description: 'تحصيل نقدي من السائق أو الكاشير، مع تسوية عهد يومية.'
    },
    stripe: {
        id: 'stripe',
        name: 'Stripe',
        region: 'global',
        methods: ['card', 'apple_pay', 'google_pay'],
        mode: 'hosted_checkout',
        fees: { pct: 2.9, fixed: 30 },
        setup: [
            { key: 'secretKey', label: 'Secret Key', secret: true, placeholder: 'sk_live_...' },
            { key: 'publishableKey', label: 'Publishable Key', secret: false, placeholder: 'pk_live_...' },
            { key: 'webhookSecret', label: 'Webhook Signing Secret', secret: true, placeholder: 'whsec_...' }
        ],
        capabilities: { refunds: true, partialRefunds: true, recurring: true, threeDS: true, wallets: true },
        description: 'الأفضل للسوق الدولي والاشتراكات. صفحة دفع مستضافة (لا تلمس بيانات البطاقة سيرفرك).'
    },
    tap: {
        id: 'tap',
        name: 'Tap Payments',
        region: 'gcc',
        methods: ['card', 'mada', 'apple_pay', 'knet'],
        mode: 'hosted_checkout',
        fees: { pct: 2.75, fixed: 15 },
        setup: [
            { key: 'secretKey', label: 'Secret Key', secret: true, placeholder: 'sk_live_...' },
            { key: 'publishableKey', label: 'Public Key', secret: false, placeholder: 'pk_live_...' },
            { key: 'webhookSecret', label: 'Webhook Secret', secret: true, placeholder: '' }
        ],
        capabilities: { refunds: true, partialRefunds: true, recurring: true, threeDS: true, wallets: true },
        description: 'مدعوم في الخليج والأردن، يدعم مدى وApple Pay وKNET.'
    },
    moyasar: {
        id: 'moyasar',
        name: 'Moyasar',
        region: 'sa',
        methods: ['card', 'mada', 'apple_pay', 'stc_pay'],
        mode: 'hosted_checkout',
        fees: { pct: 2.5, fixed: 0 },
        setup: [
            { key: 'publishableKey', label: 'Publishable API Key', secret: false, placeholder: 'pk_live_...' },
            { key: 'secretKey', label: 'Secret API Key', secret: true, placeholder: 'sk_live_...' },
            { key: 'webhookSecret', label: 'Webhook Secret Token', secret: true, placeholder: '' }
        ],
        capabilities: { refunds: true, partialRefunds: true, recurring: false, threeDS: true, wallets: true },
        description: 'الأفضل للسعودية (مدى، Apple Pay، STC Pay).'
    },
    paypal: {
        id: 'paypal',
        name: 'PayPal',
        region: 'global',
        methods: ['paypal', 'card'],
        mode: 'hosted_checkout',
        fees: { pct: 3.49, fixed: 49 },
        setup: [
            { key: 'clientId', label: 'Client ID', secret: false, placeholder: '' },
            { key: 'clientSecret', label: 'Client Secret', secret: true, placeholder: '' }
        ],
        capabilities: { refunds: true, partialRefunds: true, recurring: true, threeDS: false, wallets: true },
        description: 'مناسب للعملاء الدوليين، تسوية أبطأ.'
    },
    bank_transfer: {
        id: 'bank_transfer',
        name: 'تحويل بنكي',
        region: 'mena',
        methods: ['bank'],
        mode: 'manual',
        fees: { pct: 0, fixed: 0 },
        setup: [
            { key: 'bankName', label: 'اسم البنك', secret: false },
            { key: 'iban', label: 'IBAN', secret: false }
        ],
        capabilities: { refunds: false, partialRefunds: false, recurring: false, threeDS: false, wallets: false },
        description: 'للمدفوعات الكبيرة أو الحسابات المؤسسية، مع تأكيد يدوي.'
    }
};

export function listGateways({ country = 'PS' } = {}) {
    const recommended = country === 'SA' ? ['moyasar', 'tap', 'stripe']
        : ['AE', 'KW', 'QA', 'BH', 'OM'].includes(country) ? ['tap', 'stripe']
        : ['JO', 'PS', 'IL'].includes(country) ? ['stripe', 'tap', 'paypal']
        : ['stripe', 'paypal'];
    return Object.values(GATEWAYS).map(g => ({
        ...g,
        recommended: recommended.includes(g.id),
        priority: recommended.indexOf(g.id)
    })).sort((a, b) => (a.priority < 0 ? 99 : a.priority) - (b.priority < 0 ? 99 : b.priority));
}

/** رسوم تقديرية لعملية دفع (minor) */
export function estimateFees(gatewayId, amountMinor) {
    const g = GATEWAYS[gatewayId];
    if (!g) return { pct: 0, fixed: 0, total: 0, net: amountMinor };
    const pct = Math.round((amountMinor * g.fees.pct) / 100);
    const fixed = Math.round(Number(g.fees.fixed) || 0);
    const total = pct + fixed;
    return { pct, fixed, total, net: amountMinor - total };
}

/** عملية دفع جديدة (intent) — يُنشئها العميل ويؤكدها السيرفر */
export function createPaymentIntent({ amount, currency = 'ILS', method = 'online', gateway = 'stripe', saleId = null, customer = null, branchId = null, description = '' }) {
    return {
        id: null,
        amount: Math.max(0, Math.round(Number(amount) || 0)),
        currency,
        method,
        gateway,
        status: 'requires_payment',
        saleId,
        customer,
        branchId,
        description,
        gatewayRef: null,
        clientSecret: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        attempts: [],
        refunds: []
    };
}

const TRANSITIONS = {
    requires_payment: ['processing', 'cancelled', 'expired'],
    processing: ['authorized', 'paid', 'failed'],
    authorized: ['paid', 'failed', 'cancelled'],
    paid: ['refunded', 'partially_refunded'],
    partially_refunded: ['refunded', 'partially_refunded'],
    failed: ['requires_payment', 'cancelled'],
    refunded: [],
    cancelled: [],
    expired: []
};

export function canTransition(from, to) {
    return (TRANSITIONS[from] || []).includes(to);
}

export function transition(intent, to, meta = {}) {
    if (!canTransition(intent.status, to)) {
        throw new Error(`انتقال غير مسموح: ${intent.status} → ${to}`);
    }
    const now = new Date().toISOString();
    const next = { ...intent, status: to, updatedAt: now, ...meta };
    if (to === 'paid') next.paidAt = now;
    if (to === 'failed') next.failedAt = now;
    return next;
}

/** بوابات مفعّلة لمستأجر (من إعدادات المحفظة) */
export function enabledGateways(paymentSettings) {
    const methods = paymentSettings?.gateways || {};
    return Object.keys(methods).filter(id => GATEWAYS[id] && methods[id]?.enabled).map(id => ({
        ...GATEWAYS[id],
        config: methods[id],
        sandbox: methods[id].sandbox !== false
    })).filter(Boolean);
}

/** تحقق من اكتمال إعدادات بوابة */
export function validateGatewayConfig(gatewayId, config) {
    const g = GATEWAYS[gatewayId];
    if (!g) return { ok: false, missing: ['بوابة غير معروفة'] };
    const missing = [];
    for (const field of g.setup) {
        if (field.secret) continue; // القيم السرية تُدار في السيرفر
        if (!config || !String(config[field.key] || '').trim()) missing.push(field.label);
    }
    return { ok: missing.length === 0, missing };
}

/**
 * ملاحظة أمنية: لا تُخزَّن أي مفاتيح سرية في مستندات Firestore
 * القابلة للقراءة من المتصفح. الأسرار تُحفظ في Secret Manager.
 */
export const SECRETS_POLICY = {
    storage: 'Google Secret Manager عبر Firebase Functions',
    neverInFirestore: true,
    pciScope: 'SAQ-A (صفحة دفع مستضافة فقط — لا تلامس بيانات البطاقة)',
    webhookVerification: 'تحقق توقيع كل Webhook قبل تغيير حالة أي دفعة'
};

/** حالة استرداد */
export function buildRefund(intent, { amount = null, reason = '', by = null } = {}) {
    const remaining = intent.amount - (intent.refunds || []).reduce((a, r) => a + r.amount, 0);
    const value = Math.min(remaining, Math.max(0, Math.round(Number(amount == null ? remaining : amount) || 0)));
    const refunds = [...(intent.refunds || []), { amount: value, reason, by, at: new Date().toISOString(), ref: null }];
    const totalRefunded = refunds.reduce((a, r) => a + r.amount, 0);
    return {
        ...intent,
        refunds,
        status: totalRefunded >= intent.amount ? 'refunded' : 'partially_refunded',
        updatedAt: new Date().toISOString()
    };
}

/** ملخص محفظة: إجمالي محصّل، رسوم، صافي */
export function walletSummary(intents) {
    const paid = (intents || []).filter(i => ['paid', 'partially_refunded', 'refunded'].includes(i.status));
    let collected = 0;
    let refunded = 0;
    let fees = 0;
    for (const i of paid) {
        collected += i.amount;
        refunded += (i.refunds || []).reduce((a, r) => a + r.amount, 0);
        fees += estimateFees(i.gateway, i.amount).total;
    }
    return { count: paid.length, collected, refunded, fees, net: collected - refunded - fees };
}
