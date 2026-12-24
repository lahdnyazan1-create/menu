// ============================================================
//  Lamsa Ops — الهيكل الرئيسي (Shell + Router + Modals + Toasts)
// ============================================================
import { createActions, guardActions } from './actions.js';
import { createServiceStore, stateFromDocs } from '../connect/service-store.js';
import { createLocalTransport } from '../connect/local-transport.js';
import { connectLocalService, applyBranding, can, hasFeature } from '../connect/tenant-context.js';
import { createSyncEngine, createMemorySyncStorage } from '../../platform/sync.js';
import { createIndexedDbSyncStorage } from '../connect/local-transport.js';
import * as ops from '../domain/operations.js';
import { money, num, esc } from './components.js';
import { periodRange } from '../core/dates.js';
import { subscriptionState } from '../domain/subscription.js';

import dashboard from './views/dashboard.js';
import menu from './views/menu.js';
import pos from './views/pos.js';
import sales from './views/sales.js';
import inventory from './views/inventory.js';
import recipes from './views/recipes.js';
import accounting from './views/accounting.js';
import drivers from './views/drivers.js';
import loyalty from './views/loyalty.js';
import branches from './views/branches.js';
import ai from './views/ai.js';
import settings from './views/settings.js';

export const VIEWS = {
    dashboard: { ...dashboard, group: 'التشغيل', icon: 'gauge-high' },
    menu: { ...menu, group: 'التشغيل', icon: 'book-open' },
    pos: { ...pos, group: 'التشغيل', icon: 'cash-register' },
    sales: { ...sales, group: 'التشغيل', icon: 'receipt' },
    drivers: { ...drivers, group: 'التشغيل', icon: 'truck-fast' },
    inventory: { ...inventory, group: 'المخزون والتكلفة', icon: 'boxes-stacked' },
    recipes: { ...recipes, group: 'المخزون والتكلفة', icon: 'utensils' },
    accounting: { ...accounting, group: 'المال', icon: 'scale-balanced' },
    loyalty: { ...loyalty, group: 'النمو', icon: 'gift' },
    ai: { ...ai, group: 'النمو', icon: 'wand-magic-sparkles' },
    branches: { ...branches, group: 'الإدارة', icon: 'code-branch' },
    settings: { ...settings, group: 'الإدارة', icon: 'gear' }
};

const GROUPS = ['التشغيل', 'المخزون والتكلفة', 'المال', 'النمو', 'الإدارة'];

