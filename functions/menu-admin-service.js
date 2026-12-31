// ============================================================
//  Lamsa E-Menu — خدمة مستقلة قابلة للاختبار (بلا Firebase SDK)
//  ------------------------------------------------------------
//  * مستقلة عن Desktop والترخيص وقاعدة POS.
//  * تتحقق من هوية Firebase Auth (uid) وعضوية المطعم وصلاحية menu.manage.
//  * تقرأ/تكتب مسودة المنيو وتنشر menu_versions/published فقط.
// ============================================================
import { normalizeMenuDraft, buildPublishPayload, buildPublicProfile, buildBrandingDoc } from './menu-admin-core.js';

function tenantSlug(value) {
    const slug = String(value || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,58}$/.test(slug)) throw Object.assign(new Error('معرّف مطعم غير صالح'), { code: 'INVALID_MENU' });
    return slug;
}

export function createMenuAdminService({ db } = {}) {
    if (!db) throw new Error('menu admin requires Firestore');

    async function access(request, slug) {
        if (!request.auth?.uid) throw Object.assign(new Error('يجب تسجيل الدخول'), { code: 'UNAUTHENTICATED' });
        const uid = request.auth.uid;
        const [userSnap, memberSnap, platformSnap] = await Promise.all([
            db.doc(`users/${uid}`).get(),
            db.doc(`tenants/${slug}/members/${uid}`).get(),
            db.doc(`platformTenants/${slug}`).get()
        ]);
        const user = userSnap.exists ? userSnap.data() || {} : {};
        if (user.active === false) throw Object.assign(new Error('الحساب موقوف'), { code: 'FORBIDDEN' });
        const platformAdmin = request.auth.token?.platformAdmin === true || user.platformAdmin === true;
        if (platformAdmin) return { uid, platformAdmin: true, role: 'platform' };
        const member = memberSnap.exists ? memberSnap.data() || {} : null;
        const fallbackOwner = !member && user.tenantId === slug && ['owner', 'manager'].includes(String(user.role || ''));
        if (!member && !fallbackOwner) throw Object.assign(new Error('لا تملك عضوية هذا المطعم'), { code: 'TENANT_FORBIDDEN' });
        const active = member ? member.active !== false : true;
        const role = member?.role || user.role;
        const permissions = Array.isArray(member?.permissions) ? member.permissions : [];
        const allowed = active && (role === 'owner' || role === 'manager'
            || permissions.includes('menu.manage') || permissions.includes('*'));
        if (!allowed) throw Object.assign(new Error('صلاحية إدارة المنيو مطلوبة'), { code: 'FORBIDDEN' });
        // المنيو الإلكتروني يعمل حتى لو كان الاشتراك/الترخيص منتهياً.
        return { uid, platformAdmin: false, role, tenantStatus: platformSnap.exists ? platformSnap.data()?.status : null };
    }

    async function loadDraft(slug) {
        const snap = await db.doc(`tenants/${slug}/menuAdmin/draft`).get();
        return snap.exists ? snap.data() : null;
    }

    async function loadPublished(slug) {
        const snap = await db.doc(`tenants/${slug}/menu_versions/published`).get();
        return snap.exists ? snap.data() : null;
    }


    return {
        async get(request) {
            const slug = tenantSlug(request.data?.slug);
            const accessInfo = await access(request, slug);
            const [draft, published] = await Promise.all([loadDraft(slug), loadPublished(slug)]);
            return {
                tenantId: slug,
                access: { role: accessInfo.role, platformAdmin: accessInfo.platformAdmin },
                draft: draft || normalizeMenuDraft({ restaurant: { name: slug } }, { tenantId: slug }),
                published: published ? {
                    version: published.version || published.versionNo || null,
                    publishedAt: published.publishedAt || null,
                    hash: published.hash || null,
                    productCount: published.productCount || published.catalog?.products?.length || 0
                } : null,
                previewUrl: `/r/${slug}`,
                standalone: true
            };
        },

        async save(request) {
            const slug = tenantSlug(request.data?.slug);
            await access(request, slug);
            const draft = normalizeMenuDraft(request.data?.draft || {}, { tenantId: slug });
            if (!draft.restaurant.name) throw Object.assign(new Error('اسم المطعم مطلوب'), { code: 'INVALID_MENU' });
            const saved = {
                ...draft,
                updatedAt: new Date().toISOString(),
                updatedBy: request.auth.uid
            };
            await db.doc(`tenants/${slug}/menuAdmin/draft`).set(saved, { merge: false });
            return { draft: saved };
        },

        async publish(request) {
            const slug = tenantSlug(request.data?.slug);
            const accessInfo = await access(request, slug);
            const draft = await loadDraft(slug) || normalizeMenuDraft(request.data?.draft || {}, { tenantId: slug });
            if (!draft.restaurant?.name) throw Object.assign(new Error('احفظ بيانات المطعم قبل النشر'), { code: 'INVALID_MENU' });
            const ref = db.collection('tenants').doc(slug);
            const publishedRef = ref.collection('menu_versions').doc('published');
            const platformRef = db.collection('platformTenants').doc(slug);
            const now = new Date().toISOString();
            let result = null;
            await db.runTransaction(async transaction => {
                const [current, platform] = await Promise.all([
                    transaction.get(publishedRef),
                    transaction.get(platformRef)
                ]);
                const currentData = current.exists ? current.data() || {} : {};
                const baseVersion = Math.max(Number(currentData.version || currentData.versionNo || 0), 0);
                const { payload, draft: cleanDraft } = buildPublishPayload({
                    tenantId: slug, draft, version: baseVersion + 1, now
                });
                if (current.exists && currentData.hash === payload.hash && currentData.active !== false && currentData.unpublished !== true) {
                    result = { duplicate: true, version: currentData.version || currentData.versionNo || baseVersion, hash: payload.hash };
                    return;
                }
                if (current.exists) {
                    transaction.set(ref.collection('menu_versions').doc(`v${baseVersion}-${String(currentData.hash || '').slice(0, 8)}`), {
                        ...currentData, archivedAt: now
                    });
                }
                transaction.set(publishedRef, {
                    version: payload.version,
                    versionNo: payload.version,
                    hash: payload.hash,
                    status: 'published',
                    active: true,
                    unpublished: false,
                    stale: false,
                    catalog: payload.catalog,
                    publishedAt: now,
                    productCount: payload.catalog.products.length,
                    publishedBy: accessInfo.uid,
                    source: 'menu-admin'
                });
                transaction.set(ref.collection('public').doc('profile'), buildPublicProfile(cleanDraft), { merge: true });
                transaction.set(ref.collection('branding').doc('published'), buildBrandingDoc(cleanDraft), { merge: true });
                transaction.set(ref.collection('menuAdmin').doc('draft'), {
                    publishedVersion: payload.version,
                    publishedHash: payload.hash,
                    publishedAt: now
                }, { merge: true });
                if (platform.exists) {
                    transaction.set(platformRef, {
                        publishedMenu: {
                            version: payload.version,
                            hash: payload.hash,
                            publishedAt: now,
                            productCount: payload.catalog.products.length
                        },
                        updatedAt: now
                    }, { merge: true });
                }
                result = {
                    duplicate: false,
                    version: payload.version,
                    hash: payload.hash,
                    productCount: payload.catalog.products.length,
                    previewUrl: `/r/${slug}`
                };
            });
            return result;
        },

        async versions(request) {
            const slug = tenantSlug(request.data?.slug);
            await access(request, slug);
            const snap = await db.collection('tenants').doc(slug).collection('menu_versions').limit(30).get();
            const versions = snap.docs.map(doc => {
                const data = doc.data() || {};
                return {
                    id: doc.id,
                    version: data.version || data.versionNo || null,
                    publishedAt: data.publishedAt || data.archivedAt || null,
                    archivedAt: data.archivedAt || null,
                    productCount: data.productCount || data.catalog?.products?.length || 0,
                    current: doc.id === 'published'
                };
            }).sort((left, right) => String(right.publishedAt || '').localeCompare(String(left.publishedAt || '')));
            return { versions };
        }
    };
}
