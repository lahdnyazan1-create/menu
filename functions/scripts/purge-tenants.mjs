// ============================================================
//  حذف كل المطاعم ما عدا مطعم مستهدف واحد
// ------------------------------------------------------------
//  الاستخدام:
//    node functions/scripts/purge-tenants.mjs --keep al-arabi --mode inspect
//    node functions/scripts/purge-tenants.mjs --keep al-arabi --mode delete \
//      --confirm DELETE-OTHER-TENANTS --backup-file /path/backup.json
//
//  الحذف يشمل افتراضياً:
//    tenants/{other} + كل مجموعاته الفرعية
//    platformTenants/{other} + كل مجموعاته الفرعية
//    platformInvoices / platformAudit / platformNotifications الخاصة بالآخرين
//    مستندات users المرتبطة بمطاعم أخرى (مع إبقاء مسؤولي المنصة)
//
//  خيارات إضافية (افتراضية off):
//    --delete-auth      حذف حسابات Firebase Auth للمستخدمين المحذوفين
//    --delete-storage   حذف ملفات Storage تحت tenants/{other}/
//    --include-legacy   حذف مجموعات categories/products القديمة العامة
//
//  لا يطبع أي بريد/هاتف. يُنشئ نسخة JSON قبل الحذف عند تمرير --backup-file.
// ============================================================

import fs from 'node:fs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { buildPurgePlan, assertPlanSafe, PURGE_CONFIRMATION } from '../purge-core.js';

const MAX_SCAN = 10000;

function parseArgs(argv) {
    const args = {
        keep: 'al-arabi',
        mode: 'inspect',
        confirm: '',
        backupFile: '',
        bucket: process.env.FIREBASE_STORAGE_BUCKET || '',
        deleteAuth: false,
        deleteStorage: false,
        includeLegacy: false
    };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--keep') { args.keep = String(argv[index + 1] || '').trim().toLowerCase(); index += 1; }
        else if (arg === '--mode') { args.mode = String(argv[index + 1] || 'inspect').trim(); index += 1; }
        else if (arg === '--confirm') { args.confirm = String(argv[index + 1] || '').trim(); index += 1; }
        else if (arg === '--backup-file') { args.backupFile = String(argv[index + 1] || '').trim(); index += 1; }
        else if (arg === '--bucket') { args.bucket = String(argv[index + 1] || '').trim(); index += 1; }
        else if (arg === '--delete-auth') args.deleteAuth = true;
        else if (arg === '--delete-storage') args.deleteStorage = true;
        else if (arg === '--include-legacy') args.includeLegacy = true;
    }
    return args;
}

function isSlug(value) {
    return /^[a-z0-9][a-z0-9-]{1,58}$/.test(String(value || ''));
}

function serialize(value) {
    if (value == null) return value;
    if (typeof value?.toDate === 'function') return value.toDate().toISOString();
    if (Array.isArray(value)) return value.map(serialize);
    if (typeof value === 'object') {
        if (typeof value.toJSON === 'function') {
            try { return serialize(value.toJSON()); } catch { /* fall through */ }
        }
        const out = {};
        for (const [key, item] of Object.entries(value)) out[key] = serialize(item);
        return out;
    }
    return value;
}

async function countDocs(collectionRef) {
    try {
        const snap = await collectionRef.limit(1).get();
        if (typeof collectionRef.count === 'function') {
            const aggregate = await collectionRef.count().get();
            return Number(aggregate.data().count) || 0;
        }
        return snap.empty ? 0 : 1;
    } catch {
        return 0;
    }
}

async function docSummary(docRef) {
    const [snap, collections] = await Promise.all([docRef.get(), docRef.listCollections().catch(() => [])]);
    const subcollections = {};
    for (const collectionRef of collections) {
        subcollections[collectionRef.id] = await countDocs(collectionRef);
    }
    return {
        exists: snap.exists,
        fields: snap.exists ? Object.keys(snap.data() || {}).sort() : [],
        subcollections
    };
}

async function dumpDoc(docRef, depth = 0) {
    const snap = await docRef.get();
    if (!snap.exists) return null;
    const record = { id: docRef.id, path: docRef.path, data: serialize(snap.data() || {}), collections: {} };
    if (depth >= 6) return record;
    const collections = await docRef.listCollections().catch(() => []);
    for (const collectionRef of collections) {
        const docs = await collectionRef.limit(MAX_SCAN).get();
        record.collections[collectionRef.id] = [];
        for (const child of docs.docs) {
            record.collections[collectionRef.id].push(await dumpDoc(child.ref, depth + 1));
        }
    }
    return record;
}

