// ============================================================
//  Lamsa Platform Service — قاعدة بيانات المطعم المحلية (SQLite)
//  قاعدة بيانات حقيقية على القرص (وليست متصفحاً)، بمعاملات ذرّية،
//  نسخ تصاعدي، idempotency، سجل عمليات، وسجل تدقيق.
//  ملف قاعدة البيانات مخصص لمطعم واحد → العزل بنيوي لا يعتمد على استعلام.
// ============================================================

import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { mkdirSync, existsSync, readdirSync, statSync, copyFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SCHEMA_VERSION = 1;
const APPEND_ONLY_STORES = new Set(['sales', 'journals', 'stockMoves', 'payments', 'refunds', 'auditLog', 'deliveries', 'purchaseOrders']);
const SAFE_ID = /^[a-zA-Z0-9:_\-.]{1,120}$/;

function badRequest(message) {
    return Object.assign(new Error(message), { status: 400 });
}

export function hashKey(key) {
    return crypto.createHash('sha256').update(String(key)).digest('hex');
}

export function safeTenantFile(tenantId) {
    const clean = String(tenantId || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (clean.length < 2) throw new Error('معرّف مطعم غير صالح لملف قاعدة البيانات');
    return clean;
}

/**
 * فتح/إنشاء قاعدة بيانات مطعم محلية.
 * @param {object} opts { dataDir, tenantId, deviceKey? }
 */
export function openTenantDatabase({ dataDir, tenantId, deviceKey = null } = {}) {
    const tenant = safeTenantFile(tenantId);
    const dir = path.join(dataDir, tenant);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'tenant.db');
    const created = !existsSync(file);
    const db = new DatabaseSync(file);

    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS docs (
            store TEXT NOT NULL,
            id TEXT NOT NULL,
            data TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            seq INTEGER NOT NULL DEFAULT 0,
            deleted INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (store, id)
        );
        CREATE INDEX IF NOT EXISTS idx_docs_seq ON docs(seq);
        CREATE TABLE IF NOT EXISTS ops_log (
            key TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            store TEXT NOT NULL,
            id TEXT NOT NULL,
            payload TEXT,
            base_version INTEGER,
            append_only INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            applied_at TEXT NOT NULL,
            result TEXT NOT NULL,
            pushed INTEGER NOT NULL DEFAULT 0,
            pushed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ops_pending ON ops_log(pushed, applied_at);
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            permissions TEXT NOT NULL DEFAULT '[]',
            password_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            at TEXT NOT NULL,
            actor TEXT NOT NULL,
            action TEXT NOT NULL,
            detail TEXT,
            meta TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);
    `);

    const metaGet = db.prepare('SELECT value FROM meta WHERE key = ?');
    const metaSet = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const has = key => !!metaGet.get(key);

    if (!has('schema_version')) metaSet.run('schema_version', String(SCHEMA_VERSION));
    if (!has('tenant_id')) metaSet.run('tenant_id', tenant);
    if (!has('seq')) metaSet.run('seq', '0');
    if (!has('device_key_hash') && deviceKey) metaSet.run('device_key_hash', hashKey(deviceKey));
    if (!has('created_at')) metaSet.run('created_at', new Date().toISOString());

    let deviceKeyPlain = null;
    if (!has('device_key_hash')) {
        // نولّد مفتاحاً عشوائياً عند أول تشغيل ولا نكتبه في الكود
        deviceKeyPlain = crypto.randomBytes(24).toString('base64url');
        metaSet.run('device_key_hash', hashKey(deviceKeyPlain));
    }

    const getMeta = key => metaGet.get(key)?.value ?? null;
    const setMeta = (key, value) => metaSet.run(key, String(value));
    const nextSeq = () => {
        const current = Number(getMeta('seq') || 0) + 1;
        setMeta('seq', current);
        return current;
    };

    function verifyDeviceKey(key) {
        const stored = getMeta('device_key_hash');
        if (!stored) return false;
        const incoming = Buffer.from(hashKey(key), 'hex');
        const expected = Buffer.from(stored, 'hex');
        return incoming.length === expected.length && crypto.timingSafeEqual(incoming, expected);
    }

    function audit({ actor = 'system', action, detail = '', meta = null } = {}) {
        db.prepare('INSERT INTO audit_log(at, actor, action, detail, meta) VALUES(?, ?, ?, ?, ?)')
            .run(new Date().toISOString(), String(actor), String(action), String(detail), meta ? JSON.stringify(meta) : null);
    }

    /** حالة كاملة أو تدريجية منذ seq */
    function state({ since = 0 } = {}) {
        const from = Math.max(0, Number(since) || 0);
        const rows = db.prepare('SELECT store, id, data, version, seq, deleted, updated_at FROM docs WHERE seq > ? ORDER BY seq ASC').all(from);
        const docs = rows.map(row => ({
            store: row.store,
            id: row.id,
            data: row.data ? JSON.parse(row.data) : null,
            version: row.version,
            deleted: !!row.deleted,
            updatedAt: row.updated_at
        }));
        const cursor = Number(getMeta('seq') || 0);
        return { tenantId: tenant, cursor, docs };
    }

    function getDoc(store, id) {
        const row = db.prepare('SELECT store, id, data, version, deleted, updated_at FROM docs WHERE store = ? AND id = ?').get(store, id);
        if (!row || row.deleted) return null;
        return { store: row.store, id: row.id, data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at };
    }

    /**
     * تطبيق دفعة عمليات في معاملة واحدة.
     * السلوك: ذرّي — أي تعارض/خطأ يلغي الدفعة كاملة (لا أنصاف فواتير).
     */
    function applyCommit({ idempotencyKey, actor = 'device', ops = [], atomic = true } = {}) {
        if (!idempotencyKey) throw badRequest('مفتاح idempotency مطلوب');
        if (!Array.isArray(ops) || !ops.length) throw badRequest('لا توجد عمليات');
        if (ops.length > 2000) throw badRequest('حجم الدفعة كبير');

        const existing = db.prepare('SELECT result FROM ops_log WHERE key = ?').get(String(idempotencyKey));
        if (existing) {
            // إعادة إرسال نفس الدفعة: نعتبر عملياتها مكرّرة ولا نطبّقها ثانية
            const previous = JSON.parse(existing.result || '{}');
            return {
                duplicate: true,
                applied: [],
                duplicates: (previous.applied || []).map(a => ({ store: a.store, id: a.id, reason: 'idempotent-replay' })),
                conflicts: previous.conflicts || [],
                cursor: previous.cursor ?? Number(getMeta('seq') || 0)
            };
        }

        for (const op of ops) {
            if (!op.store || !op.id || !SAFE_ID.test(String(op.store)) || !SAFE_ID.test(String(op.id))) {
                throw badRequest('عملية غير صالحة: store/id');
            }
            if (op.type !== 'delete' && (op.payload === undefined || op.payload === null)) {
                throw badRequest('عملية set بلا بيانات');
            }
        }

        const applied = [];
        const duplicates = [];
        const conflicts = [];

        db.exec('BEGIN IMMEDIATE');
        try {
            for (const op of ops) {
                const appendOnly = op.appendOnly === true || APPEND_ONLY_STORES.has(op.store);
                const current = db.prepare('SELECT version, deleted, data FROM docs WHERE store = ? AND id = ?').get(op.store, op.id);

                if (appendOnly && current && !current.deleted) {
                    // نفس السجل المالي بنفس المحتوى = إعادة إرسال → لا تكرار
                    const same = JSON.stringify(JSON.parse(current.data)) === JSON.stringify(op.payload);
                    duplicates.push({ store: op.store, id: op.id, reason: same ? 'duplicate' : 'append-conflict' });
                    continue;
                }

                if (!appendOnly && current && op.baseVersion !== null && op.baseVersion !== undefined
                    && Number(op.baseVersion) !== Number(current.version)) {
                    conflicts.push({
                        store: op.store, id: op.id,
                        serverVersion: current.version, clientVersion: op.baseVersion,
                        reason: 'نسخة قديمة — يحتاج دمجاً'
                    });
                    if (atomic) break;
                    continue;
                }

                const version = current && !current.deleted ? current.version + 1 : 1;
                const seq = nextSeq();
                if (op.type === 'delete') {
                    db.prepare(`INSERT INTO docs(store, id, data, version, seq, deleted, updated_at)
                        VALUES(?, ?, NULL, ?, ?, 1, ?)
                        ON CONFLICT(store, id) DO UPDATE SET data = NULL, version = excluded.version, seq = excluded.seq, deleted = 1, updated_at = excluded.updated_at`)
                        .run(op.store, op.id, version, seq, new Date().toISOString());
                } else {
                    db.prepare(`INSERT INTO docs(store, id, data, version, seq, deleted, updated_at)
                        VALUES(?, ?, ?, ?, ?, 0, ?)
                        ON CONFLICT(store, id) DO UPDATE SET data = excluded.data, version = excluded.version, seq = excluded.seq, deleted = 0, updated_at = excluded.updated_at`)
                        .run(op.store, op.id, JSON.stringify(op.payload), version, seq, new Date().toISOString());
                }
                applied.push({ store: op.store, id: op.id, version });
            }

            if (conflicts.length && atomic) {
                db.exec('ROLLBACK');
                return { duplicate: false, applied: [], duplicates: [], conflicts, cursor: Number(getMeta('seq') || 0) };
            }

            const result = { applied, duplicates, conflicts, cursor: Number(getMeta('seq') || 0) };
            const now = new Date().toISOString();
            for (const op of ops) {
                if (duplicates.some(d => d.store === op.store && d.id === op.id)) continue;
                if (conflicts.some(c => c.store === op.store && c.id === op.id)) continue;
                db.prepare(`INSERT INTO ops_log(key, type, store, id, payload, base_version, append_only, created_at, applied_at, result, pushed)
                    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
                    .run(
                        `${idempotencyKey}:${op.store}:${op.id}:${op.type}`,
                        op.type || 'set', op.store, op.id,
                        op.payload ? JSON.stringify(op.payload) : null,
                        op.baseVersion ?? null,
                        op.appendOnly || APPEND_ONLY_STORES.has(op.store) ? 1 : 0,
                        op.createdAt || now, now,
                        JSON.stringify({ ok: true })
                    );
            }
            db.prepare(`INSERT INTO ops_log(key, type, store, id, payload, base_version, append_only, created_at, applied_at, result, pushed)
                VALUES(?, 'commit', '_commit', ?, NULL, NULL, 0, ?, ?, ?, 1)`)
                .run(String(idempotencyKey), String(idempotencyKey), now, now, JSON.stringify(result));
            audit({ actor, action: 'commit', detail: `${applied.length} عملية`, meta: { key: idempotencyKey, tenant } });
            db.exec('COMMIT');
            return { duplicate: false, ...result };
        } catch (err) {
            try { db.exec('ROLLBACK'); } catch { /* ignore */ }
            throw err;
        }
    }

    function pendingOps({ limit = 200 } = {}) {
        const rows = db.prepare(`SELECT key, type, store, id, payload, base_version, append_only, created_at
            FROM ops_log WHERE pushed = 0 AND key NOT LIKE '%:commit'
              AND store NOT IN ('_commit')
            ORDER BY applied_at ASC LIMIT ?`).all(Math.max(1, Math.min(1000, Number(limit) || 200)));
        return rows.map(row => ({
            key: row.key,
            type: row.type,
            store: row.store,
            id: row.id,
            payload: row.payload ? JSON.parse(row.payload) : null,
            baseVersion: row.base_version,
            appendOnly: !!row.append_only,
            createdAt: row.created_at
        }));
    }

    function markPushed(keys = []) {
        const list = (Array.isArray(keys) ? keys : []).filter(k => typeof k === 'string');
        const stmt = db.prepare('UPDATE ops_log SET pushed = 1, pushed_at = ? WHERE key = ?');
        const now = new Date().toISOString();
        let updated = 0;
        db.exec('BEGIN IMMEDIATE');
        try {
            for (const key of list) updated += stmt.run(now, key).changes || 0;
            db.prepare("UPDATE ops_log SET pushed = 1, pushed_at = ? WHERE store = '_commit'").run(now);
            db.exec('COMMIT');
        } catch (err) {
            try { db.exec('ROLLBACK'); } catch { /* ignore */ }
            throw err;
        }
        return updated;
    }

    function listAudit({ limit = 100 } = {}) {
        return db.prepare('SELECT id, at, actor, action, detail, meta FROM audit_log ORDER BY id DESC LIMIT ?')
            .all(Math.max(1, Math.min(1000, Number(limit) || 100)))
            .map(row => ({ ...row, meta: row.meta ? JSON.parse(row.meta) : null }));
    }

    function countStore(store) {
        return db.prepare('SELECT COUNT(*) AS n FROM docs WHERE store = ? AND deleted = 0').get(String(store)).n;
    }

    function stats() {
        const docs = db.prepare('SELECT COUNT(*) AS n FROM docs WHERE deleted = 0').get().n;
        const ops = db.prepare('SELECT COUNT(*) AS n FROM ops_log').get().n;
        const pending = db.prepare('SELECT COUNT(*) AS n FROM ops_log WHERE pushed = 0').get().n;
        const auditCount = db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
        return { tenantId: tenant, docs, ops, pending, audit: auditCount, cursor: Number(getMeta('seq') || 0) };
    }

    async function createBackup({ backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        mkdirSync(targetDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const target = path.join(targetDir, `${tenant}-${stamp}.db`);
        await sqliteBackup(db, target);
        db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run('last_backup_at', new Date().toISOString());
        audit({ actor: 'system', action: 'backup', detail: path.basename(target) });
        return { file: target, name: path.basename(target), size: statSync(target).size, at: new Date().toISOString() };
    }

    function listBackups({ backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        if (!existsSync(targetDir)) return [];
        return readdirSync(targetDir)
            .filter(name => name.endsWith('.db'))
            .map(name => {
                const full = path.join(targetDir, name);
                const info = statSync(full);
                return { name, file: full, size: info.size, at: info.mtime.toISOString() };
            })
            .sort((a, b) => b.at.localeCompare(a.at));
    }

    /** استعادة نسخة: تُغلق القاعدة، تنسخ الملف، وتعيد الفتح — تعيد handle جديداً */
    function restore(backupFile) {
        if (!backupFile || !existsSync(backupFile)) throw new Error('ملف النسخة غير موجود');
        if (path.dirname(path.resolve(backupFile)) !== path.resolve(path.join(dir, 'backups')) && !backupDirAllowed(backupFile, dir)) {
            throw new Error('مسار النسخة غير مسموح');
        }
        db.close();
        copyFileSync(backupFile, file);
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });
        return openTenantDatabase({ dataDir, tenantId: tenant });
    }

    function close() {
        try { db.close(); } catch { /* ignore */ }
    }

    // ---------------- المستخدمون (RBAC على السيرفر) ----------------
    function serializeUser(row) {
        if (!row) return null;
        let permissions = [];
        try { permissions = JSON.parse(row.permissions || '[]'); } catch { permissions = []; }
        return {
            id: row.id, email: row.email, name: row.name, role: row.role,
            permissions, active: row.active === 1,
            createdAt: row.created_at, updatedAt: row.updated_at
        };
    }

    function createUser({ email, name, role = 'cashier', permissions = [], passwordHash, salt, active = true }) {
        if (!email || !name || !passwordHash || !salt) throw badRequest('بيانات مستخدم ناقصة');
        const id = `usr_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        try {
            db.prepare(`INSERT INTO users(id, email, name, role, permissions, password_hash, salt, active, created_at, updated_at)
                VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(id, String(email).toLowerCase(), name, role, JSON.stringify(permissions), passwordHash, salt, active ? 1 : 0, now, now);
        } catch (err) {
            if (String(err.message).includes('UNIQUE')) throw Object.assign(new Error('يوجد مستخدم بهذا البريد'), { status: 409 });
            throw err;
        }
        audit({ actor: 'system', action: 'user.create', detail: email, meta: { role } });
        return serializeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    }

    function findUserByEmail(email) {
        const row = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').toLowerCase());
        return row || null;
    }

    function getUser(id) {
        return serializeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    }

    function listUsers() {
        return db.prepare('SELECT * FROM users ORDER BY created_at').all().map(serializeUser);
    }

    function updateUser(id, patch = {}) {
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('المستخدم غير موجود'), { status: 404 });
        const next = {
            name: patch.name !== undefined ? patch.name : row.name,
            role: patch.role !== undefined ? patch.role : row.role,
            permissions: patch.permissions !== undefined ? JSON.stringify(patch.permissions) : row.permissions,
            active: patch.active !== undefined ? (patch.active ? 1 : 0) : row.active
        };
        db.prepare('UPDATE users SET name = ?, role = ?, permissions = ?, active = ?, updated_at = ? WHERE id = ?')
            .run(next.name, next.role, next.permissions, next.active, new Date().toISOString(), id);
        audit({ actor: 'system', action: 'user.update', detail: row.email, meta: { role: next.role, active: next.active === 1 } });
        return getUser(id);
    }

    function setUserPassword(id, { passwordHash, salt }) {
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('المستخدم غير موجود'), { status: 404 });
        db.prepare('UPDATE users SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?')
            .run(passwordHash, salt, new Date().toISOString(), id);
        audit({ actor: 'system', action: 'user.password', detail: row.email });
        return true;
    }

    /** للتحقق من كلمة المرور فقط — لا يُعاد أبداً عبر الـ API */
    function userCredentials(email) {
        const row = findUserByEmail(email);
        if (!row) return null;
        return { id: row.id, email: row.email, name: row.name, role: row.role, active: row.active === 1, passwordHash: row.password_hash, salt: row.salt };
    }

    function serviceSecret() {
        let secret = getMeta('auth_secret');
        if (!secret) {
            secret = crypto.randomBytes(48).toString('hex');
            setMeta('auth_secret', secret);
        }
        return secret;
    }

    function getConfig() {
        const raw = getMeta('tenant_config');
        if (!raw) return null;
        try { return JSON.parse(raw); } catch { return null; }
    }

    function setConfig(config) {
        setMeta('tenant_config', JSON.stringify(config));
        audit({ actor: 'platform', action: 'config.apply', detail: 'إعداد موقّع', meta: { tenantId: config?.tenantId || null } });
        return config;
    }

    return {
        tenantId: tenant,
        resolveUser(user) {
            const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
            return serializeUser(row);
        },
        findUserByEmail,
        userCredentials,
        createUser,
        getUser,
        listUsers,
        updateUser,
        setUserPassword,
        countStore,
        serviceSecret,
        getConfig,
        setConfig,
        file,
        dir,
        created,
        deviceKeyPlain,
        verifyDeviceKey,
        state,
        getDoc,
        applyCommit,
        pendingOps,
        markPushed,
        listAudit,
        audit,
        stats,
        createBackup,
        listBackups,
        restore,
        close,
        raw: db
    };
}

function backupDirAllowed(candidate, tenantDir) {
    const resolved = path.resolve(candidate);
    return resolved.startsWith(path.resolve(tenantDir) + path.sep);
}
