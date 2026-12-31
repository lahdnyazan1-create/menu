// ============================================================
//  Lamsa E-Menu — نواة مستقلة لتحرير ونشر المنيو الإلكتروني
//  ------------------------------------------------------------
//  * لا تقرأ ولا تكتب أي بيانات تشغيلية (مبيعات/مخزون/محاسبة).
//  * مدخلاتها: أقسام، أصناف، أسعار، أحجام، إضافات، صور، ساعات،
//    لغات، هوية، قالب، SEO، ونطاق. ومخرجاتها نسخة منشورة عامة.
//  * تعمل بلا Desktop وبلا ترخيص وبلا قاعدة POS.
// ============================================================
import crypto from 'node:crypto';
import { canonicalJson, normalizePublishPayload } from './publishing-core.js';

const MAX_CATEGORIES = 200;
const MAX_ITEMS = 3000;
const HEX = /^#[0-9a-fA-F]{6}$/;
const SAFE_ID = /^[a-zA-Z0-9:_-]{1,80}$/;
const PUBLIC_PRODUCT_FIELDS = [
    'id', 'name', 'names', 'cat', 'categoryId', 'category', 'desc', 'description',
    'descEn', 'nameEn', 'badge', 'img', 'image', 'images', 'active', 'available',
    'soldOut', 'prices', 'price', 'hasSizes', 'sizes', 'hasExtras', 'extras',
    'options', 'optionGroups', 'modifiers', 'tags', 'order', 'unit', 'calories',
    'prepMinutes', 'allergens'
];

function text(value, max = 200) {
    return String(value ?? '').trim().slice(0, max);
}

function money(value) {
    if (value === '' || value === null || value === undefined) return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > 1_000_000) return null;
    return Math.round(number * 100) / 100;
}

function idText(value, fallback) {
    const raw = text(value, 80);
    return SAFE_ID.test(raw) ? raw : fallback;
}

function normalizeLanguages(value) {
    const allowed = ['ar', 'en', 'he'];
    const list = Array.isArray(value) ? value.map(item => String(item).toLowerCase()) : [];
    const clean = [...new Set(list.filter(item => allowed.includes(item)))];
    return clean.length ? clean : ['ar'];
}

function normalizeHours(value) {
    const source = value && typeof value === 'object' ? value : {};
    const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const weekly = source.weekly && typeof source.weekly === 'object' ? source.weekly : {};
    return {
        timezone: text(source.timezone || 'Asia/Jerusalem', 60),
        open: /^\d{2}:\d{2}$/.test(String(source.open || '')) ? String(source.open) : '10:00',
        close: /^\d{2}:\d{2}$/.test(String(source.close || '')) ? String(source.close) : '23:00',
        weekly: Object.fromEntries(days.map(day => {
            const entry = weekly[day];
            return [day, entry === false ? false : {
                open: /^\d{2}:\d{2}$/.test(String(entry?.open || '')) ? String(entry.open) : (source.open || '10:00'),
                close: /^\d{2}:\d{2}$/.test(String(entry?.close || '')) ? String(entry.close) : (source.close || '23:00')
            }];
        }))
    };
}

function normalizeOptions(value) {
    const groups = Array.isArray(value) ? value.slice(0, 20) : [];
    return groups.map((group, groupIndex) => {
        const choices = Array.isArray(group?.choices) ? group.choices.slice(0, 40) : [];
        return {
            id: idText(group?.id, `opt_${groupIndex + 1}`),
            name: text(group?.name, 80),
            required: group?.required === true,
            multiple: group?.multiple === true,
            choices: choices.map((choice, choiceIndex) => ({
                id: idText(choice?.id, `ch_${groupIndex + 1}_${choiceIndex + 1}`),
                name: text(choice?.name, 80),
                price: money(choice?.price) ?? 0,
                active: choice?.active !== false
            })).filter(choice => choice.name)
        };
    }).filter(group => group.name && group.choices.length);
}

function normalizeSizes(value, fallbackPrice) {
    const sizes = Array.isArray(value) ? value.slice(0, 12) : [];
    return sizes.map((size, index) => ({
        id: idText(size?.id, `size_${index + 1}`),
        name: text(size?.name, 40),
        price: money(size?.price) ?? fallbackPrice ?? 0
    })).filter(size => size.name);
}

