// ============================================================
//  خدمة الهوية (Branding Service)
//  تقرأ وتحفظ الهوية في المسار المقترح:
//    tenants/{tenantId}/branding/published
//    tenants/{tenantId}/branding/draft
//  وتدمجها مع بيانات tenants/{tenantId} الحالية
//  دون حذف الحقول القديمة.
//  ملاحظة: هذه الوحدة لا تُعدّل firestore.rules؛ إنشاء المستندات
//  يتطلب توافق القواعد الحالية أو نشر قواعد جديدة لاحقاً.
// ============================================================

export const BRANDING_MODES = { PUBLISHED: 'published', DRAFT: 'draft' };

// الحقول الفعلية لبيانات الهوية (تطابق حقول tenants/{slug})
export const IDENTITY_FIELDS = [
    'name', 'tagline', 'logo', 'headerImage', 'loadingIcon',
    'currency', 'whatsapp', 'phone', 'address', 'mapsUrl',
    'instagram', 'facebook', 'tiktok', 'telegram', 'snapchat', 'active'
];

// مفاتيح design التي قد تُحفظ في نفس مستند branding (published/draft)
// حتى تُقرأ r/index.html كـ getTenantDesign وتُدمج مع القالب الافتراضي.
export const DESIGN_KEYS = ['templateId', 'templateVersion', 'theme', 'typography', 'layout', 'visibility'];

export const DEFAULT_IDENTITY = {
    name: '',
    tagline: '',
    logo: '',
    headerImage: '',
    loadingIcon: '',
    currency: '₪',
    whatsapp: '',
    phone: '',
    address: '',
    mapsUrl: '',
    instagram: '',
    facebook: '',
    tiktok: '',
    telegram: '',
    snapchat: ''
};

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// تنظيف البيانات: تُحتفظ فقط بالحقول المعروفة
export function sanitizeIdentity(data) {
    if (!isPlainObject(data)) return { ...DEFAULT_IDENTITY };
    const out = {};
    for (const field of IDENTITY_FIELDS) {
        if (field === 'active') {
            if (typeof data[field] === 'boolean') out[field] = data[field];
        } else if (data[field] !== undefined) {
            out[field] = data[field];
        }
    }
    // الحفاظ على مفاتيح design إن وُجدت في نفس المستند
    for (const field of DESIGN_KEYS) {
        if (data[field] !== undefined) out[field] = data[field];
    }
    return out;
}

// دمج هوية المطعم مع بيانات tenants/{tenantId} الحالية:
// القيم الموجودة في branding تُعادل القيم القديمة، ولا تُحذف الحقول الأخرى.
export function mergeTenantIdentity(existing, branding) {
    // الحفاظ على جميع حقول بيانات المطاعم القديمة (دون حذفها)
    const out = {};
    if (isPlainObject(existing)) {
        Object.assign(out, existing);
    }
    const override = sanitizeIdentity(branding || {});
    for (const field of [...IDENTITY_FIELDS, ...DESIGN_KEYS]) {
        if (override[field] !== undefined) out[field] = override[field];
    }
    return out;
}

// قراءة مستند branding من المسار المقترح
export async function readBranding(db, tenantId, mode = BRANDING_MODES.PUBLISHED) {
    if (!db || typeof db.doc !== 'function') throw new Error('db غير متوفر');
    const ref = db.doc('tenants', tenantId, 'branding', mode);
    const snap = await ref.get();
    if (!snap) return null;
    if (typeof snap.exists === 'function' && !snap.exists()) return null;
    if (typeof snap.data === 'function') return snap.data();
    return null;
}

// حفظ الهوية في المسار المقترح (published أو draft)
// options.replace: true يعني إنشاء/استبدال كامل، وخلافه merge
export async function saveBranding(db, tenantId, data, mode = BRANDING_MODES.PUBLISHED, options = {}) {
    if (!db || typeof db.doc !== 'function') throw new Error('db غير متوفر');
    const clean = sanitizeIdentity(data);
    const ref = db.doc('tenants', tenantId, 'branding', mode);
    if (options.replace) {
        await ref.set(clean);
    } else {
        await ref.set(clean, { merge: true });
    }
    return clean;
}

// قراءة مستند tenants/{tenantId} كحد أساس
export async function readTenantDoc(db, tenantId) {
    if (!db || typeof db.doc !== 'function') throw new Error('db غير متوفر');
    const ref = db.doc('tenants', tenantId);
    const snap = await ref.get();
    if (!snap) return null;
    if (typeof snap.exists === 'function' && !snap.exists()) return null;
    if (typeof snap.data === 'function') return snap.data();
    return null;
}

// الهوية النهائية للمطاعم: بيانات tenants/{tenantId} + branding/published
// (إن تعثر على branding نُتجاهل وتبقى بيانات المطاعم كما هي)
export async function getTenantIdentity(db, tenantId, mode = BRANDING_MODES.PUBLISHED) {
    const tenantData = await readTenantDoc(db, tenantId);
    let branding = null;
    try {
        branding = await readBranding(db, tenantId, mode);
    } catch (err) {
        branding = null;
    }
    return mergeTenantIdentity(tenantData, branding);
}
