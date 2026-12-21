// ============================================================
//  الإعدادات — بيانات المنشأة، الاشتراك، النطاقات، الفريق، البيانات
// ============================================================
import { PLANS, comparePlans, subscriptionState, checkLimit, LIMIT_LABELS, platformInvoice } from '../../domain/subscription.js';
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
    subtitle: 'بيانات المنشأة، الاشتراك والحدود، النطاقات، الفريق، والنسخ الاحتياطي',

    render(ctx) {
        const state = ctx.state;
        const tab = ctx.vs.tab || 'business';
        const sub = subscriptionState(state.subscription, new Date());
        const plan = sub.plan;

        ctx.vs.pageActions = [
            button({ label: 'تصدير البيانات', act: 'export-data', tone: 'ghost', icon: 'download' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'الخطة الحالية', value: plan.name, icon: 'crown', tone: 'accent', hint: `${sub.label}${sub.daysLeft != null ? ` • ${sub.daysLeft} يوم` : ''}` })}
            ${kpiCard({ label: 'الفروع المستخدمة', value: `${num(state.branches.length)} / ${num(plan.limits.branches)}`, icon: 'code-branch', tone: state.branches.length >= plan.limits.branches ? 'warn' : 'default', hint: 'حد الفروع في الخطة' })}
            ${kpiCard({ label: 'المستخدمون', value: `${num(state.members.length)} / ${num(plan.limits.users)}`, icon: 'users', tone: 'info', hint: 'حسابات الفريق' })}
            ${kpiCard({ label: 'النطاقات المخصصة', value: num(state.domains.length), icon: 'globe', hint: `${num(state.domains.filter(d => d.status === 'verified').length)} مفعّل` })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'إعدادات المنصة',
            body: tabs({
                items: [
                    { id: 'business', label: 'بيانات المنشأة', icon: 'store' },
                    { id: 'subscription', label: 'الاشتراك والخطة', icon: 'crown' },
                    { id: 'domains', label: 'النطاقات', count: state.domains.length, icon: 'globe' },
                    { id: 'staff', label: 'الفريق والصلاحيات', count: state.members.length, icon: 'users-gear' },
                    { id: 'data', label: 'البيانات والتدقيق', icon: 'database' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, state, sub, plan })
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
            'change-plan': el => {
                const planId = el.dataset.plan;
                const target = PLANS[planId];
                ctx.app.openModal({
                    title: `تغيير الخطة إلى ${target.name}`,
                    size: 'narrow',
                    body: `<div class="stack">
                        <dl class="kv">
                            <div><dt>السعر الشهري</dt><dd>${(target.priceMonthly / 100).toFixed(0)} USD</dd></div>
                            <div><dt>السعر السنوي</dt><dd>${(target.priceYearly / 100).toFixed(0)} USD</dd></div>
                            <div><dt>الفروع</dt><dd>${target.limits.branches}</dd></div>
                            <div><dt>المستخدمون</dt><dd>${target.limits.users}</dd></div>
                        </dl>
                        <div class="notice">في الإنتاج يتم التحويل لبوابة Stripe Billing ثم تفعيل الخطة عبر Webhook.</div>
                    </div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">تأكيد التغيير</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: () => {
                                ctx.actions.changePlan(planId);
                                ctx.app.closeModal();
                            }
                        });
                    }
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
            'add-member': () => openMemberForm(ctx),
            'edit-member': el => openMemberForm(ctx, el.dataset.id),
            'toggle-member': el => ctx.actions.toggleMember(el.dataset.id),
            'export-data': () => ctx.actions.exportData(),
            'import-data': () => {
                const input = root.querySelector('#importFile');
                input?.click();
            },
            'reset-demo': () => {
                ctx.app.openModal({
                    title: 'إعادة تعيين البيانات التجريبية',
                    size: 'narrow',
                    body: `<div class="banner danger"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text">
                        <b>سيتم حذف كل تعديلاتك</b><p>ستُستبدل البيانات ببيانات تجريبية جديدة (35 يوماً من التشغيل).</p></div></div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">إعادة التعيين</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: () => {
                                ctx.actions.resetDemo();
                                ctx.app.closeModal();
                            }
                        });
                    }
                });
            }
        });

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

