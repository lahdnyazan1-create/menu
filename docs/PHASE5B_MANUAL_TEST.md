# اختبار يدوي — المرحلة 5B (المعاينة المباشرة ونشر التصميم)

> النطاق: `r/index.html` + `js/branding/branding-preview.js` + `js/branding/branding-editor.js` + `admin/index.html` (تبويب **تصميم المنيو**).
> الهدف: التأكد من أن المعاينة المباشرة تعمل بجانب المحرر (split view) عبر `postMessage` دون قراءة `branding/published` في وضع المعاينة، وأن زر **«نشر»** يكتب `branding/published` و`auditLogs`، مع بقاء **«حفظ مسودة»** يكتب `branding/draft` فقط، وعدم تأثر الوضع الطبيعي للمنيو العام.

## المتطلبات
- حساب **مالك المنصة** (`role: owner`, `active: true`) للدخول إلى `/admin`.
- DevTools → Console وNetwork مفتوحان لمراقبة الطلبات والأخطاء.
- تشغيل الموقع محلياً (Firebase Hosting أو سيرفر ثابت يعيد توجيه `/r/**` إلى `/r/index.html`).
- **ملاحظة القواعد الحالية:** `firestore.rules` لم يُعدّل في 5B، لذا قراءة/كتابة `tenants/{tenantId}/branding/*` و`auditLogs` ستُرفض بـ `permission-denied` حتى نشر القواعد المقترحة في `docs/PLANNED_RULES.md`.
  - اختبار النشر الناجح يحتاج Firestore Emulator أو مشروعاً تجريبياً بقواعد محدثة.
  - بدون ذلك، تحقق من السلوك اللطيف عند الرفض (لا استثناءات ولا `console.error`).

## الاختبارات

### أ) فتح تبويب التصميم: split view والمعاينة
1. افتح `/admin/` وسجّل الدخول بحساب المالك، ثم **المطاعم ← إدارة** لأي مطعم، ثم تبويب **تصميم المنيو**.
2. راقب Console: لا يجب أن يظهر `console.error` أو استثناء JS.
3. تحقق من أن الصفحة تعرض **عمودين متجاورين** على شاشة واسعة (العرض ≥ 1024px):
   - عمود المحرر: `#menuDesignMount` (القالب، الألوان، الخطوط، التخطيط، الأبعاد، الظهور، الأزرار).
   - عمود المعاينة: `#menuDesignPreviewPane` يحتوي iframe `#menuPreviewMount` برأس «معاينة مباشرة» وأزرار العرض وزر الإخفاء.
4. افتح تبويب Elements/Network وتحقق من أن مصدر الـ iframe هو:
   `/r/index.html?tenant=<slug>&preview=1`
   (وليس modal ولا نافذة منبثقة).
5. في Network، افحص طلبات Firestore الصادرة من صفحة المعاينة (أو من الـ console داخل iframe):
   - يجب أن يقرأ `tenants/{slug}` (بطاقة المطعم) ويستمع لـ `categories` و`products` لعرض المنيو.
   - **لا يجب** أن يقرأ `tenants/{slug}/branding/published` ولا `branding/draft` من داخل إطار المعاينة.
   - (طلبات `branding/published` و`draft` التي يعرضها محرر التصميم في الصفحة الأب مسموحة ومنفصلة.)
6. يجب أن تظهر المعاينة بالتصميم الحالي للمحرر (بما فيه تغييرات 5A المحلية/المسودة/المنشورة التي حمّلها المحرر)، ومع أول وصول لرسالة `ready` من الإطار يرسل الأب التصميم الحالي.
7. تحقق من عدم وجود سباق تحميل: إذا كانت قراءة `tenants/{slug}` بطيئة (محاكاة Throttling في Network)، يجب أن يبقى تصميم المعاينة الواصل عبر `postMessage` ظاهراً بعد اكتمال التحميل (لا ترجع الصفحة للقالب legacy).

### ب) أزرار أحجام العرض
8. اضغط **هاتف** → يصبح عرض iframe `375px` ويتحدّث مؤشر الحجم إلى «هاتف 375px».
9. اضغط **لوحي** → العرض `768px`.
10. اضغط **كمبيوتر** → العرض `1280px` (مع تمرير أفقي داخل منطقة المعاينة إن لزم، دون كسر تخطيط الصفحة).
11. على شاشة ضيقة (~375px) يجب أن يتكدس عمودا المحرر والمعاينة رأسياً دون تجاوز أفقي.

