// ============================================================
//  Lamsa — لوحة مالك المنصة (Super Admin Console)
//  ------------------------------------------------------------
//  * لا تسجيل ذاتي: الدخول لحساب موجود بصلاحية platformAdmin فقط.
//  * كل قراءة/كتابة عبر Cloud Functions (تحقق سيرفر كامل).
//  * لا بيانات وهمية: الحالة الفارغة تعرض خطوات التجهيز الحقيقية.
// ============================================================

import { SYSTEM_GROUPS, SYSTEMS, STORAGE_MODES, SYSTEM_IDS } from '../catalog.js';
import { DEFAULT_PLANS } from '../plans.js';
import { licenseState } from '../licensing.js';
import { PLATFORM_VERSION } from '../api.js';
import { SAAS_ROUTES, renderSaasPage } from './saas-pages.js';

const state = {
    user: null,
    claims: null,
    route: 'overview',
    overview: null,
    tenants: [],
    plans: [],
    audit: [],
    loading: false,
    selected: null,
    tab: 'license',
    errors: {},
    saas: null,
    invoices: [],
    templates: [],
    addons: [],
    notifications: [],
    releases: [],
    pageTenant: {},
    branchesByTenant: {},
    membersByTenant: {},
    devicesByTenant: {},
    onboardingByTenant: {},
    menuByTenant: {}
};

const $ = selector => document.querySelector(selector);
const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else node.setAttribute(key, value === true ? '' : value);
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
        if (child === null || child === undefined || child === false) continue;
        node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
    return node;
};

function toast(message, type = 'ok') {
    const root = $('#toast-root');
    const node = el('div', { class: `toast ${type}`, text: message });
    root.appendChild(node);
    setTimeout(() => node.remove(), 4200);
}

