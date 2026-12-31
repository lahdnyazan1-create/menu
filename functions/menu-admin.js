// ============================================================
//  Lamsa E-Menu — غلاف Cloud Functions (callables)
//  ------------------------------------------------------------
//  المنطق كله في menu-admin-service.js (قابل للاختبار بلا Firebase).
//  هذا الملف يغلّف الأخطاء إلى HttpsError فقط.
// ============================================================
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { createMenuAdminService } from './menu-admin-service.js';

const REGION = 'europe-west1';

function fail(error) {
    if (error instanceof HttpsError) throw error;
    const code = error?.code || 'MENU_ADMIN_FAILED';
    const map = {
        UNAUTHENTICATED: 'unauthenticated',
        FORBIDDEN: 'permission-denied',
        TENANT_FORBIDDEN: 'permission-denied',
        INVALID_MENU: 'invalid-argument'
    };
    throw new HttpsError(map[code] || 'internal', error?.message || 'تعذّر تنفيذ عملية المنيو', { code });
}

export function createMenuAdminFunctions({ db } = {}) {
    const service = createMenuAdminService({ db });
    const callable = handler => onCall(
        { region: REGION, memory: '256MiB', timeoutSeconds: 60 },
        async request => {
            try {
                return { ok: true, ...(await handler(request)) };
            } catch (error) {
                fail(error);
            }
        }
    );
    return {
        menuAdminGet: callable(service.get),
        menuAdminSave: callable(service.save),
        menuAdminPublish: callable(service.publish),
        menuAdminVersions: callable(service.versions)
    };
}