export function routeFromHash() {
    const raw = String(location.hash || '').replace(/^#\/?/, '').split('?')[0];
    return VIEWS[raw] ? raw : 'dashboard';
}

const VIEW_FEATURE = {
    menu: 'pos',
    pos: 'pos',
    sales: 'sales',
    drivers: 'delivery',
    inventory: 'inventory',
    recipes: 'recipes',
    accounting: 'accounting',
    loyalty: 'loyalty',
    ai: 'aiAssistant',
    branches: 'branches'
};

export function createApp(store, session = {}) {
    const context = session.context || {};
    const app = {
        store,
        state: store.getState(),
        route: routeFromHash(),
        branchId: 'all',
        period: 'last30',
        viewState: {},
        modal: null,
        context,
        permissions: context.permissions || [],
        features: context.features || [],
        writable: context.writable !== false,
        user: context.user || { name: '', role: null, email: null },
        theme: localStorage.getItem('lamsa-ops-theme') || 'light',
        can: (permission) => can(context, permission),
        hasFeature: (feature) => hasFeature(context, feature)
    };
    app.toast = (message, type = 'ok') => {
        const root = document.getElementById('toast-root');
        if (!root) return;
        const el = document.createElement('div');
        const icons = { ok: 'circle-check', danger: 'circle-xmark', warn: 'triangle-exclamation', info: 'circle-info' };
        el.className = `toast ${type}`;
        el.innerHTML = `<i class="fa-solid fa-${icons[type] || icons.info}"></i><span>${esc(message)}</span>`;
        root.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transform = 'translateY(8px)';
            el.style.transition = 'all .25s';
            setTimeout(() => el.remove(), 260);
        }, 3600);
    };

    app.actions = guardActions(createActions(app), app);
    app.ctxFor = (route) => {
        const state = app.store.getState();
        const settings = ops.settingsOf(state);
        const branch = app.branchId === 'all' ? null : (state.branches || []).find(b => b.id === app.branchId) || null;
        const period = periodRange(app.period);
        if (!app.viewState[route]) app.viewState[route] = {};
        return {
            app,
            state,
            settings,
            branch,
            branchId: app.branchId,
            period,
            currency: settings.currency,
            fmt: (minor, compact = false) => money(minor, settings.currency, compact),
            num,
            app_currency: settings.currency,
            vs: app.viewState[route],
            actions: app.actions,
            subscription: subscriptionState(state.subscription, new Date())
        };
    };

    app.rerender = () => {
        if (app._raf) cancelAnimationFrame(app._raf);
        app._raf = requestAnimationFrame(() => paintRoute(app));
    };

    app.openModal = (cfg) => {
        app.modal = cfg;
        paintModal(app);
    };
    app.closeModal = () => {
        app.modal = null;
        const root = document.getElementById('modal-root');
        if (root) {
            root.classList.remove('open');
            root.innerHTML = '';
        }
    };
    app.updateModal = (cfgPatch) => {
        app.modal = { ...app.modal, ...cfgPatch };
        paintModal(app, { keepScroll: true });
    };

    app.printReceipt = (html) => {
        const root = document.getElementById('receipt-root');
        if (!root) return;
        root.innerHTML = html;
        window.print();
    };

    app.canWrite = (permission) => app.writable && app.can(permission);

    store.subscribe(() => {
        app.state = store.getState();
        app.rerender();
    });

    return app;
}

function paintSidebar(app) {
    const state = app.store.getState();
    const lowStock = (state.items || []).filter(i => {
        const lvl = (state.levels || []).find(l => l.itemId === i.id && (app.branchId === 'all' || l.branchId === app.branchId));
        return lvl && i.reorderPoint && lvl.qty <= i.reorderPoint;
    }).length;
    const openDeliveries = (state.deliveries || []).filter(d => ['pending', 'assigned', 'picked_up', 'on_the_way'].includes(d.status)).length;
    const plan = subscriptionState(state.subscription, new Date());
    const limits = state.subscription?.planId === 'pro' ? '3/10 فروع' : '—';

    const visible = Object.entries(VIEWS).filter(([id]) => {
        const feature = VIEW_FEATURE[id];
        return !feature || app.hasFeature(feature);
    });
    const groups = GROUPS.map(group => {
        const items = visible.filter(([, v]) => v.group === group);
        if (!items.length) return '';
        return `<div class="nav-group"><span>${group}</span>
            ${items.map(([id, v]) => {
                const badge = id === 'inventory' && lowStock ? lowStock : id === 'drivers' && openDeliveries ? openDeliveries : null;
                return `<button class="nav-item ${app.route === id ? 'active' : ''}" data-act="nav" data-route="${id}">
                    <i class="fa-solid fa-${v.icon}"></i><span>${esc(v.title || id)}</span>
                    ${badge ? `<span class="nav-badge">${badge}</span>` : ''}
                </button>`;
            }).join('')}
        </div>`;
    }).join('');

    return `
    <aside class="sidebar" id="sidebar">
        <div class="brand">
            <div class="brand-logo"><i class="fa-solid fa-utensils"></i></div>
            <div class="brand-text"><b>Lamsa Ops</b><small>منصة تشغيل المطاعم</small></div>
        </div>
        ${groups}
        <div class="sidebar-foot">
            <div class="plan-card">
                <b>خطة ${esc(plan.plan.name)}</b>
                <small>${esc(state.tenant?.name || '')} • ${limits}</small>
                <span class="plan-link" data-act="nav" data-route="settings">إدارة الاشتراك ←</span>
            </div>
            <button class="nav-item" style="margin-top:8px" data-act="back-to-menu">
                <i class="fa-solid fa-up-right-from-square"></i><span>لوحة المنيو</span>
            </button>
        </div>
    </aside>`;
}

