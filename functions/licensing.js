// ============================================================
//  Cloud Licensing API (Phase 4)
//  طلب موقّع HMAC، استجابة موقّعة أيضاً. لا أسرار في العميل.
// ============================================================
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import {
    createLicensingService, verifyLicenseRequest, licenseSignature
} from './licensing-core.js';

export function createLicenseHandler({ db, getSecret, secrets = [] }) {
    const repo = {
        async getTenant(tenantId) {
            const snap = await db.collection('tenants').doc(tenantId).get();
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
        },
        async getDevice(tenantId, installationId) {
            const snap = await db.collection('tenants').doc(tenantId).collection('devices').doc(installationId).get();
            return snap.exists ? { installationId, ...snap.data() } : null;
        },
        async saveDevice(tenantId, installationId, record) {
            await db.collection('tenants').doc(tenantId).collection('devices').doc(installationId)
                .set(record, { merge: true });
            return record;
        },
        async touchDevice(tenantId, installationId, patch) {
            await db.collection('tenants').doc(tenantId).collection('devices').doc(installationId)
                .set(patch, { merge: true });
        },
        async revokeDevice(tenantId, installationId, { at, reason }) {
            await db.collection('tenants').doc(tenantId).collection('devices').doc(installationId)
                .set({ status: 'revoked', revokedAt: at, revokeReason: reason || '' }, { merge: true });
        }
    };
    const service = createLicensingService({ repo });

    return onRequest({ region: 'europe-west1', cors: false, invoker: 'public', timeoutSeconds: 20, secrets }, async (req, res) => {
        if (req.method !== 'POST') {
            res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
            return;
        }
        const body = req.body || {};
        const secret = getSecret();
        const verdict = verifyLicenseRequest({ body, headers: req.headers, secret });
        if (!verdict.ok) {
            res.status(verdict.status).json({ ok: false, error: verdict.error });
            return;
        }
        try {
            let payload;
            if (body.action === 'register') {
                payload = await service.register({
                    tenantId: body.tenantId,
                    installationId: body.installationId,
                    deviceId: body.deviceId,
                    platform: body.platform,
                    appVersion: body.appVersion
                });
            } else if (body.action === 'refresh') {
                payload = await service.refresh({ tenantId: body.tenantId, installationId: body.installationId });
            } else {
                res.status(400).json({ ok: false, error: 'INVALID_ACTION' });
                return;
            }
            const timestamp = String(Date.now());
            res.set('x-lamsa-timestamp', timestamp);
            res.set('x-lamsa-signature', licenseSignature(payload, timestamp, secret));
            res.status(payload.ok === false && payload.error === 'TENANT_NOT_FOUND' ? 404 : 200).json(payload);
        } catch (error) {
            logger.error('[licensing]', body.tenantId, error?.message);
            res.status(error?.status || 500).json({ ok: false, error: error?.code || 'LICENSE_CHECK_FAILED' });
        }
    });
}
