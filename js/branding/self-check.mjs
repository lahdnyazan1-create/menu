import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// ============================================================
//  self-check للمراحل 5A + 5B + 5C: محرر تصميم المنيو والمعاينة المباشرة
//  شغّله بـ: node js/branding/self-check.mjs
//  يفحص:
//    - التحقق من الألوان (hex)
//    - التحقق من enums التخطيط (whitelist)
//    - التحقق من الأبعاد والخطوط والظهور
//    - إعادة الإعدادات الافتراضية من القالب المختار (لا DESIGN_DEFAULTS)
//    - بنية ومسار حفظ المسودة (tenants/{id}/branding/draft فقط)
//    - سلوك permission-denied بهدوء
//    - 5B: المعاينة المباشرة (URL/ready/sendDesign/أحجام العرض)
//    - 5B: النشر إلى branding/published + auditLogs (publish-design)
//    - 5C: التدفق الكامل محرر -> draft -> إعادة تحميل -> published -> r/index.html
//    - 5C: الأمان (رفض userId غير الصالح، رفض صلاحية المدير على النشر/المحرر)
// ============================================================
import {
    DESIGN_DEFAULTS,
    THEME_KEYS,
    VISIBILITY_KEYS,
    LAYOUT_STYLE_KEYS,
    validateBrandingConfig
} from '../templates/template-schema.js';
import { listTemplates, getTemplate } from '../templates/template-registry.js';
import * as templateRegistry from '../templates/template-registry.js';
import { loadDesign } from '../templates/template-loader.js';
import { readBranding } from './branding-service.js';
import {
    ALLOWED_FONT_FAMILIES,
    ALLOWED_FONT_WEIGHTS,
    DIMENSION_LIMITS,
    THEME_FIELDS,
    LAYOUT_ENUM_FIELDS,
    DIMENSION_FIELDS,
    VISIBILITY_FIELDS,
    isPermissionDeniedError,
    isValidHexColor,
    normalizeHexColor,
    toSixDigitHex,
    isAllowedFontFamily,
    isValidFontWeight,
    isValidLayoutEnum,
    validateDimensionValue,
    validateFieldValue,
    validateEditorConfig,
    listRegistryTemplates,
    getRegistryTemplate,
    getRegistryDefaultTemplateId,
    resetConfigToTemplate,
    normalizeLoadedConfig,
    resolveEditorSource,
    resolveInitialConfig,
    buildDraftPayload,
    readBrandingDoc,
    loadBrandingDocs,
    saveDraft,
    createEditorModel,
    initialize,
    DRAFT_DOCUMENT_PATH,
    PUBLISHED_DOCUMENT_PATH,
    AUDIT_LOGS_COLLECTION_PATH,
    AUDIT_ACTIONS,
    buildPublishedPayload,
    publishDesign,
    canManageBranding
} from './branding-editor.js';
import {
    PREVIEW_VIEW_PRESETS,
    DEFAULT_PREVIEW_VIEW,
    PREVIEW_DOCUMENT_PATH,
    PREVIEW_READY_MESSAGE_TYPE,
    PREVIEW_DESIGN_UPDATE_TYPE,
    buildPreviewUrl,
    buildDesignUpdateMessage,
    isPreviewReadyMessage,
    getPreviewView,
    initialize as initializePreview
} from './branding-preview.js';

const repoRoot = path.resolve(__dirname, '..', '..');
let passed = 0;
let failed = 0;

function check(name, condition) {
    if (condition) { passed++; console.log(`PASS  ${name}`); }
    else { failed++; console.log(`FAIL  ${name}`); }
}

function getByPath(obj, path) {
    return String(path).split('.').reduce((cur, part) => (cur == null ? undefined : cur[part]), obj);
}

function createMockDb({ publishedByTenant = {}, draftByTenant = {}, denyPaths = [] } = {}) {
    const calls = { docs: [], reads: [], writes: [] };
    const denySet = new Set(denyPaths);
    const db = {
        doc: (...segments) => {
            const path = segments.join('/');
            calls.docs.push(path);
            return {
                get: async () => {
                    calls.reads.push(path);
                    if (denySet.has(path)) {
                        const err = new Error('Missing or insufficient permissions.');
                        err.code = 'permission-denied';
                        throw err;
                    }
                    const m = /^tenants\/([^/]+)\/branding\/(published|draft)$/.exec(path);
                    if (!m) return { exists: () => false, data: () => undefined };
                    const store = m[2] === 'published' ? publishedByTenant : draftByTenant;
                    const data = store[m[1]];
                    if (data) {
                        return { exists: () => true, data: () => JSON.parse(JSON.stringify(data)) };
                    }
                    return { exists: () => false, data: () => undefined };
                },
                set: async (data, options) => {
                    calls.writes.push({
                        path,
                        data: JSON.parse(JSON.stringify(data)),
                        options
                    });
                }
            };
        },
        serverTimestamp: () => 'SERVER_TS'
    };
    return { db, calls };
}

function createFakeContainer() {
    const listeners = {};
    return {
        innerHTML: '',
        querySelector() { return null; },
        addEventListener(type, fn) { listeners[type] = fn; },
        removeEventListener(type) { delete listeners[type]; },
        contains() { return false; },
        _listeners: listeners
    };
}

function createPublishMockDb({ publishedByTenant = {}, denySetPaths = [], denyReadPaths = [], failAudit = false } = {}) {
    const calls = { docs: [], reads: [], writes: [] };
    const denySet = new Set(denySetPaths);
    const denyRead = new Set(denyReadPaths);
    const publishedStore = new Map(
        Object.entries(publishedByTenant).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])
    );
    const docsStore = new Map();
    const db = {
        doc: (...segments) => {
            const path = segments.join('/');
            calls.docs.push(path);
            return {
                get: async () => {
                    calls.reads.push(path);
                    if (denyRead.has(path)) {
                        const err = new Error('Missing or insufficient permissions.');
                        err.code = 'permission-denied';
                        throw err;
                    }
                    const m = /^tenants\/([^/]+)\/branding\/published$/.exec(path);
                    if (m && publishedStore.has(m[1])) {
                        return { exists: () => true, data: () => JSON.parse(JSON.stringify(publishedStore.get(m[1]))) };
                    }
                    if (docsStore.has(path)) {
                        return { exists: () => true, data: () => JSON.parse(JSON.stringify(docsStore.get(path))) };
                    }
                    return { exists: () => false, data: () => undefined };
                },
                set: async (data, options) => {
                    calls.writes.push({ path, data: JSON.parse(JSON.stringify(data)), options });
                    if (denySet.has(path)) {
                        const err = new Error('Missing or insufficient permissions.');
                        err.code = 'permission-denied';
                        throw err;
                    }
                    if (failAudit && path.includes('/auditLogs/')) {
                        const err = new Error('Missing or insufficient permissions.');
                        err.code = 'permission-denied';
                        throw err;
                    }
                    docsStore.set(path, JSON.parse(JSON.stringify(data)));
                    const m = /^tenants\/([^/]+)\/branding\/published$/.exec(path);
                    if (m) publishedStore.set(m[1], JSON.parse(JSON.stringify(data)));
                }
            };
        },
        serverTimestamp: () => 'SERVER_TS'
    };
    return { db, calls, publishedStore };
}

function createFakePreviewDom() {
    const listeners = {};
    const winListeners = {};
    const posted = [];
    const classList = () => {
        const set = new Set();
        return {
            add: (n) => set.add(n),
            remove: (n) => set.delete(n),
            contains: (n) => set.has(n),
            toggle: (n, on) => {
                if (on === undefined) { if (set.has(n)) set.delete(n); else set.add(n); }
                else if (on) set.add(n);
                else set.delete(n);
            },
            _set: set
        };
    };
    const buttons = {};
    for (const id of ['mobile', 'tablet', 'desktop']) {
        const attrs = {};
        buttons[`[data-bp-view="${id}"]`] = {
            dataset: { bpView: id },
            classList: classList(),
            setAttribute(k, v) { attrs[k] = v; },
            getAttribute(k) { return attrs[k]; }
        };
    }
    const frame = {
        style: {},
        contentWindow: {
            postMessage(msg, origin) { posted.push({ msg, origin }); }
        }
    };
    const wrap = { style: {} };
    const label = { textContent: '' };
    const els = {
        '[data-bp-frame]': frame,
        '[data-bp-frame-wrap]': wrap,
        '[data-bp-view-label]': label,
        ...buttons
    };
    const container = {
        innerHTML: '',
        querySelector(sel) {
            return Object.prototype.hasOwnProperty.call(els, sel) ? els[sel] : null;
        },
        addEventListener(type, fn) { listeners[type] = fn; },
        removeEventListener(type) { delete listeners[type]; },
        contains() { return false; }
    };
    const win = {
        addEventListener(type, fn) { winListeners[type] = fn; },
        removeEventListener(type) { delete winListeners[type]; }
    };
    return { container, win, frame, wrap, label, buttons, posted, listeners, winListeners };
}

