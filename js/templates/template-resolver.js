// ============================================================
//  محرك التصميم (Template Resolver)
//  يدمج ثلاث طبقات:
//    1) إعدادات القالب الأساسية (من السجل)
//    2) تخصيص المطعم (tenantDesign) — له الأولوية
//    3) قيم افتراضية آمنة (normalizeConfig في النهاية)
//  منع فقدان تخصيص المطعم عند تحديث القالب:
//  mergeDesigns(base, override) يجعل override يطغى على base
//  للحقول المعرّفة، بينما تبقى بقية قيم القالب.
// ============================================================
import { getTemplate, getDefaultDesign } from './template-registry.js';
import { normalizeConfig, isPlainObject } from './template-schema.js';

// دمج قالب مع تخصيص مطعم؛ التخصيص يكسر القيم القالب
export function mergeDesigns(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) {
        return normalizeConfig(override || base || {});
    }
    const out = { ...base };
    for (const key of Object.keys(override)) {
        if (isPlainObject(override[key]) && isPlainObject(base[key])) {
            out[key] = mergeDesigns(base[key], override[key]);
        } else if (override[key] !== undefined) {
            out[key] = override[key];
        }
    }
    return out;
}

// حل بسيط بدون تخصيص مطاعم (خيار tenantDesign)
export function resolveDesign(options = {}) {
    let design;
    if (options.templateId) {
        const template = getTemplate(options.templateId);
        if (!template) throw new Error(`template غير موجود: ${options.templateId}`);
        design = template.design;
    } else {
        design = getDefaultDesign();
    }
    if (isPlainObject(options.tenantDesign)) {
        design = mergeDesigns(design, options.tenantDesign);
    }
    return normalizeConfig(design);
}

// حل مع تخصيص مطعم عبر دالة getTenantDesign(tenantId)
// الخيار getTenantDesign يجب أن يرجع تصميم المطعم أو null/undefined.
export async function resolveDesignForTenant({ templateId, tenantId, getTenantDesign } = {}) {
    let design;
    if (templateId) {
        const template = getTemplate(templateId);
        if (!template) throw new Error(`template غير موجود: ${templateId}`);
        design = template.design;
    } else {
        design = getDefaultDesign();
    }
    if (typeof getTenantDesign === 'function') {
        const tenantDesign = await getTenantDesign(tenantId);
        if (isPlainObject(tenantDesign)) {
            design = mergeDesigns(design, tenantDesign);
        }
    }
    return normalizeConfig(design);
}
