// ============================================================
//  محرر تصميم المنيو (Branding Editor) — المرحلة 5A + 5B
//  ------------------------------------------------------------
//  - initialize(container, { tenantId, db, templateRegistry, defaults, preview?, userId? })
//      يبني واجهة المحرر داخل الحاوية.
//  - يقرأ tenants/{tenantId}/branding/published و branding/draft (إن وُجدا)
//      عبر db adapter متوافق مع branding-service.js:
//        db.doc('tenants', tenantId, 'branding', mode) -> { get(), set(data, opts) }
//        db.serverTimestamp?() اختياري
//  - «حفظ مسودة» يكتب في tenants/{tenantId}/branding/draft فقط (5A).
//  - «نشر» (5B) يتحقق عبر validateBrandingConfig ثم ينسخ الحالة الحالية إلى
//      tenants/{tenantId}/branding/published مع createdAt و by، ويكتب سجلاً في
//      tenants/{tenantId}/auditLogs (action: 'publish-design', before, after,
//      userId, timestamp).
//  - «معاينة» (5B) تُظهر/تحدّث لوحة المعاينة المباشرة بجانب المحرر (split view)
//      عبر controller من branding-preview.js؛ وكل تغيير يرسل التصميم فوراً.
//  - لا يستورد Firebase مباشرة (وحدة نقيّة تعمل في المتصفح وNode).
// ============================================================
import {
    DESIGN_DEFAULTS,
    THEME_KEYS,
    VISIBILITY_KEYS,
    LAYOUT_STYLE_KEYS,
    normalizeConfig,
    isPlainObject,
    isValidColor,
    validateBrandingConfig
} from '../templates/template-schema.js';

export const EDITOR_BRANDING_MODES = { DRAFT: 'draft', PUBLISHED: 'published' };
export const DRAFT_DOCUMENT_PATH = (tenantId) => `tenants/${tenantId}/branding/draft`;
export const PUBLISHED_DOCUMENT_PATH = (tenantId) => `tenants/${tenantId}/branding/published`;
export const AUDIT_LOGS_COLLECTION_PATH = (tenantId) => `tenants/${tenantId}/auditLogs`;
export const AUDIT_ACTIONS = { PUBLISH_DESIGN: 'publish-design' };

// الخطوط المسموحة في المحرر (select) — يمكن توسيعها لاحقاً عند تحميل خطوط إضافية
export const ALLOWED_FONT_FAMILIES = [
    'Cairo, sans-serif',
    'Tajawal, sans-serif',
    'Almarai, sans-serif',
    'Noto Kufi Arabic, sans-serif',
    'Changa, sans-serif',
    'system-ui, sans-serif'
];

export const FONT_LABELS = {
    'Cairo, sans-serif': 'Cairo (افتراضي)',
    'Tajawal, sans-serif': 'Tajawal',
    'Almarai, sans-serif': 'Almarai',
    'Noto Kufi Arabic, sans-serif': 'Noto Kufi Arabic',
    'Changa, sans-serif': 'Changa',
    'system-ui, sans-serif': 'خط النظام (System UI)'
};

export const ALLOWED_FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

// حدود أبعاد التخطيط (px) + قيود الظل — تُستخدم في التحقق الفوري والتنفيذ
export const DIMENSION_LIMITS = {
    'layout.header.height': { min: 120, max: 600, step: 1, unit: 'px', kind: 'number' },
    'layout.header.top': { min: 0, max: 240, step: 1, unit: 'px', kind: 'number' },
    'layout.products.maxWidth': { min: 320, max: 1200, step: 10, unit: 'px', kind: 'number' },
    'layout.productCard.radius': { min: 0, max: 60, step: 1, unit: 'px', kind: 'number' },
    'layout.productCard.shadow': { kind: 'shadow', maxLength: 120 },
    'layout.cart.bottom': { min: 0, max: 120, step: 1, unit: 'px', kind: 'number' },
    'layout.cart.radius': { min: 0, max: 60, step: 1, unit: 'px', kind: 'number' }
};

export const THEME_FIELDS = [
    { key: 'primary', label: 'اللون الأساسي (Primary)' },
    { key: 'secondary', label: 'اللون الثانوي (Secondary)' },
    { key: 'background', label: 'الخلفية (Background)' },
    { key: 'backgroundSoft', label: 'الخلفية الناعمة (Background Soft)' },
    { key: 'surface', label: 'السطح / البطاقات (Surface)' },
    { key: 'text', label: 'النص (Text)' },
    { key: 'muted', label: 'النص الخافت (Muted)' }
];

export const LAYOUT_ENUM_FIELDS = [
    {
        key: 'headerStyle', label: 'نمط الهيدر (headerStyle)',
        options: [
            { value: 'cover', label: 'cover — غلاف' },
            { value: 'compact', label: 'compact — مضغوط' },
            { value: 'hero', label: 'hero — هيرو كبير' }
        ]
    },
    {
        key: 'categoriesStyle', label: 'نمط الأقسام (categoriesStyle)',
        options: [
            { value: 'horizontal', label: 'horizontal — أفقي' },
            { value: 'vertical', label: 'vertical — عمودي' },
            { value: 'segmented', label: 'segmented — شرائح' }
        ]
    },
    {
        key: 'productsStyle', label: 'نمط المنتجات (productsStyle)',
        options: [
            { value: 'grid', label: 'grid — شبكة' },
            { value: 'list', label: 'list — قائمة' }
        ]
    },
    {
        key: 'productCardStyle', label: 'نمط بطاقة المنتج (productCardStyle)',
        options: [
            { value: 'image-top', label: 'image-top — صورة أعلى' },
            { value: 'image-side', label: 'image-side — صورة جانبية' },
            { value: 'image-full', label: 'image-full — صورة ممتدة' }
        ]
    },
    {
        key: 'cartStyle', label: 'نمط السلة (cartStyle)',
        options: [
            { value: 'bottom-bar', label: 'bottom-bar — شريط سفلي' },
            { value: 'floating', label: 'floating — سلة عائمة' }
        ]
    }
];

export const DIMENSION_FIELDS = [
    { path: 'layout.header.height', label: 'ارتفاع الهيدر (header.height)', kind: 'number' },
    { path: 'layout.header.top', label: 'إزاحة أعلى الهيدر (header.top)', kind: 'number' },
    { path: 'layout.products.maxWidth', label: 'أقصى عرض للمنتجات (products.maxWidth)', kind: 'number' },
    { path: 'layout.productCard.radius', label: 'استدارة بطاقة المنتج (productCard.radius)', kind: 'number' },
    { path: 'layout.productCard.shadow', label: 'ظل بطاقة المنتج (productCard.shadow)', kind: 'text' },
    { path: 'layout.cart.bottom', label: 'بُعد السلة عن الأسفل (cart.bottom)', kind: 'number' },
    { path: 'layout.cart.radius', label: 'استدارة السلة (cart.radius)', kind: 'number' }
];

export const VISIBILITY_FIELDS = [
    { key: 'showOffers', label: 'إظهار العروض (showOffers)' },
    { key: 'showSocialLinks', label: 'إظهار روابط التواصل الاجتماعي (showSocialLinks)' },
    { key: 'showRestaurantInfo', label: 'إظهار معلومات المطعم (showRestaurantInfo)' }
];

export const TEMPLATE_LABELS = {
    legacy: 'القالب الافتراضي (Legacy)',
    'coffee-house': 'Coffee House',
    luxury: 'Luxury',
    dessert: 'Dessert'
};

const FIELD_PATHS = (() => {
    const paths = ['templateId'];
    for (const key of THEME_KEYS) paths.push(`theme.${key}`);
    paths.push('typography.fontFamily', 'typography.headingWeight', 'typography.bodyWeight');
    for (const key of Object.keys(LAYOUT_STYLE_KEYS)) paths.push(`layout.${key}`);
    for (const path of Object.keys(DIMENSION_LIMITS)) paths.push(path);
    for (const key of VISIBILITY_KEYS) paths.push(`visibility.${key}`);
    return paths;
})();

// ---------- مساعدات عامة ----------
function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function deepClone(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
}

function getByPath(obj, path) {
    const parts = String(path).split('.');
    let cur = obj;
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
        cur = cur[part];
    }
    return cur;
}

function setByPath(obj, path, value) {
    const parts = String(path).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!isPlainObject(cur[part])) cur[part] = {};
        cur = cur[part];
    }
    cur[parts[parts.length - 1]] = value;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeNumberValue(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : value;
    if (typeof value === 'string' && value.trim() !== '') {
        const n = Number(value);
        return Number.isFinite(n) ? n : value;
    }
    return value;
}

export function canManageBranding(user) {
    return !!(user && user.role === 'owner' && user.active !== false);
}

export function isPermissionDeniedError(err) {
    if (!err) return false;
    if (err.code === 'permission-denied' || err.code === 'firestore/permission-denied') return true;
    const msg = typeof err === 'string' ? err : String(err.message || '');
    return /permission[-_ ]?denied|missing or insufficient permissions|insufficient permissions/i.test(msg);
}

// ---------- التحقق من الألوان ----------
export function isValidHexColor(value) {
    return isValidColor(typeof value === 'string' ? value.trim() : value);
}

export function normalizeHexColor(value) {
    if (typeof value !== 'string') return null;
    const v = value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(v)) {
        return '#' + v.slice(1).split('').map(c => c + c).join('').toLowerCase();
    }
    return null;
}

