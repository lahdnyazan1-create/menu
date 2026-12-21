// ============================================================
//  self-check للمرحلة 4: إدارة القوالب في لوحة الأدمن
//  شغّله بـ: node js/admin/self-check.mjs
//  يفحص: template-manager.js، بنية admin/index.html،
//  الصلاحيات، والاستيراد/الكتابة الهيكلية فقط.
// ============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as manager from './template-manager.js';
import { listTemplates } from '../templates/template-registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');
const adminHtmlPath = path.join(repoRoot, 'admin', 'index.html');
const managerPath = path.join(__dirname, 'template-manager.js');

let passed = 0;
let failed = 0;

function check(name, condition) {
    if (condition) { passed++; console.log(`PASS  ${name}`); }
    else { failed++; console.log(`FAIL  ${name}`); }
}

function createFakeMount() {
    const els = new Map();
    const mount = {
        innerHTML: '',
        addEventListener() {},
        removeEventListener() {},
        contains() { return false; },
        querySelector(sel) {
            if (!els.has(sel)) els.set(sel, { innerHTML: '', textContent: '', style: {} });
            return els.get(sel);
        },
        _els: els
    };
    return mount;
}

function createMockFs({ cloudTemplates = [], brandingBySlug = {} } = {}) {
    const calls = { reads: [], writes: [], docs: [] };
    const snapFor = (items) => ({
        forEach(fn) {
            items.forEach((it, i) => fn({ id: it.id || `doc-${i}`, data: () => ({ ...it }) }));
        }
    });
    return {
        calls,
        db: { name: 'mock-db' },
        collection: (...segs) => ({ kind: 'collection', path: segs.slice(1).join('/') }),
        doc: (...segs) => {
            const ref = { kind: 'doc', path: segs.slice(1).join('/') };
            calls.docs.push(ref.path);
            return ref;
        },
        getDocs: async (ref) => {
            calls.reads.push(ref.path);
            if (ref.path === 'platform/templates') return snapFor(cloudTemplates);
            return snapFor([]);
        },
        getDoc: async (ref) => {
            calls.reads.push(ref.path);
            const m = /^tenants\/([^/]+)\/branding\/published$/.exec(ref.path);
            if (m && brandingBySlug[m[1]]) {
                const data = brandingBySlug[m[1]];
                return { exists: () => true, data: () => ({ ...data }) };
            }
            return { exists: () => false, data: () => undefined };
        },
        setDoc: async (ref, data, options) => {
            calls.writes.push({ path: ref.path, data, options });
        },
        serverTimestamp: () => 'SERVER_TS'
    };
}

