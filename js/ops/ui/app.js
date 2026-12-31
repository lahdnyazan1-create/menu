// ============================================================
//  Lamsa Ops — الهيكل الرئيسي (Shell + Router + Modals + Toasts)
// ============================================================
import { createActions, guardActions } from './actions.js';
import { createServiceStore, stateFromDocs } from '../connect/service-store.js';
import { createLocalTransport } from '../connect/local-transport.js';
import { connectLocalService, verifyServerIdentity, applyBranding, can, hasFeature } from '../connect/tenant-context.js';
import { createSyncEngine, createMemorySyncStorage } from '../../platform/sync.js';
import { createIndexedDbSyncStorage } from '../connect/local-transport.js';
import * as ops from '../domain/operations.js';
import { money, num, esc } from './components.js';
import { bindActs, downloadCsv } from './dom.js';
import { operationalAlerts } from '../domain/alerts.js';
import { periodRange, startOfDay, endOfDay, formatDate } from '../core/dates.js';
import { subscriptionState } from '../domain/subscription.js';

import dashboard from './views/dashboard.js';
import menu from './views/menu.js';
import pos from './views/pos.js';
import sales from './views/sales.js';
import tables from './views/tables.js';
import waiter from './views/waiter.js';
import kitchen from './views/kitchen.js';
import printers from './views/printers.js';
import inventory from './views/inventory.js';
import recipes from './views/recipes.js';
import accounting from './views/accounting.js';
import finance from './views/finance.js';
import reports from './views/reports.js';
import staff from './views/staff.js';
import fees from './views/fees.js';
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
    tables: { ...tables, group: 'التشغيل', icon: 'table-cells-large' },
    waiter: { ...waiter, group: 'التشغيل', icon: 'user-group' },
    kitchen: { ...kitchen, group: 'التشغيل', icon: 'kitchen-set' },
    printers: { ...printers, group: 'التشغيل', icon: 'print' },
    drivers: { ...drivers, group: 'التشغيل', icon: 'truck-fast' },
    inventory: { ...inventory, group: 'المخزون والتكلفة', icon: 'boxes-stacked' },
    recipes: { ...recipes, group: 'المخزون والتكلفة', icon: 'utensils' },
    accounting: { ...accounting, group: 'المال', icon: 'scale-balanced' },
    finance: { ...finance, group: 'المال', icon: 'building-columns' },
    reports: { ...reports, group: 'المال', icon: 'chart-pie', permission: 'reports.view' },
    staff: { ...staff, group: 'المال', icon: 'users-gear' },
    fees: { ...fees, group: 'المال', icon: 'tags' },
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
    tables: 'tableOrdering',
    waiter: 'tableOrdering',
    kitchen: 'kitchenDisplay',
    printers: 'kitchenDisplay',
    drivers: 'delivery',
    inventory: 'inventory',
    recipes: 'recipes',
    accounting: 'accounting',
    finance: 'accounting',
    reports: 'accounting',
    staff: 'accounting',
    fees: 'pos',
    loyalty: 'loyalty',
    ai: 'aiAssistant',
    branches: 'branches'
};

// فتح الوردية التلقائي مقيّد بالفرع: وردية فرع آخر لا تمنع فتح وردية الفرع الحالي.
function autoOpenShiftForBranch(app, branchId) {
    const prefs = app.state.settings?.shift || {};
    if (!prefs.autoOpen || !branchId) return;
    const hasOpenShift = (app.state.sessions || []).some(session => session.status === 'open' && session.branchId === branchId);
    if (hasOpenShift) return;
    app.actions.openShift(branchId, Number(prefs.openingFloat) || 20000);
}

