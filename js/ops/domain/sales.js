// ============================================================
//  Lamsa Ops — محرك المبيعات ونقطة البيع (POS Pricing)
//  يحسب: الخصومات، الخدمة، التوصيل، الضريبة (شاملة/غير شاملة)،
//  تقريب الإجمالي، الدفع المقسّم، الباقي، الاسترداد، تقرير الوردية.
//  كل المبالغ minor units صحيحة.
// ============================================================
import { pct, sum, allocate, roundTotal } from '../core/money.js';
import { newId } from '../core/id.js';
import { ACCOUNTS } from './coa.js';
import { calculateFees } from './fees.js';

export const CHANNELS = {
    dine_in: 'صالة',
    takeaway: 'سفري',
    delivery: 'توصيل',
    online: 'أونلاين'
};

export const PAYMENT_METHODS = {
    cash: 'نقداً',
    card: 'بطاقة',
    wallet: 'محفظة إلكترونية',
    online: 'دفع أونلاين',
    credit: 'آجل',
    gift_card: 'بطاقة هدايا',
    loyalty: 'نقاط ولاء'
};

export const SALE_STATUS = {
    open: 'مفتوحة',
    paid: 'مدفوعة',
    refunded: 'مستردة',
    partial_refund: 'استرداد جزئي',
    void: 'ملغاة'
};

export function createCartLine({ productId, name, qty = 1, unitPrice = 0, size = null, modifiers = [], cost = 0, note = '', priceOverride = null }) {
    const q = Math.max(0, Math.min(999, Number(qty) || 0));
    const price = Math.round(Number(unitPrice) || 0);
    return {
        productId,
        name: String(name || ''),
        qty: q,
        unitPrice: price,
        size,
        modifiers: (modifiers || []).map(m => ({ name: String(m.name || ''), price: Math.round(Number(m.price) || 0) })),
        note,
        cost: Math.round(Number(cost) || 0),
        priceOverride: priceOverride == null ? null : Math.round(Number(priceOverride) || 0)
    };
}

export function lineGross(line) {
    const base = line.priceOverride != null ? line.priceOverride : line.unitPrice;
    const mods = sum((line.modifiers || []).map(m => m.price));
    return Math.round((base + mods) * (Number(line.qty) || 0));
}

/**
 * تسعير السلة بالكامل.
 * @param {object} cart { lines, orderDiscountPct, orderDiscountMinor, couponDiscountMinor, loyaltyRedeemedMinor, serviceChargePct, deliveryFee, tip }
 * @param {object} options { taxRate, taxMode: 'exclusive'|'inclusive', roundTo, taxDelivery, taxService, serviceChargeBase: 'net'|'gross' }
 */
