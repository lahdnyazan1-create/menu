// ============================================================
//  الإعدادات — بيانات المنشأة، الاشتراك، النطاقات، الفريق، البيانات
// ============================================================
import { subscriptionState, checkLimit, LIMIT_LABELS } from '../../domain/subscription.js';
import { isValidHostname, normalizeHostname } from '../../core/id.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, progressBar, infoBanner } from '../components.js';
import { bindActs } from '../dom.js';
import { formatDate } from '../../core/dates.js';

const ROLE_LABELS = {
    owner: 'مالك',
    manager: 'مدير',
    accountant: 'محاسب',
    cashier: 'كاشير',
    inventory: 'أمين مخزن',
    kitchen: 'مطبخ',
    driver: 'سائق',
    waiter: 'نادل'
};

export default {
    title: 'الإعدادات',
    subtitle: 'بيانات المنشأة، الفريق، الصلاحيات، والنسخ الاحتياطي',

    render(ctx) {
        const state = ctx.state;
        const isLocal = ['local', 'desktop'].includes(ctx.app?.context?.edition);
        const isDesktop = ctx.app?.context?.edition === 'desktop';
        const tab = ctx.vs.tab || 'business';
        const sub = subscriptionState(state.subscription, new Date());
        const plan = sub.plan;

        ctx.vs.pageActions = [
            button({ label: 'تصدير البيانات', act: 'export-data', tone: 'ghost', icon: 'download' })
        ].join('');

        const cards = isLocal
            ? `${kpiCard({ label: 'النسخة', value: 'محلية دائمة', icon: 'hard-drive', tone: 'accent', hint: 'بلا اشتراك أو إنترنت' })}
            ${kpiCard({ label: 'الأصناف', value: num(state.products.length), icon: 'utensils', hint: `${num(state.categories.length)} تصنيف` })}
            ${kpiCard({ label: 'الفريق', value: num(state.members.length), icon: 'users', tone: 'info', hint: 'حسابات محلية' })}
            ${kpiCard({ label: 'حجم البيانات', value: `${(JSON.stringify(state).length / 1024).toFixed(0)} KB`, icon: 'database', hint: 'على هذا الجهاز فقط' })}`
            : `${kpiCard({ label: 'الخطة الحالية', value: plan.name, icon: 'crown', tone: 'accent', hint: `${sub.label}${sub.daysLeft != null ? ` • ${sub.daysLeft} يوم` : ''}` })}
            ${kpiCard({ label: 'الفروع المستخدمة', value: `${num(state.branches.length)} / ${num(plan.limits.branches)}`, icon: 'code-branch', tone: state.branches.length >= plan.limits.branches ? 'warn' : 'default', hint: 'حد الفروع في الخطة' })}
            ${kpiCard({ label: 'المستخدمون', value: `${num(state.members.length)} / ${num(plan.limits.users)}`, icon: 'users', tone: 'info', hint: 'حسابات الفريق' })}
            ${kpiCard({ label: 'النطاقات المخصصة', value: num(state.domains.length), icon: 'globe', hint: `${num(state.domains.filter(d => d.status === 'verified').length)} مفعّل` })}`;

        return `
        <div class="grid grid-4">
            ${cards}
        </div>

        ${panel({
            className: 'mt-16',
            title: isLocal ? 'إعدادات النسخة المحلية' : 'إعدادات المنصة',
            body: tabs({
                items: isLocal
                    ? [
                        { id: 'business', label: 'بيانات المنشأة', icon: 'store' },
                        { id: 'staff', label: 'الفريق والصلاحيات', count: state.members.length, icon: 'users-gear' },
                        { id: 'data', label: 'النسخ الاحتياطي', icon: 'database' }
                    ]
                    : [
                        { id: 'business', label: 'بيانات المنشأة', icon: 'store' },
                        { id: 'subscription', label: 'الاشتراك والخطة', icon: 'crown' },
                        { id: 'domains', label: 'النطاقات', count: state.domains.length, icon: 'globe' },
                        { id: 'staff', label: 'الفريق والصلاحيات', count: state.members.length, icon: 'users-gear' },
                        { id: 'devices', label: 'الأجهزة', icon: 'mobile-screen' },
                        { id: 'data', label: 'البيانات والتدقيق', icon: 'database' }
                    ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, state, sub, plan, isLocal })
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();

        bindActs(root, {
            tab: el => {
                ctx.vs.tab = el.dataset.tab;
                ctx.app.rerender();
            },
            'save-business': () => {
                const form = root.querySelector('#businessForm');
                if (!form) return;
                const d = Object.fromEntries(new FormData(form).entries());
                ctx.actions.saveTenantInfo({
                    name: d.name,
                    tagline: d.tagline,
                    phone: d.phone,
                    whatsapp: d.whatsapp,
                    address: d.address
                });
                ctx.actions.saveSettings({
                    currency: d.currency,
                    vatRate: Number(d.vatRate) || 0,
                    taxMode: d.taxMode,
                    roundTo: Math.round((Number(d.roundTo) || 0) * 100),
                    serviceChargePct: Number(d.serviceChargePct) || 0,
                    inventory: { ...(ctx.settings.inventory || {}), leadTimeDays: Number(d.leadTimeDays) || 3, safetyDays: Number(d.safetyDays) || 2 },
                    receipt: { header: d.receiptHeader, footer: d.receiptFooter, showVat: true }
                });
            },
            'add-domain': () => {
                const input = root.querySelector('[name=newDomain]');
                const host = String(input?.value || '').trim();
                if (!host) return ctx.app.toast('أدخل النطاق', 'warn');
                if (!isValidHostname(normalizeHostname(host))) return ctx.app.toast('صيغة النطاق غير صحيحة', 'danger');
                ctx.actions.addDomain(host);
                if (input) input.value = '';
            },
            verify: el => ctx.actions.verifyDomain(el.dataset.host),
            'remove-domain': el => {
                ctx.app.openModal({
                    title: 'حذف النطاق',
                    size: 'narrow',
                    body: `<p class="notice">سيتم إيقاف توجيه <b class="mono">${esc(el.dataset.host)}</b> إلى المطعم. لا يمكن التراجع إلا بإضافته من جديد.</p>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">حذف</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: () => {
                                ctx.actions.removeDomain(el.dataset.host);
                                ctx.app.closeModal();
                            }
                        });
                    }
                });
            },
            'devices-refresh': () => loadDevices(ctx, root),
            'add-device': () => openAddDevice(ctx, () => loadDevices(ctx, root)),
            'revoke-device': el => openRevokeDevice(ctx, el.dataset.id, el.dataset.name, () => loadDevices(ctx, root)),
            'rotate-device': () => openRotateDevice(ctx, () => loadDevices(ctx, root)),
            'copy-device-key': el => copyDeviceKey(el),
            'add-member': () => openMemberForm(ctx),
            'edit-member': el => openMemberForm(ctx, el.dataset.id),
            'toggle-member': el => ctx.actions.toggleMember(el.dataset.id),
            'export-data': () => ctx.actions.exportData(),
            'import-data': () => {
                const input = root.querySelector('#importFile');
                input?.click();
            },
            'create-backup': async () => {
                const backup = await ctx.actions.createBackup();
                if (backup) await loadBackups(ctx, root);
            },
            'refresh-backups': () => loadBackups(ctx, root),
            'verify-backup': el => ctx.actions.verifyBackup(el.dataset.name),
            'restore-backup': el => {
                const name = el.dataset.name;
                const confirmed = typeof globalThis.confirm === 'function'
                    ? globalThis.confirm(`استعادة النسخة ${name}؟ ستُنشأ نسخة أمان من الحالة الحالية أولاً.`)
                    : false;
                if (confirmed) ctx.actions.restoreBackup(name);
            },
        });

        if ((ctx.vs.tab || 'business') === 'devices') loadDevices(ctx, root);
        const localEdition = ['local', 'desktop'].includes(ctx.app?.context?.edition);
        if ((ctx.vs.tab || 'business') === 'data' && ctx.app.transport && localEdition) loadBackups(ctx, root);

        const importFile = root.querySelector('#importFile');
        if (importFile) {
            importFile.addEventListener('change', async () => {
                const file = importFile.files?.[0];
                if (!file) return;
                const text = await file.text();
                ctx.actions.importData(text);
            });
        }
    }
};

