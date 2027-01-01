// ============================================================
//  الترحيل 007 — القلب العلائقي (JSON docs → جداول SQLite حقيقية)
//  ------------------------------------------------------------
//  * يقرأ كل وثائق docs القديمة، يحوّلها إلى جداول علائقية،
//    ويحتفظ بجدول docs الأصلي باسم legacy_docs_v5 للرجوع والتدقيق.
//  * لا يحذف أي سجل مصدر. كل وثيقة قديمة تُسجّل في migration_ledger،
//    بينما قاعدة جديدة تُختصر (skipped) فيبقى السجل فارغاً بلا وثائق.
//  * يتحقق من عدد الوثائق ومن مجاميع البيع/القيود/المخزون قبل النجاح.
//  * docs يصبح VIEW توافقياً مشتقاً من الجداول (قراءة فقط).
// ============================================================

import {
    RELATIONAL_MIGRATION_ID,
    LEGACY_TABLE,
    STORE_SCHEMA,
    STORE_ORDER,
    createRelationalTables,
    createDocsView,
    exportViewToDocs,
    migrateLegacyDocs
} from '../relational-schema.mjs';

export const id = RELATIONAL_MIGRATION_ID;

export function up(db) {
    // جداول علائقية أولاً حتى يمكن تحويل الوثائق إليها.
    createRelationalTables(db);
    const result = migrateLegacyDocs(db, { schemaFrom: 5, schemaTo: 6 });
    if (result.skipped) createDocsView(db);
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
    return result;
}

export function down(db) {
    // الرجوع لا يحذف البيانات: يصدّر الحالة الحالية إلى docs القديم
    // ثم يُبقي الجداول العلائقية للتدقيق وإعادة التطبيق.
    exportViewToDocs(db);
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    const counts = {};
    for (const store of STORE_ORDER.concat(['settings', 'tenant'])) {
        try {
            counts[store] = Number(db.prepare('SELECT COUNT(*) AS n FROM docs WHERE store = ? AND deleted = 0').get(store).n);
        } catch {
            counts[store] = null;
        }
    }
    const run = db.prepare('SELECT status, finished_at, counts, sums FROM migration_runs ORDER BY started_at DESC LIMIT 1').get();
    return { stores: counts, run: run || null };
}

export { STORE_SCHEMA };
