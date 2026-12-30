// ============================================================
//  سجل أحداث دائم (SQLite) — مصدر SSE id/replay
//  ------------------------------------------------------------
//  * كل حدث له id متزايد فريد (AUTOINCREMENT).
//  * الإبقاء: آخر N يوماً وبحد أقصى M حدثاً، ولا يمس أي بيانات تشغيلية.
//  * لا يُستخدم هذا السجل كمصدر حقيقة للحالة؛ الحالة في docs.
// ============================================================

export const EVENT_RETENTION_DAYS = 7;
export const EVENT_MAX_ROWS = 50000;
export const EVENT_REPLAY_LIMIT = 2000;

export function createEventLog({
    db,
    retentionDays = EVENT_RETENTION_DAYS,
    maxRows = EVENT_MAX_ROWS
} = {}) {
    if (!db?.raw) throw new Error('event log requires db.raw');
    const raw = db.raw;

    const insert = raw.prepare(`
        INSERT INTO event_log(tenant_id, branch_id, type, data, actor, at)
        VALUES(?, ?, ?, ?, ?, ?)
    `);
    function append({ tenantId, type, data = null, branchId = null, actor = null, at = new Date().toISOString() }) {
        const result = insert.run(
            String(tenantId || ''),
            branchId ? String(branchId) : null,
            String(type),
            JSON.stringify(data ?? null),
            actor ? String(actor) : null,
            at
        );
        const id = Number(result.lastInsertRowid);
        // تقليم دوري خفيف دون انتظار إعادة التشغيل.
        if (id % 500 === 0) {
            try { trim(); } catch { /* لا يفشل الحدث بسبب التقليم */ }
        }
        return { id, tenantId, branchId, type, data, actor, at };
    }

    function rowToEvent(row) {
        let data = null;
        try { data = row.data ? JSON.parse(row.data) : null; } catch { data = null; }
        return {
            id: Number(row.id), tenantId: row.tenant_id, branchId: row.branch_id || null,
            type: row.type, data, actor: row.actor || null, at: row.at
        };
    }

    /** حدود السجل للكشف عن فجوة إعادة التشغيل. */
    function bounds() {
        const row = raw.prepare('SELECT MIN(id) AS oldest, MAX(id) AS latest FROM event_log').get();
        return { oldest: row?.oldest == null ? null : Number(row.oldest), latest: row?.latest == null ? null : Number(row.latest) };
    }

    function listAfter({ afterId = 0, limit = 500, types = null, prefix = null, excludePrefix = null, branchId = null } = {}) {
        const capped = Math.max(1, Math.min(EVENT_REPLAY_LIMIT, Number(limit) || 500));
        const where = ['id > ?'];
        const args = [Number(afterId) || 0];
        if (Array.isArray(types) && types.length) {
            where.push(`type IN (${types.map(() => '?').join(', ')})`);
            args.push(...types.map(String));
        }
        if (prefix) {
            const escaped = String(prefix).replace(/[\\%_]/g, match => `\\${match}`);
            where.push("type LIKE ? ESCAPE '\\'");
            args.push(`${escaped}%`);
        }
        if (excludePrefix) {
            const escaped = String(excludePrefix).replace(/[\\%_]/g, match => `\\${match}`);
            where.push("type NOT LIKE ? ESCAPE '\\'");
            args.push(`${escaped}%`);
        }
        if (branchId) {
            // أحداث المستأجر العامة (بدون فرع) تظهر لكل الفروع؛ أحداث فرع آخر لا.
            where.push('(branch_id IS NULL OR branch_id = ?)');
            args.push(String(branchId));
        }
        const rows = raw.prepare(`
            SELECT id, tenant_id, branch_id, type, data, actor, at
            FROM event_log WHERE ${where.join(' AND ')}
            ORDER BY id ASC LIMIT ?
        `).all(...args, capped + 1);
        const events = rows.slice(0, capped).map(rowToEvent);
        return { events, hasMore: rows.length > capped };
    }

    /** تقليم آمن: لا يمس docs/tickets/print jobs. */
    function trim({ now = Date.now() } = {}) {
        const cutoff = new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString();
        const byAge = raw.prepare('DELETE FROM event_log WHERE at < ?').run(cutoff).changes;
        const total = Number(raw.prepare('SELECT COUNT(*) AS n FROM event_log').get().n);
        let byCount = 0;
        if (total > maxRows) {
            const overflow = total - maxRows;
            byCount = raw.prepare(`
                DELETE FROM event_log WHERE id IN (
                    SELECT id FROM event_log ORDER BY id ASC LIMIT ?
                )
            `).run(overflow).changes;
        }
        return { byAge, byCount, total: total - byCount };
    }

    return { append, listAfter, bounds, trim, retentionDays, maxRows };
}
