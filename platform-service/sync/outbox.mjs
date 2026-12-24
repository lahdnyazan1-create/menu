// ============================================================
//  Lamsa — صندوق صادر متين (Phase 6)
//  كل مهمة خارجية (نشر/رفع نسخة/ترخيص/تسليم طلبات) تُسجّل في SQLite
//  قبل التنفيذ، وتُستأنف بعد إعادة التشغيل. المعالجات idempotent.
// ============================================================

import crypto from 'node:crypto';

const TYPES = new Set(['menu.publish', 'backup.upload', 'license.register', 'license.refresh', 'orders.delivery']);
const TERMINAL = new Set(['done', 'failed']);

function parseJson(value, fallback = null) {
    try { return JSON.parse(value); } catch { return fallback; }
}

function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

function payloadFingerprint(type, payload) {
    return crypto.createHash('sha256').update(canonicalJson({ type, payload })).digest('hex');
}

export function createOutbox({ db, now = () => Date.now(), logger = console } = {}) {
    if (!db) throw new Error('db مطلوب');
    const at = value => new Date(value ?? now()).toISOString();
    const stmt = sql => db.raw.prepare(sql);

    function recoverStale({ olderThanMs = 5 * 60 * 1000 } = {}) {
        const cutoff = at(now() - olderThanMs);
        const result = stmt("UPDATE outbox_jobs SET status = 'pending', updated_at = ? WHERE status = 'running' AND updated_at < ?")
            .run(at(), cutoff);
        return Number(result.changes || 0);
    }

    function enqueue(type, payload = {}, { idempotencyKey = null, maxAttempts = 8, runAt = null, actor = 'system' } = {}) {
        if (!TYPES.has(type)) {
            throw Object.assign(new Error('نوع مهمة غير معروف'), { status: 400, code: 'UNKNOWN_JOB_TYPE' });
        }
        const fingerprint = payloadFingerprint(type, payload);
        const conflict = existing => {
            const storedFingerprint = existing.payload_fingerprint
                || payloadFingerprint(existing.type, parseJson(existing.payload, {}));
            if (storedFingerprint !== fingerprint) {
                throw Object.assign(new Error('مفتاح idempotency مستخدم لحمولة مختلفة'), {
                    status: 409, code: 'IDEMPOTENCY_CONFLICT'
                });
            }
            if (!existing.payload_fingerprint) {
                stmt('UPDATE outbox_jobs SET payload_fingerprint = ? WHERE id = ?').run(fingerprint, existing.id);
                existing = stmt('SELECT * FROM outbox_jobs WHERE id = ?').get(existing.id);
            }
            return { job: serialize(existing), duplicate: true };
        };
        if (idempotencyKey) {
            const existing = stmt('SELECT * FROM outbox_jobs WHERE idempotency_key = ?').get(idempotencyKey);
            if (existing) return conflict(existing);
        }
        const id = `job_${crypto.randomBytes(10).toString('hex')}`;
        const timestamp = at();
        try {
            stmt(`INSERT INTO outbox_jobs(id, type, payload, status, attempts, max_attempts, next_run_at, idempotency_key, payload_fingerprint, created_at, updated_at)
                VALUES(?,?,?, 'pending', 0, ?, ?, ?, ?, ?, ?)`)
                .run(id, type, JSON.stringify(payload), maxAttempts, at(runAt ?? now()), idempotencyKey, fingerprint, timestamp, timestamp);
        } catch (error) {
            // سباق بين عمليتين بنفس المفتاح: القيد الفريد يحسم، ثم نطابق البصمة.
            if (idempotencyKey && String(error?.message || '').includes('UNIQUE')) {
                const existing = stmt('SELECT * FROM outbox_jobs WHERE idempotency_key = ?').get(idempotencyKey);
                if (existing) return conflict(existing);
            }
            throw error;
        }
        db.audit({ actor, action: 'outbox.enqueue', detail: `${type} • ${id}` });
        return { job: get(id), duplicate: false };
    }

    function serialize(row) {
        if (!row) return null;
        return {
            id: row.id,
            type: row.type,
            payload: parseJson(row.payload, {}),
            status: row.status,
            attempts: Number(row.attempts || 0),
            maxAttempts: Number(row.max_attempts || 0),
            nextRunAt: row.next_run_at,
            lastError: row.last_error || null,
            result: parseJson(row.result, null),
            idempotencyKey: row.idempotency_key || null,
            payloadFingerprint: row.payload_fingerprint || null,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            completedAt: row.completed_at || null
        };
    }

    function get(id) {
        return serialize(stmt('SELECT * FROM outbox_jobs WHERE id = ?').get(id));
    }

    function list({ status = null, type = null, limit = 100 } = {}) {
        const size = Math.max(1, Math.min(500, Number(limit) || 100));
        const where = [];
        const params = [];
        if (status) { where.push('status = ?'); params.push(String(status)); }
        if (type) { where.push('type = ?'); params.push(String(type)); }
        const rows = stmt(`SELECT * FROM outbox_jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY created_at DESC LIMIT ?`).all(...params, size);
        return rows.map(serialize);
    }

    function stats() {
        const counts = Object.fromEntries(['pending', 'running', 'done', 'failed'].map(status => [
            status, Number(stmt('SELECT COUNT(*) AS n FROM outbox_jobs WHERE status = ?').get(status).n)
        ]));
        return { counts, total: Object.values(counts).reduce((sum, n) => sum + n, 0) };
    }

    function claim(limit = 5) {
        const size = Math.max(1, Math.min(25, Number(limit) || 5));
        db.raw.exec('BEGIN IMMEDIATE');
        try {
            const rows = stmt(`SELECT * FROM outbox_jobs WHERE status = 'pending' AND next_run_at <= ?
                ORDER BY next_run_at ASC LIMIT ?`).all(at(), size);
            const claimed = [];
            for (const row of rows) {
                const updated = stmt(`UPDATE outbox_jobs SET status = 'running', attempts = attempts + 1, updated_at = ?
                    WHERE id = ? AND status = 'pending'`).run(at(), row.id);
                if (Number(updated.changes || 0) === 1) claimed.push(serialize({ ...row, status: 'running', attempts: Number(row.attempts) + 1 }));
            }
            db.raw.exec('COMMIT');
            return claimed;
        } catch (error) {
            try { db.raw.exec('ROLLBACK'); } catch { /* ignore */ }
            throw error;
        }
    }

    function complete(id, result = null) {
        stmt("UPDATE outbox_jobs SET status = 'done', result = ?, last_error = NULL, completed_at = ?, updated_at = ? WHERE id = ?")
            .run(JSON.stringify(result ?? null), at(), at(), id);
        return get(id);
    }

    function fail(id, error, { retryDelayMs = null } = {}) {
        const row = stmt('SELECT * FROM outbox_jobs WHERE id = ?').get(id);
        if (!row) return null;
        const attempts = Number(row.attempts || 0);
        const maxAttempts = Number(row.max_attempts || 8);
        const message = String(error?.message || error || 'JOB_FAILED').slice(0, 500);
        if (attempts >= maxAttempts) {
            stmt("UPDATE outbox_jobs SET status = 'failed', last_error = ?, completed_at = ?, updated_at = ? WHERE id = ?")
                .run(message, at(), at(), id);
        } else {
            const delay = retryDelayMs ?? Math.min(30 * 60 * 1000, 1000 * (2 ** Math.min(attempts, 8)));
            stmt("UPDATE outbox_jobs SET status = 'pending', last_error = ?, next_run_at = ?, updated_at = ? WHERE id = ?")
                .run(message, at(now() + delay), at(), id);
        }
        return get(id);
    }

    function retry(id, { actor = 'system', immediate = true } = {}) {
        const job = get(id);
        if (!job) throw Object.assign(new Error('المهمة غير موجودة'), { status: 404, code: 'JOB_NOT_FOUND' });
        if (job.status === 'running') throw Object.assign(new Error('المهمة قيد التنفيذ'), { status: 409, code: 'JOB_RUNNING' });
        stmt("UPDATE outbox_jobs SET status = 'pending', next_run_at = ?, completed_at = NULL, updated_at = ? WHERE id = ?")
            .run(at(immediate ? now() : now() + 60000), at(), id);
        db.audit({ actor, action: 'outbox.retry', detail: id });
        return get(id);
    }

    function cancel(id, { actor = 'system' } = {}) {
        const job = get(id);
        if (!job) throw Object.assign(new Error('المهمة غير موجودة'), { status: 404, code: 'JOB_NOT_FOUND' });
        if (TERMINAL.has(job.status)) return job;
        stmt("UPDATE outbox_jobs SET status = 'failed', last_error = 'CANCELLED', completed_at = ?, updated_at = ? WHERE id = ?")
            .run(at(), at(), id);
        db.audit({ actor, action: 'outbox.cancel', detail: id });
        return get(id);
    }

    async function drainOnce({ handlers = {}, limit = 5 } = {}) {
        const jobs = claim(limit);
        const results = [];
        for (const job of jobs) {
            const handler = handlers[job.type];
            if (!handler) {
                const failed = fail(job.id, Object.assign(new Error('NO_HANDLER'), { code: 'NO_HANDLER' }));
                results.push({ id: job.id, type: job.type, ok: false, job: failed });
                continue;
            }
            try {
                const result = await handler(job.payload, job);
                results.push({ id: job.id, type: job.type, ok: true, job: complete(job.id, result) });
            } catch (error) {
                const failed = fail(job.id, error);
                results.push({ id: job.id, type: job.type, ok: false, error: error?.code || 'JOB_FAILED', job: failed });
            }
        }
        return results;
    }

    let timer = null;
    let stopped = false;
    let tickRunning = false;
    function start({ handlers = {}, intervalMs = 10000 } = {}) {
        stopped = false;
        recoverStale();
        if (timer) return false;
        const tick = async () => {
            if (stopped || tickRunning) return;
            tickRunning = true;
            try {
                await drainOnce({ handlers, limit: 5 });
            } catch (error) {
                logger.warn?.('[outbox] tick failed', error?.message);
            } finally {
                tickRunning = false;
                if (!stopped) {
                    timer = setTimeout(tick, intervalMs);
                    timer.unref?.();
                }
            }
        };
        timer = setTimeout(tick, 0);
        timer.unref?.();
        return true;
    }

    function stop() {
        stopped = true;
        if (timer) clearTimeout(timer);
        timer = null;
    }

    return { enqueue, get, list, stats, claim, complete, fail, retry, cancel, drainOnce, recoverStale, start, stop, types: [...TYPES] };
}
