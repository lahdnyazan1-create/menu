// ============================================================
//  إدارة مكتبة القوالب — لوحة الأدمن (Template Manager)
//  ------------------------------------------------------------
//  - تعرض قوالب template-registry.js كـ seed افتراضي.
//  - تدمج platform/templates من Firestore إن وُجدت (قراءة فقط في الواجهة).
//  - دوال readTemplates / saveTemplate / publishTemplateVersion جاهزة
//    (لا تُستدعى للكتابة من الواجهة في هذه المرحلة؛ لا كتابة فعلية).
//  - رفض قراءة platform/templates (permission-denied) يُتجاهل بصمت
//    وتُستخدم قوالب template-registry.js كـ seed افتراضي.
//  - زر «معاينة» يفتح /r/index.html?template=<id> في تبويب جديد،
//    و«معاينة سريعة» يعرض نموذجاً محلياً داخل اللوحة.
//  - الوصول مقتصر على مالك المنصة فقط (owner) — على مستوى الوحدة والواجهة.
//  - وحدة نقيّة لا تستورد Firebase، لتعمل في المتصفح وNode (self-check).
// ============================================================
import { listTemplates } from '../templates/template-registry.js';

export const TEMPLATE_STATUSES = ['published', 'draft', 'disabled'];

export const LAYOUT_ENUM_KEYS = [
    'headerStyle',
    'categoriesStyle',
    'productsStyle',
    'productCardStyle',
    'cartStyle'
];

// نفس whitelist الموجود في template-schema.js (بدون استيراد دورة)
export const LAYOUT_ENUM_VALUES = {
    headerStyle: ['cover', 'compact', 'hero'],
    categoriesStyle: ['horizontal', 'vertical', 'segmented'],
    productsStyle: ['grid', 'list'],
    productCardStyle: ['image-top', 'image-side', 'image-full'],
    cartStyle: ['bottom-bar', 'floating']
};

export const LAYOUT_ENUM_LABELS = {
    headerStyle: 'نمط الهيدر',
    categoriesStyle: 'نمط الأقسام',
    productsStyle: 'نمط المنتجات',
    productCardStyle: 'نمط بطاقة المنتج',
    cartStyle: 'نمط السلة'
};

export const TEMPLATE_STATUS_LABELS = {
    published: 'منشور',
    draft: 'مسودة',
    disabled: 'معطّل'
};

// بيانات وصفية للقوالب المسجلة في template-registry.js
const SEED_META = {
    legacy: { name: 'القالب الافتراضي (Legacy)', category: 'عام' },
    'coffee-house': { name: 'Coffee House', category: 'كافيهات ومقاهي' },
    luxury: { name: 'Luxury', category: 'مطاعم راقية' },
    dessert: { name: 'Dessert', category: 'حلويات وتشيز كيك' }
};

export function canManageTemplates(user) {
    return !!(user && user.role === 'owner' && user.active !== false);
}

// كشف أخطاء صلاحيات Firestore (permission-denied) للتعامل معها بهدوء
export function isPermissionDeniedError(err) {
    if (!err) return false;
    if (err.code === 'permission-denied' || err.code === 'firestore/permission-denied') return true;
    const msg = typeof err === 'string' ? err : String(err.message || '');
    return /permission[-_ ]?denied|missing or insufficient permissions|insufficient permissions/i.test(msg);
}

export function normalizeLayoutEnums(layout = {}) {
    const source = (layout && typeof layout === 'object') ? layout : {};
    const out = {};
    for (const key of LAYOUT_ENUM_KEYS) {
        const allowed = LAYOUT_ENUM_VALUES[key];
        out[key] = allowed.includes(source[key]) ? source[key] : allowed[0];
    }
    return out;
}

export function formatTemplateDate(value) {
    if (value === null || value === undefined || value === '') return '—';
    let date = null;
    if (typeof value === 'object' && typeof value.toDate === 'function') {
        try { date = value.toDate(); } catch (_) { date = null; }
    } else if (value instanceof Date) {
        date = value;
    } else if (typeof value === 'number' || typeof value === 'string') {
        date = new Date(value);
    }
    if (!date || isNaN(date.getTime())) return '—';
    try {
        return date.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' });
    } catch (_) {
        return date.toISOString().slice(0, 10);
    }
}

// القوالب المسجلة في السجل كـ seed افتراضي لمكتبة القوالب
export function seedTemplates() {
    return listTemplates().map(t => {
        const design = t.design || {};
        const meta = SEED_META[t.id] || {};
        return {
            id: t.id,
            name: design.name || meta.name || t.id,
            category: design.category || meta.category || 'عام',
            version: design.templateVersion || t.version || 1,
            status: 'published',
            layoutEnums: normalizeLayoutEnums(design.layout || {}),
            style: typeof design.style === 'string' ? design.style : '',
            theme: design.theme || null,
            preview: design.preview || design.thumbnail || '',
            createdAt: null,
            updatedAt: null,
            source: 'registry',
            design
        };
    });
}

