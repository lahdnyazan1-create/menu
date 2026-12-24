// ============================================================
//  طلبات المنيو العام — استقبال سحابي بأسعار محسوبة على السيرفر
//  ------------------------------------------------------------
//  * لا يثق بأي سعر/إجمالي مرسل من المتصفح.
//  * يعيد التسعير من كتالوج المنيو المنشور (أو الكتالوج الحي كمرحلة انتقالية).
//  * Idempotent بمفتاح عميل + معرّف وثيقة ثابت.
//  * يخزّن الطلب في Firestore ليبقى حتى لو كان سيرفر المطعم مغلقاً.
//  هذا الملف نقي (بلا Firebase) كي يُختبر مباشرة.
// ============================================================

import crypto from 'node:crypto';

export class PublicOrderError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.name = 'PublicOrderError';
        this.code = code;
        this.status = status;
    }
}

const MAX_BODY_BYTES = 32 * 1024;
const MAX_ITEMS = 40;
const MAX_QTY_PER_LINE = 50;
const MAX_TOTAL_QTY = 120;
const MAX_EXTRAS = 12;
const MAX_TOTAL_MINOR = 10_000_000;

function text(value, max) {
    if (value == null) return '';
    return String(value).trim().slice(0, max);
}

function positiveInt(value, fallback = null) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1) return fallback;
    return number;
}

export function normalizeSlug(value) {
    const slug = String(value || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(slug)) {
        throw new PublicOrderError('INVALID_TENANT', 'معرّف المطعم غير صالح', 400);
    }
    return slug;
}

export function normalizeIdempotencyKey(value) {
    const key = String(value || '').trim();
    if (!/^[A-Za-z0-9:_-]{8,128}$/.test(key)) {
        throw new PublicOrderError('IDEMPOTENCY_KEY_REQUIRED', 'مفتاح منع التكرار مطلوب (8 أحرف على الأقل)', 400);
    }
    return key;
}

/** تطبيع مدخلات العميل دون أي حقل مالي موثوق */
export function normalizePublicOrder(input = {}) {
    const rawItems = Array.isArray(input.items) ? input.items : [];
    if (!rawItems.length) throw new PublicOrderError('EMPTY_CART', 'السلة فارغة');
    if (rawItems.length > MAX_ITEMS) throw new PublicOrderError('TOO_MANY_ITEMS', 'عدد الأصناف كبير');

    let totalQty = 0;
    const items = rawItems.map(raw => {
        const productId = text(raw?.productId || raw?.id, 120);
        if (!productId) throw new PublicOrderError('INVALID_ITEM', 'صنف بلا معرّف');
        const qty = positiveInt(raw?.qty);
        if (!qty || qty > MAX_QTY_PER_LINE) {
            throw new PublicOrderError('INVALID_QTY', 'كمية غير صالحة (1–50)');
        }
        totalQty += qty;
        const extrasRaw = Array.isArray(raw?.extras)
            ? raw.extras
            : (Array.isArray(raw?.modifiers) ? raw.modifiers : []);
        const extras = [...new Set(extrasRaw
            .map(extra => text(typeof extra === 'string' ? extra : extra?.name, 60))
            .filter(Boolean))];
        if (extras.length > MAX_EXTRAS) throw new PublicOrderError('TOO_MANY_EXTRAS', 'عدد الإضافات كبير');
        return {
            productId,
            qty,
            size: text(raw?.size, 40) || null,
            extras
        };
    });
    if (totalQty > MAX_TOTAL_QTY) throw new PublicOrderError('TOO_MANY_ITEMS', 'إجمالي الكميات كبير');

    const customerName = text(input.customerName || input.customer?.name, 80);
    if (customerName.length < 2) throw new PublicOrderError('INVALID_CUSTOMER', 'اسم العميل مطلوب');
    const location = text(input.location || input.customer?.location, 200);
    if (location.length < 2) throw new PublicOrderError('INVALID_LOCATION', 'الموقع أو الطاولة مطلوبة');

    return {
        customer: {
            name: customerName,
            phone: text(input.customerPhone || input.customer?.phone, 30) || null,
            location
        },
        orderType: text(input.orderType, 40) || 'takeaway',
        notes: text(input.notes, 500) || null,
        items,
        clientTotal: Number.isFinite(Number(input.total)) ? Number(input.total) : null
    };
}

