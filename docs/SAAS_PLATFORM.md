# منصة SaaS — المطاعم والفروع والمستخدمون والاشتراكات

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **النطاق:** لوحة المنصة السحابية فقط. لا كتابة تشغيلية (مبيعات/مخزون)
> ولا بيانات تجريبية. التشغيل اليومي يبقى محلياً أولاً.

## 1. ما أُضيف

| # | القدرة | الحالة | الاختبار |
|---|---|---|---|
| 1 | مطاعم متعددة + مؤشرات SaaS | ✅ | `platform-saas` |
| 2 | فروع إدارية بحدود الباقة ورموز فريدة | ✅ | `platform-saas` |
| 3 | مستخدمون وأدوار وصلاحيات مخصّصة تُفرض سحابياً | ✅ | `platform-saas` |
| 4 | اشتراكات (شهري/ربع/سنوي) وحالات | ✅ | `platform-saas` |
| 5 | فواتير يدوية وحالات دفع | ✅ | `platform-saas` |
| 6 | قوالب وهوية بصرية | ✅ | `platform-saas` |
| 7 | استوديو منيو (تخطيط + معاينة) | ✅ | `platform-saas` |
| 8 | إضافات وربطها بميزة/مطعم | ✅ | `platform-saas` |
| 9 | أجهزة وتراخيص في نفس اللوحة | ✅ | `platform-console` |
| 10 | إصدارات ونشر مخطط | ✅ | `platform-saas` |
| 11 | إشعارات داخل اللوحة + تنبيهات مشتقة | ✅ | `platform-saas` |
| 12 | تهيئة أولى (8 خطوات) وقائمة تشغيل | ✅ | `platform-saas` |

## 2. الملفات

| الملف | الدور |
|---|---|
| `js/platform/saas.js` | طبقة المجال: كل قواعد SaaS والتدقيق |
| `functions/platform-functions.js` | 26 دالة Callable محمية بـ `platformActor` |
| `functions/platform-store.mjs` | مجموعات Firestore + مجموعات فرعية للفروع/الأعضاء |
| `js/platform/roles.js` | 9 صلاحيات منصة جديدة |
| `js/platform/policy.js` | فرض الصلاحيات المخصّصة من مستند العضوية |
| `js/platform/ui/saas-pages.js` | 13 شاشة في لوحة المنصة |
| `js/platform/ui/console.js` | التوجيه + تحميل الحالة + مركز التنبيهات |
| `platform/index.html` | تنقّل اللوحة الجديد |
| `firestore.rules` | قراءة لمسؤول المنصة فقط، كتابة السيرفر فقط |

`functions/platform/*` مجلد مولّد عبر `functions/scripts/sync-domain.mjs`
من `js/platform/*`، ولذلك المصدر الوحيد للحقيقة هو `js/platform`.

## 3. الشاشات والمسارات

| المسار | الوظيفة |
|---|---|
| `#/onboarding` | خطوات تهيئة المطعم ونسبة الإنجاز |
| `#/branches` | فروع المطعم وحالتها والفرع الافتراضي |
| `#/users` | المستخدمون والأدوار والصلاحيات والدعوات |
| `#/subscriptions` | الخطة والدورة والحالة والتجديد |
| `#/billing` | الفواتير وإنشاؤها وتغيير حالتها |
| `#/templates` | القوالب والألوان والهوية |
| `#/menu` | استوديو المنيو والتخطيط والمعاينة |
| `#/addons` | كتالوج الإضافات وتفعيلها لمطعم |
| `#/devices` | أجهزة المطعم وإبطال التفعيل |
| `#/licenses` | بداية/نهاية الترخيص وفترة السماح |
| `#/releases` | الإصدارات والقنوات وحالة النشر |
| `#/notifications` | إشعارات المنصة وتنبيهات مشتقة |
| `#/ops` | قائمة تشغيل وربط بالأدلة |

