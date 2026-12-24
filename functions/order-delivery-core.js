// ============================================================
//  Cloud → Local Order Delivery — نواة نقية (Phase 3)
//  At-least-once + Idempotent processing. ACK بعد التثبيت المحلي.
// ============================================================

import crypto from 'node:crypto';

export const DELIVERY_MAX_ORDERS = 50;
export const DELIVERY_CLOCK_SKEW_SECONDS = 300;
export const ORDER_SIGNATURE_VERSION = 2;
export const ORDER_SIGNATURE_MAX_AGE_MS = 10 * 60 * 1000;
export const ORDER_SIGNATURE_MAX_FUTURE_MS = 2 * 60 * 1000;

export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

export function deliverySignature(body, timestamp, secret) {
    return `sha256=${crypto.createHmac('sha256', String(secret || ''))
        .update(`${timestamp}\n${canonicalJson(body)}`).digest('hex')}`;
}

export function orderSignature(tenantId, cloudId, order, secret, { timestamp = null, version = ORDER_SIGNATURE_VERSION } = {}) {
    if (!timestamp) {
        // صيغة قديمة للتوافق مع اختبارات/عملاء سابقين فقط؛ التسليم يرفضها.
        return crypto.createHmac('sha256', String(secret || ''))
            .update(`${tenantId}\n${cloudId}\n${canonicalJson(order)}`).digest('hex');
    }
    return crypto.createHmac('sha256', String(secret || ''))
        .update(`${tenantId}\n${cloudId}\n${version}\n${timestamp}\n${canonicalJson(order)}`).digest('hex');
}

/** فحص توقيع طلب قادم من السحابة — إلزامي قبل أي كتابة محلية. */
export function verifyOrderEntry({ entry, tenantId, secret, now = Date.now() }) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'INVALID_ORDER' };
    const cloudId = String(entry.cloudId || '').trim();
    const order = entry.order;
    if (!cloudId || !order || typeof order !== 'object') return { ok: false, error: 'INVALID_ORDER' };
    if (entry.tenantId && String(entry.tenantId) !== String(tenantId)) return { ok: false, error: 'TENANT_MISMATCH' };
    const version = Number(entry.signatureVersion);
    if (!Number.isInteger(version) || version !== ORDER_SIGNATURE_VERSION) {
        return { ok: false, error: 'UNSUPPORTED_SIGNATURE_VERSION' };
    }
    if (!entry.signature) return { ok: false, error: 'MISSING_ORDER_SIGNATURE' };
    const signedAt = String(entry.signedAt || '');
    const signedMs = Date.parse(signedAt);
    if (!signedAt || !Number.isFinite(signedMs)) return { ok: false, error: 'INVALID_SIGNED_AT' };
    const age = now - signedMs;
    if (age > ORDER_SIGNATURE_MAX_AGE_MS || age < -ORDER_SIGNATURE_MAX_FUTURE_MS) {
        return { ok: false, error: 'EXPIRED_ORDER_SIGNATURE' };
    }
    const expected = orderSignature(tenantId, cloudId, order, secret, { timestamp: signedAt, version });
    const left = Buffer.from(String(entry.signature));
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
        return { ok: false, error: 'BAD_ORDER_SIGNATURE' };
    }
    return { ok: true, cloudId, order };
}

export function encodeDeliveryCursor({ createdAtIso, id } = {}) {
    if (!createdAtIso || !id) return null;
    return `${String(createdAtIso)}|${String(id)}`;
}

export function decodeDeliveryCursor(cursor) {
    if (!cursor) return { createdAtIso: null, id: null, legacy: false };
    const text = String(cursor);
    const index = text.indexOf('|');
    if (index < 0) return { createdAtIso: text, id: null, legacy: true };
    return {
        createdAtIso: text.slice(0, index) || null,
        id: text.slice(index + 1) || null,
        legacy: false
    };
}

export function verifyDeliveryRequest({ body, headers = {}, secret, now = Date.now() }) {
    if (!secret) return { ok: false, status: 503, error: 'DELIVERY_SECRET_MISSING' };
    const timestamp = Number(headers['x-lamsa-timestamp']);
    if (!Number.isInteger(timestamp) || Math.abs(now - timestamp) > DELIVERY_CLOCK_SKEW_SECONDS * 1000) {
        return { ok: false, status: 401, error: 'STALE_OR_INVALID_TIMESTAMP' };
    }
    const expected = deliverySignature(body, headers['x-lamsa-timestamp'], secret);
    const left = Buffer.from(String(headers['x-lamsa-signature'] || ''));
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
        return { ok: false, status: 401, error: 'BAD_SIGNATURE' };
    }
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(String(body?.tenantId || ''))) {
        return { ok: false, status: 400, error: 'INVALID_TENANT' };
    }
    return { ok: true };
}

export function createOrderDeliveryService({ repo, secret, now = () => Date.now() } = {}) {
    if (!repo) throw new Error('repo مطلوب');
    async function list({ tenantId, cursor = null, limit = 20 } = {}) {
        if (!secret) throw Object.assign(new Error('DELIVERY_SECRET_MISSING'), { status: 503, code: 'DELIVERY_SECRET_MISSING' });
        if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(String(tenantId || ''))) {
            throw Object.assign(new Error('INVALID_TENANT'), { status: 400, code: 'INVALID_TENANT' });
        }
        const size = Math.max(1, Math.min(DELIVERY_MAX_ORDERS, Number(limit) || 20));
        const rows = await repo.listPending({ tenantId, cursor: cursor ? String(cursor) : null, limit: size });
        const signedAt = new Date(now()).toISOString();
        const orders = rows.map(row => {
            const order = row.order || row;
            const cloudId = String(row.cloudId || row.id || order.id || '');
            return {
                cloudId,
                tenantId,
                order,
                deliveryStatus: 'pending_delivery',
                signatureVersion: ORDER_SIGNATURE_VERSION,
                signedAt,
                signature: orderSignature(tenantId, cloudId, order, secret, {
                    timestamp: signedAt, version: ORDER_SIGNATURE_VERSION
                })
            };
        }).filter(row => row.cloudId);
        const lastRow = rows.at(-1);
        const nextCursor = rows.length === size && lastRow
            ? encodeDeliveryCursor({ createdAtIso: lastRow.createdAtIso || lastRow.cursor, id: lastRow.cloudId || lastRow.id })
            : null;
        return { ok: true, orders, nextCursor, serverTime: signedAt };
    }

    async function ack({ tenantId, ids = [] } = {}) {
        if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(String(tenantId || ''))) {
            throw Object.assign(new Error('INVALID_TENANT'), { status: 400, code: 'INVALID_TENANT' });
        }
        const clean = [...new Set((Array.isArray(ids) ? ids : []).map(id => String(id).trim()).filter(Boolean))].slice(0, DELIVERY_MAX_ORDERS);
        if (!clean.length) return { ok: true, acknowledged: [] };
        const acknowledged = await repo.ackOrders({ tenantId, ids: clean, at: new Date(now()).toISOString() });
        return { ok: true, acknowledged };
    }

    return { list, ack };
}