export function priceCart(cart = {}, options = {}) {
    const {
        taxRate = 0,
        taxMode = 'exclusive',
        roundTo = 0,
        taxDelivery = false,
        taxService = true,
        serviceChargeBase = 'net'
    } = options;

    const lines = (cart.lines || []).filter(l => (Number(l.qty) || 0) > 0);
    const lineTotals = lines.map(lineGross);
    const subtotal = sum(lineTotals);

    // ---------- الخصومات على مستوى السطر والطلب ----------
    const orderPctDiscount = pct(subtotal, Number(cart.orderDiscountPct) || 0);
    const manualDiscount = Math.max(0, Math.round(Number(cart.orderDiscountMinor) || 0));
    const couponDiscount = Math.max(0, Math.round(Number(cart.couponDiscountMinor) || 0));
    const loyaltyRedeemed = Math.min(subtotal, Math.max(0, Math.round(Number(cart.loyaltyRedeemedMinor) || 0)));

    let discountTotal = orderPctDiscount + manualDiscount + couponDiscount + loyaltyRedeemed;
    discountTotal = Math.min(discountTotal, subtotal);

    // نوزّع الخصم على الأسطر بنسب قيمتها (لحساب تكلفة/ربح دقيق لكل سطر)
    const discountPerLine = allocate(discountTotal, lineTotals);
    const netPerLine = lineTotals.map((v, i) => Math.max(0, v - discountPerLine[i]));
    const netSubtotal = sum(netPerLine);

    // ---------- الخدمة ----------
    const serviceCharge = pct(serviceChargeBase === 'gross' ? subtotal : netSubtotal, Number(cart.serviceChargePct) || 0);
    const deliveryFee = Math.max(0, Math.round(Number(cart.deliveryFee) || 0));
    const tip = Math.max(0, Math.round(Number(cart.tip) || 0));

    // ---------- محرك الرسوم الموحّد ----------
    // الخدمة والتوصيل القائمان يبقيان كما هما، لكن يُلقطان ضمن سجل الرسوم
    // للتقارير؛ ولا يُرحّلان مرتين في القيد (builtin).
    const feeDefinitions = (Array.isArray(options.fees) ? options.fees : []).filter(fee => {
        if (!fee) return false;
        // منع التحصيل المزدوج مع الخدمة/التوصيل المدمجين
        if (fee.code === 'SERVICE' && serviceCharge > 0) return false;
        if (fee.code === 'DELIVERY' && deliveryFee > 0) return false;
        return true;
    });
    const feeResult = calculateFees(feeDefinitions, {
        ...(options.feeContext || {}),
        branchId: options.feeContext?.branchId ?? options.branchId ?? cart.branchId ?? null,
        channel: options.feeContext?.channel ?? cart.channel ?? null,
        at: options.feeContext?.at || new Date(),
        netSubtotal,
        subtotal,
        itemCount: lines.length,
        unitCount: sum(lines.map(l => Number(l.qty) || 0)),
        waivedCodes: options.feeContext?.waivedCodes ?? cart.waivedFeeCodes ?? [],
        selectedCodes: options.feeContext?.selectedCodes ?? cart.selectedFeeCodes ?? []
    });
    const builtinFees = [
        serviceCharge > 0 ? {
            id: 'fee_builtin_service', code: 'SERVICE', name: 'خدمة الطاولات', kind: 'collected',
            method: 'percent', value: Number(cart.serviceChargePct) || 0, amount: serviceCharge,
            taxable: Boolean(taxService), builtin: true, account: ACCOUNTS.SERVICE_REVENUE,
            taxAmount: taxService ? pct(serviceCharge, taxRate) : 0
        } : null,
        deliveryFee > 0 ? {
            id: 'fee_builtin_delivery', code: 'DELIVERY', name: 'توصيل', kind: 'collected',
            method: 'fixed', value: deliveryFee, amount: deliveryFee,
            taxable: Boolean(taxDelivery), builtin: true, account: ACCOUNTS.DELIVERY_REVENUE,
            taxAmount: taxDelivery ? pct(deliveryFee, taxRate) : 0
        } : null
    ].filter(Boolean);
    const extraCollected = feeResult.collected;
    const extraFeeTotal = feeResult.total;
    const extraFeeTax = pct(feeResult.taxableTotal, taxRate);
    const collectedFees = [...builtinFees, ...extraCollected];
    const collectedFeeTotal = collectedFees.reduce((total, fee) => total + fee.amount, 0);

    // ---------- الضريبة ----------
    let taxableBase = netSubtotal;
    if (taxService) taxableBase += serviceCharge;
    if (taxDelivery) taxableBase += deliveryFee;
    taxableBase += feeResult.taxableTotal;

    let taxTotal = 0;
    let goodsRevenue = 0;
    if (taxMode === 'inclusive') {
        taxTotal = pct(taxableBase, taxRate);
        goodsRevenue = netSubtotal - pct(netSubtotal, taxRate);
    } else {
        taxTotal = pct(taxableBase, taxRate);
        goodsRevenue = netSubtotal;
    }

    // رسوم التوصيل تُحصّل دائماً — تدخل الوعاء الضريبي فقط عند تفعيل taxDelivery
    const untaxedDelivery = taxDelivery ? 0 : deliveryFee;
    // الرسوم الإضافية الخاضعة للضريبة دخلت taxableBase مع ضريبتها في taxTotal،
    // فلا نضيفها مرة أخرى. غير الخاضعة فقط تُضاف مباشرة إلى الإجمالي.
    const extraFeeCharge = Math.max(0, extraFeeTotal - feeResult.taxableTotal);
    const beforeRounding = taxableBase + (taxMode === 'inclusive' ? 0 : taxTotal) + tip + untaxedDelivery + extraFeeCharge;
    const total = roundTotal(beforeRounding, roundTo);
    const roundingAdjustment = total - beforeRounding;

    return {
        lines: lines.map((l, i) => ({
            ...l,
            gross: lineTotals[i],
            discount: discountPerLine[i],
            net: netPerLine[i],
            total: netPerLine[i],
            cost: Math.round((Number(l.cost) || 0) * (Number(l.qty) || 0))
        })),
        subtotal,
        discountTotal,
        discountBreakdown: {
            orderPct: orderPctDiscount,
            manual: manualDiscount,
            coupon: couponDiscount,
            loyalty: loyaltyRedeemed
        },
        netSubtotal,
        serviceCharge,
        deliveryFee,
        tip,
        fees: collectedFees.map(fee => ({ ...fee, taxAmount: fee.taxAmount != null ? fee.taxAmount : (fee.taxable ? pct(fee.amount, taxRate) : 0) })),
        costFees: feeResult.costs,
        waivedFees: feeResult.waived,
        feeTotal: collectedFeeTotal,
        extraFeeTotal,
        extraFeeTax,
        costFeeTotal: feeResult.costTotal,
        taxRate,
        taxMode,
        taxTotal,
        taxableBase,
        goodsRevenue,
        total,
        roundingAdjustment,
        costTotal: sum(lines.map(l => Math.round((Number(l.cost) || 0) * (Number(l.qty) || 0)))),
        itemCount: sum(lines.map(l => Number(l.qty) || 0))
    };
}

