// ============================================================
//  Lamsa Ops — محرك التوقع والتحليلات الذكية (Forecasting / AI)
//  يعمل بالكامل على المتصفح بدون مفاتيح، ويستخدم نفس الواجهة
//  عند توصيل خدمة ذكاء اصطناعي عبر Cloud Functions.
//  الأساليب: متوسط متحرك، تمهيد أسي، معاملات أيام الأسبوع،
//  مخزون أمان، كشف الشذوذ، وتوصيات تشغيلية قابلة للتنفيذ.
// ============================================================
import { sum, safeRatio } from '../core/money.js';
import { dayKey, eachDay, toDate, addDays, weekdayIndex } from '../core/dates.js';

/** سلسلة يومية من مبيعات/أحداث: [{ at, value }] ← { 'YYYY-MM-DD': total } */
export function dailySeries(events, { field = 'total', from, to } = {}) {
    const map = new Map();
    for (const e of events || []) {
        const key = dayKey(e.createdAt || e.at || e.date);
        if (!key) continue;
        const value = Number(typeof field === 'function' ? field(e) : e[field]) || 0;
        map.set(key, (map.get(key) || 0) + value);
    }
    const start = from || (events?.length ? new Date(Math.min(...events.map(e => toDate(e.createdAt || e.at || e.date)?.getTime() || Infinity))) : addDays(new Date(), -30));
    const end = to || new Date();
    const series = [];
    for (const d of eachDay(start, end)) {
        const key = dayKey(d);
        series.push({ date: key, weekday: weekdayIndex(d), value: map.get(key) || 0 });
    }
    return series;
}

export function movingAverage(values, window = 3) {
    const w = Math.max(1, Number(window) || 1);
    return (values || []).map((_, i) => {
        const slice = values.slice(Math.max(0, i - w + 1), i + 1);
        return Math.round(sum(slice) / slice.length);
    });
}

/** تمهيد أسي بسيط */
export function exponentialSmoothing(values, alpha = 0.3) {
    const a = Math.min(0.95, Math.max(0.05, Number(alpha) || 0.3));
    const out = [];
    let prev = null;
    for (const v of values || []) {
        prev = prev == null ? v : a * v + (1 - a) * prev;
        out.push(Math.round(prev));
    }
    return out;
}

/** معامل كل يوم أسبوع مقارنة بالمتوسط العام */
export function weekdayFactors(series) {
    const totals = new Array(7).fill(0);
    const counts = new Array(7).fill(0);
    for (const row of series || []) {
        totals[row.weekday] += row.value;
        counts[row.weekday]++;
    }
    const overall = safeRatio(sum(totals), sum(counts), 0);
    return totals.map((t, i) => (counts[i] && overall > 0 ? safeRatio(t / counts[i], overall, 1) : 1));
}

/**
 * توقع الطلب للأيام القادمة.
 * يجمع: تمهيد أسي للاتجاه + معامل يوم الأسبوع.
 */
export function forecastDemand(series, { horizon = 7, alpha = 0.35 } = {}) {
    const values = (series || []).map(s => s.value);
    if (!values.length) return { points: [], dailyAvg: 0, confidence: 0, trendPct: 0 };
    const smoothed = exponentialSmoothing(values, alpha);
    const level = smoothed[smoothed.length - 1];
    const last7 = values.slice(-7);
    const prev7 = values.slice(-14, -7);
    const recentAvg = safeRatio(sum(last7), last7.length, level);
    const prevAvg = safeRatio(sum(prev7), prev7.length, recentAvg);
    const trend = prevAvg > 0 ? (recentAvg - prevAvg) / prevAvg : 0;
    const factors = weekdayFactors(series);
    const lastDate = toDate(series[series.length - 1].date) || new Date();

    const points = [];
    for (let i = 1; i <= horizon; i++) {
        const date = addDays(lastDate, i);
        const wd = weekdayIndex(date);
        const base = Math.max(0, level * (1 + trend * Math.min(i, 7) / 7) * (factors[wd] || 1));
        points.push({ date: dayKey(date), weekday: wd, value: Math.round(base) });
    }

    // ثقة: استقرار التباين حول المتوسط (0-100)
    const avg = safeRatio(sum(values.slice(-28)), Math.min(28, values.length), 0);
    const variance = safeRatio(sum(values.slice(-28).map(v => Math.pow(v - avg, 2))), Math.min(28, values.length), 0);
    const cv = avg > 0 ? Math.sqrt(variance) / avg : 1;
    const confidence = Math.max(20, Math.min(95, Math.round((1 - Math.min(0.8, cv)) * 100)));

    return {
        points,
        dailyAvg: Math.round(recentAvg),
        trendPct: Math.round(trend * 1000) / 10,
        confidence,
        weekdayFactors: factors
    };
}

