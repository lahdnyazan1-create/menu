// ============================================================
//  self-check للوحدات الجديدة في الطبقتين:
//    js/templates/*  و js/branding/*  و js/features/*
//  شغّله بـ: node js/templates/self-check.mjs
// ============================================================
import {
    validateBrandingConfig,
    normalizeConfig,
    DESIGN_DEFAULTS
} from './template-schema.js';
import { getTemplate, listTemplates } from './template-registry.js';
import { resolveDesign, resolveDesignForTenant, mergeDesigns } from './template-resolver.js';
import { loadDesign } from './template-loader.js';
import {
    sanitizeIdentity,
    mergeTenantIdentity,
    readBranding,
    saveBranding,
    getTenantIdentity
} from '../branding/branding-service.js';
import { listFeatures } from '../features/feature-registry.js';
import { isFeatureEnabled, isAllowedFeature, getEnabledFeatures } from '../features/feature-access.js';

let passed = 0;
let failed = 0;

function check(name, condition) {
    if (condition) { passed++; console.log(`PASS  ${name}`); }
    else { failed++; console.log(`FAIL  ${name}`); }
}

function createMockDb(store) {
    return {
        doc: (...segs) => ({
            get: async () => {
                const key = segs.join('/');
                const data = store[key];
                return { exists: () => data !== undefined, data: () => data };
            },
            set: async (data) => { store[segs.join('/')] = data; }
        })
    };
}

