// ============================================================
//  Cloud → Local Order Delivery — نواة نقية (Phase 3)
//  At-least-once + Idempotent processing. ACK بعد التثبيت المحلي.
// ============================================================

import crypto from 'node:crypto';

export const DELIVERY_MAX_ORDERS = 50;
export const DELIVERY_CLOCK_SKEW_SECONDS = 300;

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

export function orderSignature(tenantId, cloudId, order, secret) {
    return crypto.createHmac('sha256', String(secret || ''))
        .update(`${tenantId}\n${cloudId}\n${canonicalJson(order)}`).digest('hex');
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
        const orders = rows.map(row => {
            const order = row.order || row;
            const cloudId = String(row.cloudId || row.id || order.id || '');
            return {
                cloudId,
                order,
                deliveryStatus: 'pending_delivery',
                signature: orderSignature(tenantId, cloudId, order, secret)
            };
        }).filter(row => row.cloudId);
        const nextCursor = rows.length === size ? (rows.at(-1)?.createdAtIso || rows.at(-1)?.cursor || null) : null;
        return { ok: true, orders, nextCursor, serverTime: new Date(now()).toISOString() };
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