function dateInput(value) {
    if (!value) return '';
    try { return new Date(value).toISOString().slice(0, 10); } catch { return ''; }
}
function fromDateInput(value, endOfDay = false) {
    if (!value) return null;
    const date = new Date(`${value}T${endOfDay ? '23:59:59' : '00:00:00'}Z`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function fmtDate(value) {
    if (!value) return '—';
    try { return new Date(value).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
}

// ---------------- Firebase ----------------
let sdk = null;
let callables = null;

async function init() {
    bindShell();
    // نقطة حقن للاختبار/المعاينة: تمرير SDK وهمي بدل تحميل Firebase
    const injected = globalThis.__LAMSA_PLATFORM_SDK;
    if (injected) {
        sdk = injected;
        callables = name => injected.callable(name);
        await injected.onAuthStateChanged(async user => {
            if (!user) {
                $('#app-view').hidden = true;
                $('#login-view').hidden = false;
                $('#boot').hidden = true;
                return;
            }
            const token = await user.getIdTokenResult(true);
            const claims = token.claims || {};
            if (claims.platformAdmin !== true) {
                showLoginError('هذا الحساب ليس مسؤول منصة.');
                return;
            }
            state.user = user;
            state.claims = claims;
            $('#login-view').hidden = true;
            $('#app-view').hidden = false;
            $('#who').textContent = `${user.email} • ${claims.platformRole || 'platform_admin'}`;
            await loadAll();
            render();
        });
        return;
    }
    try {
        const [{ initializeApp }, authMod, functionsMod, { firebaseConfig }] = await Promise.all([
            import('https://www.gstatic.com/firebasejs/10.0.0/firebase-app.js'),
            import('https://www.gstatic.com/firebasejs/10.0.0/firebase-auth.js'),
            import('https://www.gstatic.com/firebasejs/10.0.0/firebase-functions.js'),
            import('../../firebase-config.js')
        ]);
        const app = initializeApp(firebaseConfig);
        const auth = authMod.getAuth(app);
        const functions = functionsMod.getFunctions(app, 'europe-west1');
        sdk = { auth, authMod, functionsMod, functions };
        callables = name => functionsMod.httpsCallable(functions, name);
        authMod.onAuthStateChanged(auth, handleAuthChange);
    } catch (err) {
        showLoginError(`تعذّر تحميل Firebase: ${err?.message || err}`);
        $('#boot').hidden = true;
        $('#login-view').hidden = false;
    }
}

async function handleAuthChange(user) {
    if (!user) {
        state.user = null;
        state.claims = null;
        $('#app-view').hidden = true;
        $('#login-view').hidden = false;
        $('#boot').hidden = true;
        return;
    }
    const token = await user.getIdTokenResult(true);
    const claims = token.claims || {};
    if (claims.platformAdmin !== true) {
        await sdk.authMod.signOut(sdk.auth);
        showLoginError('هذا الحساب ليس مسؤول منصة. تُمنح الصلاحية من أداة الإدارة الموثوقة فقط.');
        return;
    }
    state.user = user;
    state.claims = claims;
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    $('#who').textContent = `${user.email} • ${claims.platformRole || 'platform_admin'}`;
    await loadAll();
    render();
}

function showLoginError(message) {
    const box = $('#login-err');
    if (box) {
        box.textContent = message;
        box.hidden = false;
    }
    const boot = $('#boot');
    if (boot) boot.hidden = true;
    const login = $('#login-view');
    if (login) login.hidden = false;
    const app = $('#app-view');
    if (app) app.hidden = true;
}

function bindShell() {
    $('#login-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        $('#login-err').hidden = true;
        const button = $('#login-btn');
        button.disabled = true;
        button.textContent = 'جارٍ الدخول…';
        try {
            await sdk.authMod.signInWithEmailAndPassword(sdk.auth, $('#email').value.trim(), $('#password').value);
        } catch (err) {
            const map = {
                'auth/invalid-credential': 'بيانات دخول غير صحيحة.',
                'auth/user-not-found': 'لا يوجد حساب بهذا البريد.',
                'auth/wrong-password': 'كلمة المرور غير صحيحة.',
                'auth/too-many-requests': 'محاولات كثيرة — أعد المحاولة لاحقاً.',
                'auth/network-request-failed': 'تعذّر الاتصال بالشبكة.'
            };
            showLoginError(map[err.code] || err.message || 'فشل تسجيل الدخول');
        } finally {
            button.disabled = false;
            button.textContent = 'دخول';
        }
    });
    $('#logout')?.addEventListener('click', () => sdk?.authMod.signOut(sdk.auth));
    $('#nav')?.addEventListener('click', event => {
        const button = event.target.closest('button[data-route]');
        if (!button) return;
        state.route = button.dataset.route;
        location.hash = `#/${state.route}`;
        render();
    });
    window.addEventListener('hashchange', () => {
        const route = location.hash.replace(/^#\/?/, '') || 'overview';
        if (['overview', 'tenants', 'plans', 'audit', ...SAAS_ROUTES].includes(route)) {
            state.route = route;
            render();
        }
    });
    $('#modal-root').addEventListener('click', event => {
        if (event.target.id === 'modal-root' || event.target.closest('[data-close]')) closeModal();
    });
}

// ---------------- API ----------------
async function call(name, payload = {}) {
    const result = await callables(name)(payload);
    return result?.data || {};
}

async function loadAll() {
    state.loading = true;
    const results = await Promise.allSettled([
        call('platformOverview'),
        call('platformListTenants'),
        call('platformListPlans'),
        call('platformSaasOverview'),
        call('platformListInvoices', { limit: 300 }),
        call('platformListTemplates'),
        call('platformListAddons'),
        call('platformListNotifications', { limit: 100 }),
        call('platformListReleases', { limit: 50 })
    ]);
    if (results[0].status === 'fulfilled') state.overview = results[0].value.overview;
    else toast(results[0].reason?.message || 'تعذّر تحميل الملخص', 'err');

    if (results[1].status === 'fulfilled') state.tenants = results[1].value.tenants || [];
    else toast(results[1].reason?.message || 'تعذّر تحميل المطاعم', 'err');

    if (results[2].status === 'fulfilled') {
        state.plans = results[2].value.plans || [];
    } else {
        state.plans = Object.values(DEFAULT_PLANS);
    }
    if (results[3].status === 'fulfilled') state.saas = results[3].value.overview || null;
    if (results[4].status === 'fulfilled') state.invoices = results[4].value.invoices || [];
    if (results[5].status === 'fulfilled') state.templates = results[5].value.templates || [];
    if (results[6].status === 'fulfilled') state.addons = results[6].value.addons || [];
    if (results[7].status === 'fulfilled') state.notifications = results[7].value.notifications || [];
    if (results[8].status === 'fulfilled') state.releases = results[8].value.releases || [];
    try { state.audit = (await call('platformListAudit', { limit: 100 })).entries || []; }
    catch { state.audit = []; }
    state.loading = false;
}

// ---------------- Render ----------------
function render() {
    const nav = $('#nav');
    for (const button of nav.querySelectorAll('button[data-route]')) {
        button.classList.toggle('active', button.dataset.route === state.route);
    }
    const main = $('#main');
    main.replaceChildren();
    if (state.loading) {
        main.appendChild(el('div', { class: 'empty', text: 'جارٍ التحميل…' }));
        return;
    }
    if (state.route === 'overview') renderOverview(main);
    else if (state.route === 'tenants') renderTenants(main);
    else if (state.route === 'plans') renderPlans(main);
    else if (SAAS_ROUTES.includes(state.route)) {
        renderSaasPage(main, state.route, {
            state, call, toast, render, loadAll, openModal, closeModal
        });
    } else renderAudit(main);
}

function pageHead(title, subtitle, actions = []) {
    return el('header', { class: 'page-head' }, [
        el('div', {}, [el('h2', { text: title }), el('p', { text: subtitle })]),
        el('div', { class: 'toolbar' }, actions)
    ]);
}

function kpi(label, value, tone = '') {
    return el('div', { class: `card kpi ${tone}` }, [
        el('div', { class: 'label', text: label }),
        el('div', { class: 'value', text: String(value) })
    ]);
}

function tenantStatus(tenant) {
    if (tenant.status === 'suspended') return { label: 'موقوف', tone: 'danger' };
    const license = licenseState(tenant);
    if (!license.active) return { label: license.label || 'منتهي', tone: 'danger' };
    if (license.state === 'grace') return { label: 'فترة سماح', tone: 'warn' };
    if (license.daysLeft !== null && license.daysLeft <= 14) return { label: `ينتهي بعد ${license.daysLeft} يوم`, tone: 'warn' };
    return { label: 'نشط', tone: 'ok' };
}

function renderOverview(main) {
    main.appendChild(pageHead('نظرة عامة', 'حالة المنصة والتراخيص القريبة من الانتهاء', [
        el('button', { class: 'btn gold', onclick: openPushUpdate }, [el('i', { class: 'fa-solid fa-cloud-arrow-up' }), ' نشر إصدار']),
        el('button', { class: 'btn', onclick: () => loadAll().then(render) }, 'تحديث')
    ]));
    const totals = state.overview?.totals || { tenants: 0, active: 0, expiringSoon: 0, expired: 0, suspended: 0 };
    main.appendChild(el('div', { class: 'cards' }, [
        kpi('إجمالي المطاعم', totals.tenants),
        kpi('نشطة', totals.active, 'ok'),
        kpi('تنتهي خلال 14 يوماً', totals.expiringSoon, 'warn'),
        kpi('منتهية', totals.expired, 'danger'),
        kpi('موقوفة', totals.suspended, 'danger')
    ]));

    const saas = state.saas?.totals || null;
    if (saas) {
        main.appendChild(el('div', { class: 'cards', style: 'margin-top:14px' }, [
            kpi('فروع', saas.branches || 0),
            kpi('مستخدمون', saas.users || 0),
            kpi('اشتراكات نشطة', saas.activeSubscriptions || 0, 'ok'),
            kpi('إيراد شهري متكرر', `${((saas.mrrMinor || 0) / 100).toLocaleString('ar-EG')} ₪`),
            kpi('مستحقات', `${((saas.outstandingMinor || 0) / 100).toLocaleString('ar-EG')} ₪`, (saas.outstandingMinor || 0) > 0 ? 'warn' : ''),
            kpi('إشعارات غير مقروءة', saas.unreadNotifications || 0, (saas.unreadNotifications || 0) > 0 ? 'warn' : '')
        ]));
    }
    if (state.saas?.alerts?.length) {
        const alertsPanel = el('section', { class: 'panel' }, [el('h3', { text: 'مركز التنبيهات' }), el('div', { class: 'sub', text: `${state.saas.alerts.length} تنبيه يحتاج مراجعة` })]);
        alertsPanel.appendChild(el('div', { class: 'feature-list' }, state.saas.alerts.slice(0, 6).map(alert => el('div', { class: `feature-item alert ${alert.severity}` }, [
            el('i', { class: `fa-solid ${alert.severity === 'critical' ? 'fa-circle-exclamation' : alert.severity === 'warning' ? 'fa-triangle-exclamation' : 'fa-circle-info'}` }),
            el('div', {}, [el('strong', { text: alert.title }), el('div', { class: 'muted', text: alert.message })]),
            el('span', { class: 'mono muted', text: alert.tenantId || '—' })
        ]))));
        alertsPanel.appendChild(el('div', { class: 'toolbar' }, el('button', { class: 'btn small', onclick: () => { state.route = 'notifications'; location.hash = '#/notifications'; render(); } }, 'فتح مركز الإشعارات')));
        main.appendChild(alertsPanel);
    }

    const modes = state.overview?.storageModes || {};
    main.appendChild(el('div', { class: 'cards', style: 'margin-top:14px' }, [
        kpi('تخزين محلي فقط', modes.local || 0),
        kpi('محلي + سحابة', modes.hybrid || 0),
        kpi('سحابي', modes.cloud || 0)
    ]));

    const panel = el('section', { class: 'panel' }, [
        el('h3', { text: 'أحدث عمليات المنصة' }),
        el('div', { class: 'sub', text: 'كل تغيير على ترخيص أو ميزة أو مطعم يُسجّل هنا' })
    ]);
    if (!state.audit.length) {
        panel.appendChild(el('div', { class: 'empty' }, [el('i', { class: 'fa-solid fa-clipboard-list' }), 'لا يوجد سجل بعد']));
    } else {
        const table = el('table', {}, [
            el('thead', {}, el('tr', {}, ['الوقت', 'العملية', 'المطعم', 'بواسطة', 'التفاصيل'].map(h => el('th', { text: h })))),
            el('tbody', {}, state.audit.slice(0, 8).map(entry => el('tr', {}, [
                el('td', { class: 'muted', text: new Date(entry.at).toLocaleString('ar-EG') }),
                el('td', {}, el('span', { class: 'badge info', text: entry.action })),
                el('td', { class: 'mono', text: entry.tenantId || '—' }),
                el('td', { class: 'muted', text: entry.actor || '—' }),
                el('td', { text: entry.detail || '' })
            ])))
        ]);
        panel.appendChild(table);
    }
    main.appendChild(panel);

    main.appendChild(el('section', { class: 'panel' }, [
        el('h3', { text: 'إصدار المنصة' }),
        el('div', { class: 'sub', text: `الإصدار ${PLATFORM_VERSION} — التحديثات تُنشر مركزياً لجميع المطاعم مع الحفاظ على بياناتها` }),
        el('div', { class: 'hint', text: 'تحديث الواجهة لا يمسّ قواعد البيانات. ترقية المخطط تُنفّذ بترحيل مسبق ونسخة احتياطية.' })
    ]));
}

function renderTenants(main) {
    main.appendChild(pageHead('المطاعم', 'تجهيز المطاعم وتراخيصها وميزاتها ووضع تخزينها', [
        el('button', { class: 'btn gold', onclick: openCreateTenant }, [el('i', { class: 'fa-solid fa-plus' }), ' مطعم جديد']),
        el('button', { class: 'btn', onclick: () => loadAll().then(render) }, 'تحديث')
    ]));

    if (!state.tenants.length) {
        main.appendChild(el('section', { class: 'panel empty' }, [
            el('i', { class: 'fa-solid fa-store' }),
            el('div', { text: 'لا يوجد مطاعم بعد. أنشئ أول مطعم لبدء التجهيز — لا تُضاف بيانات تجريبية تلقائياً.' })
        ]));
        return;
    }

    const panel = el('section', { class: 'panel' });
    const table = el('table', {}, [
        el('thead', {}, el('tr', {}, ['المطعم', 'الباقة', 'الترخيص', 'التخزين', 'الحالة', ''].map(h => el('th', { text: h })))),
        el('tbody', {}, state.tenants.map(tenant => {
            const status = tenantStatus(tenant);
            return el('tr', {}, [
                el('td', {}, [
                    el('strong', { text: tenant.name || tenant.id }),
                    el('div', { class: 'mono muted', text: tenant.id })
                ]),
                el('td', {}, el('span', { class: 'badge', text: state.plans.find(p => p.id === tenant.planId)?.name || tenant.planId || '—' })),
                el('td', { class: 'muted', text: tenant.license?.endsAt ? `حتى ${fmtDate(tenant.license.endsAt)}` : '—' }),
                el('td', {}, el('span', { class: 'badge info', text: STORAGE_MODES[tenant.storage?.mode]?.label || 'سحابي' })),
                el('td', {}, el('span', { class: `badge ${status.tone}`, text: status.label })),
                el('td', {}, el('button', { class: 'btn small', onclick: () => openTenant(tenant) }, 'إدارة'))
            ]);
        }))
    ]);
    panel.appendChild(table);
    main.appendChild(panel);
}

function renderPlans(main) {
    main.appendChild(pageHead('الباقات', 'قوالب الميزات والحدود. التعديل هنا يغيّر ما يحصل عليه المطعم عند التجهيز'));
    if (!state.plans.length) {
        main.appendChild(el('div', { class: 'panel empty', text: 'لا باقات محفوظة. تُستخدم الباقات الافتراضية في الكود.' }));
        return;
    }
    const cards = el('div', { class: 'cards' });
    for (const plan of state.plans) {
        const card = el('div', { class: 'card' }, [
            el('div', { class: 'feature-item' }, [
                el('strong', { text: plan.name || plan.id }),
                el('span', { class: 'muted mono', text: plan.id })
            ]),
            el('div', { class: 'value', style: 'font-size:1.1rem;font-weight:900;margin:8px 0', text: plan.priceMonthly ? `${(plan.priceMonthly / 100).toFixed(0)} / شهر` : 'سعر مخصص' }),
            el('div', { class: 'hint', text: `${(plan.features || []).length} ميزة • ${plan.limits?.users ?? '∞'} مستخدم • ${plan.limits?.branches ?? '∞'} فرع` }),
            el('div', { class: 'toolbar', style: 'margin-top:12px' }, [
                el('button', { class: 'btn small', onclick: () => openPlanEditor(plan) }, 'تعديل القالب')
            ])
        ]);
        cards.appendChild(card);
    }
    main.appendChild(cards);
}

function renderAudit(main) {
    main.appendChild(pageHead('سجل التدقيق', 'عمليات المنصة: تراخيص، ميزات، حالات، إعدادات', [
        el('button', { class: 'btn', onclick: async () => {
            try { state.audit = (await call('platformListAudit', { limit: 300 })).entries || []; render(); }
            catch (err) { toast(err.message, 'err'); }
        } }, 'تحديث')
    ]));
    if (!state.audit.length) {
        main.appendChild(el('div', { class: 'panel empty', text: 'لا توجد عمليات مسجلة بعد.' }));
        return;
    }
    const panel = el('section', { class: 'panel' });
    panel.appendChild(el('table', {}, [
        el('thead', {}, el('tr', {}, ['الوقت', 'العملية', 'المطعم', 'بواسطة', 'التفاصيل'].map(h => el('th', { text: h })))),
        el('tbody', {}, state.audit.map(entry => el('tr', {}, [
            el('td', { class: 'muted', text: new Date(entry.at).toLocaleString('ar-EG') }),
            el('td', {}, el('span', { class: 'badge info', text: entry.action })),
            el('td', { class: 'mono', text: entry.tenantId || '—' }),
            el('td', { class: 'muted', text: entry.actorName || entry.actor || '—' }),
            el('td', { text: entry.detail || '' })
        ])))
    ]));
    main.appendChild(panel);
}

// ---------------- Modal ----------------
function openModal(content) {
    const root = $('#modal-root');
    root.replaceChildren(el('div', { class: 'modal-overlay', id: 'overlay' }, content));
}
function closeModal() {
    state.selected = null;
    $('#modal-root').replaceChildren();
}

function field(label, input, hint = null) {
    return el('div', { class: 'field' }, [
        el('label', { text: label }),
        input,
        hint ? el('div', { class: 'hint', text: hint }) : null
    ]);
}

function openCreateTenant() {
    const name = el('input', { placeholder: 'مطعم الشام' });
    const slug = el('input', { placeholder: 'al-sham', dir: 'ltr' });
    const planSelect = el('select', {}, state.plans.map(p => el('option', { value: p.id, text: p.name || p.id })));
    const ownerName = el('input', { placeholder: 'اسم المالك' });
    const ownerEmail = el('input', { type: 'email', dir: 'ltr', placeholder: 'owner@example.com' });
    const currency = el('select', {}, ['ILS', 'JOD', 'USD', 'EUR'].map(c => el('option', { value: c, text: c })));
    const language = el('select', {}, [
        el('option', { value: 'ar', text: 'العربية' }),
        el('option', { value: 'en', text: 'English' }),
        el('option', { value: 'he', text: 'עברית' })
    ]);
    const storage = el('select', {}, Object.entries(STORAGE_MODES).map(([id, mode]) => el('option', { value: id, text: mode.label })));
    const days = el('input', { type: 'number', value: '30', min: '1' });
    const error = el('div', { class: 'err', hidden: true });
    const submit = el('button', { class: 'btn gold', type: 'button' }, 'إنشاء المطعم');

    submit.addEventListener('click', async () => {
        error.hidden = true;
        submit.disabled = true;
        submit.textContent = 'جارٍ الإنشاء…';
        try {
            const startsAt = new Date().toISOString();
            const endsAt = new Date(Date.now() + Number(days.value || 30) * 86400000).toISOString();
            const { tenant } = await call('platformCreateTenant', {
                input: {
                    name: name.value.trim(),
                    slug: slug.value.trim().toLowerCase(),
                    planId: planSelect.value,
                    storage: { mode: storage.value },
                    license: { startsAt, endsAt, graceDays: 7, status: 'active' },
                    branding: { currency: currency.value, language: language.value },
                    contact: { ownerName: ownerName.value.trim(), email: ownerEmail.value.trim() }
                }
            });
            closeModal();
            toast('تم إنشاء المطعم — أكمل خطوات التجهيز');
            await loadAll();
            render();
            const fresh = state.tenants.find(t => t.id === tenant.id) || tenant;
            openTenant(fresh);
        } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
        } finally {
            submit.disabled = false;
            submit.textContent = 'إنشاء المطعم';
        }
    });

    openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [
            el('div', {}, [el('h3', { text: 'مطعم جديد' }), el('div', { class: 'sub', text: 'لا يُنشأ أي حساب أو بيانات وهمية — فقط السجل والترخيص' })]),
            el('button', { class: 'icon-btn', 'data-close': true }, '✕')
        ]),
        el('div', { class: 'grid-2' }, [
            field('اسم المطعم', name),
            field('الرابط (slug)', slug, 'حروف لاتينية صغيرة وأرقام وشرطات — يُستخدم في عنوان المنيو'),
            field('الباقة', planSelect),
            field('وضع التخزين', storage, storage.value === 'local' ? 'التخزين المحلي يحتاج خدمة المطعم على الشبكة الداخلية' : ''),
            field('اسم المالك (للدعوة لاحقاً)', ownerName),
            field('بريد المالك', ownerEmail, 'لن يُنشأ الحساب إلا عند الضغط على «دعوة المالك»'),
            field('العملة', currency),
            field('اللغة', language),
            field('مدة الترخيص (أيام)', days)
        ]),
        error,
        el('div', { class: 'toolbar', style: 'margin-top:16px' }, [submit])
    ]));
}