function requireFs(fs, methods) {
    if (!fs || !fs.db) throw new Error('Firestore adapter غير مكتمل (db مطلوب)');
    for (const m of methods) {
        if (typeof fs[m] !== 'function') throw new Error(`Firestore adapter غير مكتمل (${m} مطلوب)`);
    }
}

// قراءة قوالب المنصة من platform/templates
export async function readTemplates(fs) {
    requireFs(fs, ['collection', 'getDocs']);
    const snap = await fs.getDocs(fs.collection(fs.db, 'platform', 'templates'));
    const out = [];
    if (snap && typeof snap.forEach === 'function') {
        snap.forEach(d => {
            const data = (typeof d.data === 'function') ? d.data() : {};
            out.push({ id: d.id, ...data });
        });
    }
    return out;
}

// حفظ تعريف قالب مركزي في platform/templates/{templateId}
// (جاهزة للاستخدام لاحقاً — لا تُستدعى للكتابة من واجهة هذه المرحلة)
export async function saveTemplate(fs, template) {
    requireFs(fs, ['doc', 'setDoc']);
    if (!template || typeof template !== 'object') throw new Error('بيانات القالب مطلوبة');
    const id = String(template.id || template.templateId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('template.id غير صالح');
    const now = typeof fs.serverTimestamp === 'function' ? fs.serverTimestamp() : new Date().toISOString();
    const data = {
        id,
        name: String(template.name || id),
        category: String(template.category || 'عام'),
        version: Number.isInteger(template.version) && template.version >= 1 ? template.version : 1,
        status: TEMPLATE_STATUSES.includes(template.status) ? template.status : 'draft',
        layoutEnums: normalizeLayoutEnums(template.layoutEnums || template.layout || {}),
        style: typeof template.style === 'string' ? template.style : '',
        createdAt: template.createdAt !== undefined && template.createdAt !== null ? template.createdAt : now,
        updatedAt: now
    };
    const ref = fs.doc(fs.db, 'platform', 'templates', id);
    await fs.setDoc(ref, data, { merge: true });
    return data;
}

// نشر نسخة جديدة في platform/templateVersions/{versionId}
// (جاهزة للاستخدام لاحقاً — لا تُستدعى للكتابة من واجهة هذه المرحلة)
export async function publishTemplateVersion(fs, payload) {
    requireFs(fs, ['doc', 'setDoc']);
    if (!payload || typeof payload !== 'object') throw new Error('بيانات النسخة مطلوبة');
    const templateId = String(payload.templateId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(templateId)) throw new Error('templateId غير صالح');
    const version = Number(payload.version);
    if (!Number.isInteger(version) || version < 1) throw new Error('version يجب أن يكون عدداً صحيحاً >= 1');
    const versionId = String(payload.versionId || `${templateId}-v${version}`).replace(/[^A-Za-z0-9_-]/g, '-');
    const data = {
        templateId,
        version,
        snapshot: payload.snapshot !== undefined ? payload.snapshot : null,
        createdAt: typeof fs.serverTimestamp === 'function' ? fs.serverTimestamp() : new Date().toISOString(),
        changelog: typeof payload.changelog === 'string' ? payload.changelog : ''
    };
    const ref = fs.doc(fs.db, 'platform', 'templateVersions', versionId);
    await fs.setDoc(ref, data, { merge: true });
    return { id: versionId, ...data };
}

// تحديد قالب المطعم: من حقول مستند المطعم إن وُجدت، وإلا من branding/published
async function resolveTenantTemplateId(tenant, fs) {
    const t = tenant || {};
    if (typeof t.templateId === 'string' && t.templateId) return t.templateId;
    if (t.design && typeof t.design.templateId === 'string' && t.design.templateId) return t.design.templateId;
    if (fs && t.slug && typeof fs.doc === 'function' && typeof fs.getDoc === 'function') {
        try {
            const snap = await fs.getDoc(fs.doc(fs.db, 'tenants', t.slug, 'branding', 'published'));
            if (snap && typeof snap.exists === 'function' && snap.exists()) {
                const data = snap.data();
                if (data && typeof data.templateId === 'string' && data.templateId) return data.templateId;
            }
        } catch (_) { /* القواعد قد تمنع القراءة حالياً — نكمل بالافتراضي */ }
    }
    return 'legacy';
}

// حساب عدد المطاعم التي تستخدم كل قالب من بيانات المطاعم
export async function countTenantsByTemplate(tenants = [], fs = null) {
    const counts = {};
    await Promise.all((Array.isArray(tenants) ? tenants : []).map(async t => {
        const id = await resolveTenantTemplateId(t, fs);
        counts[id] = (counts[id] || 0) + 1;
    }));
    return counts;
}

// تحميل المكتبة كاملة: seed + platform/templates + عدد المطاعم
export async function loadTemplateLibrary({ fs = null, tenants = [], user = null } = {}) {
    if (!canManageTemplates(user)) {
        return { allowed: false, error: 'إدارة القوالب متاحة لمالك المنصة فقط.', templates: [] };
    }
    const seeds = seedTemplates();
    let cloud = [];
    let cloudError = null;
    let cloudDenied = false;
    if (fs) {
        try {
            cloud = await readTemplates(fs);
        } catch (err) {
            // A1: رفض القواعد (permission-denied) يُتجاهل بصمت وتُستخدم قوالب السجل
            if (isPermissionDeniedError(err)) {
                cloudDenied = true;
                cloudError = null;
            } else {
                cloudError = err && err.message ? err.message : String(err);
            }
            cloud = [];
        }
    }
    const byId = new Map(seeds.map(t => [t.id, { ...t }]));
    for (const raw of cloud) {
        if (!raw || !raw.id) continue;
        const base = byId.get(raw.id) || {};
        const merged = {
            ...base,
            ...raw,
            id: raw.id,
            name: raw.name || base.name || raw.id,
            category: raw.category || base.category || 'عام',
            version: raw.version !== undefined ? raw.version : (base.version || 1),
            status: TEMPLATE_STATUSES.includes(raw.status) ? raw.status : (base.status || 'draft'),
            layoutEnums: raw.layoutEnums
                ? normalizeLayoutEnums(raw.layoutEnums)
                : (base.layoutEnums || normalizeLayoutEnums(raw.layout || {})),
            style: typeof raw.style === 'string' ? raw.style : (base.style || ''),
            preview: raw.preview || raw.thumbnail || base.preview || '',
            createdAt: raw.createdAt !== undefined ? raw.createdAt : (base.createdAt || null),
            updatedAt: raw.updatedAt !== undefined ? raw.updatedAt : (base.updatedAt || null),
            source: 'cloud',
            design: raw.design || base.design || null
        };
        byId.set(raw.id, merged);
    }
    const counts = await countTenantsByTemplate(tenants, fs);
    const templates = Array.from(byId.values()).map(t => ({
        ...t,
        tenantsCount: counts[t.id] || 0
    }));
    return { allowed: true, templates, cloudError, cloudCount: cloud.length, cloudDenied };
}

// نسخة هيكلية من قالب موجود (للإنشاء أو النسخ) — تعديل محلي فقط
export function buildClonedTemplate(base, { id, name, category } = {}) {
    const source = base || {};
    let designClone = null;
    if (source.design && typeof source.design === 'object') {
        try { designClone = JSON.parse(JSON.stringify(source.design)); } catch (_) { designClone = source.design; }
    }
    return {
        ...source,
        id: String(id || '').trim(),
        name: String(name || source.name || id || '').trim(),
        category: String(category || source.category || 'عام'),
        version: 1,
        status: 'draft',
        layoutEnums: normalizeLayoutEnums(source.layoutEnums || source.layout || {}),
        style: typeof source.style === 'string' ? source.style : '',
        createdAt: null,
        updatedAt: null,
        tenantsCount: 0,
        source: 'local',
        design: designClone
    };
}

// ---------- واجهة المكتبة (DOM) ----------
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeColor(value) {
    return typeof value === 'string' && /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/.test(value) ? value : '';
}

function uniqueTemplateId(baseId, existingIds) {
    const clean = String(baseId || 'template').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'template';
    if (!existingIds.has(clean)) return clean;
    let i = 2;
    while (existingIds.has(`${clean}-${i}`)) i++;
    return `${clean}-${i}`;
}

/**
 * إنشاء مدير القوالب داخل عنصر mount.
 * options: { fs, getTenants, getUser, toast }
 * ملاحظة: كل الإجراءات (إنشاء/نسخ/تعديل/تعطيل) محلية للمعاينة فقط
 * ولا تكتب أي بيانات إلى platform/templates في هذه المرحلة.
 */
export function createTemplateManager(mount, options = {}) {
    if (!mount) return { refresh: async () => {}, destroy: () => {} };

    const notify = (msg, type = 'success') => {
        if (typeof options.toast === 'function') options.toast(msg, type);
    };
    const getTenants = () => (typeof options.getTenants === 'function' ? options.getTenants() : []);
    const getUser = () => (typeof options.getUser === 'function' ? options.getUser() : null);

    const state = {
        templates: [],
        loading: true,
        loaded: false,
        cloudError: null,
        note: ''
    };
    let refreshSeq = 0;
    let modalEl = null;

    function renderDenied() {
        mount.innerHTML = `
            <div class="panel">
                <div class="empty-state">
                    <i class="fa-solid fa-lock"></i>
                    <p>إدارة مكتبة القوالب متاحة لمالك المنصة فقط.</p>
                </div>
            </div>`;
    }

    function prefillShell() {
        mount.innerHTML = `
            <div class="tpl-toolbar">
                <div class="tpl-toolbar-info">
                    <span class="tpl-count" data-tpl-count>—</span>
                    <span class="hint">السجل المدمج (seed) + platform/templates إن وُجدت — الوصول للمالك فقط</span>
                </div>
                <button type="button" class="btn btn-gold btn-sm" data-tpl-act="create">
                    <i class="fa-solid fa-plus"></i> إنشاء قالب
                </button>
            </div>
            <div class="tpl-notice" data-tpl-notice style="display:none;"></div>
            <div class="tpl-grid" data-tpl-grid>
                <div class="loading-line">جاري تحميل مكتبة القوالب...</div>
            </div>
            <div class="hint" style="margin-top:14px;line-height:1.9;">
                ملاحظة: إنشاء/نسخ/تعديل/تعطيل القوالب هنا تعديلات محلية للمعاينة فقط — الحفظ السحابي إلى
                platform/templates يُفعَّل بعد نشر قواعد Firestore المخصصة.<br>
                زر «معاينة» يفتح <b dir="ltr">/r/index.html?template=&lt;id&gt;</b> في تبويب جديد؛
                «معاينة سريعة» تعرض نموذجاً محلياً داخل اللوحة (دعم وضع القالب في صفحة المنيو العامة يُستكمل في مرحلة لاحقة).
            </div>`;
        mount.addEventListener('click', onMountClick);
    }

    function onMountClick(e) {
        const btn = e.target.closest('[data-tpl-act]');
        if (!btn || !mount.contains(btn)) return;
        handleAction(btn, e);
    }

    // كل إجراءات المكتبة تمر من هنا — حماية إضافية على مستوى الوحدة
    // (حتى لو استُدعي العنصر من DOM معدّل، لا يُنفَّذ أي إجراء لغير المالك).
    function handleAction(btn, event) {
        if (!btn) return;
        const act = btn.dataset.tplAct;
        const id = btn.dataset.id;
        if (act === 'modal-close') return closeModal();
        if (act === 'modal-save') {
            if (!canManageTemplates(getUser())) return renderDenied();
            return handleModalSave();
        }
        if (!canManageTemplates(getUser())) {
            if (act === 'preview' && event && typeof event.preventDefault === 'function') event.preventDefault();
            renderDenied();
            return notify('إدارة القوالب متاحة لمالك المنصة فقط', 'error');
        }
        if (act === 'create') return openCloneModal(null, false);
        if (act === 'duplicate' && id) return openCloneModal(id, true);
        if (act === 'edit' && id) return openEditModal(id);
        // A4: «معاينة» رابط <a> يفتح /r/index.html?template=<id> في تبويب جديد — لا نمنع السلوك الافتراضي
        if (act === 'preview') return;
        if (act === 'quick-preview' && id) return openPreviewModal(id);
        if (act === 'toggle' && id) return toggleStatus(id);
    }

    function ensureModal() {
        if (modalEl && document.body.contains(modalEl)) return modalEl;
        modalEl = document.createElement('div');
        modalEl.className = 'modal-overlay';
        modalEl.id = 'tplManagerModal';
        modalEl.innerHTML = `
            <div class="modal-box" style="max-width:680px;">
                <div class="modal-close-row">
                    <button type="button" class="btn btn-sm btn-ghost" data-tpl-act="modal-close">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
                <div data-tpl-modal-body></div>
            </div>`;
        document.body.appendChild(modalEl);
        modalEl.addEventListener('click', (e) => {
            if (e.target === modalEl) return closeModal();
            const btn = e.target.closest('[data-tpl-act]');
            if (btn && modalEl.contains(btn)) handleAction(btn, e);
        });
        return modalEl;
    }

    function openModal(html) {
        const el = ensureModal();
        const body = el.querySelector('[data-tpl-modal-body]');
        body.innerHTML = html;
        el.classList.add('open');
        mount._tplModalMode = body.querySelector('[data-modal-fields]')?.dataset.mode || '';
    }

    function closeModal() {
        if (modalEl) modalEl.classList.remove('open');
        mount._tplModalMode = '';
        mount._tplModalBaseId = '';
        mount._tplModalId = '';
    }

    function statusLabel(status) {
        return TEMPLATE_STATUS_LABELS[status] || status || '—';
    }

    function enumsListHtml(t) {
        const enums = normalizeLayoutEnums(t.layoutEnums || {});
        return LAYOUT_ENUM_KEYS.map(k =>
            `<li><span>${escapeHtml(k)}</span>: <b>${escapeHtml(enums[k])}</b></li>`
        ).join('');
    }

    function previewThumbHtml(t) {
        if (t.preview) {
            return `<img src="${escapeHtml(t.preview)}" alt="${escapeHtml(t.name)}" onerror="this.style.display='none'">`;
        }
        // معاينة مصغرة مرمّزة من ألوان القالب (عند عدم توفر صورة preview)
        const theme = (t.theme && typeof t.theme === 'object') ? t.theme : (t.design && t.design.theme) || {};
        const primary = safeColor(theme.primary);
        const secondary = safeColor(theme.secondary);
        const bg = safeColor(theme.backgroundSoft) || safeColor(theme.background);
        const surface = safeColor(theme.surface);
        if (primary || bg || surface) {
            return `<div class="tpl-thumb-fallback tpl-thumb-theme" style="background:${bg || '#f5f6fa'};">
                <span class="tpl-mini-head" style="background:linear-gradient(135deg,${primary || '#b38f4f'},${secondary || primary || '#8c6d31'});"></span>
                <span class="tpl-mini-row" style="background:${surface || '#ffffff'};border-color:${primary || '#b38f4f'}44;"></span>
                <span class="tpl-mini-row" style="background:${surface || '#ffffff'};border-color:${primary || '#b38f4f'}44;"></span>
                <span class="tpl-mini-dot" style="background:${primary || '#b38f4f'};"></span>
            </div>`;
        }
        return `<div class="tpl-thumb-fallback"><i class="fa-solid fa-palette"></i><span>${escapeHtml(t.id)}</span></div>`;
    }

    function cardHtml(t) {
        const enums = normalizeLayoutEnums(t.layoutEnums || {});
        const enumsTitle = LAYOUT_ENUM_KEYS.map(k => `${k}: ${enums[k]}`).join(' | ');
        const disabled = t.status === 'disabled';
        return `
            <article class="tpl-card" data-tpl-id="${escapeHtml(t.id)}" title="${escapeHtml(enumsTitle)}">
                <div class="tpl-thumb">
                    ${previewThumbHtml(t)}
                    <span class="tpl-status tpl-status-${escapeHtml(t.status || 'draft')}">${escapeHtml(statusLabel(t.status))}</span>
                </div>
                <div class="tpl-card-body">
                    <div class="tpl-card-head">
                        <h3>${escapeHtml(t.name || t.id)}</h3>
                        <span class="tpl-card-tags">
                            ${t.source === 'local' ? '<span class="tpl-local-badge" title="قالب أُنشئ أو عُدّل محلياً في هذه الجلسة ولم يُحفظ في Firestore">محلي (مؤقت)</span>' : ''}
                            <span class="tpl-version">v${escapeHtml(t.version ?? 1)}</span>
                        </span>
                    </div>
                    <div class="tpl-category">${escapeHtml(t.category || 'عام')}</div>
                    <div class="tpl-meta">
                        <span title="عدد المطاعم التي تستخدم هذا القالب"><i class="fa-solid fa-store"></i> ${Number(t.tenantsCount) || 0} مطعم</span>
                        <span title="آخر تحديث"><i class="fa-regular fa-clock"></i> ${escapeHtml(formatTemplateDate(t.updatedAt))}</span>
                    </div>
                    <details class="tpl-details">
                        <summary>تفاصيل التخطيط (Layout enums)</summary>
                        <ul class="tpl-enums">${enumsListHtml(t)}</ul>
                    </details>
                    ${t.style ? `<details class="tpl-details"><summary>CSS القالب</summary><pre class="tpl-css">${escapeHtml(t.style)}</pre></details>` : ''}
                    <div class="tpl-source">المصدر: ${t.source === 'cloud' ? 'platform/templates (Firestore)' : (t.source === 'local' ? 'تعديل محلي غير محفوظ' : 'سجل القوالب المدمج (seed)')}</div>
                    <div class="tpl-actions">
                        <button type="button" class="btn btn-sm btn-dark" data-tpl-act="edit" data-id="${escapeHtml(t.id)}"><i class="fa-solid fa-sliders"></i> تعديل الإعدادات</button>
                        <a class="btn btn-sm btn-ghost" data-tpl-act="preview" data-id="${escapeHtml(t.id)}" href="/r/index.html?template=${encodeURIComponent(t.id)}" target="_blank" rel="noopener" title="فتح /r/index.html?template=${escapeHtml(t.id)} في تبويب جديد"><i class="fa-solid fa-eye"></i> معاينة</a>
                        <button type="button" class="btn btn-sm btn-ghost" data-tpl-act="quick-preview" data-id="${escapeHtml(t.id)}" title="معاينة محلية سريعة داخل اللوحة"><i class="fa-solid fa-magnifying-glass"></i> معاينة سريعة</button>
                        <button type="button" class="btn btn-sm btn-ghost" data-tpl-act="duplicate" data-id="${escapeHtml(t.id)}"><i class="fa-solid fa-copy"></i> نسخ</button>
                        <button type="button" class="btn btn-sm ${disabled ? 'btn-green' : 'btn-red'}" data-tpl-act="toggle" data-id="${escapeHtml(t.id)}">
                            <i class="fa-solid ${disabled ? 'fa-circle-check' : 'fa-ban'}"></i> ${disabled ? 'تفعيل' : 'تعطيل'}
                        </button>
                    </div>
                </div>
            </article>`;
    }

    function render() {
        const grid = mount.querySelector('[data-tpl-grid]');
        const countEl = mount.querySelector('[data-tpl-count]');
        const noticeEl = mount.querySelector('[data-tpl-notice]');
        if (!grid) return;
        if (countEl) countEl.textContent = `${state.templates.length} قالب`;
        if (noticeEl) {
            const parts = [];
            if (state.cloudError) {
                parts.push('تعذر قراءة قوالب platform/templates حالياً — تُعرض القوالب المدمجة من السجل.');
            }
            if (state.note) parts.push(escapeHtml(state.note));
            if (parts.length) {
                noticeEl.innerHTML = parts.join('<br>');
                noticeEl.style.display = 'block';
            } else {
                noticeEl.style.display = 'none';
            }
        }
        if (!state.templates.length) {
            grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><i class="fa-solid fa-layer-group"></i>لا توجد قوالب بعد.</div>`;
            return;
        }
        grid.innerHTML = state.templates.map(cardHtml).join('');
    }

    function findTemplate(id) {
        return state.templates.find(t => t.id === id) || null;
    }

    function openCloneModal(baseId, isDuplicate) {
        const base = findTemplate(baseId) || state.templates[0];
        if (!base) return notify('لا توجد قوالب للاستنساخ منها', 'error');
        const existingIds = new Set(state.templates.map(t => t.id));
        const suggestedId = isDuplicate
            ? uniqueTemplateId(`${base.id}-copy`, existingIds)
            : uniqueTemplateId('new-template', existingIds);
        const optionsHtml = state.templates.map(t =>
            `<option value="${escapeHtml(t.id)}" ${t.id === base.id ? 'selected' : ''}>${escapeHtml(t.name)} (${escapeHtml(t.id)})</option>`
        ).join('');
        openModal(`
            <h3><i class="fa-solid fa-layer-group"></i> ${isDuplicate ? 'نسخ قالب' : 'إنشاء قالب جديد'}</h3>
            <div class="hint">استنساخ هيكلي من قالب موجود — يُنشأ كمسودة محلية (بدون كتابة في Firestore).</div>
            <div data-modal-fields data-mode="${isDuplicate ? 'duplicate' : 'create'}">
                <label>القالب الأساسي</label>
                <select data-mf="baseId" ${isDuplicate ? 'disabled' : ''}>${optionsHtml}</select>
                <label>معرّف القالب الجديد (إنجليزي)</label>
                <input type="text" data-mf="id" dir="ltr" value="${escapeHtml(suggestedId)}">
                <label>اسم القالب</label>
                <input type="text" data-mf="name" value="${escapeHtml(isDuplicate ? base.name + ' — نسخة' : base.name + ' — قالب جديد')}">
                <label>التصنيف</label>
                <input type="text" data-mf="category" value="${escapeHtml(base.category || 'عام')}">
                <div class="modal-actions">
                    <button type="button" class="btn btn-green" data-tpl-act="modal-save"><i class="fa-solid fa-check"></i> حفظ محلي</button>
                    <button type="button" class="btn btn-ghost" data-tpl-act="modal-close">إلغاء</button>
                </div>
            </div>`);
        mount._tplModalMode = 'clone';
        mount._tplModalBaseId = base.id;
    }

    function openEditModal(id) {
        const t = findTemplate(id);
        if (!t) return;
        const enums = normalizeLayoutEnums(t.layoutEnums || {});
        const enumSelects = LAYOUT_ENUM_KEYS.map(key => {
            const options = LAYOUT_ENUM_VALUES[key].map(v =>
                `<option value="${escapeHtml(v)}" ${enums[key] === v ? 'selected' : ''}>${escapeHtml(v)}</option>`
            ).join('');
            return `<div><label>${escapeHtml(LAYOUT_ENUM_LABELS[key] || key)}</label><select data-mf-enum="${escapeHtml(key)}">${options}</select></div>`;
        }).join('');
        const statusOptions = TEMPLATE_STATUSES.map(s =>
            `<option value="${s}" ${t.status === s ? 'selected' : ''}>${escapeHtml(statusLabel(s))}</option>`
        ).join('');
        openModal(`
            <h3><i class="fa-solid fa-sliders"></i> تعديل إعدادات القالب</h3>
            <div class="hint">تعديل محلي فقط — لا يُكتب إلى platform/templates في هذه المرحلة.</div>
            <div data-modal-fields data-mode="edit" data-id="${escapeHtml(t.id)}">
                <div class="modal-2col">
                    <div><label>الاسم</label><input type="text" data-mf="name" value="${escapeHtml(t.name || '')}"></div>
                    <div><label>التصنيف</label><input type="text" data-mf="category" value="${escapeHtml(t.category || '')}"></div>
                    <div><label>الحالة</label><select data-mf="status">${statusOptions}</select></div>
                    <div><label>المعرّف (ثابت)</label><input type="text" dir="ltr" value="${escapeHtml(t.id)}" disabled></div>
                </div>
                <label style="margin-top:16px;">أنماط التخطيط (Layout enums)</label>
                <div class="modal-2col">${enumSelects}</div>
                <label>CSS القالب (style)</label>
                <textarea data-mf="style" rows="5" dir="ltr" style="font-family:ui-monospace,Menlo,monospace;font-size:0.75rem;">${escapeHtml(t.style || '')}</textarea>
                <div class="modal-actions">
                    <button type="button" class="btn btn-green" data-tpl-act="modal-save"><i class="fa-solid fa-check"></i> تطبيق محلي</button>
                    <button type="button" class="btn btn-ghost" data-tpl-act="modal-close">إلغاء</button>
                </div>
            </div>`);
        mount._tplModalMode = 'edit';
    }

    function openPreviewModal(id) {
        const t = findTemplate(id);
        if (!t) return;
        const enums = normalizeLayoutEnums(t.layoutEnums || {});
        const theme = (t.theme && typeof t.theme === 'object') ? t.theme : (t.design && t.design.theme) || {};
        const primary = safeColor(theme.primary) || '#b38f4f';
        const secondary = safeColor(theme.secondary) || '#8c6d31';
        const bg = safeColor(theme.backgroundSoft) || safeColor(theme.background) || '#fcfcfc';
        const surface = safeColor(theme.surface) || '#ffffff';
        const text = safeColor(theme.text) || '#1e272e';
        const s = statusLabel(t.status);
        openModal(`
            <h3><i class="fa-solid fa-eye"></i> معاينة القالب — ${escapeHtml(t.name || t.id)}</h3>
            <div class="hint">${escapeHtml(t.category || 'عام')} • الإصدار v${escapeHtml(t.version ?? 1)} • الحالة: ${escapeHtml(s)}</div>
            <div class="tpl-preview" style="margin-top:14px;background:${bg};color:${text};">
                <div class="tpl-preview-head" style="background:linear-gradient(135deg,${primary},${secondary});">
                    <div class="tpl-preview-logo"></div>
                    <b style="color:#fff;">${escapeHtml(t.name || t.id)}</b>
                </div>
                <div class="tpl-preview-body">
                    <span style="font-size:0.68rem;font-weight:800;color:${primary};">header: ${escapeHtml(enums.headerStyle)} • categories: ${escapeHtml(enums.categoriesStyle)}</span>
                    <div class="tpl-preview-card" style="background:${surface};border:1px solid ${primary}33;">
                        <span>منتج تجريبي</span>
                        <span style="color:${primary};">12 ₪</span>
                        <div class="tpl-preview-thumb" style="background:${secondary}55;"></div>
                    </div>
                    <div class="tpl-preview-card" style="background:${surface};border:1px solid ${primary}33;">
                        <span>منتج تجريبي 2</span>
                        <span style="color:${primary};">18 ₪</span>
                        <div class="tpl-preview-thumb" style="background:${primary}55;"></div>
                    </div>
                    <span style="font-size:0.66rem;color:#8a8e9b;">products: ${escapeHtml(enums.productsStyle)} • card: ${escapeHtml(enums.productCardStyle)} • cart: ${escapeHtml(enums.cartStyle)}</span>
                </div>
            </div>
            <div class="tpl-details" style="margin-top:14px;">
                <ul class="tpl-enums">${enumsListHtml(t)}</ul>
            </div>
            <div class="modal-actions">
                <button type="button" class="btn btn-ghost" data-tpl-act="modal-close">إغلاق</button>
            </div>`);
        mount._tplModalMode = 'preview';
        mount._tplModalId = t.id;
    }

    function handleModalSave() {
        const mode = mount._tplModalMode;
        const el = modalEl && modalEl.querySelector('[data-modal-fields]');
        if (!el) return;
        if (mode === 'clone') {
            const baseSelect = el.querySelector('[data-mf="baseId"]');
            const baseId = (baseSelect && !baseSelect.disabled) ? baseSelect.value : mount._tplModalBaseId;
            const base = findTemplate(baseId) || state.templates[0];
            const rawId = String(el.querySelector('[data-mf="id"]')?.value || '').trim().toLowerCase();
            if (!/^[a-z0-9][a-z0-9_-]{1,79}$/.test(rawId)) {
                return notify('المعرّف يجب أن يكون أحرفاً إنجليزية صغيرة/أرقام/شرطة (حرفان على الأقل)', 'error');
            }
            if (findTemplate(rawId)) return notify('هذا المعرّف مستخدم بالفعل', 'error');
            const clone = buildClonedTemplate(base, {
                id: rawId,
                name: String(el.querySelector('[data-mf="name"]')?.value || '').trim() || rawId,
                category: String(el.querySelector('[data-mf="category"]')?.value || '').trim() || 'عام'
            });
            state.templates.push(clone);
            state.note = `تم إنشاء «${clone.name}» (${clone.id}) محلياً — لم يُحفظ في platform/templates.`;
            closeModal();
            render();
            return notify('تم إنشاء القالب محلياً');
        }
        if (mode === 'edit') {
            const id = el.dataset.id;
            const t = findTemplate(id);
            if (!t) return;
            t.name = String(el.querySelector('[data-mf="name"]')?.value || '').trim() || t.name;
            t.category = String(el.querySelector('[data-mf="category"]')?.value || '').trim() || 'عام';
            const status = el.querySelector('[data-mf="status"]')?.value;
            if (TEMPLATE_STATUSES.includes(status)) t.status = status;
            const nextEnums = {};
            for (const key of LAYOUT_ENUM_KEYS) {
                const val = el.querySelector(`[data-mf-enum="${key}"]`)?.value;
                nextEnums[key] = LAYOUT_ENUM_VALUES[key].includes(val) ? val : LAYOUT_ENUM_VALUES[key][0];
            }
            t.layoutEnums = nextEnums;
            t.style = String(el.querySelector('[data-mf="style"]')?.value || '');
            t.source = t.source === 'cloud' ? 'cloud' : 'local';
            state.note = `تم تعديل «${t.name}» (${t.id}) محلياً — لم يُحفظ في platform/templates.`;
            closeModal();
            render();
            return notify('تم تطبيق التعديلات محلياً');
        }
    }

    function toggleStatus(id) {
        const t = findTemplate(id);
        if (!t) return;
        if (t.status === 'disabled') {
            t.status = TEMPLATE_STATUSES.includes(t._statusBeforeDisable) && t._statusBeforeDisable !== 'disabled'
                ? t._statusBeforeDisable : 'published';
            delete t._statusBeforeDisable;
        } else {
            t._statusBeforeDisable = t.status;
            t.status = 'disabled';
        }
        if (t.source === 'registry') t.source = 'local';
        state.note = `تم ${t.status === 'disabled' ? 'تعطيل' : 'تفعيل'} «${t.name}» محلياً — لم يُحفظ في platform/templates.`;
        render();
        notify(t.status === 'disabled' ? 'تم تعطيل القالب محلياً' : 'تم تفعيل القالب محلياً');
    }

    async function refresh() {
        const user = getUser();
        if (!canManageTemplates(user)) {
            renderDenied();
            return { allowed: false };
        }
        if (!mount.querySelector('[data-tpl-grid]')) prefillShell();
        const seq = ++refreshSeq;
        if (!state.loaded) {
            const grid = mount.querySelector('[data-tpl-grid]');
            if (grid) grid.innerHTML = '<div class="loading-line">جاري تحميل مكتبة القوالب...</div>';
        }
        const result = await loadTemplateLibrary({
            fs: options.fs || null,
            tenants: getTenants(),
            user
        });
        if (seq !== refreshSeq) return result;
        if (!result.allowed) {
            renderDenied();
            return result;
        }
        state.templates = result.templates;
        state.cloudError = result.cloudError || null;
        state.loading = false;
        state.loaded = true;
        render();
        return result;
    }

    function destroy() {
        closeModal();
        if (modalEl && modalEl.parentNode) modalEl.parentNode.removeChild(modalEl);
        modalEl = null;
        mount.removeEventListener('click', onMountClick);
        mount.innerHTML = '';
    }

    // إذا كان المستخدم غير مالك نعرض الرفض فوراً دون أي قراءة
    if (!canManageTemplates(getUser())) {
        renderDenied();
    }

    return { refresh, destroy };
}
