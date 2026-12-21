# تقرير قبول المرحلة 6 — تمكين مدير المطاعم وفق الصلاحيات

> **التاريخ:** 2026-12-21 · **النطاق:** المرحلة 6 من PRD (المرحلة 4 + تعديلات المراجعة 5: FIX 1–3)

## الأوامر والنتائج

| الأمر | النتيجة |
|---|---|
| `node js/templates/self-check.mjs` | **62 ناجح، 0 فاشل** |
| `node js/branding/self-check.mjs` | **121 ناجح، 0 فاشل** (62 سابق + اختبارات المرحلة 6) |
| `node js/admin/self-check.mjs` | **112 ناجح، 0 فاشل** |
| `node js/manager/self-check.mjs` | **28 ناجح، 0 فاشل** (يغطي 12 بنداً قبول) |
| `node --check` على الملفات JS المعدّلة | ناجح |
| `git diff --exit-code -- firestore.rules storage.rules js/tenant-editor.js js/ui-utils.js js/firebase-config.js` | **0 (لم تُلمس)** |

## البنود الـ12 للقبول

| # | البند | التحقق |
|---|---|---|
| 1 | المدير يفتح لوحة المدير الجديدة | `manager/index.html`: بطاقات `mgrMenuStatus`، `mgrTemplateName`، `mgrModifiedAt`، ومحرف `scope: 'manager'` في تهيئة المحرر |
| 2 | `allowTemplateSelection=false` لا يرى/معطل اختيار القالب | `isFieldAllowedForScope('manager', {allowTemplateSelection:false}, 'templateId') === false`، `setTemplate`/`setField('templateId')` يرفضان |
| 3 | `true` يستطيع تغيير القالب | `isFieldAllowedForScope` يسمح بـ `templateId`؛ `setField('templateId','luxury')` ينفّذ `setTemplate` |
| 4 | `allowedColorKeys=['primary']` يرى primary فقط | `isFieldAllowedForScope` يسمح بـ `theme.primary` فقط؛ `buildEditorFormHtml` يصفي THEME_FIELDS |
| 5 | enums التخطيط معطلة/مخفية للمدار | كود `buildEditorFormHtml`: `if (scope !== 'manager') returnValue += typographyGroup;` و`layoutEnumGroup + dimensionGroup`؛ والظهور مخفى عند `allowVisibilityToggle=false` |
| 6 | حفظ ونشر المدير يعملان | `publishDesign` يسمح بالمدير النشط (`user={role:'manager',active:true}`) مع `userId` صحيح ويُكتب `branding/published` + `auditLogs` |
| 7 | `tenant-editor.js` يعمل | تصدير `createMenuEditor`/`createTenantInfoEditor`/`loadMenuFromDb` + `node --check` ناجح |
| 8 | الأدمن يعدّل صلاحيات المدير ويحفظها (ذاكرة أولاً) | `admin/index.html`: `normalizeManagerPermissions` (boolean + `allowedColorKeys` من القائمة المعروفة)، قراءة `tenants/{slug}/settings/permissions`، حفظ في `managerPermissionsBySlug` ثم محاولة `setDoc` إلى المسار نفسه |
| 9 | `?template=luxury` يعرض القالب الخام | `r/index.html`: `templateId: templateParam`، تنبيه «معاينة قابل خام»، ولا قراءة `branding/published` |
| 10 | `visibility.showOffers=false` يخفي قسم العروض | `applyVisibility` يخفي `#menuGrid` عند `showOffers === false` (كما يخفي `#socialSection` عند `showSocialLinks === false` و`#infoModal` عند `showRestaurantInfo === false`) |
| 11 | رسالة postMessage من origin مختلف تُتجاهل | `if (event.origin !== window.location.origin) return;` في `onPreviewDesignMessage` |
| 12 | لا كسر لأي وظيفة | تشغيل `js/templates/self-check.mjs`، `js/branding/self-check.mjs`، `js/admin/self-check.mjs` كلها بنتيجة صفر فاشل؛ `firestore.rules` و`storage.rules` و`js/tenant-editor.js` و`js/ui-utils.js` و`js/firebase-config.js` غير معدّلين |

## ملاحظات

- الكتابة الفعلية إلى `tenants/{tenantId}/settings/permissions` و`branding/*` تحتاج نشر القواعد المقترنة في `docs/PLANNED_RULES.md` (قسم §6)؛ حالياً تُحفظ القيم في الذاكرة وال`permission-denied` محلياً متوقع ومُعالج برسائل لطيفة.
- التوثيق: [`docs/PERMISSIONS.md`](PERMISSIONS.md) §5، [`docs/PLANNED_RULES.md`](PLANNED_RULES.md) §6، القسم 12.7 في [`docs/CURRENT_STATE.md`](CURRENT_STATE.md)، القسم 13 في [`README.md`](../README.md).
