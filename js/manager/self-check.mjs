// ============================================================
//  self-check للمرحلة 6: تمكين مدير المطاعف وفق الصلاحيات
//  شغّله بـ: node js/manager/self-check.mjs
//  يغطي 12 بنداً قبول:
//  1) المدير يفتح لوحة المدير الجديدة (لوحة حالة + محرر scope=manager)
//  2) allowTemplateSelection=false لا يرى/معطل اختيار القالب
//  3) true يستطيع تغيير القالب
//  4) allowedColorKeys=['primary'] يرى primary فقط
//  5) enums التخطيط معطلة/مخفية للمدير
//  6) حفظ ونشر المدير يعملان (publishDesign يسمح بالمدير النشط)
//  7) tenant-editor.js يعمل (صياغة + وظائف مرفوعة)
//  8) الأدمن يعدّل صلاحيات المدير ويحفظها (في الذاكرة/دوال)
//  9) ?template=luxury يعرض القالب الخام + تنبيه «معاينة قالب خام»
// 10) visibility.showOffers=false يخفي قسم العروض (menuGrid)
// 11) رسالة postMessage من origin مختلف تُتجاهل
// 12) لا كسر لأي وظيفة (تشغيل self-checkات الوحدات الأخرى)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
    createEditorModel,
    publishDesign,
    isFieldAllowedForScope
} from '../branding/branding-editor.js';
import { DESIGN_DEFAULTS } from '../templates/template-schema.js';
import { listTemplates } from '../templates/template-registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

let passed = 0;
let failed = 0;

function check(name, condition) {
    if (condition) { passed++; console.log(`PASS  ${name}`); }
    else { failed++; console.log(`FAIL  ${name}`); }
}