function backupListMarkup(backups) {
    if (!Array.isArray(backups)) return '<div class="notice">جارٍ تحميل النسخ…</div>';
    if (!backups.length) return '<div class="notice">لا توجد نسخ بعد. أنشئ أول نسخة قبل أي تحديث أو ترحيل.</div>';
    return table({
        columns: [
            { label: 'النسخة', render: b => `<span class="mono small">${esc(b.name)}</span>${b.integrity === 'ok' ? ' ' + badge('سليمة', 'ok') : ''}` },
            { label: 'التاريخ', render: b => `<span class="small">${formatDate(b.at, { withTime: true })}</span>` },
            { label: 'الحجم', render: b => `<span class="small">${Math.max(1, Math.round((b.size || 0) / 1024)).toLocaleString('en-US')} KB</span>` },
            { label: 'SHA-256', render: b => `<span class="mono small">${esc(String(b.checksum || '—').slice(0, 12))}</span>` },
            {
                label: 'إجراءات',
                render: b => `<div class="row">
                    <button class="btn ghost" data-act="verify-backup" data-name="${esc(b.name)}"><i class="fa-solid fa-shield-halved"></i> تحقق</button>
                    <button class="btn ghost" data-act="restore-backup" data-name="${esc(b.name)}"><i class="fa-solid fa-clock-rotate-left"></i> استعادة</button>
                </div>`
            }
        ],
        rows: backups,
        emptyText: 'لا نسخ'
    });
}

async function loadBackups(ctx, root) {
    const container = root?.querySelector?.('#backupPanel');
    if (container) container.innerHTML = '<div class="notice">جارٍ تحميل النسخ…</div>';
    const backups = await ctx.actions.loadBackups();
    ctx.vs.backups = backups;
    if (container) {
        container.innerHTML = backupListMarkup(backups);
        bindActs(container, {
            'verify-backup': el => ctx.actions.verifyBackup(el.dataset.name),
            'restore-backup': el => {
                const name = el.dataset.name;
                const confirmed = typeof globalThis.confirm === 'function'
                    ? globalThis.confirm(`استعادة النسخة ${name}؟ ستُنشأ نسخة أمان من الحالة الحالية أولاً.`)
                    : false;
                if (confirmed) ctx.actions.restoreBackup(name);
            }
        });
    }
    return backups;
}

