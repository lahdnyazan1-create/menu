// ============================================================
//  مخطط التحقق من إعدادات التصميم (Design/Brand Schema)
//  طبقة صلبة لا تعتمد على Firebase ولا DOM.
//  تغطي: templateId, templateVersion,
//  theme (primary, secondary, background, surface, text, muted),
//  typography (fontFamily, headingWeight, bodyWeight),
//  layout (header, categories, products, productCard, cart)
//  و visibility (showOffers, showSocialLinks, showRestaurantInfo).
// ============================================================

export const LAYOUT_SECTIONS = ['header', 'categories', 'products', 'productCard', 'cart'];
export const THEME_KEYS = ['primary', 'secondary', 'background', 'surface', 'text', 'muted', 'backgroundSoft'];
export const VISIBILITY_KEYS = ['showOffers', 'showSocialLinks', 'showRestaurantInfo'];

// حقول enum للتخطيط: تتحكم بشكل كل جزء من الصفحة.
// القيم المسموحة (whitelist) — أي قيمة أخرى تُرفض ويُستخدم الافتراضي.
export const LAYOUT_STYLE_KEYS = {
    headerStyle: ['cover', 'compact', 'hero'],
    categoriesStyle: ['horizontal', 'vertical', 'segmented'],
    productsStyle: ['grid', 'list'],
    productCardStyle: ['image-top', 'image-side', 'image-full'],
    cartStyle: ['bottom-bar', 'floating']
};

// القيم الافتراضية الآمنة — مطابقة التصميم الحالي في r/index.html
// (تُستخرج من متغيرات :root وثوابت التصميم في r/index.html)
export const DESIGN_DEFAULTS = {
    templateId: 'legacy',
    templateVersion: 1,
    theme: {
        primary: '#b38f4f',
        secondary: '#8c6d31',
        background: '#f5f6fa',
        surface: '#ffffff',
        text: '#1e272e',
        muted: '#8a8e9b',
        backgroundSoft: '#fcfcfc'
    },
    typography: {
        fontFamily: 'Cairo, sans-serif',
        headingWeight: 900,
        bodyWeight: 400
    },
    layout: {
        // أنماط التخطيط (enum) — الافتراضي مطابق لشكل legacy الحالي
        headerStyle: 'cover',
        categoriesStyle: 'horizontal',
        productsStyle: 'grid',
        productCardStyle: 'image-top',
        cartStyle: 'bottom-bar',
        // الحقول العددية القديمة للأبعاد الدقيقة
        header: { height: 290, top: 0 },
        categories: { stickyTop: 62 },
        products: { maxWidth: 600 },
        productCard: { radius: 22, shadow: '0 10px 25px rgba(0,0,0,0.05)' },
        cart: { bottom: 20, radius: 20 }
    },
    visibility: {
        showOffers: true,
        showSocialLinks: true,
        showRestaurantInfo: true
    }
};

// قيم الداكن الافتراضية (تباينات html[data-theme="dark"])
export const DARK_THEME_DEFAULTS = {
    primary: '#d4a961',
    secondary: '#d4a961',
    background: '#15181e',
    surface: '#1c2128',
    text: '#e8eaed',
    muted: '#b5b8c4'
};

// ---------- مساعدات ----------
export function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidColor(value) {
    return typeof value === 'string' && /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/.test(value);
}

export function isValidNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

export function isValidPositiveInt(value) {
    return Number.isInteger(value) && value >= 1;
}

export function isValidBoolean(value) {
    return typeof value === 'boolean';
}

export function isValidLayoutStyle(key, value) {
    const allowed = LAYOUT_STYLE_KEYS[key];
    return Array.isArray(allowed) && allowed.includes(value);
}

// ---------- دوال التحقق ----------
function validateTheme(theme, errors) {
    if (!isPlainObject(theme)) { errors.push('theme يجب أن يكون كائناً'); return; }
    for (const key of THEME_KEYS) {
        if (!(key in theme)) { errors.push(`theme.${key} مطلوب`); continue; }
        if (!isValidColor(theme[key])) {
            errors.push(`theme.${key} يجب أن يكون لوناً صالحاً (hex مثل #b38f4f)`);
        }
    }
}

function validateTypography(typography, errors) {
    if (!isPlainObject(typography)) { errors.push('typography يجب أن يكون كائناً'); return; }
    if (!isValidNonEmptyString(typography.fontFamily)) errors.push('typography.fontFamily مطلوب (نص غير فارغ)');
    if (!isValidPositiveInt(typography.headingWeight)) errors.push('typography.headingWeight مطلوب (عدد صحيح >= 1)');
    if (!isValidPositiveInt(typography.bodyWeight)) errors.push('typography.bodyWeight مطلوب (عدد صحيح >= 1)');
}

function validateLayout(layout, errors) {
    if (!isPlainObject(layout)) { errors.push('layout يجب أن يكون كائناً'); return; }
    for (const [key, allowed] of Object.entries(LAYOUT_STYLE_KEYS)) {
        if (!(key in layout)) { errors.push(`layout.${key} مطلوب`); continue; }
        if (!isValidLayoutStyle(key, layout[key])) {
            errors.push(`layout.${key} يجب أن يكون أحد: ${allowed.join(' | ')}`);
        }
    }
    for (const section of LAYOUT_SECTIONS) {
        if (!(section in layout)) { errors.push(`layout.${section} مطلوب`); continue; }
        if (!isPlainObject(layout[section])) errors.push(`layout.${section} يجب أن يكون كائناً`);
    }
}

