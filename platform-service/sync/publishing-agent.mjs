// ============================================================
//  Lamsa — وكيل نشر المنيو (M2.2)
//  يبني كتالوجاً عاماً بلا تكلفة/مخزون، يوقّعه HMAC، ويرسله idempotently.
//  لا يرسل أي سرّ أو PII؛ النشر المتكرر بنفس البصمة لا يكرر الطلب.
// ============================================================

import crypto from 'node:crypto';
import { stateFromDocs } from '../../js/ops/connect/service-store.js';

const PUBLIC_PRODUCT_FIELDS = ['id', 'name', 'cat', 'categoryId', 'category', 'desc', 'description', 'badge', 'img', 'image', 'images', 'active', 'available', 'prices', 'price', 'hasSizes', 'sizes', 'hasExtras', 'extraData', 'extras', 'modifiers', 'tags', 'order'];

function publicProduct(product = {}) {
    const clean = {};
    for (const field of PUBLIC_PRODUCT_FIELDS) {
        if (product[field] !== undefined) clean[field] = product[field];
    }
    return clean;
}

export function buildPublicCatalog(state = {}) {
    const settings = state.settings || {};
    const tenant = state.tenant || {};
    return {
        tenant: {
            id: tenant.id || state.tenantId || null,
            name: tenant.name || '',
            phone: tenant.phone || '',
            address: tenant.address || '',
            logo: tenant.logo || null
        },
        settings: {
            currency: settings.currency || 'ILS',
            vatRate: Number(settings.vatRate) || 0,
            taxMode: settings.taxMode || 'inclusive',
            orderModes: settings.orderModes || null,
            deliveryFee: settings.deliveryFee ?? null,
            minOrder: settings.minOrder ?? null
        },
        categories: (state.categories || []).filter(category => category.active !== false).map(category => ({
            id: category.id,
            name: category.name,
            order: category.order ?? category.sort ?? 0,
            sort: category.sort ?? category.order ?? 0
        })),
        products: (state.products || [])
            .filter(product => product.active !== false)
            .map(publicProduct)
    };
}

export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

export function catalogHash(catalog) {
    return crypto.createHash('sha256').update(canonicalJson(catalog)).digest('hex');
}

export function signPayload(payload, secret) {
    return crypto.createHmac('sha256', String(secret || '')).update(canonicalJson(payload)).digest('hex');
}

export function createPublishingAgent({
    db,
    endpoint = null,
    secret = null,
    fetchImpl = globalThis.fetch,
    timeoutMs = 15000,
    attempts = 3
} = {}) {
    if (!db) throw new Error('publishing agent requires db');
    const metaGet = key => {
        const row = db.raw.prepare('SELECT value FROM meta WHERE key = ?').get(key);
        return row?.value || null;
    };
    const metaSet = (key, value) => {
        db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
    };

    function snapshot({ tenantId = db.tenantId } = {}) {
        const state = stateFromDocs(db.state({ since: 0 }).docs);
        state.tenantId = tenantId;
        const catalog = buildPublicCatalog(state);
        return { catalog, hash: catalogHash(catalog), tenantId };
    }

    function readHistory() {
        try {
            const rows = JSON.parse(metaGet('publishing_history') || '[]');
            return Array.isArray(rows) ? rows : [];
        } catch { return []; }
    }

    function status() {
        let last = null;
        try { last = JSON.parse(metaGet('publishing_last') || 'null'); } catch { last = null; }
        return {
            endpoint: endpoint ? endpoint.replace(/\/\/[^/]+/, '//***') : null,
            configured: Boolean(endpoint && secret),
            last,
            history: readHistory().map(({ catalog: _catalog, ...entry }) => entry).reverse()
        };
    }

    function recordHistory(entry) {
        const rows = readHistory();
        rows.push(entry);
        metaSet('publishing_history', JSON.stringify(rows.slice(-20)));
    }

    async function publish({ tenantId = db.tenantId, force = false, actor = 'system', catalog: explicitCatalog = null } = {}) {
        const current = snapshot({ tenantId });
        const catalog = explicitCatalog || current.catalog;
        const hash = explicitCatalog ? catalogHash(explicitCatalog) : current.hash;
        const last = status().last;
        if (!force && last?.hash === hash && last?.ok) {
            return { ok: true, unchanged: true, hash, version: last.version, at: last.at };
        }
        if (!endpoint || !secret) {
            throw Object.assign(new Error('عنوان النشر أو سرّه غير مهيأ'), { status: 503, code: 'PUBLISH_NOT_CONFIGURED' });
        }
        const version = Number(last?.version || 0) + 1;
        const payload = {
            tenantId,
            version,
            hash,
            catalog,
            publishedAt: new Date().toISOString()
        };
        const signature = signPayload(payload, secret);
        const idempotencyKey = `publish:${tenantId}:${hash}`;
        let lastError = null;
        for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
            try {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), timeoutMs);
                const response = await fetchImpl(endpoint, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        'x-lamsa-signature': `sha256=${signature}`,
                        'x-lamsa-idempotency-key': idempotencyKey,
                        'x-lamsa-tenant': tenantId
                    },
                    body: JSON.stringify(payload),
                    signal: controller.signal
                });
                clearTimeout(timer);
                const body = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const error = Object.assign(new Error(body.message || `فشل النشر (${response.status})`), {
                        status: response.status,
                        code: body.error || 'PUBLISH_FAILED'
                    });
                    if (response.status >= 500 && attempt < attempts) { lastError = error; continue; }
                    throw error;
                }
                const record = {
                    ok: true, hash, version: body.version ?? version, at: new Date().toISOString(), actor,
                    remoteId: body.id || null, products: catalog.products.length
                };
                metaSet('publishing_last', JSON.stringify(record));
                recordHistory({ ...record, catalog });
                db.audit({ actor, action: 'menu.publish', detail: `${record.version} • ${hash.slice(0, 12)}` });
                return { ...record, unchanged: false, duplicate: body.duplicate === true };
            } catch (error) {
                if (error?.name === 'AbortError') {
                    lastError = Object.assign(new Error('انتهت مهلة النشر'), { status: 504, code: 'PUBLISH_TIMEOUT' });
                } else {
                    lastError = error;
                }
                if (attempt >= attempts) break;
            }
        }
        metaSet('publishing_last', JSON.stringify({
            ok: false, hash, at: new Date().toISOString(), actor, error: lastError?.code || 'PUBLISH_FAILED'
        }));
        throw lastError || new Error('فشل النشر');
    }

    async function rollback(version, { tenantId = db.tenantId, actor = 'system' } = {}) {
        const target = readHistory().find(entry => Number(entry.version) === Number(version) && entry.ok);
        if (!target?.catalog) {
            throw Object.assign(new Error('الإصدار المطلوب غير موجود في سجل النشر'), { status: 404, code: 'PUBLISH_VERSION_NOT_FOUND' });
        }
        const result = await publish({ tenantId, force: true, actor, catalog: target.catalog });
        db.audit({ actor, action: 'menu.rollback', detail: `${version}→${result.version}` });
        return { ...result, rolledBackFrom: Number(version) };
    }

    return { snapshot, status, publish, rollback, history: () => status().history };
}