function openTenant(tenant) {
    state.selected = tenant;
    state.tab = 'license';
    renderTenantModal();
}

function renderTenantModal() {
    const tenant = state.selected;
    if (!tenant) return;
    const status = tenantStatus(tenant);
    const tabs = [
        ['license', 'الترخيص'],
        ['features', 'الميزات'],
        ['limits', 'الحدود'],
        ['storage', 'التخزين'],
        ['setup', 'التجهيز'],
        ['branding', 'الهوية']
    ];
    const body = el('div');
    if (state.tab === 'license') body.appendChild(licenseTab(tenant));
    else if (state.tab === 'features') body.appendChild(featuresTab(tenant));
    else if (state.tab === 'limits') body.appendChild(limitsTab(tenant));
    else if (state.tab === 'storage') body.appendChild(storageTab(tenant));
    else if (state.tab === 'setup') body.appendChild(setupTab(tenant));
    else body.appendChild(brandingTab(tenant));

    openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [
            el('div', {}, [
                el('h3', { text: tenant.name || tenant.id }),
                el('div', { class: 'sub' }, [
                    el('span', { class: 'mono', text: tenant.id }),
                    ' • ',
                    el('span', { class: `badge ${status.tone}`, text: status.label })
                ])
            ]),
            el('button', { class: 'icon-btn', 'data-close': true }, '✕')
        ]),
        el('div', { class: 'tabs' }, tabs.map(([id, label]) => el('button', {
            class: state.tab === id ? 'active' : '',
            onclick: () => { state.tab = id; renderTenantModal(); }
        }, label))),
        body
    ]));
}