function normalizeItem(item, index, categoryIds) {
    const categoryId = text(item?.categoryId || item?.cat, 80);
    const sizes = normalizeSizes(item?.sizes, money(item?.price) ?? 0);
    const prices = item?.prices && typeof item.prices === 'object' ? item.prices : {};
    const cleanPrices = Object.fromEntries(Object.entries(prices).slice(0, 12)
        .map(([key, value]) => [text(key, 40), money(value)])
        .filter(([key, value]) => key && value !== null));
    for (const size of sizes) cleanPrices[size.name] = size.price;
    const fallbackPrice = money(item?.price) ?? Object.values(cleanPrices)[0] ?? 0;
    if (!Object.keys(cleanPrices).length) cleanPrices['عادي'] = fallbackPrice;
    return {
        id: idText(item?.id, `item_${index + 1}`),
        categoryId: categoryIds.has(categoryId) ? categoryId : [...categoryIds][0] || '',
        name: text(item?.name, 120),
        nameEn: text(item?.names?.en || item?.nameEn, 120),
        names: item?.names && typeof item.names === 'object'
            ? Object.fromEntries(Object.entries(item.names).slice(0, 5).map(([key, value]) => [text(key, 8), text(value, 120)]))
            : {},
        description: text(item?.description || item?.desc, 500),
        descriptionEn: text(item?.descriptions?.en || item?.descEn, 500),
        prices: cleanPrices,
        price: fallbackPrice,
        sizes,
        hasSizes: sizes.length > 0,
        options: normalizeOptions(item?.options || item?.optionGroups),
        imageUrl: text(item?.imageUrl || item?.img, 500),
        active: item?.active !== false,
        available: item?.available !== false,
        soldOut: item?.soldOut === true,
        tags: Array.isArray(item?.tags) ? item.tags.map(tag => text(tag, 30)).filter(Boolean).slice(0, 10) : [],
        calories: Number.isFinite(Number(item?.calories)) ? Math.max(0, Math.round(Number(item.calories))) : null,
        order: Number.isFinite(Number(item?.order)) ? Number(item.order) : index,
        updatedAt: new Date().toISOString()
    };
}

export function normalizeMenuDraft(input = {}, { tenantId = '' } = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const categories = (Array.isArray(source.categories) ? source.categories : []).slice(0, MAX_CATEGORIES)
        .map((category, index) => ({
            id: idText(category?.id, `cat_${index + 1}`),
            name: text(category?.name, 120),
            nameEn: text(category?.names?.en || category?.nameEn, 120),
            description: text(category?.description, 300),
            imageUrl: text(category?.imageUrl || category?.img, 500),
            order: Number.isFinite(Number(category?.order)) ? Number(category.order) : index,
            active: category?.active !== false
        }))
        .filter(category => category.name);
    const categoryIds = new Set(categories.map(category => category.id));
    const items = (Array.isArray(source.items) ? source.items : []).slice(0, MAX_ITEMS)
        .map((item, index) => normalizeItem(item, index, categoryIds))
        .filter(item => item.name && item.categoryId);
    const restaurant = source.restaurant && typeof source.restaurant === 'object' ? source.restaurant : {};
    const theme = source.theme && typeof source.theme === 'object' ? source.theme : {};
    const branding = Object.fromEntries(['primary', 'accent', 'background', 'surface', 'text']
        .map(key => [key, HEX.test(String(theme[key] || '')) ? String(theme[key]) : null])
        .filter(([, value]) => value));
    const seo = source.seo && typeof source.seo === 'object' ? source.seo : {};
    const languages = normalizeLanguages(source.languages || restaurant.languages);
    return {
        version: 1,
        tenantId: text(tenantId, 80),
        updatedAt: new Date().toISOString(),
        restaurant: {
            name: text(restaurant.name, 120),
            description: text(restaurant.description, 500),
            logoUrl: text(restaurant.logoUrl, 500),
            coverUrl: text(restaurant.coverUrl, 500),
            phone: text(restaurant.phone, 60),
            whatsapp: text(restaurant.whatsapp, 60),
            address: text(restaurant.address, 300),
            mapUrl: text(restaurant.mapUrl, 500),
            currency: text(restaurant.currency || 'ILS', 8).toUpperCase(),
            social: {
                instagram: text(restaurant.social?.instagram, 300),
                facebook: text(restaurant.social?.facebook, 300),
                tiktok: text(restaurant.social?.tiktok, 300)
            }
        },
        categories,
        items,
        templateId: idText(source.templateId || 'legacy', 'legacy'),
        theme: branding,
        hours: normalizeHours(source.hours),
        languages,
        defaultLanguage: languages.includes(String(source.defaultLanguage)) ? String(source.defaultLanguage) : languages[0],
        seo: {
            title: text(seo.title || restaurant.name, 70),
            description: text(seo.description || restaurant.description, 170),
            keywords: Array.isArray(seo.keywords) ? seo.keywords.map(word => text(word, 40)).filter(Boolean).slice(0, 20) : [],
            ogImage: text(seo.ogImage || restaurant.coverUrl, 500)
        },
        domain: text(source.domain, 200).toLowerCase()
    };
}

