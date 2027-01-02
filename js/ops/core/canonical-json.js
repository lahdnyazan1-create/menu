// JSON قانوني للمقارنة: مفاتيح مرتبة، والقيم null/undefined لا تُغيّر الهوية.
// سبب وجود null: بعض الحقول الاختيارية تُحفظ كأعمدة NULL في SQLite وتُحذف
// من إعادة البناء؛ غيابها يعادل null في عقود التشغيل الحالية.
export function canonicalJson(value) {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (typeof value === 'object') {
        const keys = Object.keys(value).filter(key => value[key] !== null && value[key] !== undefined).sort();
        return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}
