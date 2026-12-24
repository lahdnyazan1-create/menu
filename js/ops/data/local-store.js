// ============================================================
//  Lamsa Ops — مخزن محلي للاختبارات/التضمين فقط
//  لا بيانات تجريبية ولا LocalStorage في مسار الإنتاج.
//  الإنتاج: service-store (SQLite عبر LAN) أو cloud-store (Firestore).
// ============================================================

import { createEmptyState } from '../domain/operations.js';
import { validateImport, applyImportOps, buildExport } from '../domain/import-schema.js';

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
            return JSON.stringify(buildExport(state), null, 2);
        },
        importJson(json) {
            const report = validateImport(json, { currentState: state });
            if (!report.ok) {
                const first = report.errors[0];
                throw new Error(first ? `${first.path}: ${first.message}` : 'ملف استيراد غير صالح');
            }
            state = applyImportOps(state, report.ops);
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