function openMemberForm(ctx, memberId = null) {
    const state = ctx.app.store.getState();
    const member = memberId ? state.members.find(m => m.id === memberId) : null;
    ctx.app.openModal({
        title: member ? `تعديل ${member.name}` : 'عضو فريق جديد',
        body: `<div class="form-grid">
            <label class="field"><span class="field-label">الاسم</span><input name="name" value="${esc(member?.name || '')}"></label>
            <label class="field"><span class="field-label">البريد الإلكتروني</span><input name="email" dir="ltr" value="${esc(member?.email || '')}"></label>
            <label class="field"><span class="field-label">الدور</span><select name="role">
                ${Object.entries(ROLE_LABELS).map(([id, label]) => `<option value="${id}" ${member?.role === id ? 'selected' : ''}>${label}</option>`).join('')}
            </select></label>
            <label class="field"><span class="field-label">الفروع المسموحة</span>
                <select name="branchIds" multiple size="3">${state.branches.map(b => `<option value="${b.id}" ${(member?.branchIds || []).includes(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        </div>
        <div class="notice mt-16">الصلاحيات تُطبَّق في قواعد Firestore: كل دور يرى فقط ما يحتاجه. المدير لا يرى الفواتير المالية للفروع الأخرى.</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                save: () => {
                    const el = modalRoot;
                    const data = {
                        name: el.querySelector('[name=name]').value,
                        email: el.querySelector('[name=email]').value,
                        role: el.querySelector('[name=role]').value,
                        branchIds: [...el.querySelector('[name=branchIds]').selectedOptions].map(o => o.value)
                    };
                    if (!data.name) return ctx.app.toast('الاسم مطلوب', 'warn');
                    ctx.actions.saveMember(member ? { ...data, id: member.id } : data);
                    ctx.app.closeModal();
                }
            });
        }
    });
}

