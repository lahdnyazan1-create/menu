// ============================================================
//  الترحيل 005 — تشغيل المطبخ: سجل أحداث دائم + طابور طباعة
//  ------------------------------------------------------------
//  * event_log: مصدر إعادة البث بعد الانقطاع (SSE Last-Event-ID).
//  * kitchen_print_jobs: طابور طباعة على القرص بحالات وأخطاء ومحاولات.
//  * لا يحذف هذا الترحيل أي بيانات تشغيلية. التقليم الدوري يمس
//    event_log فقط وفق سياسة الاحتفاظ، ولا يمس التذاكر أو المبيعات.
// ============================================================

export const id = '005-kitchen-operations';

export function up(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS event_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            branch_id TEXT,
            type TEXT NOT NULL,
            data TEXT NOT NULL,
            actor TEXT,
            at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_event_log_type ON event_log(type, id);
        CREATE INDEX IF NOT EXISTS idx_event_log_branch ON event_log(branch_id, id);

        CREATE TABLE IF NOT EXISTS kitchen_print_jobs (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            ticket_id TEXT NOT NULL,
            ticket_number TEXT,
            printer_id TEXT NOT NULL,
            printer_type TEXT NOT NULL,
            station TEXT,
            branch_id TEXT,
            kind TEXT NOT NULL DEFAULT 'print',
            status TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','printing','printed','failed','cancelled')),
            attempts INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 3,
            last_error TEXT,
            payload TEXT NOT NULL,
            idempotency_key TEXT NOT NULL UNIQUE,
            created_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_attempt_at TEXT,
            printed_at TEXT,
            next_attempt_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON kitchen_print_jobs(status, next_attempt_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_print_jobs_ticket ON kitchen_print_jobs(ticket_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_print_jobs_printer ON kitchen_print_jobs(printer_id, created_at DESC);
    `);
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
}

export function down(db) {
    // نُبقي الجداول: قد تحتوي سجلات تشغيلية، ونزيل سجل الترحيل فقط.
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    return {
        events: Number(db.prepare('SELECT COUNT(*) AS n FROM event_log').get().n),
        printJobs: Number(db.prepare('SELECT COUNT(*) AS n FROM kitchen_print_jobs').get().n)
    };
}