function moneyMinorFromMajor(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return null;
    return Math.round(number * 100);
}

function resolveUnitPrice(product, size) {
    if (Number.isInteger(product.priceMinor) && product.priceMinor >= 0) return product.priceMinor;
    const prices = product.prices && typeof product.prices === 'object' ? product.prices : {};
    let major;
    if (product.hasSizes) {
        if (!size || !(size in prices)) return null;
        major = Number(prices[size]);
    } else {
        major = Number(prices['عادي'] ?? prices[Object.keys(prices)[0]] ?? product.price ?? 0);
    }
    return moneyMinorFromMajor(major);
}

function resolveExtras(product) {
    if (Array.isArray(product.extras)) return product.extras;
    if (product.extraData && product.extraData.name) return [product.extraData];
    return [];
}

/**
 * تسعير الطلب من الكتالوج الحقيقي. أي سعر مرسل من العميل يُتجاهل تماماً.
 */
export function pricePublicOrder(order, { products = [], settings = {}, currency = 'ILS' } = {}) {
    const byId = new Map((products || []).map(product => [String(product.id), product]));
    const lines = order.items.map(item => {
        const product = byId.get(item.productId);
        if (!product) throw new PublicOrderError('UNKNOWN_PRODUCT', 'أحد الأصناف لم يعد متاحاً في المنيو');
        if (product.active === false || product.soldOut === true || product.published === false) {
            throw new PublicOrderError('PRODUCT_UNAVAILABLE', `الصنف «${product.name || item.productId}» غير متاح`);
        }
        const baseMinor = resolveUnitPrice(product, item.size);
        if (baseMinor == null) throw new PublicOrderError('INVALID_SIZE', `الحجم المختار غير متاح للصنف «${product.name}»`);

        const available = resolveExtras(product);
        const extras = item.extras.map(name => {
            const match = available.find(extra => String(extra?.name || '').trim() === name);
            if (!match) throw new PublicOrderError('INVALID_EXTRA', `إضافة غير متاحة للصنف «${product.name}»`);
            const priceMinor = Number.isInteger(match.priceMinor)
                ? match.priceMinor
                : moneyMinorFromMajor(match.price ?? 0);
            if (priceMinor == null) throw new PublicOrderError('INVALID_PRICE', 'سعر إضافة غير صالح');
            return { name, priceMinor };
        });
        const unitPriceMinor = baseMinor + extras.reduce((sum, extra) => sum + extra.priceMinor, 0);
        return {
            productId: product.id,
            name: text(product.name, 180) || 'صنف',
            qty: item.qty,
            size: item.size,
            extras,
            unitPriceMinor,
            lineTotalMinor: unitPriceMinor * item.qty
        };
    });

    const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, 0);
    if (!Number.isFinite(subtotalMinor) || subtotalMinor <= 0 || subtotalMinor > MAX_TOTAL_MINOR) {
        throw new PublicOrderError('INVALID_TOTAL', 'إجمالي الطلب خارج الحدود المسموحة');
    }

    const taxRate = Math.min(100, Math.max(0, Number(settings.vatRate) || 0));
    const taxMode = settings.taxMode === 'exclusive' ? 'exclusive' : 'inclusive';
    const taxMinor = taxMode === 'exclusive'
        ? Math.round(subtotalMinor * taxRate / 100)
        : Math.round(subtotalMinor * taxRate / (100 + taxRate || 1));
    const totalMinor = taxMode === 'exclusive' ? subtotalMinor + taxMinor : subtotalMinor;
    if (totalMinor > MAX_TOTAL_MINOR) throw new PublicOrderError('INVALID_TOTAL', 'إجمالي الطلب كبير');

    const clientTotalMinor = order.clientTotal == null ? null : moneyMinorFromMajor(order.clientTotal);
    const priceMismatch = clientTotalMinor != null && Math.abs(clientTotalMinor - totalMinor) > 1;

    return {
        lines,
        subtotalMinor,
        taxMinor,
        totalMinor,
        total: Number((totalMinor / 100).toFixed(2)),
        currency: String(currency || 'ILS').slice(0, 8),
        taxRate,
        taxMode,
        clientTotalMinor,
        priceMismatch
    };
}