function renderTab(ctx, { tab, state, sub, plan, isLocal = false }) {
    if (tab === 'subscription') {
        const limitRows = Object.entries(LIMIT_LABELS).slice(0, 4).map(([key, label]) => {
            const used = key === 'branches' ? state.branches.length : key === 'users' ? state.members.length : key === 'products' ? state.products.length : state.sales.length;
            const limit = plan.limits[key];
            const check = checkLimit(plan.id, key, used);
            return `<div><div class="row between"><span class="notice">${label}</span><span class="small"><b>${num(used)}</b> / ${num(limit)}</span></div>${progressBar(check.pct, { tone: check.exceeded ? 'danger' : check.nearLimit ? 'warn' : 'ok' })}</div>`;
        }).join('');
        return `<div class="stack">
            ${panel({
                title: 'خطتك الحالية',
                subtitle: plan.tagline,
                actions: badge(sub.label, sub.active ? 'ok' : 'danger'),
                body: `<div class="stack">
                    <div class="row between"><span class="notice">الباقة</span><b>${esc(plan.name)}</b></div>
                    <div class="row between"><span class="notice">حالة الترخيص</span><b>${esc(sub.label)}</b></div>
                    ${limitRows}
                </div>`
            })}
            ${infoBanner({
                icon: 'hand-holding-dollar',
                title: 'الاشتراكات تُدار يدوياً',
                text: 'يتواصل مالك المنصة مع المطعم لتجديد الاشتراك أو تعديل الباقة. لا توجد بوابة دفع إلكترونية داخل النظام، والتحصيل نقدي أو خارجي.',
                tone: 'info'
            })}
        </div>`;
    }

    if (tab === 'domains') {
        return `<div class="stack">
            ${infoBanner({
                icon: 'globe',
                title: 'نطاقك الخاص لمطعمك',
                text: 'اربط نطاقاً مثل menu.restaurant.com لصفحة المنيو ولوحة الطلبات. SSL يُصدر تلقائياً بعد التحقق من DNS.',
                tone: 'info'
            })}
            <div class="row">
                <div class="field" style="flex:1"><span class="field-label">نطاق جديد</span>
                    <input name="newDomain" placeholder="menu.example.com" dir="ltr"></div>
                <div class="field" style="flex:1"><span class="field-label">نطاق المنصة الحالي</span>
                    <input value="${esc(state.tenant?.slug || '')}.lamsa.app" dir="ltr" readonly></div>
                <button class="btn primary" data-act="add-domain" style="align-self:flex-end">إضافة النطاق</button>
            </div>
            ${table({
                columns: [
                    { label: 'النطاق', render: d => `<div class="cell-main mono">${esc(d.host)}</div><span class="cell-sub">${d.addedAt ? formatDate(d.addedAt) : ''}</span>` },
                    { label: 'SSL', align: 'center', render: d => badge(d.ssl === 'active' ? 'مفعّل' : 'قيد الإصدار', d.ssl === 'active' ? 'ok' : 'warn') },
                    { label: 'الحالة', align: 'center', render: d => badge(d.status === 'verified' ? 'موثّق' : 'بانتظار DNS', d.status === 'verified' ? 'ok' : 'warn') },
                    { label: 'أساسي', align: 'center', render: d => d.primary ? badge('أساسي', 'accent') : '—' },
                    { label: '', align: 'left', render: d => `<div class="actions">
                        ${d.status !== 'verified' ? `<button class="btn sm primary" data-act="verify" data-host="${esc(d.host)}">تحقق الآن</button>` : ''}
                        <button class="icon-btn danger ghost" data-act="remove-domain" data-host="${esc(d.host)}" title="حذف"><i class="fa-solid fa-trash"></i></button>
                    </div>` }
                ],
                rows: state.domains,
                emptyText: 'لا نطاقات مخصصة'
            })}
            ${panel({
                title: 'سجلات DNS المطلوبة',
                subtitle: 'أضفها عند مزوّد النطاق ثم اضغط «تحقق الآن»',
                body: `<div class="table-wrap"><table class="tbl">
                    <thead><tr><th>النوع</th><th>الاسم</th><th>القيمة</th><th>TTL</th></tr></thead>
                    <tbody>
                        <tr><td>A</td><td class="mono">menu</td><td class="mono">199.36.158.100</td><td>3600</td></tr>
                        <tr><td>TXT</td><td class="mono">_lamsa-verify.menu</td><td class="mono">lamsa=${esc(state.tenant?.slug || 'tenant')}</td><td>3600</td></tr>
                        <tr><td>CNAME</td><td class="mono">www</td><td class="mono">${esc(state.tenant?.slug || 'tenant')}.lamsa.app</td><td>3600</td></tr>
                    </tbody></table></div>
                <div class="notice mt-16">في الإنتاج تُدار النطاقات عبر Firebase Hosting Custom Domains API + فحص دوري للحالة.</div>`
            })}
        </div>`;
    }

    if (tab === 'staff') {
        return `<div class="toolbar"><span class="notice">${num(state.members.length)} عضو • الأدوار تتحكم بما يظهر في لوحة المدير</span>
            <button class="btn sm primary" data-act="add-member" style="margin-inline-start:auto"><i class="fa-solid fa-user-plus"></i> عضو جديد</button></div>
            ${table({
                columns: [
                    { label: 'العضو', render: m => `<div class="cell-main">${esc(m.name)}</div><span class="cell-sub">${esc(m.email || '')}</span>` },
                    { label: 'الدور', align: 'center', render: m => badge(ROLE_LABELS[m.role] || m.role, m.role === 'owner' ? 'accent' : 'info') },
                    { label: 'الفروع', render: m => (m.branchIds || []).length ? (m.branchIds || []).map(id => state.branches.find(b => b.id === id)?.code || id).join(' • ') : 'كل الفروع' },
                    { label: 'الحالة', align: 'center', render: m => badge(m.active === false ? 'موقوف' : 'نشط', m.active === false ? 'danger' : 'ok') },
                    { label: '', align: 'left', render: m => `<div class="actions">
                        <button class="icon-btn ghost" data-act="edit-member" data-id="${m.id}" title="تعديل"><i class="fa-solid fa-pen"></i></button>
                        ${m.role !== 'owner' ? `<button class="btn sm ghost" data-act="toggle-member" data-id="${m.id}">${m.active === false ? 'تفعيل' : 'إيقاف'}</button>` : ''}
                    </div>` }
                ],
                rows: state.members,
                emptyText: 'لا أعضاء'
            })}
            <div class="grid grid-3 mt-16">
                ${Object.entries(ROLE_LABELS).slice(0, 6).map(([id, label]) => `<div class="panel"><div class="panel-body">
                    <b style="font-size:0.82rem">${label}</b>
                    <p class="notice">${roleScope(id)}</p>
                </div></div>`).join('')}
            </div>`;
    }

    if (tab === 'devices') {
        if (!ctx.app.transport) {
            return infoBanner({
                icon: 'mobile-screen',
                title: 'إدارة الأجهزة تعمل مع خدمة المطعم',
                text: 'هذه الصفحة تحتاج اتصالاً مباشراً بخدمة المطعم (وضع «محلي متصل»). بعد الاتصال تظهر هنا كل الأجهزة، آخر اتصال لكل جهاز، إصدار التطبيق، وإمكانية الإلغاء الفوري.'
            });
        }
        return `<div class="stack">
            ${infoBanner({
                icon: 'shield-halved',
                title: 'كل جهاز يملك مفتاحاً خاصاً وقابلاً للإلغاء',
                text: 'الحد الأقصى للأجهزة يأتي من اشتراكك ويُفرض على السيرفر. إلغاء جهاز يوقف اتصاله فوراً حتى لو بقي مفتاحه محفوظاً على الجهاز.'
            })}
            <div id="devicesPanel"><div class="notice">جارٍ تحميل الأجهزة…</div></div>
        </div>`;
    }

    if (tab === 'data') {
        const audit = (state.auditLog || []).slice(0, 40);
        const canServiceBackup = Boolean(ctx.app.transport) && isLocal;
        const isDesktop = ctx.app?.context?.edition === 'desktop';
        return `<div class="stack">
            ${canServiceBackup ? panel({
                title: 'نسخ SQLite الاحتياطية',
                subtitle: 'نسخة قاعدة البيانات الكاملة مع بصمة SHA-256 وفحص سلامة',
                body: `<div class="row between">
                    <div><b>إنشاء نسخة الآن</b><p class="notice">تُنشئ الخدمة المحلية نسخة متسقة من قاعدة SQLite، تتحقق منها، وتسجّلها في سجل التدقيق.</p></div>
                    <div class="row">
                        <button class="btn ghost" data-act="refresh-backups"><i class="fa-solid fa-rotate"></i> تحديث</button>
                        <button class="btn primary" data-act="create-backup"><i class="fa-solid fa-database"></i> إنشاء نسخة</button>
                    </div>
                </div>
                <div class="divider"></div>
                <div id="backupPanel">${backupListMarkup(ctx.vs.backups)}</div>`
            }) : infoBanner({
                icon: 'database',
                title: 'النسخ الاحتياطي الكامل يعمل مع الخدمة المحلية',
                text: 'نسخة SQLite الكاملة تُنشأ من خدمة المطعم المحلية. في الوضع السحابي استخدم تصدير JSON أدناه، وهو ليس نسخة قاعدة بيانات كاملة.'
            })}
            ${panel({
                title: 'بيانات JSON الأساسية (استيراد/تصدير)',
                subtitle: 'نقل بيانات الأصناف والوصفات والعملاء فقط — ليس نسخة SQLite كاملة',
                body: `<div class="row between">
                    <div><b>تصدير بيانات JSON</b><p class="notice">ملف إصدار 2 يضم البيانات الأساسية فقط (فروع/تصنيفات/أصناف/مواد/وصفات/موردون/عملاء/كوبونات/سائقون). لا يضم المبيعات أو القيود أو الترخيص أو الأجهزة، ولا يصلح بديلاً عن نسخة SQLite.</p></div>
                    <button class="btn ghost" data-act="export-data"><i class="fa-solid fa-download"></i> تصدير JSON</button>
                </div>
                <div class="divider"></div>
                <div class="row between">
                    <div><b>استيراد بيانات JSON</b><p class="notice">معاينة صارمة ← نسخة SQLite موثقة ← تطبيق ذرّي. لا يستبدل قاعدة البيانات ولا يعيد الأجهزة أو الجلسات.</p></div>
                    <div>
                        <input type="file" id="importFile" accept="application/json" class="hidden">
                        <button class="btn ghost" data-act="import-data"><i class="fa-solid fa-upload"></i> اختيار ملف JSON</button>
                    </div>
                </div>
`
            })}
            ${panel({
                title: 'سجل التدقيق',
                subtitle: 'آخر العمليات الحساسة',
                body: table({
                    columns: [
                        { label: 'الوقت', render: a => `<span class="small">${formatDate(a.at, { withTime: true })}</span>` },
                        { label: 'الإجراء', render: a => badge(a.action, 'info') },
                        { label: 'الكيان', render: a => `<span class="mono small">${esc(a.entity || '')}</span>` },
                        { label: 'بواسطة', render: a => esc(a.by || 'النظام') },
                        { label: 'التفاصيل', render: a => `<span class="small muted">${esc(a.detail || '')}</span>` }
                    ],
                    rows: audit,
                    emptyText: 'لا سجلات'
                })
            })}
            <div class="banner info"><i class="fa-solid fa-database"></i><div class="banner-text">
                <b>حجم بيانات التشغيل ${(JSON.stringify(state).length / 1024).toFixed(0)} KB</b>
                <p>${isDesktop
                    ? 'النسخة المكتبية تحفظ كل شيء في قاعدة SQLite داخل مجلد بيانات التطبيق على هذا الجهاز. صدّر نسخة احتياطية بانتظام واحفظها خارج الجهاز.'
                    : isLocal
                        ? 'النسخة المحلية تحفظ كل شيء داخل هذا المتصفح (IndexedDB). صدّر نسخة احتياطية بانتظام واحفظها خارج الجهاز.'
                        : `النسخة السحابية تخزّن كل مجموعة في Firestore تحت <span class="mono">tenants/${esc(state.tenant?.slug || '')}/…</span> مع فهارس جاهزة.`}</p>
            </div></div>
        </div>`;
    }

    // business
    const receipt = ctx.settings.receipt || {};
    return `<form id="businessForm">
        <div class="grid grid-2">
            ${panel({
                title: 'بيانات المنشأة',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">اسم المطعم</span><input name="name" value="${esc(state.tenant?.name || '')}"></label>
                    <label class="field"><span class="field-label">الوصف / الشعار</span><input name="tagline" value="${esc(state.tenant?.tagline || '')}"></label>
                    <label class="field"><span class="field-label">الهاتف</span><input name="phone" dir="ltr" value="${esc(state.tenant?.phone || '')}"></label>
                    <label class="field"><span class="field-label">واتساب</span><input name="whatsapp" dir="ltr" value="${esc(state.tenant?.whatsapp || '')}"></label>
                    <label class="field" style="grid-column:span 2"><span class="field-label">العنوان</span><input name="address" value="${esc(state.tenant?.address || '')}"></label>
                </div>`
            })}
            ${panel({
                title: 'الضرائب والأسعار',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">العملة</span><select name="currency">
                        ${['ILS', 'JOD', 'SAR', 'AED', 'USD', 'EUR'].map(c => `<option value="${c}" ${ctx.settings.currency === c ? 'selected' : ''}>${c}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">نسبة الضريبة %</span><input name="vatRate" type="number" min="0" max="30" step="0.1" value="${ctx.settings.vatRate}"></label>
                    <label class="field"><span class="field-label">طريقة الضريبة</span><select name="taxMode">
                        <option value="inclusive" ${ctx.settings.taxMode === 'inclusive' ? 'selected' : ''}>مشمولة في السعر</option>
                        <option value="exclusive" ${ctx.settings.taxMode === 'exclusive' ? 'selected' : ''}>تُضاف على السعر</option>
                    </select></label>
                    <label class="field"><span class="field-label">تقريب الإجمالي (عملة)</span><input name="roundTo" type="number" min="0" step="0.05" value="${(ctx.settings.roundTo / 100).toFixed(2)}"></label>
                    <label class="field"><span class="field-label">خدمة %</span><input name="serviceChargePct" type="number" min="0" max="30" step="0.5" value="${ctx.settings.serviceChargePct}"></label>
                </div>`
            })}
            ${panel({
                title: 'المخزون والتوريد',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">فترة التوريد (أيام)</span><input name="leadTimeDays" type="number" min="0" max="60" value="${ctx.settings.inventory?.leadTimeDays || 3}"></label>
                    <label class="field"><span class="field-label">أيام مخزون الأمان</span><input name="safetyDays" type="number" min="0" max="30" value="${ctx.settings.inventory?.safetyDays || 2}"></label>
                </div>
                <div class="notice mt-16">تُستخدم هذه القيم في تنبيهات إعادة الطلب والتوقعات.</div>`
            })}
            ${panel({
                title: 'إيصال الطباعة',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">ترويسة الإيصال</span><input name="receiptHeader" value="${esc(receipt.header || '')}"></label>
                    <label class="field"><span class="field-label">تذييل الإيصال</span><input name="receiptFooter" value="${esc(receipt.footer || '')}"></label>
                </div>
                <div class="notice mt-16">العنوان والهاتف يظهران أيضاً في صفحة المنيو العامة.</div>`
            })}
        </div>
        <div class="row mt-16">
            <button type="button" class="btn primary" data-act="save-business"><i class="fa-solid fa-floppy-disk"></i> حفظ الإعدادات</button>
            <span class="notice">تُطبَّق التغييرات فوراً على نقطة البيع والتقارير.</span>
        </div>
    </form>`;
}

function roleScope(role) {
    return {
        owner: 'كل شيء: المطاعم، الحسابات، الفوترة، الإعدادات المتقدمة.',
        manager: 'كل عمليات مطعمه: البيع، المخزون، الفريق، التقارير.',
        accountant: 'الدفاتر المالية، الضريبة، الاسترداد، وتقارير التكلفة.',
        cashier: 'نقطة البيع وورديته فقط، بدون رؤية الهوامش أو الأرباح.',
        inventory: 'المخزون وأوامر الشراء والجرد وتكاليف المواد.',
        kitchen: 'شاشة المطبخ وحالة الطلبات بدون أي بيانات مالية.',
        driver: 'توصيلاته وعهدته فقط عبر تطبيق السائق.',
        waiter: 'الطاولات وإنشاء الطلبات بدون صلاحية الدفع.'
    }[role] || '';
}

// ------------------------------------------------------------
//  إدارة الأجهزة (خدمة المطعم المحلية)
// ------------------------------------------------------------

function lastSeenLabel(iso) {
    if (!iso) return 'لم يتصل بعد';
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return '—';
    const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
    if (minutes < 1) return 'الآن';
    if (minutes < 60) return `قبل ${minutes} دقيقة`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `قبل ${hours} ساعة`;
    return formatDate(iso);
}

async function loadDevices(ctx, root) {
    const panelEl = root?.querySelector?.('#devicesPanel');
    if (!panelEl) return;
    const transport = ctx.app.transport;
    if (!transport) return;
    panelEl.innerHTML = '<div class="notice">جارٍ تحميل الأجهزة…</div>';
    try {
        const data = await transport.devices();
        if (!panelEl.isConnected) return;
        const canManage = ctx.app.can('devices.manage');
        const devices = data.devices || [];
        const active = devices.filter(device => device.status === 'active');
        const licenseState = data.license?.state || 'غير معروف';
        const licenseLabel = { active: 'فعّال', grace: 'فترة سماح', expired: 'منتهٍ', revoked: 'ملغى', suspended: 'موقوف' }[licenseState] || licenseState;
        const registration = data.registration
            ? `${data.registration.status === 'revoked' ? 'مسجّل وملغى' : 'مسجّل'}${data.registration.lastCheckAt ? ' • ' + formatDate(data.registration.lastCheckAt) : ''}`
            : 'غير مسجّل سحابياً';
        const columns = [
            {
                label: 'الجهاز',
                render: device => `<div class="row" style="gap:8px"><b>${esc(device.name)}</b>
                    ${device.id === data.currentId ? badge('هذا الجهاز', 'accent', 'circle-dot') : ''}
                    ${device.platform ? `<span class="small muted">${esc(device.platform)}</span>` : ''}</div>
                    <div class="small muted mono">${esc(device.id)}</div>
                    <div class="small muted">المطعم: <span class="mono">${esc(data.tenantId || '—')}</span></div>`
            },
            {
                label: 'الحالة', width: '110px',
                render: device => device.status === 'active'
                    ? badge('فعّال', 'ok', 'circle-check')
                    : `${badge('ملغى', 'danger', 'ban')}${device.revokedReason ? `<div class="small muted">${esc(device.revokedReason)}</div>` : ''}${device.revokedAt ? `<div class="small muted">${esc(formatDate(device.revokedAt))}</div>` : ''}`
            },
            {
                label: 'إصدار التطبيق', width: '120px',
                render: device => device.appVersion ? `<span class="mono">${esc(device.appVersion)}</span>` : '—'
            },
            {
                label: 'آخر اتصال', width: '150px',
                render: device => `<span title="${esc(device.lastSeenAt || '')}">${esc(lastSeenLabel(device.lastSeenAt))}</span>
                    ${device.lastIp ? `<div class="small muted mono">${esc(device.lastIp)}</div>` : ''}`
            },
            {
                label: 'المفتاح', width: '90px',
                render: device => device.keyHint ? `<span class="mono">••••${esc(device.keyHint)}</span><div class="small muted">إصدار ${num(device.keyEpoch || 1)}</div>` : '—'
            },
            {
                label: 'إجراء', width: '110px',
                render: device => {
                    if (!canManage) return '';
                    if (device.status !== 'active') return badge('موقوف', 'default');
                    if (device.id === data.currentId) return `<span class="small muted">الحالي</span>`;
                    return `<button class="btn danger sm" data-act="revoke-device" data-id="${esc(device.id)}" data-name="${esc(device.name)}">
                        <i class="fa-solid fa-ban"></i><span>إلغاء</span></button>`;
                }
            }
        ];
        const limitText = data.limit === null || data.limit === undefined
            ? 'بلا حد للأجهزة'
            : `${num(active.length)} / ${num(data.limit)} جهاز فعّال`;
        panelEl.innerHTML = `
            <div class="row between" style="margin-bottom:10px;flex-wrap:wrap;gap:8px">
                <div>
                    <b>${esc(limitText)}</b>
                    <div class="small muted">${num(devices.length - active.length)} جهاز ملغى • يُسجَّل آخر اتصال تلقائياً</div>
                    <div class="small muted">المطعم: <span class="mono">${esc(data.tenantId || '—')}</span> • الترخيص: <b>${esc(licenseLabel)}</b> • التسجيل: ${esc(registration)}</div>
                </div>
                <div class="row" style="gap:6px">
                    ${button({ label: 'تحديث', act: 'devices-refresh', tone: 'ghost', icon: 'rotate' })}
                    ${canManage ? button({ label: 'تدوير مفتاح هذا الجهاز', act: 'rotate-device', tone: 'ghost', icon: 'key' }) : ''}
                    ${canManage ? button({ label: 'إضافة جهاز', act: 'add-device', tone: 'primary', icon: 'plus' }) : ''}
                </div>
            </div>
            ${table({ columns, rows: devices, emptyText: 'لا توجد أجهزة مسجّلة' })}
            <div class="notice mt-16">مفتاح الجهاز يُعرض مرة واحدة فقط عند الإنشاء أو التدوير. لا تُرسل المفاتيح عبر البريد أو الدردشة — أدخلها على الجهاز مباشرة. حالة الترخيص والتسجيل تُعرض للقراءة فقط، ولا يمكن تعديل الترخيص من هنا.</div>
            ${Array.isArray(data.history) && data.history.length ? `<details class="mt-16"><summary>سجل إجراءات الأجهزة (${num(data.history.length)})</summary><div class="small muted">${data.history.slice(0, 20).map(entry => `${esc(entry.at)} — ${esc(entry.action)} — ${esc(entry.detail || '')}`).join('<br>')}</div></details>` : ''}`;
    } catch (err) {
        if (!panelEl.isConnected) return;
        panelEl.innerHTML = `<div class="banner danger">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <div><b>تعذّر تحميل الأجهزة</b><div class="small">${esc(err?.message || String(err))}</div></div>
        </div>
        <div class="row mt-16"><button class="btn ghost" data-act="devices-refresh"><i class="fa-solid fa-rotate"></i> إعادة المحاولة</button></div>`;
    }
}

function showDeviceKey(ctx, { title, key, notice, onDone }) {
    ctx.app.openModal({
        title,
        size: 'narrow',
        body: `<div class="stack">
            <div class="banner warn"><i class="fa-solid fa-key"></i><div>${esc(notice)}</div></div>
            <label class="field"><span class="field-label">مفتاح الجهاز</span>
                <input id="newDeviceKey" class="mono" dir="ltr" readonly value="${esc(key)}">
            </label>
            <div class="notice">انسخه الآن — لن يُعرض مرة أخرى. يُدخل في شاشة الاتصال على الجهاز الجديد.</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="copy-device-key" data-target="newDeviceKey"><i class="fa-solid fa-copy"></i> نسخ</button>
            <button class="btn primary" data-act="finish-device-key">تم</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'copy-device-key': el => copyDeviceKey(el),
                'finish-device-key': () => {
                    ctx.app.closeModal();
                    onDone?.();
                }
            });
        }
    });
}