function paintTopbar(app) {
    const view = VIEWS[app.route];
    const state = app.store.getState();
    const branches = state.branches || [];
    const branchOptions = [
        branches.length > 1 ? '<option value="all">كل الفروع</option>' : '',
        ...branches.map(b => `<option value="${esc(b.id)}" ${app.branchId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`)
    ].join('');
    const periods = [
        ['today', 'اليوم'], ['yesterday', 'أمس'], ['last7', 'آخر 7 أيام'],
        ['last30', 'آخر 30 يوم'], ['thisMonth', 'هذا الشهر'], ['lastMonth', 'الشهر الماضي']
    ];

    return `
    <header class="topbar">
        <button class="icon-btn sidebar-toggle" data-act="sidebar-toggle" aria-label="القائمة"><i class="fa-solid fa-bars"></i></button>
        <div>
            <div class="crumb">${esc(view.group)} / ${esc(view.title)}</div>
            <h1>${esc(view.title)}</h1>
        </div>
        <div class="topbar-actions">
            ${branches.length > 1 ? `<select class="branch-select" data-act-change="branch" aria-label="الفرع">${branchOptions}</select>` : ''}
            ${view.needsPeriod ? `<select class="branch-select" data-act-change="period" aria-label="الفترة">
                ${periods.map(([id, label]) => `<option value="${id}" ${app.period === id ? 'selected' : ''}>${label}</option>`).join('')}
            </select>` : ''}
            <span class="mode-pill"><i class="fa-solid fa-circle"></i>${app.store.mode === 'cloud' ? 'سحابي' : app.store.mode === 'service' ? 'محلي متصل' : 'محلي'}</span>
            <button class="icon-btn" data-act="theme" title="الوضع الليلي"><i class="fa-solid fa-${app.theme === 'dark' ? 'sun' : 'moon'}"></i></button>
            <button class="icon-btn" data-act="help" title="دليل الاستخدام"><i class="fa-solid fa-circle-question"></i></button>
            <div class="user-chip">
                <span class="avatar" style="width:32px;height:32px;background:#b08d4f;font-size:0.8rem">${esc((app.user?.name || '؟').slice(0, 2))}</span>
                <div><b>${esc(app.user?.name || 'غير مسجّل')}</b><small>${esc(state.tenant?.name || app.context.name || '')}</small></div>
            </div>
        </div>
    </header>`;
}

export function paintRoute(app) {
    const root = document.getElementById('view');
    if (!root) return;
    const view = VIEWS[app.route];
    app.state = app.store.getState();
    const ctx = app.ctxFor(app.route);
    let html = '';
    try {
        html = view.render(ctx);
    } catch (err) {
        console.error('[ops] render error', err);
        html = `<div class="panel"><div class="panel-body">
            <h3>تعذر عرض الصفحة</h3>
            <p class="notice">${esc(err.message)}</p>
            <button class="btn primary" data-act="refresh">إعادة المحاولة</button>
        </div></div>`;
    }
    root.innerHTML = `<div class="page-head">
        <div><h2>${esc(view.title)}</h2><p>${esc(view.subtitle || '')}</p></div>
        <div class="page-actions" id="page-actions"></div>
    </div>` + html;

    // شريط إجراءات الصفحة (تحدده الصفحة عبر ctx.vs.pageActions)
    const actionsEl = document.getElementById('page-actions');
    if (actionsEl && ctx.vs.pageActions) { actionsEl.innerHTML = ctx.vs.pageActions; ctx.vs.pageActions = null; }

    try {
        view.mount?.(ctx, root);
    } catch (err) {
        console.error('[ops] mount error', err);
    }
    document.querySelectorAll('.nav-item[data-route]').forEach(el => {
        el.classList.toggle('active', el.dataset.route === app.route);
    });
}