/** مخزون أمان مقترح: z × σ × √leadTime */
export function safetyStock(values, leadTimeDays = 3, serviceLevel = 95) {
    const z = serviceLevel >= 99 ? 2.33 : serviceLevel >= 95 ? 1.65 : serviceLevel >= 90 ? 1.28 : 1;
    const n = values?.length || 0;
    if (!n) return 0;
    const avg = sum(values) / n;
    const variance = sum(values.map(v => Math.pow(v - avg, 2))) / n;
    return Math.round(z * Math.sqrt(variance) * Math.sqrt(Math.max(1, leadTimeDays)));
}

/** توقع استهلاك صنف وكمية الطلب */
export function forecastItem({ dailyUsage = 0, leadTimeDays = 3, onHand = 0, packSize = 0, serviceLevel = 95, history = [] } = {}) {
    const safety = safetyStock(history, leadTimeDays, serviceLevel);
    const leadDemand = Math.round(dailyUsage * leadTimeDays);
    const target = leadDemand + safety;
    let order = Math.max(0, target - onHand);
    if (packSize > 0) order = Math.ceil(order / packSize) * packSize;
    return {
        leadTimeDays,
        leadDemand,
        safetyStock: safety,
        reorderPoint: Math.round(dailyUsage * leadTimeDays + safety),
        suggestedOrder: order,
        daysOfCover: dailyUsage > 0 ? Math.round(onHand / dailyUsage) : null
    };
}

/** كشف الشذوذ في المبيعات اليومية (Z-Score) */
export function detectAnomalies(series, { threshold = 2 } = {}) {
    const values = (series || []).map(s => s.value);
    if (values.length < 7) return [];
    const mean = sum(values) / values.length;
    const sd = Math.sqrt(sum(values.map(v => Math.pow(v - mean, 2))) / values.length) || 1;
    return (series || [])
        .map(row => ({ ...row, z: (row.value - mean) / sd }))
        .filter(row => Math.abs(row.z) >= threshold)
        .map(row => ({
            ...row,
            direction: row.z > 0 ? 'ارتفاع غير معتاد' : 'انخفاض غير معتاد'
        }));
}

/**
 * محرك التوصيات: يقرأ حالة النشاط ويعيد قائمة إجراءات مرتبة بالأثر.
 * يعمل محلياً (بدون AI خارجي)، ويُستبدل/يُعزز بخدمة LLM عند تفعيلها.
 */
