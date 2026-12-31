// ============================================================
//  Lamsa Platform — صفحات SaaS المركزية
//  تُستدعى من console.js لمسارات: onboarding, branches, users,
//  subscriptions, billing, templates, menu, addons, devices,
//  licenses, releases, notifications, ops.
//  القراءة/الكتابة عبر callables فقط؛ لا Firestore مباشر.
// ============================================================

import { SYSTEM_GROUPS, SYSTEMS, SYSTEM_IDS } from '../catalog.js';
import { PLATFORM_ROLES, TENANT_ROLES, PERMISSIONS } from '../roles.js';
import { CHANNELS } from '../versions.js';

export const SAAS_ROUTES = [
    'onboarding', 'branches', 'users', 'subscriptions', 'billing',
    'templates', 'menu', 'addons', 'devices', 'licenses',
    'releases', 'notifications', 'ops'
];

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
    for (const child of (Array.isArray(children) ? children : [children])) {
        if (child === null || child === undefined || child === false) continue;
        node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
    return node;
};

function pageHead(title, subtitle, actions = []) {
    return el('header', { class: 'page-head' }, [
        el('div', {}, [el('h2', { text: title }), el('p', { text: subtitle })]),
        el('div', { class: 'toolbar' }, actions)
    ]);
}
function field(label, input, hint = null) {
    return el('div', { class: 'field' }, [el('label', { text: label }), input, hint ? el('div', { class: 'hint', text: hint }) : null]);
}
function empty(text, icon = 'fa-circle-info') {
    return el('div', { class: 'panel empty' }, [el('i', { class: `fa-solid ${icon}` }), el('div', { text })]);
}
function panel(title, subtitle = null) {
    return el('section', { class: 'panel' }, [
        el('h3', { text: title }),
        subtitle ? el('div', { class: 'sub', text: subtitle }) : null
    ]);
}
function badge(label, tone = '') { return el('span', { class: `badge ${tone}`, text: label }); }
function fmtDate(value) {
    if (!value) return '—';
    try { return new Date(value).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
}
function money(amountMinor, currency = 'ILS') {
    return `${(Number(amountMinor || 0) / 100).toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ${currency}`;
}
function isoDate(value) { return value ? String(value).slice(0, 10) : ''; }

function permissionsFor(ctx) {
    const role = ctx.state.claims?.platformRole || 'platform_admin';
    return PLATFORM_ROLES[role]?.permissions || [];
}
function can(ctx, permission) {
    const perms = permissionsFor(ctx);
    return perms.includes('*') || perms.includes(permission);
}

function tenantPicker(ctx, page, onChange) {
    const tenants = ctx.state.tenants || [];
    if (!tenants.length) return el('div', { class: 'hint', text: 'لا يوجد مطاعم — أنشئ مطعماً أولاً من صفحة المطاعم.' });
    const current = ctx.state.pageTenant?.[page] || tenants[0].id;
    const select = el('select', { style: 'min-width:260px' }, tenants.map(tenant =>
        el('option', { value: tenant.id, ...(tenant.id === current ? { selected: true } : {}), text: `${tenant.name || tenant.id} — ${tenant.id}` })
    ));
    select.addEventListener('change', () => {
        ctx.state.pageTenant = { ...(ctx.state.pageTenant || {}), [page]: select.value };
        onChange(select.value);
    });
    return el('div', { class: 'toolbar' }, [el('label', { class: 'muted', text: 'المطعم:' }), select]);
}

function selectedTenant(ctx, page) {
    const tenants = ctx.state.tenants || [];
    if (!tenants.length) return null;
    const id = ctx.state.pageTenant?.[page] || tenants[0].id;
    return tenants.find(tenant => tenant.id === id) || tenants[0];
}

function cacheGet(ctx, kind, tenantId) {
    return ctx.state[kind]?.[tenantId] || null;
}
function cacheSet(ctx, kind, tenantId, value) {
    ctx.state[kind] = { ...(ctx.state[kind] || {}), [tenantId]: value };
}
async function ensure(ctx, kind, tenantId, callable, payload = {}) {
    if (cacheGet(ctx, kind, tenantId)) return;
    cacheSet(ctx, kind, tenantId, { loading: true });
    try {
        const result = await ctx.call(callable, { tenantId, ...payload });
        cacheSet(ctx, kind, tenantId, { loading: false, ...result });
    } catch (error) {
        cacheSet(ctx, kind, tenantId, { loading: false, error: error.message });
    }
    ctx.render();
}

function loadingPanel() { return el('div', { class: 'panel empty', text: 'جارٍ التحميل…' }); }
function errorPanel(error) { return el('div', { class: 'panel empty' }, [el('i', { class: 'fa-solid fa-triangle-exclamation' }), el('div', { text: error })]); }

function table(headers, rows) {
    return el('table', {}, [
        el('thead', {}, el('tr', {}, headers.map(h => el('th', { text: h })))),
        el('tbody', {}, rows)
    ]);
}
function button(label, onclick, tone = 'ghost', icon = null) {
    return el('button', { class: `btn ${tone} small`, onclick }, [icon ? el('i', { class: `fa-solid ${icon}` }) : null, label]);
}

// ---------------- التهيئة ----------------
function renderOnboarding(main, ctx) {
    main.appendChild(pageHead('التهيئة الأولى', 'كل مطعم له خطوات مستقلة مع أدلة حقيقية من بياناته'));
    const tenant = selectedTenant(ctx, 'onboarding');
    if (!tenant) { main.appendChild(empty('لا يوجد مطعم لبدء التهيئة', 'fa-store')); return; }
    main.appendChild(tenantPicker(ctx, 'onboarding', () => ctx.render()));
    const data = cacheGet(ctx, 'onboardingByTenant', tenant.id);
    if (!data) { ensure(ctx, 'onboardingByTenant', tenant.id, 'platformGetOnboarding'); main.appendChild(loadingPanel()); return; }
    if (data.error) { main.appendChild(errorPanel(data.error)); return; }
    const card = panel(`جاهزية ${tenant.name || tenant.id}`, `${data.completed} من ${data.required} خطوات إلزامية • ${data.percent}%`);
    card.appendChild(el('div', { class: 'progress' }, el('span', { style: `width:${data.percent}%` })));
    const list = el('div', { class: 'feature-list', style: 'margin-top:14px' });
    for (const step of data.steps) {
        const toggle = el('button', {
            class: `btn small ${step.done ? 'ok' : ''}`,
            disabled: !can(ctx, 'platform.tenants.manage'),
            onclick: async () => {
                try {
                    await ctx.call('platformSetOnboardingStep', { tenantId: tenant.id, stepId: step.id, done: step.done !== true });
                    cacheSet(ctx, 'onboardingByTenant', tenant.id, null);
                    ctx.toast(step.done ? 'أُلغيت الخطوة' : 'أُنجزت الخطوة');
                    ctx.render();
                } catch (error) { ctx.toast(error.message, 'err'); }
            }
        }, step.done ? 'مكتملة' : 'تحديد يدوياً');
        list.appendChild(el('div', { class: 'feature-item' }, [
            el('span', { class: `badge ${step.done ? 'ok' : step.required ? 'warn' : ''}`, text: step.required ? 'إلزامية' : 'اختيارية' }),
            el('div', {}, [el('strong', { text: step.label }), el('div', { class: 'muted', text: `${step.hint}${step.manual ? ' • تأكيد يدوي' : ''}` })]),
            toggle
        ]));
    }
    card.appendChild(list);
    if (data.ready) card.appendChild(el('div', { class: 'hint', style: 'margin-top:12px', text: '✓ المطعم جاهز تشغيلياً. راجع الأجهزة والتسليم قبل التسليم للمالك.' }));
    main.appendChild(card);
}

// ---------------- الفروع ----------------
function renderBranches(main, ctx) {
    main.appendChild(pageHead('الفروع', 'فروع المطاعم وأسماؤها ورموزها وحالتها', [
        can(ctx, 'platform.tenants.manage') ? button('فرع جديد', () => openBranchModal(ctx), 'gold', 'fa-plus') : null
    ]));
    const tenant = selectedTenant(ctx, 'branches');
    if (!tenant) { main.appendChild(empty('لا يوجد مطعم', 'fa-store')); return; }
    main.appendChild(tenantPicker(ctx, 'branches', () => ctx.render()));
    main.appendChild(el('div', { class: 'hint', text: 'هذه سجلات الفروع الإدارية في المنصة. بيانات التشغيل اليومية (المخزون والورديات والمبيعات) تبقى محلية في جهاز كل فرع؛ لا تُكتب من هنا.' }));
    const data = cacheGet(ctx, 'branchesByTenant', tenant.id);
    if (!data) { ensure(ctx, 'branchesByTenant', tenant.id, 'platformListBranches'); main.appendChild(loadingPanel()); return; }
    if (data.error) { main.appendChild(errorPanel(data.error)); return; }
    const branches = data.branches || [];
    if (!branches.length) { main.appendChild(empty('لا فروع بعد — أضف الفرع الرئيسي', 'fa-code-branch')); return; }
    const card = panel('الفروع', `${branches.length} فرع • ${branches.filter(b => b.status === 'active').length} نشط`);
    card.appendChild(table(['الفرع', 'الرمز', 'الحالة', 'العنوان', 'افتراضي', ''], branches.map(branch => el('tr', {}, [
        el('td', {}, [el('strong', { text: branch.name }), el('div', { class: 'mono muted', text: branch.timezone || '—' })]),
        el('td', {}, el('span', { class: 'mono', text: branch.code })),
        el('td', {}, badge(branch.status === 'active' ? 'نشط' : branch.status === 'maintenance' ? 'صيانة' : 'مغلق', branch.status === 'active' ? 'ok' : 'warn')),
        el('td', { class: 'muted', text: branch.address || '—' }),
        el('td', {}, branch.isDefault ? badge('رئيسي', 'accent') : '—'),
        el('td', {}, el('div', { class: 'toolbar' }, [
            can(ctx, 'platform.tenants.manage') ? button('تعديل', () => openBranchModal(ctx, branch), 'ghost', 'fa-pen') : null,
            can(ctx, 'platform.tenants.manage') ? button('حذف', async () => {
                if (!confirm(`حذف فرع ${branch.name}؟`)) return;
                try { await ctx.call('platformDeleteBranch', { tenantId: tenant.id, branchId: branch.id }); delete ctx.state.branchesByTenant[tenant.id]; ctx.toast('حُذف الفرع'); ctx.render(); }
                catch (error) { ctx.toast(error.message, 'err'); }
            }, 'danger', 'fa-trash') : null
        ]))
    ]))));
    main.appendChild(card);
}

function openBranchModal(ctx, branch = null) {
    const tenant = selectedTenant(ctx, 'branches');
    if (!tenant) return ctx.toast('اختر مطعماً أولاً', 'err');
    const name = el('input', { value: branch?.name || '' });
    const code = el('input', { value: branch?.code || '', dir: 'ltr' });
    const address = el('input', { value: branch?.address || '' });
    const phone = el('input', { value: branch?.phone || '', dir: 'ltr' });
    const status = el('select', {}, [['active', 'نشط'], ['maintenance', 'صيانة'], ['closed', 'مغلق']].map(([id, label]) => el('option', { value: id, ...(branch?.status === id ? { selected: true } : {}), text: label })));
    const isDefault = el('input', { type: 'checkbox', ...(branch?.isDefault ? { checked: true } : {}) });
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: branch ? 'حفظ الفرع' : 'إضافة الفرع' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformSaveBranch', { tenantId: tenant.id, branch: {
                id: branch?.id, name: name.value.trim(), code: code.value.trim(), address: address.value.trim(),
                phone: phone.value.trim(), status: status.value, isDefault: isDefault.checked
            } });
            delete ctx.state.branchesByTenant[tenant.id];
            ctx.closeModal();
            ctx.toast('حُفظ الفرع');
            ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('div', {}, [el('h3', { text: branch ? `تعديل ${branch.name}` : 'فرع جديد' }), el('div', { class: 'sub', text: tenant.name })]), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('اسم الفرع', name), field('الرمز', code, 'لاتيني/أرقام — 2 إلى 12'), field('العنوان', address), field('الهاتف', phone), field('الحالة', status), el('label', { class: 'feature-item' }, [isDefault, el('span', { text: 'الفرع الرئيسي' })])]),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- المستخدمون ----------------
