import { OPS_APP_VERSION } from '../core/version.js';

// ============================================================
//  Lamsa — ناقل المزامنة إلى خدمة المطعم المحلية (LAN)
//  يعمل مع createSyncEngine كطبقة transport.
//  كل طلب يحمل ترويسة العميل (حماية CSRF) وإصدار التطبيق.
//  كل الطلبات تحمل مفتاح الجهاز؛ المستأجر يُشتق من الخدمة نفسها.
// ============================================================

function shortHash(text) {
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) {
        hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
}

function devicePlatformHeader() {
    try {
        const platform = globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || '';
        return platform ? { 'x-device-platform': String(platform).slice(0, 40) } : {};
    } catch { return {}; }
}

export function createLocalTransport({
    baseUrl,
    deviceKey,
    // ملاحظة: المفتاح قابل للتحديث بعد التدوير عبر setDeviceKey
    tenantId,
    token = null,
    getToken = null,
    fetchImpl = globalThis.fetch,
    timeoutMs = 20000
} = {}) {
    if (!baseUrl) throw new Error('baseUrl مطلوب');
    if (!deviceKey) throw new Error('deviceKey مطلوب');
    const root = String(baseUrl).replace(/\/+$/, '');

    async function request(method, route, body, { allowStatus = [] } = {}) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller && timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const sessionToken = getToken ? await getToken() : token;
            const response = await fetchImpl(root + route, {
                method,
                headers: {
                    'content-type': 'application/json',
                    'x-device-key': deviceKey,
                    'x-lamsa-client': 'ops',
                    'x-app-version': OPS_APP_VERSION,
                    ...devicePlatformHeader(),
                    ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
                    ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {})
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: controller?.signal
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok && !allowStatus.includes(response.status)) {
                const error = new Error(payload?.message || `HTTP ${response.status}`);
                error.status = response.status;
                error.code = payload?.error || 'HTTP_ERROR';
                error.payload = payload;
                throw error;
            }
            return payload;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    function keyLookup(ops) {
        const map = new Map();
        for (const op of ops) map.set(`${op.store}|${op.id}`, op.key);
        return map;
    }

    return {
        mode: 'local',
        baseUrl: root,
        get deviceKey() { return deviceKey; },
        async getToken() { return getToken ? getToken() : token; },
        setDeviceKey(next) {
            if (!next) throw new Error('مفتاح جهاز غير صالح');
            deviceKey = String(next);
        },
        setToken(next) {
            token = next ? String(next) : null;
        },

        /** دفع دفعة عمليات — يعيد مفاتيح العمليات لا كائناتها */
        async push({ ops = [], deviceId = null } = {}) {
            const lookup = keyLookup(ops);
            const idempotencyKey = `c_${shortHash(ops.map(op => op.key).sort().join(','))}`;
            // 409 ليس فشلاً شبكياً: يحمل قائمة التعارضات التي يعالجها المحرك
            const result = await request('POST', '/api/commit', {
                idempotencyKey,
                actor: deviceId || 'device',
                atomic: true,
                ops
            }, { allowStatus: [409] });
            const mapKey = item => lookup.get(`${item.store}|${item.id}`) || `${item.store}:${item.id}`;
            return {
                applied: (result.applied || []).map(mapKey),
                duplicates: (result.duplicates || []).map(mapKey),
                conflicts: (result.conflicts || []).map(item => ({
                    key: lookup.get(`${item.store}|${item.id}`) || `${item.store}:${item.id}`,
                    store: item.store,
                    id: item.id,
                    reason: item.reason || 'تعارض بيانات',
                    serverVersion: item.serverVersion ?? null
                })),
                cursor: result.cursor ?? null
            };
        },

        /** سحب تغييرات منذ المؤشر — يدعم صفحات محدودة عند تمرير limit */
        async pull({ cursor = null, limit = null, maxPages = 20 } = {}) {
            let next = cursor;
            let page = 0;
            const changes = [];
            let last = null;
            do {
                const params = new URLSearchParams({ since: String(next ?? 0) });
                if (limit != null) params.set('limit', String(limit));
                const result = await request('GET', `/api/state?${params.toString()}`);
                last = result;
                for (const doc of result.docs || []) {
                    changes.push({
                        store: doc.store,
                        id: doc.id,
                        data: doc.data,
                        version: doc.version,
                        seq: doc.seq,
                        updatedAt: doc.updatedAt || null
                    });
                }
                next = result.cursor ?? next;
                page += 1;
            } while (last?.hasMore && page < maxPages);
            return { changes, cursor: next, hasMore: Boolean(last?.hasMore) };
        },

        async health() { return request('GET', '/health'); },
        async stats() { return request('GET', '/api/stats'); },
        // افتراضياً بيانات وصفية فقط؛ الحمولات الكاملة تتطلب sync.manage على السيرفر.
        async pending(limit = 200, { view = 'metadata', cursor = 0 } = {}) {
            const params = new URLSearchParams({ limit: String(limit), view, cursor: String(cursor) });
            return request('GET', `/api/ops/pending?${params.toString()}`, undefined, { allowStatus: [403] });
        },
        async pendingPayloads(limit = 200, cursor = 0) { return this.pending(limit, { view: 'payload', cursor }); },
        async ack(keys) { return request('POST', '/api/ops/ack', { keys }, { allowStatus: [403] }); },
        async me() { return request('GET', '/api/me'); },
        async devices() { return request('GET', '/api/devices'); },
        async createDevice(payload) { return request('POST', '/api/devices', payload); },
        async revokeDevice(id, reason = '') { return request('PATCH', '/api/devices', { id, revoke: true, reason }); },
        async reactivateDevice(id) { return request('PATCH', '/api/devices', { id, reactivate: true }); },
        async renameDevice(id, name) { return request('PATCH', '/api/devices', { id, name }); },
        async rotateDeviceKey() { return request('POST', '/api/devices/rotate', {}); },
        async backup({ encrypt = false } = {}) {
            return request('POST', '/api/backup', { encrypt: encrypt === true });
        },
        async backups() { return request('GET', '/api/backups'); },

        /** تنزيل نسخة احتياطية كثنائي (db/enc) بجلسة مصرّح لها */
        async downloadBackup(name) {
            if (!/^[A-Za-z0-9._-]{1,160}\.(db|enc)$/.test(String(name || ''))) throw new Error('اسم النسخة غير صالح');
            const sessionToken = getToken ? await getToken() : token;
            const response = await fetchImpl(`${root}/api/backups/download?name=${encodeURIComponent(name)}`, {
                headers: {
                    'x-device-key': deviceKey,
                    'x-lamsa-client': 'ops',
                    'x-app-version': OPS_APP_VERSION,
                    ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
                    ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {})
                }
            });
            if (!response.ok) {
                let message = `HTTP ${response.status}`;
                try { message = (await response.json())?.message || message; } catch { /* ثنائي */ }
                throw new Error(message);
            }
            return response.blob();
        },
        async verifyBackup(name, { encrypted = false } = {}) {
            return request('POST', '/api/backups/verify', { name, encrypted: encrypted === true });
        },

        async restore(name, { encrypted = false } = {}) {
            return request('POST', '/api/restore', { name, encrypted: encrypted === true });
        },
        request
    };
}

/** تخزين طابور المزامنة في IndexedDB (وليس LocalStorage) */
export function createIndexedDbSyncStorage({ dbName = 'lamsa-sync', storeName = 'state', key = 'global' } = {}) {
    let dbPromise = null;
    function open() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const factory = globalThis.indexedDB;
            if (!factory) { reject(new Error('IndexedDB غير متاح')); return; }
            const request = factory.open(dbName, 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('فشل فتح IndexedDB'));
        });
        return dbPromise;
    }
    async function withStore(mode, run) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const request = run(tx.objectStore(storeName));
            tx.oncomplete = () => resolve(request?.result ?? null);
            tx.onerror = () => reject(tx.error || new Error('فشل IndexedDB'));
            tx.onabort = () => reject(tx.error || new Error('أُلغيت العملية'));
        });
    }
    return {
        async load() { return withStore('readonly', os => os.get(key)); },
        async save(state) { await withStore('readwrite', os => os.put(state, key)); }
    };
}
