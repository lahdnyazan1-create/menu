// ============================================================
//  Lamsa Ops — مركز التنبيهات التشغيلية (قارئ نقي)
//  ------------------------------------------------------------
//  لا يخزّن حالة ولا ينشئ «نظام إشعارات» موازياً: يقرأ نفس
//  مصادر البيانات (المخزون، الموردون، الفواتير، الورديات،
//  المزامنة، الاشتراك) ويعيد قائمة موحّدة قابلة للتنقل.
// ============================================================
import { supplierBalance, settingsOf } from './operations.js';

const DAY = 86400000;
const order = { danger: 0, warning: 1, info: 2 };

function numSetting(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

function ageDays(value, now) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 0;
    return Math.max(0, Math.floor((now.getTime() - date.getTime()) / DAY));
}

/**
 * بناء تنبيهات التشغيل الحالية.
 * @returns {Array<{id,severity,title,detail,icon,route,viewState,action,count}>}
 */
export function operationalAlerts(state, {
    branchId = null,
    now = new Date(),
    sync = null,
    license = null,
    maxItems = 6
} = {}) {
    const source = state || {};
    const settings = settingsOf(source);
    const currency = settings.currency || 'ILS';
    const fmt = minor => `${(Number(minor || 0) / 100).toFixed(2)} ${currency === 'ILS' ? '₪' : currency}`;
    const scoped = value => branchId && branchId !== 'all' ? value.branchId === branchId : true;
    const alerts = [];

    // 1) مواد تحت حد إعادة الطلب
    const low = [];
    for (const item of source.items || []) {
        if (item.active === false || !item.reorderPoint) continue;
        const levels = (source.levels || []).filter(level => level.itemId === item.id && scoped(level));
        if (!levels.length) continue;
        const qty = levels.reduce((total, level) => total + (Number(level.qty) || 0), 0);
        if (qty <= Number(item.reorderPoint)) low.push({ item, qty });
    }
    low.sort((a, b) => (a.qty / Math.max(1, a.item.reorderPoint)) - (b.qty / Math.max(1, b.item.reorderPoint)));
    if (low.length) {
        alerts.push({
            id: 'low-stock',
            severity: low.some(entry => entry.qty <= 0) ? 'danger' : 'warning',
            icon: 'boxes-stacked',
            title: `${low.length} مادة تحت حد إعادة الطلب`,
            detail: low.slice(0, 3).map(entry => `${entry.item.name}: ${entry.qty} ${entry.item.unit || ''}`).join(' • '),
            route: 'inventory',
            viewState: { tab: 'items' },
            count: low.length
        });
    }

    // 2) مستحقات الموردين
    const supplierDues = [];
    for (const supplier of source.suppliers || []) {
        const balance = supplierBalance(source, supplier.id);
        if (balance > 0) supplierDues.push({ supplier, balance });
    }
    supplierDues.sort((a, b) => b.balance - a.balance);
    if (supplierDues.length) {
        const total = supplierDues.reduce((sumValue, entry) => sumValue + entry.balance, 0);
        alerts.push({
            id: 'supplier-dues',
            severity: 'info',
            icon: 'truck',
            title: `مستحقات ${supplierDues.length} مورد بقيمة ${fmt(total)}`,
            detail: supplierDues.slice(0, 3).map(entry => `${entry.supplier.name}: ${fmt(entry.balance)}`).join(' • '),
            route: 'inventory',
            viewState: { tab: 'suppliers', supplierDueOnly: true },
            count: supplierDues.length
        });
    }

    // 3) ذمم العملاء المتأخرة حسب تاريخ الاستحقاق (أو أكثر من 30 يوماً للبيانات القديمة)
    const dueSales = (source.sales || [])
        .filter(sale => sale.status !== 'void' && Number(sale.due) > 0 && scoped(sale))
        .map(sale => ({
            sale,
            age: sale.dueDate
                ? Math.max(0, ageDays(`${sale.dueDate}T23:59:59`, now))
                : Math.max(0, ageDays(sale.createdAt, now) - 30)
        }));
    const overdue = dueSales.filter(entry => entry.age > 0);
    if (overdue.length) {
        const total = overdue.reduce((sumValue, entry) => sumValue + (Number(entry.sale.due) || 0), 0);
        const oldest = overdue.reduce((max, entry) => Math.max(max, entry.age), 0);
        alerts.push({
            id: 'overdue-receivables',
            severity: 'warning',
            icon: 'clock',
            title: `${overdue.length} فاتورة آجلة متأخرة`,
            detail: `${fmt(total)} متأخر • أقدم فاتورة ${oldest} يوماً`,
            route: 'sales',
            viewState: { tab: 'open' },
            count: overdue.length
        });
    }

    // 4) فشل/تعارض المزامنة أو طابور معلّق
    const queueLength = Array.isArray(sync?.queue) ? sync.queue.length : 0;
    const conflicts = Array.isArray(sync?.conflicts) ? sync.conflicts.length : 0;
    const syncFailed = sync && (sync.status === 'error' || sync.status === 'conflict');
    if (syncFailed || conflicts) {
        alerts.push({
            id: 'sync-failure',
            severity: 'danger',
            icon: 'rotate',
            title: conflicts ? `${conflicts} تعارض مزامنة يحتاج مراجعة` : 'تعذّرت المزامنة مع الخدمة',
            detail: sync?.lastError || (queueLength ? `${queueLength} عملية محفوظة في طابور آمن` : 'راجع حالة الاتصال ثم أعد المحاولة'),
            route: 'dashboard',
            action: 'sync-now',
            count: conflicts || queueLength
        });
    } else if (queueLength && (sync?.status === 'offline' || sync?.status === 'idle')) {
        alerts.push({
            id: 'sync-pending',
            severity: 'info',
            icon: 'cloud-arrow-up',
            title: `${queueLength} عملية بانتظار المزامنة`,
            detail: 'محفوظة محلياً ولن تُفقد عند انقطاع الشبكة',
            route: 'dashboard',
            action: 'sync-now',
            count: queueLength
        });
    }

    // 5) قرب/انتهاء الترخيص أو الاشتراك
    if (license && (license.active === false || (license.daysLeft !== null && Number(license.daysLeft) <= 14))) {
        const expired = license.active === false;
        alerts.push({
            id: 'license',
            severity: expired ? 'danger' : 'warning',
            icon: 'shield-halved',
            title: expired ? 'الترخيص/الاشتراك غير فعّال' : `ينتهي الاشتراك خلال ${license.daysLeft} يوم`,
            detail: license.label || (expired ? 'العمليات الكتابية متوقفة' : 'جدّد قبل انتهاء الفترة لتجنب التوقف'),
            route: 'settings',
            viewState: { tab: 'subscription' }
        });
    }

    // 6) وردية مطلوبة وغير مفتوحة
    if (settings.shift?.requireOpen !== false) {
        const branches = (source.branches || []).filter(branch => branch.active !== false);
        const check = branchId && branchId !== 'all'
            ? branches.filter(branch => branch.id === branchId)
            : branches;
        const missing = check.filter(branch => !(source.sessions || []).some(session => session.status === 'open' && session.branchId === branch.id));
        if (missing.length) {
            alerts.push({
                id: 'shift-open',
                severity: 'warning',
                icon: 'lock-open',
                title: missing.length === 1 ? `وردية ${missing[0].name} غير مفتوحة` : `${missing.length} فروع بلا وردية مفتوحة`,
                detail: 'البيع متوقف حتى فتح وردية — عهدة افتتاحية مطلوبة',
                route: 'pos',
                count: missing.length
            });
        }
    }

    // 7) طاولات مفتوحة لفترة طويلة
    const longTables = (source.tableSessions || [])
        .filter(session => ['open', 'billing'].includes(session.status) && scoped(session))
        .map(session => ({ session, minutes: Math.max(0, Math.floor((now - new Date(session.openedAt)) / 60000)) }))
        .filter(entry => entry.minutes >= numSetting(settings.tableLongMinutes, 120));
    if (longTables.length) {
        alerts.push({
            id: 'tables-long',
            severity: 'warning',
            icon: 'chair',
            title: `${longTables.length} طاولة مفتوحة أكثر من ${numSetting(settings.tableLongMinutes, 120)} دقيقة`,
            detail: longTables.slice(0, 3).map(entry => `${entry.session.tableNumber}: ${entry.minutes} د`).join(' • '),
            route: 'tables',
            viewState: { tab: 'floor' },
            count: longTables.length
        });
    }

    // 8) تذاكر مطبخ متأخرة
    const lateTickets = (source.kitchenTickets || [])
        .filter(ticket => ['new', 'preparing'].includes(ticket.status) && scoped(ticket))
        .map(ticket => ({ ticket, minutes: Math.max(0, Math.floor((now - new Date(ticket.createdAt)) / 60000)) }))
        .filter(entry => entry.minutes >= numSetting(settings.kitchenLateMinutes, 15));
    if (lateTickets.length) {
        alerts.push({
            id: 'kitchen-late',
            severity: 'danger',
            icon: 'kitchen-set',
            title: `${lateTickets.length} تذكرة مطبخ متأخرة`,
            detail: lateTickets.slice(0, 3).map(entry => `${entry.ticket.tableNumber || entry.ticket.number}: ${entry.minutes} د`).join(' • '),
            route: 'kitchen',
            count: lateTickets.length
        });
    }

    return alerts
        .sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9))
        .slice(0, Math.max(1, maxItems));
}

export function alertsSummary(alerts = []) {
    return {
        total: alerts.length,
        danger: alerts.filter(alert => alert.severity === 'danger').length,
        warning: alerts.filter(alert => alert.severity === 'warning').length,
        info: alerts.filter(alert => alert.severity === 'info').length
    };
}