function renderUsers(main, ctx) {
    main.appendChild(pageHead('المستخدمون والصلاحيات', 'أدوار المطاعم والصلاحيات الفعلية — التحقق على السيرفر', [
        can(ctx, 'platform.tenants.manage') ? button('دعوة مستخدم', () => openUserModal(ctx), 'gold', 'fa-user-plus') : null
    ]));
    const tenant = selectedTenant(ctx, 'users');
    if (!tenant) { main.appendChild(empty('لا يوجد مطعم', 'fa-store')); return; }
    main.appendChild(tenantPicker(ctx, 'users', () => ctx.render()));
    const data = cacheGet(ctx, 'membersByTenant', tenant.id);
    if (!data) { ensure(ctx, 'membersByTenant', tenant.id, 'platformListMembers'); main.appendChild(loadingPanel()); return; }
    if (data.error) { main.appendChild(errorPanel(data.error)); return; }
    const members = data.members || [];
    if (!members.length) { main.appendChild(empty('لا مستخدمون — ادعُ المالك أولاً', 'fa-users')); return; }
    const card = panel('الفريق', `${members.length} مستخدم • ${members.filter(m => m.active !== false).length} نشط`);
    card.appendChild(table(['المستخدم', 'الدور', 'الصلاحيات', 'الحالة', ''], members.map(member => el('tr', {}, [
        el('td', {}, [el('strong', { text: member.name }), el('div', { class: 'mono muted', text: member.email })]),
        el('td', {}, badge(TENANT_ROLES[member.role]?.label || member.role, member.role === 'owner' ? 'accent' : 'info')),
        el('td', { class: 'muted', text: member.permissions?.includes('*') ? 'كل الصلاحيات' : `${member.permissions?.length || 0} صلاحية` }),
        el('td', {}, badge(member.active === false ? 'موقوف' : 'نشط', member.active === false ? 'danger' : 'ok')),
        el('td', {}, el('div', { class: 'toolbar' }, [
            can(ctx, 'platform.tenants.manage') ? button('تعديل', () => openUserModal(ctx, member), 'ghost', 'fa-pen') : null,
            can(ctx, 'platform.tenants.manage') && member.role !== 'owner' ? button('إزالة', async () => {
                if (!confirm(`إزالة ${member.email}؟`)) return;
                try { await ctx.call('platformRemoveMember', { tenantId: tenant.id, uid: member.uid }); delete ctx.state.membersByTenant[tenant.id]; ctx.toast('أُزيل المستخدم'); ctx.render(); }
                catch (error) { ctx.toast(error.message, 'err'); }
            }, 'danger', 'fa-user-minus') : null
        ]))
    ]))));
    main.appendChild(card);
}

