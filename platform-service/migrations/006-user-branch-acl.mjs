// ============================================================
//  الترحيل 006 — نطاق فروع المستخدم (Server-side Branch ACL)
//  ------------------------------------------------------------
//  * يضيف عمود users.branch_ids (JSON array) دون لمس البيانات القائمة.
//  * يُعبّئه من members.branchIds عند تطابق البريد، إن وُجد.
//  * null = مستخدم قديم لم يُضبط نطاقه؛ يُحسم وقت الطلب بسياسة الدور.
//  * [] = كل الفروع للأدوار الإدارية (owner/manager/accountant)،
//    ولغيرها يعني «لا فروع محددة» فيُطبّق الفرع الأساسي الآمن.
// ============================================================

export const id = '006-user-branch-acl';

function parseArray(value) {
    try {
        const parsed = JSON.parse(value || '[]');
        return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [];
    } catch {
        return [];
    }
}

export function up(db) {
    const columns = db.prepare('PRAGMA table_info(users)').all();
    if (!columns.some(column => column.name === 'branch_ids')) {
        db.exec('ALTER TABLE users ADD COLUMN branch_ids TEXT');
    }
    // ربط اختياري ببيانات أعضاء التشغيل القائمة (members) عبر البريد.
    const hasDocs = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'docs'").get();
    const members = hasDocs
        ? db.prepare("SELECT data FROM docs WHERE store = 'members' AND deleted = 0").all()
        : [];
    const byEmail = new Map();
    for (const row of members) {
        let data = null;
        try { data = JSON.parse(row.data || 'null'); } catch { data = null; }
        const email = String(data?.email || '').trim().toLowerCase();
        if (!email || !Array.isArray(data?.branchIds)) continue;
        byEmail.set(email, data.branchIds.filter(value => typeof value === 'string'));
    }
    const users = db.prepare('SELECT id, email FROM users').all();
    const update = db.prepare('UPDATE users SET branch_ids = ? WHERE id = ? AND branch_ids IS NULL');
    for (const user of users) {
        const email = String(user.email || '').trim().toLowerCase();
        if (!byEmail.has(email)) continue;
        update.run(JSON.stringify(byEmail.get(email)), user.id);
    }
    db.prepare('INSERT OR REPLACE INTO schema_migrations(id, applied_at) VALUES(?, ?)').run(id, new Date().toISOString());
}

export function down(db) {
    // لا نحذف العمود: SQLite لا يدعم DROP COLUMN على كل الإصدارات،
    // والاحتفاظ به غير ضار مع إزالة سجل الترحيل.
    db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
}

export function counts(db) {
    const rows = db.prepare('SELECT branch_ids FROM users').all();
    return {
        users: rows.length,
        scoped: rows.filter(row => row.branch_ids != null).length
    };
}

export { parseArray };
