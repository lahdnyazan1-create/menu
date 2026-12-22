// ============================================================
//  Lamsa Ops — مخزن محلي للاختبارات/التضمين فقط
//  لا بيانات تجريبية ولا LocalStorage في مسار الإنتاج.
//  الإنتاج: service-store (SQLite عبر LAN) أو cloud-store (Firestore).
// ============================================================

import { createEmptyState } from '../domain/operations.js';

export function createLocalStore({ initialState = null, tenant = {}, storage = null } = {}) {
    let state = initialState ? initialState : createEmptyState(tenant);
    const listeners = new Set();
    let saveTimer = null;

    function persist() {
        if (!storage?.save) return;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            storage.save(state).catch(err => console.warn('[ops] تعذّر حفظ الحالة', err?.message));
        }, 300);
    }

    function emit() {
        for (const fn of listeners) {
            try { fn(state); } catch (err) { console.error(err); }
        }
    }

    return {
        mode: 'local',
        getState: () => state,
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        setState(updater) {
            const next = typeof updater === 'function' ? updater(state) : updater;
            if (!next) return state;
            state = next;
            persist();
            emit();
            return state;
        },
        replaceState(next) {
            state = next;
            persist();
            emit();
            return state;
        },
        exportJson() {
            return JSON.stringify(state, null, 2);
        },
        importJson(json) {
            let parsed = null;
            try { parsed = typeof json === 'string' ? JSON.parse(json) : json; } catch { parsed = null; }
            if (!parsed || !Array.isArray(parsed.products)) throw new Error('ملف غير صالح');
            state = parsed;
            persist();
            emit();
            return state;
        },
        dispose() {
            if (saveTimer) clearTimeout(saveTimer);
            listeners.clear();
        }
    };
}