export function orderIdFor(slug, idempotencyKey) {
    const hash = crypto.createHash('sha256').update(`${slug}:${idempotencyKey}`).digest('hex');
    return `ord_${hash.slice(0, 32)}`;
}

export function hashRateKey(slug, ip) {
    return crypto.createHash('sha256').update(`${slug}:${ip || 'unknown'}`).digest('hex').slice(0, 40);
}

/**
 * خدمة مستقلة عن Firebase: تُحقن فيها طبقة التخزين.
 * repo: getTenant, getSettings, getPublishedCatalog, getOrder,
 *       createOrderIfAbsent, consumeRateLimit
 */
// سقف زمني للتوافق: بعد هذا التاريخ لا يُسمح بالكتالوج الحيّ إلا بتفعيل صريح.
export const LIVE_CATALOG_FALLBACK_UNTIL = Date.parse('2027-03-31T00:00:00Z');

function catalogState(catalog) {
    if (!catalog || typeof catalog !== 'object') {
        return { source: 'missing', version: null, products: [], usable: false };
    }
    const source = String(catalog.source || (catalog.products?.length ? 'published' : 'missing'));
    const version = catalog.version ?? catalog.versionNo ?? null;
    if (catalog.active === false) {
        return { source: 'inactive', version, products: [], usable: false };
    }
    if (catalog.unpublished === true || ['draft', 'archived', 'unpublished'].includes(String(catalog.status || ''))) {
        return { source: 'unpublished', version, products: [], usable: false };
    }
    if (catalog.stale === true || catalog.status === 'stale') {
        return { source: 'stale', version, products: [], usable: false };
    }
    const products = Array.isArray(catalog.products) ? catalog.products : [];
    if (!products.length) return { source, version, products: [], usable: false };
    return { source, version, products, usable: true };
}

export function createPublicOrderService({ repo, now = () => new Date(), logger = console } = {}) {
    if (!repo) throw new Error('repo مطلوب');

    async function submit({ slug, body = {}, ip = 'unknown' }) {
        const tenantId = normalizeSlug(slug);
        const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey);
        const rate = await repo.consumeRateLimit({
            key: hashRateKey(tenantId, ip),
            windowSeconds: 60,
            max: 12,
            now: now()
        });
        if (rate && rate.allowed === false) {
            throw new PublicOrderError('RATE_LIMITED', 'محاولات كثيرة — حاول بعد قليل', 429);
        }

        const tenant = await repo.getTenant(tenantId);
        if (!tenant) throw new PublicOrderError('TENANT_NOT_FOUND', 'المطعم غير موجود', 404);
        if (tenant.active === false) throw new PublicOrderError('TENANT_INACTIVE', 'المطعم غير متاح حالياً', 409);

        const settings = (await repo.getSettings(tenantId)) || {};
        const catalog = catalogState(await repo.getPublishedCatalog(tenantId));

        if (catalog.source === 'live_fallback') {
            // توافق مؤقت فقط: بعد السقف الزمني يلزم نشر كتالوج صريح.
            const publicMenu = settings.publicMenu || {};
            const explicit = publicMenu.allowLiveCatalogFallback;
            const expired = now().getTime() > LIVE_CATALOG_FALLBACK_UNTIL;
            if (explicit === false || (expired && explicit !== true)) {
                throw new PublicOrderError('CATALOG_NOT_PUBLISHED', 'لم يُنشر كتالوج المنيو بعد', 409);
            }
            if (!catalog.usable) {
                throw new PublicOrderError('MENU_UNAVAILABLE', 'المنيو غير متاح حالياً', 409);
            }
            logger.warn?.('[publicOrder] live catalog fallback', tenantId);
        } else if (catalog.source === 'stale') {
            throw new PublicOrderError('CATALOG_STALE', 'نسخة المنيو المنشورة قديمة — يلزم إعادة نشر', 409);
        } else if (!catalog.usable) {
            if (catalog.source === 'unpublished') {
                throw new PublicOrderError('CATALOG_NOT_PUBLISHED', 'المنيو غير منشور', 409);
            }
            if (catalog.source === 'inactive') {
                throw new PublicOrderError('CATALOG_INACTIVE', 'المنيو موقوف', 409);
            }
            throw new PublicOrderError('MENU_UNAVAILABLE', 'المنيو غير متاح حالياً', 409);
        }

        const order = normalizePublicOrder(body.order || body);
        const priced = pricePublicOrder(order, {
            products: catalog.products,
            settings,
            currency: tenant.currency || settings.currency || 'ILS'
        });

        const orderId = orderIdFor(tenantId, idempotencyKey);
        const existing = await repo.getOrder(tenantId, orderId);
        if (existing) return { duplicate: true, orderId, order: existing };

        const createdAt = now().toISOString();
        const record = {
            orderNumber: `PUB-${orderId.slice(-8).toUpperCase()}`,
            status: 'pending',
            source: 'public_menu',
            catalogSource: catalog.source,
            catalogVersion: catalog.version,
            customer: order.customer,
            orderType: order.orderType,
            notes: order.notes,
            items: priced.lines,
            subtotalMinor: priced.subtotalMinor,
            taxMinor: priced.taxMinor,
            totalMinor: priced.totalMinor,
            total: priced.total,
            currency: priced.currency,
            taxRate: priced.taxRate,
            taxMode: priced.taxMode,
            clientTotalMinor: priced.clientTotalMinor,
            priceMismatch: priced.priceMismatch,
            idempotencyKeyHash: crypto.createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 16),
            createdAtIso: createdAt
        };
        const created = await repo.createOrderIfAbsent(tenantId, orderId, record);
        if (!created.created) return { duplicate: true, orderId, order: created.order };
        logger.info?.('[publicOrder] accepted', tenantId, orderId, priced.totalMinor);
        return { duplicate: false, orderId, order: record };
    }

    return { submit };
}