function publicProduct(item) {
    const options = item.options || [];
    const extras = options.flatMap(group => group.choices.map(choice => ({
        name: choice.name, price: choice.price, group: group.name
    })));
    return {
        id: item.id,
        name: item.name,
        names: item.names,
        cat: item.categoryId,
        categoryId: item.categoryId,
        desc: item.description,
        description: item.description,
        descEn: item.descriptionEn,
        img: item.imageUrl,
        image: item.imageUrl,
        prices: item.prices,
        price: item.price,
        hasSizes: item.hasSizes,
        sizes: item.sizes,
        hasExtras: extras.length > 0,
        extras,
        options,
        active: item.active,
        available: item.available && !item.soldOut,
        soldOut: item.soldOut,
        tags: item.tags,
        calories: item.calories,
        order: item.order
    };
}

export function buildCatalog(draft = {}) {
    const clean = draft;
    return {
        tenant: {
            id: clean.tenantId,
            name: clean.restaurant?.name || '',
            logo: clean.restaurant?.logoUrl || '',
            currency: clean.restaurant?.currency || 'ILS'
        },
        settings: {
            languages: clean.languages || ['ar'],
            defaultLanguage: clean.defaultLanguage || 'ar',
            hours: clean.hours || null,
            theme: clean.theme || {},
            templateId: clean.templateId || 'legacy',
            seo: clean.seo || {}
        },
        categories: (clean.categories || []).map(category => ({
            id: category.id,
            name: category.name,
            nameEn: category.nameEn,
            description: category.description,
            image: category.imageUrl,
            order: category.order,
            sort: category.order,
            active: category.active
        })),
        products: (clean.items || []).map(publicProduct)
    };
}

export function buildPublicProfile(draft = {}) {
    const restaurant = draft.restaurant || {};
    return {
        slug: draft.tenantId,
        name: restaurant.name || '',
        description: restaurant.description || '',
        logo: restaurant.logoUrl || '',
        cover: restaurant.coverUrl || '',
        phone: restaurant.phone || '',
        whatsapp: restaurant.whatsapp || '',
        address: restaurant.address || '',
        mapUrl: restaurant.mapUrl || '',
        currency: restaurant.currency || 'ILS',
        social: restaurant.social || {},
        hours: draft.hours || null,
        languages: draft.languages || ['ar'],
        defaultLanguage: draft.defaultLanguage || 'ar',
        seo: draft.seo || {},
        updatedAt: new Date().toISOString()
    };
}

export function buildBrandingDoc(draft = {}) {
    return {
        templateId: draft.templateId || 'legacy',
        colors: draft.theme || {},
        logo: draft.restaurant?.logoUrl || '',
        cover: draft.restaurant?.coverUrl || '',
        seo: draft.seo || {},
        updatedAt: new Date().toISOString()
    };
}

export function buildPublishPayload({ tenantId, draft, version, now = new Date().toISOString() }) {
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(String(tenantId || ''))) {
        throw Object.assign(new Error('معرّف المطعم غير صالح'), { status: 400, code: 'INVALID_TENANT' });
    }
    const clean = normalizeMenuDraft({ ...draft, tenantId }, { tenantId });
    const catalog = buildCatalog(clean);
    const hash = crypto.createHash('sha256').update(canonicalJson(catalog)).digest('hex');
    const payload = normalizePublishPayload({
        tenantId, version, hash, publishedAt: now, catalog
    });
    return { payload, catalog, draft: clean };
}

export function publicProductFields() {
    return [...PUBLIC_PRODUCT_FIELDS];
}