function openAddDevice(ctx, done) {
    if (!ctx.app.can('devices.manage')) return ctx.app.toast('لا تملك صلاحية إدارة الأجهزة', 'danger');
    ctx.app.openModal({
        title: 'إضافة جهاز جديد',
        size: 'narrow',
        body: `<div class="stack">
            <label class="field"><span class="field-label">اسم الجهاز</span>
                <input name="deviceName" maxlength="80" placeholder="مثال: كاشير الصالة">
            </label>
            <label class="field"><span class="field-label">النظام (اختياري)</span>
                <input name="devicePlatform" maxlength="40" placeholder="Android / iPad / Windows">
            </label>
            <div class="notice">سيُحتسب الجهاز من حد باقتك فوراً، ويُولّد السيرفر مفتاحاً عشوائياً يُعرض مرة واحدة.</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button>
            <button class="btn primary" data-act="confirm-add-device"><i class="fa-solid fa-plus"></i> إنشاء الجهاز</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'confirm-add-device': async () => {
                    const name = modalRoot.querySelector('[name=deviceName]')?.value.trim() || 'جهاز جديد';
                    const platform = modalRoot.querySelector('[name=devicePlatform]')?.value.trim() || null;
                    const button = modalRoot.querySelector('[data-act="confirm-add-device"]');
                    if (button) button.disabled = true;
                    try {
                        const result = await ctx.app.transport.createDevice({ name, platform });
                        ctx.app.closeModal();
                        showDeviceKey(ctx, {
                            title: 'الجهاز أُنشئ بنجاح',
                            key: result.deviceKey,
                            notice: 'احفظ المفتاح وأدخله على الجهاز الجديد. بعد الإدخال سيظهر الجهاز هنا مع إصدار التطبيق وآخر اتصال.',
                            onDone: done
                        });
                    } catch (err) {
                        if (button) button.disabled = false;
                        ctx.app.toast(err?.message || 'تعذّر إنشاء الجهاز', 'danger');
                    }
                }
            });
        }
    });
}

function openRevokeDevice(ctx, id, name, done) {
    if (!ctx.app.can('devices.manage')) return ctx.app.toast('لا تملك صلاحية إدارة الأجهزة', 'danger');
    ctx.app.openModal({
        title: 'إلغاء جهاز',
        size: 'narrow',
        body: `<p class="notice">سيتوقف اتصال <b>${esc(name || id)}</b> فوراً، وتُرفض كل طلباته حتى لو بقي مفتاحه محفوظاً. لا يمكن التراجع إلا بإضافة جهاز جديد.</p>`,
        footer: `<button class="btn ghost" data-act="close-modal">تراجع</button>
            <button class="btn danger" data-act="confirm-revoke-device"><i class="fa-solid fa-ban"></i> إلغاء الجهاز</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'confirm-revoke-device': async () => {
                    const button = modalRoot.querySelector('[data-act="confirm-revoke-device"]');
                    if (button) button.disabled = true;
                    try {
                        await ctx.app.transport.revokeDevice(id, 'إلغاء من لوحة التشغيل');
                        ctx.app.closeModal();
                        ctx.app.toast('أُلغي الجهاز وتوقف اتصاله', 'ok');
                        done?.();
                    } catch (err) {
                        if (button) button.disabled = false;
                        ctx.app.toast(err?.message || 'تعذّر إلغاء الجهاز', 'danger');
                    }
                }
            });
        }
    });
}