function validateVisibility(visibility, errors) {
    if (!isPlainObject(visibility)) { errors.push('visibility يجب أن يكون كائناً'); return; }
    for (const key of VISIBILITY_KEYS) {
        if (!(key in visibility)) { errors.push(`visibility.${key} مطلوب`); continue; }
        if (!isValidBoolean(visibility[key])) errors.push(`visibility.${key} يجب أن يكون boolean`);
    }
}

// التحقق من الإعداد كاملاً؛ أي حقل مطلوب مفقود أو خاطئ يُسجَّل في errors
export function validateBrandingConfig(config) {
    const errors = [];
    if (!isPlainObject(config)) {
        errors.push('الإعداد يجب أن يكون كائناً');
        return { valid: false, errors };
    }
    if (!isValidNonEmptyString(config.templateId)) errors.push('templateId مطلوب (نص غير فارغ)');
    if (!isValidPositiveInt(config.templateVersion)) errors.push('templateVersion مطلوب (عدد صحيح >= 1)');
    if (!isPlainObject(config.theme)) errors.push('theme مطلوب كائن');
    else validateTheme(config.theme, errors);
    if (!isPlainObject(config.typography)) errors.push('typography مطلوب كائن');
    else validateTypography(config.typography, errors);
    if (!isPlainObject(config.layout)) errors.push('layout مطلوب كائن');
    else validateLayout(config.layout, errors);
    if (!isPlainObject(config.visibility)) errors.push('visibility مطلوب كائن');
    else validateVisibility(config.visibility, errors);
    return { valid: errors.length === 0, errors };
}

// ---------- دمج القيم الافتراضية (normalizeConfig) ----------
function cloneConfig(config) {
    return JSON.parse(JSON.stringify(config));
}

function mergeSection(defaults, provided) {
    if (!isPlainObject(defaults) || !isPlainObject(provided)) return { ...defaults };
    return { ...defaults, ...provided };
}

// يعيد إعداداً مدموجاً مع القيم الافتراضية الآمنة.
// أي حقل غير مكتمل أو غير صالح يأتي بقيمة افتراضية من DESIGN_DEFAULTS.
export function normalizeConfig(config) {
    if (!isPlainObject(config)) return cloneConfig(DESIGN_DEFAULTS);
    const out = {};
    // الحفاظ على أي حقول إضافية (توافق مستقبلي)
    for (const key of Object.keys(config)) out[key] = config[key];

    out.templateId = isValidNonEmptyString(config.templateId) ? config.templateId : DESIGN_DEFAULTS.templateId;
    out.templateVersion = isValidPositiveInt(config.templateVersion) ? config.templateVersion : DESIGN_DEFAULTS.templateVersion;

    out.theme = mergeSection(DESIGN_DEFAULTS.theme, isPlainObject(config.theme) ? config.theme : {});
    for (const key of THEME_KEYS) {
        if (!isValidColor(out.theme[key])) out.theme[key] = DESIGN_DEFAULTS.theme[key];
    }

    out.typography = mergeSection(DESIGN_DEFAULTS.typography, isPlainObject(config.typography) ? config.typography : {});
    if (!isValidNonEmptyString(out.typography.fontFamily)) out.typography.fontFamily = DESIGN_DEFAULTS.typography.fontFamily;
    if (!isValidPositiveInt(out.typography.headingWeight)) out.typography.headingWeight = DESIGN_DEFAULTS.typography.headingWeight;
    if (!isValidPositiveInt(out.typography.bodyWeight)) out.typography.bodyWeight = DESIGN_DEFAULTS.typography.bodyWeight;

    out.layout = { ...DESIGN_DEFAULTS.layout };
    if (isPlainObject(config.layout)) {
        // أنماط التخطيط: تُقبل فقط القيم ضمن whitelist، وإلا تبقى الافتراضية
        for (const key of Object.keys(LAYOUT_STYLE_KEYS)) {
            if (isValidLayoutStyle(key, config.layout[key])) out.layout[key] = config.layout[key];
        }
        for (const section of LAYOUT_SECTIONS) {
            if (isPlainObject(config.layout[section])) {
                out.layout[section] = {
                    ...(isPlainObject(DESIGN_DEFAULTS.layout[section]) ? DESIGN_DEFAULTS.layout[section] : {}),
                    ...config.layout[section]
                };
            }
        }
    }

    out.visibility = mergeSection(DESIGN_DEFAULTS.visibility, isPlainObject(config.visibility) ? config.visibility : {});
    for (const key of VISIBILITY_KEYS) {
        if (typeof out.visibility[key] !== 'boolean') out.visibility[key] = DESIGN_DEFAULTS.visibility[key];
    }

    return out;
}

// نسخة بإضافة تبديلات الوضع الداكن (theme فقط)
export function withDarkTheme(config) {
    if (!isPlainObject(config)) return cloneConfig(DESIGN_DEFAULTS);
    return { ...config, theme: { ...DARK_THEME_DEFAULTS } };
}