async function saveAndRefresh(name, payload, successMessage) {
    try {
        const result = await call(name, payload);
        if (result.tenant) state.selected = result.tenant;
        toast(successMessage);
        await loadAll();
        render();
        renderTenantModal();
    } catch (err) {
        toast(err.message || 'فشل الحفظ', 'err');
    }
}

function licenseTab(tenant) {
    const starts = el('input', { type: 'date', value: dateInput(tenant.license?.startsAt) });
    const ends = el('input', { type: 'date', value: dateInput(tenant.license?.endsAt) });
    const grace = el('input', { type: 'number', min: '0', max: '90', value: String(tenant.license?.graceDays ?? 7) });
    const ref = el('input', { dir: 'ltr', value: tenant.license?.externalRef || '', placeholder: 'مرجع الدفع الخارجي (اختياري)' });
    const notes = el('textarea', { rows: '2', placeholder: 'ملاحظات داخلية' }, tenant.license?.notes || '');

    const save = el('button', { class: 'btn primary' }, 'حفظ الترخيص');
    save.addEventListener('click', () => saveAndRefresh('platformSetLicense', {
        tenantId: tenant.id,
        license: {
            startsAt: fromDateInput(starts.value),
            endsAt: fromDateInput(ends.value, true),
            graceDays: Number(grace.value || 0),
            externalRef: ref.value.trim() || null,
            notes: notes.value.trim(),
            kind: tenant.license?.kind || 'paid',
            status: 'active'
        }
    }, 'تم تحديث الترخيص'));

    const suspend = el('button', { class: 'btn danger small' }, 'إيقاف المطعم');
    suspend.addEventListener('click', () => saveAndRefresh('platformSetStatus', {
        tenantId: tenant.id, status: 'suspended', note: 'إيقاف من لوحة المنصة'
    }, 'تم إيقاف المطعم'));

    const activate = el('button', { class: 'btn small' }, 'إعادة تفعيل');
    activate.addEventListener('click', () => saveAndRefresh('platformSetStatus', {
        tenantId: tenant.id, status: 'active', note: 'إعادة تفعيل'
    }, 'أُعيد تفعيل المطعم'));

    return el('div', {}, [
        el('div', { class: 'grid-2' }, [
            field('بداية الترخيص', starts),
            field('نهاية الترخيص', ends, 'بعد الانتهاء: قراءة فقط حتى التجديد'),
            field('أيام السماح', grace),
            field('مرجع خارجي', ref, 'التحصيل يتم خارج المنصة — هذا حقل مرجعي فقط')
        ]),
        field('ملاحظات', notes),
        el('div', { class: 'toolbar' }, [save, suspend, activate])
    ]);
}