export function createApp(store, session = {}) {
    const context = session.context || {};
    const app = {
        store,
        state: store.getState(),
        route: routeFromHash(),
        // مستخدم مقيّد يبدأ على فرعه الأساسي؛ owner/الإداري يبدأ على «كل الفروع».
        branchId: context.branchAccess && context.branchAccess.all === false
            ? (context.branchAccess.primary || 'all')
            : 'all',
        period: 'last30',
        viewState: {},
        modal: null,
        context,
        branchAccess: context.branchAccess || context.user?.branchAccess || null,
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
        const period = app.period === 'custom'
            ? customPeriodRange(app)
            : periodRange(app.period);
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
        updateTopbarIndicators(app);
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

    const visible = Object.entries(VIEWS).filter(([id, view]) => {
        const feature = VIEW_FEATURE[id];
        return (!view.permission || app.can(view.permission)) && (!feature || app.hasFeature(feature));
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
            <div class="brand-logo">${state.tenant?.logo ? `<img src="${esc(state.tenant.logo)}" alt="">` : '<i class="fa-solid fa-utensils"></i>'}</div>
            <div class="brand-text"><b>Lamsa Ops</b><small>${esc(state.tenant?.name || 'منصة تشغيل المطاعم')}</small></div>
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
    // القائمة تُقيّد واجهياً على الفروع المسموح بها؛ المنع الفعلي في السيرفر.
    const access = app.branchAccess;
    const branches = (state.branches || []).filter(b => !access || access.all === true || (access.ids || []).includes(b.id));
    const canSeeAll = !access || access.all === true;
    const branchOptions = [
        canSeeAll && branches.length > 1 ? '<option value="all">كل الفروع</option>' : '',
        ...branches.map(b => `<option value="${esc(b.id)}" ${app.branchId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`)
    ].join('');
    const periods = [
        ['today', 'اليوم'], ['yesterday', 'أمس'], ['last7', 'آخر 7 أيام'],
        ['last30', 'آخر 30 يوم'], ['thisWeek', 'هذا الأسبوع'], ['thisMonth', 'هذا الشهر'],
        ['lastMonth', 'الشهر الماضي'], ['thisYear', 'هذا العام'], ['custom', 'فترة مخصصة']
    ];
    const todayKey = new Date().toISOString().slice(0, 10);
    const alerts = alertsFor(app);
    const customFrom = app.customFrom || todayKey;
    const customTo = app.customTo || todayKey;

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
            ${view.needsPeriod && app.period === 'custom' ? `<span class="custom-range">
                <input type="date" data-act-change="custom-from" value="${esc(customFrom)}" aria-label="من تاريخ">
                <span class="muted">→</span>
                <input type="date" data-act-change="custom-to" value="${esc(customTo)}" aria-label="إلى تاريخ">
            </span>` : ''}
            <span class="mode-pill"><i class="fa-solid fa-circle"></i>${app.store.mode === 'cloud' ? 'سحابي' : app.store.mode === 'service' ? 'محلي متصل' : 'محلي'}</span>
            ${syncPillHtml(app)}
            <button class="icon-btn" data-act="alerts" title="مركز التنبيهات" aria-label="مركز التنبيهات" style="position:relative">
                <i class="fa-solid fa-bell"></i>
                <span id="alerts-badge" class="nav-badge" style="position:absolute;top:-5px;inset-inline-end:-5px;display:${alerts.length ? 'inline-flex' : 'none'};align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px">${alerts.length > 99 ? '99+' : alerts.length}</span>
            </button>
            <button class="icon-btn" data-act="theme" title="الوضع الليلي"><i class="fa-solid fa-${app.theme === 'dark' ? 'sun' : 'moon'}"></i></button>
            <button class="icon-btn" data-act="help" title="دليل الاستخدام"><i class="fa-solid fa-circle-question"></i></button>
            <button class="user-chip" data-act="account-menu" title="حسابي وخيارات الدخول">
                <span class="avatar" style="width:32px;height:32px;background:#b08d4f;font-size:0.8rem">${esc((app.user?.name || '؟').slice(0, 2))}</span>
                <div><b>${esc(app.user?.name || 'غير مسجّل')}</b><small>${esc(state.tenant?.name || app.context.name || '')}</small></div>
                <i class="fa-solid fa-chevron-down" style="font-size:0.6rem;color:var(--muted)"></i>
            </button>
        </div>
    </header>`;
}

function alertsFor(app) {
    const state = app.store.getState();
    return operationalAlerts(state, {
        branchId: app.branchId,
        now: new Date(),
        sync: app.syncStatus || null,
        license: state.subscription?.planId ? subscriptionState(state.subscription, new Date()) : null,
        maxItems: 12
    });
}

function syncPillHtml(app) {
    if (app.store.mode !== 'service') return '';
    const sync = app.syncStatus || {};
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const queue = Array.isArray(sync.queue) ? sync.queue.length : 0;
    let text = 'جاهز للمزامنة';
    let tone = 'ok';
    if (sync.status === 'syncing') { text = 'جارٍ المزامنة…'; tone = 'info'; }
    else if (sync.status === 'error' || sync.status === 'conflict') { text = 'مزامنة متعثرة'; tone = 'danger'; }
    else if (!online || sync.status === 'offline') { text = `غير متصل${queue ? ` • ${queue} معلّقة` : ''}`; tone = 'warn'; }
    else if (queue) { text = `${queue} بانتظار المزامنة`; tone = 'warn'; }
    else if (sync.lastSyncAt) { text = `آخر مزامنة ${formatTime(sync.lastSyncAt)}`; }
    return `<button class="mode-pill" id="sync-pill" data-act="sync-now" title="اضغط للمزامنة الآن" style="border:0;cursor:pointer;color:var(--${tone === 'ok' ? 'ok' : tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : 'info'})">
        <i class="fa-solid fa-${online ? 'cloud' : 'cloud-slash'}"></i>${esc(text)}
    </button>`;
}

function updateTopbarIndicators(app) {
    const pill = document.getElementById('sync-pill');
    if (pill && app.store.mode === 'service') {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = syncPillHtml(app);
        const next = wrapper.firstElementChild;
        if (next) pill.replaceWith(next);
    }
    const badge = document.getElementById('alerts-badge');
    if (badge) {
        const count = alertsFor(app).length;
        badge.textContent = count > 99 ? '99+' : String(count);
        badge.style.display = count ? 'inline-flex' : 'none';
    }
}

function navigateAlert(app, alert) {
    app.closeModal();
    if (alert.action === 'sync-now' && typeof app.syncNow === 'function') {
        app.syncNow();
        return;
    }
    if (alert.viewState) {
        app.viewState[alert.route] = { ...(app.viewState[alert.route] || {}), ...alert.viewState };
    }
    app.route = alert.route;
    location.hash = `#/${alert.route}`;
    paintShell(app);
}

function openAlertsModal(app) {
    const alerts = alertsFor(app);
    const severityLabel = { danger: 'حرج', warning: 'تحذير', info: 'معلومة' };
    const badgeTone = { danger: 'danger', warning: 'warn', info: 'info' };
    app.openModal({
        title: 'مركز التنبيهات',
        size: 'wide',
        body: alerts.length ? `<div class="stack">
            <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text">
                <b>${alerts.length} تنبيه تشغيلي</b><p>مصادرها نفس بيانات المخزون والذمم والورديات والمزامنة والاشتراك — لا إشعارات وهمية.</p>
            </div></div>
            ${alerts.map(alert => `<div class="insight ${alert.severity}">
                <div class="insight-icon"><i class="fa-solid fa-${alert.icon || 'bell'}"></i></div>
                <div style="flex:1">
                    <b>${esc(alert.title)}</b>
                    <p>${esc(alert.detail || '')}</p>
                    <span class="badge ${badgeTone[alert.severity] || 'default'}" style="margin-top:5px">${severityLabel[alert.severity] || ''}${alert.count ? ` • ${num(alert.count)}` : ''}</span>
                </div>
                <button class="btn sm ghost" data-act="alert-open" data-id="${esc(alert.id)}">${alert.action === 'sync-now' ? 'زامن الآن' : 'فتح'}</button>
            </div>`).join('')}
        </div>` : `<div class="empty-inline" style="padding:26px"><i class="fa-regular fa-circle-check" style="font-size:1.6rem;color:var(--ok)"></i><span>لا تنبيهات حالياً — المخزون والذمم والمزامنة والورديات بحالة جيدة.</span></div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>
                 <button class="btn primary" data-act="refresh-alerts"><i class="fa-solid fa-rotate"></i> تحديث</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'alert-open': el => {
                    const alert = alerts.find(entry => entry.id === el.dataset.id);
                    if (alert) navigateAlert(app, alert);
                },
                'refresh-alerts': () => {
                    app.closeModal();
                    openAlertsModal(app);
                }
            });
        }
    });
}

const ROLE_LABELS = {
    owner: 'مالك', manager: 'مدير', accountant: 'محاسب', cashier: 'كاشير',
    inventory: 'أمين مخزن', kitchen: 'مطبخ', driver: 'سائق', waiter: 'نادل',
    admin: 'مدير منصة', support: 'دعم'
};

function openAccountMenu(app) {
    const state = app.store.getState();
    const settings = ops.settingsOf(state);
    const branch = app.branchId === 'all'
        ? 'كل الفروع'
        : ((state.branches || []).find(b => b.id === app.branchId)?.name || '—');
    const role = ROLE_LABELS[app.user?.role] || app.user?.role || 'مستخدم';
    const permissions = Array.isArray(app.permissions) ? app.permissions.length : 0;
    const canChangePassword = Boolean(app.transport?.request);
    const isDesktop = app.context?.edition === 'desktop';
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const sync = app.syncStatus || {};
    const queue = Array.isArray(sync.queue) ? sync.queue.length : 0;
    const syncLabel = sync.status === 'syncing' ? 'جارٍ المزامنة'
        : sync.status === 'error' || sync.status === 'conflict' ? 'متعثرة — راجع السجل'
        : !online || sync.status === 'offline' ? 'غير متصل — العمل محلي'
        : queue ? `${queue} عملية معلّقة` : 'متزامنة';
    const lastSync = sync.lastSyncAt ? formatTime(sync.lastSyncAt) : (app.store.mode === 'service' ? 'لم تُكمل بعد' : 'لا مزامنة في هذا الوضع');
    const license = state.subscription?.planId ? subscriptionState(state.subscription, new Date()) : null;
    const branchSales = [...(state.sales || [])]
        .filter(sale => app.branchId === 'all' || sale.branchId === app.branchId)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const recent = branchSales.slice(0, 5);
    const period = app.ctxFor('sales').period;
    const periodSales = branchSales.filter(sale => {
        const at = new Date(sale.createdAt);
        return at >= period.from && at <= period.to;
    });

    const exportPeriod = () => {
        if (!app.can('reports.export')) return app.toast('لا تملك صلاحية تصدير التقارير', 'danger');
        const rows = [['رقم الفاتورة', 'التاريخ', 'العميل', 'الفرع', 'الإجمالي', 'المدفوع', 'المتبقي', 'الحالة']];
        for (const sale of periodSales) {
            const saleBranch = (state.branches || []).find(entry => entry.id === sale.branchId);
            rows.push([
                sale.number, sale.createdAt, sale.customerName || 'عميل نقدي',
                saleBranch?.name || sale.branchId || '', (Number(sale.total) / 100).toFixed(2),
                (Number(sale.paid) / 100).toFixed(2), (Number(sale.due) / 100).toFixed(2),
                sale.status
            ]);
        }
        if (rows.length === 1) return app.toast('لا فواتير في الفترة المحددة', 'info');
        downloadCsv(`lamsa-sales-${new Date().toISOString().slice(0, 10)}.csv`, rows);
        app.toast(`تم تصدير ${periodSales.length} فاتورة (${period.label})`, 'ok');
    };

    const modal = app.openModal({
        title: 'حسابي',
        size: 'narrow',
        body: `<div class="account-card">
            <div class="account-head">
                <span class="avatar" style="width:56px;height:56px;font-size:1.1rem;background:#b08d4f">${esc((app.user?.name || '؟').slice(0, 2))}</span>
                <div>
                    <b>${esc(app.user?.name || 'غير مسجّل')}</b>
                    <div class="small muted">${esc(role)} • ${esc(state.tenant?.name || app.context.name || '')}</div>
                    ${app.user?.email ? `<div class="small muted mono" dir="ltr">${esc(app.user.email)}</div>` : ''}
                </div>
            </div>
            <dl class="kv">
                <div><dt>الفرع الحالي</dt><dd>${esc(branch)}</dd></div>
                <div><dt>وضع التشغيل</dt><dd>${app.store.mode === 'service' ? 'محلي متصل' : app.store.mode === 'cloud' ? 'سحابي' : 'محلي'}</dd></div>
                <div><dt>الاتصال</dt><dd>${online ? 'متصل بالشبكة' : 'غير متصل — العمليات تُحفظ محلياً'}</dd></div>
                <div><dt>حالة المزامنة</dt><dd>${esc(syncLabel)}</dd></div>
                <div><dt>آخر مزامنة</dt><dd>${esc(lastSync)}</dd></div>
                ${license ? `<div><dt>الترخيص</dt><dd>${esc(license.plan?.name || '')} • ${esc(license.label || '')}</dd></div>` : ''}
                <div><dt>الصلاحيات</dt><dd>${permissions ? `${permissions} صلاحية` : 'كل الصلاحيات'}</dd></div>
                <div><dt>الجلسة</dt><dd>${app.writable === false ? 'قراءة فقط — الترخيص غير فعّال' : 'نشطة'}</dd></div>
            </dl>
            <div class="row between" style="margin:14px 0 8px">
                <b style="font-size:0.82rem">أحدث الفواتير</b>
                <span class="notice">${period.label} • ${num(periodSales.length)} فاتورة</span>
            </div>
            ${recent.length ? `<div class="stack" style="gap:6px">
                ${recent.map(sale => `<button class="btn ghost" data-act="account-open-sales" style="justify-content:space-between;width:100%;padding:7px 9px">
                    <span>${esc(sale.number)} <span class="muted small">• ${esc(sale.customerName || 'عميل نقدي')}</span></span>
                    <b class="mono">${money(sale.total, settings.currency)}</b>
                </button>`).join('')}
            </div>` : '<div class="notice">لا فواتير بعد.</div>'}
            <div class="row" style="gap:8px;margin-top:12px">
                <button class="btn sm ghost" data-act="account-alerts"><i class="fa-solid fa-bell"></i> مركز التنبيهات</button>
                <button class="btn sm ghost" data-act="account-export-sales"><i class="fa-solid fa-file-csv"></i> تصدير فواتير الفترة</button>
            </div>
            ${isDesktop ? '<div class="notice">نسخة سطح المكتب تفتح الجلسة تلقائياً على هذا الجهاز؛ استخدم قفل الجهاز أو حساب نظام التشغيل لإنهاء الجلسة.</div>' : ''}
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>
                 ${app.can('settings.view') ? '<button class="btn ghost" data-act="account-settings"><i class="fa-solid fa-gear"></i> الإعدادات</button>' : ''}
                 ${canChangePassword ? '<button class="btn ghost" data-act="account-password"><i class="fa-solid fa-key"></i> كلمة المرور</button>' : ''}
                 ${isDesktop ? '' : '<button class="btn danger" data-act="logout"><i class="fa-solid fa-right-from-bracket"></i> خروج</button>'}`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'account-settings': () => { app.closeModal(); app.route = 'settings'; location.hash = '#/settings'; paintShell(app); },
                'account-password': () => openChangePassword(app),
                'account-alerts': () => openAlertsModal(app),
                'account-export-sales': () => exportPeriod(),
                'account-open-sales': () => { app.closeModal(); app.route = 'sales'; location.hash = '#/sales'; paintShell(app); }
            });
        }
    });
    return modal;
}

function openChangePassword(app) {
    app.openModal({
        title: 'تغيير كلمة المرور',
        size: 'narrow',
        body: `<form id="passwordForm" class="stack">
            <div class="banner warn"><i class="fa-solid fa-shield-halved"></i><div class="banner-text">
                <b>كل الجلسات الأخرى ستُغلق</b><p>بعد التغيير يُمنح هذا الجهاز جلسة جديدة، وتحتاج بقية الأجهزة لتسجيل الدخول من جديد.</p>
            </div></div>
            <label class="field"><span class="field-label">كلمة المرور الحالية</span><input name="current" type="password" autocomplete="current-password" required></label>
            <label class="field"><span class="field-label">كلمة المرور الجديدة</span><input name="next" type="password" autocomplete="new-password" minlength="8" required></label>
            <label class="field"><span class="field-label">تأكيد كلمة المرور</span><input name="confirm" type="password" autocomplete="new-password" minlength="8" required></label>
            <div class="notice" id="passwordNote">8 أحرف على الأقل.</div>
        </form>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-password"><i class="fa-solid fa-key"></i> تغيير كلمة المرور</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'save-password': async () => {
                    const form = modalRoot.querySelector('#passwordForm');
                    const data = Object.fromEntries(new FormData(form).entries());
                    const note = modalRoot.querySelector('#passwordNote');
                    if (String(data.next || '').length < 8) {
                        note.textContent = 'كلمة المرور الجديدة قصيرة (8 أحرف على الأقل).';
                        note.className = 'notice text-danger';
                        return;
                    }
                    if (data.next !== data.confirm) {
                        note.textContent = 'كلمتا المرور غير متطابقتين.';
                        note.className = 'notice text-danger';
                        return;
                    }
                    try {
                        const result = await app.transport.request('POST', '/api/auth/password', {
                            currentPassword: data.current,
                            newPassword: data.next
                        });
                        if (result?.token) {
                            app.transport.setToken?.(result.token);
                            session.setItem('lamsa-ops-token', result.token);
                        }
                        app.closeModal();
                        app.toast('تم تغيير كلمة المرور وإبقاء هذا الجهاز متصلاً', 'ok');
                    } catch (err) {
                        note.textContent = err?.message || 'تعذر تغيير كلمة المرور';
                        note.className = 'notice text-danger';
                    }
                }
            });
        }
    });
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
    const previous = document.getElementById('modal-root');
    if (!app.modal) return;
    // كل نافذة تحصل على عنصر جذر جديد: bindActs يربط مستمعات على الجذر نفسه،
    // وإعادة استخدامه كانت تُبقي مستمعات النوافذ السابقة وتنفّذها على النافذة
    // الجديدة (نقر «تأكيد» في الدفع كان يستدعي تأكيد نافذة التعليق السابقة).
    const root = document.createElement('div');
    root.id = 'modal-root';
    if (previous) previous.replaceWith(root);
    else document.body.appendChild(root);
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
    document.addEventListener('keydown', (event) => {
        if (app.route !== 'pos' || app.modal) return;
        const target = event.target;
        if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
        if (event.key === 'F2') {
            event.preventDefault();
            document.querySelector('.pos-tools input[type="search"]')?.focus();
        } else if (event.key === 'F4') {
            event.preventDefault();
            const pay = document.querySelector('[data-act="pay"]:not([disabled])');
            if (pay) pay.click();
        }
    });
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
        } else if (act === 'account-menu') {
            event.preventDefault();
            openAccountMenu(app);
        } else if (act === 'alerts') {
            event.preventDefault();
            openAlertsModal(app);
        } else if (act === 'sync-now') {
            event.preventDefault();
            if (typeof app.syncNow !== 'function') return app.toast('المزامنة غير متاحة في هذا الوضع', 'info');
            app.toast('جارٍ المزامنة…', 'info');
            app.syncNow();
        } else if (act === 'logout') {
            event.preventDefault();
            session.removeItem('lamsa-ops-token');
            session.removeItem('lamsa-ops-email');
            location.hash = '';
            location.reload();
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
            const access = app.branchAccess;
            const allowed = !access || access.all === true || el.value === 'all' && access.all === true || (access.ids || []).includes(el.value);
            if (!allowed) return; // لا يُعتمد على الواجهة؛ السيرفر يرفض أيضاً
            app.branchId = el.value;
            app.rerender();
            paintSidebarRefresh(app);
            if (app.branchId !== 'all') autoOpenShiftForBranch(app, app.branchId);
        } else if (act === 'period') {
            app.period = el.value;
            app.rerender();
        } else if (act === 'custom-from' || act === 'custom-to') {
            const value = String(el.value || '').slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
            if (act === 'custom-from') app.customFrom = value;
            else app.customTo = value;
            app.period = 'custom';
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
        caFingerprint: persistent.get('lamsa-ops-ca-fingerprint') || '',
        caKey: persistent.get('lamsa-ops-ca-key') || '',
        email: persistent.get('lamsa-ops-email') || session.getItem('lamsa-ops-email') || ''
    };

    // استعادة جلسة سابقة (رمز فقط — لا كلمات مرور)
    const savedToken = session.getItem('lamsa-ops-token');
    if (prefill.baseUrl && prefill.tenantId && prefill.deviceKey && savedToken) {
        try {
            const loopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|$)/i.test(prefill.baseUrl);
            if (!loopback) {
                await verifyServerIdentity({
                    baseUrl: prefill.baseUrl,
                    expectedFingerprint: prefill.caFingerprint,
                    expectedKey: prefill.caKey
                });
            }
            const transport = createLocalTransport({
                baseUrl: prefill.baseUrl, deviceKey: prefill.deviceKey,
                tenantId: prefill.tenantId, token: savedToken
            });
            const me = await transport.request('GET', '/api/me');
            return await startServiceApp({ transport, tenantId: prefill.tenantId, deviceKey: prefill.deviceKey, me, prefill });
        } catch (error) {
            session.removeItem('lamsa-ops-token');
            renderConnectScreen(prefill, error?.message || String(error));
            return null;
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
            <p class="notice">${prefill.caFingerprint ? 'هذا الجهاز مقرون ويتم التحقق من هوية الخادم قبل إرسال كلمة المرور.' : 'هذا الجهاز غير مقرون بأمان. استخدم QR من Tray ← إقران جهاز جديد قبل إدخال كلمة المرور.'}</p>
            ${offline ? '<div class="banner warn" style="margin-bottom:12px"><i class="fa-solid fa-wifi"></i><div>لا يوجد إنترنت، لكن التطبيق وواجهته محمّلان محلياً. خدمة المطعم قد تبقى متاحة عبر الشبكة المحلية.</div></div>' : ''}
            <label>عنوان الخدمة <input id="svc-url" dir="ltr" placeholder="https://192.168.1.20:8787" value="${esc(defaultService)}" required></label>
            <label>معرّف المطعم <input id="svc-tenant" dir="ltr" placeholder="al-sham" value="${esc(prefill.tenantId || '')}" required></label>
            <label>مفتاح الجهاز <input id="svc-key" dir="ltr" type="password" value="${esc(prefill.deviceKey || '')}" required></label>
            <label>البريد الإلكتروني <input id="svc-email" dir="ltr" type="email" value="${esc(prefill.email || '')}" required></label>
            <label>كلمة المرور <input id="svc-password" dir="ltr" type="password" required></label>
            ${error ? `<div class="banner danger" style="margin-top:12px">${esc(error)}</div>` : ''}
            <button class="btn primary" type="submit" style="width:100%;margin-top:16px">دخول</button>
            <button class="btn ghost" type="button" id="install-app" style="width:100%;margin-top:8px"><i class="fa-solid fa-download"></i> تثبيت التطبيق على هذا الجهاز</button>
            ${prefill.caFingerprint || prefill.caKey ? '<button class="btn ghost" type="button" id="reset-pairing" style="width:100%;margin-top:8px"><i class="fa-solid fa-rotate"></i> مسح الثقة وإعادة الإقران</button>' : ''}
            <p class="notice" style="margin-top:12px">لا تملك جهازاً مُصرّحاً؟ استخدم QR من Tray ← إقران جهاز جديد. لا تُدخل كلمة المرور قبل نجاح التحقق.</p>
        </form>
    </div>`;
    document.getElementById('reset-pairing')?.addEventListener('click', () => {
        // لا نمس بيانات المطعم؛ نمسح اعتماد الجهاز فقط لأن الخادم قد يكون
        // جدّد CA. يجب مسح QR جديد من الخادم بدلاً من الثقة تلقائياً.
        for (const key of ['lamsa-ops-service', 'lamsa-ops-tenant', 'lamsa-ops-device-key', 'lamsa-ops-email', 'lamsa-ops-ca-fingerprint', 'lamsa-ops-ca-key']) {
            try { persistent.set(key, ''); } catch { /* ignore */ }
        }
        try {
            session.removeItem('lamsa-ops-token');
            session.removeItem('lamsa-ops-email');
        } catch { /* ignore */ }
        location.reload();
    });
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
            caFingerprint: prefill.caFingerprint || '',
            caKey: prefill.caKey || '',
            email: document.getElementById('svc-email').value.trim(),
            password: document.getElementById('svc-password').value
        };
        try {
            if (location.protocol === 'https:' && /^http:\/\//i.test(values.baseUrl)) {
                throw new Error('صفحة HTTPS لا يمكنها الاتصال بخدمة HTTP (Mixed Content). افتح اللوحة من خدمة المطعم نفسها عبر HTTPS.');
            }
            const connection = await connectLocalService({
                baseUrl: values.baseUrl, tenantId: values.tenantId, deviceKey: values.deviceKey,
                email: values.email, password: values.password,
                expectedFingerprint: values.caFingerprint,
                expectedKey: values.caKey
            });
            // بيانات الاتصال تُحفظ محلياً (اعتماد جهاز) لتسهيل الفتح بعد إعادة التشغيل؛
            // الرمز نفسه يبقى في sessionStorage فقط ولا يُحفظ على القرص.
            persistent.set('lamsa-ops-service', values.baseUrl);
            persistent.set('lamsa-ops-tenant', values.tenantId);
            persistent.set('lamsa-ops-device-key', values.deviceKey);
            persistent.set('lamsa-ops-email', values.email);
            if (values.caFingerprint) persistent.set('lamsa-ops-ca-fingerprint', values.caFingerprint);
            if (values.caKey) persistent.set('lamsa-ops-ca-key', values.caKey);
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
        branchAccess: me?.user?.branchAccess || null,
        user: {
            name: me?.user?.name, role: me?.user?.role, email: me?.user?.email,
            branchAccess: me?.user?.branchAccess || null
        }
    };
    if (!sessionContext.edition && me?.entitlements?.license?.planId === 'desktop') sessionContext.edition = 'desktop';
    store.subscribe(state => {
        if (state.tenant?.name) sessionContext.name = state.tenant.name;
    });

    const app = startApp(store, sessionContext);
    // الناقل ضروري لإدارة الأجهزة من داخل التطبيق (قائمة/إلغاء/تدوير)
    app.transport = transport;
    app.syncEngine = engine;
    app.syncStatus = engine.snapshot();
    window.addEventListener('lamsa-sync-status', event => {
        app.syncStatus = event.detail || app.syncStatus;
        updateTopbarIndicators(app);
    });
    window.addEventListener('offline', () => updateTopbarIndicators(app));
    const initialBranchId = app.branchId !== 'all'
        ? app.branchId
        : ((initialState.branches || [])[0]?.id || null);
    autoOpenShiftForBranch(app, initialBranchId);
    app.deviceKey = deviceKey;
    applyBranding(sessionContext.branding || {}, { title: sessionContext.name || initialState.tenant?.name });
    if (initialState.tenant?.name) app.context.name = initialState.tenant.name;
    paintShell(app);

    const sync = async () => {
        try {
            const result = await store.syncNow();
            app.syncStatus = engine.snapshot();
            updateTopbarIndicators(app);
            if (store.conflicts().length) {
                app.toast(`تعارض بيانات: ${store.conflicts().length} عملية تحتاج مراجعة`, 'warn');
            }
            if (result && result.ok === false) {
                app.toast('تعذّر الوصول للخدمة — العمليات محفوظة في طابور آمن', 'warn');
            } else if (result && result.pushed > 0) {
                app.toast(`تمت مزامنة ${result.pushed} عملية`, 'ok');
            }
        } catch (err) {
            console.warn('[ops] sync', err?.message);
            app.toast('تعذّرت المزامنة — العمليات محفوظة محلياً', 'warn');
        }
    };
    app.syncNow = () => sync();
    setInterval(sync, 20000);
    window.addEventListener('online', () => { updateTopbarIndicators(app); sync(); });
    window.addEventListener('beforeunload', () => { store.flush().catch(() => {}); });
    return app;
}

function startApp(store, context) {
    const app = createApp(store, { context });
    window.__lamsaOps = app;
    paintShell(app);
    bindGlobal(app);
    startIdleGuard(app);
    return app;
}

function customPeriodRange(app) {
    const from = startOfDay(app.customFrom || new Date());
    const to = endOfDay(app.customTo || app.customFrom || new Date());
    if (!from || !to || from > to) {
        const fallback = periodRange('today');
        return { ...fallback, invalid: true };
    }
    return { from, to, label: `${formatDate(from)} — ${formatDate(to)}` };
}

function startIdleGuard(app) {
    if (typeof document === 'undefined' || app.store.mode !== 'service') return;
    if (app.context?.edition === 'desktop') return;
    const idleMs = Math.max(5, Number(app.context?.idleTimeoutMinutes) || 30) * 60 * 1000;
    let timer = null;
    let warning = null;
    const signOut = () => {
        session.removeItem('lamsa-ops-token');
        session.removeItem('lamsa-ops-email');
        location.hash = '';
        location.reload();
    };
    const unref = handle => { try { handle?.unref?.(); } catch { /* المتصفح بلا unref */ } return handle; };
    const arm = () => {
        clearTimeout(timer);
        clearTimeout(warning);
        if (app.modal) return;
        warning = unref(setTimeout(() => app.toast('ستُغلق الجلسة تلقائياً بعد دقيقتين بسبب عدم النشاط', 'warn'), Math.max(0, idleMs - 120000)));
        timer = unref(setTimeout(signOut, idleMs));
    };
    ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach(event => {
        document.addEventListener(event, arm, { passive: true });
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') arm();
    });
    arm();
}