function openUserModal(ctx, member = null) {
    const tenant = selectedTenant(ctx, 'users');
    if (!tenant) return ctx.toast('اختر مطعماً أولاً', 'err');
    const name = el('input', { value: member?.name || '' });
    const email = el('input', { type: 'email', dir: 'ltr', value: member?.email || '' });
    const role = el('select', {}, Object.entries(TENANT_ROLES).map(([id, item]) => el('option', { value: id, ...(member?.role === id ? { selected: true } : {}), text: item.label })));
    const active = el('input', { type: 'checkbox', ...(member?.active !== false ? { checked: true } : {}) });
    const permsBox = el('div', { class: 'feature-list' });
    const renderPerms = () => {
        permsBox.replaceChildren();
        const selected = new Set(member?.permissions || []);
        const defaults = TENANT_ROLES[role.value]?.permissions || [];
        const labels = { ...PERMISSIONS };
        for (const [id, label] of Object.entries(labels)) {
            const box = el('input', { type: 'checkbox', ...((selected.size ? selected.has(id) : defaults.includes(id)) ? { checked: true } : {}) });
            box.dataset.perm = id;
            permsBox.appendChild(el('label', { class: 'feature-item' }, [box, el('span', { text: label })]));
        }
    };
    role.addEventListener('change', renderPerms);
    renderPerms();
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: member ? 'حفظ المستخدم' : 'إرسال الدعوة' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            const permissions = [...permsBox.querySelectorAll('input[data-perm]:checked')].map(input => input.dataset.perm);
            if (member) {
                await ctx.call('platformSaveMember', { tenantId: tenant.id, member: { uid: member.uid, name: name.value.trim(), email: email.value.trim(), role: role.value, permissions, active: active.checked } });
                delete ctx.state.membersByTenant[tenant.id];
                ctx.closeModal(); ctx.toast('حُفظ المستخدم'); ctx.render();
            } else {
                const result = await ctx.call('platformInviteMember', { tenantId: tenant.id, name: name.value.trim(), email: email.value.trim(), role: role.value, permissions });
                delete ctx.state.membersByTenant[tenant.id];
                ctx.closeModal(); ctx.render();
                ctx.openModal(el('div', { class: 'modal' }, [
                    el('div', { class: 'modal-head' }, [el('h3', { text: 'أُرسلت الدعوة' }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
                    el('p', { class: 'hint', text: 'سلّم رابط تعيين كلمة المرور مرة واحدة. لا تُعرض كلمة مرور.' }),
                    el('textarea', { rows: '3', class: 'mono', readonly: true }, result.resetLink || '')
                ]));
            }
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('div', {}, [el('h3', { text: member ? 'تعديل مستخدم' : 'دعوة مستخدم' }), el('div', { class: 'sub', text: tenant.name })]), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('الاسم', name), field('البريد', email), field('الدور', role), el('label', { class: 'feature-item' }, [active, el('span', { text: 'الحساب نشط' })])]),
        el('h4', { text: 'الصلاحيات' }),
        permsBox,
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}


// ---------------- الاشتراكات ----------------
function renderSubscriptions(main, ctx) {
    main.appendChild(pageHead('الاشتراكات', 'الباقات ودورة الفوترة والتجديد — سجلات إدارية بلا بوابة دفع'));
    if (!(ctx.state.tenants || []).length) { main.appendChild(empty('لا مطاعم بعد', 'fa-store')); return; }
    const card = panel('اشتراكات المطاعم', 'اضغط «إدارة» لتعديل الباقة أو التجديد');
    card.appendChild(table(['المطعم', 'الباقة', 'الدورة', 'السعر', 'التجديد', 'الحالة', ''], ctx.state.tenants.map(tenant => {
        const sub = tenant.subscription || {};
        return el('tr', {}, [
            el('td', {}, [el('strong', { text: tenant.name || tenant.id }), el('div', { class: 'mono muted', text: tenant.id })]),
            el('td', { text: ctx.state.plans.find(p => p.id === (sub.planId || tenant.planId))?.name || sub.planId || tenant.planId || '—' }),
            el('td', { class: 'muted', text: sub.cycle === 'yearly' ? 'سنوي' : sub.cycle === 'quarterly' ? 'ربع سنوي' : 'شهري' }),
            el('td', { text: sub.priceMinor !== undefined ? money(sub.priceMinor, sub.currency) : '—' }),
            el('td', { class: 'muted', text: fmtDate(sub.renewsAt || tenant.license?.endsAt) }),
            el('td', {}, badge(sub.status === 'active' ? 'نشط' : sub.status === 'past_due' ? 'متأخر' : sub.status || 'غير محدد', sub.status === 'active' ? 'ok' : sub.status === 'past_due' ? 'danger' : 'info')),
            el('td', {}, can(ctx, 'platform.billing.manage') ? button('إدارة', () => openSubscriptionModal(ctx, tenant), 'ghost', 'fa-pen') : null)
        ]);
    })));
    main.appendChild(card);
}

function openSubscriptionModal(ctx, tenant) {
    const sub = tenant.subscription || {};
    const plan = el('select', {}, ctx.state.plans.map(p => el('option', { value: p.id, ...(p.id === (sub.planId || tenant.planId) ? { selected: true } : {}), text: `${p.name || p.id} — ${money(p.priceMonthly || 0)}/شهر` })));
    const cycle = el('select', {}, [['monthly', 'شهري'], ['quarterly', 'ربع سنوي'], ['yearly', 'سنوي']].map(([id, label]) => el('option', { value: id, ...(sub.cycle === id ? { selected: true } : {}), text: label })));
    const status = el('select', {}, Object.entries({ active: 'نشط', trial: 'تجربة', past_due: 'متأخر', paused: 'موقوف مؤقتاً', canceled: 'ملغى' }).map(([id, label]) => el('option', { value: id, ...(sub.status === id ? { selected: true } : {}), text: label })));
    const price = el('input', { type: 'number', min: '0', value: String(sub.priceMinor ?? 0) });
    const renews = el('input', { type: 'date', value: isoDate(sub.renewsAt) });
    const notes = el('textarea', { rows: '2' }, sub.notes || '');
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: 'حفظ الاشتراك' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformSetSubscription', { tenantId: tenant.id, subscription: {
                planId: plan.value, cycle: cycle.value, status: status.value,
                priceMinor: Number(price.value || 0),
                renewsAt: renews ? new Date(`${renews.value}T23:59:59Z`).toISOString() : null,
                notes: notes.value.trim()
            } });
            ctx.closeModal(); ctx.toast('حُفظ الاشتراك'); await ctx.loadAll(); ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('div', {}, [el('h3', { text: `اشتراك ${tenant.name}` }), el('div', { class: 'sub', text: tenant.id })]), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('الباقة', plan), field('الدورة', cycle), field('الحالة', status), field('السعر (أغورة)', price), field('التجديد', renews), field('ملاحظات', notes)]),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- الفوترة ----------------