export function validatePayments(payments, total) {
    const list = (payments || []).map(p => ({ method: p.method || 'cash', amount: Math.max(0, Math.round(Number(p.amount) || 0)), ref: p.ref || null }));
    // «آجل» ليس تحصيلاً: هو جزء من المتبقي على العميل. الخلط بينه وبين النقد
    // كان يجعل فاتورة آجلة كاملة تبدو مدفوعة بلا أي مستحقات.
    const credit = sum(list.filter(p => p.method === 'credit').map(p => p.amount));
    const collected = sum(list.filter(p => p.method !== 'credit').map(p => p.amount));
    const cashPaid = sum(list.filter(p => p.method === 'cash').map(p => p.amount));
    const change = Math.max(0, collected - total);
    const due = Math.max(0, total - collected);
    const cashPortionOfChange = Math.min(change, cashPaid);
    return {
        payments: list,
        paid: collected,
        credit,
        due,
        change,
        // الباقي لا يجوز أن يتجاوز المدفوع نقداً
        changeValid: change <= cashPaid,
        status: due === 0 ? 'paid' : collected > 0 ? 'partial' : 'unpaid',
        netCash: Math.max(0, cashPaid - cashPortionOfChange)
    };
}

/** بناء كائن الفاتورة النهائي من السلة المسعّرة */
export function buildSale({ totals, cart = {}, meta = {} }) {
    const now = new Date();
    // نطبّق المدفوعات النقدية أولاً على المتبقي، ثم الآجل على ما تبقى منه.
    // الباقي (change) ليس تحصيلاً، والآجل ليس نقداً محصلاً.
    let remaining = Math.round(totals.total || 0);
    let collected = 0;
    const applyPayment = p => {
        const tendered = Math.max(0, Math.round(Number(p.amount) || 0));
        const applied = Math.min(tendered, Math.max(0, remaining));
        remaining -= applied;
        if (p.method !== 'credit') collected += applied;
        return { ...p, amount: applied, tendered };
    };
    const prepared = meta.payments || [];
    const payments = [
        ...prepared.filter(p => p.method !== 'credit').map(applyPayment),
        ...prepared.filter(p => p.method === 'credit').map(applyPayment)
    ].filter(p => p.amount > 0);
    const paid = collected;
    return {
        id: meta.id || newId('sale'),
        number: meta.number || null,
        branchId: meta.branchId || 'main',
        sessionId: meta.sessionId || null,
        channel: meta.channel || 'dine_in',
        table: meta.table || null,
        tableId: meta.tableId || null,
        guestCount: Number.isFinite(Number(meta.guestCount)) ? Number(meta.guestCount) : null,
        reservationId: meta.reservationId || null,
        tableSessionId: meta.tableSessionId || null,
        customerId: meta.customerId || null,
        customerName: meta.customerName || null,
        customerPhone: meta.customerPhone || null,
        items: totals.lines.map(l => ({
            productId: l.productId,
            name: l.name,
            qty: l.qty,
            unitPrice: l.unitPrice,
            size: l.size || null,
            modifiers: l.modifiers || [],
            gross: l.gross,
            discount: l.discount,
            total: l.total,
            cost: l.cost,
            note: l.note || ''
        })),
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        discountBreakdown: totals.discountBreakdown,
        couponCode: meta.couponCode || null,
        serviceCharge: totals.serviceCharge,
        deliveryFee: totals.deliveryFee,
        tip: totals.tip,
        fees: (totals.fees || []).map(fee => ({ ...fee })),
        costFees: (totals.costFees || []).map(fee => ({ ...fee })),
        waivedFees: (totals.waivedFees || []).map(fee => ({ ...fee })),
        feeTotal: totals.feeTotal || 0,
        costFeeTotal: totals.costFeeTotal || 0,
        taxRate: totals.taxRate,
        taxMode: totals.taxMode,
        taxTotal: totals.taxTotal,
        total: totals.total,
        costTotal: totals.costTotal,
        payments,
        paid,
        change: meta.change || 0,
        due: Math.max(0, Math.round(totals.total || 0) - paid),
        status: meta.status || (Math.max(0, Math.round(totals.total || 0) - paid) === 0 ? 'paid' : 'open'),
        loyaltyEarned: meta.loyaltyEarned || 0,
        loyaltyRedeemedPoints: meta.loyaltyRedeemedPoints || 0,
        loyaltyRedeemedValue: totals.discountBreakdown?.loyalty || 0,
        driverId: meta.driverId || null,
        deliveryZone: meta.deliveryZone || null,
        notes: meta.notes || '',
        cashier: meta.cashier || null,
        dueDate: meta.dueDate || null,
        paymentTermsDays: Number.isFinite(Number(meta.paymentTermsDays)) ? Number(meta.paymentTermsDays) : null,
        createdAt: now.toISOString(),
        paidAt: (meta.status || 'paid') === 'paid' ? now.toISOString() : null,
        journalId: meta.journalId || null
    };
}

