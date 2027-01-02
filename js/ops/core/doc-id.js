// ============================================================
//  هوية مستند تشغيلي واحدة — تُستخدم في العميل والخادم والترحيل
//  بعض مخازن التشغيل لا تحمل حقل id صريحاً (وصفات، أرصدة، حسابات…)
//  فنشتق معرّفاً ثابتاً من مفتاحها الطبيعي بدل إسقاط السجل بصمت.
// ============================================================

const DERIVED = Object.freeze({
    levels: doc => (doc?.branchId && doc?.itemId ? `${doc.branchId}:${doc.itemId}` : null),
    recipes: doc => doc?.productId || doc?.id || null,
    accounts: doc => doc?.code || doc?.id || null,
    domains: doc => doc?.host || doc?.id || null,
    coupons: doc => doc?.code || doc?.id || null,
    financialPeriods: doc => doc?.id || (doc?.from && doc?.to ? `${doc.from}:${doc.to}` : null)
});

/** معرّف المستند: id الصريح أولاً، ثم المفتاح الطبيعي للمخزن. */
export function docIdFor(store, doc = {}) {
    const explicit = doc?.id == null ? '' : String(doc.id).trim();
    if (explicit) return explicit;
    const derive = DERIVED[store];
    if (!derive) return null;
    const value = derive(doc);
    return value == null ? null : String(value).trim() || null;
}
