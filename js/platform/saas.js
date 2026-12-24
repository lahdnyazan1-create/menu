// ============================================================
//  Lamsa Platform — طبقة SaaS المركزية
//  ------------------------------------------------------------
//  الفروع، المستخدمون/الأدوار، الاشتراكات والفوترة، القوالب،
//  استوديو المنيو، الإضافات، الإشعارات، الإصدارات، والتهيئة.
//  كل دالة تتحقق من صلاحية المنصة أولاً، ثم المدخلات، ثم تدوّن العملية.
//  لا تُستخدم هذه الطبقة للكتابة التشغيلية للمطاعم (مبيعات/مخزون).
// ============================================================

import { authorizePlatform, DENY } from './policy.js';
import { SYSTEMS, canonicalSystemId } from './catalog.js';
import { TENANT_ROLES, validatePermissions } from './roles.js';
import { PLATFORM_VERSION } from './api.js';
import { buildRolloutPlan, isValidVersion, CHANNELS } from './versions.js';
import { pushUpdate } from './api.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,58}$/;
const BRANCH_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,11}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const CURRENCY_RE = /^[A-Z]{3}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const BILLING_CYCLES = {
    monthly: { id: 'monthly', label: 'شهري', months: 1 },
    quarterly: { id: 'quarterly', label: 'ربع سنوي', months: 3 },
    yearly: { id: 'yearly', label: 'سنوي', months: 12 }
};

export const SUBSCRIPTION_STATUSES = {
    trial: { id: 'trial', label: 'تجربة', active: true },
    active: { id: 'active', label: 'نشط', active: true },
    past_due: { id: 'past_due', label: 'متأخر', active: false },
    paused: { id: 'paused', label: 'موقوف مؤقتاً', active: false },
    canceled: { id: 'canceled', label: 'ملغى', active: false }
};

export const INVOICE_STATUSES = {
    draft: { id: 'draft', label: 'مسودة' },
    sent: { id: 'sent', label: 'مرسلة' },
    paid: { id: 'paid', label: 'مدفوعة' },
    overdue: { id: 'overdue', label: 'متأخرة' },
    void: { id: 'void', label: 'ملغاة' }
};

export const NOTIFICATION_TYPES = {
    info: { id: 'info', label: 'معلومة', tone: 'info' },
    warning: { id: 'warning', label: 'تحذير', tone: 'warn' },
    critical: { id: 'critical', label: 'حرج', tone: 'danger' },
    success: { id: 'success', label: 'نجاح', tone: 'ok' }
};

export const ONBOARDING_STEPS = [
    { id: 'tenant', label: 'سجل المطعم', required: true, hint: 'اسم ورابط وعملة ولغة' },
    { id: 'branding', label: 'الهوية البصرية', required: true, hint: 'قالب وألوان وشعار' },
    { id: 'branch', label: 'الفرع الأول', required: true, hint: 'فرع رئيسي نشط' },
    { id: 'owner', label: 'دعوة المالك', required: true, hint: 'حساب مالك نشط' },
    { id: 'subscription', label: 'الاشتراك والترخيص', required: true, hint: 'باقة وترخيص ساريان' },
    { id: 'menu', label: 'المنيو المنشور', required: true, hint: 'نشر أول نسخة من Lamsa Local' },
    { id: 'device', label: 'ربط أول جهاز', required: false, hint: 'جهاز تشغيل مسجّل' },
    { id: 'delivery', label: 'تسليم الطلبات', required: false, hint: 'تفعيل صندوق الطلبات' }
];