function renderBilling(main, ctx) {
    main.appendChild(pageHead('الفوترة والفواتير', 'فواتير مرجعية — لا بوابة دفع ولا Billing تلقائي', [
        can(ctx, 'platform.billing.manage') ? button('فاتورة جديدة', () => openInvoiceModal(ctx), 'gold', 'fa-file-invoice') : null
    ]));
    const invoices = ctx.state.invoices || [];
    if (!invoices.length) { main.appendChild(empty('لا فواتير بعد', 'fa-file-invoice')); return; }
    const outstanding = invoices.filter(item => ['sent', 'overdue'].includes(item.status)).reduce((sum, item) => sum + item.amountMinor, 0);
    main.appendChild(el('div', { class: 'cards' }, [
        el('div', { class: 'card kpi' }, [el('div', { class: 'label', text: 'إجمالي الفواتير' }), el('div', { class: 'value', text: String(invoices.length) })]),
        el('div', { class: 'card kpi warn' }, [el('div', { class: 'label', text: 'مستحقات غير مدفوعة' }), el('div', { class: 'value', text: money(outstanding) })])
    ]));
    const card = panel('الفواتير', 'الحالات: مسودة ← مرسلة ← مدفوعة/متأخرة، والإلغاء متاح');
    card.appendChild(table(['الرقم', 'المطعم', 'المبلغ', 'الإصدار', 'الاستحقاق', 'الحالة', ''], invoices.map(invoice => el('tr', {}, [
        el('td', { class: 'mono', text: invoice.number }),
        el('td', {}, [el('strong', { text: invoice.tenantName || invoice.tenantId }), el('div', { class: 'mono muted', text: invoice.tenantId })]),
        el('td', { text: money(invoice.amountMinor, invoice.currency) }),
        el('td', { class: 'muted', text: fmtDate(invoice.issuedAt) }),
        el('td', { class: 'muted', text: fmtDate(invoice.dueAt) }),
        el('td', {}, badge({ draft: 'مسودة', sent: 'مرسلة', paid: 'مدفوعة', overdue: 'متأخرة', void: 'ملغاة' }[invoice.status] || invoice.status, invoice.status === 'paid' ? 'ok' : invoice.status === 'overdue' ? 'danger' : invoice.status === 'void' ? 'default' : 'warn')),
        el('td', {}, el('div', { class: 'toolbar' }, [
            can(ctx, 'platform.billing.manage') && ['draft', 'sent', 'overdue'].includes(invoice.status)
                ? button('دفع', async () => { await updateInvoice(ctx, invoice, 'paid'); }, 'ok', 'fa-check')
                : null,
            can(ctx, 'platform.billing.manage') && invoice.status !== 'void'
                ? button('إلغاء', async () => { if (confirm('إلغاء الفاتورة؟')) await updateInvoice(ctx, invoice, 'void'); }, 'danger', 'fa-ban')
                : null
        ]))
    ]))));
    main.appendChild(card);
}

async function updateInvoice(ctx, invoice, status) {
    try {
        await ctx.call('platformSetInvoiceStatus', { invoiceId: invoice.id, status });
        ctx.toast('حُدّثت الفاتورة'); await ctx.loadAll(); ctx.render();
    } catch (error) { ctx.toast(error.message, 'err'); }
}

function openInvoiceModal(ctx) {
    const tenants = ctx.state.tenants || [];
    if (!tenants.length) return ctx.toast('أنشئ مطعماً أولاً', 'err');
    const tenant = el('select', {}, tenants.map(t => el('option', { value: t.id, text: `${t.name} — ${t.id}` })));
    const amount = el('input', { type: 'number', min: '1', value: '0' });
    const currency = el('input', { dir: 'ltr', value: 'ILS', maxlength: '3' });
    const due = el('input', { type: 'date', value: isoDate(new Date(Date.now() + 7 * 86400000).toISOString()) });
    const notes = el('textarea', { rows: '2' });
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: 'إنشاء الفاتورة' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformCreateInvoice', { tenantId: tenant.value, invoice: {
                amountMinor: Number(amount.value || 0), currency: currency.value.toUpperCase(),
                dueAt: due.value ? new Date(`${due.value}T23:59:59Z`).toISOString() : null,
                notes: notes.value.trim()
            } });
            ctx.closeModal(); ctx.toast('أُنشئت الفاتورة'); await ctx.loadAll(); ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('h3', { text: 'فاتورة جديدة' }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('المطعم', tenant), field('المبلغ (أغورة)', amount), field('العملة', currency), field('الاستحقاق', due), field('ملاحظات', notes)]),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- القوالب ----------------
function renderTemplates(main, ctx) {
    main.appendChild(pageHead('القوالب والهوية', 'قوالب عرض مشتركة؛ التخصيص لكل مطعم دون نسخة كود منفصلة', [
        can(ctx, 'platform.templates.manage') ? button('قالب جديد', () => openTemplateModal(ctx), 'gold', 'fa-plus') : null
    ]));
    const templates = ctx.state.templates || [];
    if (!templates.length) { main.appendChild(empty('لا قوالب محفوظة — القالب الافتراضي مستخدم', 'fa-palette')); return; }
    const cards = el('div', { class: 'cards' });
    for (const template of templates) {
        const design = template.design || {};
        cards.appendChild(el('div', { class: 'card' }, [
            el('div', { class: 'feature-item' }, [el('strong', { text: template.name }), badge(template.active === false ? 'معطّل' : 'نشط', template.active === false ? 'default' : 'ok')]),
            el('div', { class: 'mono muted', text: template.id }),
            el('p', { class: 'hint', text: template.description || '—' }),
            el('div', { class: 'swatches' }, ['primaryColor', 'accentColor', 'backgroundColor', 'surfaceColor'].map(key => el('span', { class: 'swatch', style: `background:${design[key] || '#ccc'}`, title: key }))),
            el('div', { class: 'hint', text: `${design.fontFamily || '—'} • زوايا ${design.radius ?? '—'}` }),
            el('div', { class: 'toolbar', style: 'margin-top:12px' }, [
                can(ctx, 'platform.templates.manage') ? button('تعديل', () => openTemplateModal(ctx, template), 'ghost', 'fa-pen') : null,
                can(ctx, 'platform.templates.manage') ? button('تعيين لمطعم', () => openAssignTemplateModal(ctx, template), 'primary', 'fa-check') : null
            ])
        ]));
    }
    main.appendChild(cards);
}