function paintModal(app, { keepScroll = false } = {}) {
    const root = document.getElementById('modal-root');
    if (!root || !app.modal) return;
    const m = app.modal;
    root.className = `modal-root open`;
    root.innerHTML = `
        <div class="modal-overlay" data-act="close-modal"></div>
        <div class="modal ${m.size || ''}" role="dialog" aria-modal="true" aria-label="${esc(m.title || '')}">
            <div class="modal-head">
                <h3>${esc(m.title || '')}</h3>
                <button class="icon-btn ghost" data-act="close-modal" aria-label="إغلاق"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="modal-body" id="modal-body">${m.body || ''}</div>
            ${m.footer ? `<div class="modal-foot">${m.footer}</div>` : ''}
        </div>`;
    m.onMount?.(root);
}

export function paintShell(app) {
    document.documentElement.setAttribute('data-theme', app.theme);
    const appRoot = document.getElementById('app');
    if (!appRoot) return;
    appRoot.innerHTML = `
        <div class="app-shell">
            ${paintSidebar(app)}
            <div class="main">
                ${paintTopbar(app)}
                <main class="content" id="view"></main>
            </div>
        </div>`;
    paintRoute(app);
}

export function bindGlobal(app) {
    document.addEventListener('click', (event) => {
        const el = event.target.closest('[data-act]');
        if (!el) return;
        const act = el.dataset.act;
        if (act === 'nav') {
            event.preventDefault();
            app.route = el.dataset.route;
            location.hash = `#/${app.route}`;
            document.getElementById('sidebar')?.classList.remove('open');
            paintShell(app);
        } else if (act === 'close-modal') {
            event.preventDefault();
            app.closeModal();
        } else if (act === 'theme') {
            app.theme = app.theme === 'dark' ? 'light' : 'dark';
            localStorage.setItem('lamsa-ops-theme', app.theme);
            document.documentElement.setAttribute('data-theme', app.theme);
            paintShell(app);
        } else if (act === 'sidebar-toggle') {
            document.getElementById('sidebar')?.classList.toggle('open');
        } else if (act === 'refresh') {
            app.rerender();
            app.toast('تم التحديث', 'ok');
        } else if (act === 'back-to-menu') {
            location.href = '/manager/';
        } else if (act === 'help') {
            app.openModal({
                title: 'دليل التشغيل السريع',
                size: 'wide',
                body: `<div class="stack">
                    <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text">
                        <b>هذه لوحة تشغيل متكاملة</b><p>كل العمليات هنا حقيقية: البيع يخصم المخزون ويُنشئ القيد المحاسبي ويكسب نقاط الولاء — في نفس اللحظة.</p>
                    </div></div>
                    <div class="cards-2">
                        <div class="panel"><div class="panel-body"><h3>نقطة البيع</h3>
                        <p class="notice">اختر الأصناف، حدد القناة (صالة/سفري/توصيل)، أضف هاتف العميل لكسب النقاط، ثم ادفع. جرّب الدفع المقسّم والباقي.</p></div></div>
                        <div class="panel"><div class="panel-body"><h3>المخزون والوصفات</h3>
                        <p class="notice">استلم مواد، سجّل تالفاً، اجرِ جرداً. تكلفة كل صنف تُحسب من الوصفة ومتوسط التكلفة تلقائياً.</p></div></div>
                        <div class="panel"><div class="panel-body"><h3>المحاسبة</h3>
                        <p class="notice">كل فاتورة تُنشئ قيداً مزدوجاً. راجع قائمة الدخل، ميزان المراجعة، والميزانية العمومية، وأقفل الضريبة.</p></div></div>
                        <div class="panel"><div class="panel-body"><h3>السائقون والولاء والذكاء</h3>
                        <p class="notice">أسند التوصيلات، سوِّ العهد النقدية، أدر النقاط والكوبونات، وشاهد التوقعات والتوصيات الذكية.</p></div></div>
                    </div>
                    <div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text">
                        <b>وضع البيانات التجريبية</b><p>البيانات محفوظة في متصفحك فقط. للنشر الفعلي راجع docs/OPS_SUITE.md لتوصيل Firestore وCloud Functions.</p>
                    </div></div>
                </div>`,
                footer: `<button class="btn primary" data-act="close-modal">فهمت</button>`
            });
        }
    });

    document.addEventListener('change', (event) => {
        const el = event.target.closest('[data-act-change]');
        if (!el) return;
        const act = el.dataset.actChange;
        if (act === 'branch') {
            app.branchId = el.value;
            app.rerender();
            paintSidebarRefresh(app);
        } else if (act === 'period') {
            app.period = el.value;
            app.rerender();
        }
    });

    // بحث فوري داخل الجداول/الشبكات دون إعادة رسم (يحافظ على المؤشر)
    document.addEventListener('input', (event) => {
        const el = event.target.closest('[data-filter-scope]');
        if (!el) return;
        const scopeSelector = el.dataset.filterScope;
        const term = String(el.value || '').trim().toLowerCase();
        const containers = document.querySelectorAll(scopeSelector);
        containers.forEach(container => {
            const items = container.querySelectorAll('[data-filter-item]');
            let visible = 0;
            items.forEach(item => {
                const match = !term || item.textContent.toLowerCase().includes(term) ||
                    (item.dataset.filterText || '').toLowerCase().includes(term);
                item.classList.toggle('hidden', !match);
                if (match) visible++;
            });
            const empty = container.querySelector('[data-filter-empty]');
            if (empty) empty.classList.toggle('hidden', visible > 0 || !term);
        });
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && app.modal) app.closeModal();
    });

    window.addEventListener('hashchange', () => {
        app.route = routeFromHash();
        paintShell(app);
    });
}

