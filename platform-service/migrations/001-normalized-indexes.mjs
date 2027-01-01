// ============================================================
//  الترحيل 001 — فهارس علائقية من جدول docs (M1.11)
//  لا يُحذف أي شيء من docs: نضيف جداول قراءة + Triggers تحفظ التطابق.
//  Rollback يحذف الفهارس فقط، والبيانات الأصلية تبقى كما هي.
// ============================================================

export const id = '001-normalized-indexes';

const CREATE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_index (
    id TEXT PRIMARY KEY,
    number TEXT,
    branch_id TEXT,
    status TEXT,
    total INTEGER,
    tax_total INTEGER,
    cost_total INTEGER,
    created_at TEXT,
    payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_index_branch_date ON sales_index(branch_id, created_at);

CREATE TABLE IF NOT EXISTS journal_index (
    id TEXT PRIMARY KEY,
    date TEXT,
    branch_id TEXT,
    ref_type TEXT,
    debit INTEGER NOT NULL DEFAULT 0,
    credit INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_journal_index_date ON journal_index(date);

CREATE TABLE IF NOT EXISTS journal_line_index (
    journal_id TEXT NOT NULL,
    line_no INTEGER NOT NULL,
    account TEXT NOT NULL,
    debit INTEGER NOT NULL DEFAULT 0,
    credit INTEGER NOT NULL DEFAULT 0,
    branch_id TEXT,
    PRIMARY KEY (journal_id, line_no)
);

CREATE TABLE IF NOT EXISTS stock_move_index (
    id TEXT PRIMARY KEY,
    item_id TEXT,
    branch_id TEXT,
    type TEXT,
    qty REAL,
    unit_cost INTEGER,
    ref_type TEXT,
    at TEXT,
    payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stock_move_index_item ON stock_move_index(item_id, at);

CREATE TRIGGER IF NOT EXISTS docs_sales_ai AFTER INSERT ON docs
WHEN NEW.store = 'sales' AND NEW.deleted = 0
BEGIN
    INSERT OR REPLACE INTO sales_index(id, number, branch_id, status, total, tax_total, cost_total, created_at, payload)
    VALUES (
        NEW.id,
        json_extract(NEW.data, '$.number'),
        json_extract(NEW.data, '$.branchId'),
        json_extract(NEW.data, '$.status'),
        COALESCE(json_extract(NEW.data, '$.total'), 0),
        COALESCE(json_extract(NEW.data, '$.taxTotal'), 0),
        COALESCE(json_extract(NEW.data, '$.costTotal'), 0),
        json_extract(NEW.data, '$.createdAt'),
        NEW.data
    );
END;
CREATE TRIGGER IF NOT EXISTS docs_sales_au AFTER UPDATE OF data, deleted ON docs
WHEN NEW.store = 'sales'
BEGIN
    DELETE FROM sales_index WHERE id = NEW.id;
    INSERT OR REPLACE INTO sales_index(id, number, branch_id, status, total, tax_total, cost_total, created_at, payload)
    SELECT NEW.id,
        json_extract(NEW.data, '$.number'),
        json_extract(NEW.data, '$.branchId'),
        json_extract(NEW.data, '$.status'),
        COALESCE(json_extract(NEW.data, '$.total'), 0),
        COALESCE(json_extract(NEW.data, '$.taxTotal'), 0),
        COALESCE(json_extract(NEW.data, '$.costTotal'), 0),
        json_extract(NEW.data, '$.createdAt'),
        NEW.data
    WHERE NEW.deleted = 0;
END;
CREATE TRIGGER IF NOT EXISTS docs_sales_ad AFTER DELETE ON docs WHEN OLD.store = 'sales'
BEGIN
    DELETE FROM sales_index WHERE id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS docs_journal_ai AFTER INSERT ON docs
WHEN NEW.store = 'journals' AND NEW.deleted = 0
BEGIN
    DELETE FROM journal_line_index WHERE journal_id = NEW.id;
    INSERT OR REPLACE INTO journal_index(id, date, branch_id, ref_type, debit, credit, payload)
    VALUES (
        NEW.id,
        json_extract(NEW.data, '$.date'),
        json_extract(NEW.data, '$.branchId'),
        json_extract(NEW.data, '$.refType'),
        COALESCE((SELECT SUM(COALESCE(json_extract(value, '$.debit'), 0)) FROM json_each(NEW.data, '$.lines')), 0),
        COALESCE((SELECT SUM(COALESCE(json_extract(value, '$.credit'), 0)) FROM json_each(NEW.data, '$.lines')), 0),
        NEW.data
    );
    INSERT INTO journal_line_index(journal_id, line_no, account, debit, credit, branch_id)
    SELECT NEW.id, key, COALESCE(json_extract(value, '$.account'), ''),
        COALESCE(json_extract(value, '$.debit'), 0), COALESCE(json_extract(value, '$.credit'), 0),
        COALESCE(json_extract(value, '$.branchId'), json_extract(NEW.data, '$.branchId'))
    FROM json_each(NEW.data, '$.lines');
END;
CREATE TRIGGER IF NOT EXISTS docs_journal_au AFTER UPDATE OF data, deleted ON docs
WHEN NEW.store = 'journals'
BEGIN
    DELETE FROM journal_index WHERE id = NEW.id;
    DELETE FROM journal_line_index WHERE journal_id = NEW.id;
    INSERT OR REPLACE INTO journal_index(id, date, branch_id, ref_type, debit, credit, payload)
    SELECT NEW.id,
        json_extract(NEW.data, '$.date'),
        json_extract(NEW.data, '$.branchId'),
        json_extract(NEW.data, '$.refType'),
        COALESCE((SELECT SUM(COALESCE(json_extract(value, '$.debit'), 0)) FROM json_each(NEW.data, '$.lines')), 0),
        COALESCE((SELECT SUM(COALESCE(json_extract(value, '$.credit'), 0)) FROM json_each(NEW.data, '$.lines')), 0),
        NEW.data
    WHERE NEW.deleted = 0;
    INSERT INTO journal_line_index(journal_id, line_no, account, debit, credit, branch_id)
    SELECT NEW.id, key, COALESCE(json_extract(value, '$.account'), ''),
        COALESCE(json_extract(value, '$.debit'), 0), COALESCE(json_extract(value, '$.credit'), 0),
        COALESCE(json_extract(value, '$.branchId'), json_extract(NEW.data, '$.branchId'))
    FROM json_each(NEW.data, '$.lines')
    WHERE NEW.deleted = 0;
END;
CREATE TRIGGER IF NOT EXISTS docs_journal_ad AFTER DELETE ON docs WHEN OLD.store = 'journals'
BEGIN
    DELETE FROM journal_index WHERE id = OLD.id;
    DELETE FROM journal_line_index WHERE journal_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS docs_stock_ai AFTER INSERT ON docs
WHEN NEW.store = 'stockMoves' AND NEW.deleted = 0
BEGIN
    INSERT OR REPLACE INTO stock_move_index(id, item_id, branch_id, type, qty, unit_cost, ref_type, at, payload)
    VALUES (
        NEW.id,
        json_extract(NEW.data, '$.itemId'),
        json_extract(NEW.data, '$.branchId'),
        json_extract(NEW.data, '$.type'),
        COALESCE(json_extract(NEW.data, '$.qty'), 0),
        COALESCE(json_extract(NEW.data, '$.unitCost'), 0),
        json_extract(NEW.data, '$.refType'),
        COALESCE(json_extract(NEW.data, '$.at'), NEW.updated_at),
        NEW.data
    );
END;
CREATE TRIGGER IF NOT EXISTS docs_stock_au AFTER UPDATE OF data, deleted ON docs
WHEN NEW.store = 'stockMoves'
BEGIN
    DELETE FROM stock_move_index WHERE id = NEW.id;
    INSERT OR REPLACE INTO stock_move_index(id, item_id, branch_id, type, qty, unit_cost, ref_type, at, payload)
    SELECT NEW.id,
        json_extract(NEW.data, '$.itemId'),
        json_extract(NEW.data, '$.branchId'),
        json_extract(NEW.data, '$.type'),
        COALESCE(json_extract(NEW.data, '$.qty'), 0),
        COALESCE(json_extract(NEW.data, '$.unitCost'), 0),
        json_extract(NEW.data, '$.refType'),
        COALESCE(json_extract(NEW.data, '$.at'), NEW.updated_at),
        NEW.data
    WHERE NEW.deleted = 0;
END;
CREATE TRIGGER IF NOT EXISTS docs_stock_ad AFTER DELETE ON docs WHEN OLD.store = 'stockMoves'
BEGIN
    DELETE FROM stock_move_index WHERE id = OLD.id;
END;
`;

const BACKFILL = `
INSERT OR REPLACE INTO sales_index(id, number, branch_id, status, total, tax_total, cost_total, created_at, payload)
SELECT id, json_extract(data, '$.number'), json_extract(data, '$.branchId'), json_extract(data, '$.status'),
    COALESCE(json_extract(data, '$.total'), 0), COALESCE(json_extract(data, '$.taxTotal'), 0),
    COALESCE(json_extract(data, '$.costTotal'), 0), json_extract(data, '$.createdAt'), data
FROM docs WHERE store = 'sales' AND deleted = 0;

INSERT OR REPLACE INTO journal_index(id, date, branch_id, ref_type, debit, credit, payload)
SELECT id, json_extract(data, '$.date'), json_extract(data, '$.branchId'), json_extract(data, '$.refType'),
    COALESCE((SELECT SUM(COALESCE(json_extract(value, '$.debit'), 0)) FROM json_each(data, '$.lines')), 0),
    COALESCE((SELECT SUM(COALESCE(json_extract(value, '$.credit'), 0)) FROM json_each(data, '$.lines')), 0),
    data
FROM docs WHERE store = 'journals' AND deleted = 0;

DELETE FROM journal_line_index;
INSERT INTO journal_line_index(journal_id, line_no, account, debit, credit, branch_id)
SELECT docs.id, lines.key, COALESCE(json_extract(lines.value, '$.account'), ''),
    COALESCE(json_extract(lines.value, '$.debit'), 0), COALESCE(json_extract(lines.value, '$.credit'), 0),
    COALESCE(json_extract(lines.value, '$.branchId'), json_extract(docs.data, '$.branchId'))
FROM docs, json_each(docs.data, '$.lines') AS lines
WHERE docs.store = 'journals' AND docs.deleted = 0;

INSERT OR REPLACE INTO stock_move_index(id, item_id, branch_id, type, qty, unit_cost, ref_type, at, payload)
SELECT id, json_extract(data, '$.itemId'), json_extract(data, '$.branchId'), json_extract(data, '$.type'),
    COALESCE(json_extract(data, '$.qty'), 0), COALESCE(json_extract(data, '$.unitCost'), 0),
    json_extract(data, '$.refType'), COALESCE(json_extract(data, '$.at'), updated_at), data
FROM docs WHERE store = 'stockMoves' AND deleted = 0;
`;

const DROP = `
DROP TRIGGER IF EXISTS docs_sales_ai;
DROP TRIGGER IF EXISTS docs_sales_au;
DROP TRIGGER IF EXISTS docs_sales_ad;
DROP TRIGGER IF EXISTS docs_journal_ai;
DROP TRIGGER IF EXISTS docs_journal_au;
DROP TRIGGER IF EXISTS docs_journal_ad;
DROP TRIGGER IF EXISTS docs_stock_ai;
DROP TRIGGER IF EXISTS docs_stock_au;
DROP TRIGGER IF EXISTS docs_stock_ad;
DROP TABLE IF EXISTS sales_index;
DROP TABLE IF EXISTS journal_index;
DROP TABLE IF EXISTS journal_line_index;
DROP TABLE IF EXISTS stock_move_index;
`;

export function up(db) {
    const hasDocs = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'docs'").get();
    if (!hasDocs) {
        // قاعدة جديدة: لا جدول docs JSON أصلاً، فلا فهارس توافقية ولا Triggers.
        db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
        return { skipped: 'no-legacy-docs' };
    }
    db.exec(CREATE);
    db.exec(BACKFILL);
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
    return { applied: true };
}

export function down(db) {
    db.exec(DROP);
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    const hasTable = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
    if (!hasTable('sales_index')) {
        return { supersededBy: '007-relational-core', note: 'فهارس docs القديمة أُزيلت لصالح الجداول العلائقية' };
    }
    const docsCount = store => Number(db.prepare('SELECT COUNT(*) AS n FROM docs WHERE store = ? AND deleted = 0').get(store).n);
    const tableCount = table => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
    return {
        sales: { docs: docsCount('sales'), index: tableCount('sales_index') },
        journals: { docs: docsCount('journals'), index: tableCount('journal_index') },
        journalLines: { index: tableCount('journal_line_index') },
        stockMoves: { docs: docsCount('stockMoves'), index: tableCount('stock_move_index') }
    };
}