async function readInventory(db) {
    const [tenantSnap, platformSnap, usersSnap, invoicesSnap, auditsSnap, notificationsSnap, legacyCats, legacyProds] = await Promise.all([
        db.collection('tenants').limit(MAX_SCAN).get(),
        db.collection('platformTenants').limit(MAX_SCAN).get(),
        db.collection('users').limit(MAX_SCAN).get(),
        db.collection('platformInvoices').limit(MAX_SCAN).get().catch(() => null),
        db.collection('platformAudit').limit(MAX_SCAN).get().catch(() => null),
        db.collection('platformNotifications').limit(MAX_SCAN).get().catch(() => null),
        db.collection('categories').count().get().catch(() => null),
        db.collection('products').count().get().catch(() => null)
    ]);

    const tenantIds = tenantSnap.docs.map(doc => doc.id);
    const platformTenantIds = platformSnap.docs.map(doc => doc.id);
    const users = usersSnap.docs.map(doc => ({
        id: doc.id,
        tenantId: doc.data()?.tenantId || null,
        platformAdmin: doc.data()?.platformAdmin === true,
        platformRole: doc.data()?.platformRole || null
    }));
    const invoices = (invoicesSnap?.docs || []).map(doc => ({ id: doc.id, tenantId: doc.data()?.tenantId || null }));
    const audits = (auditsSnap?.docs || []).map(doc => ({ id: doc.id, tenantId: doc.data()?.tenantId || null }));
    const notifications = (notificationsSnap?.docs || []).map(doc => ({ id: doc.id, tenantId: doc.data()?.tenantId || null }));
    const legacy = {
        categories: Number(legacyCats?.data()?.count || 0),
        products: Number(legacyProds?.data()?.count || 0)
    };
    return { tenantIds, platformTenantIds, users, invoices, audits, notifications, legacy };
}

async function inspect(db, keep) {
    const inventory = await readInventory(db);
    const plan = buildPurgePlan({ keep, ...inventory });
    const keepTenant = await docSummary(db.doc(`tenants/${keep}`));
    const keepPlatform = await docSummary(db.doc(`platformTenants/${keep}`));
    const details = [];
    for (const id of plan.deleteTenantIds) details.push({ type: 'tenant', id, ...(await docSummary(db.doc(`tenants/${id}`))) });
    for (const id of plan.deletePlatformTenantIds) details.push({ type: 'platformTenant', id, ...(await docSummary(db.doc(`platformTenants/${id}`))) });
    return {
        keep,
        plan: {
            keepTenant: plan.keepTenant,
            keepPlatformTenant: plan.keepPlatformTenant,
            allTenantIds: plan.allTenantIds,
            deleteTenantIds: plan.deleteTenantIds,
            deletePlatformTenantIds: plan.deletePlatformTenantIds,
            summary: plan.summary,
            users: {
                total: plan.users.total,
                deleteCount: plan.users.delete.length,
                keptCount: plan.users.kept.length,
                orphanCount: plan.users.orphanCount
            },
            legacy: plan.legacy
        },
        keepDetails: { tenant: keepTenant, platformTenant: keepPlatform },
        deleteDetails: details
    };
}

async function backup(db, plan, { includeLegacy, file }) {
    const payload = {
        generatedAt: new Date().toISOString(),
        keep: plan.keep,
        summary: plan.summary,
        tenants: [],
        platformTenants: [],
        users: [],
        invoices: [],
        audits: [],
        notifications: [],
        legacy: { categories: [], products: [] }
    };
    for (const id of plan.deleteTenantIds) payload.tenants.push(await dumpDoc(db.doc(`tenants/${id}`)));
    for (const id of plan.deletePlatformTenantIds) payload.platformTenants.push(await dumpDoc(db.doc(`platformTenants/${id}`)));
    for (const user of plan.users.delete) {
        const snap = await db.doc(`users/${user.id}`).get();
        if (snap.exists) payload.users.push({ id: user.id, data: serialize(snap.data() || {}) });
    }
    for (const id of plan.invoicesToDelete) {
        const snap = await db.doc(`platformInvoices/${id}`).get();
        if (snap.exists) payload.invoices.push({ id, data: serialize(snap.data() || {}) });
    }
    for (const id of plan.auditsToDelete) {
        const snap = await db.doc(`platformAudit/${id}`).get();
        if (snap.exists) payload.audits.push({ id, data: serialize(snap.data() || {}) });
    }
    for (const id of plan.notificationsToDelete) {
        const snap = await db.doc(`platformNotifications/${id}`).get();
        if (snap.exists) payload.notifications.push({ id, data: serialize(snap.data() || {}) });
    }
    if (includeLegacy) {
        for (const collectionName of ['categories', 'products']) {
            const snap = await db.collection(collectionName).limit(MAX_SCAN).get();
            payload.legacy[collectionName] = snap.docs.map(doc => ({ id: doc.id, data: serialize(doc.data() || {}) }));
        }
    }
    fs.writeFileSync(file, JSON.stringify(payload, null, 2));
    return {
        file,
        bytes: fs.statSync(file).size,
        tenants: payload.tenants.length,
        platformTenants: payload.platformTenants.length,
        users: payload.users.length
    };
}