function openTemplateModal(ctx, template = null) {
    const templateId = el('input', { value: template?.id || '', dir: 'ltr', ...(template ? { readonly: true } : {}) });
    const name = el('input', { value: template?.name || '' });
    const description = el('input', { value: template?.description || '' });
    const colors = {};
    for (const key of ['primaryColor', 'accentColor', 'backgroundColor', 'surfaceColor', 'textColor']) {
        colors[key] = el('input', { type: 'color', value: template?.design?.[key] || '#b38f4f' });
    }
    const radius = el('input', { type: 'number', min: '0', max: '40', value: String(template?.design?.radius ?? 18) });
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: 'حفظ القالب' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformSaveTemplate', { template: {
                id: templateId.value.trim().toLowerCase(), name: name.value.trim(), description: description.value.trim(),
                design: { ...Object.fromEntries(Object.entries(colors).map(([key, input]) => [key, input.value])), radius: Number(radius.value || 0) }
            } });
            ctx.closeModal(); ctx.toast('حُفظ القالب'); await ctx.loadAll(); ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('h3', { text: template ? `تعديل ${template.name}` : 'قالب جديد' }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('المعرّف', templateId, 'حروف لاتينية وأرقام وشرطات'), field('الاسم', name), field('الوصف', description), field('زوايا البطاقات', radius)]),
        el('div', { class: 'grid-2' }, Object.entries(colors).map(([key, input]) => field(key, input))),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

function openAssignTemplateModal(ctx, template) {
    const select = el('select', {}, (ctx.state.tenants || []).map(t => el('option', { value: t.id, text: `${t.name} — ${t.id}` })));
    const save = el('button', { class: 'btn primary', type: 'button', text: 'تعيين' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformAssignTemplate', { tenantId: select.value, templateId: template.id });
            ctx.closeModal(); ctx.toast('تم تعيين القالب'); await ctx.loadAll(); ctx.render();
        } catch (error) { ctx.toast(error.message, 'err'); }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('h3', { text: `تعيين ${template.name}` }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        field('المطعم', select),
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- استوديو المنيو ----------------
function renderMenuStudio(main, ctx) {
    main.appendChild(pageHead('استوديو المنيو', 'الهوية والتخطيط والظهور — الأصناف والأسعار تُدار في لوحة المنيو الإلكتروني المستقلة أو Lamsa Desktop'));
    const tenant = selectedTenant(ctx, 'menu');
    if (!tenant) { main.appendChild(empty('لا يوجد مطعم', 'fa-store')); return; }
    main.appendChild(tenantPicker(ctx, 'menu', () => ctx.render()));
    const data = cacheGet(ctx, 'menuByTenant', tenant.id);
    if (!data) { ensure(ctx, 'menuByTenant', tenant.id, 'platformGetMenuExperience'); main.appendChild(loadingPanel()); return; }
    if (data.error) { main.appendChild(errorPanel(data.error)); return; }
    const experience = data.experience || {};
    const design = experience.design || {};
    const layout = experience.layout || {};
    const visibility = experience.visibility || {};
    const colorInputs = {};
    for (const key of ['primaryColor', 'accentColor', 'backgroundColor', 'surfaceColor', 'textColor']) {
        colorInputs[key] = el('input', { type: 'color', value: design[key] || '#b38f4f' });
    }
    const headline = el('input', { value: experience.headline || '' });
    const subheadline = el('input', { value: experience.subheadline || '' });
    const templateSelect = el('select', {}, (ctx.state.templates || []).map(t => el('option', { value: t.id, ...(experience.templateId === t.id ? { selected: true } : {}), text: t.name })));
    const header = el('select', {}, [['cover', 'غلاف'], ['minimal', 'بسيط'], ['centered', 'مركزي']].map(([id, label]) => el('option', { value: id, ...(layout.headerStyle === id ? { selected: true } : {}), text: label })));
    const products = el('select', {}, [['grid', 'شبكي'], ['list', 'قائمة']].map(([id, label]) => el('option', { value: id, ...(layout.productsStyle === id ? { selected: true } : {}), text: label })));
    const cart = el('select', {}, [['bottom-bar', 'شريط سفلي'], ['floating', 'عائم'], ['drawer', 'درج']].map(([id, label]) => el('option', { value: id, ...(layout.cartStyle === id ? { selected: true } : {}), text: label })));
    const visibilityInputs = {};
    for (const [key, label] of [['showOffers', 'العروض'], ['showRestaurantInfo', 'معلومات المطعم'], ['showSocialLinks', 'روابط التواصل'], ['showSearch', 'البحث']]) {
        visibilityInputs[key] = el('input', { type: 'checkbox', ...(visibility[key] !== false ? { checked: true } : {}) });
    }
    const save = el('button', { class: 'btn primary', text: 'حفظ تجربة العرض' });
    save.disabled = !can(ctx, 'platform.menu.manage');
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformSaveMenuExperience', { tenantId: tenant.id, experience: {
                templateId: templateSelect.value,
                headline: headline.value.trim(), subheadline: subheadline.value.trim(),
                design: Object.fromEntries(Object.entries(colorInputs).map(([key, input]) => [key, input.value])),
                layout: { headerStyle: header.value, categoriesStyle: layout.categoriesStyle || 'horizontal', productsStyle: products.value, cardStyle: layout.cardStyle || 'image-top', cartStyle: cart.value },
                visibility: Object.fromEntries(Object.entries(visibilityInputs).map(([key, input]) => [key, input.checked]))
            } });
            delete ctx.state.menuByTenant[tenant.id];
            ctx.toast('حُفظت تجربة العرض'); ctx.render();
        } catch (error) { ctx.toast(error.message, 'err'); save.disabled = false; }
    });
    const card = panel(`تجربة ${tenant.name}`, 'المعاينة تعرض النسخة المنشورة الحقيقية');
    card.appendChild(el('div', { class: 'toolbar', style: 'margin-bottom:10px' }, [
        el('a', { class: 'btn small ghost', href: `/menu-admin/?tenant=${encodeURIComponent(tenant.id)}`, target: '_blank', rel: 'noopener' }, [el('i', { class: 'fa-solid fa-pen-to-square' }), 'لوحة المنيو المستقلة']),
        el('a', { class: 'btn small ghost', href: data.previewUrl || `/r/${tenant.id}`, target: '_blank', rel: 'noopener' }, [el('i', { class: 'fa-solid fa-arrow-up-right-from-square' }), 'فتح المنيو']),
        badge(data.published?.version ? `منشور v${data.published.version}` : 'لا نسخة منشورة', data.published?.version ? 'ok' : 'warn')
    ]));
    card.appendChild(el('div', { class: 'grid-2' }, [field('القالب', templateSelect), field('العنوان', headline), field('العنوان الفرعي', subheadline), field('رأس الصفحة', header), field('عرض الأصناف', products), field('السلة', cart)]));
    card.appendChild(el('h4', { text: 'الألوان' }));
    card.appendChild(el('div', { class: 'grid-2' }, Object.entries(colorInputs).map(([key, input]) => field(key, input))));
    card.appendChild(el('h4', { text: 'الظهور' }));
    card.appendChild(el('div', { class: 'feature-list' }, Object.entries(visibilityInputs).map(([key, input]) => el('label', { class: 'feature-item' }, [input, el('span', { text: { showOffers: 'العروض', showRestaurantInfo: 'معلومات المطعم', showSocialLinks: 'روابط التواصل', showSearch: 'البحث' }[key] })]))));
    card.appendChild(el('div', { class: 'hint', text: data.note || '' }));
    card.appendChild(el('div', { class: 'toolbar' }, [save]));
    main.appendChild(card);
}