export function buildInsights(state, { now = new Date() } = {}) {
    const insights = [];
    const { sales = [], items = [], levels = [], recipes = [], customers = [], deliveries = [], settings = {}, branches = [] } = state || {};
    const currency = settings.currency || 'ILS';
    const fmt = (minor) => `${(minor / 100).toFixed(2)} ${currency === 'ILS' ? '₪' : currency}`;

    // 1) اتجاه المبيعات
    const series = dailySeries(sales.filter(s => s.status !== 'void'), { field: 'total' });
    const forecast = forecastDemand(series, { horizon: 7 });
    if (forecast.points.length) {
        insights.push({
            id: 'sales-forecast',
            type: 'forecast',
            severity: 'info',
            title: `توقع مبيعات الأسبوع القادم ${fmt(sum(forecast.points.map(p => p.value)))}`,
            detail: `متوسط يومي ${fmt(forecast.dailyAvg)} • الاتجاه ${forecast.trendPct > 0 ? '+' : ''}${forecast.trendPct}% • ثقة ${forecast.confidence}%`,
            action: 'استخدم التوقع لجدولة الموظفين والتحضير المسبق',
            icon: 'chart-line'
        });
    }

    // 2) هوامش ضعيفة
    const productSales = new Map();
    for (const sale of sales) {
        if (sale.status === 'void' || sale.status === 'refunded') continue;
        for (const it of sale.items || []) {
            const row = productSales.get(it.productId) || { name: it.name, qty: 0, revenue: 0, cost: 0 };
            row.qty += it.qty || 0;
            row.revenue += it.total || 0;
            row.cost += it.cost || 0;
            productSales.set(it.productId, row);
        }
    }
    const weak = [...productSales.entries()]
        .filter(([, r]) => r.revenue > 0 && (r.revenue - r.cost) / r.revenue < 0.45)
        .sort((a, b) => b[1].revenue - a[1].revenue)
        .slice(0, 3);
    if (weak.length) {
        insights.push({
            id: 'low-margin',
            type: 'margin',
            severity: 'warning',
            title: `${weak.length} صنف بهامش أقل من 45%`,
            detail: weak.map(([, r]) => `${r.name} (${Math.round(((r.revenue - r.cost) / r.revenue) * 100)}%)`).join(' • '),
            action: 'راجع الوصفة أو ارفع السعر أو أعد التفاوض مع المورد',
            icon: 'tags'
        });
    }

    // 3) أصناف ستنفد
    const lowItems = (items || []).filter(i => {
        const lvl = (levels || []).find(l => l.itemId === i.id);
        return lvl && i.reorderPoint && lvl.qty <= i.reorderPoint;
    });
    if (lowItems.length) {
        insights.push({
            id: 'stock-low',
            type: 'inventory',
            severity: lowItems.some(i => ((levels || []).find(l => l.itemId === i.id)?.qty || 0) <= 0) ? 'danger' : 'warning',
            title: `${lowItems.length} مادة تحت حد إعادة الطلب`,
            detail: lowItems.slice(0, 5).map(i => {
                const q = (levels || []).find(l => l.itemId === i.id)?.qty || 0;
                return `${i.name}: ${q} ${i.unit}`;
            }).join(' • '),
            action: 'أنشئ أمر شراء مجمّع الآن',
            icon: 'boxes-stacked'
        });
    }

    // 4) عملاء معرضون للتسرب
    const atRisk = (customers || []).filter(c => {
        const last = toDate(c.lastVisitAt);
        return last && (toDate(now) - last) / 86400000 > 45 && (c.totalSpend || 0) > 10000;
    });
    if (atRisk.length) {
        insights.push({
            id: 'churn',
            type: 'loyalty',
            severity: 'info',
            title: `${atRisk.length} عميل قيم معرض للتسرب`,
            detail: `إجمالي إنفاقهم ${fmt(sum(atRisk.map(c => c.totalSpend)))}`,
            action: 'أرسل حملة عودة بخصم 20%',
            icon: 'user-clock'
        });
    }

    // 5) تأخر التوصيل
    const late = (deliveries || []).filter(d => ['assigned', 'picked_up', 'on_the_way'].includes(d.status) && d.assignedAt && (toDate(now) - toDate(d.assignedAt)) / 60000 > 45);
    if (late.length) {
        insights.push({
            id: 'late-delivery',
            type: 'delivery',
            severity: 'danger',
            title: `${late.length} توصيل متأخر أكثر من 45 دقيقة`,
            detail: late.slice(0, 3).map(d => d.customerName || d.id).join(' • '),
            action: 'تواصل مع السائق أو أعد الإسناد',
            icon: 'truck-fast'
        });
    }

    // 6) تعادل الفروع / فرع ضعيف
    if ((branches || []).length > 1) {
        const perBranch = branches.map(b => ({
            branch: b,
            revenue: sum(sales.filter(s => s.branchId === b.id && s.status !== 'void').map(s => s.total))
        }));
        const total = sum(perBranch.map(p => p.revenue));
        if (total > 0) {
            const weakBranch = perBranch.filter(p => p.revenue / total < 0.25).sort((a, b) => a.revenue - b.revenue)[0];
            if (weakBranch) {
                insights.push({
                    id: 'weak-branch',
                    type: 'branches',
                    severity: 'info',
                    title: `فرع ${weakBranch.branch.name} يحقق ${Math.round((weakBranch.revenue / total) * 100)}% من الإيراد`,
                    detail: 'قارن الأسعار والتشكيلة وساعات العمل مع الفروع الأخرى',
                    action: 'جرّب عرضاً محلياً أو عدّل التشكيلة',
                    icon: 'code-branch'
                });
            }
        }
    }

    // 7) هدر مرتفع
    const wasteMoves = (state.stockMoves || []).filter(m => m.type === 'waste');
    const wasteValue = sum(wasteMoves.map(m => Math.abs(m.value || 0)));
    const revenue = sum(sales.filter(s => s.status !== 'void').map(s => s.total));
    if (revenue > 0 && wasteValue / revenue > 0.02) {
        insights.push({
            id: 'waste',
            type: 'inventory',
            severity: 'warning',
            title: `الهدر ${Math.round((wasteValue / revenue) * 100)}% من الإيراد`,
            detail: `قيمة الهدر ${fmt(wasteValue)}`,
            action: 'راجع كميات التحضير وتواريخ الصلاحية',
            icon: 'trash-can'
        });
    }

    // 8) يوم ذروة
    if (forecast.weekdayFactors) {
        const names = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const best = forecast.weekdayFactors.indexOf(Math.max(...forecast.weekdayFactors));
        insights.push({
            id: 'peak-day',
            type: 'staffing',
            severity: 'info',
            title: `${names[best]} هو أعلى أيامك بـ ${Math.round((forecast.weekdayFactors[best] - 1) * 100)}% فوق المتوسط`,
            detail: 'وزّع الورديات والتحضير على هذا اليوم',
            action: 'أضف موظفاً واحداً في الذروة',
            icon: 'users'
        });
    }

    const severityRank = { danger: 0, warning: 1, info: 2 };
    return insights.sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3));
}

