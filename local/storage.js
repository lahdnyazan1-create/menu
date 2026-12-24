// ============================================================
//  Lamsa Local — تخزين دائم داخل المتصفح
//  IndexedDB أولاً، ثم localStorage كبديل. لا يُرسل أي شيء للشبكة.
// ============================================================

const DB_NAME = 'lamsa-local';
const STORE = 'state';
const KEY = 'current';
const LS_KEY = 'lamsa-local-state-v1';

function hasIndexedDb() {
    try { return typeof indexedDB !== 'undefined' && indexedDB; } catch { return null; }
}

function openDb() {
    const idb = hasIndexedDb();
    if (!idb) return Promise.reject(new Error('IndexedDB غير متاح'));
    return new Promise((resolve, reject) => {
        const request = idb.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('تعذّر فتح قاعدة البيانات'));
    });
}

export async function loadState() {
    try {
        const db = await openDb();
        const state = await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readonly');
            const request = tx.objectStore(STORE).get(KEY);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error);
        });
        db.close();
        if (state) return state;
    } catch { /* fallback */ }

    try {
        const raw = localStorage.getItem(LS_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export async function saveState(state) {
    try {
        const db = await openDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put(state, KEY);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
        db.close();
        return true;
    } catch {
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(state));
            return true;
        } catch {
            console.warn('[lamsa-local] تعذّر حفظ البيانات — قد تكون مساحة المتصفح ممتلئة');
            return false;
        }
    }
}

export async function clearState() {
    try {
        const db = await openDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).delete(KEY);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
        db.close();
    } catch { /* ignore */ }
    try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
}