// ---------------- الإضافات ----------------
function renderAddons(main, ctx) {
    main.appendChild(pageHead('الإضافات والميزات الاختيارية', 'كتالوج إضافات يفعّل ميزات الكتالوج لكل مطعم', [
        can(ctx, 'platform.addons.manage') ? button('إضافة جديدة', () => openAddonModal(ctx), 'gold', 'fa-plus') : null
    ]));
    const addons = ctx.state.addons || [];
    if (!addons.length) { main.appendChild(empty('لا إضافات معرفة بعد', 'fa-puzzle-piece')); return; }
    const cards = el('div', { class: 'cards' });
    for (const addon of addons) {
        cards.appendChild(el('div', { class: 'card' }, [
            el('div', { class: 'feature-item' }, [el('strong', { text: addon.name }), badge(addon.active === false ? 'معطّل' : 'متاح', addon.active === false ? 'default' : 'ok')]),
            el('div', { class: 'mono muted', text: `${addon.id} • ${addon.featureId}` }),
            el('p', { class: 'hint', text: addon.description || SYSTEMS[addon.featureId]?.description || '—' }),
            el('div', { class: 'value', text: money(addon.priceMinor, addon.currency) }),
            el('div', { class: 'toolbar', style: 'margin-top:12px' }, [
                can(ctx, 'platform.addons.manage') ? button('تعديل', () => openAddonModal(ctx, addon), 'ghost', 'fa-pen') : null,
                can(ctx, 'platform.addons.manage') ? button('تفعيل لمطعم', () => openAssignAddonModal(ctx, addon), 'primary', 'fa-check') : null
            ])
        ]));
    }
    main.appendChild(cards);
    if (ctx.state.tenants?.length) {
        const card = panel('حالة الإضافات لكل مطعم', 'التفعيل يضيف استثناء ميزة على المطعم');
        card.appendChild(table(['المطعم', 'الإضافات المفعّلة'], ctx.state.tenants.map(tenant => el('tr', {}, [
            el('td', { text: tenant.name || tenant.id }),
            el('td', { class: 'muted', text: Object.entries(tenant.addons || {}).filter(([, value]) => value.status === 'active').map(([id]) => id).join('، ') || '—' })
        ]))));
        main.appendChild(card);
    }
}

function openAddonModal(ctx, addon = null) {
    const addonId = el('input', { value: addon?.id || '', dir: 'ltr', ...(addon ? { readonly: true } : {}) });
    const name = el('input', { value: addon?.name || '' });
    const description = el('input', { value: addon?.description || '' });
    const feature = el('select', {}, SYSTEM_IDS.map(id => el('option', { value: id, ...(addon?.featureId === id ? { selected: true } : {}), text: `${SYSTEMS[id].label} (${id})` })));
    const price = el('input', { type: 'number', min: '0', value: String(addon?.priceMinor ?? 0) });
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: 'حفظ الإضافة' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformSaveAddon', { addon: { id: addonId.value.trim().toLowerCase(), name: name.value.trim(), description: description.value.trim(), featureId: feature.value, priceMinor: Number(price.value || 0) } });
            ctx.closeModal(); ctx.toast('حُفظت الإضافة'); await ctx.loadAll(); ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('h3', { text: addon ? `تعديل ${addon.name}` : 'إضافة جديدة' }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('المعرّف', addonId), field('الاسم', name), field('الميزة', feature), field('السعر (أغورة)', price), field('الوصف', description)]),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

