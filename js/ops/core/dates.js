// ============================================================
//  Lamsa Ops — أدوات التواريخ والفترات المحاسبية
//  تعمل بالتواريخ المحلية (YYYY-MM-DD) لأن التقارير المحاسبية
//  والورديات تُبنى على اليوم المحلي وليس UTC.
// ============================================================

export function toDate(value) {
    if (!value) return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value?.toDate === 'function') return value.toDate();
    if (typeof value === 'object' && typeof value.seconds === 'number') {
        return new Date(value.seconds * 1000);
    }
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
}

export function dayKey(value) {
    const d = toDate(value);
    if (!d) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

export function monthKey(value) {
    const key = dayKey(value);
    return key ? key.slice(0, 7) : '';
}

export function startOfDay(value) {
    const d = toDate(value) || new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function endOfDay(value) {
    const d = toDate(value) || new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

export function addDays(value, days) {
    const d = toDate(value) || new Date();
    const copy = new Date(d.getTime());
    copy.setDate(copy.getDate() + Number(days || 0));
    return copy;
}

export function addMonths(value, months) {
    const d = toDate(value) || new Date();
    const copy = new Date(d.getTime());
    copy.setMonth(copy.getMonth() + Number(months || 0));
    return copy;
}

export function startOfMonth(value) {
    const d = toDate(value) || new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
}

export function endOfMonth(value) {
    const d = toDate(value) || new Date();
    return new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
}

export function diffDays(from, to) {
    const a = startOfDay(from);
    const b = startOfDay(to);
    return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function isWithin(value, from, to) {
    const d = toDate(value);
    if (!d) return false;
    if (from && d < toDate(from)) return false;
    if (to && d > toDate(to)) return false;
    return true;
}

export function eachDay(from, to) {
    const days = [];
    let cursor = startOfDay(from);
    const end = startOfDay(to);
    let guard = 0;
    while (cursor <= end && guard < 800) {
        days.push(new Date(cursor.getTime()));
        cursor = addDays(cursor, 1);
        guard++;
    }
    return days;
}

const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

export function formatDate(value, { withTime = false } = {}) {
    const d = toDate(value);
    if (!d) return '—';
    const base = `${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    if (!withTime) return base;
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${base} — ${hh}:${mm}`;
}

export function formatTime(value) {
    const d = toDate(value);
    if (!d) return '—';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function dayName(value) {
    const d = toDate(value);
    return d ? AR_DAYS[d.getDay()] : '';
}

export function weekdayIndex(value) {
    const d = toDate(value);
    return d ? d.getDay() : 0;
}

export function monthLabel(value) {
    const d = toDate(value);
    return d ? `${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}` : '';
}

export function relativeTime(value, now = new Date()) {
    const d = toDate(value);
    if (!d) return '—';
    const diff = Math.round((toDate(now).getTime() - d.getTime()) / 1000);
    if (diff < 60) return 'الآن';
    if (diff < 3600) return `قبل ${Math.floor(diff / 60)} دقيقة`;
    if (diff < 86400) return `قبل ${Math.floor(diff / 3600)} ساعة`;
    if (diff < 604800) return `قبل ${Math.floor(diff / 86400)} يوم`;
    return formatDate(d);
}

/** فترة تقرير جاهزة: اليوم / آخر 7 أيام / الشهر / الشهر الماضي */
export function periodRange(period, now = new Date()) {
    const ref = toDate(now) || new Date();
    switch (period) {
        case 'today':
            return { from: startOfDay(ref), to: endOfDay(ref), label: 'اليوم' };
        case 'yesterday': {
            const y = addDays(ref, -1);
            return { from: startOfDay(y), to: endOfDay(y), label: 'أمس' };
        }
        case 'last7': {
            const from = startOfDay(addDays(ref, -6));
            return { from, to: endOfDay(ref), label: 'آخر 7 أيام' };
        }
        case 'last30': {
            const from = startOfDay(addDays(ref, -29));
            return { from, to: endOfDay(ref), label: 'آخر 30 يوم' };
        }
        case 'thisWeek': {
            const start = startOfDay(addDays(ref, -ref.getDay()));
            return { from: start, to: endOfDay(ref), label: 'هذا الأسبوع' };
        }
        case 'thisYear':
            return {
                from: new Date(ref.getFullYear(), 0, 1, 0, 0, 0, 0),
                to: endOfDay(ref),
                label: `عام ${ref.getFullYear()}`
            };
        case 'lastMonth': {
            const prev = addDays(startOfMonth(ref), -1);
            return { from: startOfMonth(prev), to: endOfMonth(prev), label: monthLabel(prev) };
        }
        case 'thisMonth':
        default:
            return { from: startOfMonth(ref), to: endOfMonth(ref), label: monthLabel(ref) };
    }
}