async function main() {
    // ================= 1) التصديرات وتغطية الحقول =================
    check('ALLOWED_FONT_FAMILIES تشمل Cairo المستخدم في كل القوالب',
        Array.isArray(ALLOWED_FONT_FAMILIES) && ALLOWED_FONT_FAMILIES.includes('Cairo, sans-serif'));
    check('THEME_FIELDS تغطي المفاتيح السبعة في THEME_KEYS',
        THEME_FIELDS.length === 7 && THEME_KEYS.every(k => THEME_FIELDS.some(f => f.key === k)));
    check('LAYOUT_ENUM_FIELDS تغطي enums الخمسة ومطابقة لـ whitelist',
        LAYOUT_ENUM_FIELDS.length === 5 &&
        LAYOUT_ENUM_FIELDS.every(f =>
            Object.prototype.hasOwnProperty.call(LAYOUT_STYLE_KEYS, f.key) &&
            f.options.length === LAYOUT_STYLE_KEYS[f.key].length &&
            f.options.every((o, i) => o.value === LAYOUT_STYLE_KEYS[f.key][i])));
    check('VISIBILITY_FIELDS تغطي مفاتيح الظهور الثلاثة',
        VISIBILITY_FIELDS.length === 3 && VISIBILITY_KEYS.every(k => VISIBILITY_FIELDS.some(f => f.key === k)));
    check('DIMENSION_FIELDS تغطي حقول الأبعاد السبعة في DIMENSION_LIMITS',
        DIMENSION_FIELDS.length === 7 &&
        Object.keys(DIMENSION_LIMITS).every(p => DIMENSION_FIELDS.some(f => f.path === p)));

    // ================= 2) التحقق من الألوان =================
    check('isValidHexColor يقبل hex ثلاثي وسداسي صالح',
        isValidHexColor('#b38f4f') && isValidHexColor('#fff') && isValidHexColor('#ABC123'));
    check('isValidHexColor يرفض الصيغ غير الصالحة',
        !isValidHexColor('b38f4f') && !isValidHexColor('#12345') && !isValidHexColor('#gggggg') &&
        !isValidHexColor('') && !isValidHexColor(null) && !isValidHexColor(123));
    check('normalizeHexColor/toSixDigitHex يحولان #abc إلى #aabbcc',
        normalizeHexColor('#ABC') === '#aabbcc' && toSixDigitHex('#abc') === '#aabbcc' &&
        toSixDigitHex('#A1B2C3') === '#A1B2C3' && toSixDigitHex('bad') === '');
    check('validateFieldValue يتحقق من theme.* ويرفض غير الصالح',
        validateFieldValue('theme.primary', '#123456').valid === true &&
        validateFieldValue('theme.primary', '#12345').valid === false &&
        typeof validateFieldValue('theme.background', 'red').error === 'string');

    // ================= 3) التحقق من enums التخطيط =================
    const allEnumValid = Object.entries(LAYOUT_STYLE_KEYS).every(([key, values]) =>
        values.every(v => validateFieldValue(`layout.${key}`, v).valid === true && isValidLayoutEnum(key, v)) &&
        validateFieldValue(`layout.${key}`, 'not-allowed').valid === false &&
        !isValidLayoutEnum(key, 'not-allowed'));
    check('كل enums التخطيط تقبل قيم whitelist وترفض غيرها', allEnumValid);
    check('validateFieldValue يرفض headerStyle/cartStyle خارج whitelist',
        validateFieldValue('layout.headerStyle', 'bogus').valid === false &&
        validateFieldValue('layout.cartStyle', 'side').valid === false);

    const invalidEnumConfig = {
        ...normalizeLoadedConfig({}),
        layout: { ...DESIGN_DEFAULTS.layout, productsStyle: 'masonry' }
    };
    const enumValidation = validateEditorConfig(invalidEnumConfig, { templateRegistry });
    check('validateEditorConfig يرصد enum غير صالح تحت المفتاح layout.productsStyle',
        enumValidation.valid === false && typeof enumValidation.errors['layout.productsStyle'] === 'string');

    // ================= 4) الخطوط والأوزان =================
    check('الخطوط: Cairo مسموح وغير المسموح مرفوض',
        isAllowedFontFamily('Cairo, sans-serif') &&
        !isAllowedFontFamily('Comic Sans MS') &&
        validateFieldValue('typography.fontFamily', 'Comic Sans MS').valid === false);
    check('الأوزان: 100..900 فقط',
        isValidFontWeight(900) && isValidFontWeight('400') &&
        !isValidFontWeight(450) && !isValidFontWeight(1000) &&
        validateFieldValue('typography.headingWeight', 700).valid === true &&
        validateFieldValue('typography.bodyWeight', 950).valid === false);
    check('ALLOWED_FONT_WEIGHTS هي 100..900 خطوة 100', ALLOWED_FONT_WEIGHTS.length === 9);

    // ================= 5) الأبعاد ونطاقاتها =================
    check('حدود header.height: 120–600 مقبول و119/601 مرفوض',
        validateDimensionValue('layout.header.height', 120).valid &&
        validateDimensionValue('layout.header.height', 600).valid &&
        !validateDimensionValue('layout.header.height', 119).valid &&
        !validateDimensionValue('layout.header.height', 601).valid);
    check('حدود header.top: 0–240',
        validateDimensionValue('layout.header.top', 0).valid &&
        validateDimensionValue('layout.header.top', 240).valid &&
        !validateDimensionValue('layout.header.top', -1).valid &&
        !validateDimensionValue('layout.header.top', 241).valid);
    check('حدود products.maxWidth: 320–1200',
        validateDimensionValue('layout.products.maxWidth', 320).valid &&
        validateDimensionValue('layout.products.maxWidth', 1200).valid &&
        !validateDimensionValue('layout.products.maxWidth', 319).valid &&
        !validateDimensionValue('layout.products.maxWidth', 1201).valid);
    check('حدود productCard.radius و cart.radius و cart.bottom',
        validateDimensionValue('layout.productCard.radius', 0).valid &&
        validateDimensionValue('layout.productCard.radius', 60).valid &&
        !validateDimensionValue('layout.productCard.radius', 61).valid &&
        validateDimensionValue('layout.cart.bottom', 0).valid &&
        validateDimensionValue('layout.cart.bottom', 120).valid &&
        !validateDimensionValue('layout.cart.bottom', 121).valid &&
        validateDimensionValue('layout.cart.radius', 60).valid &&
        !validateDimensionValue('layout.cart.radius', -1).valid);
    check('التحقق من الأبعاد يرفض الفراغ والنص غير الرقمي',
        !validateDimensionValue('layout.header.height', '').valid &&
        !validateDimensionValue('layout.header.height', 'abc').valid);
    check('productCard.shadow: صيغة CSS نصية قصيرة فقط',
        validateDimensionValue('layout.productCard.shadow', '0 10px 25px rgba(0,0,0,0.05)').valid &&
        validateDimensionValue('layout.productCard.shadow', '0 2px 4px #000').valid &&
        !validateDimensionValue('layout.productCard.shadow', '0 0 1px; body{display:none}').valid &&
        !validateDimensionValue('layout.productCard.shadow', 'x'.repeat(121)).valid &&
        !validateDimensionValue('layout.productCard.shadow', '').valid);
    check('القيم الافتراضية لكل القوالب تقع ضمن نطاقات الأبعاد',
        listTemplates().every(tpl => {
            const design = tpl.design;
            return Object.keys(DIMENSION_LIMITS).every(path => {
                const result = validateDimensionValue(path, getByPath(design, path));
                return result.valid === true;
            }) && validateEditorConfig(design, { templateRegistry }).valid === true;
        }));

    // ================= 6) إعادة الإعدادات الافتراضية من القالب =================
    check('registry يحتوي القوالب الأربعة (legacy, coffee-house, luxury, dessert)',
        listRegistryTemplates(templateRegistry).length === 4 &&
        ['legacy', 'coffee-house', 'luxury', 'dessert'].every(id => !!getRegistryTemplate(templateRegistry, id)));
    check('getRegistryDefaultTemplateId يعيد legacy',
        getRegistryDefaultTemplateId(templateRegistry) === 'legacy');
    const dessertReset = resetConfigToTemplate('dessert', templateRegistry);
    check('resetConfigToTemplate(dessert) يعيد قيم قالب dessert لا DESIGN_DEFAULTS',
        dessertReset.templateId === 'dessert' &&
        dessertReset.layout.headerStyle === 'hero' &&
        dessertReset.layout.header.height === 440 &&
        dessertReset.theme.primary === '#E8A0BF' &&
        dessertReset.layout.headerStyle !== DESIGN_DEFAULTS.layout.headerStyle &&
        dessertReset.layout.header.height !== DESIGN_DEFAULTS.layout.header.height);
    const luxuryReset = resetConfigToTemplate('luxury', templateRegistry);
    check('resetConfigToTemplate(luxury) يعيد maxWidth=460 و radius=16 و cartStyle=floating',
        luxuryReset.layout.products.maxWidth === 460 &&
        luxuryReset.layout.productCard.radius === 16 &&
        luxuryReset.layout.cartStyle === 'floating' &&
        luxuryReset.layout.productsStyle === 'list');

    // ================= 7) قراءة ودمج published/draft/القالب =================
    const legacyInitial = resolveInitialConfig({ templateRegistry, defaults: DESIGN_DEFAULTS });
    check('بدون مستندات: القيم من القالب الافتراضي (legacy)',
        legacyInitial.templateId === 'legacy' &&
        legacyInitial.theme.primary === DESIGN_DEFAULTS.theme.primary &&
        legacyInitial.layout.headerStyle === 'cover');
    const publishedOnly = resolveInitialConfig({
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        published: {
            templateId: 'luxury',
            templateVersion: 1,
            theme: { primary: '#112233' }
        }
    });
    check('published فقط: templateId=luxury مع دمج theme.primary المخصص وباقي قيم القالب',
        publishedOnly.templateId === 'luxury' &&
        publishedOnly.theme.primary === '#112233' &&
        publishedOnly.theme.secondary === '#B38F4F' &&
        publishedOnly.layout.headerStyle === 'compact' &&
        publishedOnly.layout.header.height === 190 &&
        resolveEditorSource({ published: { templateId: 'luxury' } }) === 'published');
    const draftOverrides = resolveInitialConfig({
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        published: { templateId: 'luxury', theme: { primary: '#111111' } },
        draft: { templateId: 'luxury', theme: { primary: '#222222' } }
    });
    check('draft يتقدم على published عند وجودهما',
        draftOverrides.theme.primary === '#222222' &&
        resolveEditorSource({ published: { templateId: 'luxury' }, draft: { templateId: 'luxury' } }) === 'draft');
    check('normalizeLoadedConfig يحافظ على القيم الصالحة ويستبدل الخط غير المسموح',
        normalizeLoadedConfig({ typography: { fontFamily: 'Comic Sans MS', headingWeight: 800, bodyWeight: 400 } }).typography.fontFamily === 'Cairo, sans-serif' &&
        normalizeLoadedConfig({ typography: { fontFamily: 'Tajawal, sans-serif', headingWeight: 800, bodyWeight: 400 } }).typography.fontFamily === 'Tajawal, sans-serif');

    // ================= 8) نموذج المحرر: dirty / reset / setTemplate =================
    const model = createEditorModel({
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        published: { templateId: 'coffee-house', templateVersion: 1, theme: { primary: '#000001' } }
    });
    check('createEditorModel يبدأ نظيفاً (dirty=false) بقيم coffee-house',
        model.isDirty() === false && model.getSource() === 'published' &&
        model.getConfig().theme.primary === '#000001' &&
        model.getConfig().layout.header.height === 380);
    model.setField('theme.primary', '#abcdef');
    check('تعديل حقل يجعل dirty=true', model.isDirty() === true && model.getState().dirty === true);
    model.setField('layout.headerStyle', 'bad-style');
    check('validateEditorConfig يرصد خطأ فوري بعد قيمة enum خاطئة',
        model.validate().valid === false &&
        typeof model.validate().errors['layout.headerStyle'] === 'string');
    model.resetDefaults();
    check('resetDefaults في النموذج يعيد قيم القالب المختار (coffee-house) وليس DESIGN_DEFAULTS',
        model.getConfig().layout.header.height === 380 &&
        model.getConfig().theme.primary === '#6F4E37' &&
        model.getConfig().layout.headerStyle === 'cover' &&
        model.isDirty() === true /* يختلف عن القيمة المحفوظة #000001 */);
    model.setTemplate('dessert');
    check('setTemplate(dessert) يعيد تعبئة القيم من القالب',
        model.getConfig().templateId === 'dessert' &&
        model.getConfig().layout.headerStyle === 'hero' &&
        model.getConfig().layout.header.height === 440);
    model.resetDefaults();
    check('resetDefaults بعد اختيار dessert يبقي قيم dessert',
        model.getConfig().templateId === 'dessert' &&
        model.getConfig().theme.primary === '#E8A0BF');

    // ================= 9) حفظ المسودة: المسار والشكل =================
    const { db: saveDb, calls: saveCalls } = createMockDb();
    const saveModel = createEditorModel({
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        published: { templateId: 'luxury', templateVersion: 1, theme: { primary: '#101010' } }
    });
    const payload = await saveModel.saveDraft(saveDb, 'rest-1');
    check('حفظ المسودة يكتب فقط إلى tenants/rest-1/branding/draft',
        saveCalls.writes.length === 1 &&
        saveCalls.writes[0].path === 'tenants/rest-1/branding/draft' &&
        saveCalls.writes[0].path === DRAFT_DOCUMENT_PATH('rest-1') &&
        !saveCalls.writes.some(w => w.path.endsWith('/published')));
    check('المسودة تُكتب بـ merge:true و updatedAt من serverTimestamp',
        saveCalls.writes[0].options && saveCalls.writes[0].options.merge === true &&
        payload.updatedAt === 'SERVER_TS' &&
        saveCalls.writes[0].data.updatedAt === 'SERVER_TS');
    check('شكل المسودة يحتوي templateId/templateVersion/theme/typography/layout/visibility',
        ['templateId', 'templateVersion', 'theme', 'typography', 'layout', 'visibility']
            .every(k => Object.prototype.hasOwnProperty.call(payload, k)) &&
        payload.templateId === 'luxury' && payload.templateVersion === 1);
    check('المسودة تحتوي مفاتيح theme السبعة',
        THEME_KEYS.every(k => typeof payload.theme[k] === 'string' && isValidHexColor(payload.theme[k])) &&
        Object.keys(payload.theme).length === 7);
    check('المسودة تحتوي typography كاملة وبقيم صالحة',
        payload.typography.fontFamily === 'Cairo, sans-serif' &&
        payload.typography.headingWeight === 900 &&
        payload.typography.bodyWeight === 400);
    check('المسودة تحتوي layout (enums + header/header.top + categories + products + productCard + cart)',
        Object.keys(LAYOUT_STYLE_KEYS).every(k => typeof payload.layout[k] === 'string') &&
        payload.layout.header.height === 190 && payload.layout.header.top === 0 &&
        payload.layout.categories.stickyTop === 62 &&
        payload.layout.products.maxWidth === 460 &&
        payload.layout.productCard.radius === 16 &&
        typeof payload.layout.productCard.shadow === 'string' &&
        payload.layout.cart.bottom === 16 && payload.layout.cart.radius === 16);
    check('المسودة تحتوي visibility بمفاتيح boolean الثلاثة',
        VISIBILITY_KEYS.every(k => typeof payload.visibility[k] === 'boolean') &&
        Object.keys(payload.visibility).length === 3);
    check('بعد الحفظ: dirty=false والمصدر draft',
        saveModel.isDirty() === false && saveModel.getSource() === 'draft');

    // حفظ عبر النموذج ببيانات غير صالحة يُرفض دون كتابة
    const { db: badDb, calls: badCalls } = createMockDb();
    const badModel = createEditorModel({ templateRegistry, defaults: DESIGN_DEFAULTS });
    badModel.setField('theme.primary', '#xyz');
    let badRejected = false;
    try { await badModel.saveDraft(badDb, 'rest-1'); } catch (err) {
        badRejected = err && err.code === 'validation-failed' && !!err.errors['theme.primary'];
    }
    check('حفظ مسودة بلون غير صالح يُرفض ولا يكتب أي شيء', badRejected && badCalls.writes.length === 0);
    let badEnumRejected = false;
    const invalidConfig = { ...badModel.getConfig(), theme: { ...badModel.getConfig().theme, primary: '#123456' },
        layout: { ...badModel.getConfig().layout, cartStyle: 'invalid' } };
    try { await saveDraft(badDb, 'rest-1', invalidConfig); } catch (err) { badEnumRejected = err && err.code === 'validation-failed'; }
    check('saveDraft المباشرة ترفض enum غير صالح', badEnumRejected && badCalls.writes.length === 0);
    let badTenantRejected = false;
    try { await saveDraft(badDb, '../bad', badModel.getConfig()); } catch (_) { badTenantRejected = true; }
    check('saveDraft ترفض tenantId غير صالح', badTenantRejected && badCalls.writes.length === 0);

    // ================= 10) permission-denied بهدوء =================
    check('isPermissionDeniedError يكتشف code ورسالة permission-denied',
        isPermissionDeniedError({ code: 'permission-denied' }) &&
        isPermissionDeniedError({ code: 'firestore/permission-denied' }) &&
        isPermissionDeniedError(new Error('Missing or insufficient permissions.')) &&
        !isPermissionDeniedError(new Error('network error')));
    const { db: deniedDb, calls: deniedCalls } = createMockDb({
        denyPaths: ['tenants/rest-2/branding/published', 'tenants/rest-2/branding/draft']
    });
    let deniedThrew = false;
    let deniedLoaded = null;
    try { deniedLoaded = await loadBrandingDocs(deniedDb, 'rest-2'); } catch (_) { deniedThrew = true; }
    check('loadBrandingDocs يقرأ published و draft ويتعامل مع permission-denied دون رمي',
        deniedThrew === false &&
        deniedLoaded.published === null && deniedLoaded.draft === null &&
        deniedLoaded.publishedRes.status === 'permission-denied' &&
        deniedLoaded.draftRes.status === 'permission-denied' &&
        deniedLoaded.draftRes.denied === true &&
        deniedCalls.reads.includes('tenants/rest-2/branding/published') &&
        deniedCalls.reads.includes('tenants/rest-2/branding/draft'));
    const singleDenied = await readBrandingDoc(deniedDb, 'rest-2', 'published');
    check('readBrandingDoc يعيد status=permission-denied ولا يرمي', singleDenied.status === 'permission-denied' && singleDenied.data === null);
    const emptyLoaded = await loadBrandingDocs(createMockDb().db, 'rest-3');
    check('قراءة مستندات غير موجودة تعيد status=missing',
        emptyLoaded.publishedRes.status === 'missing' && emptyLoaded.draftRes.status === 'missing');

    // ================= 11) initialize (بدون DOM حقيقي) =================
    const { db: initDb, calls: initCalls } = createMockDb({
        publishedByTenant: { 'rest-4': { templateId: 'dessert', templateVersion: 1, theme: { primary: '#AA00BB' } } }
    });
    const container = createFakeContainer();
    const toasts = [];
    const ctrl = initialize(container, {
        tenantId: 'rest-4',
        db: initDb,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        toast: (msg, type) => toasts.push({ msg, type })
    });
    check('initialize يعيد controller مع ready/destroy/isDirty/getConfig/saveDraft',
        ctrl && ctrl.ready && typeof ctrl.then !== 'function' &&
        typeof ctrl.destroy === 'function' && typeof ctrl.isDirty === 'function' &&
        typeof ctrl.saveDraft === 'function' && typeof ctrl.getConfig === 'function');
    await ctrl.ready;
    check('initialize يقرأ published و draft عند التهيئة',
        initCalls.reads.includes('tenants/rest-4/branding/published') &&
        initCalls.reads.includes('tenants/rest-4/branding/draft'));
    check('initialize يعرض قيم published (dessert + theme.primary #AA00BB)',
        ctrl.getConfig().templateId === 'dessert' &&
        ctrl.getConfig().theme.primary === '#AA00BB' &&
        ctrl.getConfig().layout.headerStyle === 'hero' && ctrl.isDirty() === false);
    const uiSaved = await ctrl.saveDraft();
    check('saveDraft من الواجهة يكتب tenants/rest-4/branding/draft ويظهر toast نجاح',
        uiSaved && initCalls.writes.length === 1 &&
        initCalls.writes[0].path === 'tenants/rest-4/branding/draft' &&
        toasts.some(t => t.type === 'success') && ctrl.isDirty() === false);
    ctrl.destroy();
    check('destroy ينظف الحاوية ويزيل المستمعين',
        container.innerHTML === '' && !container._listeners.click && !container._listeners.change && !container._listeners.input);

    // initialize مع permission-denied لا يرمي ويستخدم القالب الافتراضي
    const { db: initDeniedDb } = createMockDb({
        denyPaths: ['tenants/rest-5/branding/published', 'tenants/rest-5/branding/draft']
    });
    const deniedContainer = createFakeContainer();
    const deniedCtrl = initialize(deniedContainer, {
        tenantId: 'rest-5',
        db: initDeniedDb,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        toast: () => {}
    });
    await deniedCtrl.ready;
    check('initialize مع permission-denied يستخدم القالب الافتراضي دون رمي',
        deniedCtrl.getConfig().templateId === 'legacy' &&
        deniedCtrl.getConfig().layout.headerStyle === 'cover' &&
        deniedCtrl.isDirty() === false);
    deniedCtrl.destroy();

    // ================= 12) المعاينة المباشرة (المرحلة 5B) =================
    check('buildPreviewUrl يبني /r/index.html?tenant=slug&preview=1',
        buildPreviewUrl({ tenantId: 'rest-1' }) === '/r/index.html?tenant=rest-1&preview=1' &&
        PREVIEW_DOCUMENT_PATH === '/r/index.html');
    check('buildPreviewUrl يحافظ على query الموجود ويشفّر tenant',
        buildPreviewUrl({ tenantId: 'a b', viewUrl: '/r/index.html?x=1' }) === '/r/index.html?x=1&tenant=a%20b&preview=1');
    check('أحجام المعاينة: هاتف 375px / لوحي 768px / كمبيوتر 1280px',
        PREVIEW_VIEW_PRESETS.length === 3 &&
        getPreviewView('mobile').width === 375 &&
        getPreviewView('tablet').width === 768 &&
        getPreviewView('desktop').width === 1280 &&
        getPreviewView(DEFAULT_PREVIEW_VIEW).id === 'desktop' &&
        getPreviewView('unknown') === null);
    check('رسالة design-update و ready بالشكل المطلوب',
        buildDesignUpdateMessage({ a: 1 }).type === PREVIEW_DESIGN_UPDATE_TYPE &&
        buildDesignUpdateMessage({ a: 1 }).type === 'design-update' &&
        buildDesignUpdateMessage({ a: 1 }).design.a === 1 &&
        isPreviewReadyMessage({ type: PREVIEW_READY_MESSAGE_TYPE }) &&
        isPreviewReadyMessage({ type: 'ready' }) &&
        !isPreviewReadyMessage({ type: 'other' }) &&
        !isPreviewReadyMessage(null));

    const previewDom = createFakePreviewDom();
    const previewPanel = { hidden: false, style: {} };
    const designA = { templateId: 'luxury', theme: { primary: '#111111' } };
    const designB = { templateId: 'dessert', theme: { primary: '#222222' } };
    const designC = { templateId: 'coffee-house', theme: { primary: '#333333' } };
    let currentDesign = designA;
    const previewCtrl = initializePreview(previewDom.container, {
        tenantId: 'rest-9',
        viewUrl: '/r/index.html',
        panel: previewPanel,
        window: previewDom.win,
        targetOrigin: 'http://localhost:8080',
        initialView: 'tablet',
        getDesign: () => currentDesign
    });
    check('initialize المعاينة يبني iframe بالرابط المطلوب',
        previewCtrl.src === '/r/index.html?tenant=rest-9&preview=1' &&
        previewDom.container.innerHTML.includes('<iframe') &&
        previewDom.container.innerHTML.includes('preview=1') &&
        previewDom.container.innerHTML.includes('data-bp-frame'));
    check('المعاينة تبدأ بالحجم المطلوب (لوحي 768px)',
        previewCtrl.getView() === 'tablet' && previewCtrl.getWidth() === 768 &&
        previewDom.frame.style.width === '768px' &&
        previewDom.wrap.style.width === '768px');
    check('أزرار العرض تغيّر عرض iframe إلى 375px و1280px',
        previewCtrl.setView('mobile') === true && previewDom.frame.style.width === '375px' &&
        previewCtrl.setView('desktop') === true && previewDom.frame.style.width === '1280px' &&
        previewCtrl.getWidth() === 1280 &&
        previewDom.buttons['[data-bp-view="desktop"]'].classList.contains('active') &&
        !previewDom.buttons['[data-bp-view="mobile"]'].classList.contains('active'));
    check('setView يرفض حجم غير معروف دون تغيير العرض',
        previewCtrl.setView('tv') === false && previewCtrl.getWidth() === 1280 &&
        previewDom.frame.style.width === '1280px');
    check('النقر على زر هاتف يغيّر العرض إلى 375px',
        (() => {
            previewDom.listeners.click({
                target: { closest: () => previewDom.buttons['[data-bp-view="mobile"]'] }
            });
            return previewDom.frame.style.width === '375px' && previewCtrl.getView() === 'mobile';
        })());
    check('sendDesign يرسل postMessage بالشكل والهدف الصحيحين',
        previewCtrl.sendDesign(designB) === true &&
        previewDom.posted.length === 1 &&
        previewDom.posted[0].msg.type === 'design-update' &&
        JSON.stringify(previewDom.posted[0].msg.design) === JSON.stringify(designB) &&
        previewDom.posted[0].origin === 'http://localhost:8080');
    previewDom.winListeners.message({ source: {}, data: { type: 'ready' } });
    check('رسالة ready من مصدر غير iframe تُتجاهل',
        previewCtrl.isReady() === false && previewDom.posted.length === 1);
    previewDom.winListeners.message({ source: previewDom.frame.contentWindow, data: { type: 'ready' } });
    check('ready من iframe يرسل التصميم الحالي (عبر getDesign)',
        previewCtrl.isReady() === true && previewDom.posted.length === 2 &&
        previewDom.posted[1].msg.type === 'design-update' &&
        JSON.stringify(previewDom.posted[1].msg.design) === JSON.stringify(designA));
    currentDesign = designC;
    previewDom.winListeners.message({ source: previewDom.frame.contentWindow, data: { type: 'ready' } });
    check('ready متكرر يعيد إرسال أحدث تصميم من getDesign',
        previewDom.posted.length === 3 &&
        JSON.stringify(previewDom.posted[2].msg.design) === JSON.stringify(designC));
    previewCtrl.setVisible(false);
    check('إخفاء المعاينة يخفي اللوحة',
        previewPanel.hidden === true && previewPanel.style.display === 'none' && previewCtrl.isVisible() === false);
    const postedBeforeShow = previewDom.posted.length;
    previewCtrl.show();
    check('إظهار المعاينة يعيد إرسال التصميم الحالي',
        previewPanel.hidden === false && previewPanel.style.display === '' &&
        previewCtrl.isVisible() === true &&
        previewDom.posted.length === postedBeforeShow + 1 &&
        JSON.stringify(previewDom.posted[previewDom.posted.length - 1].msg.design) === JSON.stringify(designC));
    previewDom.listeners.click({ target: { closest: () => ({ dataset: { bpAction: 'hide' } }) } });
    check('زر إخفاء المعاينة داخل اللوحة يخفيها',
        previewCtrl.isVisible() === false && previewPanel.style.display === 'none');
    previewCtrl.destroy();
    check('destroy ينظف iframe ويزيل مستمعي الرسائل والنقر',
        previewDom.container.innerHTML === '' &&
        !previewDom.winListeners.message &&
        !previewDom.listeners.click &&
        previewCtrl.sendDesign(designA) === false);

    // ================= 13) النشر إلى published + auditLogs (5B) =================
    check('validateBrandingConfig متاحة للتحقق النهائي قبل النشر',
        typeof validateBrandingConfig === 'function' &&
        validateBrandingConfig(resetConfigToTemplate('luxury', templateRegistry)).valid === true &&
        validateBrandingConfig({ templateId: 'luxury' }).valid === false);
    const publishConfig = resetConfigToTemplate('luxury', templateRegistry);
    publishConfig.theme.primary = '#123ABC';
    const existingPublished = {
        templateId: 'coffee-house',
        templateVersion: 1,
        theme: { primary: '#000000' }
    };
    const publishMock = createPublishMockDb({
        publishedByTenant: { 'rest-11': existingPublished }
    });
    const publishResult = await publishDesign(publishMock.db, 'rest-11', publishConfig, {
        userId: 'owner-uid-1',
        auditId: 'audit-1'
    });
    const publishedWrite = publishMock.calls.writes.find(w => w.path === PUBLISHED_DOCUMENT_PATH('rest-11'));
    const auditWrite = publishMock.calls.writes.find(w => w.path === AUDIT_LOGS_COLLECTION_PATH('rest-11') + '/audit-1');
    check('publishDesign يكتب إلى branding/published و auditLogs فقط (لا draft)',
        publishMock.calls.writes.length === 2 &&
        !!publishedWrite && !!auditWrite &&
        !publishMock.calls.writes.some(w => w.path.endsWith('/branding/draft')) &&
        PUBLISHED_DOCUMENT_PATH('rest-11') === 'tenants/rest-11/branding/published' &&
        AUDIT_LOGS_COLLECTION_PATH('rest-11') === 'tenants/rest-11/auditLogs');
    check('publishDesign يقرأ published الحالي لتسجيل before',
        publishMock.calls.reads.includes('tenants/rest-11/branding/published'));
    check('حمولة published تحتوي الحالة الحالية + createdAt/by مع merge',
        publishedWrite.options && publishedWrite.options.merge === true &&
        publishedWrite.data.templateId === 'luxury' &&
        publishedWrite.data.templateVersion === 1 &&
        publishedWrite.data.theme.primary === '#123ABC' &&
        THEME_KEYS.every(k => typeof publishedWrite.data.theme[k] === 'string') &&
        VISIBILITY_KEYS.every(k => typeof publishedWrite.data.visibility[k] === 'boolean') &&
        publishedWrite.data.layout.headerStyle === 'compact' &&
        publishedWrite.data.layout.products.maxWidth === 460 &&
        publishedWrite.data.createdAt === 'SERVER_TS' &&
        publishedWrite.data.by === 'owner-uid-1' &&
        publishResult.published.createdAt === 'SERVER_TS' &&
        !Object.prototype.hasOwnProperty.call(publishedWrite.data, 'style'));
    check('سجل auditLogs يحتوي action/before/after/userId/timestamp',
        auditWrite.data.action === AUDIT_ACTIONS.PUBLISH_DESIGN &&
        auditWrite.data.action === 'publish-design' &&
        JSON.stringify(auditWrite.data.before) === JSON.stringify(existingPublished) &&
        JSON.stringify(auditWrite.data.after) === JSON.stringify(publishResult.published) &&
        auditWrite.data.userId === 'owner-uid-1' &&
        auditWrite.data.timestamp === 'SERVER_TS' &&
        publishResult.auditId === 'audit-1');

    // published غير موجود مسبقاً: before=null
    const firstPublishMock = createPublishMockDb();
    const firstPublish = await publishDesign(firstPublishMock.db, 'rest-13', publishConfig, {
        userId: 'owner-uid-2',
        auditId: 'audit-2'
    });
    const firstAudit = firstPublishMock.calls.writes.find(w => w.path.endsWith('/auditLogs/audit-2'));
    check('أول نشر لمطعم: before=null و by/userId من options',
        firstAudit.data.before === null &&
        firstAudit.data.userId === 'owner-uid-2' &&
        firstPublish.published.by === 'owner-uid-2');

    // validateBrandingConfig يمنع النشر قبل أي كتابة
    const invalidMock = createPublishMockDb();
    let invalidRejected = null;
    try {
        await publishDesign(invalidMock.db, 'rest-14', { templateId: 'luxury' }, { userId: 'u' });
    } catch (err) { invalidRejected = err; }
    check('publishDesign يرفض التصميم غير الصالح عبر validateBrandingConfig دون كتابة',
        invalidRejected && invalidRejected.code === 'validation-failed' &&
        Array.isArray(invalidRejected.errors) && invalidRejected.errors.length > 0 &&
        invalidMock.calls.writes.length === 0);

    // permission-denied على published: لا auditLogs
    const deniedPublishMock = createPublishMockDb({
        denySetPaths: ['tenants/rest-15/branding/published']
    });
    let deniedPublishErr = null;
    try {
        await publishDesign(deniedPublishMock.db, 'rest-15', publishConfig, { userId: 'u', auditId: 'a' });
    } catch (err) { deniedPublishErr = err; }
    check('permission-denied على published يمنع كتابة auditLogs ويعيد الخطأ',
        isPermissionDeniedError(deniedPublishErr) &&
        !deniedPublishErr.publishedWritten &&
        deniedPublishMock.calls.writes.length === 1 &&
        deniedPublishMock.calls.writes[0].path === 'tenants/rest-15/branding/published');

    // فشل auditLogs بعد نجاح published
    const auditFailMock = createPublishMockDb({ failAudit: true });
    let auditFailErr = null;
    try {
        await publishDesign(auditFailMock.db, 'rest-16', publishConfig, { userId: 'u', auditId: 'a' });
    } catch (err) { auditFailErr = err; }
    check('فشل auditLogs بعد نشر published يُعلَّم بـ auditFailed/publishedWritten',
        isPermissionDeniedError(auditFailErr) &&
        auditFailErr.auditFailed === true &&
        auditFailErr.publishedWritten === true &&
        auditFailMock.calls.writes.length === 2);

    // ================= 14) ربط المحرر بالمعاينة والنشر (5B) =================
    const editorMock = createPublishMockDb();
    const editorContainer = createFakeContainer();
    const editorToasts = [];
    const previewSpy = {
        designs: [],
        visible: false,
        showCalls: 0,
        sendDesign(design) { this.designs.push(JSON.parse(JSON.stringify(design))); return true; },
        setVisible(v) { this.visible = !!v; this.showCalls++; return this.visible; }
    };
    const editorCtrl = initialize(editorContainer, {
        tenantId: 'rest-12',
        db: editorMock.db,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        preview: previewSpy,
        userId: 'owner-uid-3',
        toast: (msg, type) => editorToasts.push({ msg, type })
    });
    await editorCtrl.ready;
    check('تهيئة المحرر ترسل التصميم الأولي إلى المعاينة (sendDesign)',
        previewSpy.designs.length >= 1 &&
        previewSpy.designs[previewSpy.designs.length - 1].templateId === 'legacy');
    const beforePreviewCount = previewSpy.designs.length;
    editorCtrl.getModel().setField('theme.primary', '#445566');
    const lastSent = previewSpy.designs[previewSpy.designs.length - 1];
    check('أي تغيير في أي حقل يرسل التصميم فوراً إلى المعاينة',
        previewSpy.designs.length === beforePreviewCount + 1 &&
        lastSent.theme.primary === '#445566');
    editorCtrl.getModel().setField('layout.header.height', 250);
    editorCtrl.getModel().setField('visibility.showOffers', false);
    const latestSent = previewSpy.designs[previewSpy.designs.length - 1];
    check('تغيير الأبعاد والظهور يرسل أيضاً إلى المعاينة',
        latestSent.layout.header.height === 250 &&
        latestSent.visibility.showOffers === false);
    const showCallsBefore = previewSpy.showCalls;
    editorCtrl.showPreview();
    check('زر/إجراء المعاينة يُظهر اللوحة الجانبية ويرسل التصميم الحالي',
        previewSpy.visible === true && previewSpy.showCalls === showCallsBefore + 1 &&
        previewSpy.designs[previewSpy.designs.length - 1].layout.header.height === 250);
    const publishToastBefore = editorToasts.length;
    const ctrlPublishResult = await editorCtrl.publish();
    const ctrlPublishedWrite = editorMock.calls.writes.find(w => w.path === PUBLISHED_DOCUMENT_PATH('rest-12'));
    const ctrlAuditWrite = editorMock.calls.writes.find(w => w.path.startsWith('tenants/rest-12/auditLogs/'));
    check('publish من المحرر يكتب published + auditLogs ويستخدم userId',
        !!ctrlPublishResult && !!ctrlPublishedWrite && !!ctrlAuditWrite &&
        ctrlPublishedWrite.data.theme.primary === '#445566' &&
        ctrlPublishedWrite.data.layout.header.height === 250 &&
        ctrlPublishedWrite.data.by === 'owner-uid-3' &&
        ctrlAuditWrite.data.action === 'publish-design' &&
        ctrlAuditWrite.data.userId === 'owner-uid-3' &&
        editorMock.calls.writes.every(w => !w.path.endsWith('/branding/draft')));
    check('بعد النشر: dirty=false والمصدر published ورسالة نجاح',
        editorCtrl.isDirty() === false &&
        editorCtrl.getSource() === 'published' &&
        editorToasts.slice(publishToastBefore).some(t => t.type === 'success') &&
        editorContainer.innerHTML.includes('data-be-action="publish"') &&
        !/data-be-action="publish"[^>]*disabled/.test(editorContainer.innerHTML));
    const writesBeforeInvalidPublish = editorMock.calls.writes.length;
    editorCtrl.getModel().setField('theme.primary', '#zzzzzz');
    const invalidCtrlPublish = await editorCtrl.publish();
    check('publish من المحرر يرفض الحقول غير الصالحة دون كتابة',
        invalidCtrlPublish === null &&
        editorMock.calls.writes.length === writesBeforeInvalidPublish &&
        editorToasts[editorToasts.length - 1].type === 'error');
    editorCtrl.destroy();
    check('destroy بعد 5B يزيل اشتراك النموذج أيضاً',
        editorContainer.innerHTML === '' &&
        !editorContainer._listeners.click &&
        !editorContainer._listeners.input &&
        !editorContainer._listeners.change);

    // permission-denied عند النشر من الواجهة: رسالة واضحة دون رمي
    const deniedEditorMock = createPublishMockDb({
        denySetPaths: ['tenants/rest-17/branding/published', 'tenants/rest-17/branding/draft']
    });
    const deniedEditorToasts = [];
    const deniedEditorCtrl = initialize(createFakeContainer(), {
        tenantId: 'rest-17',
        db: deniedEditorMock.db,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        userId: 'owner-uid-4',
        toast: (msg, type) => deniedEditorToasts.push({ msg, type })
    });
    await deniedEditorCtrl.ready;
    const deniedEditorPublish = await deniedEditorCtrl.publish();
    check('publish من الواجهة مع permission-denied يعرض رسالة لطيفة ولا يرمي',
        deniedEditorPublish === null &&
        deniedEditorToasts.some(t => t.type === 'error' && /permission-denied/.test(t.msg)) &&
        deniedEditorCtrl.isDirty() === false);
    deniedEditorCtrl.destroy();

    // ================= 14) المرحلة 5C: التدفق الكامل =================
    // editor (قيم افتراضية) -> تغيير لون -> قالب luxury -> حفظ draft
    // -> إعادة تهيئة (إعادة تحميل) -> تعديل غير محفوظ -> نشر published + auditLogs
    // -> قراءة r/index.html العادية (loadDesign + readBranding published)
    // -> تعديل غير محفوظ بعد النشر لا يمس published ولا الوضع الطبيعي.
    const flowMock = createPublishMockDb();
    const flowPreview = {
        designs: [],
        visible: true,
        sendDesign(design) { this.designs.push(JSON.parse(JSON.stringify(design))); return true; },
        setVisible(v) { this.visible = !!v; return this.visible; }
    };
    const flowContainer = createFakeContainer();
    const flowToasts = [];
    const flowCtrl = initialize(flowContainer, {
        tenantId: 'rest-5c',
        db: flowMock.db,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        preview: flowPreview,
        user: { uid: 'owner-5c', role: 'owner', active: true },
        role: 'owner',
        userId: 'owner-5c',
        toast: (msg, type) => flowToasts.push({ msg, type })
    });
    await flowCtrl.ready;
    check('5C: فتح المحرر يحمّل القيم الافتراضية من القالب (legacy) ويرسلها للمعاينة',
        flowCtrl.accessDenied === false &&
        flowCtrl.getConfig().templateId === 'legacy' &&
        flowCtrl.getConfig().theme.primary === DESIGN_DEFAULTS.theme.primary &&
        flowCtrl.getConfig().layout.headerStyle === 'cover' &&
        flowCtrl.isDirty() === false &&
        flowPreview.designs.length >= 1 &&
        flowPreview.designs[flowPreview.designs.length - 1].templateId === 'legacy');

    const designsBeforeColor = flowPreview.designs.length;
    flowCtrl.getModel().setField('theme.primary', '#A1B2C3');
    check('5C: تغيير اللون يحدّث المعاينة فوراً ويرسل التصميم الجديد',
        flowPreview.designs.length === designsBeforeColor + 1 &&
        flowPreview.designs[flowPreview.designs.length - 1].theme.primary === '#A1B2C3' &&
        flowCtrl.isDirty() === true &&
        flowCtrl.getConfig().theme.primary === '#A1B2C3');

    const designsBeforeTemplate = flowPreview.designs.length;
    flowCtrl.getModel().setTemplate('luxury');
    const luxuryPreviewDesign = flowPreview.designs[flowPreview.designs.length - 1];
    check('5C: التحويل إلى القالب luxury يحدّث المعاينة بالكامل بقيم القالب وتخطيطه',
        flowPreview.designs.length === designsBeforeTemplate + 1 &&
        luxuryPreviewDesign.templateId === 'luxury' &&
        luxuryPreviewDesign.theme.primary === '#D4A961' &&
        luxuryPreviewDesign.typography.headingWeight === 900 &&
        luxuryPreviewDesign.layout.headerStyle === 'compact' &&
        luxuryPreviewDesign.layout.categoriesStyle === 'vertical' &&
        luxuryPreviewDesign.layout.productsStyle === 'list' &&
        luxuryPreviewDesign.layout.products.maxWidth === 460 &&
        luxuryPreviewDesign.layout.cartStyle === 'floating' &&
        flowCtrl.getConfig().layout.header.height === 190);

    // تعديلان فوق قيم القالب ثم حفظ المسودة
    flowCtrl.getModel().setField('theme.primary', '#123456');
    flowCtrl.getModel().setField('layout.header.height', 250);
    const writesBefore5cDraft = flowMock.calls.writes.length;
    const saved5cDraft = await flowCtrl.saveDraft();
    const draft5cWrites = flowMock.calls.writes.slice(writesBefore5cDraft);
    check('5C: «حفظ مسودة» يكتب branding/draft فقط بالقيم المعدلة (لا published ولا auditLogs)',
        !!saved5cDraft &&
        draft5cWrites.length === 1 &&
        draft5cWrites[0].path === 'tenants/rest-5c/branding/draft' &&
        draft5cWrites[0].options && draft5cWrites[0].options.merge === true &&
        draft5cWrites[0].data.templateId === 'luxury' &&
        draft5cWrites[0].data.theme.primary === '#123456' &&
        draft5cWrites[0].data.layout.header.height === 250 &&
        draft5cWrites[0].data.updatedAt === 'SERVER_TS' &&
        !draft5cWrites.some(w => w.path.includes('/branding/published') || w.path.includes('/auditLogs')) &&
        flowCtrl.isDirty() === false && flowCtrl.getSource() === 'draft');

    // إعادة تحميل الصفحة: controller جديد على نفس قاعدة البيانات يقرأ draft
    const reloadPreview = {
        designs: [],
        visible: true,
        sendDesign(design) { this.designs.push(JSON.parse(JSON.stringify(design))); return true; },
        setVisible(v) { this.visible = !!v; return this.visible; }
    };
    const reloadContainer = createFakeContainer();
    const reloadToasts = [];
    const reloadCtrl = initialize(reloadContainer, {
        tenantId: 'rest-5c',
        db: flowMock.db,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        preview: reloadPreview,
        user: { uid: 'owner-5c', role: 'owner', active: true },
        role: 'owner',
        userId: 'owner-5c',
        toast: (msg, type) => reloadToasts.push({ msg, type })
    });
    await reloadCtrl.ready;
    check('5C: إعادة تحميل الصفحة/تهيئة المحرر تُظهر المسودة (luxury + اللون + الارتفاع)',
        reloadCtrl.getConfig().templateId === 'luxury' &&
        reloadCtrl.getConfig().theme.primary === '#123456' &&
        reloadCtrl.getConfig().layout.header.height === 250 &&
        reloadCtrl.getSource() === 'draft' &&
        reloadCtrl.isDirty() === false &&
        reloadPreview.designs.length >= 1 &&
        reloadPreview.designs[reloadPreview.designs.length - 1].theme.primary === '#123456');

    // تعديل غير محفوظ قبل النشر: لا ينشئ published ولا يغيّر الوضع الطبيعي
    const writesBeforeUnsaved = flowMock.calls.writes.length;
    reloadCtrl.getModel().setField('theme.primary', '#445566');
    const normalBeforePublish = await readBranding(flowMock.db, 'rest-5c', 'published');
    check('5C: تعديل غير محفوظ في المحرر لا يؤثر على branding/published ولا على r/index.html العادي',
        normalBeforePublish === null &&
        reloadCtrl.isDirty() === true &&
        reloadPreview.designs[reloadPreview.designs.length - 1].theme.primary === '#445566' &&
        flowMock.calls.writes.length === writesBeforeUnsaved);

    // النشر: published + auditLogs (ودون draft)
    const writesBefore5cPublish = flowMock.calls.writes.length;
    const published5c = await reloadCtrl.publish();
    const publish5cWrites = flowMock.calls.writes.slice(writesBefore5cPublish);
    const pub5cWrite = publish5cWrites.find(w => w.path === 'tenants/rest-5c/branding/published');
    const audit5cWrite = publish5cWrites.find(w => w.path.startsWith('tenants/rest-5c/auditLogs/'));
    check('5C: «نشر» يكتب branding/published (createdAt/by) ثم auditLogs (publish-design/before/after/userId/timestamp)',
        !!published5c &&
        publish5cWrites.length === 2 &&
        !!pub5cWrite && !!audit5cWrite &&
        !publish5cWrites.some(w => w.path.endsWith('/branding/draft')) &&
        pub5cWrite.options && pub5cWrite.options.merge === true &&
        pub5cWrite.data.templateId === 'luxury' &&
        pub5cWrite.data.theme.primary === '#445566' &&
        pub5cWrite.data.layout.header.height === 250 &&
        pub5cWrite.data.createdAt === 'SERVER_TS' &&
        pub5cWrite.data.by === 'owner-5c' &&
        audit5cWrite.data.action === 'publish-design' &&
        audit5cWrite.data.before === null &&
        JSON.stringify(audit5cWrite.data.after) === JSON.stringify(pub5cWrite.data) &&
        audit5cWrite.data.userId === 'owner-5c' &&
        audit5cWrite.data.timestamp === 'SERVER_TS' &&
        reloadCtrl.isDirty() === false &&
        reloadCtrl.getSource() === 'published' &&
        reloadToasts.some(t => t.type === 'success'));

    // محاكاة r/index.html بدون preview: readBranding(published) ثم loadDesign
    async function getTenantDesignLikeR(db, tenantId) {
        let branding = null;
        try { branding = await readBranding(db, tenantId, 'published'); } catch (_) { return null; }
        if (!branding || typeof branding !== 'object') return null;
        const designSource = {};
        for (const key of ['templateId', 'templateVersion', 'theme', 'typography', 'layout', 'visibility']) {
            if (key in branding) designSource[key] = branding[key];
        }
        return Object.keys(designSource).length ? designSource : null;
    }
    const normalLoad5c = await loadDesign({
        tenantId: 'rest-5c',
        getTenantDesign: () => getTenantDesignLikeR(flowMock.db, 'rest-5c')
    });
    check('5C: فتح r/index.html?tenant=X بدون preview يعرض التصميم المنشور الجديد من branding/published',
        normalLoad5c.ok === true &&
        normalLoad5c.templateId === 'luxury' &&
        normalLoad5c.design.templateId === 'luxury' &&
        normalLoad5c.design.theme.primary === '#445566' &&
        normalLoad5c.design.layout.headerStyle === 'compact' &&
        normalLoad5c.design.layout.header.height === 250 &&
        normalLoad5c.design.layout.products.maxWidth === 460 &&
        normalLoad5c.design.layout.cartStyle === 'floating' &&
        typeof normalLoad5c.design.style === 'string' &&
        normalLoad5c.design.style.includes('template-luxury'));

    // تعديل غير محفوظ بعد النشر: المعاينة تتغير، لكن published/الوضع الطبيعي يبقيان كما هما
    const writesAfter5cPublish = flowMock.calls.writes.length;
    reloadCtrl.getModel().setField('theme.primary', '#FF0000');
    const normalAfterUnsaved = await readBranding(flowMock.db, 'rest-5c', 'published');
    const normalLoadAfterUnsaved = await loadDesign({
        tenantId: 'rest-5c',
        getTenantDesign: () => getTenantDesignLikeR(flowMock.db, 'rest-5c')
    });
    check('5C: تعديل غير محفوظ بعد النشر لا يغيّر published ولا r/index.html العادي (فقط المعاينة)',
        reloadPreview.designs[reloadPreview.designs.length - 1].theme.primary === '#FF0000' &&
        reloadCtrl.isDirty() === true &&
        normalAfterUnsaved.theme.primary === '#445566' &&
        normalLoadAfterUnsaved.design.theme.primary === '#445566' &&
        flowMock.calls.writes.length === writesAfter5cPublish);
    reloadCtrl.destroy();
    flowCtrl.destroy();

    // ================= 15) المرحلة 5C: اختبارات الأمان =================
    check('5C أمان: canManageBranding يسمح للمالك النشط فقط',
        canManageBranding({ role: 'owner', active: true }) === true &&
        canManageBranding({ role: 'owner' }) === true &&
        canManageBranding({ role: 'manager', active: true, tenantId: 't1' }) === false &&
        canManageBranding({ role: 'owner', active: false }) === false &&
        canManageBranding(null) === false &&
        canManageBranding(undefined) === false);

    const securityConfig = resetConfigToTemplate('luxury', templateRegistry);
    securityConfig.theme.primary = '#123ABC';
    const invalidUserIdCases = [
        ['مفقود', undefined],
        ['فارغ', ''],
        ['مسافات فقط', '   '],
        ['رقم', 123],
        ['null', null],
        ['كائن', {}],
        ['محارف تحكم', 'bad\nid'],
        ['أطول من 200', 'u'.repeat(201)]
    ];
    let invalidUserIdRejected = true;
    for (const [label, value] of invalidUserIdCases) {
        const secMock = createPublishMockDb();
        const opts = label === 'مفقود' ? {} : { userId: value };
        let secErr = null;
        try {
            await publishDesign(secMock.db, 'rest-sec', securityConfig, opts);
        } catch (err) { secErr = err; }
        const ok = !!secErr && secErr.code === 'invalid-user-id' &&
            secMock.calls.writes.length === 0 &&
            secMock.calls.reads.length === 0 &&
            secMock.calls.docs.length === 0;
        if (!ok) {
            invalidUserIdRejected = false;
            console.log('  FAIL detail invalid userId:', label, secErr && secErr.code, secMock.calls);
        }
    }
    check('5C أمان: publishDesign يرفض userId المفقود/غير الصالح قبل أي قراءة أو كتابة (8 حالات)',
        invalidUserIdRejected);

    const forbiddenPublishCases = [
        ['role=manager', { userId: 'mgr-1', role: 'manager' }],
        ['user=manager غير نشط', { userId: 'x', user: { role: 'manager', active: false } }],
        ['user=owner غير نشط', { userId: 'x', user: { role: 'owner', active: false } }]
    ];
    let managerPublishRejected = true;
    for (const [label, opts] of forbiddenPublishCases) {
        const secMock = createPublishMockDb();
        let secErr = null;
        try {
            await publishDesign(secMock.db, 'rest-sec', securityConfig, opts);
        } catch (err) { secErr = err; }
        const ok = !!secErr && secErr.code === 'forbidden' &&
            secMock.calls.writes.length === 0 &&
            secMock.calls.reads.length === 0 &&
            secMock.calls.docs.length === 0;
        if (!ok) {
            managerPublishRejected = false;
            console.log('  FAIL detail forbidden publish:', label, secErr && secErr.code, secMock.calls);
        }
    }
    check('5C/6: publishDesign يرفض كتابة published بصلاحية مدير/مالك غير نشط دون أي قراءة أو كتابة (3 حالات)',
        managerPublishRejected);

    // المدير النشط (scope: 'manager') مسموح له بنشر التصميم (مرحلة 6) مع userId صحيح
    const managerPublishMock = createPublishMockDb();
    let managerPublishOk = null;
    try {
        managerPublishOk = await publishDesign(managerPublishMock.db, 'rest-sec', securityConfig, {
            userId: 'mgr-1',
            user: { role: 'manager', active: true, tenantId: 'rest-sec' }
        });
    } catch (_) { managerPublishOk = null; }
    check('5C/6: publishDesign يسمح للمدير النشط مع userId صحيح ويكتب published + auditLogs',
        !!managerPublishOk &&
        managerPublishMock.calls.writes.length === 2 &&
        managerPublishMock.calls.writes.some(w => w.path === 'tenants/rest-sec/branding/published'));

    const ownerSecurityMock = createPublishMockDb();
    let ownerSecurityResult = null;
    try {
        ownerSecurityResult = await publishDesign(ownerSecurityMock.db, 'rest-sec', securityConfig, {
            userId: 'owner-sec',
            role: 'owner',
            user: { uid: 'owner-sec', role: 'owner', active: true }
        });
    } catch (_) { ownerSecurityResult = null; }
    check('5C أمان: publishDesign يسمح للمالك النشط مع userId صحيح ويكتب published + auditLogs',
        !!ownerSecurityResult &&
        ownerSecurityMock.calls.writes.length === 2 &&
        ownerSecurityMock.calls.writes.some(w => w.path === 'tenants/rest-sec/branding/published') &&
        ownerSecurityMock.calls.writes.some(w => w.path.startsWith('tenants/rest-sec/auditLogs/')));

    // منع فتح المحرر لمدير المطعم (منع الواجهة)
    const managerUiCases = [
        ['role=manager', { role: 'manager', userId: 'mgr-1' }],
        ['user=manager غير نشط', { user: { uid: 'mgr-1', role: 'manager', active: false, tenantId: 'rest-sec' }, userId: 'mgr-1' }],
        ['owner معطّل', { role: 'owner', user: { uid: 'owner-x', role: 'owner', active: false }, userId: 'owner-x' }]
    ];
    let managerUiBlocked = true;
    for (const [label, authOpts] of managerUiCases) {
        const secMock = createPublishMockDb();
        const secContainer = createFakeContainer();
        const secPreview = {
            designs: [],
            sendDesign(d) { this.designs.push(d); return true; },
            setVisible() { return false; }
        };
        const secCtrl = initialize(secContainer, {
            tenantId: 'rest-sec',
            db: secMock.db,
            templateRegistry,
            defaults: DESIGN_DEFAULTS,
            preview: secPreview,
            toast: () => {},
            ...authOpts
        });
        const readyValue = await secCtrl.ready;
        const saveValue = await secCtrl.saveDraft();
        const publishValue = await secCtrl.publish();
        const blocked = secCtrl.accessDenied === true &&
            readyValue === null &&
            saveValue === null &&
            publishValue === null &&
            secCtrl.isDirty() === false &&
            secCtrl.getConfig() === null &&
            secCtrl.getModel() === null &&
            secCtrl.showPreview() === false &&
            secMock.calls.docs.length === 0 &&
            secMock.calls.reads.length === 0 &&
            secMock.calls.writes.length === 0 &&
            secPreview.designs.length === 0 &&
            secContainer.innerHTML.includes('data-be-shell') &&
            secContainer.innerHTML.includes('متاح لمالك المنصة فقط') &&
            !secContainer.innerHTML.includes('data-be-form') &&
            !secContainer.innerHTML.includes('data-be-action="publish"');
        if (!blocked) {
            managerUiBlocked = false;
            console.log('  FAIL detail manager UI:', label, {
                accessDenied: secCtrl.accessDenied, readyValue, saveValue, publishValue,
                docs: secMock.calls.docs.length, writes: secMock.calls.writes.length,
                previewDesigns: secPreview.designs.length, html: secContainer.innerHTML.slice(0, 300)
            });
        }
        secCtrl.destroy();
        if (secContainer.innerHTML !== '') managerUiBlocked = false;
    }
    check('5C/6: initialize يمنع فتح المحرر لمدير غير نشط/المالك غير نشط دون قراءة/كتابة/معاينة (3 حالات)',
        managerUiBlocked);

    // المرحلة 6: scope:'manager' مع مدير نشط يسمح فتح المحرر (واجهة المسؤول عن القيود)
    {
        const okContainer = createFakeContainer();
        const okPreview = { designs: [], sendDesign() { return true; }, setVisible() { return false; } };
        const okMock = createPublishMockDb();
        const okCtrl = initialize(okContainer, {
            tenantId: 'rest-sec',
            db: okMock.db,
            templateRegistry,
            defaults: DESIGN_DEFAULTS,
            preview: okPreview,
            scope: 'manager',
            user: { role: 'manager', active: true, tenantId: 'rest-sec' },
            userId: 'mgr-1'
        });
        const okReady = await okCtrl.ready;
        check('5C/6: initialize مع scope=manager ومدير نشط يفتح المحرر (accessDenied=false)', okCtrl.accessDenied === false && okReady !== null);
        okCtrl.destroy();
    }

    // النشر من الواجهة دون userId صحيح: رسالة واضحة دون كتابة
    const noUserIdMock = createPublishMockDb();
    const noUserIdToasts = [];
    const noUserIdCtrl = initialize(createFakeContainer(), {
        tenantId: 'rest-sec',
        db: noUserIdMock.db,
        templateRegistry,
        defaults: DESIGN_DEFAULTS,
        user: { uid: 'owner-sec', role: 'owner', active: true },
        role: 'owner',
        toast: (msg, type) => noUserIdToasts.push({ msg, type })
    });
    await noUserIdCtrl.ready;
    const noUserIdWritesBefore = noUserIdMock.calls.writes.length;
    const noUserIdPublish = await noUserIdCtrl.publish();
    check('5C أمان: «نشر» من المحرر دون userId صحيح يُرفض برسالة واضحة دون أي كتابة',
        noUserIdPublish === null &&
        noUserIdMock.calls.writes.length === noUserIdWritesBefore &&
        noUserIdToasts.some(t => t.type === 'error' && /userId|معرّف المستخدم/.test(t.msg)) &&
        noUserIdCtrl.isDirty() === false);
    noUserIdCtrl.destroy();

    // ================= المرحلة 6: فرض صلاحيات scope:'manager' في النموذج =================
    {
        const perms = { allowTemplateSelection: false, allowedColorKeys: ['primary'], allowVisibilityToggle: false };
        const mgrModel = createEditorModel({ templateRegistry, defaults: DESIGN_DEFAULTS, scope: 'manager', permissions: perms });
        check('6: منع تغيير templateId عندما allowTemplateSelection=false', mgrModel.setField('templateId', 'luxury') === false);
        check('6: منع تعديل مفتاح لون غير في allowedColorKeys', mgrModel.setField('theme.secondary', '#ff0000') === false);
        check('6: منع تغيير الخطوط للمدير', mgrModel.setField('typography.fontFamily', 'Tajawal, sans-serif') === false);
        check('6: منع تغيير enums التخطيط للمدير', mgrModel.setField('layout.headerStyle', 'compact') === false);
        check('6: منع تغيير أبعاد التخطيط للمدير', mgrModel.setField('layout.header.height', 300) === false);
        check('6: منع تبديل toggles الظهور عندما allowVisibilityToggle=false', mgrModel.setField('visibility.showOffers', false) === false);
        const themeOk = mgrModel.setField('theme.primary', '#ff0000');
        check('6: السماح بتعديل المفتاح المسموح (primary)', themeOk !== false);

        // بافتراضية: allowedColorKeys = ['primary', 'secondary']
        const mgrModelDefault = createEditorModel({ templateRegistry, defaults: DESIGN_DEFAULTS, scope: 'manager' });
        check('6: بافتراضية يسمح بتعديل primary وsecondary فقط', mgrModelDefault.setField('theme.primary', '#ff0000') !== false && mgrModelDefault.setField('theme.secondary', '#00ff00') !== false && mgrModelDefault.setField('theme.background', '#000000') === false);
    }

    // ================= المرحلة 6: ربط مربع المدير في manager/index.html وadmin/index.html =================
    {
        const mgrHtml = fs.readFileSync(path.join(repoRoot, 'manager', 'index.html'), 'utf8');
        check('6: manager/index.html يحتوي على لوحة حالة المنيو والقالب وآخر تعديل',
            mgrHtml.includes('id="mgrMenuStatus"') && mgrHtml.includes('id="mgrTemplateName"') && mgrHtml.includes('id="mgrModifiedAt"'));
        check('6: manager/index.html يحتوي على تخصيص التصميم بمحرر scope=manager',
            mgrHtml.includes('initBrandingEditor') && mgrHtml.includes("scope: isManager ? 'manager' : 'owner'"));
        const adminHtml = fs.readFileSync(path.join(repoRoot, 'admin', 'index.html'), 'utf8');
        check('6: admin/index.html يحتوي على تبويب صلاحيات المدير',
            adminHtml.includes('data-mtab="permissions"') && adminHtml.includes('id="manage-pane-permissions"') && adminHtml.includes('settings/permissions'));
        check('6: admin/index.html يحتوي على حقول allowTemplateSelection وallowedColorKeys وallowCoverUpload/allowLogoUpload/allowVisibilityToggle',
            adminHtml.includes('allowTemplateSelection') && adminHtml.includes('allowCoverUpload') && adminHtml.includes('allowLogoUpload') && adminHtml.includes('allowVisibilityToggle'));
    }

    console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
    console.error('خطأ في self-check:', err);
    process.exitCode = 1;
});
