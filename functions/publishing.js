// ============================================================
//  نقطة النشر السحابية (M2.1) — HMAC + Firestore Transaction
// ============================================================
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { verifyPublishSignature, normalizePublishPayload, publishedDoc } from './publishing-core.js';

export function createPublishHandler({ db, getSecret, secrets = [] }) {
    return onRequest({ region: 'europe-west1', cors: false, invoker: 'public', timeoutSeconds: 60, secrets }, async (req, res) => {
        if (req.method !== 'POST') {
            res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
            return;
        }
        const secret = getSecret();
        if (!secret) {
            res.status(503).json({ ok: false, error: 'PUBLISH_SECRET_MISSING' });
            return;
        }
        const body = req.body || {};
        if (!verifyPublishSignature(body, req.headers['x-lamsa-signature'], secret)) {
            res.status(401).json({ ok: false, error: 'BAD_SIGNATURE' });
            return;
        }
        let payload;
        try {
            payload = normalizePublishPayload(body);
        } catch (error) {
            res.status(error.status || 400).json({ ok: false, error: error.code || 'INVALID_PAYLOAD', message: error.message });
            return;
        }
        if (String(req.headers['x-lamsa-tenant'] || '') !== payload.tenantId) {
            res.status(400).json({ ok: false, error: 'TENANT_MISMATCH' });
            return;
        }
        const ref = db.collection('tenants').doc(payload.tenantId).collection('menu_versions');
        const platformRef = db.collection('platformTenants').doc(payload.tenantId);
        try {
            const result = await db.runTransaction(async transaction => {
                const current = await transaction.get(ref.doc('published'));
                const platformDoc = await transaction.get(platformRef);
                const data = current.exists ? current.data() || {} : {};
                if (data.hash === payload.hash && data.active !== false && data.unpublished !== true) {
                    return { duplicate: true, version: data.version ?? data.versionNo ?? payload.version, id: 'published' };
                }
                const nextVersion = Math.max(Number(data.version || data.versionNo || 0), payload.version);
                const doc = publishedDoc({ ...payload, version: nextVersion });
                if (current.exists) {
                    transaction.set(ref.doc(`v${nextVersion}-${payload.hash.slice(0, 8)}`), { ...data, archivedAt: new Date().toISOString() });
                }
                transaction.set(ref.doc('published'), doc);
                if (platformDoc.exists) {
                    transaction.set(platformRef, {
                        publishedMenu: {
                            version: nextVersion,
                            hash: payload.hash,
                            publishedAt: payload.publishedAt,
                            productCount: doc.productCount
                        },
                        updatedAt: new Date().toISOString()
                    }, { merge: true });
                }
                return { duplicate: false, version: nextVersion, id: 'published' };
            });
            res.status(200).json({ ok: true, ...result });
        } catch (error) {
            logger.error('[publishMenu]', payload.tenantId, error?.message);
            res.status(500).json({ ok: false, error: 'PUBLISH_FAILED' });
        }
    });
}
