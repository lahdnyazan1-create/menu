// ============================================================
//  Cloud Backup API (M3.4) — يستقبل النسخة المشفرة فقط
//  التخزين عبر Admin SDK؛ لا وصول مباشر من المتصفح.
// ============================================================
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { verifyAndValidateUpload, verifyDownloadRequest, backupStoragePath } from './backups-core.js';

export function createBackupUploadHandler({ bucket, getSecret, secrets = [] }) {
    return onRequest({ region: 'europe-west1', cors: false, invoker: 'public', timeoutSeconds: 300, memory: '512MiB', secrets }, async (req, res) => {
        if (req.method === 'GET' || req.method === 'HEAD') {
            const verdict = verifyDownloadRequest({ headers: req.headers, secret: getSecret() });
            if (!verdict.ok) {
                res.status(verdict.status || 400).json({ ok: false, error: verdict.error });
                return;
            }
            const target = backupStoragePath(verdict.tenantId, verdict.name);
            try {
                const file = bucket.file(target);
                const [exists] = await file.exists();
                if (!exists) {
                    res.status(404).json({ ok: false, error: 'BACKUP_NOT_FOUND' });
                    return;
                }
                const [metadata] = await file.getMetadata();
                const [buffer] = await file.download();
                res.set('content-type', 'application/octet-stream');
                res.set('x-lamsa-checksum', String(metadata?.metadata?.checksum || ''));
                res.set('x-lamsa-backup-size', String(buffer.length));
                if (req.method === 'HEAD') { res.status(200).end(); return; }
                res.status(200).send(buffer);
            } catch (error) {
                logger.error('[backupDownload]', verdict.tenantId, error?.message);
                res.status(500).json({ ok: false, error: 'BACKUP_DOWNLOAD_FAILED' });
            }
            return;
        }
        if (req.method !== 'POST') {
            res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
            return;
        }
        const verdict = verifyAndValidateUpload({
            headers: req.headers,
            body: req.rawBody,
            secret: getSecret()
        });
        if (!verdict.ok) {
            res.status(verdict.status || 400).json({ ok: false, error: verdict.error });
            return;
        }
        const target = backupStoragePath(verdict.tenantId, verdict.name);
        try {
            const file = bucket.file(target);
            const [exists] = await file.exists();
            if (exists) {
                const [metadata] = await file.getMetadata();
                if (metadata?.metadata?.checksum === verdict.checksum) {
                    res.status(200).json({ ok: true, duplicate: true, id: target, checksum: verdict.checksum });
                    return;
                }
            }
            await file.save(req.rawBody, {
                resumable: false,
                contentType: 'application/octet-stream',
                metadata: { metadata: { checksum: verdict.checksum, tenantId: verdict.tenantId, size: verdict.size } }
            });
            res.status(200).json({ ok: true, duplicate: false, id: target, checksum: verdict.checksum });
        } catch (error) {
            logger.error('[backupUpload]', verdict.tenantId, error?.message);
            res.status(500).json({ ok: false, error: 'BACKUP_UPLOAD_FAILED' });
        }
    });
}