### ج) التحديث الحي للمعاينة
12. غيّر **اللون الأساسي** (Theme primary) من حقل hex أو color picker → يجب أن يتغير اللون في المعاينة فوراً (بدون حفظ أو إعادة تحميل).
13. غيّر `layout.header.height` مثلاً إلى `250` → يتغير ارتفاع الهيدر في المعاينة فوراً.
14. غيّر `layout.products.maxWidth` أو `productCard.radius` أو `cart.bottom` → تنعكس القيم فوراً.
15. غيّر أحد enums التخطيط (مثلاً `headerStyle` إلى `hero`) → تتغير كلاسات `layout-*` على `body` داخل المعاينة وتتغير الأنماط.
16. غيّر القالب من القائمة (مثلاً إلى **luxury**) → تتحدث المعاينة فوراً إلى قالب `luxury` (كلاسات `template-luxury` + CSS القالب من السجل) دون قراءة `branding/published`.
17. بدّل مفاتيح الظهور الثلاثة → تُرسل القيم إلى المعاينة دون أخطاء.
18. غيّر حقلاً ثم اضغط **«إعادة الإعدادات الافتراضية»** → ترجع المعاينة إلى قيم القالب المختار.
19. أعِد اللون الأساسي إلى القيمة الافتراضية للقالب (مثلاً `#b38f4f` لـ legacy) → يجب أن يعود اللون في المعاينة إلى قيمته من `:root` (إزالة الخاصية inline)، لا أن يعلق على القيمة السابقة.

### د) إخفاء/إظهار المعاينة وزر «معاينة»
20. اضغط زر **×** في رأس المعاينة → تختفي لوحة المعاينة ويمتد المحرر.
21. اضغط زر **«معاينة»** في شريط أدوات المحرر → تظهر لوحة المعاينة مرة أخرى وتُرسل أحدث نسخة من التصميم (بما فيها أي تعديلات أُجريت أثناء الإخفاء).
22. أعد إخفاء اللوحة ثم غيّر حقلاً في المحرر → لا أخطاء، وعند إعادة إظهارها تظهر القيمة الجديدة.

### هـ) حفظ المسودة (يبقى كما في 5A)
23. عدّل حقلاً ثم اضغط **«حفظ مسودة»**.
24. بعد نشر القواعد/على Emulator: تحقق من أن الكتابة الوحيدة هي إلى
    `tenants/{tenantId}/branding/draft`
    بالحقول `templateId, templateVersion, theme, typography, layout, visibility, updatedAt` مع `merge: true`، ويظهر نجاح ويختفي «غير محفوظ».
25. تحقق من عدم كتابة أي شيء إلى `branding/published` أو `auditLogs` عند حفظ المسودة.
26. بدون نشر القواعد (`permission-denied`): تظهر رسالة لطيفة و`toast` خطأ، وتبقى التغييرات مع مؤشر «غير محفوظ»، دون استثناءات أو `console.error`.

### و) النشر (5B)
27. مع قيم صالحة، اضغط **«نشر»** (أثناء العمل يتعطل الزر مؤقتاً ويظهر «جاري النشر...»).
28. **على Emulator/قواعد محدثة:**
    - يظهر `toast` نجاح ورسالة حالة بالنص: «تم نشر التصميم بنجاح في `tenants/{tenantId}/branding/published` وتسجيل التعديل في `tenants/{tenantId}/auditLogs`.»
    - يختفي مؤشر «غير محفوظ» ويتحول المصدر إلى «الهوية المنشورة».
    - لم تحدث كتابة إلى `branding/draft` بسبب النشر.
    - في Firestore Console تحقق من مستند `tenants/{tenantId}/branding/published`:
      - الحقول: `templateId, templateVersion, theme (7), typography, layout (5 enums + header/categories/products/productCard/cart), visibility (3), createdAt, by`.
      - `by` يساوي معرّف المستخدم المالك (uid أو البريد).
      - `merge: true`؛ إن كانت هناك حقول هوية أخرى سابقة تبقى محفوظة.
    - تحقق من إنشاء مستند جديد تحت `tenants/{tenantId}/auditLogs/{auditId}` بالحقول:
      - `action = 'publish-design'`
      - `before` = نسخة `branding/published` السابقة (أو `null` إن كان أول نشر)
      - `after` = الحمولة المنشورة نفسها
      - `userId` = معرّف المستخدم المالك
      - `timestamp` = قيمة خادم (serverTimestamp)
    - افتح `/r/{slug}` في نافذة أخرى (أو أعد تحميلها) → يظهر التصميم المنشور الجديد (لأن الوضع الطبيعي يقرأ `branding/published`).
29. انشر مرة ثانية بعد تعديل آخر → تحقق من أن سجل `auditLogs` الجديد يحتوي `before` = الحمولة المنشورة السابقة و`after` = الحمولة الجديدة.
30. أدخل قيمة غير صالحة (مثلاً `theme.primary = #12` أو `header.height = 9999`) ثم اضغط **«نشر»** → يُمنع النشر برسالة خطأ، يُركّز على أول حقل غير صالح، ولا تُكتب أي بيانات إلى `published` أو `auditLogs`.
31. **مع القواعد الحالية (`permission-denied` على published):**
    - يظهر `toast`/حالة خطأ لطيفة تذكر `permission-denied` والمسارات، دون رمي استثناء، وتبقى التغييرات مع مؤشر «غير محفوظ».
32. **فشل `auditLogs` فقط بعد نجاح `published` (قواعد جزئية/اختبار):**
    - تظهر رسالة توضح أن التصميم نُشر لكن تعذر تسجيل سجل التعديلات، ويختفي «غير محفوظ» لأن النشر تم فعلاً، دون استثناء غير ملتقط.

