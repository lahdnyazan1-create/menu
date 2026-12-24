// ============================================================
//  Lamsa Local — إقلاع النسخة المحلية
//  لا تسجيل دخول، لا خدمة، لا Firebase، لا اشتراك.
//  البيانات في IndexedDB على هذا الجهاز فقط.
// ============================================================
import { createLocalStore } from '../js/ops/data/local-store.js';
import { createEmptyState } from '../js/ops/domain/operations.js';
import { loadState, saveState } from './storage.js';

const FEATURES = [
    'pos', 'sales', 'inventory', 'recipes', 'accounting', 'delivery',
    'loyalty', 'aiAssistant', 'branches', 'digitalMenu', 'qrCode',
    'purchasing', 'wasteCount'
];

function starterState() {
    const state = createEmptyState({
        slug: 'local',
        name: 'مطعمي',
        tagline: 'نسخة محلية',
        currency: 'ILS',
        plan: 'pro'
    });
    state.subscription = { planId: 'pro', status: 'active', cycle: 'monthly', changedAt: new Date().toISOString() };
    state.branches = [{
        id: 'br_main',
        name: 'الفرع الرئيسي',
        code: 'MAIN',
        address: '',
        phone: '',
        warehouse: 'main',
        active: true,
        managerId: 'mem_owner'
    }];
    state.members = [{
        id: 'mem_owner',
        name: 'مالك المطعم',
        role: 'owner',
        branchIds: [],
        active: true,
        email: ''
    }];
    state.categories = [
        { id: 'cat_main', name: 'الأطباق الرئيسية', order: 1 },
        { id: 'cat_drinks', name: 'المشروبات', order: 2 }
    ];
    state.settings = {
        ...state.settings,
        receipt: {
            header: 'مطعمي',
            footer: 'شكراً لزيارتكم',
            showVat: true
        }
    };
    state.meta = { ...(state.meta || {}), localEdition: true, createdAt: new Date().toISOString() };
    return state;
}

async function main() {
    const saved = await loadState();
    const initial = saved && Array.isArray(saved.products)
        ? { ...starterState(), ...saved, settings: { ...starterState().settings, ...(saved.settings || {}) } }
        : starterState();

    const store = createLocalStore({
        initialState: initial,
        storage: { save: saveState }
    });

    window.__LAMSA_OPS_STORE__ = store;
    window.__LAMSA_OPS_CONTEXT__ = {
        edition: 'local',
        name: initial.tenant?.name || 'مطعمي',
        features: FEATURES,
        permissions: ['*'],
        writable: true,
        license: { state: 'active', label: 'نسخة محلية دائمة' },
        limits: {},
        branding: {},
        user: { name: 'مالك المطعم', role: 'owner', email: '' }
    };

    const { boot } = await import('../js/ops/ui/app.js');
    await boot();

    // حفظ فوري عند إخفاء الصفحة أو إغلاقها — لا ننتظر مؤقّت الحفظ
    const flush = () => { saveState(store.getState()).catch(() => {}); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/local/sw.js').catch(() => {});
    }
}

main().catch(error => {
    console.error('[lamsa-local]', error);
    const root = document.getElementById('app');
    if (root) {
        root.innerHTML = `<div style="min-height:100vh;display:grid;place-items:center;padding:24px;font-family:'Cairo',sans-serif">
            <div style="max-width:520px;text-align:center">
                <h2>تعذّر تشغيل النسخة المحلية</h2>
                <p style="color:#6b7684">${String(error?.message || error)}</p>
                <p style="color:#6b7684;font-size:0.8rem">إذا فُتح الملف مباشرة عبر file:// فافتحه من خلال سيرفر محلي أو من رابط /local/.</p>
            </div>
        </div>`;
    }
});
