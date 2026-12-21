// ============================================================
//  تفعيل المزايا (Feature Access)
//  القواعد:
//   1) aliases قديمة (orders -> onlineOrders, qr -> qrCode,
//      search -> digitalMenu) لضمان توافق الكود القديم.
//   2) isFeatureEnabled يقرأ أولاً overrides (إعدادات صريحة)
//      ثم defaultEnabled من الكتالوج.
//   3) لا يعتمد على design.visibility إطلاقاً.
// ============================================================
import { FEATURES } from './feature-registry.js';

// ملاحظة: alias search -> digitalMenu مؤقت (للتوافق مع الكود القديم)؛
// الاستخدامات الجديدة يجب أن تستخدم digitalMenu صراحةً.
export const FEATURE_ALIASES = {
    orders: 'onlineOrders',
    qr: 'qrCode',
    search: 'digitalMenu'
};

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// إرجاع المعرّف الرسمي (canonical) أو null إن غير معروف
export function resolveFeatureId(id) {
    if (typeof id !== 'string') return null;
    if (Object.prototype.hasOwnProperty.call(FEATURES, id)) return id;
    if (Object.prototype.hasOwnProperty.call(FEATURE_ALIASES, id)) return FEATURE_ALIASES[id];
    return null;
}

export function isAllowedFeature(id) {
    return resolveFeatureId(id) !== null;
}

export function isFeatureEnabled(featureId, options = {}) {
    const canonical = resolveFeatureId(featureId);
    if (!canonical) return false;

    const opts = isPlainObject(options) ? options : {};
    const overrides = isPlainObject(opts.overrides) ? opts.overrides : {};

    // 1) override صريح (بالمعرّف الرسمي أو بالاسم القديم)
    if (Object.prototype.hasOwnProperty.call(overrides, canonical)) {
        const value = overrides[canonical];
        if (typeof value === 'boolean') return value;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, featureId)) {
        const value = overrides[featureId];
        if (typeof value === 'boolean') return value;
    }

    // 2) الافتراضي من الكتالوج
    const feature = FEATURES[canonical];
    if (typeof feature.defaultEnabled === 'boolean') return feature.defaultEnabled;
    return false;
}

// قائمة IDs المفعّلة، باستخدام overrides إن وُجدت
export function getEnabledFeatures(overrides) {
    const result = [];
    for (const id of Object.keys(FEATURES)) {
        if (isFeatureEnabled(id, { overrides })) result.push(id);
    }
    return result;
}
