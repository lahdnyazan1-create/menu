// ============================================================
//  إصلاح بيانات المنيو العام لمطعم قائم
// ------------------------------------------------------------
//  الاستخدام (من GitHub Actions أو محلياً بصلاحية Admin):
//    node functions/scripts/repair-menu.mjs --slug al-arabi --mode inspect
//    node functions/scripts/repair-menu.mjs --slug al-arabi --mode repair --publish
//
//  لا يطبع أي قيم شخصية (هاتف/عنوان/أسعار). يطبع أعداداً وأسماء حقول فقط.
//  لا يمسح أي بيانات: الكتابة على public/profile و menu_versions/published
//  وأرشفة النسخة السابقة ضمن menu_versions فقط.
// ============================================================

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { buildCatalogFromDocs, catalogHash, describeCatalog } from '../catalog-core.js';
import { buildPublicProfile } from '../public-profile-core.js';
import { publishedDoc } from '../publishing-core.js';

const MAX_DOCS = 5000;

function parseArgs(argv) {
    const args = { mode: 'inspect', publish: false, force: false, allowUnownedGlobal: false, slug: '' };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--slug') { args.slug = String(argv[index + 1] || '').trim().toLowerCase(); index += 1; }
        else if (arg === '--mode') { args.mode = String(argv[index + 1] || 'inspect').trim(); index += 1; }
        else if (arg === '--publish') args.publish = true;
        else if (arg === '--force') args.force = true;
        else if (arg === '--allow-unowned-global') args.allowUnownedGlobal = true;
    }
    return args;
}

function safeSlug(value) {
    return /^[a-z0-9][a-z0-9-]{1,58}$/.test(String(value || ''));
}

function docsOf(snapshot) {
    return snapshot.docs.map(item => ({ id: item.id, ...(item.data() || {}) }));
}

function ownerKeys(data = {}) {
    return [data.tenantId, data.slug, data.restaurantId, data.restaurantSlug, data.tenant]
        .filter(value => typeof value === 'string')
        .map(value => value.trim().toLowerCase());
}

function ownedBy(doc, slug) {
    return ownerKeys(doc).includes(slug);
}

function summarizeDoc(doc) {
    if (!doc) return null;
    const data = doc.data() || {};
    return {
        exists: true,
        fields: Object.keys(data).sort(),
        active: data.active !== false,
        status: data.status || null,
        version: data.version ?? data.versionNo ?? null,
        productCount: data.productCount ?? null,
        catalogProducts: Array.isArray(data.catalog?.products) ? data.catalog.products.length : null,
        catalogCategories: Array.isArray(data.catalog?.categories) ? data.catalog.categories.length : null
    };
}

async function loadTenantMenu(db, slug, { allowUnownedGlobal }) {
    const tenantRef = db.doc(`tenants/${slug}`);
    const [tenantSnap, categoriesSnap, productsSnap] = await Promise.all([
        tenantRef.get(),
        tenantRef.collection('categories').limit(MAX_DOCS).get().catch(() => null),
        tenantRef.collection('products').limit(MAX_DOCS).get().catch(() => null)
    ]);
    const categories = categoriesSnap ? docsOf(categoriesSnap) : [];
    const products = productsSnap ? docsOf(productsSnap) : [];
    const source = { kind: 'tenant', categories: categories.length, products: products.length };

    if (categories.length || products.length) {
        return { tenantSnap, categories, products, source };
    }

    const [globalCats, globalProds] = await Promise.all([
        db.collection('categories').limit(MAX_DOCS).get().catch(() => null),
        db.collection('products').limit(MAX_DOCS).get().catch(() => null)
    ]);
    const allCats = globalCats ? docsOf(globalCats) : [];
    const allProds = globalProds ? docsOf(globalProds) : [];
    const ownedCats = allCats.filter(doc => ownedBy(doc, slug));
    const ownedProds = allProds.filter(doc => ownedBy(doc, slug));
    if (ownedCats.length || ownedProds.length) {
        return {
            tenantSnap,
            categories: ownedCats,
            products: ownedProds,
            source: { kind: 'global-owned', categories: ownedCats.length, products: ownedProds.length, globalCategories: allCats.length, globalProducts: allProds.length }
        };
    }

    const unownedCats = allCats.filter(doc => ownerKeys(doc).length === 0);
    const unownedProds = allProds.filter(doc => ownerKeys(doc).length === 0);
    if (allowUnownedGlobal && (unownedCats.length || unownedProds.length)) {
        return {
            tenantSnap,
            categories: unownedCats,
            products: unownedProds,
            source: { kind: 'global-legacy', categories: unownedCats.length, products: unownedProds.length, globalCategories: allCats.length, globalProducts: allProds.length }
        };
    }

    return {
        tenantSnap,
        categories: [],
        products: [],
        source: {
            kind: 'none',
            categories: 0,
            products: 0,
            globalCategories: allCats.length,
            globalProducts: allProds.length,
            unownedGlobalCategories: unownedCats.length,
            unownedGlobalProducts: unownedProds.length
        }
    };
}

function mergedTenantData(tenantSnap, platformSnap) {
    const legacy = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
    const platform = platformSnap.exists ? (platformSnap.data() || {}) : {};
    const statusActive = !platform.status || platform.status === 'active';
    return {
        ...platform,
        ...legacy,
        active: legacy.active !== false && statusActive
    };
}

