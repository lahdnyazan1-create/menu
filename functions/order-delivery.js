// ============================================================
//  Cloud Order Delivery API (Phase 3)
//  يعيد الطلبات غير المسلّمة فقط بعد التحقق من HMAC والوقت.
// ============================================================
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { createOrderDeliveryService, verifyDeliveryRequest, decodeDeliveryCursor } from './order-delivery-core.js';
import { FieldPath } from 'firebase-admin/firestore';

export function createOrderDeliveryHandler({ db, getSecret, secrets = [] }) {
    const repo = {
        async listPending({ tenantId, cursor, limit }) {
            // ترتيب مركّب: createdAtIso ثم معرّف المستند — يمنع فقد/تكرار
            // الطلبات التي تحمل نفس الطابع الزمني بين الصفحات.
            let query = db.collection('tenants').doc(tenantId).collection('orders')
                .where('deliveryStatus', '==', 'pending_delivery')
                .orderBy('createdAtIso', 'asc')
                .orderBy(FieldPath.documentId(), 'asc')
                .limit(limit);
            if (cursor) {
                const parsed = decodeDeliveryCursor(cursor);
                if (parsed.createdAtIso && parsed.id) query = query.startAfter(parsed.createdAtIso, parsed.id);
                else if (parsed.createdAtIso) query = query.startAfter(parsed.createdAtIso);
            }
            const snapshot = await query.get();
            return snapshot.docs.map(doc => ({ cloudId: doc.id, ...doc.data() }));
        },
        async ackOrders({ tenantId, ids, at }) {
            const ref = db.collection('tenants').doc(tenantId).collection('orders');
            const acknowledged = [];
            await db.runTransaction(async transaction => {
                const snaps = await Promise.all(ids.map(id => transaction.get(ref.doc(id))));
                snaps.forEach((snap, index) => {
                    if (!snap.exists) return;
                    transaction.set(ref.doc(ids[index]), {
                        deliveryStatus: 'acknowledged',
                        acknowledgedAt: at,
                        status: snap.data()?.status === 'pending' ? 'delivered_to_local' : (snap.data()?.status || 'delivered_to_local')
                    }, { merge: true });
                    acknowledged.push(ids[index]);
                });
            });
            return acknowledged;
        }
    };
    const service = createOrderDeliveryService({ repo, secret: getSecret() });

    return onRequest({ region: 'europe-west1', cors: false, invoker: 'public', timeoutSeconds: 30, secrets }, async (req, res) => {
        if (req.method !== 'POST') {
            res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
            return;
        }
        const body = req.body || {};
        const verdict = verifyDeliveryRequest({
            body,
            headers: req.headers,
            secret: getSecret()
        });
        if (!verdict.ok) {
            res.status(verdict.status).json({ ok: false, error: verdict.error });
            return;
        }
        try {
            if (body.action === 'list') {
                const result = await service.list({ tenantId: body.tenantId, cursor: body.cursor, limit: body.limit });
                res.status(200).json(result);
                return;
            }
            if (body.action === 'ack') {
                const result = await service.ack({ tenantId: body.tenantId, ids: body.ids });
                res.status(200).json(result);
                return;
            }
            res.status(400).json({ ok: false, error: 'INVALID_ACTION' });
        } catch (error) {
            logger.error('[orderDelivery]', body.tenantId, error?.message);
            res.status(error?.status || 500).json({ ok: false, error: error?.code || 'DELIVERY_FAILED' });
        }
    });
}
