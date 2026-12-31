# مصفوفة الصلاحيات — القوالب والهوية (PERMISSIONS)

> **المصدر:** PRD الأصلي لمشروع Lamsa Menu — طبقة القوالب والهوية (المرحلة 4).
> **الرموز:** ✅ = مسموح | ❌ = ممنوع (يُرفض على مستوى الواجهة والصلاحيات).
> **النطاق:** هذه المصفوفة تعكس الفصل بين **مالك المنصة** (لوحة `/admin`) و**مدير المطعم** (لوحة `/manager`)؛ لا يمنح أي دور مدير مطعم صلاحيات على مستوى المنصة.

## 1) الجدول الرسمي

| الوظيفة | مالك المنصة | مدير المطعم |
|---|:---:|:---:|
| إنشاء قالب | ✅ | ❌ |
| تعديل قالب رسمي | ✅ | ❌ |
| حذف قالب | ✅ | ❌ |
| اختيار قالب للمطعم | ✅ | ❌ |
| تغيير ألوان المطعم | ✅ | ✅ (ضمن حدود القالب المسموح) |
| تغيير شعار المطعم | ✅ | ✅ |
| تعديل خيارات التصميم المسموحة | ✅ | ❌ |
| تعديل كود القالب (CSS/HTML) | ✅ | ❌ |
| تخصيص قالب حصري لمطعم | ✅ | ❌ |

## 2) شرح مختصر لكل بند

- **إنشاء قالب:** استنساخ هيكلي من قالب موجود (`coffee-house` / `luxury` / `dessert` / `legacy`) عبر مكتبة القوالب في `/admin` ← تبويب «القوالب». متاح للمالك فقط.
- **تعديل قالب رسمي:** تغيير الاسم/التصنيف/الحالة/قيم `layoutEnums` أو `style` لقالب مسجل. متاح للمالك فقط.
- **حذف قالب:** إزالة/تعطيل قالب من مكتبة المنصة. متاح للمالك فقط (في واجهة المرحلة 4 الإجراء المتاح هو **تعطيل/تفعيل**؛ الحذف النهائي محجوز للمالك).
- **اختيار قالب للمطعم:** إسناد `templateId` + `templateVersion` للمطعم في `tenants/{tenantId}/branding/published`. يقوم به المالك من لوحة المنصة؛ مدير المطعم لا يستطيع تغيير القالب.
- **تغيير ألوان المطعم:** مدير المطعم يستطيع تخصيص ألوان مطعمه (theme) ضمن الخيارات التي يسمح بها القالب المسند؛ المالك يستطيع ذلك لأي مطعم.
- **تغيير شعار المطعم:** ضمن بيانات الهوية للمطعم (`logo`) — متاح للمالك ولمدير مطعمه.
- **تعديل خيارات التصميم المسموحة:** تحديد الخيارات/الأنماط التي يُسمح لمدير المطعم بتعديلها (مثل الأنماط المسموحة من `layoutEnums`) — للمالك فقط.
- **تعديل كود القالب (CSS/HTML):** تعديل حقل `style` أو أي كود عرض للقالب — للمالك فقط، وممنوع على مدير المطعم.
- **تخصيص قالب حصري لمطعم:** إنشاء/إسناد قالب خاص بمطعم واحد (White-label) — للمالك فقط.

## 3) أين تُفرض هذه الصلاحيات في الكود؟

| الطبقة | الملف / الآلية | الحالة في المرحلة 4 |
|---|---|---|
| تسجيل الدخول للوحة الأدمن | `admin/index.html` — `onAuthStateChanged` يشترط `role === 'owner' && active !== false` وإلا يُسجَّل الخروج | مفعّل |
| إخفاء تبويب القوالب | `admin/index.html` — `canManageTemplates(currentUserRecord)` يخفي زر «القوالب» لغير المالك | مفعّل |
| وحدة إدارة القوالب | `js/admin/template-manager.js` — `canManageTemplates(user)` يحرس `loadTemplateLibrary` وكل إجراءات DOM (`handleAction`) | مفعّل |
| قراءة القوالب السحابية | `readTemplates` (قراءة فقط) + `saveTemplate` / `publishTemplateVersion` (جاهزتان هيكلياً، غير مستدعيتين للكتابة) | جاهز هيكلياً |
| قواعد Firestore | `docs/PLANNED_RULES.md` — كتابة `platform/templates` و`platform/templateVersions` للمالك فقط (لم تُنشر بعد) | مقترح — يتطلب نشر القواعد لاحقاً |
| مسار الهوية للمطعم | `tenants/{tenantId}/branding/published` يحتوي `templateId` + `templateVersion` (يُقرأ في `r/index.html`) | مفعّل للقراءة، والكتابة لاحقاً |