async function inspect(db, slug) {
    const tenantRef = db.doc(`tenants/${slug}`);
    const [tenantSnap, platformSnap, profileSnap, publishedSnap, loaded] = await Promise.all([
        tenantRef.get(),
        db.doc(`platformTenants/${slug}`).get().catch(() => null),
        tenantRef.collection('public').doc('profile').get().catch(() => null),
        tenantRef.collection('menu_versions').doc('published').get().catch(() => null),
        loadTenantMenu(db, slug, { allowUnownedGlobal: false })
    ]);

    let catalog = null;
    if (loaded.categories.length || loaded.products.length) {
        const data = mergedTenantData(tenantSnap, platformSnap || { exists: false });
        catalog = buildCatalogFromDocs({ slug, tenant: data, categories: loaded.categories, products: loaded.products });
    }

    return {
        slug,
        tenant: summarizeDoc(tenantSnap),
        platformTenant: summarizeDoc(platformSnap),
        publicProfile: profileSnap?.exists
            ? { exists: true, fields: Object.keys(profileSnap.data() || {}).sort(), active: profileSnap.data()?.active !== false }
            : { exists: false },
        published: summarizeDoc(publishedSnap),
        source: loaded.source,
        builtCatalog: catalog ? describeCatalog(catalog) : null,
        builtHash: catalog ? catalogHash(catalog).slice(0, 16) : null
    };
}

async function repair(db, slug, { publish, force, allowUnownedGlobal }) {
    const tenantRef = db.doc(`tenants/${slug}`);
    const [tenantSnap, platformSnap, publishedSnap, loaded] = await Promise.all([
        tenantRef.get(),
        db.doc(`platformTenants/${slug}`).get().catch(() => null),
        tenantRef.collection('menu_versions').doc('published').get().catch(() => null),
        loadTenantMenu(db, slug, { allowUnownedGlobal })
    ]);

    if (!tenantSnap.exists && !(platformSnap && platformSnap.exists)) {
        throw new Error(`لا يوجد مطعم بالرابط «${slug}» في tenants أو platformTenants`);
    }
    if (!tenantSnap.exists) {
        throw new Error(`وثيقة tenants/${slug} غير موجودة — أنشئها أولاً من لوحة المنصة ثم أعد المحاولة`);
    }
    if (!loaded.categories.length && !loaded.products.length) {
        throw new Error(`لا توجد أقسام/أصناف لـ tenants/${slug}. استخدم --allow-unowned-global فقط إن كانت البيانات القديمة بلا معرّف مطعم.`);
    }

    const data = mergedTenantData(tenantSnap, platformSnap || { exists: false });
    const profile = buildPublicProfile({ slug, ...data });
    const profileRef = tenantRef.collection('public').doc('profile');
    const currentProfile = await profileRef.get();
    const profileChanged = !currentProfile.exists
        || JSON.stringify(currentProfile.data() || {}) !== JSON.stringify(profile);
    if (profileChanged || force) {
        await profileRef.set(profile);
    }

    const catalog = buildCatalogFromDocs({ slug, tenant: data, categories: loaded.categories, products: loaded.products });
    const hash = catalogHash(catalog);
    const current = publishedSnap.exists ? (publishedSnap.data() || {}) : null;
    const sameCatalog = Boolean(current && current.hash === hash && current.active !== false && current.unpublished !== true);
    const shouldWrite = !current || force || (publish && !sameCatalog);
    let published = false;
    let version = current?.version ?? current?.versionNo ?? 0;

    if (shouldWrite) {
        version = Math.max(Number(current?.version || current?.versionNo || 0), 0) + 1;
        if (current) {
            const archiveId = `v${current.version ?? current.versionNo ?? version}-${String(current.hash || '').slice(0, 8) || 'old'}`;
            await tenantRef.collection('menu_versions').doc(archiveId).set({
                ...current,
                archivedAt: new Date().toISOString()
            }, { merge: true });
        }
        await tenantRef.collection('menu_versions').doc('published').set(publishedDoc({
            tenantId: slug,
            version,
            hash,
            publishedAt: new Date().toISOString(),
            catalog
        }));
        published = true;
        if (platformSnap && platformSnap.exists) {
            await db.doc(`platformTenants/${slug}`).set({
                publishedMenu: {
                    version,
                    hash,
                    publishedAt: new Date().toISOString(),
                    productCount: catalog.products.length
                },
                updatedAt: FieldValue.serverTimestamp()
            }, { merge: true });
        }
    } else {
        version = current.version ?? current.versionNo ?? version;
    }

    return {
        slug,
        mode: 'repair',
        source: loaded.source,
        profile: { written: profileChanged || force, active: profile.active !== false },
        catalog: describeCatalog(catalog),
        hash: hash.slice(0, 16),
        published: {
            written: published,
            version,
            unchanged: !published,
            skippedReason: published ? null : (sameCatalog ? 'same-catalog' : 'existing-published-needs---publish')
        },
        tenantFields: Object.keys(data).sort()
    };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!safeSlug(args.slug)) {
        console.error('استخدم --slug بمعرّف صالح (حروف لاتينية صغيرة/أرقام/شرطة).');
        process.exitCode = 2;
        return;
    }
    if (!['inspect', 'repair'].includes(args.mode)) {
        console.error('الوضع يجب أن يكون inspect أو repair.');
        process.exitCode = 2;
        return;
    }

    initializeApp({ credential: applicationDefault() });
    const db = getFirestore();

    if (args.mode === 'inspect') {
        const report = await inspect(db, args.slug);
        console.log(`REPAIR_REPORT=${JSON.stringify(report)}`);
        return;
    }
    if (!args.publish) {
        console.log('تنبيه: وضع repair بدون --publish يكتب الملف العام فقط، وينشر المنيو إن لم يكن منشوراً.');
    }
    const report = await repair(db, args.slug, { publish: args.publish, force: args.force, allowUnownedGlobal: args.allowUnownedGlobal });
    console.log(`REPAIR_REPORT=${JSON.stringify(report)}`);
}

main().catch(error => {
    console.error(`فشل إصلاح المنيو: ${error?.message || error}`);
    process.exitCode = 1;
});
