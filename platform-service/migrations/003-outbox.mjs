// ============================================================
//  الترحيل 003 — صندوق صادر متين للمهام الخلفية (Phase 6)
//  Jobs تبقى بعد إعادة التشغيل، مع محاولات/تأخير/idempotency.
// ============================================================

export const id = '003-outbox-jobs';

const CREATE = `
CREATE TABLE IF NOT EXISTS outbox_jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 8,
    next_run_at TEXT NOT NULL,
    last_error TEXT,
    result TEXT,
    idempotency_key TEXT UNIQUE,
    payload_fingerprint TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox_jobs(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_outbox_type ON outbox_jobs(type, status);
`;

export function up(db) {
    db.exec(CREATE);
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
}

export function down(db) {
    db.exec('DROP TABLE IF EXISTS outbox_jobs');
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    return {
        pending: Number(db.prepare("SELECT COUNT(*) AS n FROM outbox_jobs WHERE status = 'pending'").get().n),
        failed: Number(db.prepare("SELECT COUNT(*) AS n FROM outbox_jobs WHERE status = 'failed'").get().n),
        done: Number(db.prepare("SELECT COUNT(*) AS n FROM outbox_jobs WHERE status = 'done'").get().n)
    };
}