/** استرداد كامل أو جزئي */
export function refundSale(sale, { amount = null, reason = '', by = null } = {}) {
    const total = Math.round(Number(sale.total) || 0);
    const refundAmount = Math.min(total, Math.max(0, Math.round(Number(amount == null ? total : amount) || 0)));
    return {
        ...sale,
        status: refundAmount >= total ? 'refunded' : 'partial_refund',
        refund: {
            amount: refundAmount,
            reason: String(reason || '').slice(0, 200),
            by,
            at: new Date().toISOString()
        }
    };
}

/** إلغاء فاتورة قبل الدفع */
export function voidSale(sale, { reason = '', by = null } = {}) {
    return { ...sale, status: 'void', void: { reason, by, at: new Date().toISOString() } };
}

/** إجماليات وردية الصندوق */
export function shiftTotals(sales, { openingFloat = 0 } = {}) {
    const valid = (sales || []).filter(s => s.status !== 'void');
    const byMethod = {};
    let gross = 0;
    let refunds = 0;
    let cashRefunds = 0;
    let cashSales = 0;
    let driverCash = 0;
    let changeGiven = 0;

    for (const sale of valid) {
        gross += sale.total || 0;
        if (sale.status === 'refunded' || sale.status === 'partial_refund') {
            refunds += sale.refund?.amount || 0;
            // الاسترداد الآجل لا يخرج من الدرج؛ لا يُخصم من النقد المتوقع.
            const entries = Array.isArray(sale.refunds) && sale.refunds.length
                ? sale.refunds
                : [{ amount: sale.refund?.amount || 0 }];
            cashRefunds += entries.reduce((total, refund) => {
                if (refund.cashRefund !== undefined) return total + (Number(refund.cashRefund) || 0);
                // بيانات قديمة بلا تفصيل: نقد التوصيل لا يخص درج الوردية.
                return total + (sale.channel === 'delivery' ? 0 : Number(refund.amount) || 0);
            }, 0);
        }
        const deliveryCash = sale.channel === 'delivery';
        for (const p of sale.payments || []) {
            byMethod[p.method] = (byMethod[p.method] || 0) + (p.amount || 0);
            if (p.method === 'cash') {
                if (deliveryCash) driverCash += p.amount || 0;
                else cashSales += p.amount || 0;
            }
        }
        changeGiven += sale.change || 0;
    }

    const netCashSales = cashSales - cashRefunds;
    return {
        count: valid.length,
        gross,
        refunds,
        cashRefunds,
        netSales: gross - refunds,
        byMethod,
        cashSales,
        driverCash,
        changeGiven,
        // payments تحمل المبلغ المطبّق (بعد الباقي) لذا لا نطرح changeGiven مرة أخرى
        expectedCash: openingFloat + netCashSales,
        avgTicket: valid.length ? Math.round((gross - refunds) / valid.length) : 0
    };
}

