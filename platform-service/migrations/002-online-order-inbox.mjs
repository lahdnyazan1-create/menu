// ============================================================
//  الترحيل 002 — صندوق طلبات القنوات السحابية (M2.5)
//  استقبال idempotent ثم ACK صريح بعد التثبيت المحلي.
// ============================================================

export const id = '002-online-order-inbox';

const CREATE = `
CREATE TABLE IF NOT EXISTS online_order_inbox (
    id TEXT PRIMARY KEY,
    cloud_id TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL DEFAULT 'online',
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    received_at TEXT NOT NULL,
    ack_at TEXT,
    ack_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_inbox_status ON online_order_inbox(status, received_at);
`;

export function up(db) {
    db.exec(CREATE);
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
}

export function down(db) {
    db.exec('DROP TABLE IF EXISTS online_order_inbox');
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    return {
        orders: Number(db.prepare('SELECT COUNT(*) AS n FROM online_order_inbox').get().n),
        pending: Number(db.prepare("SELECT COUNT(*) AS n FROM online_order_inbox WHERE status = 'pending'").get().n)
    };
}