## 4) ملاحظات أمنية

- مدير المطعم **لا يصل إطلاقاً** إلى:
  - `platform/templates/{templateId}`
  - `platform/templateVersions/{versionId}`
  - تبويب «القوالب» في لوحة الأدمن
- أي محاولة لفتح `/admin` بحساب `manager` تُرفض من شاشة الدخول (تسجيل خروج فوري + رسالة «هذا الحساب لا يملك صلاحيات المالك»).
- حتى لو عُدّل DOM يدوياً واستُدعي إجراء من مكتبة القوالب، فإن `handleAction` يعيد فحص `canManageTemplates` ويرفض التنفيذ.
- صلاحيات الكتابة السحابية النهائية تعتمد على نشر قواعد Firestore المقترحة في `docs/PLANNED_RULES.md`؛ `firestore.rules` لم تُعدَّل في هذه المرحلة.

## 5) صلاحيات مدير المطاعف (المرحلة 6) — `tenants/{tenantId}/settings/permissions`

> **ملاحظة سياسة المرحلة 4:** القراءة من هذا المسار متاحة (owner + manager بنفس tenant) لكن الكتابة الفعلية تحتاج نشر قواعد Firestore المقترحة. قبل النشر تُحفظ القيم في الذاكرة (دوال القراءة/الحفظ في الواجهة) ولا يوجد تأثير فعلي على Firestore.

### 5.1 البيانات

| الحقل | النوع | القيمة الافتراضية | الوصف |
|---|---|---|---|
| `allowTemplateSelection` | bool | `false` | هل يسمح للمدير اختيار القالب (templateId) في محرر التصميم |
| `allowedColorKeys` | array | `['primary', 'secondary']` | المفاتيح المسموحة لتعديل الألوان (`theme.*` من `THEME_KEYS`) |
| `allowCoverUpload` | bool | `true` | هل يسمح برفع/تعديل صورة الغلاف (`headerImage`) |
| `allowLogoUpload` | bool | `true` | هل يسمح برفع/تعديل الشعار (`logo`) |
| `allowVisibilityToggle` | bool | `true` | هل يسمح بتبديل toggles الظهور (`visibility.*`) |

### 5.2 ما يستطيع المدير رؤيته/تعديله بحسب permissions

| permission | رؤية/تعديل | ملاحظات |
|---|---|---|
| `allowTemplateSelection = false` | ❌ اختيار القالب مخفي ومعطل (`templateId` غير قابل للتغيير) | القالب الحالي يُعرض فقط |
| `allowTemplateSelection = true` | ✅ اختيار القالب (مع تحميل قيم القالب المختار) | يتطلب `allowTemplateSelection === true` |
| `allowedColorKeys = ['primary']` | ✅ `theme.primary` فقط؛ بقية الألوان مخفية | القائمة مسموحة من `THEME_KEYS` |
| `allowCoverUpload = false` | ❌ حقل `headerImage` مخفي/معطل | صورة الغلاف |
| `allowLogoUpload = false` | ❌ حقل `logo` مخفي/معطل | الشعار |
| `allowVisibilityToggle = false` | ❌ toggles الظهور (`showOffers`, `showSocialLinks`, `showRestaurantInfo`) مخفاة | |
| `allowVisibilityToggle = true` | ✅ تبديل toggles الظهور | |

### 5.3 ما لا يراه/يعدّله المدير إطلاقاً (بغض النظر عن permissions)

- enums التخطيط (`headerStyle`, `categoriesStyle`, `productsStyle`, `productCardStyle`, `cartStyle`)
- أبعاد التخطيط (`layout.header.height/top`, `layout.products.maxWidth`, `layout.productCard.radius/shadow`, `layout.cart.bottom/radius`)
- الخطوط والأوزان (`typography.fontFamily`, `headingWeight`, `bodyWeight`)
- أدوات المنصة في محرّف التصميم (مكتبة القوالب، الحسابات العامة)

