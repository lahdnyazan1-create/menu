// ============================================================
//  Lamsa Platform — محرك المزامنة (Sync Engine)
//  ------------------------------------------------------------
//  طابور عمليات دائم (Outbox) + إعادة محاولة أسّية + منع تكرار
//  عبر مفاتيح idempotency + كشف تعارضات + سجل حالة.
//  المحرك نقي: التخزين والنقل يُحقنان (IndexedDB/SQLite/HTTP/Firestore)
//  حتى يعمل في المتصفح، في خدمة المطعم المحلية، وفي الاختبارات.
// ============================================================

export const SYNC_STATE = {
    idle: 'idle',
    syncing: 'syncing',
    offline: 'offline',
    error: 'error',
    conflict: 'conflict'
};

const APPEND_ONLY_STORES = new Set(['sales', 'journals', 'stockMoves', 'payments', 'refunds', 'auditLog', 'deliveries']);

export function newKey(prefix = 'op') {
    const rand = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}_${rand}`;
}

export function emptySyncState() {
    return {
        queue: [],
        dead: [],
        conflicts: [],
        cursor: null,
        lastSyncAt: null,
        lastError: null,
        status: SYNC_STATE.idle,
        sequence: 0,
        stats: { pushed: 0, pulled: 0, duplicates: 0, conflicts: 0, failures: 0 }
    };
}

/** دمج آمن لحالة مخزّنة مع الشكل الافتراضي */
export function normalizeSyncState(raw) {
    const base = emptySyncState();
    if (!raw || typeof raw !== 'object') return base;
    return {
        ...base,
        ...raw,
        queue: Array.isArray(raw.queue) ? raw.queue : [],
        dead: Array.isArray(raw.dead) ? raw.dead : [],
        conflicts: Array.isArray(raw.conflicts) ? raw.conflicts : [],
        stats: { ...base.stats, ...(raw.stats || {}) }
    };
}

function backoffDelay(attempts, baseDelayMs, maxDelayMs) {
    const raw = baseDelayMs * Math.pow(2, Math.max(0, attempts - 1));
    const capped = Math.min(maxDelayMs, raw);
    const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(capped * 0.2)));
    return capped + jitter;
}

/**
 * إنشاء محرك مزامنة.
 * @param {object} opts
 *  - storage: { load(): Promise<state>, save(state): Promise<void> }
 *  - transport: { push({tenantId, ops, deviceId}): Promise<{applied, duplicates, conflicts, cursor}>,
 *                 pull({tenantId, cursor, deviceId}): Promise<{changes, cursor}> }
 *  - onChanges?: (changes, state) => void
 *  - now, batchSize, maxRetries, baseDelayMs, maxDelayMs
 */
export function createSyncEngine({
    storage,
    transport = null,
    tenantId,
    deviceId = 'device',
    now = () => Date.now(),
    batchSize = 40,
    maxRetries = 6,
    baseDelayMs = 800,
    maxDelayMs = 60000,
    onChanges = null,
    onStatus = null
} = {}) {
    if (!storage?.load || !storage?.save) throw new Error('SyncStorage مطلوب (load/save)');
    let state = normalizeSyncState(null);
    let loaded = false;
    let running = false;

    function report(status, extra = {}) {
        state.status = status;
        state.lastError = extra.error || (status === SYNC_STATE.error ? state.lastError : null);
        if (onStatus) onStatus({ ...state, ...extra });
    }

    async function persist() {
        await storage.save(state);
    }

    async function ensureLoaded() {
        if (loaded) return;
        state = normalizeSyncState(await storage.load());
        loaded = true;
    }

    /** إضافة عملية للطابور — تُحفظ فوراً قبل أي محاولة إرسال */
    async function enqueue({ type, store, id, payload = null, baseVersion = null, at = null, meta = {} } = {}) {
        await ensureLoaded();
        if (!type || !store || !id) throw new Error('العملية تحتاج type/store/id');
        if (state.queue.some(op => op.store === store && op.id === id && op.type === type && op.payload && JSON.stringify(op.payload) === JSON.stringify(payload))) {
            // نفس العملية موجودة بالفعل في الطابور — لا نكرّرها
            return null;
        }
        state.sequence += 1;
        const op = {
            key: newKey('op'),
            tenantId,
            deviceId,
            seq: state.sequence,
            type,
            store,
            id,
            payload,
            baseVersion: baseVersion ?? null,
            appendOnly: APPEND_ONLY_STORES.has(store),
            createdAt: at || now(),
            attempts: 0,
            nextAttemptAt: 0,
            meta
        };
        state.queue.push(op);
        await persist();
        return op;
    }

    function dueOps(timestamp) {
        return state.queue.filter(op => (op.nextAttemptAt || 0) <= timestamp);
    }

    function removeOps(keys) {
        const set = new Set(keys);
        state.queue = state.queue.filter(op => !set.has(op.key));
    }

    /**
     * دفع الدفعة التالية. يعيد النتيجة دون رمي استثناءات الشبكة
     * حتى تستمر العمليات المحلية بالعمل عند الانقطاع.
     */
    async function pushOnce({ force = false } = {}) {
        await ensureLoaded();
        if (!state.queue.length) return { ok: true, pushed: 0, remaining: 0 };
        if (!transport?.push) {
            report(SYNC_STATE.offline);
            return { ok: false, reason: 'no-transport', remaining: state.queue.length };
        }
        const timestamp = now();
        const batch = (force ? state.queue : dueOps(timestamp)).slice(0, batchSize);
        if (!batch.length) {
            const next = Math.min(...state.queue.map(op => op.nextAttemptAt || 0));
            return { ok: true, pushed: 0, remaining: state.queue.length, nextAttemptAt: next };
        }

        report(SYNC_STATE.syncing);
        try {
            const response = await transport.push({
                tenantId,
                deviceId,
                ops: batch.map(op => ({
                    key: op.key,
                    type: op.type,
                    store: op.store,
                    id: op.id,
                    payload: op.payload,
                    baseVersion: op.baseVersion,
                    appendOnly: op.appendOnly,
                    createdAt: op.createdAt,
                    seq: op.seq
                }))
            });
            const applied = new Set(response?.applied || []);
            const duplicates = new Set(response?.duplicates || []);
            const conflicts = Array.isArray(response?.conflicts) ? response.conflicts : [];

            removeOps([...applied, ...duplicates]);
            for (const conflict of conflicts) {
                const op = state.queue.find(o => o.key === conflict.key);
                if (!op) continue;
                state.conflicts.unshift({
                    key: op.key,
                    store: op.store,
                    id: op.id,
                    reason: conflict.reason || 'تعارض بيانات',
                    serverVersion: conflict.serverVersion ?? null,
                    clientVersion: op.baseVersion ?? null,
                    at: now(),
                    payload: op.payload
                });
                removeOps([op.key]);
            }
            state.stats.pushed += applied.size;
            state.stats.duplicates += duplicates.size;
            state.stats.conflicts += conflicts.length;
            state.lastSyncAt = new Date(now()).toISOString();
            if (state.conflicts.length > 200) state.conflicts.length = 200;
            if (response?.cursor) state.cursor = response.cursor;
            report(conflicts.length ? SYNC_STATE.conflict : SYNC_STATE.idle);
            await persist();
            return {
                ok: true,
                pushed: applied.size,
                duplicates: duplicates.size,
                conflicts,
                remaining: state.queue.length
            };
        } catch (err) {
            const error = String(err?.message || err);
            for (const op of batch) {
                op.attempts = (op.attempts || 0) + 1;
                op.nextAttemptAt = now() + backoffDelay(op.attempts, baseDelayMs, maxDelayMs);
                op.lastError = error;
                if (op.attempts > maxRetries) {
                    state.dead.unshift({ ...op, deadAt: now(), reason: 'تجاوز عدد المحاولات' });
                }
            }
            const deadKeys = new Set(state.dead.map(op => op.key));
            state.queue = state.queue.filter(op => !deadKeys.has(op.key));
            state.stats.failures += 1;
            state.lastError = error;
            report(SYNC_STATE.error, { error });
            await persist();
            return { ok: false, reason: error, remaining: state.queue.length };
        }
    }

    /** سحب تغييرات السيرفر منذ آخر مؤشر */
    async function pullOnce() {
        await ensureLoaded();
        if (!transport?.pull) return { ok: false, reason: 'no-transport', changes: [] };
        try {
            const response = await transport.pull({ tenantId, deviceId, cursor: state.cursor });
            const changes = Array.isArray(response?.changes) ? response.changes : [];
            if (response?.cursor) state.cursor = response.cursor;
            state.stats.pulled += changes.length;
            state.lastSyncAt = new Date(now()).toISOString();
            if (changes.length && onChanges) await onChanges(changes, state);
            report(SYNC_STATE.idle);
            await persist();
            return { ok: true, changes };
        } catch (err) {
            const error = String(err?.message || err);
            state.lastError = error;
            report(SYNC_STATE.error, { error });
            await persist();
            return { ok: false, reason: error, changes: [] };
        }
    }

    /** دورة مزامنة كاملة (سحب ثم دفع) — آمنة للاستدعاء المتكرر */
    async function syncNow({ pullFirst = true } = {}) {
        await ensureLoaded();
        if (running) return { skipped: true, remaining: state.queue.length };
        running = true;
        try {
            const pulled = pullFirst ? await pullOnce() : { ok: true, changes: [] };
            let pushed = { ok: true, pushed: 0, remaining: state.queue.length };
            // ندفع حتى ينتهي الطابور أو يحدث خطأ
            for (let i = 0; i < 20 && state.queue.length; i += 1) {
                pushed = await pushOnce({ force: true });
                if (!pushed.ok) break;
            }
            return { ...pushed, pulled: pulled.changes?.length || 0, state: snapshot() };
        } finally {
            running = false;
        }
    }

    /** إعادة المحاولات الميتة يدوياً */
    async function retryDead(keys = null) {
        await ensureLoaded();
        const set = keys ? new Set(keys) : null;
        const revive = state.dead.filter(op => !set || set.has(op.key));
        state.dead = state.dead.filter(op => set && !set.has(op.key) ? true : false);
        for (const op of revive) {
            const { deadAt, reason, ...rest } = op;
            state.queue.push({ ...rest, attempts: 0, nextAttemptAt: 0, lastError: null });
        }
        await persist();
        return revive.length;
    }

    /** إعادة ضبط مؤشر السحب (بعد استعادة نسخة أو إعادة بناء الحالة) */
    async function resetCursor(value = 0) {
        await ensureLoaded();
        state.cursor = Math.max(0, Number(value) || 0);
        await persist();
        return state.cursor;
    }

    function snapshot() {
        return {
            queue: [...state.queue],
            dead: [...state.dead],
            conflicts: [...state.conflicts],
            cursor: state.cursor,
            lastSyncAt: state.lastSyncAt,
            lastError: state.lastError,
            status: state.status,
            stats: { ...state.stats }
        };
    }

    return {
        enqueue,
        pushOnce,
        pullOnce,
        syncNow,
        retryDead,
        resetCursor,
        snapshot,
        stats: () => ({ ...state.stats }),
        /** للاختبارات/الواجهة: تحميل الحالة من التخزين يدوياً */
        load: async () => { loaded = false; await ensureLoaded(); return snapshot(); }
    };
}

/** مخزن طابور ذاكرة (يستخدم في الاختبارات وكبديل عند غياب IndexedDB) */
export function createMemorySyncStorage(initial = null) {
    let raw = initial ? normalizeSyncState(initial) : null;
    return {
        async load() { return raw ? JSON.parse(JSON.stringify(raw)) : null; },
        async save(state) { raw = normalizeSyncState(JSON.parse(JSON.stringify(state))); }
    };
}
