import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { verifyMonitoringSignature, buildMonitoringPayload } from './monitoring-core.js';

export function createMonitoringHandler({ db, getSecret, secrets = [] }) {
    return onRequest({ region: 'europe-west1', cors: false, invoker: 'public', timeoutSeconds: 30, secrets }, async (req, res) => {
        if (req.method !== 'POST') {
            res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
            return;
        }
        const body = req.body || {};
        if (!verifyMonitoringSignature(body, req.headers['x-lamsa-signature'], getSecret())) {
            res.status(401).json({ ok: false, error: 'BAD_SIGNATURE' });
            return;
        }
        const payload = buildMonitoringPayload(body);
        if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(payload.tenantId)) {
            res.status(400).json({ ok: false, error: 'INVALID_TENANT' });
            return;
        }
        try {
            await db.collection('monitoring').doc(payload.tenantId).set({
                ...payload,
                receivedAt: new Date().toISOString()
            }, { merge: true });
            res.status(200).json({ ok: true });
        } catch (error) {
            logger.error('[monitoring]', payload.tenantId, error?.message);
            res.status(500).json({ ok: false, error: 'MONITORING_FAILED' });
        }
    });
}