function renderTab(ctx, { tab, state, sub, plan }) {
    if (tab === 'subscription') {
        const plans = comparePlans().filter(p => p.id !== 'trial');
        const invoice = platformInvoice({ planId: plan.id, cycle: 'monthly', extraBranches: Math.max(0, state.branches.length - plan.limits.branches), taxRate: 0 });
        return `<div class="stack">
            <div class="grid grid-2">
                ${panel({
                    title: 'خطتك الحالية',
                    subtitle: plan.tagline,
                    actions: badge(sub.label, sub.active ? 'ok' : 'danger'),
                    body: `<div class="stack">
                        <div class="row between"><span class="notice">دورة الفوترة</span><b>${state.subscription?.cycle === 'yearly' ? 'سنوية' : 'شهرية'}</b></div>
                        <div class="row between"><span class="notice">تاريخ التجديد</span><b>${state.subscription?.currentPeriodEnd ? formatDate(state.subscription.currentPeriodEnd) : '—'}</b></div>
                        ${Object.entries(LIMIT_LABELS).slice(0, 4).map(([key, label]) => {
                            const used = key === 'branches' ? state.branches.length : key === 'users' ? state.members.length : key === 'products' ? state.products.length : state.sales.length;
                            const limit = plan.limits[key];
                            const check = checkLimit(plan.id, key, used);
                            return `<div><div class="row between"><span class="notice">${label}</span><span class="small"><b>${num(used)}</b> / ${num(limit)}</span></div>${progressBar(check.pct, { tone: check.exceeded ? 'danger' : check.nearLimit ? 'warn' : 'ok' })}</div>`;
                        }).join('')}
                    </div>`
                })}
                ${panel({
                    title: 'فاتورة المنصة',
                    subtitle: 'تقديرية للدورة القادمة',
                    body: `<dl class="kv">
                        <div><dt>الاشتراك</dt><dd>${(invoice.base / 100).toFixed(2)} USD</dd></div>
                        <div><dt>فروع إضافية</dt><dd>${(invoice.extra / 100).toFixed(2)} USD</dd></div>
                        <div><dt>الإجمالي</dt><dd>${(invoice.total / 100).toFixed(2)} USD</dd></div>
                    </dl>
                    <div class="notice mt-16">تُدار الفوترة عبر Stripe Billing في الإنتاج، مع Webhook لتفعيل/إيقاف الحساب تلقائياً.</div>`
                })}
            </div>
            <h4 style="font-size:0.9rem;margin-top:8px">مقارنة الخطط</h4>
            <div class="cards-2">
                ${plans.map(p => `<div class="panel" style="border-color:${p.id === plan.id ? 'var(--accent)' : 'var(--line)'}">
                    <div class="panel-body">
                        <div class="row between"><b>${esc(p.name)}</b>${p.id === plan.id ? badge('خطتك', 'accent') : ''}</div>
                        <p class="notice">${esc(p.tagline)}</p>
                        <div style="font-size:1.4rem;font-weight:900;margin:8px 0">${p.monthlyLabel}$ <span class="small muted">/شهر</span></div>
                        <div class="small muted">${p.savingsPct ? `وفّر ${p.savingsPct}% سنوياً` : ''}</div>
                        <ul style="margin:10px 0;font-size:0.76rem;line-height:2">
                            <li>${num(p.limits.branches)} فروع • ${num(p.limits.users)} مستخدم</li>
                            <li>${num(p.limits.products)} صنف • ${num(p.limits.monthlyOrders)} طلب/شهر</li>
                            <li>${p.features.includes('aiAssistant') ? 'ذكاء اصطناعي ✓' : 'بدون ذكاء اصطناعي'}</li>
                            <li>${p.features.includes('customDomain') ? 'نطاق مخصص ✓' : 'نطاق فرعي فقط'}</li>
                        </ul>
                        <button class="btn block ${p.id === plan.id ? 'ghost' : 'primary'}" data-act="change-plan" data-plan="${p.id}" ${p.id === plan.id ? 'disabled' : ''}>
                            ${p.id === plan.id ? 'الخطة الحالية' : 'الترقية إلى ' + p.name}
                        </button>
                    </div>
                </div>`).join('')}
            </div>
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

    if (tab === 'data') {
        const audit = (state.auditLog || []).slice(0, 40);
        return `<div class="stack">
            ${panel({
                title: 'النسخ الاحتياطي والاستيراد',
                body: `<div class="row between">
                    <div><b>تصدير كامل</b><p class="notice">ملف JSON يضم المبيعات، المخزون، القيود، العملاء، والإعدادات.</p></div>
                    <button class="btn primary" data-act="export-data"><i class="fa-solid fa-download"></i> تصدير</button>
                </div>
                <div class="divider"></div>
                <div class="row between">
                    <div><b>استيراد</b><p class="notice">استعادة نسخة سابقة (سيستبدل الحالة الحالية).</p></div>
                    <div>
                        <input type="file" id="importFile" accept="application/json" class="hidden">
                        <button class="btn ghost" data-act="import-data"><i class="fa-solid fa-upload"></i> اختيار ملف</button>
                    </div>
                </div>
                <div class="divider"></div>
                <div class="row between">
                    <div><b class="text-danger">إعادة تعيين تجريبية</b><p class="notice">توليد بيانات جديدة (استخدام للعرض فقط).</p></div>
                    <button class="btn danger" data-act="reset-demo">إعادة تعيين</button>
                </div>`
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
                <b>حجم البيانات التجريبية ${(JSON.stringify(state).length / 1024).toFixed(0)} KB</b>
                <p>النسخة السحابية تخزّن كل مجموعة في Firestore تحت <span class="mono">tenants/{slug}/…</span> مع فهارس جاهزة.</p>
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