كل شاشة تعرض حالة فارغة حقيقية مع خطوة الإعداد التالية، ولا تعرض بيانات وهمية.

## 4. الدوال السحابية

| المجموعة | الدوال |
|---|---|
| نظرة عامة | `platformSaasOverview` |
| الفروع | `platformListBranches`, `platformSaveBranch`, `platformDeleteBranch` |
| المستخدمون | `platformListMembers`, `platformInviteMember`, `platformSaveMember`, `platformRemoveMember` |
| الاشتراك | `platformSetSubscription` |
| الفوترة | `platformListInvoices`, `platformCreateInvoice`, `platformSetInvoiceStatus` |
| القوالب | `platformListTemplates`, `platformSaveTemplate`, `platformAssignTemplate` |
| المنيو | `platformGetMenuExperience`, `platformSaveMenuExperience` |
| الإضافات | `platformListAddons`, `platformSaveAddon`, `platformSetTenantAddon` |
| الإشعارات | `platformListNotifications`, `platformCreateNotification`, `platformMarkNotificationRead` |
| الإصدارات | `platformListReleases`, `platformCreateRelease` |
| التهيئة | `platformGetOnboarding`, `platformSetOnboardingStep` |

جميعها تُرجع `{ ok: true, ... }` أو خطأ `HttpsError`، وتتحقق من
`platformAdmin === true` أولاً، ثم من صلاحية الدور، ثم من المدخلات.

## 5. نموذج البيانات

| المسار | المحتوى |
|---|---|
| `platformTenants/{tenantId}` | المطعم + الاشتراك + الهوية + `publishedMenu` |
| `platformTenants/{tenantId}/branches/{branchId}` | فروع إدارية |
| `platformTenants/{tenantId}/members/{uid}` | عضوية وصلاحيات |
| `tenants/{tenantId}/members/{uid}` | مرآة العضوية لسياسة المطعم |
| `platformInvoices/{invoiceId}` | فواتير |
| `platformTemplates/{templateId}` | قوالب |
| `platformAddons/{addonId}` | إضافات |
| `platformReleases/{releaseId}` | إصدارات |
| `platformNotifications/{notificationId}` | إشعارات اللوحة |

القواعد: قراءة `platformAdmin` فقط، وكل الكتابة `false` من المتصفح؛
الدوال تستخدم Admin SDK.

## 6. الصلاحيات

| الصلاحية | مالك | مسؤول | دعم |
|---|:--:|:--:|:--:|
| `platform.billing.view` | ✅ | ✅ | ✅ |
| `platform.billing.manage` | ✅ | ✅ | — |
| `platform.devices.view` | ✅ | ✅ | ✅ |
| `platform.devices.manage` | ✅ | ✅ | — |
| `platform.templates.manage` | ✅ | ✅ | — |
| `platform.addons.manage` | ✅ | ✅ | — |
| `platform.notifications.manage` | ✅ | ✅ | — |
| `platform.onboarding.manage` | ✅ | ✅ | — |
| `platform.menu.manage` | ✅ | ✅ | — |

دور `platform_owner` يملك `*`. صلاحيات عضو المطعم تُخزَّن في مستند
العضوية، وتُقصّ إلى الصلاحيات المعروفة، ويستخدمها `authorizeTenant` بدل
الاعتماد على الدور وحده.

## 7. قواعد العمل

1. **الفروع:** رمز لاتيني فريد 2–12 حرفاً؛ فرع افتراضي واحد فقط؛ حد
   الباقة يُقرأ من `tenant.limits.branches` أو من الخطة؛ لا حذف صامت
   للافتراضي (يُرقّى فرع آخر)، ولا حذف آخر فرع.
2. **المستخدمون:** بريد فريد داخل المطعم؛ لا إزالة لمالك المطعم الوحيد؛
   الدعوة تنشئ حساب Auth وترسل رابط تعيين كلمة المرور، وترفض بريداً
   مرتبطاً بمطعم آخر.