## 6) مسار `tenants/{tenantId}/settings/permissions`

- **القراءة:** `owner` و`manager` بنفس `tenantId` (من تبويب صلاحيات المدير في لوحة الأدمن).
- **الكتابة:** `owner` فقط.
- **التحقق:** كل الحقول يجب أن تكون booleans (`allowTemplateSelection`, `allowCoverUpload`, `allowLogoUpload`, `allowVisibilityToggle`) و`allowedColorKeys` مصفوفة من قائمة معروفة: `primary`, `secondary`, `background`, `backgroundSoft`, `surface`, `text`, `muted`.

## 7) صلاحيات التشغيل الجديدة (الدفعة 4)

> هذه صلاحيات تشغيل المطعم داخل `/ops`، وليست صلاحيات المنصة/الهوية أعلاه. تُحسب على السيرفر من `js/platform/roles.js` وتُفرض في `platform-service/server.mjs`.

| الصلاحية | المعنى | تُفرض في |
|---|---|---|
| `tables.view` | عرض الصالة والطاولات | `GET /api/v1/tables` + إظهار الشاشة |
| `tables.manage` | إنشاء/تعديل/حذف مناطق وطاولات | `zone.*`, `table.save/delete` |
| `tables.operate` | فتح/إغلاق/نقل/دمج/تقسيم/تنظيف الطاولات | `session.*` |
| `reservations.view` | عرض الحجوزات | واجهة الحجوزات |
| `reservations.manage` | إنشاء/تأكيد/جلوس/إلغاء الحجز | `reservation.*` |
| `kitchen.view` | عرض شاشة المطبخ | `GET /api/v1/kitchen` |
| `kitchen.update` | تحديث حالة تذكرة | `ticket.status` |

### 7.1 الأدوار

| الدور | tables.view | tables.manage | tables.operate | reservations | kitchen |
|---|:---:|:---:|:---:|:---:|:---:|
| owner / manager | ✅ | ✅ | ✅ | ✅ | ✅ |
| cashier | ✅ | — | ✅ | ✅ | عرض |
| waiter | ✅ | — | ✅ | ✅ | عرض |
| kitchen | — | — | — | — | ✅ |

- **تسوية الطاولة** (`session.settle`) تتطلب `tables.operate` + `sales.create` على السيرفر.
- إخفاء زر في الواجهة ليس حماية؛ كل إجراء يُعاد فحصه على السيرفر.
- الوضع المحلي بلا خدمة يبقى محمياً بجلسة الجهاز/الترخيص، لكن سلطة العملية في الوضع الخدمي هي السيرفر.

## 8) صلاحيات المطبخ والطباعة (الدفعة 5)

| الصلاحية | المعنى | تُفرض في |
|---|---|---|
| `kitchen.manage` | إدارة محطات المطبخ وإعادة فتح التذاكر | `POST /api/v1/kitchen/stations`, `ticket.reopen` |
| `kitchen.print` | عرض طابور الطباعة وتأكيد طباعة المتصفح | `GET/POST /api/v1/kitchen/print-jobs` (`retry`, `mark-printed`) |
| `kitchen.reprint` | إعادة طباعة مهمة | `POST /api/v1/kitchen/print-jobs` (`reprint`) |
| `kitchen.printers.manage` | إدارة الطابعات وربط المحطات | `POST /api/v1/kitchen/printers` (`save/delete/test`), `cancel` |

| الدور | kitchen.view | kitchen.update | kitchen.manage | kitchen.print | kitchen.reprint | kitchen.printers.manage |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| owner | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| manager | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| cashier | ✅ | — | — | ✅ | — | — |
| waiter | ✅ | — | — | — | — | — |
| kitchen | ✅ | ✅ | — | ✅ | — | — |

- `GET /api/v1/kitchen/printers` متاح بـ`kitchen.view` حتى يستطيع KDS عرض
  حالة الطابور دون منح صلاحية الإدارة.