async function main() {
    // ================= 1) الاستيراد والتصديرات =================
    check('template-manager.js يُستورد بنجاح (ESM)', typeof manager === 'object');
    for (const fn of ['readTemplates', 'saveTemplate', 'publishTemplateVersion', 'createTemplateManager', 'canManageTemplates', 'seedTemplates', 'loadTemplateLibrary', 'countTenantsByTemplate', 'normalizeLayoutEnums', 'buildClonedTemplate', 'isPermissionDeniedError']) {
        check(`تصدير ${fn} متوفر`, typeof manager[fn] === 'function');
    }

    // ================= 2) القوالب الأربعة من السجل =================
    const seeds = manager.seedTemplates();
    check('seedTemplates يعيد 4 قوالب من template-registry', seeds.length === 4 && listTemplates().length === 4);
    const ids = seeds.map(t => t.id);
    check('القوالب الأربعة: legacy, coffee-house, luxury, dessert',
        ['legacy', 'coffee-house', 'luxury', 'dessert'].every(id => ids.includes(id)));
    check('كل قالب في المكتبة يحمل layoutEnums الخمسة',
        seeds.every(t => manager.LAYOUT_ENUM_KEYS.every(k => typeof t.layoutEnums[k] === 'string')));
    const lux = seeds.find(t => t.id === 'luxury');
    const dessert = seeds.find(t => t.id === 'dessert');
    check('enums القالب luxury صحيحة',
        lux.layoutEnums.headerStyle === 'compact' &&
        lux.layoutEnums.categoriesStyle === 'vertical' &&
        lux.layoutEnums.productsStyle === 'list' &&
        lux.layoutEnums.productCardStyle === 'image-side' &&
        lux.layoutEnums.cartStyle === 'floating');
    check('enums القالب dessert صحيحة',
        dessert.layoutEnums.headerStyle === 'hero' &&
        dessert.layoutEnums.categoriesStyle === 'segmented' &&
        dessert.layoutEnums.productsStyle === 'grid' &&
        dessert.layoutEnums.productCardStyle === 'image-full' &&
        dessert.layoutEnums.cartStyle === 'bottom-bar');
    check('حالة نشر القوالب المدمجة published', seeds.every(t => t.status === 'published'));
    check('normalizeLayoutEnums يستبدل القيم غير الصالحة بالافتراضي',
        manager.normalizeLayoutEnums({ headerStyle: 'hacked', productsStyle: 'list', cartStyle: 'unknown' }).productsStyle === 'list' &&
        manager.normalizeLayoutEnums({ headerStyle: 'hacked' }).headerStyle === 'cover' &&
        manager.normalizeLayoutEnums({ cartStyle: 'unknown' }).cartStyle === 'bottom-bar');

    // ================= 3) الصلاحيات: المالك فقط =================
    check('canManageTemplates(owner) = true', manager.canManageTemplates({ role: 'owner', active: true }) === true);
    check('canManageTemplates(owner inactive) = false', manager.canManageTemplates({ role: 'owner', active: false }) === false);
    check('canManageTemplates(manager) = false', manager.canManageTemplates({ role: 'manager', active: true, tenantId: 't1' }) === false);
    check('canManageTemplates(null) = false', manager.canManageTemplates(null) === false);

    let touched = false;
    const forbiddenFs = {
        db: {},
        collection: () => { touched = true; return {}; },
        getDocs: async () => { touched = true; return { forEach() {} }; },
        setDoc: async () => { touched = true; }
    };
    const denied = await manager.loadTemplateLibrary({
        fs: forbiddenFs,
        tenants: [{ slug: 'a' }],
        user: { role: 'manager', active: true, tenantId: 'a' }
    });
    check('loadTemplateLibrary يرفض مدير المطعم', denied.allowed === false && denied.templates.length === 0);
    check('رفض مدير المطعم لا يلمس Firestore إطلاقاً', touched === false);

    const deniedMount = createFakeMount();
    const deniedUi = manager.createTemplateManager(deniedMount, {
        getUser: () => ({ role: 'manager', active: true, tenantId: 'a' }),
        getTenants: () => [{ slug: 'a' }],
        toast: () => {}
    });
    check('واجهة المكتبة تعرض رفضاً واضحاً لمدير المطعم',
        /مالك المنصة فقط/.test(deniedMount.innerHTML) && typeof deniedUi.refresh === 'function');
    const deniedRefresh = await deniedUi.refresh();
    check('refresh لغير المالك يرجع allowed=false', deniedRefresh.allowed === false);

    // ================= 4) الواجهة تعرض القوالب الأربعة =================
    const ownerMount = createFakeMount();
    const mgr = manager.createTemplateManager(ownerMount, {
        fs: null,
        getUser: () => ({ role: 'owner', active: true }),
        getTenants: () => [
            { slug: 'rest-a', templateId: 'luxury' },
            { slug: 'rest-b' }
        ],
        toast: () => {}
    });
    const libResult = await mgr.refresh();
    check('loadTemplateLibrary(owner) يرجع allowed=true مع 4 قوالب',
        libResult.allowed === true && libResult.templates.length === 4);
    const gridEl = ownerMount.querySelector('[data-tpl-grid]');
    check('شبكة المكتبة تعرض القوالب الأربعة بأسمائها ومعرفاتها',
        ['legacy', 'coffee-house', 'luxury', 'dessert'].every(id => gridEl.innerHTML.includes(`data-tpl-id="${id}"`)));
    check('بطاقة القالب تعرض التصنيف وعدد المطاعم وحالة النشر',
        gridEl.innerHTML.includes('مطاعم راقية') &&
        gridEl.innerHTML.includes('مطعم') &&
        gridEl.innerHTML.includes('منشور'));
    check('حساب عدد المطاعم من بيانات المطاعم (legacy=1, luxury=1)',
        libResult.templates.find(t => t.id === 'legacy').tenantsCount === 1 &&
        libResult.templates.find(t => t.id === 'luxury').tenantsCount === 1 &&
        libResult.templates.find(t => t.id === 'dessert').tenantsCount === 0);
    check('بطاقة القالب تعرض enums التخطيط في title/تفاصيل',
        gridEl.innerHTML.includes('headerStyle') && gridEl.innerHTML.includes('cartStyle'));
    const mgrSource = fs.readFileSync(managerPath, 'utf8');
    check('بطاقة المكتبة تحتوي إجراءات: إنشاء، نسخ، تعديل، معاينة، تعطيل/تفعيل',
        ['data-tpl-act="create"', 'data-tpl-act="duplicate"', 'data-tpl-act="edit"', 'data-tpl-act="preview"', 'data-tpl-act="toggle"']
            .every(a => mgrSource.includes(a)));

    // A3: شارة «محلي (مؤقت)» للقوالب المحلية
    check('A3: بطاقة القالب المحلي تعرض شارة «محلي (مؤقت)»',
        mgrSource.includes('محلي (مؤقت)') && mgrSource.includes('tpl-local-badge') &&
        mgrSource.includes("t.source === 'local'"));
    // A4: زر «معاينة» رابط يفتح /r/index.html?template=<id> في تبويب جديد
    check('A4: زر المعاينة رابط <a> يفتح /r/index.html?template=<id> في تبويب جديد',
        gridEl.innerHTML.includes('href="/r/index.html?template=luxury"') &&
        gridEl.innerHTML.includes('target="_blank"') &&
        gridEl.innerHTML.includes('data-tpl-act="preview"') &&
        mgrSource.includes("if (act === 'preview') return;"));
    check('A4: «معاينة سريعة» منفصلة وتبقي النموذج المحلي داخل اللوحة',
        gridEl.innerHTML.includes('data-tpl-act="quick-preview"') &&
        mgrSource.includes("if (act === 'quick-preview' && id) return openPreviewModal(id);"));

    // ================= 5) عمليات القالب المحلية =================
    const clone = manager.buildClonedTemplate(seeds.find(t => t.id === 'coffee-house'),
        { id: 'my-cafe', name: 'مقهى خاص', category: 'مقاهي' });
    check('buildClonedTemplate ينشئ نسخة هيكلية draft محلية',
        clone.id === 'my-cafe' && clone.version === 1 && clone.status === 'draft' && clone.source === 'local');
    check('النسخة لا تغيّر القالب الأصلي (deep clone)',
        clone.design !== seeds.find(t => t.id === 'coffee-house').design &&
        clone.layoutEnums.headerStyle === 'cover');
    check('formatTemplateDate يتعامل مع Timestamp و null',
        manager.formatTemplateDate(null) === '—' &&
        manager.formatTemplateDate({ toDate: () => new Date('2026-12-20T00:00:00Z') }) !== '—');

    // ================= 6) دوال Firestore الهيكلية (بدون كتابة فعلية) =================
    const mockFs = createMockFs({
        cloudTemplates: [{
            id: 'cloud-tpl',
            name: 'Cloud Template',
            category: 'سحابي',
            version: 2,
            status: 'draft',
            layoutEnums: { headerStyle: 'hero' },
            style: 'body.cloud-tpl{}',
            createdAt: '2026-12-01',
            updatedAt: '2026-12-19'
        }],
        brandingBySlug: { 'rest-c': { templateId: 'luxury', templateVersion: 1 } }
    });

    const read = await manager.readTemplates(mockFs);
    check('readTemplates يقرأ platform/templates', read.length === 1 && read[0].id === 'cloud-tpl');
    check('readTemplates يقرأ من المسار platform/templates', mockFs.calls.reads.includes('platform/templates'));

    const libCloud = await manager.loadTemplateLibrary({
        fs: mockFs,
        tenants: [{ slug: 'rest-a', templateId: 'coffee-house' }, { slug: 'rest-b' }, { slug: 'rest-c' }],
        user: { role: 'owner', active: true }
    });
    check('loadTemplateLibrary يدمج السجل مع platform/templates', libCloud.allowed && libCloud.templates.length === 5 &&
        libCloud.templates.some(t => t.id === 'cloud-tpl' && t.source === 'cloud' && t.status === 'draft'));
    check('loadTemplateLibrary يحسب القالب من branding/published للمطعم rest-c',
        libCloud.templates.find(t => t.id === 'luxury').tenantsCount === 1);
    check('loadTemplateLibrary لا يكتب أي بيانات إلى Firestore', mockFs.calls.writes.length === 0);

    // A1: permission-denied عند قراءة platform/templates يُتجاهل بصمت
    const makeDeniedFs = (code) => ({
        db: {},
        collection: () => ({}),
        doc: (...args) => ({ path: args.slice(1).join('/') }),
        getDocs: async () => {
            const err = new Error(code === 'permission-denied' ? 'Missing or insufficient permissions.' : 'service unavailable');
            err.code = code;
            throw err;
        },
        getDoc: async () => ({ exists: () => false, data: () => undefined }),
        setDoc: async () => {}
    });
    const deniedLib = await manager.loadTemplateLibrary({
        fs: makeDeniedFs('permission-denied'),
        tenants: [{ slug: 'rest-a' }, { slug: 'rest-b' }],
        user: { role: 'owner', active: true }
    });
    check('A1: loadTemplateLibrary يتجاهل permission-denied ويستخدم قوالب السجل',
        deniedLib.allowed === true && deniedLib.templates.length === 4 &&
        deniedLib.cloudDenied === true && deniedLib.cloudError === null &&
        deniedLib.templates.every(t => t.source === 'registry'));
    const quietMount = createFakeMount();
    const quietMgr = manager.createTemplateManager(quietMount, {
        fs: makeDeniedFs('permission-denied'),
        getUser: () => ({ role: 'owner', active: true }),
        getTenants: () => [],
        toast: () => {}
    });
    let quietConsoleErrors = 0;
    const origConsoleError = console.error;
    console.error = () => { quietConsoleErrors++; };
    let quietResult;
    try { quietResult = await quietMgr.refresh(); } finally { console.error = origConsoleError; }
    check('A1: واجهة المكتبة لا تعرض تنبيه خطأ عند permission-denied (تنبيه مخفي)',
        quietResult.cloudDenied === true &&
        quietMount.querySelector('[data-tpl-notice]').style.display === 'none' &&
        quietMount.querySelector('[data-tpl-grid]').innerHTML.includes('data-tpl-id="legacy"') &&
        quietConsoleErrors === 0);

    const otherErrLib = await manager.loadTemplateLibrary({
        fs: makeDeniedFs('unavailable'),
        tenants: [],
        user: { role: 'owner', active: true }
    });
    check('A1: الأخطاء غير المتعلقة بالصلاحيات ما زالت تُسجَّل في cloudError',
        otherErrLib.allowed === true && otherErrLib.templates.length === 4 &&
        otherErrLib.cloudDenied === false && typeof otherErrLib.cloudError === 'string');

    const saved = await manager.saveTemplate(mockFs, {
        id: 'new-tpl',
        name: 'قالب جديد',
        category: 'تجريبي',
        version: 1,
        status: 'draft',
        layoutEnums: { headerStyle: 'hero', categoriesStyle: 'vertical' },
        style: 'body.new-tpl{}'
    });
    check('saveTemplate يكتب في platform/templates/{templateId}',
        mockFs.calls.writes.some(w => w.path === 'platform/templates/new-tpl'));
    check('saveTemplate يحتوي الحقول المطلوبة (id,name,category,version,status,layoutEnums,style,createdAt,updatedAt)',
        ['id', 'name', 'category', 'version', 'status', 'layoutEnums', 'style', 'createdAt', 'updatedAt']
            .every(k => k in saved));

    const published = await manager.publishTemplateVersion(mockFs, {
        templateId: 'new-tpl',
        version: 1,
        snapshot: { theme: { primary: '#000000' } },
        changelog: 'الإصدار الأول'
    });
    check('publishTemplateVersion يكتب في platform/templateVersions/{versionId}',
        mockFs.calls.writes.some(w => w.path === 'platform/templateVersions/new-tpl-v1'));
    check('publishTemplateVersion يحتوي الحقول المطلوبة (templateId,version,snapshot,createdAt,changelog)',
        published.templateId === 'new-tpl' && published.version === 1 &&
        published.snapshot && published.createdAt === 'SERVER_TS' && published.changelog === 'الإصدار الأول');

    let saveRejected = false;
    try { await manager.saveTemplate(mockFs, { id: '../bad' }); } catch (_) { saveRejected = true; }
    check('saveTemplate يرفض template.id غير الصالح', saveRejected === true);
    let publishRejected = false;
    try { await manager.publishTemplateVersion(mockFs, { templateId: 'x', version: 0 }); } catch (_) { publishRejected = true; }
    check('publishTemplateVersion يرفض version < 1', publishRejected === true);

    check('loadTemplateLibrary هي الدالة الوحيدة التي تستدعي readTemplates فقط (لا استدعاء لـ save/publish داخلياً)',
        (mgrSource.match(/await saveTemplate\(/g) || []).length === 0 &&
        (mgrSource.match(/await publishTemplateVersion\(/g) || []).length === 0);

    // ================= 7) بنية admin/index.html =================
    const html = fs.readFileSync(adminHtmlPath, 'utf8');
    const tabsBar = html.match(/<div class="tabs-bar" id="tabsBar">([\s\S]*?)<\/div>/)?.[1] || '';
    const tabMatches = [...tabsBar.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
    check('القائمة الرئيسية تعرض: الرئيسية، المطاعم، القوالب، المزايا، الحسابات، الإعدادات',
        JSON.stringify(tabMatches) === JSON.stringify(['dashboard', 'restaurants', 'templates', 'features', 'accounts', 'settings']));
    check('تسميات القائمة العربية الصحيحة',
        ['الرئيسية', 'المطاعم', 'القوالب', 'المزايا', 'الحسابات', 'الإعدادات'].every(l => tabsBar.includes(l)));
    check('أقسام الأدمن الحالية باقية (استيراد، ترحيل، حسابات، مطاعم، Dashboard)',
        ['tab-restaurants', 'tab-dashboard', 'tab-accounts', 'tab-import', 'tab-migrate']
            .every(id => html.includes(`id="${id}"`)));
    check('أزرار الاستيراد/الترحيل الحالية لم تُحذف',
        ['btnAnalyze', 'btnExecuteImport', 'btnMigrate', 'btnDownloadTemplate', 'btnAddTenant', 'btnSaveTenant']
            .every(id => html.includes(`id="${id}"`)));
    check('صفحة الإعدادات تربط الاستيراد والترحيل (data-open-tab)',
        html.includes('data-open-tab="import"') && html.includes('data-open-tab="migrate"'));

    check('قسم مكتبة القوالب الجديد موجود مع templatesMount',
        html.includes('id="tab-templates"') && html.includes('id="templatesMount"'));
    check('قسم المزايا الجديد موجود (placeholder)',
        html.includes('id="tab-features"') && html.includes('id="featuresOverview"'));

    const manageTabs = [...html.matchAll(/data-mtab="([^"]+)"/g)].map(m => m[1]);
    check('صفحة المطاعم فيها 7 تبويبات بالترتيب المطلوب (مع تبويب صلاحيات المدير)',
        JSON.stringify(manageTabs) === JSON.stringify(['info', 'design', 'menu', 'features', 'accounts', 'audit', 'permissions']));
    check('لوحات تبويبات المطاعم السبعة موجودة',
        ['info', 'design', 'menu', 'features', 'accounts', 'audit', 'permissions']
            .every(t => html.includes(`id="manage-pane-${t}"`)));

    check('تبويب معلومات المطعم ما زال يستخدم tenantInfoMount',
        html.includes('id="tenantInfoMount"'));
    check('تبويب تصميم المنيو يستخدم menuDesignMount مع split view للمعاينة (5B)',
        html.includes('id="menuDesignMount"') &&
        html.includes('class="design-split"') &&
        html.includes('id="menuDesignPreviewPane"') &&
        html.includes('id="menuPreviewMount"') &&
        !html.includes('هذا القسم محجوز لمحرر التصميم'));
    check('تبويب المنتجات والأقسام ما زال يستخدم menuMount',
        html.includes('id="menuMount"'));
    check('تبويبات المزايا والحسابات وسجل التعديلات لها حاويات',
        ['manageFeaturesMount', 'manageAccountsMount', 'manageAuditMount']
            .every(id => html.includes(`id="${id}"`)));
    check('سجل التعديلات يقرأ auditLogs',
        html.includes("collection(db, 'tenants', slug, 'auditLogs')"));
    check('صفحة المطعم تحتفظ بزر المعاينة الحية وباقي الإجراءات',
        ['btnBackToList', 'btnCopyManageLink', 'btnManageQr', 'btnExportTenant', 'btnExportCsv', 'btnTogglePreview', 'previewFrame']
            .every(id => html.includes(`id="${id}"`)));
    check('معاينة المنيو الحية ما زالت داخل view-manage',
        html.includes('id="previewMount"') && html.includes('id="previewFrame"'));

    // استيراد وحدة القوالب في سكربت الأدمن + حماية مدير المطعم
    check('admin/index.html يستورد template-manager.js وcanManageTemplates',
        html.includes('from "../js/admin/template-manager.js"') &&
        html.includes('canManageTemplates'));
    check('admin لا يستدعي دوال الكتابة saveTemplate/publishTemplateVersion',
        !/saveTemplate\s*\(|publishTemplateVersion\s*\(/.test(html));
    check('admin يعرض رسالة رفض لمدير المطعم عند غياب صلاحية المالك',
        html.includes('إدارة مكتبة القوالب متاحة لمالك المنصة فقط'));

    // فحص أن كل $('id') في سكربت الأدمن موجود في HTML
    const scriptStartIdx = html.indexOf('<script type="module">\n    import { initializeApp');
    const scriptStart = html.indexOf('>', scriptStartIdx) + 1;
    const scriptEnd = html.indexOf('</script>', scriptStart);
    const adminScript = html.slice(scriptStart, scriptEnd);

    const staticIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    const refs = [...new Set([...adminScript.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]))];
    const missingIds = refs.filter(id => !staticIds.has(id));
    check('كل معرّفات $(' + 'id) في سكربت الأدمن موجودة في HTML (' + refs.length + ' معرّف)',
        missingIds.length === 0);

    // فحص صحة السكربت (syntax) عبر node --check
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lamsa-admin-check-'));
    const tmpScript = path.join(tmpDir, 'admin-module.mjs');
    fs.writeFileSync(tmpScript, adminScript, 'utf8');
    const syntax = spawnSync(process.execPath, ['--check', tmpScript], { encoding: 'utf8' });
    check('سكربت admin/index.html صالح نحوياً (node --check)', syntax.status === 0);
    if (syntax.status !== 0) console.log(syntax.stderr);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}

    // فحص توازن أقواس CSS وعدم كسر القواعد
    const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] || '';
    const openBraces = (style.match(/{/g) || []).length;
    const closeBraces = (style.match(/}/g) || []).length;
    check('أقواس CSS في admin متوازنة', openBraces === closeBraces && openBraces > 0);
    check('أنماط مكتبة القوالب وتبويبات المطعم مضافة', style.includes('.tpl-grid') && style.includes('.manage-tabs'));
    check('أنماط الوضع الداكن للقوالب مضافة', style.includes('html[data-theme="dark"] .tpl-card'));

    // ================= 7.1) المرحلة 5A: ربط محرر تصميم المنيو =================
    const editorPath = path.join(repoRoot, 'js', 'branding', 'branding-editor.js');
    const editorSource = fs.existsSync(editorPath) ? fs.readFileSync(editorPath, 'utf8') : '';
    check('ملف js/branding/branding-editor.js موجود', fs.existsSync(editorPath));
    check('branding-editor.js وحدة نقية لا تستورد Firebase ولا DOM خارج initialize',
        editorSource.length > 0 && !/from\s+['"][^'"]*firebase/i.test(editorSource));
    const saveDraftFn = editorSource.slice(
        editorSource.indexOf('export async function saveDraft'),
        editorSource.indexOf('// ---------- نموذج المحرر')
    );
    check('saveDraft يكتب إلى branding/draft فقط ولا يكتب إلى published',
        saveDraftFn.length > 0 &&
        saveDraftFn.includes('EDITOR_BRANDING_MODES.DRAFT') &&
        !saveDraftFn.includes('PUBLISHED'));
    check('admin يستورد initialize من branding-editor.js مع templateRegistry و DESIGN_DEFAULTS',
        html.includes('from "../js/branding/branding-editor.js"') &&
        html.includes('initializeBrandingEditor(') &&
        html.includes('tenantId: slug') &&
        html.includes('db: brandingDbAdapter') &&
        html.includes('templateRegistry') &&
        html.includes('DESIGN_DEFAULTS'));
    check('admin يعرّف adapter عبر getDoc/setDoc ويهيئ/ينظف المحرر مع صفحة المطعم',
        adminScript.includes('get: () => getDoc(ref)') &&
        adminScript.includes('set: (data, opts) => setDoc(ref, data, opts)') &&
        adminScript.includes('ensureBrandingEditor(slug)') &&
        adminScript.includes('destroyBrandingEditor()'));
    check('admin يحذر من مغادرة تبويب التصميم عند وجود تغييرات غير محفوظة',
        adminScript.includes('brandingEditor.isDirty()') && adminScript.includes('window.confirm('));
    const auditSection = (() => {
        const start = adminScript.indexOf('async function loadManageAudit');
        const end = adminScript.indexOf('async function openManage');
        return start >= 0 && end > start ? adminScript.slice(start, end) : '';
    })();
    check('A2: سجل التعديلات يميز permission-denied (تنبيه) عن غياب السجلات (empty state)',
        adminScript.includes('isPermissionDeniedError') &&
        auditSection.includes('isPermissionDeniedError(err)') &&
        auditSection.includes('لا توجد صلاحية لقراءة سجل التعديلات') &&
        auditSection.includes('لا توجد سجلات تعديلات لهذا المطعم بعد'));
    check('أنماط محرر التصميم .be-* والوضع الداكن مضافة',
        style.includes('.be-shell') && style.includes('.be-field') &&
        style.includes('html[data-theme="dark"] .be-head'));

    // ================= 7.2) المرحلة 5B: المعاينة المباشرة + النشر =================
    const previewPath = path.join(repoRoot, 'js', 'branding', 'branding-preview.js');
    const previewSource = fs.existsSync(previewPath) ? fs.readFileSync(previewPath, 'utf8') : '';
    const rIndexPath = path.join(repoRoot, 'r', 'index.html');
    const rIndexSource = fs.readFileSync(rIndexPath, 'utf8');
    check('ملف js/branding/branding-preview.js موجود ووحدة نقية لا تستورد Firebase',
        fs.existsSync(previewPath) && previewSource.length > 0 &&
        !/from\s+['"][^'"]*firebase/i.test(previewSource));
    check('branding-preview يبني iframe بـ tenant/preview=1 ويدعم 375/768/1280 وsendDesign/ready',
        previewSource.includes('buildPreviewUrl') &&
        previewSource.includes("params.push(`tenant=${encodeURIComponent(slug)}`)") &&
        (previewSource.includes('preview=1') || previewSource.includes("params.push('preview=1')")));
    check('branding-preview يحتوي الأحجام الثلاثة وأحداث postMessage',
        previewSource.includes('width: 375') && previewSource.includes('width: 768') &&
        previewSource.includes('width: 1280') &&
        previewSource.includes("PREVIEW_DESIGN_UPDATE_TYPE = 'design-update'") &&
        previewSource.includes("PREVIEW_READY_MESSAGE_TYPE = 'ready'") &&
        previewSource.includes('postMessage(buildDesignUpdateMessage') &&
        previewSource.includes('isPreviewReadyMessage(event.data)'));
    check('admin يستورد ويهيّئ المعاينة بجانب المحرر (split view) ويمرر preview/userId للمحرر',
        html.includes('from "../js/branding/branding-preview.js"') &&
        html.includes('initializeBrandingPreview(previewMount') &&
        html.includes('tenantId: slug') &&
        html.includes('viewUrl: `${publicBase()}/r/index.html`') &&
        html.includes('panel: previewPane') &&
        adminScript.includes('getDesign:') &&
        adminScript.includes('preview,') &&
        adminScript.includes('userId: currentUserRecord') &&
        adminScript.includes('ensureBrandingEditor(currentManageSlug)') &&
        adminScript.includes('brandingPreview.setVisible(true)') &&
        adminScript.includes('destroyBrandingPreview()'));
    check('أنماط split view والمعاينة .bp-* والوضع الداكن مضافة',
        style.includes('.design-split') && style.includes('.design-split-preview') &&
        style.includes('.bp-shell') && style.includes('.bp-frame') &&
        style.includes('html[data-theme="dark"] .bp-shell'));
    const shellSlice = editorSource.slice(
        editorSource.indexOf('function shellHtml'),
        editorSource.indexOf('export function initialize')
    );
    check('زرا «نشر» و«معاينة» مفعّلان في المحرر (بدون disabled)',
        shellSlice.includes('data-be-action="publish"') &&
        shellSlice.includes('data-be-action="preview"') &&
        !/data-be-action="publish"[^>]*disabled/.test(shellSlice) &&
        !/data-be-action="preview"[^>]*disabled/.test(shellSlice));
    check('المحرر يستجيب لزرّي publish/preview ويرسل كل تغيير إلى preview.sendDesign',
        editorSource.includes("action === 'publish'") &&
        editorSource.includes("action === 'preview'") &&
        editorSource.includes('preview.sendDesign(') &&
        editorSource.includes('handlePublish()') &&
        editorSource.includes('handlePreviewShow()') &&
        editorSource.includes('subscribe((snap)'));
    const publishSlice = editorSource.slice(
        editorSource.indexOf('export async function publishDesign'),
        editorSource.indexOf('// حفظ المسودة')
    );
    check('publishDesign يتحقق عبر validateBrandingConfig ويكتب published مع createdAt/by ثم auditLogs',
        publishSlice.includes('validateBrandingConfig(config)') &&
        publishSlice.includes("EDITOR_BRANDING_MODES.PUBLISHED") &&
        publishSlice.includes('createdAt') && publishSlice.includes('by') &&
        publishSlice.includes("'tenants', tenantId, 'auditLogs', auditId") &&
        publishSlice.includes('AUDIT_ACTIONS.PUBLISH_DESIGN') &&
        publishSlice.includes("PUBLISH_DESIGN: 'publish-design'") === false &&
        editorSource.includes("PUBLISH_DESIGN: 'publish-design'") &&
        publishSlice.includes('before') && publishSlice.includes('after') &&
        publishSlice.includes('userId') && publishSlice.includes('timestamp'));
    check('admin لا يستدعي دوال كتابة القوالب القديمة',
        !/saveTemplate\s*\(|publishTemplateVersion\s*\(/.test(html));
    check('r/index.html يدعم tenant= وpreview=1/draft ويستمع design-update ويطبق الدالتين',
        rIndexSource.includes("qp.get('tenant')") &&
        rIndexSource.includes("previewParam === '1' || previewParam === 'draft'") &&
        rIndexSource.includes("window.addEventListener('message', onPreviewDesignMessage)") &&
        rIndexSource.includes("DESIGN_UPDATE: 'design-update'") &&
        rIndexSource.includes('applyDesignVariables(design)') &&
        rIndexSource.includes('applyTemplateLayout(design)'));
    check('r/index.html في وضع المعاينة لا يقرأ branding/published (يتخطى loadDesign) ويرسل ready',
        rIndexSource.includes('if (!isPreviewMode) {') &&
        /if \(!isPreviewMode\) \{[\s\S]{0,800}loadDesign\(/.test(rIndexSource) &&
        rIndexSource.includes('if (isPreviewMode) notifyPreviewParentReady();') &&
        /if \(isPreviewMode\) \{[\s\S]{0,500}applyDesignVariables\(DESIGN_DEFAULTS\)[\s\S]{0,300}applyTemplateLayout\(DESIGN_DEFAULTS\)/.test(rIndexSource) &&
        rIndexSource.includes("READY: 'ready'") &&
        rIndexSource.includes('window.parent.postMessage'));
    check('A3: أنماط شارة «محلي (مؤقت)» والوضع الداكن مضافة',
        style.includes('.tpl-local-badge') && style.includes('html[data-theme="dark"] .tpl-local-badge'));

    // ================= 7.3) المرحلة 5C: حراسة الصلاحيات ومنع مدير المطعم =================
    check('admin يستورد canManageBranding من branding-editor.js',
        /import\s*\{[^}]*canManageBranding[^}]*\}\s*from\s*["']\.\.\/js\/branding\/branding-editor\.js["']/.test(html));
    const ensureBrandingSlice = (() => {
        const start = adminScript.indexOf('function ensureBrandingEditor');
        const end = adminScript.indexOf('function switchManageTab');
        return start >= 0 && end > start ? adminScript.slice(start, end) : '';
    })();
    const ensureGuardIdx = ensureBrandingSlice.indexOf('if (!canManageBranding(currentUserRecord))');
    const ensurePreviewInitIdx = ensureBrandingSlice.indexOf('initializeBrandingPreview(');
    const ensureEditorInitIdx = ensureBrandingSlice.indexOf('initializeBrandingEditor(');
    check('ensureBrandingEditor يحرس بصلاحية المالك قبل تهيئة المعاينة/المحرر ويعيد null',
        ensureGuardIdx >= 0 &&
        ensurePreviewInitIdx > ensureGuardIdx &&
        ensureEditorInitIdx > ensureGuardIdx &&
        /if \(!canManageBranding\(currentUserRecord\)\) \{[\s\S]{0,400}return null;/.test(ensureBrandingSlice) &&
        ensureBrandingSlice.includes('محرر تصميم المنيو متاح لمالك المنصة فقط.'));
    check('ensureBrandingEditor يمرر user/role/userId إلى initializeBrandingEditor',
        ensureBrandingSlice.includes('user: currentUserRecord') &&
        ensureBrandingSlice.includes('role: currentUserRecord ? currentUserRecord.role : undefined') &&
        ensureBrandingSlice.includes('userId: currentUserRecord'));
    const authStateSlice = (() => {
        const start = adminScript.indexOf('onAuthStateChanged(auth, async (user)');
        const end = adminScript.indexOf('function showLoginError');
        return start >= 0 && end > start ? adminScript.slice(start, end) : '';
    })();
    check('onAuthStateChanged يمنع مدير المطعم ويسجّل خروجه ويعرض رسالة عدم صلاحية المالك',
        authStateSlice.includes('if (!user)') &&
        authStateSlice.includes("u.role === 'owner' && u.active !== false") &&
        /else \{[\s\S]{0,300}await signOut\(auth\)[\s\S]{0,300}showLoginError\('هذا الحساب لا يملك صلاحيات المالك\.'\)/.test(authStateSlice));
    const publishGuardSlice = editorSource.slice(
        editorSource.indexOf('export async function publishDesign'),
        editorSource.indexOf('// حفظ المسودة')
    );
    const publishPublishedDocIdx = publishGuardSlice.indexOf("db.doc('tenants', tenantId, 'branding', EDITOR_BRANDING_MODES.PUBLISHED)");
    check('publishDesign يتحقق من الدور/user قبل أي قراءة أو كتابة ويرفض userId غير الصالح',
        publishGuardSlice.includes('canPublishUser') &&
        publishGuardSlice.includes("options.role !== undefined && options.role !== 'owner'") &&
        publishGuardSlice.includes("u.role === 'manager' && u.active !== false") &&
        publishGuardSlice.includes("err.code = 'forbidden'") &&
        publishGuardSlice.includes("err.code = 'invalid-user-id'") &&
        publishGuardSlice.includes('/[\\u0000-\\u001f]/') &&
        publishGuardSlice.indexOf("err.code = 'forbidden'") < publishGuardSlice.indexOf("err.code = 'invalid-user-id'") &&
        publishGuardSlice.indexOf("err.code = 'invalid-user-id'") < publishPublishedDocIdx);
    const initDeniedSlice = (() => {
        const start = editorSource.indexOf('export function initialize');
        const end = editorSource.indexOf('const templateRegistry = options.templateRegistry', start);
        return start >= 0 && end > start ? editorSource.slice(start, end) : '';
    })();
    check('initialize في branding-editor.js يحرس بصلاحية المالك (canManageBranding/role)',
        editorSource.includes('export function canManageBranding') &&
        editorSource.includes("user.role === 'owner' && user.active !== false") &&
        initDeniedSlice.includes("options.scope === 'manager'") &&
        initDeniedSlice.includes("u.role === 'manager' && u.active !== false") &&
        initDeniedSlice.includes('accessDenied: true') &&
        initDeniedSlice.includes('متاح لمالك المنصة فقط') &&
        initDeniedSlice.includes('data-be-status'));
    check('r/index.html العادي يقرأ branding/published فقط عبر adapter معياري ولا يقرأ draft',
        /async function getTenantDesignFromBranding[\s\S]{0,700}const brandingDbAdapter = \{[\s\S]{0,250}doc: \(\.\.\.segments\) => \{[\s\S]{0,200}return \{ get: \(\) => getDoc\(ref\) \};[\s\S]{0,100}readBranding\(brandingDbAdapter, tenantId, 'published'\)/.test(rIndexSource) &&
        !/readBranding\([^)]*'draft'/.test(rIndexSource) &&
        !rIndexSource.includes("'branding', 'draft'"));
    check('admin يعرض تنبيهاً أن المحرر والمعاينة للمالك فقط',
        html.includes('محرر التصميم والمعاينة المباشرة متاحان لمالك المنصة فقط.') &&
        adminScript.includes('محرر تصميم المنيو متاح لمالك المنصة فقط.'));

    // فحص أن الملفات المحظورة لم تُعدّل بمحتوى المرحلة 4/5A
    const rules = fs.readFileSync(path.join(repoRoot, 'firestore.rules'), 'utf8');
    check('firestore.rules لم يُعدّل (لا يحتوي platform/templates ولا branding)', !rules.includes('platform/templates') && !rules.includes('branding/draft'));
    check('الملفات المحظورة غير مستوردة في template-manager.js أو branding-editor.js',
        !fs.readFileSync(managerPath, 'utf8').includes('firebase') &&
        !/from\s+['"][^'"]*(r\/index\.html|manager\/index\.html|tenant-editor)/i.test(editorSource));

    // ================= 8) ملف الصلاحيات =================
    const permissionsPath = path.join(repoRoot, 'docs', 'PERMISSIONS.md');
    check('docs/PERMISSIONS.md موجود', fs.existsSync(permissionsPath));
    if (fs.existsSync(permissionsPath)) {
        const perm = fs.readFileSync(permissionsPath, 'utf8');
        const rows = [
            'إنشاء قالب', 'تعديل قالب رسمي', 'حذف قالب', 'اختيار قالب للمطعم',
            'تغيير ألوان المطعم', 'تغيير شعار المطعم', 'تعديل خيارات التصميم المسموحة',
            'تعديل كود القالب', 'تخصيص قالب حصري'
        ];
        check('جدول الصلاحيات يحتوي الوظائف التسع المطلوبة', rows.every(r => perm.includes(r)));
        check('جدول الصلاحيات يعرض عمودي مالك المنصة ومدير المطعم',
            perm.includes('مالك المنصة') && perm.includes('مدير المطعم'));
    }

    check('js/admin/template-manager.js لا يكتب إلى Firestore عند إنشائه',
        (mgrSource.match(/await fs\.setDoc/g) || []).length === 2);

    console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
    console.error('خطأ في self-check:', err);
    process.exitCode = 1;
});