/** إجابة محلية لأسئلة المستخدم (تُستبدل بـ LLM عند التفعيل) */
export function answerLocally(question, state) {
    const q = String(question || '').toLowerCase().trim();
    const sales = (state.sales || []).filter(s => s.status !== 'void');
    const currency = state.settings?.currency === 'ILS' ? '₪' : (state.settings?.currency || 'ILS');
    const money = (v) => `${(v / 100).toFixed(2)} ${currency}`;
    const today = dayKey(new Date());
    const todaySales = sales.filter(s => dayKey(s.createdAt) === today);

    if (!q) return { text: 'اكتب سؤالاً مثل: مبيعات اليوم؟ ما أصنافي الأكثر ربحية؟ ماذا أطلب من المخزون؟' };

    if (/(مبيعات|إيراد|دخل)/.test(q) && /(اليوم)/.test(q)) {
        return { text: `مبيعات اليوم ${money(sum(todaySales.map(s => s.total)))} من ${todaySales.length} فاتورة.` };
    }
    if (/(أعلى|أفضل|أكثر).*(ربح|هامش)/.test(q)) {
        const rows = [...new Map(sales.flatMap(s => s.items || []).map(i => [i.productId, i])).keys()]
            .map(pid => {
                const its = sales.flatMap(s => (s.items || []).filter(i => i.productId === pid));
                const revenue = sum(its.map(i => i.total));
                const cost = sum(its.map(i => i.cost));
                return { name: its[0]?.name, profit: revenue - cost, revenue };
            })
            .filter(r => r.revenue > 0)
            .sort((a, b) => b.profit - a.profit)
            .slice(0, 5);
        return { text: rows.length ? `أربح الأصناف: ${rows.map(r => `${r.name} (${money(r.profit)})`).join('، ')}.` : 'لا توجد مبيعات كافية بعد.' };
    }
    if (/(مخزون|أطلب|شراء|نواقص)/.test(q)) {
        const low = (state.items || []).filter(i => {
            const lvl = (state.levels || []).find(l => l.itemId === i.id);
            return lvl && i.reorderPoint && lvl.qty <= i.reorderPoint;
        });
        return { text: low.length ? `تحتاج طلب: ${low.slice(0, 8).map(i => i.name).join('، ')}.` : 'كل المواد فوق حد إعادة الطلب.' };
    }
    if (/(عميل|ولاء|تسرب)/.test(q)) {
        const vip = (state.customers || []).slice().sort((a, b) => (b.totalSpend || 0) - (a.totalSpend || 0)).slice(0, 3);
        return { text: vip.length ? `أهم العملاء: ${vip.map(c => `${c.name} (${money(c.totalSpend || 0)})`).join('، ')}.` : 'لا يوجد عملاء مسجلون بعد.' };
    }
    if (/(توقع|غداً|الأسبوع)/.test(q)) {
        const f = forecastDemand(dailySeries(sales, { field: 'total' }), { horizon: 7 });
        return { text: `توقع الأسبوع القادم ${money(sum(f.points.map(p => p.value)))} (ثقة ${f.confidence}%).` };
    }
    if (/(ضريبة|vat)/.test(q)) {
        const rate = state.settings?.vatRate || 0;
        return { text: `نسبة الضريبة الحالية ${rate}% (${state.settings?.taxMode === 'inclusive' ? 'مشمولة في السعر' : 'تُضاف على السعر'}).` };
    }
    return { text: 'أستطيع مساعدتك في: مبيعات اليوم، أربح الأصناف، نواقص المخزون، أهم العملاء، توقع الأسبوع، والضريبة. جرّب أحدها أو اربط خدمة الذكاء الاصطناعي للإجابة الحرة.' };
}
