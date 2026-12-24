// ============================================================
//  تعبئة tenants/{slug}/public/profile لكل المطاعم القائمة
//  شغّله قبل نشر قواعد Firestore التي تمنع قراءة وثيقة المطعم علناً.
//  التشغيل: node functions/scripts/backfill-public-profiles.mjs
// ============================================================

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { buildPublicProfile } from '../public-profile-core.js';

initializeApp({ credential: applicationDefault() });
const db = getFirestore();

const snapshot = await db.collection('tenants').get();
let written = 0;
let skipped = 0;
for (const doc of snapshot.docs) {
    const data = doc.data() || {};
    try {
        const profile = buildPublicProfile({ slug: doc.id, ...data });
        await doc.ref.collection('public').doc('profile').set(profile);
        written += 1;
    } catch (error) {
        skipped += 1;
        console.error(`تخطي ${doc.id}: ${error.message}`);
    }
}
console.log(`تمت كتابة ${written} ملفاً عاماً، وتخطي ${skipped}.`);
