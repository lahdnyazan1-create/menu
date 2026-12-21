// ============================================================
//  سجل القوالب (Template Registry)
//  يحتوي على تسجيل القوالب وتعريف القالب الافتراضي
//  legacy-compatible مطابق لتصميم r/index.html الحالي.
// ============================================================
import {
    isPlainObject,
    isValidNonEmptyString,
    normalizeConfig,
    DESIGN_DEFAULTS
} from './template-schema.js';
import coffeeHouseTemplate from './coffee-house.js';
import luxuryTemplate from './luxury.js';
import dessertTemplate from './dessert.js';

const templates = new Map();

// تسجيل قالب جديد: { id, design | config }
export function registerTemplate(template) {
    if (!isPlainObject(template) || !isValidNonEmptyString(template.id)) {
        throw new Error('template.id مطلوب (نص غير فارغ)');
    }
    const designSource = template.design || template.config || {};
    const design = normalizeConfig(designSource);
    const record = { id: template.id, version: design.templateVersion, design };
    templates.set(record.id, record);
    return record;
}

export function getTemplate(id) {
    return templates.get(id) || null;
}

export function hasTemplate(id) {
    return templates.has(id);
}

export function listTemplates() {
    return Array.from(templates.values());
}

export function getDefaultTemplateId() {
    return 'legacy';
}

// القالب الافتراضي legacy-compatible
export function createDefaultTemplate() {
    return registerTemplate({ id: 'legacy', design: DESIGN_DEFAULTS });
}

export function getDefaultDesign() {
    const template = templates.get('legacy');
    return template ? template.design : null;
}

// تسجيل القالب الافتراضي تلقائياً
createDefaultTemplate();

// تسجيل القوالب النظمة (Coffee House, Luxury, Dessert)
registerTemplate({ id: coffeeHouseTemplate.templateId, design: coffeeHouseTemplate });
registerTemplate({ id: luxuryTemplate.templateId, design: luxuryTemplate });
registerTemplate({ id: dessertTemplate.templateId, design: dessertTemplate });