function openAssignAddonModal(ctx, addon) {
    const tenant = el('select', {}, (ctx.state.tenants || []).map(t => el('option', { value: t.id, text: `${t.name} — ${t.id}` })));
    const enabled = el('input', { type: 'checkbox', checked: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: 'تطبيق' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformSetTenantAddon', { tenantId: tenant.value, addonId: addon.id, enabled: enabled.checked });
            ctx.closeModal(); ctx.toast('حُدّثت الإضافة'); await ctx.loadAll(); ctx.render();
        } catch (error) { ctx.toast(error.message, 'err'); }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('h3', { text: `تفعيل ${addon.name}` }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        field('المطعم', tenant),
        el('label', { class: 'feature-item' }, [enabled, el('span', { text: 'مفعّلة' })]),
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- الأجهزة ----------------
function renderDevices(main, ctx) {
    main.appendChild(pageHead('الأجهزة والتراخيص', 'أجهزة المطاعم المسجلة سحابياً وإلغاؤها الفوري'));
    const tenant = selectedTenant(ctx, 'devices');
    if (!tenant) { main.appendChild(empty('لا يوجد مطعم', 'fa-store')); return; }
    main.appendChild(tenantPicker(ctx, 'devices', () => ctx.render()));
    const data = cacheGet(ctx, 'devicesByTenant', tenant.id);
    if (!data) { ensure(ctx, 'devicesByTenant', tenant.id, 'platformListDevices'); main.appendChild(loadingPanel()); return; }
    if (data.error) { main.appendChild(errorPanel(data.error)); return; }
    const devices = data.devices || [];
    if (!devices.length) { main.appendChild(empty('لا أجهزة مسجلة لهذا المطعم', 'fa-mobile-screen')); return; }
    const card = panel('الأجهزة', `${devices.length} جهاز • ${devices.filter(d => d.status === 'active').length} نشط`);
    card.appendChild(table(['الجهاز', 'installationId', 'المنصة', 'آخر اتصال', 'الحالة', ''], devices.map(device => el('tr', {}, [
        el('td', {}, [el('strong', { text: device.name || device.deviceName || 'جهاز' }), el('div', { class: 'muted', text: device.appVersion || '—' })]),
        el('td', { class: 'mono muted', text: device.installationId }),
        el('td', { class: 'muted', text: device.platform || '—' }),
        el('td', { class: 'muted', text: fmtDate(device.lastSeenAt) }),
        el('td', {}, badge(device.status === 'revoked' ? 'ملغى' : 'نشط', device.status === 'revoked' ? 'danger' : 'ok')),
        el('td', {}, can(ctx, 'platform.devices.manage') && device.status !== 'revoked' ? button('إلغاء', async () => {
            if (!confirm('إلغاء الجهاز؟ سيصبح للقراءة فقط عند أول تجديد.')) return;
            try {
                await ctx.call('platformRevokeDevice', { tenantId: tenant.id, installationId: device.installationId, reason: 'إلغاء من لوحة المنصة' });
                delete ctx.state.devicesByTenant[tenant.id]; ctx.toast('أُلغي الجهاز'); ctx.render();
            } catch (error) { ctx.toast(error.message, 'err'); }
        }, 'danger', 'fa-ban') : null)
    ]))));
    main.appendChild(card);
}

// ---------------- التراخيص ----------------
function renderLicenses(main, ctx) {
    main.appendChild(pageHead('التراخيص', 'تمديد/إيقاف/تجديد — الترخيص التقني منفصل عن سجل الاشتراك والفوترة', [
        can(ctx, 'platform.license.manage') ? button('تجديد 30 يوماً للمنتهية', () => extendExpired(ctx), 'gold', 'fa-calendar-plus') : null
    ]));
    if (!(ctx.state.tenants || []).length) { main.appendChild(empty('لا مطاعم بعد', 'fa-store')); return; }
    const card = panel('تراخيص المطاعم', 'الترخيص منفصل عن اشتراك الفوترة');
    card.appendChild(table(['المطعم', 'البداية', 'النهاية', 'السماح', 'الحالة', ''], ctx.state.tenants.map(tenant => {
        const ends = tenant.license?.endsAt ? new Date(tenant.license.endsAt).getTime() : 0;
        const days = ends ? Math.ceil((ends - Date.now()) / 86400000) : null;
        return el('tr', {}, [
            el('td', {}, [el('strong', { text: tenant.name || tenant.id }), el('div', { class: 'mono muted', text: tenant.id })]),
            el('td', { class: 'muted', text: fmtDate(tenant.license?.startsAt) }),
            el('td', { class: 'muted', text: fmtDate(tenant.license?.endsAt) }),
            el('td', { class: 'muted', text: `${tenant.license?.graceDays ?? 7} يوم` }),
            el('td', {}, badge(tenant.status === 'suspended' ? 'موقوف' : days === null ? 'غير محدد' : days < 0 ? 'منتهٍ' : days <= 14 ? `${days} يوم` : 'نشط', tenant.status === 'suspended' || (days !== null && days < 0) ? 'danger' : days !== null && days <= 14 ? 'warn' : 'ok')),
            el('td', {}, can(ctx, 'platform.license.manage') ? button('تمديد', () => extendTenant(ctx, tenant), 'ghost', 'fa-calendar-plus') : null)
        ]);
    })));
    main.appendChild(card);
}

async function extendTenant(ctx, tenant) {
    const ends = new Date(Math.max(Date.now(), new Date(tenant.license?.endsAt || Date.now()).getTime()) + 30 * 86400000).toISOString();
    try {
        await ctx.call('platformSetLicense', { tenantId: tenant.id, license: { ...(tenant.license || {}), endsAt: ends, status: 'active' } });
        ctx.toast('مُدّد الترخيص 30 يوماً'); await ctx.loadAll(); ctx.render();
    } catch (error) { ctx.toast(error.message, 'err'); }
}
async function extendExpired(ctx) {
    for (const tenant of ctx.state.tenants.filter(t => t.license?.endsAt && new Date(t.license.endsAt).getTime() < Date.now())) {
        await extendTenant(ctx, tenant);
    }
}

// ---------------- الإصدارات ----------------
function renderReleases(main, ctx) {
    main.appendChild(pageHead('الإصدارات والتحديثات', 'نشر مركزي مع نسخة احتياطية ومنع التخفيض', [
        can(ctx, 'platform.versions.manage') ? button('نشر إصدار', () => openReleaseModal(ctx), 'gold', 'fa-cloud-arrow-up') : null
    ]));
    const releases = ctx.state.releases || [];
    if (!releases.length) { main.appendChild(empty('لا إصدارات منشورة بعد', 'fa-code-branch')); return; }
    const card = panel('سجل الإصدارات', 'كل نشر يسجّل الإصدار والقناة والمطاعم المتأثرة');
    card.appendChild(table(['الإصدار', 'القناة', 'الحالة', 'المطاعم', 'التاريخ', 'ملاحظات'], releases.map(release => el('tr', {}, [
        el('td', { class: 'mono', text: release.version }),
        el('td', {}, badge(CHANNELS[release.channel]?.label || release.channel, 'info')),
        el('td', {}, badge(release.status === 'published' ? 'منشور' : 'جزئي', release.status === 'published' ? 'ok' : 'warn')),
        el('td', { class: 'muted', text: `${release.upgradeCount ?? 0} / ${release.targetCount ?? 0}` }),
        el('td', { class: 'muted', text: fmtDate(release.createdAt) }),
        el('td', { class: 'muted', text: release.notes || '—' })
    ]))));
    main.appendChild(card);
}

function openReleaseModal(ctx) {
    const version = el('input', { dir: 'ltr', placeholder: '1.2.0' });
    const channel = el('select', {}, Object.entries(CHANNELS).map(([id, item]) => el('option', { value: id, text: item.label })));
    const notes = el('textarea', { rows: '2' });
    const targets = el('select', {}, [el('option', { value: 'all', text: 'كل المطاعم' }), ...(ctx.state.tenants || []).map(t => el('option', { value: t.id, text: t.name }))]);
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn gold', type: 'button', text: 'نشر' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformCreateRelease', { release: {
                version: version.value.trim(), channel: channel.value, notes: notes.value.trim(),
                tenantIds: targets.value === 'all' ? null : [targets.value]
            } });
            ctx.closeModal(); ctx.toast('نُشر الإصدار'); await ctx.loadAll(); ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('div', {}, [el('h3', { text: 'نشر إصدار مركزي' }), el('div', { class: 'sub', text: 'كل ترقية تتطلب نسخة احتياطية، ولا يمكن تخفيض الإصدار' })]), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('الإصدار', version), field('القناة', channel), field('النطاق', targets), field('ملاحظات', notes)]),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- الإشعارات ----------------
function renderNotifications(main, ctx) {
    main.appendChild(pageHead('مركز الإشعارات', 'تنبيهات المنصة والمطاعم مع حالة قراءة لكل مسؤول', [
        can(ctx, 'platform.notifications.manage') ? button('إشعار جديد', () => openNotificationModal(ctx), 'gold', 'fa-bell') : null
    ]));
    const alerts = ctx.state.saas?.alerts || [];
    if (alerts.length) {
        const card = panel('تنبيهات مشتقة', 'تُحسب من التراخيص والفواتير والفروع والمستخدمين');
    card.appendChild(el('div', { class: 'hint', text: 'الإشعارات داخل لوحة المنصة فقط — لا تُرسل بريداً أو SMS تلقائياً، فلا توجد تكلفة خارجية.' }));
        card.appendChild(el('div', { class: 'feature-list' }, alerts.map(alert => el('div', { class: `feature-item alert ${alert.severity}` }, [
            el('i', { class: `fa-solid ${alert.severity === 'critical' ? 'fa-circle-exclamation' : alert.severity === 'warning' ? 'fa-triangle-exclamation' : 'fa-circle-info'}` }),
            el('div', {}, [el('strong', { text: alert.title }), el('div', { class: 'muted', text: alert.message })]),
            alert.tenantId ? badge(alert.tenantId, 'info') : null
        ]))));
        main.appendChild(card);
    }
    const notes = ctx.state.notifications || [];
    if (!notes.length) { main.appendChild(empty('لا إشعارات يدوية بعد', 'fa-bell-slash')); return; }
    const card = panel('الإشعارات', `${notes.filter(n => !n.read).length} غير مقروء`);
    card.appendChild(table(['النوع', 'العنوان', 'الجمهور', 'التاريخ', 'الحالة', ''], notes.map(note => el('tr', {}, [
        el('td', {}, badge({ info: 'معلومة', warning: 'تحذير', critical: 'حرج', success: 'نجاح' }[note.type] || note.type, note.type === 'critical' ? 'danger' : note.type === 'warning' ? 'warn' : note.type === 'success' ? 'ok' : 'info')),
        el('td', {}, [el('strong', { text: note.title }), el('div', { class: 'muted', text: note.message })]),
        el('td', { class: 'muted', text: note.audience === 'tenant' ? note.tenantId : 'الكل' }),
        el('td', { class: 'muted', text: fmtDate(note.createdAt) }),
        el('td', {}, badge(note.read ? 'مقروء' : 'جديد', note.read ? 'default' : 'accent')),
        el('td', {}, !note.read ? button('تعليم كمقروء', async () => {
            try { await ctx.call('platformMarkNotificationRead', { notificationId: note.id }); await ctx.loadAll(); ctx.render(); }
            catch (error) { ctx.toast(error.message, 'err'); }
        }, 'ghost', 'fa-check') : null)
    ]))));
    main.appendChild(card);
}

function openNotificationModal(ctx) {
    const type = el('select', {}, [['info', 'معلومة'], ['warning', 'تحذير'], ['critical', 'حرج'], ['success', 'نجاح']].map(([id, label]) => el('option', { value: id, text: label })));
    const title = el('input');
    const message = el('textarea', { rows: '3' });
    const audience = el('select', {}, [['all', 'كل المسؤولين'], ['tenant', 'مطعم محدد']]);
    const tenant = el('select', { disabled: true }, (ctx.state.tenants || []).map(t => el('option', { value: t.id, text: t.name })));
    audience.addEventListener('change', () => { tenant.disabled = audience.value !== 'tenant'; });
    const error = el('div', { class: 'err', hidden: true });
    const save = el('button', { class: 'btn primary', type: 'button', text: 'إرسال' });
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            await ctx.call('platformCreateNotification', { notification: { type: type.value, title: title.value.trim(), message: message.value.trim(), audience: audience.value, tenantId: audience.value === 'tenant' ? tenant.value : null } });
            ctx.closeModal(); ctx.toast('أُرسل الإشعار'); await ctx.loadAll(); ctx.render();
        } catch (error_) { error.textContent = error_.message; error.hidden = false; }
        finally { save.disabled = false; }
    });
    ctx.openModal(el('div', { class: 'modal' }, [
        el('div', { class: 'modal-head' }, [el('h3', { text: 'إشعار جديد' }), el('button', { class: 'icon-btn', 'data-close': true }, '✕')]),
        el('div', { class: 'grid-2' }, [field('النوع', type), field('الجمهور', audience), field('المطعم', tenant), field('العنوان', title)]),
        field('النص', message),
        error,
        el('div', { class: 'toolbar' }, [save])
    ]));
}

