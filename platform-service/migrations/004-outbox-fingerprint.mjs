// ============================================================
//  الترحيل 004 — ربط مفتاح idempotency ببصمة الحمولة
//  نفس المفتاح + نفس الحمولة = المهمة نفسها.
//  نفس المفتاح + حمولة مختلفة = رفض IDEMPOTENCY_CONFLICT.
// ============================================================

export const id = '004-outbox-payload-fingerprint';

export function up(db) {
    const columns = db.prepare('PRAGMA table_info(outbox_jobs)').all().map(column => column.name);
    if (!columns.includes('payload_fingerprint')) {
        db.exec('ALTER TABLE outbox_jobs ADD COLUMN payload_fingerprint TEXT');
    }
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
}

export function down(db) {
    // لا نحذف العمود: قد يحتوي بيانات مهام قائمة. نزيل سجل الترحيل فقط.
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    const columns = db.prepare('PRAGMA table_info(outbox_jobs)').all().map(column => column.name);
    if (!columns.includes('payload_fingerprint')) return { fingerprinted: 0 };
    return {
        fingerprinted: Number(db.prepare('SELECT COUNT(*) AS n FROM outbox_jobs WHERE payload_fingerprint IS NOT NULL').get().n)
    };
}