- البث `channels=kitchen` يتطلب `kitchen.view` قبل الاشتراك، وقبل الإعادة،
  وعند كل حدث. قناة `all` لا تتلقى `kitchen.*` إطلاقاً.
- نطاق الفرع **سلطة سيرفر**: `users.branch_ids` (ترحيل `006`) + دور المستخدم.
  `branchId` من العميل ليس تفويضاً؛ غيابه لا يعني كل الفروع لغير owner/
  الإداري المصرّح. يشمل SSE ولوحة المطبخ والطابعات ومهام الطباعة وإجراءاتها.
- `GET /api/v1/kitchen/printers` مقيّد بالفروع المسموحة، وليس مجرد تصفية عرض.

## 9) صلاحيات التقارير (الدفعة 6)

| الصلاحية | المعنى | تُفرض في |
|---|---|---|
| `reports.view` | فتح شاشة التقارير التشغيلية | إخفاء رابط التنقل + حارس داخل `views/reports.js` |
| `reports.export` | تصدير XLSX وCSV | أزرار التصدير تعيد الفحص قبل إنشاء الملف |

| الدور | `reports.view` | `reports.export` |
|---|:---:|:---:|
| owner | ✅ | ✅ |
| manager | ✅ | ✅ |
| accountant | ✅ | ✅ |
| cashier | ❌ | ❌ |
| storekeeper / dispatcher / driver / waiter / kitchen | ❌ | ❌ |

- التقارير تقرأ من حالة التشغيل المحلية بعد حقن `context.permissions` من الخدمة؛
  لا يوجد مسار API جديد في هذه الدفعة، لذا لا يمكن الاعتماد على الواجهة وحدها
  لمنع الوصول إلى بيانات موجودة أصلاً في حالة الجهاز.
- XLSX يُبنى في المتصفح من نفس التقرير المعروض؛ لا يُرسل الملف إلى أي خدمة خارجية.

## 10) قراءة الحالة `/api/state` والمنيو المستقل (الدفعات A/G)

`GET /api/state` لم يعد يعيد كل المستندات:

- لكل مخزن سياسة في `STATE_STORE_POLICIES` داخل `platform-service/server.mjs`.
  المخزن غير المذكور = **مرفوض افتراضياً**.
- مخازن أساسية لكل مستخدم: `tenant`, `settings`, `branches` (بالفرع),
  `products`, `categories`, `fees`.
- المخازن التشغيلية تتطلب صلاحية عرض مناسبة: `sales.view`, `inventory.view`,
  `purchasing.view`, `accounting.view`, `tables.view`, `kitchen.view`,
  `delivery.view`, `staff.view`, `audit.view`... إلخ.
- كل مخزن مرتبط بالفرع يُرشَّح بـ`users.branch_ids` على السيرفر؛
  `products` قد تكون عامة أو لفرع محدد.
- حقول التكلفة/الهامش في المبيعات تُحذف من الاستجابة لمن لا يملك
  `reports.view` أو `accounting.view` أو `accounting.journal` أو `finance.reports.view`.

المنيو الإلكتروني المستقل:

- لا يستخدم صلاحيات POS ولا ترخيص المطعم.
- يتحقق من Firebase Auth + عضوية `tenants/{slug}/members/{uid}` + دور
  owner/manager أو صلاحية `menu.manage`.
- لوحة `menu-admin/` تنشر فقط `menu_versions/published` و`public/profile`
  و`branding/published`؛ لا تقرأ/تكتب أي مخزن تشغيلي.

## 11) الأجهزة — إعادة التفعيل

- `PATCH /api/devices` مع `{ id, reactivate: true }` يعيد الجهاز الملغى إلى `active`.
- يتطلب `devices.manage` ويفرض حد الأجهزة في الخطة (`409 LIMIT_EXCEEDED` عند التجاوز).
- المفتاح السابق يبقى صالحاً بعد إعادة التفعيل (بصمة SHA-256 فقط محفوظة)؛
  إن كان المفتاح مسروقاً فيجب تدويره بعد التفعيل.
- `CURRENT_DEVICE` يمنع إلغاء الجهاز المستخدم الآن؛ إعادة تفعيل جهاز فعّال no-op.
- كل إلغاء/إعادة تفعيل يُسجَّل في `audit_log` ويظهر في سجل شاشة الأجهزة.