// ---------------- التشغيل ----------------
function renderOps(main, ctx) {
    main.appendChild(pageHead('التشغيل وإدارة المنصة', 'مؤشرات حقيقية وروابط تشغيلية — لا نشر Firebase من الواجهة'));
    const totals = ctx.state.saas?.totals || {};
    main.appendChild(el('div', { class: 'cards' }, [
        el('div', { class: 'card kpi' }, [el('div', { class: 'label', text: 'إصدار المنصة' }), el('div', { class: 'value', text: ctx.state.saas?.version || '—' })]),
        el('div', { class: 'card kpi ok' }, [el('div', { class: 'label', text: 'مطاعم نشطة' }), el('div', { class: 'value', text: String(totals.activeTenants ?? 0) })]),
        el('div', { class: 'card kpi' }, [el('div', { class: 'label', text: 'فروع' }), el('div', { class: 'value', text: String(totals.branches ?? 0) })]),
        el('div', { class: 'card kpi' }, [el('div', { class: 'label', text: 'مستخدمون' }), el('div', { class: 'value', text: String(totals.users ?? 0) })])
    ]));
    const card = panel('أدلة التشغيل', 'المصدر النهائي هو docs/ في المستودع');
    const links = [
        ['RUNBOOKS', 'سيناريوهات التشغيل والاستجابة'],
        ['DISASTER_RECOVERY', 'التعافي من الكوارث'],
        ['BACKUP_AND_RESTORE', 'النسخ والاستعادة'],
        ['SECURITY_MODEL', 'نموذج الأمان'],
        ['WINDOWS_INSTALLATION', 'تثبيت ويندوز'],
        ['FEATURE_COMPLETION_MATRIX', 'حالة الميزات']
    ];
    card.appendChild(el('div', { class: 'feature-list' }, links.map(([name, label]) => el('a', { class: 'feature-item', href: `../docs/${name}.md`, target: '_blank', rel: 'noopener' }, [
        el('i', { class: 'fa-solid fa-book' }),
        el('div', {}, [el('strong', { text: name }), el('div', { class: 'muted', text: label })])
    ]))));
    main.appendChild(card);
    const checklist = panel('فحص سريع', 'بنود يجب أن تبقى صفرية قبل التسليم');
    const checks = [
        ['مطاعم بلا مالك', totals.tenantsWithoutOwner ?? 0],
        ['مطاعم بلا فرع نشط', totals.tenantsWithoutActiveBranch ?? 0],
        ['فواتير متأخرة غير معالجة', totals.overdueInvoices ?? 0]
    ];
    checklist.appendChild(el('div', { class: 'feature-list' }, checks.map(([label, count]) => el('div', { class: 'feature-item' }, [
        badge(String(count), count ? 'danger' : 'ok'),
        el('span', { text: label })
    ]))));
    main.appendChild(checklist);
}

// ---------------- Router ----------------
export function renderSaasPage(main, route, ctx) {
    if (route === 'onboarding') renderOnboarding(main, ctx);
    else if (route === 'branches') renderBranches(main, ctx);
    else if (route === 'users') renderUsers(main, ctx);
    else if (route === 'subscriptions') renderSubscriptions(main, ctx);
    else if (route === 'billing') renderBilling(main, ctx);
    else if (route === 'templates') renderTemplates(main, ctx);
    else if (route === 'menu') renderMenuStudio(main, ctx);
    else if (route === 'addons') renderAddons(main, ctx);
    else if (route === 'devices') renderDevices(main, ctx);
    else if (route === 'licenses') renderLicenses(main, ctx);
    else if (route === 'releases') renderReleases(main, ctx);
    else if (route === 'notifications') renderNotifications(main, ctx);
    else if (route === 'ops') renderOps(main, ctx);
    else return false;
    return true;
}