function openRotateDevice(ctx, done) {
    if (!ctx.app.can('devices.manage')) return ctx.app.toast('لا تملك صلاحية إدارة الأجهزة', 'danger');
    ctx.app.openModal({
        title: 'تدوير مفتاح هذا الجهاز',
        size: 'narrow',
        body: `<p class="notice">سيُبطَل المفتاح الحالي فوراً ويُولّد السيرفر مفتاحاً جديداً لهذا الجهاز فقط. استخدمه إذا شككت في تسريب المفتاح.</p>`,
        footer: `<button class="btn ghost" data-act="close-modal">تراجع</button>
            <button class="btn primary" data-act="confirm-rotate-device"><i class="fa-solid fa-key"></i> توليد مفتاح جديد</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'confirm-rotate-device': async () => {
                    const button = modalRoot.querySelector('[data-act="confirm-rotate-device"]');
                    if (button) button.disabled = true;
                    try {
                        const result = await ctx.app.transport.rotateDeviceKey();
                        // حدّث الناقل والجلسة فوراً حتى لا ينقطع الجهاز الحالي
                        if (typeof ctx.app.transport.setDeviceKey === 'function') {
                            ctx.app.transport.setDeviceKey(result.deviceKey);
                        }
                        ctx.app.deviceKey = result.deviceKey;
                        if (result.token && typeof ctx.app.transport.setToken === 'function') {
                            ctx.app.transport.setToken(result.token);
                            try { sessionStorage.setItem('lamsa-ops-token', result.token); } catch { /* محظور */ }
                        }
                        try {
                            localStorage.setItem('lamsa-ops-device-key', result.deviceKey);
                            sessionStorage.setItem('lamsa-ops-device-key', result.deviceKey);
                        } catch { /* محظور */ }
                        ctx.app.closeModal();
                        showDeviceKey(ctx, {
                            title: 'تم تدوير المفتاح',
                            key: result.deviceKey,
                            notice: 'المفتاح القديم أُبطل. هذا الجهاز محدّث تلقائياً بالمفتاح الجديد، لكن أي نسخة أخرى من المفتاح القديم لن تعمل.',
                            onDone: done
                        });
                    } catch (err) {
                        if (button) button.disabled = false;
                        ctx.app.toast(err?.message || 'تعذّر تدوير المفتاح', 'danger');
                    }
                }
            });
        }
    });
}

async function copyDeviceKey(el) {
    const targetId = el?.dataset?.target || 'newDeviceKey';
    const input = document.getElementById(targetId);
    if (!input) return;
    try {
        input.select();
        await navigator.clipboard.writeText(input.value);
    } catch {
        try { document.execCommand('copy'); } catch { /* ignore */ }
    }
    input.select();
}