async function deleteStorageForTenant(slug, bucketName) {
    if (!bucketName) throw new Error('حدّد --bucket أو FIREBASE_STORAGE_BUCKET لحذف ملفات Storage');
    const bucket = getStorage().bucket(bucketName);
    const [files] = await bucket.getFiles({ prefix: `tenants/${slug}/` });
    for (const file of files) await file.delete({ ignoreNotFound: true });
    return files.length;
}

async function purge(db, plan, args) {
    assertPlanSafe(plan);
    if (!plan.keepTenant) throw new Error(`المطعم المستهدف tenants/${plan.keep} غير موجود — أُوقفت العملية`);
    if (!args.backupFile) throw new Error('الحذف يتطلب --backup-file لإنشاء نسخة احتياطية أولاً');
    if (args.confirm !== PURGE_CONFIRMATION) throw new Error(`للتأكيد مرّر --confirm ${PURGE_CONFIRMATION}`);

    const backupInfo = await backup(db, plan, { includeLegacy: args.includeLegacy, file: args.backupFile });
    const deleted = { tenants: [], platformTenants: [], users: [], invoices: 0, audits: 0, notifications: 0, legacy: { categories: 0, products: 0 }, storageFiles: 0 };

    for (const id of plan.deleteTenantIds) {
        await db.recursiveDelete(db.doc(`tenants/${id}`));
        deleted.tenants.push(id);
        if (args.deleteStorage) {
            deleted.storageFiles += await deleteStorageForTenant(id, args.bucket);
        }
    }
    for (const id of plan.deletePlatformTenantIds) {
        await db.recursiveDelete(db.doc(`platformTenants/${id}`));
        deleted.platformTenants.push(id);
    }

    const authUids = plan.users.authUids;
    for (const user of plan.users.delete) {
        await db.doc(`users/${user.id}`).delete();
        deleted.users.push(user.id);
    }
    if (args.deleteAuth && authUids.length) {
        for (let index = 0; index < authUids.length; index += 1000) {
            await getAuth().deleteUsers(authUids.slice(index, index + 1000));
        }
    }

    for (const id of plan.invoicesToDelete) {
        await db.doc(`platformInvoices/${id}`).delete();
        deleted.invoices += 1;
    }
    for (const id of plan.auditsToDelete) {
        await db.doc(`platformAudit/${id}`).delete();
        deleted.audits += 1;
    }
    for (const id of plan.notificationsToDelete) {
        await db.doc(`platformNotifications/${id}`).delete();
        deleted.notifications += 1;
    }

    if (args.includeLegacy) {
        for (const collectionName of ['categories', 'products']) {
            deleted.legacy[collectionName] = plan.legacy[collectionName];
            await db.recursiveDelete(db.collection(collectionName));
        }
    }

    return { keep: plan.keep, backup: backupInfo, deleted, authDeleted: args.deleteAuth ? authUids.length : 0 };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!isSlug(args.keep)) {
        console.error('--keep يجب أن يكون معرّف مطعم صالحاً.');
        process.exitCode = 2;
        return;
    }
    if (!['inspect', 'delete'].includes(args.mode)) {
        console.error('--mode يجب أن يكون inspect أو delete.');
        process.exitCode = 2;
        return;
    }

    initializeApp({ credential: applicationDefault() });
    const db = getFirestore();

    const report = args.mode === 'inspect'
        ? await inspect(db, args.keep)
        : await purge(db, buildPurgePlan({ keep: args.keep, ...(await readInventory(db)) }), args);
    console.log(`PURGE_REPORT=${JSON.stringify(report)}`);
}

main().catch(error => {
    console.error(`فشل حذف المطاعم: ${error?.message || error}`);
    process.exitCode = 1;
});