function featuresTab(tenant) {
    const overrides = tenant.features || {};
    const plan = state.plans.find(p => p.id === tenant.planId) || {};
    const planFeatures = new Set(plan.features || []);
    const wrapper = el('div');
    wrapper.appendChild(el('p', { class: 'hint', text: 'الميزة الأساسية تأتي من الباقة؛ هنا تُضاف استثناءات خاصة بهذا المطعم. التعطيل يسري فوراً على السيرفر.' }));

    for (const [groupId, groupLabel] of Object.entries(SYSTEM_GROUPS)) {
        const list = el('div', { class: 'feature-list' });
        const systems = SYSTEM_IDS.filter(id => SYSTEMS[id].group === groupId).map(id => ({ id, ...SYSTEMS[id] }));
        if (!systems.length) continue;
        for (const system of systems) {
            const id = system.id;
            const enabled = overrides[id] === true || (overrides[id] !== false && planFeatures.has(id));
            const checkbox = el('input', { type: 'checkbox', ...(enabled ? { checked: true } : {}) });
            checkbox.addEventListener('change', async () => {
                await saveAndRefresh('platformSetEntitlements', {
                    tenantId: tenant.id, features: { [id]: checkbox.checked }
                }, `تم ${checkbox.checked ? 'تفعيل' : 'تعطيل'} ${system.label}`);
            });
            list.appendChild(el('label', { class: 'feature-item' }, [
                checkbox,
                el('span', {}, [
                    el('span', { text: system.label }),
                    el('div', { class: 'muted', text: planFeatures.has(id) ? 'مشمولة في الباقة' : 'خارج الباقة' })
                ])
            ]));
        }
        wrapper.appendChild(el('div', { class: 'feature-group' }, [el('h4', { text: groupLabel }), list]));
    }
    return wrapper;
}