function paintSidebarRefresh(app) {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    const fresh = document.createElement('div');
    fresh.innerHTML = paintSidebar(app);
    sidebar.replaceWith(fresh.firstElementChild);
}

const sessionFallback = new Map();
const session = (() => {
    try {
        if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
    } catch { /* محظور */ }
    return {
        getItem: key => (sessionFallback.has(key) ? sessionFallback.get(key) : null),
        setItem: (key, value) => sessionFallback.set(key, value),
        removeItem: key => sessionFallback.delete(key)
    };
})();

const persistent = {
    get(key) {
        try { return localStorage.getItem(key) || ''; } catch { return ''; }
    },
    set(key, value) {
        try { localStorage.setItem(key, value); } catch { /* محظور */ }
    }
};

export async function boot() {
    // حقن مخزن جاهز (اختبارات/تضمين)
    if (window.__LAMSA_OPS_STORE__) {
        return startApp(window.__LAMSA_OPS_STORE__, window.__LAMSA_OPS_CONTEXT__ || {});
    }

    const params = new URLSearchParams(location.search);

    // نسخة سطح المكتب: جلسة تلقائية من loopback — بلا شاشة دخول.
    if (params.get('desktop') === '1') {
        try {
            const response = await fetch('/api/local/session', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
                body: '{}'
            });
            const payload = await response.json().catch(() => ({}));
            if (response.ok && payload.token) {
                const transport = createLocalTransport({
                    baseUrl: location.origin,
                    deviceKey: payload.deviceKey,
                    tenantId: payload.tenantId,
                    token: payload.token
                });
                const me = await transport.request('GET', '/api/me');
                return await startServiceApp({
                    transport,
                    tenantId: payload.tenantId,
                    deviceKey: payload.deviceKey,
                    me,
                    prefill: { email: payload.user?.email || 'desktop' }
                });
            }
        } catch (error) {
            console.warn('[ops] desktop session failed', error?.message);
        }
    }

    const prefill = {
        baseUrl: params.get('service') || persistent.get('lamsa-ops-service') || session.getItem('lamsa-ops-service') || '',
        tenantId: params.get('tenant') || persistent.get('lamsa-ops-tenant') || session.getItem('lamsa-ops-tenant') || '',
        deviceKey: params.get('deviceKey') || persistent.get('lamsa-ops-device-key') || session.getItem('lamsa-ops-device-key') || '',
        email: persistent.get('lamsa-ops-email') || session.getItem('lamsa-ops-email') || ''
    };

    // استعادة جلسة سابقة (رمز فقط — لا كلمات مرور)
    const savedToken = session.getItem('lamsa-ops-token');
    if (prefill.baseUrl && prefill.tenantId && prefill.deviceKey && savedToken) {
        try {
            const transport = createLocalTransport({
                baseUrl: prefill.baseUrl, deviceKey: prefill.deviceKey,
                tenantId: prefill.tenantId, token: savedToken
            });
            const me = await transport.request('GET', '/api/me');
            return await startServiceApp({ transport, tenantId: prefill.tenantId, deviceKey: prefill.deviceKey, me, prefill });
        } catch {
            session.removeItem('lamsa-ops-token');
        }
    }

    renderConnectScreen(prefill);
    return null;
}

