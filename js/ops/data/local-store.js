// ============================================================
//  Lamsa Ops — مخزن محلي (Demo / Offline)
//  يحفظ حالة التشغيل كاملة في localStorage مع ضغط تلقائي عند تجاوز
//  الحصة، ويوفر واجهة موحّدة مع المخزن السحابي.
// ============================================================
import { buildDemoState } from './seed.js';

const KEY = 'lamsa-ops-demo-v1';
const MAX_AUDIT = 300;

function safeParse(text) {
    try { return JSON.parse(text); } catch { return null; }
}

/**
 * ضغط الحالة عند تجاوز حصة التخزين:
 * نحتفظ بكل الفواتير والقيود، ونقلّص سجل الحركات القديمة والتدقيق.
 */
function compact(state, keepMoveDays) {
    const cutoff = Date.now() - keepMoveDays * 86400000;
    return {
        ...state,
        stockMoves: (state.stockMoves || []).filter(m => new Date(m.at).getTime() >= cutoff),
        auditLog: (state.auditLog || []).slice(0, MAX_AUDIT)
    };
}

export function createLocalStore({ days = 21, seed = 20261221, now = new Date() } = {}) {
    let listeners = new Set();
    let saveTimer = null;
    let state = null;

    const stored = typeof localStorage !== 'undefined' ? safeParse(localStorage.getItem(KEY)) : null;
    if (stored && stored.sales && stored.meta?.version === 1) {
        state = stored;
    } else {
        state = buildDemoState({ days, seed, now });
    }

    function persist() {
        if (typeof localStorage === 'undefined') return;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            let payload = state;
            let json = '';
            for (const daysToKeep of [9999, 60, 30, 14, 7]) {
                const candidate = daysToKeep === 9999 ? payload : compact(payload, daysToKeep);
                json = JSON.stringify(candidate);
                try {
                    localStorage.setItem(KEY, json);
                    state = candidate;
                    return;
                } catch (err) {
                    // QuotaExceeded — نجرب تقليصاً أكبر
                }
            }
            // آخر محاولة: نحفظ البنية الأساسية بدون حركات
            try {
                const minimal = { ...state, stockMoves: [], auditLog: [] };
                localStorage.setItem(KEY, JSON.stringify(minimal));
            } catch {
                console.warn('[ops] تعذر حفظ البيانات المحلية (حصة التخزين ممتلئة)');
            }
        }, 350);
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
        resetDemo() {
            state = buildDemoState({ days, seed });
            persist();
            emit();
            return state;
        },
        exportJson() {
            return JSON.stringify(state, null, 2);
        },
        importJson(json) {
            const parsed = safeParse(json);
            if (!parsed || !parsed.sales) throw new Error('ملف غير صالح');
            state = parsed;
            persist();
            emit();
            return state;
        },
        flush() {
            if (saveTimer) clearTimeout(saveTimer);
            try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
        }
    };
}

export { KEY as DEMO_STORAGE_KEY };