function nowIso() { return new Date().toISOString(); }
function assertInput(condition, message) { if (!condition) throw Object.assign(new Error(message), { code: DENY.INVALID_INPUT }); }
function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function id(prefix) { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }
function isoOrNull(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function money(value, label = 'المبلغ') {
    const num = Number(value);
    assertInput(Number.isFinite(num) && num >= 0, `${label} غير صالح`);
    return Math.round(num);
}
function currency(value, fallback = 'ILS') {
    const clean = String(value || fallback).toUpperCase();
    assertInput(CURRENCY_RE.test(clean), 'العملة يجب أن تكون رمزاً من 3 أحرف');
    return clean;
}

function requireView(actor) {
    const check = authorizePlatform({ actor, permission: 'platform.tenants.view' });
    if (!check.allowed) throw Object.assign(new Error(check.reason), { code: check.code });
}
function requirePermission(actor, permission) {
    const check = authorizePlatform({ actor, permission });
    if (!check.allowed) throw Object.assign(new Error(check.reason), { code: check.code });
}

async function loadTenant(store, tenantId) {
    const id = String(tenantId || '').trim();
    assertInput(SLUG_RE.test(id), 'معرّف المطعم غير صالح');
    const tenant = await store.getTenant(id);
    if (!tenant) throw Object.assign(new Error('المطعم غير موجود'), { code: 'NOT_FOUND', status: 404 });
    return tenant;
}

async function audit(store, actor, action, tenantId, detail, meta = null) {
    return store.appendAudit({
        id: id('log'), at: nowIso(), actor: actor?.uid || 'unknown',
        actorName: actor?.name || null, action, tenantId, detail, meta
    });
}

// ---------------- الفروع ----------------
export async function listBranches({ actor, store, tenantId }) {
    requireView(actor);
    await loadTenant(store, tenantId);
    const branches = await store.listBranches(tenantId);
    return branches.sort((a, b) => Number(b.isDefault === true) - Number(a.isDefault === true) || String(a.name).localeCompare(String(b.name), 'ar'));
}

export async function saveBranch({ actor, store, tenantId, branch = {} }) {
    requirePermission(actor, 'platform.tenants.manage');
    const tenant = await loadTenant(store, tenantId);
    const name = String(branch.name || '').trim();
    const code = String(branch.code || '').trim().toUpperCase();
    assertInput(name.length >= 2, 'اسم الفرع مطلوب');
    assertInput(BRANCH_CODE_RE.test(code), 'رمز الفرع يجب أن يكون 2–12 حرفاً لاتينياً/رقماً');
    const existing = await store.listBranches(tenantId);
    const current = branch.id ? existing.find(item => item.id === branch.id) : null;
    assertInput(!existing.some(item => item.id !== current?.id && String(item.code).toUpperCase() === code),
        `رمز الفرع ${code} مستخدم مسبقاً`);
    if (!current) {
        const plan = await store.getPlan(tenant.planId);
        const limit = Number(tenant.limits?.branches ?? plan?.limits?.branches ?? 0);
        assertInput(!limit || existing.filter(item => item.status !== 'closed').length < limit,
            `حد الفروع في الباقة (${limit}) مكتمل`);
    }
    const next = {
        id: current?.id || id('br'),
        tenantId,
        name,
        code,
        address: String(branch.address || '').slice(0, 240),
        phone: String(branch.phone || '').slice(0, 40),
        timezone: String(branch.timezone || tenant.branding?.timezone || 'Asia/Hebron').slice(0, 60),
        status: ['active', 'closed', 'maintenance'].includes(branch.status) ? branch.status : (current?.status || 'active'),
        isDefault: current ? (current.isDefault === true || branch.isDefault === true) : (branch.isDefault === true || existing.length === 0),
        createdAt: current?.createdAt || nowIso(),
        updatedAt: nowIso()
    };
    if (next.isDefault) {
        for (const item of existing) {
            if (item.id !== next.id && item.isDefault) await store.saveBranch(tenantId, { ...item, isDefault: false, updatedAt: nowIso() });
        }
    }
    const saved = await store.saveBranch(tenantId, next);
    await audit(store, actor, current ? 'branch.update' : 'branch.create', tenantId,
        `${current ? 'تعديل' : 'إضافة'} فرع ${name} (${code})`, { branchId: saved.id });
    return saved;
}

export async function deleteBranch({ actor, store, tenantId, branchId }) {
    requirePermission(actor, 'platform.tenants.manage');
    await loadTenant(store, tenantId);
    const branches = await store.listBranches(tenantId);
    const target = branches.find(item => item.id === branchId);
    assertInput(target, 'الفرع غير موجود');
    const remaining = branches.filter(item => item.id !== branchId);
    assertInput(remaining.length > 0, 'لا يمكن حذف الفرع الوحيد — أضف فرعاً آخر أولاً');
    if (target.isDefault && remaining.length) {
        await store.saveBranch(tenantId, { ...remaining[0], isDefault: true, updatedAt: nowIso() });
    }
    await store.deleteBranch(tenantId, branchId);
    await audit(store, actor, 'branch.delete', tenantId, `حذف فرع ${target.name}`, { branchId });
    return { deleted: branchId };
}

// ---------------- المستخدمون والأدوار ----------------
export async function listMembers({ actor, store, tenantId }) {
    requireView(actor);
    await loadTenant(store, tenantId);
    const members = await store.listMembers(tenantId);
    return members.sort((a, b) => String(a.role).localeCompare(String(b.role)) || String(a.name).localeCompare(String(b.name), 'ar'));
}

export async function saveMember({ actor, store, tenantId, member = {} }) {
    requirePermission(actor, 'platform.tenants.manage');
    await loadTenant(store, tenantId);
    const email = String(member.email || '').trim().toLowerCase();
    const name = String(member.name || '').trim();
    assertInput(EMAIL_RE.test(email), 'بريد المستخدم غير صالح');
    assertInput(name.length >= 2, 'اسم المستخدم مطلوب');
    assertInput(TENANT_ROLES[member.role], 'دور المستخدم غير معروف');
    const permissions = member.role === 'owner'
        ? ['*']
        : validatePermissions(member.permissions !== undefined ? member.permissions : TENANT_ROLES[member.role].permissions);
    const members = await store.listMembers(tenantId);
    const current = member.uid ? members.find(item => item.uid === member.uid) : null;
    assertInput(!members.some(item => item.email === email && item.uid !== current?.uid), 'البريد مستخدم مسبقاً في هذا المطعم');
    if (!current) {
        const tenant = await loadTenant(store, tenantId);
        const plan = await store.getPlan(tenant.planId);
        const limit = Number(tenant.limits?.users ?? plan?.limits?.users ?? 0);
        assertInput(!limit || members.filter(item => item.active !== false).length < limit,
            `حد المستخدمين في الباقة (${limit}) مكتمل`);
    }
    const next = {
        uid: current?.uid || member.uid || id('usr'),
        tenantId,
        name: name.slice(0, 80),
        email,
        role: member.role,
        permissions,
        active: member.active !== false,
        branchIds: Array.isArray(member.branchIds) ? member.branchIds.filter(value => typeof value === 'string').slice(0, 50) : [],
        createdAt: current?.createdAt || nowIso(),
        updatedAt: nowIso()
    };
    const saved = await store.saveMember(tenantId, next);
    await audit(store, actor, current ? 'member.update' : 'member.invite', tenantId,
        `${current ? 'تعديل' : 'إضافة'} مستخدم ${email} بدور ${member.role}`);
    return saved;
}

export async function removeMember({ actor, store, tenantId, uid }) {
    requirePermission(actor, 'platform.tenants.manage');
    await loadTenant(store, tenantId);
    const members = await store.listMembers(tenantId);
    const target = members.find(item => item.uid === uid);
    assertInput(target, 'المستخدم غير موجود');
    if (target.role === 'owner') {
        const owners = members.filter(item => item.role === 'owner' && item.active !== false);
        assertInput(owners.length > 1, 'لا يمكن إزالة مالك المطعم الوحيد — عيّن مالكاً آخر أولاً');
    }
    await store.deleteMember(tenantId, uid);
    await audit(store, actor, 'member.remove', tenantId, `إزالة ${target.email}`);
    return { removed: uid };
}

// ---------------- الاشتراكات ----------------
export async function setSubscription({ actor, store, tenantId, subscription = {} }) {
    requirePermission(actor, 'platform.billing.manage');
    const tenant = await loadTenant(store, tenantId);
    const registry = await store.planRegistry();
    const planId = String(subscription.planId || tenant.planId || 'starter');
    assertInput(registry[planId], 'الباقة غير معروفة');
    const cycle = BILLING_CYCLES[subscription.cycle] ? subscription.cycle : 'monthly';
    const status = SUBSCRIPTION_STATUSES[subscription.status] ? subscription.status : 'active';
    const plan = registry[planId];
    const priceMinor = subscription.priceMinor === undefined
        ? Number(plan.priceMonthly || 0)
        : money(subscription.priceMinor, 'سعر الاشتراك');
    const renewsAt = isoOrNull(subscription.renewsAt);
    assertInput(!subscription.renewsAt || renewsAt, 'تاريخ التجديد غير صالح');
    const next = {
        planId,
        cycle,
        status,
        priceMinor,
        currency: currency(subscription.currency || tenant.branding?.currency || 'ILS'),
        renewsAt: renewsAt || new Date(Date.now() + BILLING_CYCLES[cycle].months * 30 * 86400000).toISOString(),
        startedAt: isoOrNull(subscription.startedAt) || tenant.subscription?.startedAt || nowIso(),
        canceledAt: status === 'canceled' ? (isoOrNull(subscription.canceledAt) || nowIso()) : null,
        notes: String(subscription.notes || '').slice(0, 500),
        updatedAt: nowIso()
    };
    const saved = await store.saveTenant({ ...tenant, planId, subscription: next, updatedAt: nowIso() });
    await audit(store, actor, 'subscription.update', tenantId,
        `اشتراك ${plan.name} — ${BILLING_CYCLES[cycle].label} / ${SUBSCRIPTION_STATUSES[status].label}`,
        { planId, cycle, status, priceMinor });
    return clone(saved);
}

// ---------------- الفوترة ----------------
export async function listInvoices({ actor, store, tenantId = null, limit = 200 }) {
    requirePermission(actor, 'platform.billing.view');
    if (tenantId) await loadTenant(store, tenantId);
    return store.listInvoices({ tenantId, limit: Math.min(500, Math.max(1, Number(limit) || 200)) });
}

export async function createInvoice({ actor, store, tenantId, invoice = {} }) {
    requirePermission(actor, 'platform.billing.manage');
    const tenant = await loadTenant(store, tenantId);
    const amountMinor = money(invoice.amountMinor, 'قيمة الفاتورة');
    assertInput(amountMinor > 0, 'قيمة الفاتورة يجب أن تكون أكبر من صفر');
    const issuedAt = isoOrNull(invoice.issuedAt) || nowIso();
    const dueAt = isoOrNull(invoice.dueAt) || new Date(Date.now() + 7 * 86400000).toISOString();
    const next = {
        id: id('inv'),
        number: String(invoice.number || `INV-${issuedAt.slice(0, 7).replace('-', '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`).slice(0, 40),
        tenantId,
        tenantName: tenant.name || tenantId,
        amountMinor,
        currency: currency(invoice.currency || tenant.branding?.currency || 'ILS'),
        status: 'draft',
        issuedAt,
        dueAt,
        paidAt: null,
        method: null,
        reference: String(invoice.reference || '').slice(0, 120),
        notes: String(invoice.notes || '').slice(0, 500),
        lines: Array.isArray(invoice.lines) ? invoice.lines.slice(0, 20).map(line => ({
            label: String(line.label || '').slice(0, 120),
            amountMinor: money(line.amountMinor, 'بند الفاتورة')
        })) : [],
        createdBy: actor?.uid || null,
        createdAt: nowIso(),
        updatedAt: nowIso()
    };
    const existing = await store.listInvoices({ limit: 500 });
    assertInput(!existing.some(item => item.number === next.number), `رقم الفاتورة ${next.number} مستخدم مسبقاً`);
    const saved = await store.saveInvoice(next);
    await audit(store, actor, 'invoice.create', tenantId, `فاتورة ${saved.number} — ${amountMinor / 100} ${saved.currency}`, { invoiceId: saved.id });
    return saved;
}

export async function setInvoiceStatus({ actor, store, invoiceId, status, method = null, reference = null }) {
    requirePermission(actor, 'platform.billing.manage');
    const invoice = await store.getInvoice(invoiceId);
    assertInput(invoice, 'الفاتورة غير موجودة');
    assertInput(INVOICE_STATUSES[status], 'حالة الفاتورة غير معروفة');
    assertInput(invoice.status !== 'void', 'الفاتورة الملغاة لا تُعدّل');
    assertInput(!(invoice.status === 'paid' && status !== 'void'), 'الفاتورة المدفوعة لا تعود لحالة أخرى');
    const next = {
        ...invoice,
        status,
        method: method ? String(method).slice(0, 40) : invoice.method,
        reference: reference ? String(reference).slice(0, 120) : invoice.reference,
        paidAt: status === 'paid' ? (invoice.paidAt || nowIso()) : null,
        updatedAt: nowIso()
    };
    const saved = await store.saveInvoice(next);
    await audit(store, actor, 'invoice.status', invoice.tenantId, `فاتورة ${invoice.number}: ${INVOICE_STATUSES[status].label}`, { invoiceId, status });
    return saved;
}

// ---------------- القوالب والهوية ----------------
export const TEMPLATE_DEFAULTS = {
    id: 'legacy',
    name: 'كلاسيكي',
    category: 'classic',
    description: 'قالب هادئ بألوان ذهبية وخط عربي واضح',
    design: {
        primaryColor: '#b38f4f', accentColor: '#1e272e',
        backgroundColor: '#fcfcfc', surfaceColor: '#ffffff', textColor: '#1e272e',
        fontFamily: 'Cairo, sans-serif', radius: 18, headerStyle: 'cover',
        categoriesStyle: 'horizontal', productsStyle: 'grid'
    },
    active: true
};

function cleanTemplate(input = {}, current = null) {
    const design = input.design || current?.design || TEMPLATE_DEFAULTS.design;
    const cleanDesign = {
        primaryColor: String(design.primaryColor || TEMPLATE_DEFAULTS.design.primaryColor).toUpperCase(),
        accentColor: String(design.accentColor || TEMPLATE_DEFAULTS.design.accentColor).toUpperCase(),
        backgroundColor: String(design.backgroundColor || TEMPLATE_DEFAULTS.design.backgroundColor).toUpperCase(),
        surfaceColor: String(design.surfaceColor || TEMPLATE_DEFAULTS.design.surfaceColor).toUpperCase(),
        textColor: String(design.textColor || TEMPLATE_DEFAULTS.design.textColor).toUpperCase(),
        fontFamily: String(design.fontFamily || TEMPLATE_DEFAULTS.design.fontFamily).slice(0, 100),
        radius: Math.min(40, Math.max(0, Number(design.radius ?? TEMPLATE_DEFAULTS.design.radius) || 0)),
        headerStyle: ['cover', 'minimal', 'centered'].includes(design.headerStyle) ? design.headerStyle : 'cover',
        categoriesStyle: ['horizontal', 'vertical', 'segmented'].includes(design.categoriesStyle) ? design.categoriesStyle : 'horizontal',
        productsStyle: ['grid', 'list'].includes(design.productsStyle) ? design.productsStyle : 'grid'
    };
    for (const key of ['primaryColor', 'accentColor', 'backgroundColor', 'surfaceColor', 'textColor']) {
        assertInput(HEX_RE.test(cleanDesign[key]), `لون غير صالح: ${key}`);
    }
    return cleanDesign;
}

export async function listTemplates({ actor, store }) {
    requireView(actor);
    const templates = await store.listTemplates();
    return templates.length ? templates : [clone(TEMPLATE_DEFAULTS)];
}

export async function saveTemplate({ actor, store, template = {} }) {
    requirePermission(actor, 'platform.templates.manage');
    const templateId = String(template.id || '').trim().toLowerCase();
    assertInput(SLUG_RE.test(templateId), 'معرّف القالب غير صالح');
    const name = String(template.name || '').trim();
    assertInput(name.length >= 2, 'اسم القالب مطلوب');
    const existing = (await store.listTemplates()).find(item => item.id === templateId);
    const next = {
        id: templateId,
        name: name.slice(0, 80),
        category: String(template.category || existing?.category || 'custom').slice(0, 40),
        description: String(template.description || existing?.description || '').slice(0, 300),
        design: cleanTemplate(template, existing),
        active: template.active !== false,
        builtIn: existing?.builtIn === true,
        createdAt: existing?.createdAt || nowIso(),
        updatedAt: nowIso()
    };
    const saved = await store.saveTemplate(next);
    await audit(store, actor, 'template.save', null, `قالب ${name} (${templateId})`);
    return saved;
}

export async function assignTemplate({ actor, store, tenantId, templateId }) {
    requirePermission(actor, 'platform.templates.manage');
    const tenant = await loadTenant(store, tenantId);
    const templates = await listTemplates({ actor, store });
    const template = templates.find(item => item.id === templateId);
    assertInput(template, 'القالب غير موجود');
    assertInput(template.active !== false, 'القالب غير مفعّل');
    const saved = await store.saveTenant({
        ...tenant,
        branding: { ...(tenant.branding || {}), menuTemplate: template.id },
        menuExperience: { ...(tenant.menuExperience || {}), templateId: template.id, design: clone(template.design) },
        updatedAt: nowIso()
    });
    await audit(store, actor, 'template.assign', tenantId, `تعيين القالب ${template.name}`);
    return clone(saved);
}

// ---------------- استوديو المنيو ----------------
export const MENU_LAYOUTS = {
    headerStyle: ['cover', 'minimal', 'centered'],
    categoriesStyle: ['horizontal', 'vertical', 'segmented'],
    productsStyle: ['grid', 'list'],
    cardStyle: ['image-top', 'image-side', 'compact'],
    cartStyle: ['bottom-bar', 'floating', 'drawer']
};

function cleanMenuExperience(input = {}, tenant = {}) {
    const design = input.design || tenant.menuExperience?.design || TEMPLATE_DEFAULTS.design;
    const visibility = input.visibility || tenant.menuExperience?.visibility || {};
    return {
        templateId: String(input.templateId || tenant.branding?.menuTemplate || 'legacy').slice(0, 80),
        design: cleanTemplate({ design }, { design }),
        layout: {
            headerStyle: MENU_LAYOUTS.headerStyle.includes(input.layout?.headerStyle) ? input.layout.headerStyle : (tenant.menuExperience?.layout?.headerStyle || 'cover'),
            categoriesStyle: MENU_LAYOUTS.categoriesStyle.includes(input.layout?.categoriesStyle) ? input.layout.categoriesStyle : (tenant.menuExperience?.layout?.categoriesStyle || 'horizontal'),
            productsStyle: MENU_LAYOUTS.productsStyle.includes(input.layout?.productsStyle) ? input.layout.productsStyle : (tenant.menuExperience?.layout?.productsStyle || 'grid'),
            cardStyle: MENU_LAYOUTS.cardStyle.includes(input.layout?.cardStyle) ? input.layout.cardStyle : (tenant.menuExperience?.layout?.cardStyle || 'image-top'),
            cartStyle: MENU_LAYOUTS.cartStyle.includes(input.layout?.cartStyle) ? input.layout.cartStyle : (tenant.menuExperience?.layout?.cartStyle || 'bottom-bar')
        },
        visibility: {
            showOffers: visibility.showOffers !== false,
            showRestaurantInfo: visibility.showRestaurantInfo !== false,
            showSocialLinks: visibility.showSocialLinks !== false,
            showSearch: visibility.showSearch !== false
        },
        headline: String(input.headline ?? tenant.menuExperience?.headline ?? '').slice(0, 120),
        subheadline: String(input.subheadline ?? tenant.menuExperience?.subheadline ?? '').slice(0, 240),
        updatedAt: nowIso()
    };
}

export async function getMenuExperience({ actor, store, tenantId }) {
    requireView(actor);
    const tenant = await loadTenant(store, tenantId);
    return {
        tenantId,
        experience: tenant.menuExperience || cleanMenuExperience({}, tenant),
        published: tenant.publishedMenu || null,
        previewUrl: `/r/${tenantId}`,
        source: 'local',
        note: 'تحرير الأصناف والأسعار يتم في Lamsa Local؛ هنا تُدار تجربة العرض والهوية فقط.'
    };
}

export async function saveMenuExperience({ actor, store, tenantId, experience = {} }) {
    requirePermission(actor, 'platform.menu.manage');
    const tenant = await loadTenant(store, tenantId);
    const clean = cleanMenuExperience(experience, tenant);
    const templates = await store.listTemplates();
    assertInput(clean.templateId === TEMPLATE_DEFAULTS.id || templates.some(item => item.id === clean.templateId), 'القالب المحدد غير موجود');
    const saved = await store.saveTenant({
        ...tenant,
        branding: { ...(tenant.branding || {}), menuTemplate: clean.templateId },
        menuExperience: clean,
        updatedAt: nowIso()
    });
    await audit(store, actor, 'menu.experience', tenantId, 'تحديث تجربة عرض المنيو', { templateId: clean.templateId });
    return clone(saved);
}

// ---------------- الإضافات ----------------
export async function listAddons({ actor, store }) {
    requireView(actor);
    return store.listAddons();
}

export async function saveAddon({ actor, store, addon = {} }) {
    requirePermission(actor, 'platform.addons.manage');
    const addonId = String(addon.id || '').trim().toLowerCase();
    assertInput(SLUG_RE.test(addonId), 'معرّف الإضافة غير صالح');
    const featureId = canonicalSystemId(addon.featureId);
    assertInput(featureId, 'الميزة المرتبطة بالإضافة غير معروفة');
    const name = String(addon.name || SYSTEMS[featureId]?.label || '').trim();
    assertInput(name.length >= 2, 'اسم الإضافة مطلوب');
    const existing = (await store.listAddons()).find(item => item.id === addonId);
    const next = {
        id: addonId,
        name: name.slice(0, 80),
        description: String(addon.description || SYSTEMS[featureId]?.description || '').slice(0, 300),
        featureId,
        priceMinor: money(addon.priceMinor || 0, 'سعر الإضافة'),
        currency: currency(addon.currency || 'ILS'),
        active: addon.active !== false,
        createdAt: existing?.createdAt || nowIso(),
        updatedAt: nowIso()
    };
    const saved = await store.saveAddon(next);
    await audit(store, actor, 'addon.save', null, `إضافة ${name} (${addonId})`);
    return saved;
}

export async function setTenantAddon({ actor, store, tenantId, addonId, enabled = true }) {
    requirePermission(actor, 'platform.addons.manage');
    const tenant = await loadTenant(store, tenantId);
    const addon = (await store.listAddons()).find(item => item.id === addonId);
    assertInput(addon, 'الإضافة غير موجودة');
    assertInput(addon.active !== false, 'الإضافة غير متاحة');
    const addons = { ...(tenant.addons || {}) };
    if (enabled) addons[addon.id] = { status: 'active', since: addons[addon.id]?.since || nowIso(), priceMinor: addon.priceMinor };
    else { addons[addon.id] = { ...(addons[addon.id] || {}), status: 'disabled', since: addons[addon.id]?.since || nowIso() }; }
    const features = { ...(tenant.features || {}), [addon.featureId]: enabled === true };
    const saved = await store.saveTenant({ ...tenant, addons, features, updatedAt: nowIso() });
    await audit(store, actor, enabled ? 'addon.enable' : 'addon.disable', tenantId, `${enabled ? 'تفعيل' : 'تعطيل'} ${addon.name}`);
    return clone(saved);
}

// ---------------- الإشعارات ----------------
export async function listNotifications({ actor, store, limit = 100, tenantId = null }) {
    requireView(actor);
    const items = await store.listNotifications({ limit: Math.min(300, Math.max(1, Number(limit) || 100)), tenantId });
    return items.map(item => ({ ...item, read: (item.readBy || []).includes(actor.uid) }));
}

export async function createNotification({ actor, store, notification = {} }) {
    requirePermission(actor, 'platform.notifications.manage');
    const type = NOTIFICATION_TYPES[notification.type] ? notification.type : 'info';
    const title = String(notification.title || '').trim();
    const message = String(notification.message || '').trim();
    assertInput(title.length >= 2, 'عنوان الإشعار مطلوب');
    assertInput(message.length >= 2, 'نص الإشعار مطلوب');
    const audience = notification.audience === 'tenant' ? 'tenant' : 'all';
    const tenantId = audience === 'tenant' ? String(notification.tenantId || '') : null;
    if (audience === 'tenant') await loadTenant(store, tenantId);
    const next = {
        id: id('ntf'),
        type,
        title: title.slice(0, 120),
        message: message.slice(0, 800),
        audience,
        tenantId,
        actionUrl: String(notification.actionUrl || '').slice(0, 300),
        readBy: [],
        createdBy: actor?.uid || null,
        createdAt: nowIso()
    };
    const saved = await store.saveNotification(next);
    await audit(store, actor, 'notification.create', tenantId, title);
    return saved;
}

export async function markNotificationRead({ actor, store, notificationId }) {
    requireView(actor);
    const item = await store.getNotification(notificationId);
    assertInput(item, 'الإشعار غير موجود');
    const readBy = [...new Set([...(item.readBy || []), actor.uid])];
    return store.saveNotification({ ...item, readBy });
}

// ---------------- الإصدارات ----------------
export async function listReleases({ actor, store, limit = 50 }) {
    requireView(actor);
    return store.listReleases({ limit: Math.min(200, Math.max(1, Number(limit) || 50)) });
}

export async function createRelease({ actor, store, release = {} }) {
    requirePermission(actor, 'platform.versions.manage');
    const version = String(release.version || '').trim();
    assertInput(isValidVersion(version), 'رقم الإصدار غير صالح (مثال: 1.2.0)');
    const channel = CHANNELS[release.channel] ? release.channel : 'stable';
    const tenants = await store.listTenants();
    const tenantIds = Array.isArray(release.tenantIds) && release.tenantIds.length
        ? release.tenantIds.filter(item => tenants.some(t => t.id === item))
        : tenants.map(item => item.id);
    const plan = buildRolloutPlan({ tenants: tenants.filter(item => tenantIds.includes(item.id)), target: version, channel });
    const result = await pushUpdate({ actor, store, targetVersion: version, channel, tenantIds, migrations: release.migrations || [] });
    const next = {
        id: id('rel'),
        version,
        channel,
        notes: String(release.notes || '').slice(0, 1000),
        status: plan.blocked ? 'partial' : 'published',
        targetCount: plan.total,
        upgradeCount: plan.upgrades,
        blockedCount: plan.blocked,
        applied: result.applied || [],
        createdBy: actor?.uid || null,
        createdAt: nowIso()
    };
    const saved = await store.saveRelease(next);
    await audit(store, actor, 'release.publish', null, `نشر ${version} على ${plan.upgrades} مطعم`, { releaseId: saved.id, channel });
    return saved;
}

// ---------------- التهيئة ----------------
export async function getOnboarding({ actor, store, tenantId }) {
    requireView(actor);
    const tenant = await loadTenant(store, tenantId);
    const branches = await store.listBranches(tenantId);
    const members = await store.listMembers(tenantId);
    const manual = tenant.onboarding?.manual || {};
    const evidence = {
        tenant: Boolean(tenant.name && tenant.id && tenant.branding?.currency && tenant.branding?.language),
        branding: Boolean(tenant.menuExperience?.templateId || tenant.branding?.menuTemplate),
        branch: branches.some(item => item.status === 'active'),
        owner: members.some(item => item.role === 'owner' && item.active !== false),
        subscription: Boolean(tenant.planId && (
            ['trial', 'active'].includes(tenant.subscription?.status)
            || (tenant.license?.endsAt && new Date(tenant.license.endsAt).getTime() > Date.now())
        )),
        menu: Boolean(tenant.publishedMenu?.hash || tenant.publishedMenu?.version || manual.menu === true),
        device: Number(tenant.storage?.deviceCount || 0) > 0 || manual.device === true,
        delivery: Boolean(tenant.features?.onlineOrders || manual.delivery === true)
    };
    const steps = ONBOARDING_STEPS.map(step => ({
        ...step,
        done: evidence[step.id] === true,
        manual: manual[step.id] === true,
        blocked: false
    }));
    return {
        tenantId,
        steps,
        completed: steps.filter(item => item.required && item.done).length,
        required: steps.filter(item => item.required).length,
        percent: Math.round((steps.filter(item => item.required && item.done).length / steps.filter(item => item.required).length) * 100),
        ready: steps.every(item => !item.required || item.done)
    };
}

export async function setOnboardingStep({ actor, store, tenantId, stepId, done = true }) {
    requirePermission(actor, 'platform.tenants.manage');
    const tenant = await loadTenant(store, tenantId);
    assertInput(ONBOARDING_STEPS.some(item => item.id === stepId), 'خطوة غير معروفة');
    const manual = { ...(tenant.onboarding?.manual || {}), [stepId]: done === true };
    const saved = await store.saveTenant({
        ...tenant,
        onboarding: { ...(tenant.onboarding || {}), manual, updatedAt: nowIso() },
        updatedAt: nowIso()
    });
    await audit(store, actor, 'onboarding.step', tenantId, `${done ? 'إنجاز' : 'إلغاء'} خطوة ${stepId}`);
    return getOnboarding({ actor, store, tenantId });
}

// ---------------- ملخص SaaS والتنبيهات ----------------
export async function saasOverview({ actor, store }) {
    requireView(actor);
    const tenants = await store.listTenants();
    const invoices = await store.listInvoices({ limit: 500 });
    const notifications = await store.listNotifications({ limit: 200 });
    const releases = await store.listReleases({ limit: 20 });
    const branches = [];
    const members = [];
    for (const tenant of tenants) {
        branches.push(...await store.listBranches(tenant.id));
        members.push(...await store.listMembers(tenant.id));
    }
    const activeSubs = tenants.filter(t => SUBSCRIPTION_STATUSES[t.subscription?.status]?.active);
    const mrrMinor = activeSubs.reduce((sum, t) => {
        const sub = t.subscription || {};
        const months = BILLING_CYCLES[sub.cycle]?.months || 1;
        return sum + Math.round(Number(sub.priceMinor || 0) / months);
    }, 0);
    const outstanding = invoices.filter(i => ['sent', 'overdue'].includes(i.status));
    const alerts = buildAlerts({ tenants, branches, members, invoices, notifications });
    const overdueInvoices = invoices.filter(i => i.status === 'overdue'
        || (i.status === 'sent' && i.dueAt && new Date(i.dueAt).getTime() < Date.now()));
    return {
        totals: {
            tenants: tenants.length,
            activeTenants: tenants.filter(t => t.status === 'active').length,
            branches: branches.length,
            users: members.length,
            activeSubscriptions: activeSubs.length,
            mrrMinor,
            outstandingMinor: outstanding.reduce((sum, item) => sum + Number(item.amountMinor || 0), 0),
            invoices: invoices.length,
            unreadNotifications: notifications.filter(n => !(n.readBy || []).includes(actor.uid)).length,
            releases: releases.length,
            tenantsWithoutOwner: tenants.filter(t => !members.some(m => m.tenantId === t.id && m.role === 'owner' && m.active !== false)).length,
            tenantsWithoutActiveBranch: tenants.filter(t => !branches.some(b => b.tenantId === t.id && b.status === 'active')).length,
            overdueInvoices: overdueInvoices.length
        },
        alerts,
        recentReleases: releases.slice(0, 5),
        generatedAt: nowIso(),
        version: PLATFORM_VERSION
    };
}

export function buildAlerts({ tenants = [], branches = [], members = [], invoices = [], notifications = [] } = {}) {
    const alerts = [];
    for (const tenant of tenants) {
        const tenantBranches = branches.filter(item => item.tenantId === tenant.id);
        const tenantMembers = members.filter(item => item.tenantId === tenant.id);
        if (!tenantBranches.some(item => item.status === 'active')) {
            alerts.push({ id: `branch:${tenant.id}`, severity: 'warning', tenantId: tenant.id, title: 'لا يوجد فرع نشط', message: `${tenant.name || tenant.id} بلا فرع نشط` });
        }
        if (!tenantMembers.some(item => item.role === 'owner' && item.active !== false)) {
            alerts.push({ id: `owner:${tenant.id}`, severity: 'critical', tenantId: tenant.id, title: 'لا يوجد مالك', message: `${tenant.name || tenant.id} بلا حساب مالك نشط` });
        }
        if (tenant.status === 'active' && tenant.license?.endsAt && new Date(tenant.license.endsAt).getTime() < Date.now()) {
            alerts.push({ id: `license:${tenant.id}`, severity: 'critical', tenantId: tenant.id, title: 'ترخيص منتهٍ', message: `${tenant.name || tenant.id}: الترخيص منتهٍ` });
        } else if (tenant.license?.endsAt) {
            const days = Math.ceil((new Date(tenant.license.endsAt).getTime() - Date.now()) / 86400000);
            if (days >= 0 && days <= 14) alerts.push({ id: `expiring:${tenant.id}`, severity: 'warning', tenantId: tenant.id, title: `ينتهي بعد ${days} يوم`, message: `${tenant.name || tenant.id}: جدّد الترخيص` });
        }
        if (!tenant.subscription) {
            alerts.push({ id: `subscription:${tenant.id}`, severity: 'info', tenantId: tenant.id, title: 'لا اشتراك فوترة', message: `${tenant.name || tenant.id} بلا سجل اشتراك` });
        }
    }
    for (const invoice of invoices) {
        if (invoice.status === 'overdue' || (['sent'].includes(invoice.status) && invoice.dueAt && new Date(invoice.dueAt).getTime() < Date.now())) {
            alerts.push({ id: `invoice:${invoice.id}`, severity: 'warning', tenantId: invoice.tenantId, title: 'فاتورة مستحقة', message: `${invoice.number} — ${(invoice.amountMinor / 100).toFixed(2)} ${invoice.currency}` });
        }
    }
    for (const item of notifications.filter(n => n.type === 'critical' && (n.readBy || []).length === 0)) {
        alerts.push({ id: `notification:${item.id}`, severity: 'critical', tenantId: item.tenantId, title: item.title, message: item.message });
    }
    const order = { critical: 0, warning: 1, info: 2 };
    return alerts.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9)).slice(0, 50);
}