/** غلاف HTTP مستقل عن Firebase Functions (قابل للاختبار بطلب وهمي) */
export function createPublicOrderHandler({ service, logger = console } = {}) {
    if (!service) throw new Error('service مطلوب');
    return async function publicOrderHandler(req, res) {
        try {
            if (req.method !== 'POST') {
                res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
                return;
            }
            const contentLength = Number(req.headers?.['content-length'] || 0);
            if (contentLength > MAX_BODY_BYTES) {
                res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
                return;
            }
            let body = req.body;
            if (typeof body === 'string') body = JSON.parse(body || '{}');
            if (!body || typeof body !== 'object') throw new PublicOrderError('INVALID_BODY', 'جسم الطلب غير صالح');
            if (JSON.stringify(body).length > MAX_BODY_BYTES) {
                throw new PublicOrderError('PAYLOAD_TOO_LARGE', 'الطلب كبير جداً', 413);
            }
            const slug = req.query?.slug || body.slug;
            const ip = String(req.ip || req.headers?.['x-forwarded-for'] || 'unknown').split(',')[0].trim();
            const result = await service.submit({ slug, body, ip });
            res.status(result.duplicate ? 200 : 201).json({
                ok: true,
                duplicate: result.duplicate,
                orderId: result.orderId,
                orderNumber: result.order.orderNumber,
                status: result.order.status,
                total: result.order.total,
                totalMinor: result.order.totalMinor,
                currency: result.order.currency,
                catalogSource: result.order.catalogSource,
                catalogVersion: result.order.catalogVersion,
                items: result.order.items.map(item => ({
                    name: item.name,
                    qty: item.qty,
                    size: item.size,
                    totalMinor: item.lineTotalMinor
                }))
            });
        } catch (error) {
            const status = error?.status || 500;
            if (status >= 500) logger.error?.('[publicOrder]', error);
            res.status(status).json({
                ok: false,
                error: error?.code || (status >= 500 ? 'INTERNAL' : 'INVALID_ORDER'),
                message: status >= 500 ? 'تعذر استقبال الطلب' : error.message
            });
        }
    };
}
