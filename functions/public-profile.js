import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { buildPublicProfile } from './public-profile-core.js';

/**
 * يبقي tenants/{slug}/public/profile مطابقاً للوثيقة الأم.
 * الحقول العامة فقط تُنسخ — لا ترخيص ولا اشتراك ولا حدود.
 */
export function createPublicProfileSync({ logger = console } = {}) {
    return onDocumentWritten(
        { region: 'europe-west1', document: 'tenants/{tenantId}', memory: '256MiB', timeoutSeconds: 30 },
        async event => {
            const after = event.data?.after;
            if (!after?.exists) return;
            const data = after.data() || {};
            let profile;
            try {
                profile = buildPublicProfile({ slug: event.params.tenantId, ...data });
            } catch (err) {
                logger.error('[publicProfile] invalid tenant', event.params.tenantId, err?.message);
                return;
            }
            await event.data.after.ref.collection('public').doc('profile').set(profile);
        }
    );
}