function renderConnectScreen(prefill = {}, error = null) {
    const root = document.getElementById('app');
    const defaultService = prefill.baseUrl
        || (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && location.pathname.startsWith('/ops') ? location.origin : '');
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    root.innerHTML = `
    <div class="connect-wrap">
        <form class="connect-card" id="connect-form">
            <div class="brand-logo" style="margin:0 auto 14px;width:64px;height:64px;font-size:1.6rem"><i class="fa-solid fa-utensils"></i></div>
            <h1>الاتصال بخدمة المطعم</h1>
            <p class="notice">تعمل نقطة البيع على بيانات المطعم الحقيقية في خدمة داخل الشبكة (SQLite). لا بيانات تجريبية ولا تخزين في المتصفح.</p>
            ${offline ? '<div class="banner warn" style="margin-bottom:12px"><i class="fa-solid fa-wifi"></i><div>لا يوجد إنترنت، لكن التطبيق وواجهته محمّلان محلياً. خدمة المطعم قد تبقى متاحة عبر الشبكة المحلية.</div></div>' : ''}
            <label>عنوان الخدمة <input id="svc-url" dir="ltr" placeholder="https://192.168.1.20:8787" value="${esc(defaultService)}" required></label>
            <label>معرّف المطعم <input id="svc-tenant" dir="ltr" placeholder="al-sham" value="${esc(prefill.tenantId || '')}" required></label>
            <label>مفتاح الجهاز <input id="svc-key" dir="ltr" type="password" value="${esc(prefill.deviceKey || '')}" required></label>
            <label>البريد الإلكتروني <input id="svc-email" dir="ltr" type="email" value="${esc(prefill.email || '')}" required></label>
            <label>كلمة المرور <input id="svc-password" dir="ltr" type="password" required></label>
            ${error ? `<div class="banner danger" style="margin-top:12px">${esc(error)}</div>` : ''}
            <button class="btn primary" type="submit" style="width:100%;margin-top:16px">دخول</button>
            <button class="btn ghost" type="button" id="install-app" style="width:100%;margin-top:8px"><i class="fa-solid fa-download"></i> تثبيت التطبيق على هذا الجهاز</button>
            <p class="notice" style="margin-top:12px">لا تملك جهازاً مُصرّحاً؟ يزوّدك مالك المنصة بمفتاح الجهاز أثناء التركيب.</p>
        </form>
    </div>`;
    document.getElementById('install-app')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        const prompt = window.__lamsaInstallPrompt;
        if (!prompt) {
            button.disabled = true;
            button.textContent = 'من قائمة المتصفح: تثبيت / إضافة إلى الشاشة الرئيسية';
            return;
        }
        prompt.prompt();
        try { await prompt.userChoice; } catch { /* أُلغي */ }
        window.__lamsaInstallPrompt = null;
        button.textContent = 'تم طلب التثبيت';
        button.disabled = true;
    });

    document.getElementById('connect-form').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.target.querySelector('button');
        button.disabled = true;
        button.textContent = 'جارٍ الاتصال…';
        const values = {
            baseUrl: document.getElementById('svc-url').value.trim(),
            tenantId: document.getElementById('svc-tenant').value.trim(),
            deviceKey: document.getElementById('svc-key').value.trim(),
            email: document.getElementById('svc-email').value.trim(),
            password: document.getElementById('svc-password').value
        };
        try {
            if (location.protocol === 'https:' && /^http:\/\//i.test(values.baseUrl)) {
                throw new Error('صفحة HTTPS لا يمكنها الاتصال بخدمة HTTP (Mixed Content). افتح اللوحة من خدمة المطعم نفسها عبر HTTPS.');
            }
            const connection = await connectLocalService(values);
            // بيانات الاتصال تُحفظ محلياً (اعتماد جهاز) لتسهيل الفتح بعد إعادة التشغيل؛
            // الرمز نفسه يبقى في sessionStorage فقط ولا يُحفظ على القرص.
            persistent.set('lamsa-ops-service', values.baseUrl);
            persistent.set('lamsa-ops-tenant', values.tenantId);
            persistent.set('lamsa-ops-device-key', values.deviceKey);
            persistent.set('lamsa-ops-email', values.email);
            session.setItem('lamsa-ops-token', connection.token);
            await startServiceApp({
                transport: connection.transport,
                tenantId: values.tenantId,
                deviceKey: values.deviceKey,
                me: { user: connection.user, entitlements: connection.context },
                context: connection.context,
                prefill: values
            });
        } catch (err) {
            renderConnectScreen(values, err.message || String(err));
        }
    });
}