function limitsTab(tenant) {
    const limits = { branches: 1, users: 5, devices: 2, products: 200, monthlyOrders: null, storageMb: 500, ...(tenant.limits || {}) };
    const inputs = {};
    const fields = [
        ['branches', 'الفروع'], ['users', 'المستخدمون'], ['devices', 'الأجهزة'],
        ['products', 'الأصناف'], ['monthlyOrders', 'الطلبات الشهرية'], ['storageMb', 'التخزين (ميغابايت)']
    ].map(([key, label]) => {
        const input = el('input', { type: 'number', min: '0', value: limits[key] === null ? '' : String(limits[key]), placeholder: 'بلا حد' });
        inputs[key] = input;
        return field(label, input);
    });
    const save = el('button', { class: 'btn primary' }, 'حفظ الحدود');
    save.addEventListener('click', () => {
        const payload = {};
        for (const [key, input] of Object.entries(inputs)) {
            payload[key] = input.value === '' ? null : Number(input.value);
        }
        saveAndRefresh('platformSetLimits', { tenantId: tenant.id, limits: payload }, 'تم تحديث الحدود');
    });
    return el('div', {}, [el('div', { class: 'grid-2' }, fields), el('div', { class: 'toolbar' }, save)]);
}

function storageTab(tenant) {
    const mode = el('select', {}, Object.entries(STORAGE_MODES).map(([id, item]) =>
        el('option', { value: id, ...(tenant.storage?.mode === id ? { selected: true } : {}), text: item.label })
    ));
    const url = el('input', { dir: 'ltr', value: tenant.storage?.serviceUrl || '', placeholder: 'http://192.168.1.20:8787' });
    const dbId = el('input', { dir: 'ltr', value: tenant.storage?.tenantDbId || '', placeholder: 'tenant-db name' });
    const note = el('div', { class: 'hint', text: STORAGE_MODES[mode.value]?.label || '' });
    note.textContent = STORAGE_MODES[mode.value]?.description || '';
    mode.addEventListener('change', () => { note.textContent = STORAGE_MODES[mode.value]?.description || ''; });

    const save = el('button', { class: 'btn primary' }, 'حفظ وضع التخزين');
    save.addEventListener('click', () => saveAndRefresh('platformSetStorage', {
        tenantId: tenant.id,
        storage: { mode: mode.value, serviceUrl: url.value.trim() || null, tenantDbId: dbId.value.trim() || null }
    }, 'تم تحديث وضع التخزين'));

    return el('div', {}, [
        field('وضع التخزين', mode, 'الوضع المحلي يستخدم قاعدة SQLite وخدمة داخل شبكة المطعم — لا LocalStorage'),
        note,
        el('div', { class: 'grid-2' }, [field('عنوان خدمة المطعم (LAN)', url), field('معرّف قاعدة المطعم', dbId)]),
        el('div', { class: 'toolbar', style: 'margin-top:12px' }, save)
    ]);
}

