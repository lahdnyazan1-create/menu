// ============================================================
//  Lamsa Platform Service — قاعدة بيانات المطعم المحلية (SQLite)
//  قاعدة بيانات حقيقية على القرص (وليست متصفحاً)، بمعاملات ذرّية،
//  نسخ تصاعدي، idempotency، سجل عمليات، وسجل تدقيق.
//  ملف قاعدة البيانات مخصص لمطعم واحد → العزل بنيوي لا يعتمد على استعلام.
// ============================================================

import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { mkdirSync, existsSync, readdirSync, statSync, copyFileSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runMigrations } from './migrations/index.mjs';
import { writeDoc, readDoc, stableStringify, relationalStats, hydrateNulls } from './relational-schema.mjs';
import { encryptBackup, decryptBackup, isEncryptedBackup } from './backup-crypto.mjs';

export const SCHEMA_VERSION = 6;
export const STATE_MAX_PAGE = 1000;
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

function sqlLiteral(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * نسخة أمان قبل الترقية: VACUUM INTO (لقطة WAL متسقة) ثم فحص النسخة.
 * أي فشل يرمي SAFETY_BACKUP_FAILED ويمنع تشغيل الترحيلات.
 */
function createSafetyBackup(db, { file, dir, previousSchema, hasDocsTable }) {
    const label = previousSchema > 0 ? `v${previousSchema}` : 'unknown';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = `${file}.pre-${label}-${stamp}.bak`;
    const sourceDocs = hasDocsTable ? Number(db.prepare('SELECT COUNT(*) AS n FROM docs').get().n) : 0;
    const fail = (message, cause = null) => {
        const error = new Error(`تعذر إنشاء نسخة أمان موثوقة قبل الترقية: ${message}`);
        error.code = 'SAFETY_BACKUP_FAILED';
        error.status = 500;
        error.backup = target;
        if (cause) error.cause = cause;
        return error;
    };
    try {
        db.exec(`VACUUM INTO ${sqlLiteral(target)}`);
    } catch (cause) {
        throw fail('VACUUM INTO فشل', cause);
    }
    let copy = null;
    try {
        copy = new DatabaseSync(target, { readOnly: true });
        const integrity = copy.prepare('PRAGMA integrity_check').all().map(row => Object.values(row)[0]);
        if (!(integrity.length === 1 && integrity[0] === 'ok')) throw new Error(`integrity_check: ${integrity.join(' | ')}`);
        const foreign = copy.prepare('PRAGMA foreign_key_check').all();
        if (foreign.length) throw new Error(`foreign_key_check: ${foreign.length} violations`);
        const copiedSchema = copy.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value;
        if (Number(copiedSchema || 0) !== Number(previousSchema || 0)) {
            throw new Error(`schema_version ${copiedSchema} != ${previousSchema}`);
        }
        const copiedDocs = copy.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'docs'").get().n
            ? Number(copy.prepare('SELECT COUNT(*) AS n FROM docs').get().n)
            : 0;
        if (copiedDocs !== sourceDocs) throw new Error(`docs ${copiedDocs} != ${sourceDocs}`);
    } catch (cause) {
        try { copy?.close(); } catch { /* ignore */ }
        throw fail('فحص النسخة فشل', cause);
    } finally {
        try { copy?.close(); } catch { /* ignore */ }
    }
    const bytes = statSync(target).size;
    if (!bytes) throw fail('النسخة فارغة');
    const sha256 = crypto.createHash('sha256').update(readFileSync(target)).digest('hex');
    const meta = {
        source: file,
        schemaVersion: previousSchema || null,
        docs: sourceDocs,
        bytes,
        sha256,
        createdAt: new Date().toISOString(),
        verified: true
    };
    writeFileSync(`${target}.meta.json`, JSON.stringify(meta, null, 2));
    // سياسة الاحتفاظ: آخر 5 نسخ ناجحة فقط، ولا تُحذف النسخة الجديدة.
    const backups = readdirSync(dir)
        .filter(name => /^tenant\.db\.pre-(?:v\d+|unknown)-.*\.bak$/.test(name))
        .sort();
    for (const name of backups.slice(0, Math.max(0, backups.length - 5))) {
        if (path.join(dir, name) === target) continue;
        rmSync(path.join(dir, name), { force: true });
        rmSync(path.join(dir, `${name}.meta.json`), { force: true });
    }
    return { file: target, ...meta };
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
    // انتظار قصير بدل فشل فوري إذا كان نسخ احتياطي/عملية أخرى تقرأ الملف.
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(`
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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
        CREATE TABLE IF NOT EXISTS devices (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            key_hash TEXT NOT NULL UNIQUE,
            key_hint TEXT,
            key_epoch INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'active',
            app_version TEXT,
            platform TEXT,
            last_seen_at TEXT,
            last_ip TEXT,
            created_at TEXT NOT NULL,
            revoked_at TEXT,
            revoked_by TEXT,
            revoked_reason TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);
        CREATE TABLE IF NOT EXISTS rate_limits (
            bucket TEXT PRIMARY KEY,
            scope TEXT NOT NULL,
            window_start INTEGER NOT NULL,
            count INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
    `);
    // نسخة أمان موثقة قبل أي ترقية مخطط. فشل النسخ أو فحصها يمنع الترقية.
    const previousSchema = Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0);
    const hasDocsTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'docs'").get());
    const docsRows = hasDocsTable ? Number(db.prepare('SELECT COUNT(*) AS n FROM docs').get().n) : 0;
    const needsMigration = !created && (previousSchema < SCHEMA_VERSION || (hasDocsTable && docsRows > 0));
    let safety = null;
    try {
        if (needsMigration) safety = createSafetyBackup(db, { file, dir, previousSchema, hasDocsTable });
        // ترحيلات البنية: فهارس قراءة من docs مع Triggers تحفظ التطابق (M1.11)
        runMigrations(db);
    } catch (error) {
        try { db.close(); } catch { /* ignore */ }
        throw error;
    }


    // ترقية مخطط آمنة: عمود إصدار الجلسة (لإبطال الجلسات عند تغيير كلمة المرور)
    const userColumns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
    if (!userColumns.includes('session_epoch')) {
        db.exec('ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 1');
    }
    const deviceColumns = db.prepare('PRAGMA table_info(devices)').all().map(column => column.name);
    if (!deviceColumns.includes('key_epoch')) {
        db.exec('ALTER TABLE devices ADD COLUMN key_epoch INTEGER NOT NULL DEFAULT 1');
    }

    const metaGet = db.prepare('SELECT value FROM meta WHERE key = ?');
    const metaSet = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const has = key => !!metaGet.get(key);

    const storedSchema = Number(metaGet.get('schema_version')?.value || 0);
    if (!has('schema_version') || storedSchema < SCHEMA_VERSION) {
        metaSet.run('schema_version', String(SCHEMA_VERSION));
    }
    if (!has('tenant_id')) metaSet.run('tenant_id', tenant);
    if (!has('seq')) metaSet.run('seq', '0');
    if (!has('device_key_hash') && deviceKey) metaSet.run('device_key_hash', hashKey(deviceKey));
    if (!has('created_at')) metaSet.run('created_at', new Date().toISOString());
    // هوية تركيب ثابتة داخل SQLite (لا تُشتق من الجهاز ولا تُرسل للعميل).
    if (!has('installation_id')) metaSet.run('installation_id', crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));

    let deviceKeyPlain = null;
    if (!has('device_key_hash')) {
        // نولّد مفتاحاً عشوائياً عند أول تشغيل ولا نكتبه في الكود
        deviceKeyPlain = crypto.randomBytes(24).toString('base64url');
        metaSet.run('device_key_hash', hashKey(deviceKeyPlain));
    }

    const getMeta = key => metaGet.get(key)?.value ?? null;
    const setMeta = (key, value) => metaSet.run(key, String(value));

    // ترحيل الجهاز الأساسي القديم (مفتاح واحد في meta) إلى جدول الأجهزة
    const legacyHash = getMeta('device_key_hash');
    if (legacyHash && !db.prepare('SELECT 1 FROM devices WHERE key_hash = ?').get(legacyHash)) {
        const primaryId = `dev-${String(legacyHash).slice(0, 12)}`;
        db.prepare(`INSERT OR IGNORE INTO devices(id, name, key_hash, key_hint, status, created_at)
            VALUES(?, ?, ?, ?, 'active', ?)`).run(
            primaryId, 'الجهاز الأساسي', legacyHash,
            deviceKey ? String(deviceKey).slice(-4) : null,
            new Date().toISOString()
        );
    }
    const nextSeq = () => {
        const current = Number(getMeta('seq') || 0) + 1;
        setMeta('seq', current);
        return current;
    };

    // ---------------- الأجهزة ----------------
    // المفاتيح تُخزَّن كبصمة SHA-256 فقط، ولا تُعاد أبداً بعد الإنشاء.
    function deviceByKey(key) {
        if (!key || typeof key !== 'string') return null;
        const row = db.prepare('SELECT * FROM devices WHERE key_hash = ?').get(hashKey(key));
        if (!row) return null;
        // مقارنة ثابتة الزمن كطبقة إضافية (الاستعلام نفسه مطابق تماماً)
        const incoming = Buffer.from(hashKey(key), 'hex');
        const expected = Buffer.from(row.key_hash, 'hex');
        if (incoming.length !== expected.length || !crypto.timingSafeEqual(incoming, expected)) return null;
        return row;
    }

    function verifyDeviceKey(key) {
        const row = deviceByKey(key);
        return Boolean(row && row.status === 'active');
    }

    function deviceId() {
        return `dev-${crypto.randomBytes(8).toString('hex')}`;
    }

    function serializeDevice(row, { includeHash = false } = {}) {
        if (!row) return null;
        const device = {
            id: row.id,
            name: row.name,
            status: row.status,
            appVersion: row.app_version || null,
            platform: row.platform || null,
            lastSeenAt: row.last_seen_at || null,
            lastIp: row.last_ip || null,
            keyHint: row.key_hint || null,
            keyEpoch: Number(row.key_epoch || 1),
            createdAt: row.created_at,
            revokedAt: row.revoked_at || null,
            revokedBy: row.revoked_by || null,
            revokedReason: row.revoked_reason || null
        };
        if (includeHash) device.keyHash = row.key_hash;
        return device;
    }

    function createDevice({ name = 'جهاز جديد', key = null, appVersion = null, platform = null, actor = 'system' } = {}) {
        const plain = key || crypto.randomBytes(32).toString('base64url');
        const id = deviceId();
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO devices(id, name, key_hash, key_hint, status, app_version, platform, created_at)
            VALUES(?, ?, ?, ?, 'active', ?, ?, ?)`).run(
            id, String(name).slice(0, 80), hashKey(plain),
            plain.slice(-4), appVersion ? String(appVersion).slice(0, 40) : null,
            platform ? String(platform).slice(0, 40) : null, now
        );
        audit({ actor, action: 'device.create', detail: id, meta: { name, appVersion } });
        return { device: getDevice(id), key: plain, plainKey: plain };
    }

    function getDevice(id) {
        return serializeDevice(db.prepare('SELECT * FROM devices WHERE id = ?').get(id));
    }

    function listDevices({ includeRevoked = true } = {}) {
        const rows = includeRevoked
            ? db.prepare('SELECT * FROM devices ORDER BY created_at ASC').all()
            : db.prepare("SELECT * FROM devices WHERE status = 'active' ORDER BY created_at ASC").all();
        return rows.map(row => serializeDevice(row));
    }

    function countDevices({ status = 'active' } = {}) {
        const row = status
            ? db.prepare('SELECT COUNT(*) AS total FROM devices WHERE status = ?').get(status)
            : db.prepare('SELECT COUNT(*) AS total FROM devices').get();
        return Number(row?.total || 0);
    }

    function touchDevice(id, { appVersion = null, ip = null, platform = null } = {}) {
        const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
        if (!row) return null;
        const now = new Date().toISOString();
        db.prepare('UPDATE devices SET last_seen_at = ?, last_ip = ?, app_version = COALESCE(?, app_version), platform = COALESCE(?, platform) WHERE id = ?')
            .run(now, ip ? String(ip).slice(0, 80) : row.last_ip, appVersion ? String(appVersion).slice(0, 40) : null,
                platform ? String(platform).slice(0, 40) : null, id);
        return getDevice(id);
    }

    function revokeDevice(id, { actor = 'system', reason = '' } = {}) {
        const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('الجهاز غير موجود'), { status: 404 });
        db.prepare("UPDATE devices SET status = 'revoked', revoked_at = ?, revoked_by = ?, revoked_reason = ? WHERE id = ?")
            .run(new Date().toISOString(), String(actor), String(reason).slice(0, 200), id);
        audit({ actor, action: 'device.revoke', detail: id, meta: { reason } });
        return getDevice(id);
    }

    function reactivateDevice(id, { actor = 'system' } = {}) {
        const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('الجهاز غير موجود'), { status: 404 });
        db.prepare("UPDATE devices SET status = 'active', revoked_at = NULL, revoked_by = NULL, revoked_reason = NULL WHERE id = ?")
            .run(id);
        audit({ actor, action: 'device.reactivate', detail: id });
        return getDevice(id);
    }

    function rotateDeviceKey(id, { actor = 'system' } = {}) {
        const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('الجهاز غير موجود'), { status: 404 });
        if (row.status !== 'active') throw Object.assign(new Error('جهاز ملغى لا يمكن تدوير مفتاحه'), { status: 409 });
        const plain = crypto.randomBytes(32).toString('base64url');
        db.prepare('UPDATE devices SET key_hash = ?, key_hint = ?, key_epoch = key_epoch + 1 WHERE id = ?')
            .run(hashKey(plain), plain.slice(-4), id);
        audit({ actor, action: 'device.rotate', detail: id });
        return { device: getDevice(id), key: plain };
    }

    function renameDevice(id, { name, actor = 'system' } = {}) {
        const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('الجهاز غير موجود'), { status: 404 });
        db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(String(name).slice(0, 80), id);
        audit({ actor, action: 'device.rename', detail: id, meta: { name } });
        return getDevice(id);
    }

    function audit({ actor = 'system', action, detail = '', meta = null } = {}) {
        db.prepare('INSERT INTO audit_log(at, actor, action, detail, meta) VALUES(?, ?, ?, ?, ?)')
            .run(new Date().toISOString(), String(actor), String(action), String(detail), meta ? JSON.stringify(meta) : null);
    }

    /** حالة كاملة أو تدريجية منذ seq */
    function state({ since = 0, limit = null } = {}) {
        const from = Math.max(0, Number(since) || 0);
        const maxSeq = Number(getMeta('seq') || 0);
        const requested = limit == null || limit === '' ? null : Math.floor(Number(limit));
        if (requested != null && (!Number.isFinite(requested) || requested < 1)) {
            throw badRequest('حد الصفحة غير صالح');
        }
        const pageSize = requested == null ? null : Math.min(requested, STATE_MAX_PAGE);
        const rows = pageSize == null
            ? db.prepare('SELECT store, id, data, version, seq, deleted, updated_at FROM docs WHERE seq > ? ORDER BY seq ASC').all(from)
            : db.prepare('SELECT store, id, data, version, seq, deleted, updated_at FROM docs WHERE seq > ? ORDER BY seq ASC LIMIT ?').all(from, pageSize + 1);
        const hasMore = pageSize != null && rows.length > pageSize;
        const page = hasMore ? rows.slice(0, pageSize) : rows;
        const docs = page.map(row => ({
            store: row.store,
            id: row.id,
            data: row.data ? hydrateNulls(JSON.parse(row.data)) : null,
            version: row.version,
            seq: row.seq,
            deleted: !!row.deleted,
            updatedAt: row.updated_at
        }));
        const lastSeq = docs.length ? Number(docs[docs.length - 1].seq) : maxSeq;
        // لا يتراجع المؤشر أبداً حتى لو طلب العميل since أكبر من آخر seq.
        const cursor = Math.max(from, pageSize == null ? maxSeq : (Number.isFinite(lastSeq) ? lastSeq : maxSeq));
        return {
            tenantId: tenant, cursor, docs, hasMore,
            pageSize: pageSize ?? null,
            nextCursor: hasMore ? cursor : null
        };
    }


    /**
     * عدّاد محاولات دائم ومحدود (SQLite). المفتاح مُهشّر ولا يُخزَّن
     * بريد/عنوان IP خام. العدّاد يبقى بعد إعادة تشغيل الخدمة.
     */
    function hitRateLimit({ scope, identifier, windowMs, max, now = Date.now(), increment = true, maxKeys = 5000 } = {}) {
        const window = Math.max(1, Number(windowMs) || 0);
        const limit = Math.max(1, Math.floor(Number(max) || 0));
        if (!scope) throw badRequest('نطاق حد المحاولات مطلوب');
        const bucket = hashKey(`${scope}\n${String(identifier ?? '')}`);
        const at = Number(now);

        const prune = () => {
            db.prepare('DELETE FROM rate_limits WHERE window_start < ?').run(at - Math.max(window * 2, 60 * 60 * 1000));
            const total = Number(db.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n);
            if (total > maxKeys) {
                db.prepare(`DELETE FROM rate_limits WHERE bucket IN (
                    SELECT bucket FROM rate_limits ORDER BY updated_at ASC LIMIT ?
                )`).run(total - maxKeys);
            }
        };
        if (increment) prune();

        const row = db.prepare('SELECT window_start, count FROM rate_limits WHERE bucket = ?').get(bucket);
        const sameWindow = row && at >= Number(row.window_start) && at - Number(row.window_start) < window;
        const count = sameWindow ? Number(row.count) : 0;
        const allowed = count < limit;
        const nextCount = increment && allowed ? count + 1 : count;
        const windowStart = sameWindow ? Number(row.window_start) : at;

        if (increment && allowed) {
            db.prepare(`INSERT INTO rate_limits(bucket, scope, window_start, count, updated_at)
                VALUES(?, ?, ?, ?, ?)
                ON CONFLICT(bucket) DO UPDATE SET
                    scope = excluded.scope,
                    window_start = excluded.window_start,
                    count = excluded.count,
                    updated_at = excluded.updated_at`)
                .run(bucket, String(scope), windowStart, nextCount, at);
            prune();
        }
        return {
            allowed,
            count: nextCount,
            remaining: Math.max(0, limit - nextCount),
            retryAfterMs: allowed ? 0 : Math.max(0, windowStart + window - at)
        };
    }

    function resetRateLimit({ scope, identifier } = {}) {
        db.prepare('DELETE FROM rate_limits WHERE bucket = ?').run(hashKey(`${scope}\n${String(identifier ?? '')}`));
    }

    function countRateLimits() {
        return Number(db.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n);
    }

    function getDoc(store, id) {
        // قراءة مباشرة من جدول المستند بدل UNION ALL على view docs.
        return readDoc(db, store, id);
    }

    /**
     * تطبيق دفعة عمليات في معاملة واحدة.
     * السلوك: ذرّي — أي تعارض/خطأ يلغي الدفعة كاملة (لا أنصاف فواتير).
     */
    function applyCommit({ idempotencyKey, actor = 'device', ops = [], atomic = true, overwriteStores = [] } = {}) {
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
            const overwrite = new Set(overwriteStores);
            for (const op of ops) {
                const appendOnly = !overwrite.has(op.store)
                    && (op.appendOnly === true || APPEND_ONLY_STORES.has(op.store));
                const current = readDoc(db, op.store, op.id);

                if (appendOnly && current && !current.deleted) {
                    // نفس السجل المالي بنفس المحتوى = إعادة إرسال → لا تكرار.
                    // المقارنة قانونية (مفاتيح مرتبة) لأن view يعيد بناء الحقول.
                    const same = stableStringify(current.data) === stableStringify(op.payload);
                    if (same) {
                        duplicates.push({ store: op.store, id: op.id, reason: 'duplicate' });
                        continue;
                    }
                    // سجل append-only موجود بمحتوى مختلف = تعارض تكامل، لا يُتجاهل بصمت.
                    // تجاهله سابقاً كان يترك قيوداً يتيمة عند نسيان overwriteStores.
                    conflicts.push({
                        store: op.store, id: op.id,
                        serverVersion: current.version, clientVersion: op.baseVersion ?? null,
                        reason: 'append-conflict'
                    });
                    if (atomic) break;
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
                const nowIso = new Date().toISOString();
                if (op.type === 'delete') {
                    writeDoc(db, op.store, op.id, {}, { version, seq, deleted: true, updatedAt: nowIso, existing: true });
                } else {
                    writeDoc(db, op.store, op.id, op.payload, { version, seq, deleted: false, updatedAt: nowIso, existing: true });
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

    function pendingOps({ limit = 200, cursor = 0, includePayload = false } = {}) {
        const size = Math.max(1, Math.min(1000, Number(limit) || 200));
        const after = Math.max(0, Number(cursor) || 0);
        // الصفحات تُرتّب بـ rowid الثابت: لا تكرار ولا فقدان عند إضافة عمليات جديدة.
        const rows = db.prepare(`SELECT rowid AS seq, key, type, store, id, payload, base_version, append_only, created_at
            FROM ops_log WHERE pushed = 0 AND key NOT LIKE '%:commit'
              AND store NOT IN ('_commit') AND rowid > ?
            ORDER BY rowid ASC LIMIT ?`).all(after, size + 1);
        const hasMore = rows.length > size;
        const page = rows.slice(0, size);
        const ops = page.map(row => {
            const meta = {
                seq: Number(row.seq),
                key: row.key,
                type: row.type,
                store: row.store,
                id: row.id,
                baseVersion: row.base_version,
                appendOnly: !!row.append_only,
                createdAt: row.created_at,
                hasPayload: Boolean(row.payload)
            };
            if (includePayload) meta.payload = row.payload ? JSON.parse(row.payload) : null;
            return meta;
        });
        return { ops, hasMore, nextCursor: page.length ? Number(page[page.length - 1].seq) : after };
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

    function databaseBytes() {
        const sizes = [file, `${file}-wal`, `${file}-shm`]
            .filter(candidate => existsSync(candidate))
            .map(candidate => statSync(candidate).size);
        return sizes.reduce((total, size) => total + size, 0);
    }

    /** عدد الطلبات (فواتير البيع) في الشهر الحالي — بالتاريخ الميلادي UTC */
    function countMonthlySales({ month = new Date().toISOString().slice(0, 7) } = {}) {
        try {
            const row = db.prepare(`SELECT COUNT(*) AS total FROM sales
                WHERE record_deleted = 0
                  AND substr(COALESCE(created_at, paid_at, record_updated_at), 1, 7) = ?`).get(month);
            return Number(row?.total || 0);
        } catch {
            return 0;
        }
    }

    /** حدّ تخزين صارم على مستوى SQLite نفسه (حد أعلى للصفحات) */
    function setMaxBytes(bytes) {
        const limit = Number(bytes);
        if (!Number.isFinite(limit) || limit <= 0) return null;
        const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size || 4096);
        const currentPages = Number(db.prepare('PRAGMA page_count').get()?.page_count || 0);
        const maxPages = Math.max(currentPages, Math.floor(limit / pageSize));
        db.exec(`PRAGMA max_page_count = ${maxPages}`);
        return { pageSize, maxPages };
    }

    function stats() {
        const docs = db.prepare('SELECT COUNT(*) AS n FROM docs WHERE deleted = 0').get().n;
        const ops = db.prepare('SELECT COUNT(*) AS n FROM ops_log').get().n;
        const pending = db.prepare('SELECT COUNT(*) AS n FROM ops_log WHERE pushed = 0').get().n;
        const auditCount = db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
        const salesCount = Number(db.prepare('SELECT COUNT(*) AS n FROM sales WHERE record_deleted = 0').get().n);
        return {
            tenantId: tenant, docs, ops, pending, audit: auditCount, sales: salesCount,
            schemaVersion: Number(getMeta('schema_version') || 0), cursor: Number(getMeta('seq') || 0)
        };
    }

    function backupMetaPath(file) {
        return `${file}.meta.json`;
    }

    function readBackupMeta(file) {
        try { return JSON.parse(readFileSync(backupMetaPath(file), 'utf8')); } catch { return null; }
    }

    function sha256File(file) {
        return crypto.createHash('sha256').update(readFileSync(file)).digest('hex');
    }

    /** فحص ملف نسخة قبل الاستعادة: سلامة SQLite + schema + بصمة SHA-256 */
    function verifyBackup(backupFile) {
        if (!backupFile || !existsSync(backupFile)) {
            throw Object.assign(new Error('ملف النسخة غير موجود'), { status: 404, code: 'BACKUP_NOT_FOUND' });
        }
        const meta = readBackupMeta(backupFile);
        const checksum = sha256File(backupFile);
        let integrity = 'unknown';
        let schemaVersion = null;
        try {
            const probe = new DatabaseSync(backupFile, { readOnly: true });
            try {
                const row = probe.prepare('PRAGMA integrity_check').get();
                const value = row ? Object.values(row)[0] : '';
                integrity = String(value).toLowerCase() === 'ok' ? 'ok' : String(value || 'failed');
                const schemaRow = probe.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
                schemaVersion = schemaRow ? Number(schemaRow.value) : null;
            } finally {
                probe.close();
            }
        } catch (error) {
            integrity = `error: ${error.message}`;
        }
        const checksumOk = !meta?.checksum || meta.checksum === checksum;
        return {
            ok: integrity === 'ok' && checksumOk,
            integrity,
            checksum,
            expectedChecksum: meta?.checksum || null,
            checksumOk,
            size: statSync(backupFile).size,
            schemaVersion,
            meta
        };
    }

    async function createBackup({ backupDir, prefix = '', encrypt = false, secret = null, retentionKeep = null } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        mkdirSync(targetDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const target = path.join(targetDir, `${prefix}${tenant}-${stamp}.db`);
        await sqliteBackup(db, target);
        const verdict = verifyBackup(target);
        if (!verdict.ok) {
            rmSync(target, { force: true });
            throw Object.assign(new Error(`فشل التحقق من النسخة: ${verdict.integrity}`), { status: 500, code: 'BACKUP_INVALID' });
        }
        const at = new Date().toISOString();
        const meta = {
            version: 1,
            name: path.basename(target),
            tenantId: tenant,
            checksum: verdict.checksum,
            size: verdict.size,
            schemaVersion: verdict.schemaVersion,
            integrity: verdict.integrity,
            at
        };
        writeFileSync(backupMetaPath(target), JSON.stringify(meta, null, 2));
        let encrypted = null;
        if (encrypt) {
            if (!secret) throw Object.assign(new Error('مفتاح التشفير غير مهيأ'), { status: 503, code: 'BACKUP_KEY_MISSING' });
            const payload = readFileSync(target);
            const sealed = encryptBackup(payload, { secret });
            const encFile = `${target}.enc`;
            writeFileSync(encFile, sealed);
            encrypted = {
                file: encFile,
                name: path.basename(encFile),
                size: sealed.length,
                checksum: crypto.createHash('sha256').update(sealed).digest('hex'),
                algorithm: 'AES-256-GCM',
                at,
                plainName: meta.name
            };
            writeFileSync(`${encFile}.json`, JSON.stringify(encrypted, null, 2));
        }
        if (!prefix) {
            db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                .run('last_backup_at', at);
        }
        audit({ actor: 'system', action: prefix ? 'backup.safety' : 'backup', detail: path.basename(target) });
        const pruned = retentionKeep ? pruneBackups({ keep: retentionKeep }) : [];
        return {
            file: target, name: meta.name, size: meta.size, at, checksum: meta.checksum,
            integrity: meta.integrity, schemaVersion: meta.schemaVersion,
            encrypted: encrypted ? { ...encrypted, file: undefined } : null,
            pruned
        };
    }

    /** الاحتفاظ بآخر N نسخة دورية فقط — لا يلمس نسخ الأمان ولا يحذف الأخيرة */
    function pruneBackups({ keep = 7, backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        const max = Math.max(1, Number(keep) || 7);
        const backups = listBackups({ backupDir: targetDir }).filter(entry => !entry.name.startsWith('safety-'));
        if (backups.length <= max) return [];
        const removed = [];
        for (const entry of backups.slice(max)) {
            rmSync(entry.file, { force: true });
            rmSync(backupMetaPath(entry.file), { force: true });
            rmSync(`${entry.file}.enc`, { force: true });
            rmSync(`${entry.file}.enc.json`, { force: true });
            removed.push(entry.name);
        }
        if (removed.length) audit({ actor: 'system', action: 'backup.prune', detail: `${removed.length} • keep ${max}` });
        return removed;
    }

    function listEncryptedBackups({ backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        if (!existsSync(targetDir)) return [];
        return readdirSync(targetDir)
            .filter(name => name.endsWith('.enc'))
            .map(name => {
                const full = path.join(targetDir, name);
                const info = statSync(full);
                let meta = null;
                try { meta = JSON.parse(readFileSync(`${full}.json`, 'utf8')); } catch { meta = null; }
                return {
                    name,
                    file: full,
                    size: info.size,
                    at: meta?.at || info.mtime.toISOString(),
                    checksum: meta?.checksum || null,
                    algorithm: meta?.algorithm || 'AES-256-GCM',
                    plainName: meta?.plainName || null
                };
            })
            .sort((a, b) => b.at.localeCompare(a.at));
    }

    /** استعادة نسخة مشفرة: فك إلى ملف مؤقت ثم استعادة عادية مع كل الفحوص */
    function restoreEncrypted(encFile, { secret, backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        if (!encFile || !existsSync(encFile)) {
            throw Object.assign(new Error('ملف النسخة المشفرة غير موجود'), { status: 404, code: 'BACKUP_NOT_FOUND' });
        }
        const sealed = readFileSync(encFile);
        if (!isEncryptedBackup(sealed)) {
            throw Object.assign(new Error('الملف ليس نسخة مشفرة'), { status: 400, code: 'BACKUP_NOT_ENCRYPTED' });
        }
        const plain = decryptBackup(sealed, { secret });
        const temp = path.join(targetDir, `.restore-${crypto.randomUUID()}.db`);
        writeFileSync(temp, plain);
        try {
            const verdict = verifyBackup(temp);
            if (!verdict.ok) throw Object.assign(new Error(`النسخة المفكوكة تالفة: ${verdict.integrity}`), { status: 409, code: 'BACKUP_CORRUPT' });
            const next = restore(temp);
            rmSync(temp, { force: true });
            return next;
        } catch (error) {
            rmSync(temp, { force: true });
            throw error;
        }
    }

    /** فحص نسخة مشفرة: فك مؤقت + فحص سلامة SQLite + بصمة الملف المشفر */
    function verifyEncryptedBackup(encFile, { secret, backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        if (!encFile || !existsSync(encFile)) {
            throw Object.assign(new Error('ملف النسخة المشفرة غير موجود'), { status: 404, code: 'BACKUP_NOT_FOUND' });
        }
        const sealed = readFileSync(encFile);
        if (!isEncryptedBackup(sealed)) {
            throw Object.assign(new Error('الملف ليس نسخة مشفرة'), { status: 400, code: 'BACKUP_NOT_ENCRYPTED' });
        }
        let plain;
        try {
            plain = decryptBackup(sealed, { secret });
        } catch {
            throw Object.assign(new Error('تعذر فك تشفير النسخة — تحقق من مفتاح الخدمة'), { status: 400, code: 'BACKUP_DECRYPT_FAILED' });
        }
        const temp = path.join(targetDir, `.verify-${crypto.randomUUID()}.db`);
        writeFileSync(temp, plain);
        try {
            const verdict = verifyBackup(temp);
            return {
                ...verdict,
                encrypted: true,
                sealedChecksum: crypto.createHash('sha256').update(sealed).digest('hex'),
                algorithm: 'AES-256-GCM'
            };
        } finally {
            rmSync(temp, { force: true });
        }
    }

    function listBackups({ backupDir } = {}) {
        const targetDir = backupDir || path.join(dir, 'backups');
        if (!existsSync(targetDir)) return [];
        return readdirSync(targetDir)
            .filter(name => name.endsWith('.db'))
            .map(name => {
                const full = path.join(targetDir, name);
                const info = statSync(full);
                const meta = readBackupMeta(full);
                return {
                    name,
                    file: full,
                    size: info.size,
                    at: meta?.at || info.mtime.toISOString(),
                    checksum: meta?.checksum || null,
                    integrity: meta?.integrity || null,
                    schemaVersion: meta?.schemaVersion ?? null
                };
            })
            .sort((a, b) => b.at.localeCompare(a.at));
    }

    /** استعادة نسخة: تتحقق أولاً، ثم تُغلق القاعدة وتنسخ الملف وتعيد الفتح */
    function restore(backupFile) {
        if (!backupFile || !existsSync(backupFile)) {
            throw Object.assign(new Error('ملف النسخة غير موجود'), { status: 404, code: 'BACKUP_NOT_FOUND' });
        }
        if (path.dirname(path.resolve(backupFile)) !== path.resolve(path.join(dir, 'backups')) && !backupDirAllowed(backupFile, dir)) {
            throw Object.assign(new Error('مسار النسخة غير مسموح'), { status: 400, code: 'BACKUP_PATH_DENIED' });
        }
        const verdict = verifyBackup(backupFile);
        if (!verdict.checksumOk) {
            throw Object.assign(new Error('بصمة النسخة لا تطابق السجل — الملف تغيّر'), { status: 409, code: 'BACKUP_CHECKSUM_MISMATCH' });
        }
        if (verdict.integrity !== 'ok') {
            throw Object.assign(new Error(`النسخة تالفة: ${verdict.integrity}`), { status: 409, code: 'BACKUP_CORRUPT' });
        }
        if (Number(verdict.schemaVersion || 0) > SCHEMA_VERSION) {
            throw Object.assign(new Error(`النسخة أحدث من مخطط الخدمة (${verdict.schemaVersion} > ${SCHEMA_VERSION})`), { status: 409, code: 'BACKUP_SCHEMA_NEWER' });
        }
        db.close();
        copyFileSync(backupFile, file);
        rmSync(`${file}-wal`, { force: true });
        rmSync(`${file}-shm`, { force: true });
        const next = openTenantDatabase({ dataDir, tenantId: tenant });
        next.audit({ actor: 'system', action: 'restore', detail: `${path.basename(backupFile)} • ${verdict.checksum.slice(0, 12)}` });
        next.restoreInfo = {
            name: path.basename(backupFile),
            checksum: verdict.checksum,
            integrity: verdict.integrity,
            schemaVersion: verdict.schemaVersion
        };
        return next;
    }

    function close() {
        try { db.close(); } catch { /* ignore */ }
    }

    // ---------------- المستخدمون (RBAC على السيرفر) ----------------
    function serializeUser(row) {
        if (!row) return null;
        let permissions = [];
        try { permissions = JSON.parse(row.permissions || '[]'); } catch { permissions = []; }
        let branchIds = null;
        if (row.branch_ids != null) {
            try {
                const parsed = JSON.parse(row.branch_ids);
                branchIds = Array.isArray(parsed) ? parsed.filter(value => typeof value === 'string').slice(0, 50) : [];
            } catch { branchIds = []; }
        }
        return {
            id: row.id, email: row.email, name: row.name, role: row.role,
            permissions, branchIds, active: row.active === 1,
            createdAt: row.created_at, updatedAt: row.updated_at
        };
    }

    function createUser({ email, name, role = 'cashier', permissions = [], branchIds = null, passwordHash, salt, active = true }) {
        if (!email || !name || !passwordHash || !salt) throw badRequest('بيانات مستخدم ناقصة');
        const id = `usr_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        const scope = Array.isArray(branchIds)
            ? JSON.stringify(branchIds.filter(value => typeof value === 'string').slice(0, 50))
            : null;
        try {
            db.prepare(`INSERT INTO users(id, email, name, role, permissions, branch_ids, password_hash, salt, active, created_at, updated_at)
                VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(id, String(email).toLowerCase(), name, role, JSON.stringify(permissions), scope, passwordHash, salt, active ? 1 : 0, now, now);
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
            branchIds: patch.branchIds !== undefined
                ? (Array.isArray(patch.branchIds) ? JSON.stringify(patch.branchIds.filter(value => typeof value === 'string').slice(0, 50)) : null)
                : row.branch_ids,
            active: patch.active !== undefined ? (patch.active ? 1 : 0) : row.active
        };
        // أي تغيير في الصلاحيات/الدور/الفروع/التفعيل يُبطل الجلسات القائمة؛
        // وإلا بقي مستخدم SSE قديم يرى ما فقد صلاحيته.
        const epochBump = (next.active !== row.active
            || next.role !== row.role
            || next.permissions !== row.permissions
            || next.branchIds !== row.branch_ids) ? 1 : 0;
        db.prepare('UPDATE users SET name = ?, role = ?, permissions = ?, branch_ids = ?, active = ?, session_epoch = session_epoch + ?, updated_at = ? WHERE id = ?')
            .run(next.name, next.role, next.permissions, next.branchIds, next.active, epochBump, new Date().toISOString(), id);
        audit({ actor: 'system', action: 'user.update', detail: row.email, meta: { role: next.role, active: next.active === 1, branches: next.branchIds } });
        return getUser(id);
    }

    function setUserPassword(id, { passwordHash, salt }) {
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
        if (!row) throw Object.assign(new Error('المستخدم غير موجود'), { status: 404 });
        db.prepare('UPDATE users SET password_hash = ?, salt = ?, session_epoch = session_epoch + 1, updated_at = ? WHERE id = ?')
            .run(passwordHash, salt, new Date().toISOString(), id);
        audit({ actor: 'system', action: 'user.password', detail: row.email });
        return true;
    }

    /** للتحقق من كلمة المرور فقط — لا يُعاد أبداً عبر الـ API */
    function userCredentials(email) {
        const row = findUserByEmail(email);
        if (!row) return null;
        return {
            id: row.id, email: row.email, name: row.name, role: row.role,
            active: row.active === 1, passwordHash: row.password_hash, salt: row.salt,
            sessionEpoch: Number(row.session_epoch || 1)
        };
    }

    function sessionEpoch(id) {
        const row = db.prepare('SELECT session_epoch FROM users WHERE id = ?').get(id);
        return row ? Number(row.session_epoch || 1) : null;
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
        deviceByKey,
        createDevice,
        getDevice,
        listDevices,
        countDevices,
        touchDevice,
        revokeDevice,
        reactivateDevice,
        rotateDeviceKey,
        renameDevice,
        sessionEpoch,
        databaseBytes,
        safetyBackup: safety,
        safetyBackups: () => readdirSync(dir)
            .filter(name => /^tenant\.db\.pre-(?:v\d+|unknown)-.*\.bak$/.test(name))
            .sort()
            .map(name => {
                const metaPath = path.join(dir, `${name}.meta.json`);
                let meta = null;
                try { meta = JSON.parse(readFileSync(metaPath, 'utf8')); } catch { /* ignore */ }
                return { name, file: path.join(dir, name), meta };
            }),
        countMonthlySales,
        setMaxBytes,
        state,
        getDoc,
        applyCommit,
        hitRateLimit,
        resetRateLimit,
        countRateLimits,
        pendingOps,
        markPushed,
        installationId: () => getMeta('installation_id'),
        listAudit,
        audit,
        stats,
        relational: () => relationalStats(db),
        schemaVersion: SCHEMA_VERSION,
        createBackup,
        listBackups,
        listEncryptedBackups,
        pruneBackups,
        restoreEncrypted,
        verifyEncryptedBackup,
        verifyBackup,
        restore,
        close,
        raw: db
    };
}

function backupDirAllowed(candidate, tenantDir) {
    const resolved = path.resolve(candidate);
    return resolved.startsWith(path.resolve(tenantDir) + path.sep);
}