async function startServiceApp({ transport, tenantId, deviceKey, me, context = null, prefill = {} }) {
    const initial = await transport.pull({ cursor: 0 });
    const initialState = stateFromDocs(initial.changes.map(change => ({
        store: change.store, id: change.id, data: change.data
    })));

    const deviceId = `dev_${(prefill.email || 'device').replace(/[^a-z0-9]/gi, '').slice(0, 24)}`;
    let storage;
    if (globalThis.indexedDB) {
        try { storage = createIndexedDbSyncStorage({ dbName: `lamsa-sync-${tenantId}`, key: deviceId }); }
        catch { storage = createMemorySyncStorage(); }
    } else {
        storage = createMemorySyncStorage();
    }

    const engine = createSyncEngine({
        storage,
        transport,
        tenantId,
        deviceId,
        maxRetries: 8,
        onStatus: status => window.dispatchEvent(new CustomEvent('lamsa-sync-status', { detail: status }))
    });
    // نضبط مؤشر البداية على ما قرأناه حتى لا نعيد سحب كل شيء
    const snapshot = engine.snapshot();
    if (initial.cursor) {
        await storage.save({ ...snapshot, cursor: initial.cursor });
        await engine.load();
    }

    const store = createServiceStore({ engine, transport, initialState, tenantId, deviceId });
    const sessionContext = context || {
        tenantId,
        features: me?.entitlements?.features || [],
        permissions: me?.user?.permissions || [],
        writable: me?.entitlements?.writable !== false,
        license: me?.entitlements?.license || null,
        branding: {},
        user: { name: me?.user?.name, role: me?.user?.role, email: me?.user?.email }
    };
    if (!sessionContext.edition && me?.entitlements?.license?.planId === 'desktop') sessionContext.edition = 'desktop';
    store.subscribe(state => {
        if (state.tenant?.name) sessionContext.name = state.tenant.name;
    });

    const app = startApp(store, sessionContext);
    // الناقل ضروري لإدارة الأجهزة من داخل التطبيق (قائمة/إلغاء/تدوير)
    app.transport = transport;
    app.deviceKey = deviceKey;
    applyBranding(sessionContext.branding || {}, { title: sessionContext.name || initialState.tenant?.name });
    if (initialState.tenant?.name) {
        app.context.name = initialState.tenant.name;
        paintShell(app);
    }

    const sync = async () => {
        try {
            const result = await store.syncNow();
            if (store.conflicts().length) {
                app.toast(`تعارض بيانات: ${store.conflicts().length} عملية تحتاج مراجعة`, 'warn');
            }
            if (result && result.ok === false) {
                app.toast('تعذّر الوصول للخدمة — العمليات محفوظة في طابور آمن', 'warn');
            }
        } catch (err) {
            console.warn('[ops] sync', err?.message);
        }
    };
    setInterval(sync, 20000);
    window.addEventListener('online', sync);
    window.addEventListener('beforeunload', () => { store.flush().catch(() => {}); });
    return app;
}

function startApp(store, context) {
    const app = createApp(store, { context });
    window.__lamsaOps = app;
    paintShell(app);
    bindGlobal(app);
    return app;
}