function setupTab(tenant) {
    const email = el('input', { type: 'email', dir: 'ltr', placeholder: 'owner@example.com', value: tenant.contact?.email || '' });
    const name = el('input', { placeholder: 'اسم المالك', value: tenant.contact?.ownerName || '' });
    const resultBox = el('div', { class: 'panel', hidden: true });
    const invite = el('button', { class: 'btn primary' }, 'دعوة المالك');
    invite.addEventListener('click', async () => {
        invite.disabled = true;
        try {
            const result = await call('platformInviteOwner', {
                tenantId: tenant.id, email: email.value.trim(), name: name.value.trim()
            });
            resultBox.hidden = false;
            resultBox.replaceChildren(
                el('h3', { text: 'تم إنشاء دعوة المالك' }),
                el('p', { class: 'hint', text: 'سلّم هذا الرابط للمالك مرة واحدة ليضبط كلمة مروره. لا تُعرض كلمة مرور هنا.' }),
                el('textarea', { rows: '3', class: 'mono', readonly: true }, result.resetLink || ''),
                el('p', { class: 'hint', text: 'بعد ضبط كلمة المرور يستطيع الدخول إلى لوحة المطعم وإنشاء فريقه.' })
            );
        } catch (err) {
            toast(err.message, 'err');
        } finally {
            invite.disabled = false;
        }
    });

    const download = el('button', { class: 'btn' }, 'إصدار إعداد موقّع');
    download.addEventListener('click', async () => {
        download.disabled = true;
        try {
            const { config } = await call('platformIssueConfig', { tenantId: tenant.id });
            const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
            const link = el('a', { href: URL.createObjectURL(blob), download: `${tenant.id}-config.json` });
            document.body.appendChild(link);
            link.click();
            link.remove();
            toast('تم تنزيل الإعداد الموقّع — طبّقه على خدمة المطعم المحلية');
        } catch (err) {
            toast(err.message, 'err');
        } finally {
            download.disabled = false;
        }
    });

    return el('div', {}, [
        el('p', { class: 'hint', text: 'خطوات التجهيز: سجل المطعم ✓ ← الهوية ← الفرع ← دعوة المالك ← القائمة ← التخزين ← الترخيص ← التسليم.' }),
        el('div', { class: 'grid-2' }, [field('بريد المالك', email), field('اسم المالك', name)]),
        el('div', { class: 'toolbar', style: 'margin-bottom:14px' }, [invite, download]),
        resultBox,
        el('div', { class: 'hint', text: 'التخزين المحلي: طبّق الإعداد الموقّع على خدمة المطعم عبر POST /api/platform/config — الخدمة تتحقق من توقيع المنصة وترفض أي تعديل محلي.' })
    ]);
}

function brandingTab(tenant) {
    const name = el('input', { value: tenant.name || '' });
    const color = el('input', { type: 'color', value: tenant.branding?.primaryColor || '#b38f4f' });
    const accent = el('input', { type: 'color', value: tenant.branding?.accentColor || '#1e272e' });
    const template = el('input', { value: tenant.branding?.menuTemplate || 'legacy' });
    const currency = el('select', {}, ['ILS', 'JOD', 'USD', 'EUR'].map(c =>
        el('option', { value: c, ...(tenant.branding?.currency === c ? { selected: true } : {}), text: c })
    ));
    const language = el('select', {}, ['ar', 'en', 'he'].map(lang =>
        el('option', { value: lang, ...(tenant.branding?.language === lang ? { selected: true } : {}), text: lang })
    ));
    const appVersion = el('input', { dir: 'ltr', value: tenant.version?.app || PLATFORM_VERSION });
    const save = el('button', { class: 'btn primary' }, 'حفظ');
    save.addEventListener('click', () => saveAndRefresh('platformUpdateTenant', {
        tenantId: tenant.id,
        patch: {
            name: name.value.trim(),
            branding: {
                ...(tenant.branding || {}),
                primaryColor: color.value,
                accentColor: accent.value,
                menuTemplate: template.value.trim(),
                currency: currency.value,
                language: language.value
            },
            version: { app: appVersion.value.trim(), channel: 'stable' }
        }
    }, 'تم حفظ الهوية والإصدار'));
    return el('div', {}, [
        field('اسم المطعم', name),
        el('div', { class: 'grid-2' }, [field('اللون الأساسي', color), field('اللون الثانوي', accent)]),
        el('div', { class: 'grid-2' }, [field('قالب المنيو', template), field('العملة', currency), field('اللغة', language), field('إصدار التطبيق', appVersion)]),
        el('div', { class: 'hint', text: 'نفس الكود يخدم جميع المطاعم؛ التخصيص عبر هذه القيم فقط — لا نسخة لكل عميل.' }),
        el('div', { class: 'toolbar', style: 'margin-top:12px' }, save)
    ]);
}