3. **الاشتراكات:** الحالات `trial/active/past_due/paused/canceled`؛
   التجديد الافتراضي حسب الدورة؛ تغيير الخطة لا يغيّر الترخيص.
4. **الفواتير:** تُنشأ `draft`؛ الانتقالات مسموحة حتى `paid` أو `void`؛
   المدفوعة لا تعود `sent`؛ لا حذف فاتورة.
5. **القوالب:** ألوان HEX فقط؛ تعيين قالب يحدّث
   `branding.menuTemplate` و`menuExperience.templateId`.
6. **الإضافات:** التفعيل يكتب `features[featureId] = true`؛ التعطيل
   يحذف المفتاح. لا تغيير لسعر الإضافة عند التفعيل.
7. **الإصدارات:** الإصدار تصاعدي فقط؛ النشر يستخدم خطة `pushUpdate`
   القائمة (نسخة احتياطية قبل كل ترقية) ويسجّل الإصدار.
8. **الإشعارات:** داخل اللوحة فقط؛ لا بريد/SMS. التنبيهات المشتقة
   تُحسب من انتهاء التراخيص، الفواتير المتأخرة، الفروع، والمستخدمين.
9. **التهيئة:** 8 خطوات، 6 إلزامية؛ تُحسب من بيانات المطعم الفعلية
   (الهوية، فرع، مالك، اشتراك…) لا من أعلام وهمية.

## 8. التكامل مع المنيو المنشور

عند نجاح `publishMenu` تُحدَّث `platformTenants/{tenantId}.publishedMenu`
داخل نفس معاملة Firestore (`version/hash/publishedAt/productCount`).
هذا يجعل خطوة «نشر المنيو» في التهيئة حقيقية، ويُظهر نسخة المنشور في
استوديو المنيو.

## 9. الاختبارات

| الملف | التغطية |
|---|---|
| `tests/platform-saas.test.mjs` | 8 اختبارات: فروع/حدود/رموز، أعضاء/مالك وحيد، صلاحيات مخصّصة، اشتراكات/فواتير، قوالب/منيو، إضافات، إشعارات، إصدارات/تهيئة/نظرة عامة |
| `tests/platform-console.test.mjs` | رفض غير المسؤول + حالة فارغة بلا بيانات وهمية |
| `tests/platform-console-saas.test.mjs` | رسم 13 مساراً ببيانات حقيقية بلا أخطاء |
| `tests/rules-security.test.mjs` | قراءة المنصة فقط + غياب `allow write: if true` |

## 10. الحدود المعروفة (ليست ادعاءات اكتمال)

- **الفروع:** سجل إداري مركزي؛ لا مزامنة ثنائية مع `state.branches`
  المحلي في التطبيق. الفروع التشغيلية تُدار من تطبيق المطعم.
- **الفوترة:** فواتير يدوية فقط؛ لا بوابة دفع ولا خصم تلقائي.
- **التجديد:** لا مجدول تلقائي يمدّ الترخيص؛ التمديد عبر
  `platformSetSubscription`/`platformSetLicense`.
- **الإشعارات:** لا Push/بريد؛ تُقرأ من اللوحة.
- **القالب:** يُحفظ ويُعيَّن، لكن تطبيق القالب على واجهة المطعم يحتاج
  مزامنة محلية (نفس قيد المنيو المنشور).
- **الإصدارات:** لا نشر تلقائي لـ Windows؛ نشر Firebase خارج نطاق
  هذه المهمة بقرار المالك.

## 11. التشغيل والتحقق

```bash
node --test tests/platform-saas.test.mjs tests/platform-console-saas.test.mjs
npm test
npm run check
npm run smoke
```

النشر (غير منفّذ هنا بقرار المالك):

```bash
cd functions && node scripts/sync-domain.mjs
firebase deploy --only functions,firestore:rules
```
