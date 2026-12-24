// ============================================================
//  Lamsa — عامل تسليم الطلبات السحابية إلى SQLite (Phase 3)
//  At-least-once: التخزين المحلي أولاً، ثم ACK. التكرار لا يكرر الطلب.
// ============================================================

import crypto from 'node:crypto';
import { deliverySignature, checkOrderEntry } from './signatures.mjs';

function jsonMeta(db, key) {
    try { return JSON.parse(db.raw.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value || 'null'); } catch { return null; }
}

function setMeta(db, key, value) {
    db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value));
}

export function createOrderDeliveryWorker({
    db,
    endpoint = null,
    secret = null,
    tenantId = null,
    intervalMs = 15000,
    fetchImpl = globalThis.fetch,
    logger = console
} = {}) {
    const tenant = tenantId || db?.tenantId;
    let timer = null;
    let running = false;
    let stopped = false;
    let failures = 0;
    let last = null;

    function status() {
        return {
            configured: Boolean(endpoint && secret),
            running: Boolean(timer),
            tenantId: tenant,
            intervalMs,
            failures,
            last,
            cursor: jsonMeta(db, 'order_delivery_cursor')
        };
    }

    async function call(body) {
        const timestamp = Date.now();
        const raw = JSON.stringify(body);
        const signature = deliverySignature(body, timestamp, secret);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
            const response = await fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-lamsa-timestamp': String(timestamp),
                    'x-lamsa-signature': signature
                },
                body: raw,
                signal: controller.signal
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw Object.assign(new Error(payload.message || payload.error || `HTTP ${response.status}`), {
                    status: response.status, code: payload.error || 'DELIVERY_FAILED'
                });
            }
            return payload;
        } finally {
            clearTimeout(timeout);
        }
    }

    function storeOrder(entry) {
        // التوقيع إلزامي: لا نكتب أي طلب في SQLite قبل التحقق الكامل.
        const verdict = checkOrderEntry({ entry, tenantId: tenant, secret });
        if (!verdict.ok) return { inserted: false, id: null, error: verdict.error };
        const { cloudId, order } = verdict;
        const existing = db.raw.prepare('SELECT id FROM online_order_inbox WHERE cloud_id = ?').get(cloudId);
        if (existing) return { inserted: false, id: existing.id, existing: true };
        const id = `ord_${crypto.createHash('sha256').update(cloudId).digest('hex').slice(0, 24)}`;
        try {
            db.raw.prepare('INSERT INTO online_order_inbox(id, cloud_id, source, payload, status, received_at) VALUES(?,?,?,?,?,?)')
                .run(id, cloudId, 'cloud_delivery', JSON.stringify(order), 'pending', new Date().toISOString());
            return { inserted: true, id };
        } catch (error) {
            if (String(error?.message || '').includes('UNIQUE')) {
                const row = db.raw.prepare('SELECT id FROM online_order_inbox WHERE cloud_id = ?').get(cloudId);
                return { inserted: false, id: row?.id || null, existing: true };
            }
            throw error;
        }
    }

    async function runOnce() {
        if (!endpoint || !secret) {
            return { ok: false, error: 'DELIVERY_NOT_CONFIGURED', configured: false };
        }
        if (running) return { ok: false, error: 'ALREADY_RUNNING' };
        running = true;
        try {
            const cursor = jsonMeta(db, 'order_delivery_cursor');
            const list = await call({ action: 'list', tenantId: tenant, cursor: cursor?.cursor || null, limit: 25 });
            const orders = Array.isArray(list.orders) ? list.orders : [];
            const stored = [];
            const rejected = [];
            for (const entry of orders) {
                const result = storeOrder(entry);
                if (result.error) rejected.push({ cloudId: entry.cloudId, error: result.error });
                else stored.push({ cloudId: entry.cloudId, id: result.id, inserted: result.inserted });
            }
            // ACK إلزامي لكل طلب خُزّن (جديد أو موجود) قبل تحريك المؤشر.
            let ack = null;
            const requested = stored.map(entry => entry.cloudId);
            if (requested.length) {
                ack = await call({ action: 'ack', tenantId: tenant, ids: requested });
                if (!Array.isArray(ack.acknowledged)) throw Object.assign(new Error('ACK_REJECTED'), { code: 'ACK_REJECTED' });
                const acknowledged = new Set(ack.acknowledged.map(String));
                const missing = requested.filter(id => !acknowledged.has(String(id)));
                const unexpected = [...acknowledged].filter(id => !requested.includes(id));
                if (missing.length || unexpected.length || ack.acknowledged.length !== requested.length) {
                    throw Object.assign(new Error('ACK_MISMATCH'), { code: 'ACK_MISMATCH', missing, unexpected });
                }
            }
            // لا نتحرك فوق طلب مرفوض أو صفحة لم تُؤكَّد بالكامل.
            if (rejected.length) {
                const record = {
                    ok: false,
                    at: new Date().toISOString(),
                    error: 'ORDER_REJECTED',
                    fetched: orders.length,
                    stored: stored.filter(entry => entry.inserted).length,
                    existing: stored.filter(entry => !entry.inserted).length,
                    acknowledged: ack?.acknowledged?.length || 0,
                    rejected
                };
                setMeta(db, 'order_delivery_last', JSON.stringify(record));
                last = record;
                failures += 1;
                return record;
            }
            if (list.nextCursor) {
                setMeta(db, 'order_delivery_cursor', JSON.stringify({
                    cursor: list.nextCursor,
                    at: new Date().toISOString(),
                    acked: ack?.acknowledged?.length || 0
                }));
            }
            const record = {
                ok: true,
                at: new Date().toISOString(),
                fetched: orders.length,
                stored: stored.filter(entry => entry.inserted).length,
                existing: stored.filter(entry => !entry.inserted).length,
                acknowledged: ack?.acknowledged?.length || 0,
                rejected
            };
            setMeta(db, 'order_delivery_last', JSON.stringify(record));
            if (stored.length) db.audit({ actor: 'worker', action: 'orders.delivery', detail: `${record.stored} new • ${record.acknowledged} ack` });
            last = record;
            failures = 0;
            return record;
        } catch (error) {
            failures += 1;
            const record = {
                ok: false,
                at: new Date().toISOString(),
                error: error?.code || 'DELIVERY_FAILED',
                message: error?.message || 'تعذر تسليم الطلبات'
            };
            setMeta(db, 'order_delivery_last', JSON.stringify(record));
            last = record;
            logger.warn?.('[orders] delivery failed', error?.message);
            return record;
        } finally {
            running = false;
        }
    }

    function schedule(delay = intervalMs) {
        if (stopped) return;
        timer = setTimeout(async () => {
            timer = null;
            const result = await runOnce();
            if (stopped) return;
            const backoff = result?.ok
                ? intervalMs
                : Math.min(60000, intervalMs * Math.max(1, 2 ** Math.min(failures, 4)) + Math.floor(Math.random() * 500));
            schedule(backoff);
        }, delay);
        timer.unref?.();
    }

    function start() {
        if (!endpoint || !secret) return false;
        stopped = false;
        if (!timer) schedule(0);
        return true;
    }

    function stop() {
        stopped = true;
        if (timer) clearTimeout(timer);
        timer = null;
    }

    return { runOnce, start, stop, status, get running() { return Boolean(timer) || running; } };
}
