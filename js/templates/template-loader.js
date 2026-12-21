// ============================================================
//  محمّل القوالب (Template Loader)
//  الأولوية لاختيار القالب:
//    1) tenantDesign.templateId (من branding/published) — إن وُجد في السجل
//    2) options.templateId — كـ fallback
//    3) القالب الافتراضي (legacy)
//  إذا كان tenantDesign.templateId موجوداً في السجل تُستخدمه؛
//  وإلا تُسجَّل تحذيراً في warnings ويتوقَّع الرجوع للـ fallback.
//  فشل getTenantDesign (يرمي) يُتجاهل بأمان → design الافتراضي،
//  مع تسجيل سبب الفشل في warnings (ok:true).
// ============================================================
import { mergeDesigns } from './template-resolver.js';
import { normalizeConfig } from './template-schema.js';
import { getTemplate, getDefaultDesign } from './template-registry.js';

export async function loadDesign(options = {}) {
    const warnings = [];

    // 1) استرجاع tenantDesign إن وُجد
    let tenantDesign = null;
    if (typeof options.getTenantDesign === 'function') {
        try {
            tenantDesign = await options.getTenantDesign(options.tenantId);
        } catch (err) {
            warnings.push(err && err.message ? err.message : String(err));
            tenantDesign = null;
        }
    }

    // 2) تحديد templateId: tenantDesign.templateId > options.templateId > 'legacy'
    let templateId = (options && options.templateId) ? options.templateId : 'legacy';
    if (tenantDesign && typeof tenantDesign === 'object' && typeof tenantDesign.templateId === 'string' && tenantDesign.templateId) {
        if (getTemplate(tenantDesign.templateId)) {
            templateId = tenantDesign.templateId;
        } else {
            warnings.push(`template غير مسجل: ${tenantDesign.templateId}`);
        }
    }

    // 3) التحقق من وجود templateId (عند عدم وجود tenantDesign.templateId)
    if (!getTemplate(templateId)) {
        // حالة خطأ في القالب نفسه → نُعيد النتيجة مع ok:false و fallback
        const fallback = getDefaultDesign();
        return {
            ok: false,
            design: fallback,
            templateId: fallback ? fallback.templateId : null,
            error: `template غير موجود: ${templateId}`
        };
    }

    // 4) حل التصميم: base من القالب ثم merge tenantDesign
    let design = getTemplate(templateId).design;
    if (tenantDesign && typeof tenantDesign === 'object') {
        // إذا لم يُستخدم tenantDesign.templateId (fallback)،
        // نحذف templateId من tenantDesign حتى لا يحوّل التصميم إلى template غير موجود
        if (tenantDesign.templateId !== templateId) {
            const td = { ...tenantDesign };
            delete td.templateId;
            tenantDesign = td;
        }
        design = mergeDesigns(design, tenantDesign);
    }
    design = normalizeConfig(design);

    const result = { ok: true, design, templateId: design.templateId };
    if (warnings.length) result.warnings = warnings;
    return result;
}

// اسم بديل واضح لو أردت استدعاءه من صفحة القوالب
export function loadTemplateDesign(options) {
    return loadDesign(options);
}
