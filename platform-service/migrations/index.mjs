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
    migration.down(db);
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