async function main() {
    // ---- schema: validateBrandingConfig ----
    const missing = validateBrandingConfig({});
    check('validateBrandingConfig({}) يرجع valid=false', missing.valid === false);
    check('validateBrandingConfig({}) يحتوي على أخطاء', missing.errors.length > 0);

    const complete = normalizeConfig();
    const completeCheck = validateBrandingConfig(complete);
    check('validateBrandingConfig(normalizeConfig()) يرجع valid=true', completeCheck.valid === true);

    // ---- schema: normalizeConfig ----
    const partial = normalizeConfig({ theme: { primary: '#123456' } });
    check('normalizeConfig يستبدل primary بقيمة مخصصة', partial.theme.primary === '#123456');
    check('normalizeConfig يحافظ على background الافتراضي', partial.theme.background === '#f5f6fa');
    check('normalizeConfig(null) يعيد القيم الافتراضية', normalizeConfig(null).templateId === 'legacy');

    // ---- registry ----
    check('القالب الافتراضي legacy مسجل', getTemplate('legacy') !== null);
    check('listTemplates يحتوي على legacy', listTemplates().some(t => t.id === 'legacy'));

    // ---- resolver: merge وتخصيص المطاعم ----
    const withTenant = resolveDesign({
        templateId: 'legacy',
        tenantDesign: { theme: { primary: '#ff0000' } }
    });
    check('تخصيص المطاعم يطغى على القالب (primary)', withTenant.theme.primary === '#ff0000');
    check('تخصيص المطاعم لا يحذف بقية القيم (background)', withTenant.theme.background === '#f5f6fa');

    const merged = mergeDesigns({ a: 1, theme: { x: 1 } }, { b: 2, theme: { y: 2 } });
    check('mergeDesigns يحافظ على الحقول غير المعرّفة', merged.a === 1 && merged.b === 2);
    check('mergeDesigns يدمج الأقسام', merged.theme.x === 1 && merged.theme.y === 2);

    const resolvedForTenant = await resolveDesignForTenant({
        tenantId: 't1',
        getTenantDesign: async () => ({ layout: { header: { height: 999 } } })
    });
    check('resolveDesignForTenant يطبق تخصيص المطاعم (layout.header.height)', resolvedForTenant.layout.header.height === 999);
    check('resolveDesignForTenant يحافظ على القيم الافتراضية الأخرى', resolvedForTenant.layout.cart.bottom === 20);

    // ---- loader: fallback عند الفشل أو عدم الوجود ----
    const missingTemplate = await loadDesign({ templateId: 'nope' });
    check('loadDesign بقالب غير موجود يعيد ok=false', missingTemplate.ok === false);
    check('loadDesign بقالب غير موجود يعيد الافتراضي', missingTemplate.design && missingTemplate.design.templateId === 'legacy');

    // tenantDesign.templateId='coffee-house' مع options.templateId='legacy' → يُحمَّل coffee-house
    const coffeeHouseDesign = await loadDesign({
        templateId: 'legacy',
        getTenantDesign: async () => ({ templateId: 'coffee-house' })
    });
    check('tenantDesign.templateId=coffee-house overrides options.templateId=legacy', coffeeHouseDesign.ok === true && coffeeHouseDesign.design.templateId === 'coffee-house');
    check('coffee-house مسجل في السجل', coffeeHouseDesign.design.theme.primary === '#6F4E37');

    // tenantDesign.templateId='nonexistent' → fallback إلى legacy + warning
    const badTemplateDesign = await loadDesign({
        templateId: 'legacy',
        getTenantDesign: async () => ({ templateId: 'nonexistent' })
    });
    check('tenantDesign.templateId غير مسجل → fallback إلى legacy', badTemplateDesign.ok === true && badTemplateDesign.design.templateId === 'legacy');
    check('tenantDesign.templateId غير مسجل → warning مسجلة', badTemplateDesign.warnings && badTemplateDesign.warnings.length > 0);

    // تبديل القالب عبر tenantDesign
    for (const tpl of ['luxury', 'dessert']) {
        const r = await loadDesign({
            templateId: 'legacy',
            getTenantDesign: async () => ({ templateId: tpl })
        });
        check(`tenantDesign.templateId=${tpl} يُحمَّل ${tpl}`, r.ok === true && r.design.templateId === tpl);
    }

    // ---- layout style enums (Phase 3) ----
    const legacyDesign = getTemplate('legacy').design;
    const coffeeDesign = getTemplate('coffee-house').design;
    const luxuryDesign = getTemplate('luxury').design;
    const dessertDesign = getTemplate('dessert').design;

    check('legacy تخطيط افتراضي cover/horizontal/grid/image-top/bottom-bar',
        legacyDesign.layout.headerStyle === 'cover' &&
        legacyDesign.layout.categoriesStyle === 'horizontal' &&
        legacyDesign.layout.productsStyle === 'grid' &&
        legacyDesign.layout.productCardStyle === 'image-top' &&
        legacyDesign.layout.cartStyle === 'bottom-bar');

    check('coffee-house: cover/horizontal/grid/image-top/bottom-bar',
        coffeeDesign.layout.headerStyle === 'cover' &&
        coffeeDesign.layout.categoriesStyle === 'horizontal' &&
        coffeeDesign.layout.productsStyle === 'grid' &&
        coffeeDesign.layout.productCardStyle === 'image-top' &&
        coffeeDesign.layout.cartStyle === 'bottom-bar');

    check('luxury: compact/vertical/list/image-side/floating',
        luxuryDesign.layout.headerStyle === 'compact' &&
        luxuryDesign.layout.categoriesStyle === 'vertical' &&
        luxuryDesign.layout.productsStyle === 'list' &&
        luxuryDesign.layout.productCardStyle === 'image-side' &&
        luxuryDesign.layout.cartStyle === 'floating');

    check('dessert: hero/segmented/grid/image-full/bottom-bar',
        dessertDesign.layout.headerStyle === 'hero' &&
        dessertDesign.layout.categoriesStyle === 'segmented' &&
        dessertDesign.layout.productsStyle === 'grid' &&
        dessertDesign.layout.productCardStyle === 'image-full' &&
        dessertDesign.layout.cartStyle === 'bottom-bar');

    check('luxury.productsStyle=list و coffee-house.productsStyle=grid',
        luxuryDesign.layout.productsStyle === 'list' && coffeeDesign.layout.productsStyle === 'grid');

    const layoutSignature = (d) => [
        d.layout.headerStyle, d.layout.categoriesStyle, d.layout.productsStyle,
        d.layout.productCardStyle, d.layout.cartStyle
    ].join('|');
    const sigCoffee = layoutSignature(coffeeDesign);
    const sigLuxury = layoutSignature(luxuryDesign);
    const sigDessert = layoutSignature(dessertDesign);
    check('تخطيط coffee-house يختلف عن luxury وعن dessert',
        sigCoffee !== sigLuxury && sigCoffee !== sigDessert);
    check('تخطيط luxury يختلف عن dessert (وليس تبديل ألوان)',
        sigLuxury !== sigDessert);
    check('luxury تخطيطه مختلف فعلياً عن legacy',
        sigLuxury !== layoutSignature(legacyDesign));
    check('dessert تخطيطه مختلف فعلياً عن legacy',
        sigDessert !== layoutSignature(legacyDesign));

    check('القوالب الثلاثة تحمل style CSS نصياً',
        [coffeeDesign, luxuryDesign, dessertDesign].every(d => typeof d.style === 'string' && d.style.length > 0));
    check('legacy بلا style مخصص (لا تغيير بصري)',
        legacyDesign.style === undefined || legacyDesign.style === '');
    check('القوالب الثلاثة تجتاز validateBrandingConfig',
        [coffeeDesign, luxuryDesign, dessertDesign].every(d => validateBrandingConfig(d).valid === true));

    const layoutDefaultsFilled = normalizeConfig({ layout: {} }).layout;
    check('normalizeConfig يملأ قيم layout الافتراضية',
        layoutDefaultsFilled.headerStyle === 'cover' &&
        layoutDefaultsFilled.categoriesStyle === 'horizontal' &&
        layoutDefaultsFilled.productsStyle === 'grid' &&
        layoutDefaultsFilled.productCardStyle === 'image-top' &&
        layoutDefaultsFilled.cartStyle === 'bottom-bar');

    const badLayoutConfig = normalizeConfig();
    badLayoutConfig.layout = { ...badLayoutConfig.layout, productsStyle: 'carousel' };
    const badLayoutResult = validateBrandingConfig(badLayoutConfig);
    check('validateBrandingConfig يرفض productsStyle خارج whitelist',
        badLayoutResult.valid === false && badLayoutResult.errors.some(e => e.includes('productsStyle')));
    const badLayoutNormalized = normalizeConfig({ layout: { productsStyle: 'carousel', headerStyle: 'hero' } }).layout;
    check('normalizeConfig يستبدل enum غير صالح بالافتراضي ويحفظ الصالح',
        badLayoutNormalized.productsStyle === 'grid' && badLayoutNormalized.headerStyle === 'hero');

    const withTenantDesign = await loadDesign({
        templateId: 'legacy',
        getTenantDesign: async () => ({ theme: { primary: '#00ff00' } })
    });
    check('loadDesign بنجاح مع تخصيص مطعم', withTenantDesign.ok === true);
    check('loadDesign يطبق تخصيص المطاعم', withTenantDesign.design.theme.primary === '#00ff00');

    // فشل getTenantDesign → fallback إلى القالب الافتراضي (ok:true)
    const failingTenant = await loadDesign({
        templateId: 'legacy',
        getTenantDesign: async () => { throw new Error('boom'); }
    });
    check('فشل getTenantDesign → loadDesign ok=true بالقالب الافتراضي', failingTenant.ok === true && failingTenant.design && failingTenant.design.templateId === 'legacy');

    // عدم وجود branding/published → resolver يستخدم defaults
    const noBrandingDesign = await resolveDesignForTenant({ tenantId: 'tX', getTenantDesign: async () => null });
    check('resolver بقالب null يعيد defaults', noBrandingDesign.theme.primary === '#b38f4f' && noBrandingDesign.templateId === 'legacy');

    // ---- branding: sanitizeIdentity و mergeTenantIdentity ----
    const sanitized = sanitizeIdentity({ name: 'x', evil: 'y', active: true, other: 1 });
    check('sanitizeIdentity يحتفظ بالحقول المعروفة فقط', sanitized.name === 'x' && sanitized.evil === undefined && sanitized.other === undefined);
    check('sanitizeIdentity يحتفظ بقيمة boolean للـ active', sanitized.active === true);

    const mergedIdentity = mergeTenantIdentity({ name: 'old', tagline: 't', extra: 'keep' }, { name: 'new' });
    check('mergeTenantIdentity يستبدل name بقيمة branding', mergedIdentity.name === 'new');
    check('mergeTenantIdentity يحافظ على حقول المطاعم القديمة', mergedIdentity.tagline === 't');
    check('mergeTenantIdentity يحافظ على الحقول غير المعروفة', mergedIdentity.extra === 'keep');

    // ---- branding: readBranding / saveBranding / getTenantIdentity ----
    const store = {};
    store['tenants/t1'] = { name: 'مطعم 1', tagline: 'قديم', currency: '₪' };
    const db = createMockDb(store);

    const saved = await saveBranding(db, 't1', { name: 'مطاعم جديد' }, 'published', { replace: false });
    check('saveBranding يحفظ الهوية المنظفة', saved.name === 'مطاعم جديد');
    const branding = await readBranding(db, 't1', 'published');
    check('readBranding يقرأ published', branding && branding.name === 'مطاعم جديد');
    const draftBranding = await readBranding(db, 't1', 'draft');
    check('readBranding بقالب draft غير موجود يعيد null', draftBranding === null);

    const identity = await getTenantIdentity(db, 't1');
    check('getTenantIdentity يدمج branding مع بيانات المطاعم', identity.name === 'مطاعم جديد' && identity.tagline === 'قديم');

    // ---- features ----
    // aliases التوافق القديمة
    check('isFeatureEnabled(orders) يتبع alias إلى onlineOrders', isFeatureEnabled('orders') === isFeatureEnabled('onlineOrders'));
    check('isFeatureEnabled(orders) false (onlineOrders optional)', isFeatureEnabled('orders') === false);
    check('isFeatureEnabled(qr) يتبع alias إلى qrCode', isFeatureEnabled('qr') === isFeatureEnabled('qrCode') && isFeatureEnabled('qr') === true);
    check('isFeatureEnabled(search) يتبع alias إلى digitalMenu', isFeatureEnabled('search') === isFeatureEnabled('digitalMenu') && isFeatureEnabled('search') === true);
    check('isFeatureEnabled(onlineOrders) بدون overrides يعيد false', isFeatureEnabled('onlineOrders') === false);
    check('isFeatureEnabled(showOffers) أصبحت غير معروفة (false)', isFeatureEnabled('showOffers') === false);
    check('isFeatureEnabled(ميزة غير معروفة) يعيد false', isFeatureEnabled('nope') === false);
    check('isAllowedFeature(orders) يعيد true (alias مسموح)', isAllowedFeature('orders') === true);
    check('isAllowedFeature(nope) يعيد false', isAllowedFeature('nope') === false);
    check('listFeatures يحتوي على 22 ميزة', listFeatures().length === 22);
    const enabledDefault = getEnabledFeatures({});
    check('getEnabledFeatures({}) يعيد المزايا Core فقط (10)', enabledDefault.length === 10 && enabledDefault.includes('digitalMenu') && !enabledDefault.includes('onlineOrders'));
    const enabledWithOverride = getEnabledFeatures({ onlineOrders: true });
    check('getEnabledFeatures({onlineOrders:true}) يضيف onlineOrders', enabledWithOverride.includes('onlineOrders') && enabledWithOverride.length === 11);
    console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
    console.error('خطأ في self-check:', err);
    process.exitCode = 1;
});