// ---------------- نشر إصدار ----------------
function openPushUpdate() {
    const version = el('input', { dir: 'ltr', placeholder: '1.2.0' });
    const channel = el('select', {}, Object.entries({ stable: 'مستقر', beta: 'تجريبي', canary: 'محدود' })
        .map(([id, label]) => el('option', { value: id, text: label })));
    const releaseNotes = el('textarea', { rows: '2', placeholder: 'ملاحظات الإصدار (اختياري)' });
    const note = el('div', { class: 'hint', text: `سيُحدَّث إصدار ${state.tenants.length} مطعم. كل ترقية تتطلب نسخة احتياطية قبل التنفيذ، ولا يمكن تخفيض الإصدار.` });
    const submit = el('button', { class: 'btn gold' }, 'نشر التحديث');
    submit.addEventListener('click', async () => {
        submit.disabled = true;
        try {
            const result = await call('platformCreateRelease', {
                release: { version: version.value.trim(), channel: channel.value, notes: releaseNotes.value.trim() }
            });
            toast(`نُشر الإصدار على ${result.release?.upgradeCount ?? 0} مطعم`);
            closeModal();
            await loadAll();
            render();
        } catch (err) {
            toast(err.message, 'err');
        } finally {
            submit.disabled = false;
        }
    });
    openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [
            el('div', {}, [el('h3', { text: 'نشر إصدار مركزي' }), el('div', { class: 'sub', text: 'نفس الكود لكل المطاعم — البيانات لا تُمس' })]),
            el('button', { class: 'icon-btn', 'data-close': true }, '✕')
        ]),
        el('div', { class: 'grid-2' }, [field('الإصدار الهدف', version), field('القناة', channel)]),
        field('ملاحظات الإصدار', releaseNotes),
        note,
        el('div', { class: 'toolbar', style: 'margin-top:14px' }, [submit])
    ]));
}

// ---------------- Plans editor ----------------
function openPlanEditor(plan) {
    const id = plan.id;
    const name = el('input', { value: plan.name || '' });
    const price = el('input', { type: 'number', value: String(plan.priceMonthly ?? 0), min: '0' });
    const limitInputs = {};
    for (const key of ['branches', 'users', 'devices', 'products', 'monthlyOrders', 'storageMb']) {
        limitInputs[key] = el('input', {
            type: 'number', min: '0',
            value: plan.limits?.[key] === null || plan.limits?.[key] === undefined ? '' : String(plan.limits[key]),
            placeholder: 'بلا حد'
        });
    }
    const featureChecks = new Map();
    const groups = el('div');
    for (const [groupId, groupLabel] of Object.entries(SYSTEM_GROUPS)) {
        const systems = SYSTEM_IDS.filter(id => SYSTEMS[id].group === groupId).map(id => ({ id, ...SYSTEMS[id] }));
        if (!systems.length) continue;
        const list = el('div', { class: 'feature-list' });
        for (const system of systems) {
            const checkbox = el('input', { type: 'checkbox', ...(plan.features?.includes(system.id) ? { checked: true } : {}) });
            featureChecks.set(system.id, checkbox);
            list.appendChild(el('label', { class: 'feature-item' }, [checkbox, el('span', { text: system.label })]));
        }
        groups.appendChild(el('div', { class: 'feature-group' }, [el('h4', { text: groupLabel }), list]));
    }
    const save = el('button', { class: 'btn primary' }, 'حفظ القالب');
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            const limits = {};
            for (const [key, input] of Object.entries(limitInputs)) {
                limits[key] = input.value === '' ? null : Number(input.value);
            }
            const features = [...featureChecks.entries()].filter(([, box]) => box.checked).map(([id]) => id);
            await call('platformSavePlan', {
                plan: {
                    ...plan, id, name: name.value.trim(),
                    priceMonthly: Number(price.value || 0),
                    features, limits
                }
            });
            toast('تم حفظ قالب الباقة');
            closeModal();
            await loadAll();
            render();
        } catch (err) {
            toast(err.message, 'err');
        } finally {
            save.disabled = false;
        }
    });
    openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [
            el('div', {}, [el('h3', { text: `تعديل قالب: ${plan.name || id}` }), el('div', { class: 'mono sub', text: id })]),
            el('button', { class: 'icon-btn', 'data-close': true }, '✕')
        ]),
        el('div', { class: 'grid-2' }, [field('اسم الباقة', name), field('السعر الشهري (أغورة)', price)]),
        el('h4', { text: 'الحدود' }),
        el('div', { class: 'grid-2' }, Object.entries(limitInputs).map(([key, input]) => field(key, input))),
        el('h4', { text: 'الميزات' }),
        groups,
        el('div', { class: 'toolbar', style: 'margin-top:14px' }, [save])
    ]));
}

init();
