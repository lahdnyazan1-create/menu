// ============================================================
//  Lamsa Ops — الهيكل الرئيسي (Shell + Router + Modals + Toasts)
// ============================================================
import { createLocalStore } from '../data/local-store.js';
import { createActions } from './actions.js';
import * as ops from '../domain/operations.js';
import { money, num, esc } from './components.js';
import { periodRange } from '../core/dates.js';
import { subscriptionState } from '../domain/subscription.js';

import dashboard from './views/dashboard.js';
import pos from './views/pos.js';
import sales from './views/sales.js';
import inventory from './views/inventory.js';
import recipes from './views/recipes.js';
import accounting from './views/accounting.js';
import drivers from './views/drivers.js';
import loyalty from './views/loyalty.js';
import branches from './views/branches.js';
import payments from './views/payments.js';
import ai from './views/ai.js';
import settings from './views/settings.js';

export const VIEWS = {
    dashboard: { ...dashboard, group: 'التشغيل', icon: 'gauge-high' },
    pos: { ...pos, group: 'التشغيل', icon: 'cash-register' },
    sales: { ...sales, group: 'التشغيل', icon: 'receipt' },
    drivers: { ...drivers, group: 'التشغيل', icon: 'truck-fast' },
    inventory: { ...inventory, group: 'المخزون والتكلفة', icon: 'boxes-stacked' },
    recipes: { ...recipes, group: 'المخزون والتكلفة', icon: 'utensils' },
    accounting: { ...accounting, group: 'المال', icon: 'scale-balanced' },
    payments: { ...payments, group: 'المال', icon: 'credit-card' },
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

export function createApp(store) {
    const app = {
        store,
        state: store.getState(),
        route: routeFromHash(),
        branchId: 'all',
        period: 'last30',
        viewState: {},
        modal: null,
        user: { name: 'مدير التشغيل', role: 'owner', email: 'owner@lamsa.app' },
        theme: localStorage.getItem('lamsa-ops-theme') || 'light'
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

    app.actions = createActions(app);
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

    const groups = GROUPS.map(group => {
        const items = Object.entries(VIEWS).filter(([, v]) => v.group === group);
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
            <span class="mode-pill"><i class="fa-solid fa-circle"></i>${app.store.mode === 'cloud' ? 'سحابي' : 'بيانات تجريبية'}</span>
            <button class="icon-btn" data-act="theme" title="الوضع الليلي"><i class="fa-solid fa-${app.theme === 'dark' ? 'sun' : 'moon'}"></i></button>
            <button class="icon-btn" data-act="help" title="دليل الاستخدام"><i class="fa-solid fa-circle-question"></i></button>
            <div class="user-chip">
                <span class="avatar" style="width:32px;height:32px;background:#b08d4f;font-size:0.8rem">${esc((app.user.name || 'م').slice(0, 2))}</span>
                <div><b>${esc(app.user.name)}</b><small>${esc(state.tenant?.name || '')}</small></div>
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

export async function boot() {
    const store = createLocalStore();
    const app = createApp(store);
    window.__lamsaOps = app;
    paintShell(app);
    bindGlobal(app);
    return app;
}