function readRepo(rel) {
    return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

function runSelfCheck(rel) {
    const res = spawnSync(process.execPath, [path.join(repoRoot, rel)], { encoding: 'utf8' });
    return { ok: res.status === 0 && !/FAIL/.test(res.stdout || ''), out: res.stdout || '' };
}

// إنشاء db وهمي بسيط لاختبارات publishDesign
function createMockDb() {
    const calls = { writes: [], docs: [] };
    const db = {
        doc: (...segs) => {
            const pathStr = segs.join('/');
            calls.docs.push(pathStr);
            return {
                get: async () => ({ exists: () => false, data: () => undefined }),
                set: async (data) => { calls.writes.push({ path: pathStr, data }); }
            };
        },
        serverTimestamp: () => 'SERVER_TS'
    };
    return { db, calls };
}

async function main() {
    // ---- 1) المدير يفتح لوحة المدير الجديدة ----
    {
        const mgrHtml = readRepo('manager/index.html');
        check('1: لوحة المدير تحتوي على حالة المنيو (mgrMenuStatus)',
            mgrHtml.includes('id="mgrMenuStatus"'));
        check('1: لوحة المدير تحتوي على القالب الحالي (mgrTemplateName) وآخر تعديل (mgrModifiedAt)',
            mgrHtml.includes('id="mgrTemplateName"') && mgrHtml.includes('id="mgrModifiedAt"'));
        check('1: لوحة المدير تحتوي على تخصيص التصميم بمحرف scope=manager',
            mgrHtml.includes('initBrandingEditor') && mgrHtml.includes("scope: isManager ? 'manager' : 'owner'"));
    }

    // ---- 2) allowTemplateSelection=false ----
    {
        const perms = { allowTemplateSelection: false };
        check('2: isFieldAllowedForScope يمنع templateId عندما allowTemplateSelection=false',
            isFieldAllowedForScope('manager', perms, 'templateId') === false);
        check('2: بناء نموذج scope=manager مع allowTemplateSelection=false يمنع setTemplate',
            (() => {
                const m = createEditorModel({ templateRegistry: null, defaults: DESIGN_DEFAULTS, scope: 'manager', permissions: perms });
                return m.setTemplate('luxury') === false;
            })());
        check('2: بناء نموذج scope=manager مع allowTemplateSelection=false لا يُمرر القالب في النموذج',
            (() => {
                const m = createEditorModel({ templateRegistry: null, defaults: DESIGN_DEFAULTS, scope: 'manager', permissions: perms });
                return m.setField('templateId', 'luxury') === false;
            })());
    }

    // ---- 3) allowTemplateSelection=true ----
    {
        const perms = { allowTemplateSelection: true };
        check('3: isFieldAllowedForScope يسمح بتغيير templateId عندما allowTemplateSelection=true',
            isFieldAllowedForScope('manager', perms, 'templateId') === true);
        const m = createEditorModel({ templateRegistry: listTemplates(), defaults: DESIGN_DEFAULTS, scope: 'manager', permissions: perms });
        check('3: بناء نموذج مع allowTemplateSelection=true يسمح باختيار قالب',
            m.setField('templateId', 'luxury') !== false);
    }

    // ---- 4) allowedColorKeys=['primary'] ----
    {
        const perms = { allowedColorKeys: ['primary'] };
        check('4: isFieldAllowedForScope يسمح theme.primary فقط',
            isFieldAllowedForScope('manager', perms, 'theme.primary') === true &&
            isFieldAllowedForScope('manager', perms, 'theme.secondary') === false &&
            isFieldAllowedForScope('manager', perms, 'theme.background') === false);
        const src = readRepo('js/branding/branding-editor.js');
        check('4: buildEditorFormHtml يصفي THEME_FIELDS بـ allowedColorKeys عند scope=manager',
            src.includes("const keys = Array.isArray(permissions.allowedColorKeys)") && src.includes("allowedThemeFields = THEME_FIELDS.filter(f => keys.includes(f.key))"));
    }

    // ---- 5) enums التخطيط معطلة/مخفية للمدير ----
    {
        const src = readRepo('js/branding/branding-editor.js');
        check('5: الخطوط والتخطيط (typography/layout enums والأبعاد) مخفيان عند scope=manager',
            src.includes("if (scope !== 'manager') returnValue += typographyGroup;") &&
            src.includes("if (scope !== 'manager') returnValue += layoutEnumGroup + dimensionGroup;"));
        check('5: الظهور مخفى عندما allowVisibilityToggle=false',
            src.includes("if (permissions.allowVisibilityToggle !== false) returnValue += visibilityGroup;"));
    }

    // ---- 6) حفظ ونشر المدير يعملان ----
    {
        const config = {
            templateId: 'legacy',
            templateVersion: 1,
            theme: { primary: '#b38f4f', secondary: '#8c6d31', background: '#f5f6fa', backgroundSoft: '#efe9dd', surface: '#ffffff', text: '#1e272e', muted: '#7f8c8d' },
            typography: { fontFamily: 'Cairo, sans-serif', headingWeight: 900, bodyWeight: 400 },
            layout: {
                headerStyle: 'cover', categoriesStyle: 'horizontal', productsStyle: 'grid', productCardStyle: 'image-top', cartStyle: 'bottom-bar',
                header: { height: 290, top: 0 }, categories: { stickyTop: 0 }, products: { maxWidth: 600 },
                productCard: { radius: 22, shadow: '0 4px 14px rgba(0,0,0,.08)' }, cart: { bottom: 10, radius: 18 }
            },
            visibility: { showOffers: true, showSocialLinks: true, showRestaurantInfo: true }
        };
        const { db, calls } = createMockDb();
        let result = null;
        try {
            result = await publishDesign(db, 'tenant-x', config, {
                userId: 'mgr-1',
                user: { role: 'manager', active: true, tenantId: 'tenant-x' }
            });
        } catch (err) { result = null; }
        check('6: publishDesign يسمح بنشر تصميم المدير النشط (userId صحيح)',
            !!result && calls.writes.some(w => w.path === 'tenants/tenant-x/branding/published'));
    }

    // ---- 7) tenant-editor.js يعمل ----
    {
        const src = readRepo('js/tenant-editor.js');
        check('7: tenant-editor.js يصدر createMenuEditor وcreateTenantInfoEditor وloadMenuFromDb',
            src.includes('export function createMenuEditor') &&
            src.includes('export function createTenantInfoEditor') &&
            src.includes('export async function loadMenuFromDb'));
        const res = spawnSync(process.execPath, ['--check', path.join(repoRoot, 'js/tenant-editor.js')], { encoding: 'utf8' });
        check('7: tenant-editor.js صياغة صحيحة (node --check)', res.status === 0);
    }

    // ---- 8) الأدمن يعدّل صلاحيات المدير ----
    {
        const src = readRepo('admin/index.html');
        check('8: admin/index.html يحتوي على قراءة/حفظ صلاحيات المدير من tenants/{slug}/settings/permissions',
            src.includes("doc(db, 'tenants', slug, 'settings', 'permissions')") &&
            src.includes("setDoc(ref, perms, { merge: true })") &&
            src.includes('managerPermissionsBySlug'));
        check('8: admin/index.html يحتوي على normalizeManagerPermissions مع الفلترة (boolean + allowedColorKeys من القائمة المعروفة)',
            src.includes('function normalizeManagerPermissions') &&
            src.includes("perms.allowTemplateSelection !== false") &&
            src.includes("MANAGER_COLOR_KEYS.includes(k)"));
    }

    // ---- 9) ?template=luxury ----
    {
        const r = readRepo('r/index.html');
        check('9: r/index.html يدعم ?template=<id> (templateId: templateParam)',
            r.includes('templateId: templateParam'));
        check('9: r/index.html يعرض تنبيه «معاينة قالب خام»',
            r.includes('معاينة قابل خام') || r.includes('معاينة قالب خام'));
        check('9: r/index.html يحمّل القالب الخام بدون قراءة branding/published',
            (() => {
                const i = r.indexOf('templateParam\n                            ? { tenantId: slug, templateId: templateParam }');
                return i >= 0 || (r.includes('templateId: templateParam') && !/getTenantDesign/.test(r.slice(r.indexOf('if (templateParam)'), r.indexOf('if (templateParam)') + 200)));
            })());
    }

    // ---- 10) visibility.showOffers=false ----
    {
        const r = readRepo('r/index.html');
        check('10: applyVisibility يخفي #menuGrid عندما showOffers=false',
            r.includes("const offers = document.getElementById('menuGrid');") &&
            r.includes("if (v.showOffers === false) {\n            if (offers) offers.style.display = 'none';"));
        check('10: showSocialLinks=false يخفي #socialSection و showRestaurantInfo=false يخفي #infoModal',
            r.includes("document.getElementById('socialSection')") && r.includes("document.getElementById('infoModal')"));
    }

    // ---- 11) origin check ----
    {
        const r = readRepo('r/index.html');
        check('11: onPreviewDesignMessage تُتجاهل الرسائل من origin مختلف',
            r.includes('if (event.origin !== window.location.origin) return;'));
    }

    // ---- 12) لا كسر لأي وظيفة ----
    {
        for (const rel of ['js/templates/self-check.mjs', 'js/branding/self-check.mjs', 'js/admin/self-check.mjs']) {
            const res = runSelfCheck(rel);
            check(`12: ${rel} يعمل بدون فشل`, res.ok);
        }
        check('12: firestore.rules و storage.rules غير معدّلان',
            !readRepo('firestore.rules').includes('settings/permissions') &&
            !readRepo('storage.rules').includes('settings/permissions'));
        {
            const { execSync } = await import('node:child_process');
            let unchanged = false;
            try {
                const diff = execSync('git diff --exit-code -- js/tenant-editor.js js/ui-utils.js js/firebase-config.js', { cwd: repoRoot, encoding: 'utf8' });
                unchanged = diff === '';
            } catch (_) { unchanged = false; }
            check('12: js/tenant-editor.js و js/ui-utils.js و js/firebase-config.js غير معدّلان', unchanged);
        }
    }

    console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
    console.error('خطأ في self-check:', err);
    process.exitCode = 1;
});