export function toSixDigitHex(value) {
    if (typeof value !== 'string') return '';
    const v = value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
    if (/^#[0-9a-fA-F]{3}$/.test(v)) {
        return '#' + v.slice(1).split('').map(c => c + c).join('');
    }
    return '';
}

// ---------- التحقق من الخطوط والأوزان ----------
export function isAllowedFontFamily(value) {
    return typeof value === 'string' && ALLOWED_FONT_FAMILIES.includes(value);
}

export function isValidFontWeight(value) {
    const n = Number(value);
    return Number.isInteger(n) && ALLOWED_FONT_WEIGHTS.includes(n);
}

// ---------- التحقق من enums التخطيط ----------
export function isValidLayoutEnum(key, value) {
    const allowed = LAYOUT_STYLE_KEYS[key];
    return Array.isArray(allowed) && allowed.includes(value);
}

// ---------- التحقق من الأبعاد والظل ----------
export function validateDimensionValue(path, rawValue) {
    const limits = DIMENSION_LIMITS[path];
    if (!limits) return { valid: false, error: 'حقل أبعاد غير معروف' };
    if (limits.kind === 'shadow') {
        if (typeof rawValue !== 'string') return { valid: false, error: 'قيمة الظل يجب أن تكون نصاً' };
        const val = rawValue.trim();
        if (!val) return { valid: false, error: 'قيمة الظل مطلوبة' };
        if (val.length > limits.maxLength) {
            return { valid: false, error: `قيمة الظل طويلة جداً (الحد ${limits.maxLength} حرفاً)` };
        }
        if (!/^[0-9a-zA-Z#.,%()\s-]+$/.test(val)) {
            return { valid: false, error: 'صيغة الظل تحتوي رموزاً غير مسموحة' };
        }
        return { valid: true, value: val };
    }
    const str = typeof rawValue === 'number' ? String(rawValue) : String(rawValue ?? '').trim();
    if (str === '') return { valid: false, error: 'القيمة مطلوبة' };
    const num = Number(str);
    if (!Number.isFinite(num)) return { valid: false, error: 'أدخل رقماً صحيحاً' };
    if (num < limits.min || num > limits.max) {
        return { valid: false, error: `القيمة يجب أن تكون بين ${limits.min} و ${limits.max}${limits.unit}` };
    }
    return { valid: true, value: num };
}

// ---------- التحقق من حقل واحد / الإعداد كاملاً ----------
function validateTemplateIdValue(value, templateRegistry) {
    if (typeof value !== 'string' || !value.trim()) return 'معرّف القالب مطلوب';
    if (templateRegistry) {
        const templates = listRegistryTemplates(templateRegistry);
        if (templates.length && !templates.some(t => t.id === value)) {
            return 'قالب غير مسجل في template-registry';
        }
    }
    return null;
}

export function validateFieldValue(path, value, options = {}) {
    if (path === 'templateId') {
        const error = validateTemplateIdValue(value, options.templateRegistry || null);
        return error ? { valid: false, error } : { valid: true };
    }
    if (path.startsWith('theme.')) {
        const key = path.slice('theme.'.length);
        if (!THEME_KEYS.includes(key)) return { valid: true };
        return isValidHexColor(value)
            ? { valid: true, value: String(value).trim() }
            : { valid: false, error: 'لون hex غير صالح (مثال: #b38f4f)' };
    }
    if (path === 'typography.fontFamily') {
        return isAllowedFontFamily(value)
            ? { valid: true, value }
            : { valid: false, error: 'اختر خطاً من القائمة المسموحة' };
    }
    if (path === 'typography.headingWeight' || path === 'typography.bodyWeight') {
        return isValidFontWeight(value)
            ? { valid: true, value: Number(value) }
            : { valid: false, error: 'الوزن يجب أن يكون من 100 إلى 900 (خطوة 100)' };
    }
    if (path.startsWith('layout.')) {
        const key = path.slice('layout.'.length);
        if (hasOwn(LAYOUT_STYLE_KEYS, key)) {
            if (!isValidLayoutEnum(key, value)) {
                return { valid: false, error: `قيمة غير مسموحة (المسموح: ${LAYOUT_STYLE_KEYS[key].join(' | ')})` };
            }
            return { valid: true, value };
        }
        if (hasOwn(DIMENSION_LIMITS, path)) {
            return validateDimensionValue(path, value);
        }
        return { valid: true };
    }
    if (path.startsWith('visibility.')) {
        const key = path.slice('visibility.'.length);
        if (!VISIBILITY_KEYS.includes(key)) return { valid: true };
        return typeof value === 'boolean'
            ? { valid: true, value }
            : { valid: false, error: 'قيمة منطقية (true/false) مطلوبة' };
    }
    return { valid: true };
}

// ---------- صلاحيات المدير (scope: 'manager') ----------
// المدير النشط قد يتعامل مع محرر التصميم بنفس مسار الأدمن لكن بقيود:
//  - اختيار القالب فقط إن كانت permissions.allowTemplateSelection === true
//  - مفاتيح الألوان فقط من permissions.allowedColorKeys (القيم الافتراضية: primary, secondary)
//  - الخطوط والتخطيط (enums + أبعاد) ومنظّمة الظهور غير قابلة للتعديل أصلاً
const DEFAULT_MANAGER_ALLOWED_COLOR_KEYS = ['primary', 'secondary'];

export function isFieldAllowedForScope(scope, permissions, path) {
    if (scope !== 'manager') return true;
    if (path === 'templateId') return permissions.allowTemplateSelection !== false;
    if (path.startsWith('theme.')) {
        if (!Array.isArray(permissions.allowedColorKeys)) {
            return DEFAULT_MANAGER_ALLOWED_COLOR_KEYS.includes(path.slice('theme.'.length));
        }
        return permissions.allowedColorKeys.includes(path.slice('theme.'.length));
    }
    if (path.startsWith('typography.') || path.startsWith('layout.')) return false;
    if (path.startsWith('visibility.')) return permissions.allowVisibilityToggle !== false;
    return true;
}

export function validateEditorConfig(config, options = {}) {
    const errors = {};
    if (!isPlainObject(config)) {
        return { valid: false, errors: { _config: 'الإعداد غير موجود' } };
    }
    for (const path of FIELD_PATHS) {
        if (options.scope === 'manager' && !isFieldAllowedForScope(options.scope, options.permissions || {}, path)) continue;
        const result = validateFieldValue(path, getByPath(config, path), options);
        if (!result.valid) errors[path] = result.error;
    }
    return { valid: Object.keys(errors).length === 0, errors };
}

// ---------- القالب والسجل (templateRegistry) ----------
export function listRegistryTemplates(templateRegistry) {
    if (!templateRegistry) return [];
    if (typeof templateRegistry.listTemplates === 'function') {
        try { return templateRegistry.listTemplates() || []; } catch (_) { return []; }
    }
    if (Array.isArray(templateRegistry)) return templateRegistry;
    if (typeof templateRegistry === 'object') {
        const out = [];
        for (const [id, raw] of Object.entries(templateRegistry)) {
            if (!raw || typeof raw !== 'object') continue;
            if (raw.id && (raw.design || raw.config)) out.push(raw);
            else if (raw.design || raw.config || raw.theme) out.push({ id, design: raw.design || raw.config || raw });
        }
        return out;
    }
    return [];
}

export function getRegistryTemplate(templateRegistry, templateId) {
    if (!templateRegistry || !templateId) return null;
    if (typeof templateRegistry.getTemplate === 'function') {
        try { return templateRegistry.getTemplate(templateId) || null; } catch (_) { return null; }
    }
    return listRegistryTemplates(templateRegistry).find(t => t.id === templateId) || null;
}

export function getRegistryDefaultTemplateId(templateRegistry) {
    if (templateRegistry && typeof templateRegistry.getDefaultTemplateId === 'function') {
        try {
            const id = templateRegistry.getDefaultTemplateId();
            if (id && getRegistryTemplate(templateRegistry, id)) return id;
        } catch (_) { /* ignore */ }
    }
    const templates = listRegistryTemplates(templateRegistry);
    if (templates.some(t => t.id === 'legacy')) return 'legacy';
    return templates.length ? templates[0].id : 'legacy';
}

export function normalizeLoadedConfig(config, defaults = DESIGN_DEFAULTS) {
    const defs = isPlainObject(defaults) ? defaults : DESIGN_DEFAULTS;
    const normalized = normalizeConfig(config);
    const defFont = isAllowedFontFamily(defs.typography?.fontFamily)
        ? defs.typography.fontFamily : ALLOWED_FONT_FAMILIES[0];
    const defHeading = isValidFontWeight(defs.typography?.headingWeight)
        ? Number(defs.typography.headingWeight) : 900;
    const defBody = isValidFontWeight(defs.typography?.bodyWeight)
        ? Number(defs.typography.bodyWeight) : 400;
    const font = isAllowedFontFamily(normalized.typography?.fontFamily)
        ? normalized.typography.fontFamily : defFont;
    const heading = isValidFontWeight(normalized.typography?.headingWeight)
        ? Number(normalized.typography.headingWeight) : defHeading;
    const body = isValidFontWeight(normalized.typography?.bodyWeight)
        ? Number(normalized.typography.bodyWeight) : defBody;
    normalized.typography = { fontFamily: font, headingWeight: heading, bodyWeight: body };
    return normalized;
}

export function getTemplateDesign(templateRegistry, templateId, defaults = DESIGN_DEFAULTS) {
    const tpl = getRegistryTemplate(templateRegistry, templateId);
    if (!tpl) return null;
    const designSource = (isPlainObject(tpl.design) ? tpl.design : (isPlainObject(tpl.config) ? tpl.config : tpl));
    const merged = normalizeLoadedConfig(designSource, defaults);
    merged.templateId = tpl.id || templateId;
    const ver = Number(designSource.templateVersion ?? tpl.version);
    merged.templateVersion = Number.isInteger(ver) && ver >= 1 ? ver : 1;
    return merged;
}

export function getDefaultTemplateDesign(templateRegistry, defaults = DESIGN_DEFAULTS) {
    const defId = getRegistryDefaultTemplateId(templateRegistry);
    return getTemplateDesign(templateRegistry, defId, defaults)
        || normalizeLoadedConfig({ ...(isPlainObject(defaults) ? defaults : DESIGN_DEFAULTS), templateId: defId }, defaults);
}

export function resetConfigToTemplate(templateId, templateRegistry = null, defaults = DESIGN_DEFAULTS) {
    let design = getTemplateDesign(templateRegistry, templateId, defaults);
    if (!design) design = getDefaultTemplateDesign(templateRegistry, defaults);
    return deepClone(design);
}

export function hasDesignData(doc) {
    if (!isPlainObject(doc)) return false;
    return ['theme', 'typography', 'layout', 'visibility'].some(k => isPlainObject(doc[k]))
        || (typeof doc.templateId === 'string' && doc.templateId.trim() !== '');
}

function pickDesignKeys(doc) {
    if (!isPlainObject(doc)) return null;
    const out = {};
    for (const key of ['templateId', 'templateVersion', 'theme', 'typography', 'layout', 'visibility']) {
        if (hasOwn(doc, key) && doc[key] !== undefined) out[key] = doc[key];
    }
    return out;
}

export function mergeDesignLayers(base, override) {
    if (!isPlainObject(base)) return normalizeConfig(override || {});
    if (!isPlainObject(override)) return normalizeConfig(base);
    const out = deepClone(base);
    if (typeof override.templateId === 'string' && override.templateId) out.templateId = override.templateId;
    if (override.templateVersion !== undefined) {
        const v = Number(override.templateVersion);
        if (Number.isInteger(v) && v >= 1) out.templateVersion = v;
    }
    for (const section of ['theme', 'typography', 'visibility']) {
        if (isPlainObject(override[section])) {
            out[section] = { ...(isPlainObject(out[section]) ? out[section] : {}), ...override[section] };
        }
    }
    if (isPlainObject(override.layout)) {
        const layout = isPlainObject(out.layout) ? out.layout : {};
        for (const [key, val] of Object.entries(override.layout)) {
            if (isPlainObject(val) && isPlainObject(layout[key])) {
                layout[key] = { ...layout[key], ...val };
            } else if (val !== undefined) {
                layout[key] = val;
            }
        }
        out.layout = layout;
    }
    return normalizeConfig(out);
}

export function resolveEditorSource({ published = null, draft = null } = {}) {
    if (hasDesignData(draft)) return 'draft';
    if (hasDesignData(published)) return 'published';
    return 'template';
}

// دمج طبقات القالب: registry (أساس) ← published ← draft (إن وُجدا)
export function resolveInitialConfig({
    published = null,
    draft = null,
    templateRegistry = null,
    defaults = DESIGN_DEFAULTS
} = {}) {
    const draftHas = hasDesignData(draft);
    const publishedHas = hasDesignData(published);
    const overrideDoc = draftHas ? draft : (publishedHas ? published : null);
    let templateId = '';
    if (overrideDoc && typeof overrideDoc.templateId === 'string' && overrideDoc.templateId.trim()) {
        templateId = overrideDoc.templateId.trim();
    }
    if (!templateId) templateId = getRegistryDefaultTemplateId(templateRegistry);
    let baseDesign = getTemplateDesign(templateRegistry, templateId, defaults);
    if (!baseDesign) {
        templateId = getRegistryDefaultTemplateId(templateRegistry);
        baseDesign = getTemplateDesign(templateRegistry, templateId, defaults)
            || normalizeLoadedConfig({ ...(isPlainObject(defaults) ? defaults : DESIGN_DEFAULTS), templateId }, defaults);
    }
    let merged = normalizeLoadedConfig(baseDesign, defaults);
    const canMergePublished = publishedHas && (
        !draftHas
        || (published && draft && published.templateId && draft.templateId && published.templateId === draft.templateId)
    );
    if (canMergePublished) {
        merged = mergeDesignLayers(merged, pickDesignKeys(published));
    }
    if (draftHas) {
        merged = mergeDesignLayers(merged, pickDesignKeys(draft));
    }
    merged = normalizeLoadedConfig(merged, defaults);
    merged.templateId = templateId;
    const versionSource = overrideDoc && overrideDoc.templateVersion;
    if (versionSource !== undefined) {
        const v = Number(versionSource);
        if (Number.isInteger(v) && v >= 1) merged.templateVersion = v;
    }
    if (!Number.isInteger(Number(merged.templateVersion)) || Number(merged.templateVersion) < 1) {
        merged.templateVersion = 1;
    } else {
        merged.templateVersion = Number(merged.templateVersion);
    }
    return merged;
}

// ---------- بناء حمولة حفظ المسودة ----------
export function canonicalConfigKey(config) {
    const c = isPlainObject(config) ? config : {};
    const theme = {};
    for (const key of THEME_KEYS) theme[key] = String(c.theme?.[key] ?? '').trim().toLowerCase();
    const typography = {
        fontFamily: String(c.typography?.fontFamily ?? '').trim(),
        headingWeight: normalizeNumberValue(c.typography?.headingWeight),
        bodyWeight: normalizeNumberValue(c.typography?.bodyWeight)
    };
    const layout = {};
    for (const key of Object.keys(LAYOUT_STYLE_KEYS)) layout[key] = c.layout?.[key] ?? '';
    layout.header = {
        height: normalizeNumberValue(c.layout?.header?.height),
        top: normalizeNumberValue(c.layout?.header?.top)
    };
    layout.categories = {
        stickyTop: normalizeNumberValue(c.layout?.categories?.stickyTop ?? DESIGN_DEFAULTS.layout.categories.stickyTop)
    };
    layout.products = { maxWidth: normalizeNumberValue(c.layout?.products?.maxWidth) };
    layout.productCard = {
        radius: normalizeNumberValue(c.layout?.productCard?.radius),
        shadow: String(c.layout?.productCard?.shadow ?? '').trim()
    };
    layout.cart = {
        bottom: normalizeNumberValue(c.layout?.cart?.bottom),
        radius: normalizeNumberValue(c.layout?.cart?.radius)
    };
    const visibility = {};
    for (const key of VISIBILITY_KEYS) visibility[key] = c.visibility?.[key] === true;
    return JSON.stringify({
        templateId: String(c.templateId || '').trim(),
        templateVersion: Number(c.templateVersion) || 1,
        theme,
        typography,
        layout,
        visibility
    });
}

export function buildDesignFields(config) {
    const c = isPlainObject(config) ? config : {};
    const theme = {};
    for (const key of THEME_KEYS) theme[key] = String(c.theme?.[key] ?? '').trim();
    const headingWeight = Number(c.typography?.headingWeight);
    const bodyWeight = Number(c.typography?.bodyWeight);
    const typography = {
        fontFamily: String(c.typography?.fontFamily ?? '').trim(),
        headingWeight: Number.isFinite(headingWeight) ? headingWeight : 400,
        bodyWeight: Number.isFinite(bodyWeight) ? bodyWeight : 400
    };
    const layout = {};
    for (const key of Object.keys(LAYOUT_STYLE_KEYS)) layout[key] = c.layout?.[key];
    const num = (value, fallback) => {
        const n = Number(value);
        return Number.isFinite(n) ? n : fallback;
    };
    layout.header = {
        height: num(c.layout?.header?.height, DESIGN_DEFAULTS.layout.header.height),
        top: num(c.layout?.header?.top, DESIGN_DEFAULTS.layout.header.top)
    };
    layout.categories = {
        stickyTop: num(c.layout?.categories?.stickyTop, DESIGN_DEFAULTS.layout.categories.stickyTop)
    };
    layout.products = {
        maxWidth: num(c.layout?.products?.maxWidth, DESIGN_DEFAULTS.layout.products.maxWidth)
    };
    layout.productCard = {
        radius: num(c.layout?.productCard?.radius, DESIGN_DEFAULTS.layout.productCard.radius),
        shadow: String(c.layout?.productCard?.shadow ?? '').trim()
    };
    layout.cart = {
        bottom: num(c.layout?.cart?.bottom, DESIGN_DEFAULTS.layout.cart.bottom),
        radius: num(c.layout?.cart?.radius, DESIGN_DEFAULTS.layout.cart.radius)
    };
    const visibility = {};
    for (const key of VISIBILITY_KEYS) visibility[key] = c.visibility?.[key] === true;
    const version = Number(c.templateVersion);
    return {
        templateId: String(c.templateId || '').trim(),
        templateVersion: Number.isInteger(version) && version >= 1 ? version : 1,
        theme,
        typography,
        layout,
        visibility
    };
}

export function buildDraftPayload(config, options = {}) {
    return {
        ...buildDesignFields(config),
        updatedAt: options.updatedAt !== undefined ? options.updatedAt : new Date().toISOString()
    };
}

// حمولة النشر إلى branding/published: نسخة كاملة من الحالة الحالية + createdAt/by
export function buildPublishedPayload(config, options = {}) {
    const payload = buildDesignFields(config);
    return {
        ...payload,
        createdAt: options.createdAt !== undefined ? options.createdAt : new Date().toISOString(),
        by: options.by !== undefined ? options.by : null
    };
}

// ---------- قراءة/كتابة Firestore عبر adapter ----------
export async function readBrandingDoc(db, tenantId, mode = EDITOR_BRANDING_MODES.PUBLISHED) {
    if (!tenantId) return { data: null, error: null, denied: false, status: 'missing' };
    if (!db || typeof db.doc !== 'function') {
        return { data: null, error: new Error('db adapter غير متوفر'), denied: false, status: 'unavailable' };
    }
    try {
        const ref = db.doc('tenants', tenantId, 'branding', mode);
        if (!ref || typeof ref.get !== 'function') {
            return { data: null, error: new Error('db adapter لا يدعم القراءة'), denied: false, status: 'unavailable' };
        }
        const snap = await ref.get();
        if (!snap) return { data: null, error: null, denied: false, status: 'missing' };
        const exists = typeof snap.exists === 'function' ? snap.exists() : true;
        if (!exists) return { data: null, error: null, denied: false, status: 'missing' };
        const data = typeof snap.data === 'function' ? snap.data() : null;
        if (!data || typeof data !== 'object') {
            return { data: null, error: null, denied: false, status: 'missing' };
        }
        return { data, error: null, denied: false, status: 'found' };
    } catch (err) {
        const denied = isPermissionDeniedError(err);
        return {
            data: null,
            error: err,
            denied,
            status: denied ? 'permission-denied' : 'error'
        };
    }
}

// تحميل published + draft معاً — لا يرمي أبداً (يتعامل مع permission-denied بهدوء)
export async function loadBrandingDocs(db, tenantId) {
    const [publishedRes, draftRes] = await Promise.all([
        readBrandingDoc(db, tenantId, EDITOR_BRANDING_MODES.PUBLISHED),
        readBrandingDoc(db, tenantId, EDITOR_BRANDING_MODES.DRAFT)
    ]);
    return {
        published: publishedRes.data,
        draft: draftRes.data,
        publishedRes,
        draftRes
    };
}

// نشر التصميم: تحقق نهائي عبر validateBrandingConfig، كتابة branding/published
// (merge للحفاظ على أي حقول هوية أخرى)، ثم كتابة سجل تعديل في auditLogs.
export async function publishDesign(db, tenantId, config, options = {}) {
    if (typeof tenantId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(tenantId)) {
        throw new Error('tenantId غير صالح');
    }
    // حارس الصلاحية على مستوى الوظيفة (دفاع في العمق؛ القواعد هي الضامن النهائي):
    // النشر متاح لمالك المنصة فقط، ويجب أن يحمل معرّف مستخدم (userId) صحيحاً.
    const canPublishUser = (u) => {
        if (!u || typeof u !== 'object') return true;
        return canManageBranding(u) || (u.role === 'manager' && u.active !== false);
    };
    if (options.role !== undefined && options.role !== 'owner') {
        // role=manager يتطلب توكيداً عبر user (مدير نشط)
        const u = hasOwn(options, 'user') ? options.user : null;
        if (!u || u.role !== 'manager' || u.active === false) {
            const err = new Error('نشر التصميم متاح لمالك المنصة فقط');
            err.code = 'forbidden';
            throw err;
        }
    }
    if (options.user !== undefined && !canPublishUser(options.user)) {
        const err = new Error('نشر التصميم متاح لمالك المنصة فقط');
        err.code = 'forbidden';
        throw err;
    }
    const rawUserId = options.userId;
    if (
        typeof rawUserId !== 'string' ||
        !rawUserId.trim() ||
        rawUserId.trim().length > 200 ||
        /[\u0000-\u001f]/.test(rawUserId)
    ) {
        const err = new Error('userId غير صالح: نشر التصميم يتطلب معرّف مستخدم صحيحاً');
        err.code = 'invalid-user-id';
        throw err;
    }
    const userId = rawUserId.trim();
    const validation = validateBrandingConfig(config);
    if (!validation.valid) {
        const err = new Error('بيانات التصميم غير صالحة — لا يمكن النشر');
        err.code = 'validation-failed';
        err.errors = validation.errors;
        throw err;
    }
    if (!db || typeof db.doc !== 'function') throw new Error('db adapter غير متوفر');
    const by = typeof options.by === 'string' && options.by.trim() ? options.by.trim() : userId;
    const createdAt = options.createdAt !== undefined
        ? options.createdAt
        : (typeof db.serverTimestamp === 'function' ? db.serverTimestamp() : new Date().toISOString());
    const timestamp = options.timestamp !== undefined
        ? options.timestamp
        : (typeof db.serverTimestamp === 'function' ? db.serverTimestamp() : createdAt);

    // قراءة القيمة المنشورة الحالية لتسجيل before في سجل التعديلات (فشل القراءة لا يمنع النشر)
    let before = null;
    try {
        const beforeRes = await readBrandingDoc(db, tenantId, EDITOR_BRANDING_MODES.PUBLISHED);
        before = beforeRes && beforeRes.data ? beforeRes.data : null;
    } catch (_) {
        before = null;
    }

    const payload = buildPublishedPayload(config, { createdAt, by });
    const publishedRef = db.doc('tenants', tenantId, 'branding', EDITOR_BRANDING_MODES.PUBLISHED);
    if (!publishedRef || typeof publishedRef.set !== 'function') throw new Error('db adapter لا يدعم الكتابة');
    await publishedRef.set(payload, { merge: true });

    const auditId = options.auditId
        || `publish-design-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const auditPayload = {
        action: AUDIT_ACTIONS.PUBLISH_DESIGN,
        before,
        after: payload,
        userId,
        timestamp
    };
    try {
        const auditRef = db.doc('tenants', tenantId, 'auditLogs', auditId);
        if (!auditRef || typeof auditRef.set !== 'function') {
            throw new Error('db adapter لا يدعم كتابة سجل التعديلات');
        }
        await auditRef.set(auditPayload);
    } catch (auditErr) {
        if (auditErr && typeof auditErr === 'object') {
            auditErr.publishedWritten = true;
            auditErr.auditFailed = true;
        }
        throw auditErr;
    }
    return { published: payload, audit: auditPayload, auditId };
}

// حفظ المسودة: الكتابة الوحيدة المسموحة في 5A هي tenants/{tenantId}/branding/draft
export async function saveDraft(db, tenantId, config, options = {}) {
    if (typeof tenantId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(tenantId)) {
        throw new Error('tenantId غير صالح');
    }
    const validation = validateEditorConfig(config);
    if (!validation.valid) {
        const err = new Error('بيانات التصميم غير صالحة — لا يمكن حفظ المسودة');
        err.code = 'validation-failed';
        err.errors = validation.errors;
        throw err;
    }
    if (!db || typeof db.doc !== 'function') throw new Error('db adapter غير متوفر');
    let updatedAt = options.updatedAt;
    if (updatedAt === undefined) {
        if (typeof options.serverTimestamp === 'function') updatedAt = options.serverTimestamp();
        else if (typeof db.serverTimestamp === 'function') updatedAt = db.serverTimestamp();
        else updatedAt = new Date().toISOString();
    }
    const payload = buildDraftPayload(config, { updatedAt });
    const ref = db.doc('tenants', tenantId, 'branding', EDITOR_BRANDING_MODES.DRAFT);
    if (!ref || typeof ref.set !== 'function') throw new Error('db adapter لا يدعم الكتابة');
    await ref.set(payload, { merge: true });
    return payload;
}

// ---------- نموذج المحرر (بدون DOM — قابل للاختبار في Node) ----------
export function createEditorModel(options = {}) {
    const templateRegistry = options.templateRegistry || null;
    const defaults = isPlainObject(options.defaults) ? options.defaults : DESIGN_DEFAULTS;
    const scope = options.scope || 'owner';
    const permissions = (options && isPlainObject(options.permissions)) ? options.permissions : {};
    let source = options.initialSource || resolveEditorSource({ published: options.published, draft: options.draft });
    let config = options.initialConfig
        ? normalizeLoadedConfig(options.initialConfig, defaults)
        : resolveInitialConfig({
            published: options.published || null,
            draft: options.draft || null,
            templateRegistry,
            defaults
        });
    let baselineKey = canonicalConfigKey(config);
    const subscribers = new Set();

    function snapshot() {
        const validation = validateEditorConfig(config, { templateRegistry, scope, permissions });
        return {
            config: deepClone(config),
            source,
            dirty: canonicalConfigKey(config) !== baselineKey,
            errors: validation.errors,
            valid: validation.valid
        };
    }

    function emit() {
        const snap = snapshot();
        for (const fn of subscribers) {
            try { fn(snap); } catch (_) { /* ignore listener errors */ }
        }
    }

    function setField(path, value) {
        if (!isFieldAllowedForScope(scope, permissions, path)) return false;
        if (path === 'templateId') return setTemplate(value);
        const numericPaths = new Set(Object.keys(DIMENSION_LIMITS).filter(p => DIMENSION_LIMITS[p].kind === 'number'));
        let nextValue = value;
        if (path === 'typography.headingWeight' || path === 'typography.bodyWeight') {
            nextValue = normalizeNumberValue(value);
        } else if (numericPaths.has(path)) {
            nextValue = normalizeNumberValue(value);
        } else if (path.startsWith('visibility.')) {
            nextValue = value === true;
        } else if (typeof value === 'string') {
            nextValue = value;
        }
        setByPath(config, path, nextValue);
        emit();
        return snapshot();
    }

    function setTemplate(templateId) {
        if (scope === 'manager' && permissions.allowTemplateSelection === false) return false;
        const design = getTemplateDesign(templateRegistry, templateId, defaults);
        if (!design) return false;
        config = design;
        emit();
        return true;
    }

    function resetDefaults() {
        config = resetConfigToTemplate(config.templateId, templateRegistry, defaults);
        emit();
        return deepClone(config);
    }

    function markSaved(newSource = 'draft') {
        baselineKey = canonicalConfigKey(config);
        source = newSource;
        emit();
    }

    async function persistDraft(db, tenantId) {
        const validation = validateEditorConfig(config, { templateRegistry, scope, permissions });
        if (!validation.valid) {
            const err = new Error('بيانات التصميم غير صالحة — لا يمكن حفظ المسودة');
            err.code = 'validation-failed';
            err.errors = validation.errors;
            throw err;
        }
        const payload = await saveDraft(db, tenantId, config, {
            serverTimestamp: typeof db?.serverTimestamp === 'function' ? () => db.serverTimestamp() : undefined
        });
        markSaved('draft');
        return payload;
    }

    return {
        getConfig: () => deepClone(config),
        getSource: () => source,
        isDirty: () => canonicalConfigKey(config) !== baselineKey,
        getState: snapshot,
        setField,
        setTemplate,
        resetDefaults,
        validate: () => validateEditorConfig(config, { templateRegistry, scope, permissions }),
        buildPayload: (meta) => buildDraftPayload(config, meta),
        saveDraft: persistDraft,
        markSaved,
        subscribe(fn) {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
        }
    };
}

// ---------- بناء واجهة المحرر (DOM) ----------
function themeFieldHtml(config, field) {
    const path = `theme.${field.key}`;
    const value = String(config.theme?.[field.key] ?? '');
    const pickerValue = toSixDigitHex(value) || '#000000';
    return `
        <div class="be-field be-field-color" data-be-field-wrap="${escapeHtml(path)}">
            <label>${escapeHtml(field.label)}</label>
            <div class="be-color-row">
                <input type="color" data-be-color-picker="${escapeHtml(path)}" value="${escapeHtml(pickerValue)}" aria-label="${escapeHtml(field.label)}">
                <input type="text" data-be-field="${escapeHtml(path)}" dir="ltr" maxlength="7" value="${escapeHtml(value)}" placeholder="#b38f4f" spellcheck="false">
            </div>
            <div class="be-error" data-be-error="${escapeHtml(path)}"></div>
        </div>`;
}

function selectOptionsHtml(options, selected) {
    return options.map(opt => {
        const value = typeof opt === 'string' ? opt : opt.value;
        const label = typeof opt === 'string' ? opt : opt.label;
        return `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
}

function dimensionFieldHtml(config, field) {
    const limits = DIMENSION_LIMITS[field.path];
    const raw = getByPath(config, field.path);
    const value = raw === undefined || raw === null ? '' : String(raw);
    const errorAttr = escapeHtml(field.path);
    if (field.kind === 'text' || limits.kind === 'shadow') {
        return `
            <div class="be-field be-field-wide" data-be-field-wrap="${errorAttr}">
                <label>${escapeHtml(field.label)}</label>
                <input type="text" data-be-field="${errorAttr}" dir="ltr" maxlength="${limits.maxLength}" value="${escapeHtml(value)}" spellcheck="false" placeholder="0 10px 25px rgba(0,0,0,0.05)">
                <div class="be-hint">نص CSS قصير (حتى ${limits.maxLength} حرفاً) — بدون ; أو { } أو وسوم.</div>
                <div class="be-error" data-be-error="${errorAttr}"></div>
            </div>`;
    }
    return `
        <div class="be-field" data-be-field-wrap="${errorAttr}">
            <label>${escapeHtml(field.label)}</label>
            <div class="be-unit-row">
                <input type="number" data-be-field="${errorAttr}" data-be-numeric="true" min="${limits.min}" max="${limits.max}" step="${limits.step}" value="${escapeHtml(value)}">
                <span class="be-unit">${escapeHtml(limits.unit)}</span>
            </div>
            <div class="be-hint">النطاق المسموح: ${limits.min}–${limits.max}${limits.unit}</div>
            <div class="be-error" data-be-error="${errorAttr}"></div>
        </div>`;
}

function buildEditorFormHtml(config, templateRegistry, options = {}) {
    const scope = options.scope || 'owner';
    const permissions = (options && isPlainObject(options.permissions)) ? options.permissions : {};
    const templates = listRegistryTemplates(templateRegistry);
    const templateOptions = templates.map(t => {
        const label = TEMPLATE_LABELS[t.id] || (t.design && t.design.name) || t.id;
        return { value: t.id, label: `${label} (${t.id})` };
    });
    if (!templateOptions.some(o => o.value === config.templateId)) {
        templateOptions.push({ value: config.templateId, label: `${TEMPLATE_LABELS[config.templateId] || config.templateId} (${config.templateId})` });
    }
    const fontOptions = ALLOWED_FONT_FAMILIES.map(f => ({ value: f, label: FONT_LABELS[f] || f }));
    const weightOptions = ALLOWED_FONT_WEIGHTS.map(w => ({ value: String(w), label: `${w}` }));
    const headingWeight = String(config.typography?.headingWeight ?? 900);
    const bodyWeight = String(config.typography?.bodyWeight ?? 400);
    const typography = config.typography || {};
    const layout = config.layout || {};
    const visibility = config.visibility || {};

    let templateGroup = `
        <div class="be-group">
            <div class="be-group-head">
                <h4><i class="fa-solid fa-layer-group"></i> اختيار القالب</h4>
                <span class="hint">القيم تُقرأ من branding/published ثم draft (إن وُجد)، وإلا من القالب المختار</span>
            </div>
            <div class="be-grid">
                <div class="be-field" data-be-field-wrap="templateId">
                    <label>القالب (templateId)</label>
                    <select data-be-field="templateId">${selectOptionsHtml(templateOptions, config.templateId)}</select>
                    <div class="be-hint">تغيير القالب يعيد تعبئة كل القيم من القالب المختار (غير محفوظ حتى تضغط «حفظ مسودة»).</div>
                    <div class="be-error" data-be-error="templateId"></div>
                </div>
                <div class="be-field">
                    <label>إصدار القالب (templateVersion)</label>
                    <div class="be-readonly" data-be-template-version>v${escapeHtml(config.templateVersion ?? 1)}</div>
                    <div class="be-hint">يُحفظ مع المسودة كحقل templateVersion.</div>
                </div>
            </div>
        </div>`;
    if (permissions.allowTemplateSelection === false) {
        templateGroup = '';
    }

    let allowedThemeFields = THEME_FIELDS;
    if (scope === 'manager') {
        const keys = Array.isArray(permissions.allowedColorKeys)
            ? permissions.allowedColorKeys
            : DEFAULT_MANAGER_ALLOWED_COLOR_KEYS;
        allowedThemeFields = THEME_FIELDS.filter(f => keys.includes(f.key));
    }
    const themeGroup = `
        <div class="be-group">
            <div class="be-group-head">
                <h4><i class="fa-solid fa-palette"></i> الألوان (Theme)</h4>
                <span class="hint">${scope === 'manager' ? 'مفاتيح الألوان المسموحة فقط' : '7 ألوان hex — يمكنك اختيار اللون أو كتابة القيمة مثل #b38f4f'}</span>
            </div>
            <div class="be-grid be-grid-colors">
                ${allowedThemeFields.map(f => themeFieldHtml(config, f)).join('')}
            </div>
        </div>`;

    const typographyGroup = `
        <div class="be-group">
            <div class="be-group-head">
                <h4><i class="fa-solid fa-font"></i> الخطوط (Typography)</h4>
                <span class="hint">خطوط مسموحة وأوزان من 100 إلى 900</span>
            </div>
            <div class="be-grid">
                <div class="be-field" data-be-field-wrap="typography.fontFamily">
                    <label>العائلة الخطية (fontFamily)</label>
                    <select data-be-field="typography.fontFamily">${selectOptionsHtml(fontOptions, typography.fontFamily)}</select>
                    <div class="be-error" data-be-error="typography.fontFamily"></div>
                </div>
                <div class="be-field" data-be-field-wrap="typography.headingWeight">
                    <label>وزن العناوين (headingWeight)</label>
                    <select data-be-field="typography.headingWeight" data-be-numeric="true">${selectOptionsHtml(weightOptions, headingWeight)}</select>
                    <div class="be-error" data-be-error="typography.headingWeight"></div>
                </div>
                <div class="be-field" data-be-field-wrap="typography.bodyWeight">
                    <label>وزن النصوص (bodyWeight)</label>
                    <select data-be-field="typography.bodyWeight" data-be-numeric="true">${selectOptionsHtml(weightOptions, bodyWeight)}</select>
                    <div class="be-error" data-be-error="typography.bodyWeight"></div>
                </div>
            </div>
        </div>`;

    const layoutEnumGroup = `
        <div class="be-group">
            <div class="be-group-head">
                <h4><i class="fa-solid fa-table-cells-large"></i> تخطيط الصفحة (Layout enums)</h4>
                <span class="hint">قيم مسموحة فقط (whitelist) — أي قيمة خارجها تُرفض</span>
            </div>
            <div class="be-grid">
                ${LAYOUT_ENUM_FIELDS.map(field => {
                    const path = `layout.${field.key}`;
                    return `
                    <div class="be-field" data-be-field-wrap="${escapeHtml(path)}">
                        <label>${escapeHtml(field.label)}</label>
                        <select data-be-field="${escapeHtml(path)}">${selectOptionsHtml(field.options, layout[field.key])}</select>
                        <div class="be-error" data-be-error="${escapeHtml(path)}"></div>
                    </div>`;
                }).join('')}
            </div>
        </div>`;

    const dimensionGroup = `
        <div class="be-group">
            <div class="be-group-head">
                <h4><i class="fa-solid fa-ruler-combined"></i> أبعاد التخطيط (Layout dimensions)</h4>
                <span class="hint">قيم px ضمن نطاقات محددة + ظل بطاقة المنتج</span>
            </div>
            <div class="be-grid">
                ${DIMENSION_FIELDS.map(field => dimensionFieldHtml(config, field)).join('')}
            </div>
        </div>`;

    const visibilityGroup = `
        <div class="be-group">
            <div class="be-group-head">
                <h4><i class="fa-solid fa-eye"></i> الظهور (Visibility)</h4>
                <span class="hint">تبديل ظهور العناصر في صفحة المنيو</span>
            </div>
            <div class="be-grid">
                ${VISIBILITY_FIELDS.map(field => {
                    const path = `visibility.${field.key}`;
                    const checked = visibility[field.key] === true;
                    return `
                    <div class="be-field" data-be-field-wrap="${escapeHtml(path)}">
                        <label class="be-toggle-row">
                            <input type="checkbox" data-be-field="${escapeHtml(path)}" ${checked ? 'checked' : ''}>
                            <span>${escapeHtml(field.label)}</span>
                        </label>
                        <div class="be-error" data-be-error="${escapeHtml(path)}"></div>
                    </div>`;
                }).join('')}
            </div>
        </div>`;

    let returnValue = templateGroup + themeGroup;
    if (scope !== 'manager') returnValue += typographyGroup;
    if (scope !== 'manager') returnValue += layoutEnumGroup + dimensionGroup;
    if (permissions.allowVisibilityToggle !== false) returnValue += visibilityGroup;
    return returnValue;
}

function shellHtml(tenantId) {
    return `
        <div class="be-shell" data-be-shell>
            <div class="be-head">
                <div class="be-title-wrap">
                    <div class="be-title"><i class="fa-solid fa-wand-magic-sparkles"></i> محرر تصميم المنيو</div>
                    <span class="be-dirty" data-be-dirty hidden>غير محفوظ</span>
                    <span class="be-source" data-be-source>جاري التحميل...</span>
                </div>
                <div class="be-toolbar">
                    <button type="button" class="btn btn-sm btn-ghost" data-be-action="reset">
                        <i class="fa-solid fa-rotate-left"></i> إعادة الإعدادات الافتراضية
                    </button>
                    <button type="button" class="btn btn-sm btn-gold" data-be-action="save">
                        <i class="fa-solid fa-floppy-disk"></i> حفظ مسودة
                    </button>
                    <button type="button" class="btn btn-sm btn-dark" data-be-action="publish" title="نشر التصميم الحالي إلى branding/published">
                        <i class="fa-solid fa-cloud-arrow-up"></i> نشر
                    </button>
                    <button type="button" class="btn btn-sm btn-ghost" data-be-action="preview" title="إظهار المعاينة المباشرة بجانب المحرر">
                        <i class="fa-solid fa-eye"></i> معاينة
                    </button>
                </div>
            </div>
            <div class="be-status" data-be-status hidden></div>
            <div class="be-loading" data-be-loading><div class="loading-line">جاري تحميل بيانات التصميم...</div></div>
            <form class="be-form" data-be-form hidden novalidate></form>
            <div class="hint be-foot-hint">
                «حفظ مسودة» يكتب إلى <b dir="ltr">tenants/${escapeHtml(tenantId)}/branding/draft</b> فقط.
                «نشر» يكتب التصميم إلى <b dir="ltr">tenants/${escapeHtml(tenantId)}/branding/published</b>
                مع سجل تعديل في <b dir="ltr">tenants/${escapeHtml(tenantId)}/auditLogs</b>.
                «معاينة» تعرض التصميم مباشرة عبر <b dir="ltr">r/index.html?tenant=${escapeHtml(tenantId)}&amp;preview=1</b>.
            </div>
        </div>`;
}

/**
 * تهيئة محرر التصميم داخل container.
 * options: { tenantId, db, templateRegistry, defaults, published?, draft?, toast?, onSaved?,
 *            preview?, userId?, by?, user?, role?, onPublished? }
 * user/role (اختياري) حارس واجهة: يُسمح فقط لمالك المنصة (role: owner و active !== false).
 * يعيد controller فوراً مع خاصية ready (Promise) بعد اكتمال التحميل والرسم.
 */
export function initialize(container, options = {}) {
    if (!container) {
        return { ready: Promise.resolve(null), destroy() {}, isDirty: () => false, getConfig: () => null, accessDenied: false };
    }
    const tenantId = String(options.tenantId || '').trim();
    // حارس صلاحية الواجهة (دفاع في العمق).
    //  - الوضع الافتراضي (owner): مسموح لمالك المنصة فقط.
    //  - الوضع manager (scope: 'manager'): مسموح للمدير النشط (role: 'manager', active !== false).
    const deniedAccess = (() => {
        if (options.scope === 'manager') {
            const u = hasOwn(options, 'user') ? options.user : null;
            return !(u && typeof u === 'object' && u.role === 'manager' && u.active !== false);
        }
        if (options.role !== undefined && options.role !== 'owner') return true;
        if (hasOwn(options, 'user') && !canManageBranding(options.user)) return true;
        return false;
    })();
    if (deniedAccess) {
        container.innerHTML = `
            <div class="be-shell" data-be-shell>
                <div class="be-head">
                    <div class="be-title-wrap"><div class="be-title"><i class="fa-solid fa-lock"></i> محرر تصميم المنيو</div></div>
                </div>
                <div class="be-status be-status-error" data-be-status role="alert">محرر تصميم المنيو متاح لمالك المنصة فقط.</div>
            </div>`;
        let deniedDestroyed = false;
        return {
            tenantId,
            ready: Promise.resolve(null),
            accessDenied: true,
            destroy() {
                if (deniedDestroyed) return;
                deniedDestroyed = true;
                container.innerHTML = '';
            },
            isDirty: () => false,
            getConfig: () => null,
            getSource: () => null,
            getModel: () => null,
            validate: () => ({ valid: false, errors: {} }),
            resetDefaults: () => null,
            saveDraft: async () => null,
            publish: async () => null,
            showPreview: () => false,
            syncPreview: () => false,
            isPublishing: () => false,
            reload: async () => null
        };
    }

    const templateRegistry = options.templateRegistry || null;
    const defaults = isPlainObject(options.defaults) ? options.defaults : DESIGN_DEFAULTS;
    const db = options.db || null;
    const editorScope = options.scope || 'owner';
    const editorPermissions = (options && isPlainObject(options.permissions)) ? options.permissions : {};
    const notify = (msg, type = 'success') => {
        if (typeof options.toast === 'function') options.toast(msg, type);
    };

    let destroyed = false;
    let model = null;
    let saving = false;
    let publishing = false;
    let sourceLabel = '';
    let unsubscribeModel = null;
    let readyResolve = null;
    const ready = new Promise((resolve) => { readyResolve = resolve; });

    container.innerHTML = shellHtml(tenantId);
    const formEl = container.querySelector('[data-be-form]');
    const loadingEl = container.querySelector('[data-be-loading]');

    function q(selector) {
        return typeof container.querySelector === 'function' ? container.querySelector(selector) : null;
    }

    function qField(path) {
        return q(`[data-be-field="${path}"]`);
    }

    function showStatus(message, type = 'info') {
        const el = q('[data-be-status]');
        if (!el) return;
        if (!message) {
            el.hidden = true;
            el.textContent = '';
            el.className = 'be-status';
            return;
        }
        el.hidden = false;
        el.textContent = message;
        el.className = `be-status be-status-${type}`;
    }

    function setFieldError(path, error) {
        const errEl = q(`[data-be-error="${path}"]`);
        if (errEl) errEl.textContent = error || '';
        const wrap = q(`[data-be-field-wrap="${path}"]`);
        if (wrap && wrap.classList) wrap.classList.toggle('invalid', !!error);
    }

    function applyFieldErrors(errors = {}) {
        for (const path of FIELD_PATHS) setFieldError(path, errors[path] || '');
    }

    function syncAllFieldsFromConfig() {
        if (!model) return;
        const config = model.getConfig();
        const templateSelect = qField('templateId');
        if (templateSelect) templateSelect.value = config.templateId;
        for (const field of THEME_FIELDS) {
            const path = `theme.${field.key}`;
            const value = String(config.theme?.[field.key] ?? '');
            const textEl = qField(path);
            if (textEl) textEl.value = value;
            const picker = q(`[data-be-color-picker="${path}"]`);
            if (picker) picker.value = toSixDigitHex(value) || '#000000';
        }
        const fontEl = qField('typography.fontFamily');
        if (fontEl) fontEl.value = config.typography?.fontFamily ?? '';
        const hwEl = qField('typography.headingWeight');
        if (hwEl) hwEl.value = String(config.typography?.headingWeight ?? '');
        const bwEl = qField('typography.bodyWeight');
        if (bwEl) bwEl.value = String(config.typography?.bodyWeight ?? '');
        for (const field of LAYOUT_ENUM_FIELDS) {
            const path = `layout.${field.key}`;
            const el = qField(path);
            if (el) el.value = config.layout?.[field.key] ?? '';
        }
        for (const field of DIMENSION_FIELDS) {
            const el = qField(field.path);
            const raw = getByPath(config, field.path);
            if (el) el.value = raw === undefined || raw === null ? '' : String(raw);
        }
        for (const field of VISIBILITY_FIELDS) {
            const path = `visibility.${field.key}`;
            const el = qField(path);
            if (el) el.checked = config.visibility?.[field.key] === true;
        }
        const versionEl = q('[data-be-template-version]');
        if (versionEl) versionEl.textContent = `v${config.templateVersion ?? 1}`;
    }

    function refreshMeta() {
        if (!model) return;
        const dirtyEl = q('[data-be-dirty]');
        if (dirtyEl) dirtyEl.hidden = !model.isDirty();
        const sourceEl = q('[data-be-source]');
        if (sourceEl) sourceEl.textContent = sourceLabel;
    }

    function validateSingleField(path) {
        if (!model) return;
        const validation = validateEditorConfig(model.getConfig(), { templateRegistry });
        setFieldError(path, validation.errors[path] || '');
    }

    function validateAllAndShow() {
        if (!model) return { valid: true, errors: {} };
        const validation = model.validate();
        applyFieldErrors(validation.errors);
        return validation;
    }

    function focusFirstInvalid(errors) {
        const firstPath = FIELD_PATHS.find(p => errors && errors[p]);
        if (!firstPath) return;
        const el = qField(firstPath);
        if (el && typeof el.focus === 'function') {
            try { el.focus(); } catch (_) { /* ignore */ }
        }
    }

    function applyTemplateSelection(templateId) {
        if (!model) return;
        if (!isFieldAllowedForScope(editorScope, editorPermissions, 'templateId')) {
            showStatus('اختيار القالب غير مسموح لهذا النمط.', 'error');
            return;
        }
        const ok = model.setTemplate(templateId);
        if (!ok) {
            const select = qField('templateId');
            if (select) select.value = model.getConfig().templateId;
            showStatus('القالب المختار غير مسجل في template-registry.', 'error');
            return;
        }
        syncAllFieldsFromConfig();
        validateAllAndShow();
        refreshMeta();
        const name = TEMPLATE_LABELS[templateId] || templateId;
        showStatus(`تم تحميل القيم من القالب «${name}» — لم تُحفظ بعد.`, 'info');
    }

    function resetToTemplateDefaults() {
        if (!model) return;
        model.resetDefaults();
        syncAllFieldsFromConfig();
        validateAllAndShow();
        refreshMeta();
        showStatus('تمت إعادة القيم الافتراضية من القالب المختار — لم تُحفظ بعد.', 'info');
    }

    function setSavingState(isSaving) {
        saving = !!isSaving;
        const btn = q('[data-be-action="save"]');
        if (!btn) return;
        btn.disabled = saving;
        btn.innerHTML = saving
            ? '<i class="fa-solid fa-spinner fa-spin"></i> جاري الحفظ...'
            : '<i class="fa-solid fa-floppy-disk"></i> حفظ مسودة';
    }

    function setPublishState(isPublishing) {
        publishing = !!isPublishing;
        const btn = q('[data-be-action="publish"]');
        if (!btn) return;
        btn.disabled = publishing;
        btn.innerHTML = publishing
            ? '<i class="fa-solid fa-spinner fa-spin"></i> جاري النشر...'
            : '<i class="fa-solid fa-cloud-arrow-up"></i> نشر';
    }

    function getPreview() {
        const preview = options.preview;
        if (!preview) return null;
        return typeof preview === 'object' || typeof preview === 'function' ? preview : null;
    }

    function pushPreview(config) {
        if (destroyed) return;
        const preview = getPreview();
        if (!preview || typeof preview.sendDesign !== 'function') return;
        const design = config && typeof config === 'object' ? config : (model ? model.getConfig() : null);
        if (!design) return;
        try { preview.sendDesign(design); } catch (_) { /* ignore preview errors */ }
    }

    function handlePreviewShow() {
        const preview = getPreview();
        if (!preview) {
            showStatus('المعاينة المباشرة غير مهيأة — افتح تبويب تصميم المنيو من صفحة المطعم.', 'info');
            return false;
        }
        try {
            if (typeof preview.setVisible === 'function') preview.setVisible(true);
            else if (typeof preview.show === 'function') preview.show();
        } catch (_) { /* ignore */ }
        if (model) {
            if (typeof preview.sendDesign === 'function') {
                try { preview.sendDesign(model.getConfig()); } catch (_) { /* ignore */ }
            }
            showStatus('تم تحديث المعاينة المباشرة بالتصميم الحالي.', 'info');
        }
        return true;
    }

    function saveErrorMessage(err) {
        if (err && err.code === 'validation-failed') return 'لا يمكن حفظ المسودة: توجد حقول غير صالحة.';
        if (isPermissionDeniedError(err)) {
            return `تعذر حفظ المسودة: قواعد Firestore لا تسمح بالكتابة إلى tenants/${tenantId}/branding/draft حالياً (permission-denied).`;
        }
        return 'تعذر حفظ المسودة: ' + (err && err.message ? err.message : 'خطأ غير معروف');
    }

    function publishErrorMessage(err) {
        if (err && err.code === 'validation-failed') {
            const detail = Array.isArray(err.errors) && err.errors.length ? ` (${err.errors[0]})` : '';
            return 'لا يمكن نشر التصميم: بيانات التصميم غير صالحة' + detail + '.';
        }
        if (err && err.code === 'forbidden') {
            return 'لا يمكن نشر التصميم: النشر متاح لمالك المنصة فقط.';
        }
        if (err && err.code === 'invalid-user-id') {
            return 'لا يمكن نشر التصميم: معرّف المستخدم (userId) مفقود أو غير صالح.';
        }
        if (err && err.auditFailed) {
            if (isPermissionDeniedError(err)) {
                return `تم نشر التصميم إلى ${PUBLISHED_DOCUMENT_PATH(tenantId)}، لكن تعذر تسجيل سجل التعديلات في ${AUDIT_LOGS_COLLECTION_PATH(tenantId)} (permission-denied).`;
            }
            return `تم نشر التصميم، لكن تعذر كتابة سجل التعديلات: ${err.message || 'خطأ غير معروف'}`;
        }
        if (isPermissionDeniedError(err)) {
            return `تعذر النشر: قواعد Firestore لا تسمح بالكتابة إلى ${PUBLISHED_DOCUMENT_PATH(tenantId)} و${AUDIT_LOGS_COLLECTION_PATH(tenantId)} حالياً (permission-denied).`;
        }
        return 'تعذر نشر التصميم: ' + (err && err.message ? err.message : 'خطأ غير معروف');
    }

    async function handlePublish() {
        if (!model || publishing || saving) return null;
        const validation = validateAllAndShow();
        if (!validation.valid) {
            showStatus('لا يمكن النشر: تحقق من الحقول غير الصالحة أدناه.', 'error');
            notify('تحقق من الحقول غير الصالحة قبل النشر', 'error');
            focusFirstInvalid(validation.errors);
            return null;
        }
        setPublishState(true);
        try {
            const publishOptions = {
                userId: options.userId !== undefined
                    ? options.userId
                    : (options.by !== undefined ? options.by : '')
            };
            if (hasOwn(options, 'user')) publishOptions.user = options.user;
            if (hasOwn(options, 'role')) publishOptions.role = options.role;
            else if (hasOwn(options, 'user') && options.user && typeof options.user === 'object') {
                publishOptions.role = options.user.role;
            }
            const result = await publishDesign(db, tenantId, model.getConfig(), publishOptions);
            model.markSaved('published');
            sourceLabel = sourceTextFor('published');
            refreshMeta();
            validateAllAndShow();
            showStatus(
                `تم نشر التصميم بنجاح في ${PUBLISHED_DOCUMENT_PATH(tenantId)} وتسجيل التعديل في ${AUDIT_LOGS_COLLECTION_PATH(tenantId)}.`,
                'success'
            );
            notify('تم نشر تصميم المنيو بنجاح');
            if (typeof options.onPublished === 'function') {
                try { options.onPublished(result); } catch (_) { /* ignore */ }
            }
            return result;
        } catch (err) {
            if (err && err.publishedWritten) {
                model.markSaved('published');
                sourceLabel = sourceTextFor('published');
                refreshMeta();
            }
            const msg = publishErrorMessage(err);
            showStatus(msg, 'error');
            notify(msg, 'error');
            return null;
        } finally {
            setPublishState(false);
        }
    }

    async function handleSave() {
        if (!model || saving) return null;
        const validation = validateAllAndShow();
        if (!validation.valid) {
            showStatus('لا يمكن حفظ المسودة: تحقق من الحقول غير الصالحة أدناه.', 'error');
            notify('تحقق من الحقول غير الصالحة قبل الحفظ', 'error');
            focusFirstInvalid(validation.errors);
            return null;
        }
        setSavingState(true);
        try {
            const payload = await model.saveDraft(db, tenantId);
            sourceLabel = `المصدر: مسودة محفوظة (${DRAFT_DOCUMENT_PATH(tenantId)})`;
            refreshMeta();
            showStatus(`تم حفظ المسودة بنجاح في ${DRAFT_DOCUMENT_PATH(tenantId)}`, 'success');
            notify('تم حفظ مسودة تصميم المنيو بنجاح');
            if (typeof options.onSaved === 'function') {
                try { options.onSaved(payload); } catch (_) { /* ignore */ }
            }
            return payload;
        } catch (err) {
            const msg = saveErrorMessage(err);
            showStatus(msg, 'error');
            notify(msg, 'error');
            return null;
        } finally {
            setSavingState(false);
        }
    }

    function sourceTextFor(source) {
        if (source === 'draft') return `المصدر: مسودة محفوظة (${DRAFT_DOCUMENT_PATH(tenantId)})`;
        if (source === 'published') return `المصدر: الهوية المنشورة (tenants/${tenantId}/branding/published)`;
        return 'المصدر: القالب المختار من السجل (template-registry)';
    }

    function onContainerClick(e) {
        if (destroyed || !e || !e.target) return;
        const target = e.target;
        const btn = typeof target.closest === 'function' ? target.closest('[data-be-action]') : null;
        if (!btn || (typeof container.contains === 'function' && !container.contains(btn))) return;
        const action = btn.dataset ? btn.dataset.beAction : btn.getAttribute('data-be-action');
        if (action === 'reset') {
            e.preventDefault();
            resetToTemplateDefaults();
        } else if (action === 'save') {
            e.preventDefault();
            handleSave();
        } else if (action === 'publish') {
            e.preventDefault();
            handlePublish();
        } else if (action === 'preview') {
            e.preventDefault();
            handlePreviewShow();
        }
    }

    function handleFieldUpdate(target, eventType) {
        if (destroyed || !model || !target) return;
        const dataset = target.dataset || {};
        // color picker
        if (dataset.beColorPicker) {
            const path = dataset.beColorPicker;
            if (!isFieldAllowedForScope(editorScope, editorPermissions, path)) return;
            model.setField(path, target.value);
            const textEl = qField(path);
            if (textEl) textEl.value = target.value;
            validateSingleField(path);
            refreshMeta();
            return;
        }
        const path = dataset.beField;
        if (!path) return;
        if (!isFieldAllowedForScope(editorScope, editorPermissions, path)) return;
        const tag = String(target.tagName || '').toLowerCase;
        if (path === 'templateId') {
            if (eventType === 'change') applyTemplateSelection(target.value);
            return;
        }
        if (eventType === 'input') {
            // select/checkbox handled on change only (لتفادي التكرار)
            if (tag === 'select' || target.type === 'checkbox') return;
        } else if (eventType === 'change') {
            if (tag !== 'select' && target.type !== 'checkbox') {
                // text/number/color text تكفيها input؛ لا نكرر
                return;
            }
        }
        let value;
        if (target.type === 'checkbox') value = target.checked === true;
        else if (dataset.beNumeric === 'true' || dataset.beNumeric === true) {
            value = target.value === '' ? '' : Number(target.value);
        } else {
            value = target.value;
        }
        model.setField(path, value);
        if (path.startsWith('theme.') && isValidHexColor(String(value))) {
            const picker = q(`[data-be-color-picker="${path}"]`);
            if (picker) picker.value = toSixDigitHex(value) || '#000000';
        }
        validateSingleField(path);
        refreshMeta();
    }

    function onContainerInput(e) {
        if (!e || !e.target) return;
        handleFieldUpdate(e.target, 'input');
    }

    function onContainerChange(e) {
        if (!e || !e.target) return;
        handleFieldUpdate(e.target, 'change');
    }

    function onContainerSubmit(e) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
    }

    const onBeforeUnload = (e) => {
        if (destroyed || !model || !model.isDirty()) return;
        if (e) {
            e.preventDefault();
            e.returnValue = '';
        }
        return '';
    };

    container.addEventListener('click', onContainerClick);
    container.addEventListener('input', onContainerInput);
    container.addEventListener('change', onContainerChange);
    container.addEventListener('submit', onContainerSubmit);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('beforeunload', onBeforeUnload);
    }

    async function loadAndRender() {
        let published = null;
        let draft = null;
        let readNotice = '';
        const hasPreloaded = hasOwn(options, 'published') || hasOwn(options, 'draft');
        if (hasPreloaded) {
            published = isPlainObject(options.published) ? options.published : null;
            draft = isPlainObject(options.draft) ? options.draft : null;
        } else if (!tenantId) {
            readNotice = 'معرّف المطعم (tenantId) مفقود — لا يمكن تحميل الهوية.';
        } else {
            const loaded = await loadBrandingDocs(db, tenantId);
            published = loaded.published;
            draft = loaded.draft;
            if (destroyed) return null;
            const denied = loaded.publishedRes?.status === 'permission-denied'
                || loaded.draftRes?.status === 'permission-denied';
            const hadData = !!(published || draft);
            if (denied && !hadData) {
                readNotice = `قراءة الهوية من Firestore غير متاحة حالياً (permission-denied) — تُعرض قيم القالب المختار، ولن تنجح كتابة المسودة حتى تُنشر قواعد Firestore.`;
            } else if (denied && hadData) {
                readNotice = 'بعض قراءات الهوية من Firestore غير متاحة (permission-denied) — تُعرض البيانات المتاحة.';
            } else if (!hadData) {
                readNotice = 'لا توجد هوية محفوظة بعد لهذا المطعم — تُعرض قيم القالب المختار.';
            }
        }

        if (destroyed) return null;
        if (unsubscribeModel) {
            try { unsubscribeModel(); } catch (_) { /* ignore */ }
            unsubscribeModel = null;
        }
        model = createEditorModel({ templateRegistry, defaults, published, draft, scope: options.scope, permissions: options.permissions });
        sourceLabel = sourceTextFor(model.getSource());
        if (typeof model.subscribe === 'function') {
            unsubscribeModel = model.subscribe((snap) => {
                if (destroyed) return;
                pushPreview(snap && snap.config ? snap.config : null);
            });
        }

        if (formEl) {
            formEl.innerHTML = buildEditorFormHtml(model.getConfig(), templateRegistry, { scope: options.scope, permissions: options.permissions });
            formEl.hidden = false;
        }
        if (loadingEl) loadingEl.hidden = true;
        syncAllFieldsFromConfig();
        validateAllAndShow();
        refreshMeta();
        showStatus(readNotice, 'info');
        pushPreview(model.getConfig());
        return model.getConfig();
    }

    const controller = {
        tenantId,
        accessDenied: false,
        ready,
        destroy() {
            if (destroyed) return;
            destroyed = true;
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('beforeunload', onBeforeUnload);
            }
            if (unsubscribeModel) {
                try { unsubscribeModel(); } catch (_) { /* ignore */ }
                unsubscribeModel = null;
            }
            if (typeof container.removeEventListener === 'function') {
                container.removeEventListener('click', onContainerClick);
                container.removeEventListener('input', onContainerInput);
                container.removeEventListener('change', onContainerChange);
                container.removeEventListener('submit', onContainerSubmit);
            }
            container.innerHTML = '';
            model = null;
        },
        isDirty: () => !!(model && model.isDirty()),
        getConfig: () => (model ? model.getConfig() : null),
        getSource: () => (model ? model.getSource() : null),
        getModel: () => model,
        validate: () => (model ? model.validate() : { valid: false, errors: {} }),
        resetDefaults: () => {
            resetToTemplateDefaults();
            return model ? model.getConfig() : null;
        },
        saveDraft: () => handleSave(),
        publish: () => handlePublish(),
        showPreview: () => handlePreviewShow(),
        syncPreview: () => { pushPreview(); return true; },
        isPublishing: () => publishing,
        reload: async () => {
            if (destroyed) return null;
            const config = await loadAndRender();
            if (!destroyed && readyResolve) {
                readyResolve(controller);
                readyResolve = null;
            }
            return config;
        }
    };

    loadAndRender()
        .catch((err) => {
            if (!destroyed) {
                const msg = isPermissionDeniedError(err)
                    ? 'قراءة الهوية من Firestore غير متاحة حالياً (permission-denied) — تُعرض قيم القالب.'
                    : 'تعذر تحميل بيانات التصميم: ' + (err && err.message ? err.message : 'خطأ غير معروف');
                showStatus(msg, 'error');
            }
        })
        .finally(() => {
            if (readyResolve) {
                readyResolve(controller);
                readyResolve = null;
            }
        });

    return controller;
}