### ز) المعاينة عبر `?preview=draft` ورسائل postMessage
33. افتح `/r/index.html?tenant=<slug>&preview=draft` مباشرة (بدون أب):
    - لا يظهر خطأ، ويُعرض القالب الافتراضي (legacy) دون قراءة `branding/published` (تحقق من Network).
34. في صفحة أب تجريبية (أو من Console الصفحة الأب التي تحتوي iframe على `?preview=draft`):
    - أرسل `iframe.contentWindow.postMessage({ type: 'design-update', design: <config> }, location.origin)` → يُطبَّق التصميم فوراً (CSS variables + كلاسات `template-*`/`layout-*` + CSS style).
    - أرسل رسالة من نوع آخر → تُتجاهل.
    - تأكد من أن الصفحة ترسل `{ type: 'ready' }` إلى الأب عند الجاهزية.

### ح) الوضع الطبيعي دون preview (عدم كسر السلوك الحالي)
35. افتح `/r/<slug>` (بدون `?preview=1` أو `?preview=draft`):
    - يعمل المنيو كما قبل 5B، ويقرأ `tenants/{slug}/branding/published` ويطبّق تصميمه.
    - لا يستمع لرسائل `design-update` ولا يرسل `{ type: 'ready' }` إلى أي أب.
    - لا تتأثر الصفحة بأي مسودة غير منشورة.
36. افتح `/r/<slug>` مع وجود `branding/published` بقيم مخصصة → تظهر القيم المنشورة (ألوان/أبعاد/قالب) كما كانت قبل 5B.

### ط) الواجهة والوضع الداكن وعدم لمس الملفات الممنوعة
37. بدّل الوضع الداكن → تحقق من مقروءية المعاينة (`.bp-shell`, `.bp-head`, `.bp-view-btn`, `.bp-stage`, `.bp-frame`) ومحرر التصميم معاً.
38. راجع `git status` وتأكد من عدم تعديل:
    - `manager/index.html`
    - `firestore.rules`
    - `js/tenant-editor.js`
    - `storage.rules` (غير مطلوب تعديله)
39. راجع `admin/index.html`: تبويبات المطعم الأخرى (المعلومات، المنتجات، المزايا، الحسابات، سجل التعديلات) تعمل كما كانت، والمعاينة الأصلية للمنيو في تبويب معلومات المطعم (`previewFrame`) غير متأثرة.

## الاختبار الآلي (self-check)

```bash
node js/templates/self-check.mjs   # 62 ناجح، 0 فاشل
node js/branding/self-check.mjs    # 92 ناجح، 0 فاشل (5A + 5B)
node js/admin/self-check.mjs       # 104 ناجح، 0 فاشل (4 + A1–A4 + 5A + 5B)
node --check js/branding/branding-editor.js
node --check js/branding/branding-preview.js
```

## اختبارات Chrome Headless المنفذة
- **المعاينة المباشرة (19/19):** iframe `?tenant=...&preview=1`، `ready` من إطار المعاينة فقط، تطبيق تصميم عبر `postMessage` (CSS vars + template classes + style)، `?preview=draft`، عدم قراءة `branding/published` في المعاينة، إرجاع قيمة افتراضية عبر `removeProperty`، تأخير 700ms لقراءة المطعم دون طمس التصميم، الوضع الطبيعي يقرأ published ويطبق القالب ولا يرسل `ready`، بلا استثناءات.
- **تكامل الأدمن (13/13):** split view بجانب المحرر، iframe `preview=1`، تحديث حي عند تغيير اللون والقالب، أزرار 375/768/1280، إخفاء/إظهار، حفظ draft فقط، النشر يكتب published (`createdAt/by`) + auditLogs (`publish-design` + `before/after/userId/timestamp`) ويظهر النجاح ويخفي «غير محفوظ»، بلا أخطاء console أو استثناءات.

## قيود معروفة (5B)
- `firestore.rules` لم تُعدّل؛ النشر الفعلي والقراءة العامة للهوية يحتاجان نشر القواعد المقترحة في `docs/PLANNED_RULES.md`.
- `?preview=1`/`?preview=draft` لا يُظهران تصميم `draft` تلقائياً من Firestore؛ التصميم يصل حصراً عبر `postMessage` من الصفحة الأب (المحرر). فتح الرابط مباشرة يعرض القالب الافتراضي.
- `layout.categories.stickyTop` يُحفظ كما هو من القالب (62px) ولا يُعرض كحقل مستقل.
- مفاتيح `visibility` تُرسل ضمن رسالة المعاينة لكن `r/index.html` لا يملك تطبيقاً بصرياً لها بعد (خارج نطاق 5B المطلوب: `applyDesignVariables` + `applyTemplateLayout`).
- زر «معاينة» في مكتبة القوالب (`/r/index.html?template=<id>`) ما زال لا يقرأ باراميتر `template`؛ هذا خارج نطاق 5B.
