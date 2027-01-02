// سجل الترحيلات — كل ترحيل قابل للتطبيق مرة واحدة وللرجوع الآمن.
import * as normalizedIndexes from './001-normalized-indexes.mjs';
import * as onlineOrderInbox from './002-online-order-inbox.mjs';
import * as outboxJobs from './003-outbox.mjs';
import * as outboxFingerprint from './004-outbox-fingerprint.mjs';
import * as kitchenOperations from './005-kitchen-operations.mjs';
import * as userBranchAcl from './006-user-branch-acl.mjs';
import * as relationalCore from './007-relational-core.mjs';

export const MIGRATIONS = [normalizedIndexes, onlineOrderInbox, outboxJobs, outboxFingerprint, kitchenOperations, userBranchAcl, relationalCore];

export function ensureMigrationTable(db) {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    // سجل فشل خارج معاملة الترحيل: ROLLBACK لا يمحو سبب الفشل.
    db.exec(`CREATE TABLE IF NOT EXISTS migration_failures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        migration_id TEXT NOT NULL,
        at TEXT NOT NULL,
        code TEXT,
        message TEXT,
        detail TEXT
    )`);
}

function failureDetail(error) {
    const payload = error?.rejected || error?.issues || error?.summary || null;
    if (!payload) return null;
    const text = JSON.stringify(payload);
    return text.length > 8000 ? `${text.slice(0, 8000)}…` : text;
}

/** تسجيل فشل الترحيل بعد ROLLBACK — لا يحفظ بيانات تشغيلية حساسة. */
export function recordMigrationFailure(db, migrationId, error) {
    try {
        ensureMigrationTable(db);
        db.prepare('INSERT INTO migration_failures(migration_id, at, code, message, detail) VALUES(?, ?, ?, ?, ?)')
            .run(String(migrationId), new Date().toISOString(), String(error?.code || 'MIGRATION_FAILED').slice(0, 80),
                String(error?.message || error || '').slice(0, 1200), failureDetail(error));
    } catch { /* السجل التشخيصي لا يمنع رفع الخطأ الأصلي */ }
}

export function appliedMigrations(db) {
    ensureMigrationTable(db);
    return db.prepare('SELECT id, applied_at FROM schema_migrations ORDER BY id').all();
}

export function runMigrations(db) {
    ensureMigrationTable(db);
    const applied = new Set(appliedMigrations(db).map(row => row.id));
    const ran = [];
    for (const migration of MIGRATIONS) {
        if (applied.has(migration.id)) continue;
        // كل ترحيل ذرّي: إما يُطبّق كاملاً مع تسجيله، أو يُلغى بلا آثار.
        db.exec('BEGIN IMMEDIATE');
        try {
            migration.up(db);
            db.exec('COMMIT');
            ran.push(migration.id);
        } catch (error) {
            try { db.exec('ROLLBACK'); } catch { /* ignore */ }
            recordMigrationFailure(db, migration.id, error);
            throw error;
        }
    }
    return ran;
}

export function rollbackMigration(db, id = null) {
    ensureMigrationTable(db);
    const target = id || appliedMigrations(db).at(-1)?.id;
    if (!target) return null;
    const migration = MIGRATIONS.find(entry => entry.id === target);
    if (!migration) throw new Error(`ترحيل غير معروف: ${target}`);
    db.exec('BEGIN IMMEDIATE');
    try {
        migration.down(db);
        db.exec('COMMIT');
    } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        recordMigrationFailure(db, `rollback:${target}`, error);
        throw error;
    }
    return target;
}

export function migrationStatus(db) {
    ensureMigrationTable(db);
    const applied = new Set(appliedMigrations(db).map(row => row.id));
    return MIGRATIONS.map(migration => ({
        id: migration.id,
        applied: applied.has(migration.id),
        counts: applied.has(migration.id) && migration.counts ? migration.counts(db) : null
    }));
}