/**
 * كشف حساب عميل وأعمار ذممه — دالة نقية تعمل على نفس بيانات المبيعات.
 * قيد العميل: فاتورة مدينة، ثم سداد وقت البيع/التحصيل دائن، ثم الجزء
 * الذي ألغى ذمة عند الاسترداد دائن. المرتجع النقدي لا يمسّ ذمة العميل.
 */
export function customerStatement(sales, customerId, { now = new Date() } = {}) {
    const owned = (sales || []).filter(s => s.customerId === customerId && s.status !== 'void');
    const lines = [];
    let invoiced = 0;
    let paidAtSale = 0;
    let collections = 0;
    let creditApplied = 0;
    let receivableRefunds = 0;
    let cashRefunds = 0;
    let refunds = 0;
    let legacyRefunds = 0;
    let creditSales = 0;

    for (const sale of owned) {
        const total = Math.round(Number(sale.total) || 0);
        invoiced += total;
        const payments = Array.isArray(sale.payments) ? sale.payments : [];
        if (payments.some(p => p.method === 'credit')) creditSales += 1;
        lines.push({
            date: sale.createdAt,
            type: 'invoice',
            label: 'فاتورة آجلة',
            ref: sale.number || sale.id,
            debit: total,
            credit: 0,
            saleId: sale.id
        });
        for (const payment of payments) {
            if (payment.method === 'credit') continue;
            const amount = Math.max(0, Math.round(Number(payment.amount) || 0));
            if (!amount) continue;
            paidAtSale += amount;
            lines.push({
                date: sale.createdAt,
                type: 'payment',
                label: 'مدفوع مع الفاتورة',
                ref: sale.number || sale.id,
                debit: 0,
                credit: amount,
                saleId: sale.id
            });
        }
        for (const collection of sale.collections || []) {
            const amount = Math.max(0, Math.round(Number(collection.amount) || 0));
            if (!amount) continue;
            const fromCredit = collection.source === 'customer_credit'
                || collection.paymentAccount === ACCOUNTS.GIFT_CARD_LIABILITY;
            if (fromCredit) creditApplied += amount;
            else collections += amount;
            lines.push({
                date: collection.at || collection.date || sale.createdAt,
                type: fromCredit ? 'credit' : 'collection',
                label: fromCredit ? 'خصم رصيد دائن' : 'تحصيل',
                ref: collection.id || sale.number || sale.id,
                debit: 0,
                credit: amount,
                saleId: sale.id
            });
        }
        for (const refund of sale.refunds || []) {
            const amount = Math.max(0, Math.round(Number(refund.amount) || 0));
            if (!amount) continue;
            refunds += amount;
            const againstDue = Math.max(0, Math.round(Number(refund.receivableRefund) || 0));
            const cashPart = Math.max(0, Math.round(Number(
                refund.paidRefund !== undefined ? refund.paidRefund : amount - againstDue
            ) || 0));
            cashRefunds += cashPart;
            if (refund.receivableRefund === undefined) legacyRefunds += 1;
            if (!againstDue) continue;
            receivableRefunds += againstDue;
            lines.push({
                date: refund.at || sale.createdAt,
                type: 'refund',
                label: 'إلغاء ذمة من مرتجع',
                ref: sale.number || sale.id,
                debit: 0,
                credit: againstDue,
                saleId: sale.id
            });
        }
    }

    lines.sort((a, b) => {
        const diff = new Date(a.date || 0) - new Date(b.date || 0);
        return diff || String(a.type).localeCompare(String(b.type));
    });
    let balance = 0;
    for (const line of lines) {
        balance += (Number(line.debit) || 0) - (Number(line.credit) || 0);
        line.balance = balance;
    }

    const outstanding = owned.reduce((total, sale) => total + Math.max(0, Math.round(Number(sale.due) || 0)), 0);
    const dueSales = owned
        .filter(sale => Number(sale.due) > 0)
        .map(sale => {
            const days = Math.max(0, Math.floor((new Date(now) - new Date(sale.createdAt || now)) / 86400000));
            const dueDate = sale.dueDate || null;
            const overdueDays = dueDate
                ? Math.max(0, Math.floor((new Date(now) - new Date(`${dueDate}T23:59:59`)) / 86400000))
                : Math.max(0, days - 30);
            const ageDays = dueDate ? overdueDays : days;
            return {
                saleId: sale.id,
                number: sale.number,
                createdAt: sale.createdAt,
                dueDate,
                days,
                overdueDays,
                isOverdue: dueDate ? overdueDays > 0 : days > 30,
                due: Math.round(Number(sale.due) || 0),
                bucket: ageDays <= 30 ? 'd0_30' : ageDays <= 60 ? 'd31_60' : ageDays <= 90 ? 'd61_90' : 'd90_plus'
            };
        })
        .sort((a, b) => b.days - a.days);
    const aging = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
    for (const sale of dueSales) aging[sale.bucket] += sale.due;
    const overdue = dueSales.filter(sale => sale.isOverdue).reduce((total, sale) => total + sale.due, 0);

    return {
        lines,
        dueSales,
        aging,
        totals: {
            invoices: owned.length,
            creditSales,
            invoiced,
            paidAtSale,
            collections,
            creditApplied,
            receivableRefunds,
            cashRefunds,
            refunds,
            legacyRefunds,
            balance,
            outstanding,
            overdue,
            current: Math.max(0, outstanding - overdue),
            // فرق بين الرصيد المشتق والذمم المخزّنة يكشف بيانات تاريخية ناقصة.
            mismatch: balance - outstanding
        },
        oldestDays: dueSales.length ? dueSales[0].days : 0
    };
}

/** أعلى الأصناف مبيعاً من فواتير */
export function topProducts(sales, { limit = 10, from, to, branchId } = {}) {
    const map = new Map();
    for (const sale of sales || []) {
        if (sale.status === 'void') continue;
        if (branchId && sale.branchId !== branchId) continue;
        const at = new Date(sale.createdAt);
        if (from && at < new Date(from)) continue;
        if (to && at > new Date(to)) continue;
        for (const it of sale.items || []) {
            const key = it.productId || it.name;
            const row = map.get(key) || { productId: it.productId, name: it.name, qty: 0, revenue: 0, cost: 0 };
            row.qty += it.qty || 0;
            row.revenue += it.total || 0;
            row.cost += it.cost || 0;
            map.set(key, row);
        }
    }
    return Array.from(map.values())
        .map(r => ({ ...r, profit: r.revenue - r.cost, marginPct: r.revenue ? ((r.revenue - r.cost) / r.revenue) * 100 : 0 }))
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, limit);
}
