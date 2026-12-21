# اختبار يدوي — المرحلة 5C (التدفق الكامل + الأمان)

> النطاق: `admin/index.html` + `js/branding/branding-editor.js` + `js/branding/branding-preview.js` + `r/index.html` + `js/branding/branding-service.js` + `js/templates/template-loader.js`.
> الهدف: التحقق من التدفق الكامل **محرر ← مسودة ← إعادة تحميل ← نشر ← `r/index.html` العادي**، ومن حماية المحرر والنشر من مدير المطعم ومن `userId` غير الصالح، مع بقاء الوضع الطبيعي لصفحة المنيو دون كسر ودون تأثر بأي تعديل غير منشور.

## المتطلبات
- حساب **مالك المنصة** (`role: owner`, `active: true`) للدخول إلى `/admin`.
- حساب **مدير مطعم** (`role: manager`, `active: true`, `tenantId` لمطعم الاختبار) لاختبار المنع.
- DevTools → Console وNetwork مفتوحان لمراقبة الطلبات والكتابات والأخطاء.
- تشغيل الموقع محلياً (Firebase Hosting أو سيرفر ثابت يعيد توجيه `/r/**` إلى `/r/index.html`).
- **ملاحظة القواعد الحالية:** `firestore.rules` **لم يُعدَّل** في 5C. المسارات `tenants/{tenantId}/branding/draft` و`branding/published` و`auditLogs` تحتاج نشر القواعد المقترحة في `docs/PLANNED_RULES.md` (أو اختباراً بـ Emulator / مزوّد وهمي).
  - بدون نشر القواعد ستُرفض القراءة/الكتابة بـ `permission-denied`، وهذه نتيجة متوقعة محلياً؛ تحقق عندها من ظهور الرسائل اللطيفة وعدم وجود استثناءات غير ملتقطة.
  - **قواعد Firestore المنشورة هي الضامن النهائي** للأمان؛ حراسات 5C في `branding-editor.js` و`admin/index.html` هي دفاع في العمق على مستوى الواجهة/العميل ولا تُغني عن القواعد.

---

## أ) التدفق الكامل: محرر ← مسودة ← إعادة تحميل ← نشر ← `r/index.html`

1. افتح `/admin/` وسجّل الدخول بحساب المالك، ثم **المطاعم ← إدارة** لأي مطعم تجريبي (مثلاً `rest-5c`)، ثم تبويب **تصميم المنيو**.
2. راقب Console: لا يجب أن يظهر `console.error` أو استثناء JS.
3. تحقق من أن التبويب يعرض **عمودين متجاورين** (split view):
   - المحرر `#menuDesignMount` على اليسار/اليمين حسب RTL.
   - المعاينة `#menuDesignPreviewPane` وبداخلها `#menuPreviewMount` مع iframe `iframe[data-bp-frame]`.
4. تحقق من مصدر الـ iframe: `/r/index.html?tenant=<slug>&preview=1` (مع `publicBase` الصحيح)، وأن وضع المعاينة **لا يقرأ** `tenants/<slug>/branding/published` ولا `branding/draft` (راجع Network أو `window.__fsCalls` في الاختبار الآلي).
5. تحقق من أن القيم الافتراضية في المحرر محمّلة من **القالب الافتراضي (`legacy`)** لا من ثوابت مكتوبة يدوياً:
   - `templateId = legacy`، `theme.primary = #b38f4f`، `layout.header.height = 290`، `layout.headerStyle = cover`، إلخ.
   - لا يوجد مؤشر «غير محفوظ» في البداية.
6. غيّر اللون الأساسي `theme.primary` (من الـ color picker أو بكتابة hex مثل `#123456`) → يجب أن تتحدّث المعاينة **فوراً** (قبل أي حفظ أو إعادة تحميل)، ويظهر مؤشر «غير محفوظ».
7. غيّر القالب من القائمة إلى **luxury** → يجب أن تتحدّث المعاينة بالكامل:
   - `body` يحمل `template-luxury` وكلاسات التخطيط: `layout-header-compact`، `layout-categories-vertical`، `layout-products-list`، `layout-card-image-side`، `layout-cart-floating`.
   - متغيرات CSS تعكس قيم القالب: `--color-primary: #D4A961`، `--header-height: 190px`، `--products-max-width: 460px`.
   - وسم `#template-style` داخل المعاينة يحتوي CSS القالب (`body.template-luxury ...`).
   - حقول المحرر (اللون/الارتفاع) تُحدَّث إلى قيم القالب (`#D4A961`، `190`).
8. عدّل قيمتين فوق القالب: مثلاً `theme.primary = #123456` و`layout.header.height = 250` → تظهر القيمتان فوراً في المعاينة.
9. اضغط **«حفظ مسودة»**.
   - تظهر رسالة نجاح/توست، ويختفي مؤشر «غير محفوظ»، ويتحوّل المصدر إلى «مسودة محفوظة».
   - **على Emulator/قواعد محدثة:** الكتابة الوحيدة هي إلى `tenants/<slug>/branding/draft` بالقيم: `templateId: luxury`، `templateVersion`، `theme`، `typography`، `layout` (و`layout.header.height: 250`)، `visibility`، `updatedAt`، مع `merge: true`.
   - **لا تُكتب** أي بيانات إلى `branding/published` ولا إلى `auditLogs` عند حفظ المسودة.
10. **أعد تحميل الصفحة (F5)** ثم ادخل للمطعم ← **تصميم المنيو** مرة أخرى.
    - يظهر المحرر بالقيم المحفوظة في المسودة: القالب `luxury`، اللون `#123456`، ارتفاع الهيدر `250`، والمصدر «مسودة محفوظة».
    - تظهر المعاينة أيضاً بالتصميم نفسه (luxury + اللون + الارتفاع + CSS القالب) دون أي خطأ.
11. **التحقق من الوضع الطبيعي قبل النشر:** افتح `/r/<slug>` (أو `/r/index.html?tenant=<slug>`) في تبويب آخر **بدون `preview`**.
    - يجب أن يعرض المنيو بالتصميم المنشور السابق (أو القالب الافتراضي `legacy` إن لم يوجد نشر سابق)؛ **لا تتأثر المسودة غير المنشورة**.
    - في Network: الصفحة تقرأ `tenants/<slug>/branding/published` فقط، ولا تقرأ `branding/draft`.
12. ارجع للمحرر وأجرِ **تعديلاً غير محفوظ** (مثلاً `theme.primary = #778899`).
    - تتحدّث المعاينة فوراً إلى `#778899` ويظهر «غير محفوظ».
    - لا تُكتب أي بيانات إلى Firestore (`branding/published` و`auditLogs` و`draft` تبقى دون تغيير).
    - أعد تحميل `/r/<slug>` العادي → ما زال يعرض التصميم السابق (legacy/المنشور القديم) ولا يتأثر بالتعديل غير المحفوظ.
13. اضغط **«نشر»**.
    - يظهر توست نجاح ورسالة حالة تفيد بالنشر إلى `tenants/<slug>/branding/published` وتسجيل التعديل في `tenants/<slug>/auditLogs`، ويختفي مؤشر «غير محفوظ»، ويتحوّل المصدر إلى «الهوية المنشورة».
    - **على Emulator/قواعد محدثة:** الكتابتان الوحيدتان هما:
      1. `tenants/<slug>/branding/published` بـ `merge: true` وبالحقول: `templateId`، `templateVersion`، `theme`، `typography`، `layout`، `visibility`، `createdAt`، `by` (قيمة `by` = `userId` المالك).
      2. مستند جديد في `tenants/<slug>/auditLogs/{auditId}` بالحقول: `action: 'publish-design'`، `before` (نسخة `published` السابقة أو `null` لأول نشر)، `after` (نفس حمولة `published`)، `userId`، `timestamp`.
    - **لا تُكتب** أي بيانات إلى `branding/draft` بسبب النشر.
14. **افتح `/r/<slug>` العادي مرة أخرى** (أو `/r/index.html?tenant=<slug>` بدون preview) بعد النشر:
    - يجب أن يعرض التصميم المنشور الجديد: `template-luxury`، اللون `#778899`، ارتفاع الهيدر `250px`، عرض المنتجات `460px`، وCSS القالب.
    - تأكد من أن عنوان الصفحة/التبويبات/المنتجات تُعرض بشكل سليم (لا كسر للوضع الطبيعي).
15. **تعديل غير محفوظ بعد النشر:** في المحرر غيّر اللون إلى `#FF0000` دون ضغط «نشر» (قد يظهر مؤشر «غير محفوظ»).
    - تتغيّر المعاينة فقط إلى `#FF0000`.
    - أعد تحميل `/r/<slug>` العادي → ما زال يعرض `#778899` المنشور ولا يتأثر بالتعديل غير المحفوظ، ولا توجد كتابات جديدة.
16. **اختياري — نشر ثانٍ:** اضغط «نشر» بعد تغيير آخر، ثم تحقق من أن سجل `auditLogs` الجديد يحمل `before` = حمولة `published` السابقة و`after` = الحمولة الجديدة.

---

## ب) الوضع الطبيعي ووضع المعاينة في `r/index.html`

17. افتح `/r/<slug>` (بدون `preview`) → لا يستمع لرسائل `design-update`، ولا يرسل `{ type: 'ready' }` إلى أي أب، ويعرض `branding/published` المنشور فقط.
18. افتح `/r/index.html?tenant=<slug>&preview=1` مباشرة في تبويب مستقل (بدون أب):
    - لا يظهر خطأ JS، ويُعرض القالب الافتراضي (legacy) دون قراءة `branding/published` ولا `branding/draft`.
    - `ready` لا يسبب خطأ إن لم يوجد `window.parent` مختلف.
19. كرّر مع `?preview=draft` → نفس السلوك (لا قراءة published/draft؛ القيم الافتراضية حتى وصول `design-update` من الأب).
20. في صفحة أب تحتوي iframe للمعاينة:
    - عند جهوزية الإطار يرسل `{ type: 'ready' }` إلى الأب.
    - الأب يرسل `{ type: 'design-update', design: <config> }` إلى `iframe.contentWindow` بأصل الهدف الصحيح → يُطبَّق التصميم فوراً (متغيرات CSS + كلاسات `template-*`/`layout-*` + CSS القالب).
    - إرسال رسالة من نوع آخر أو من مصدر ليس `window.parent` تُتجاهل.
    - إرجاع حقل إلى قيمته الافتراضية يزيل الخاصية inline ويعيد القيمة من `:root`.
21. تحقق من عدم وجود تسريب: فتح المعاينة لا ينشئ كتابة Firestore، ولوحة الأدمن هي وحدها من يقرأ `branding/published` و`branding/draft` لملء المحرر.

---

## ج) اختبارات الأمان

> كل اختبارات المنع يجب أن تنتهي **دون أي قراءة أو كتابة إلى Firestore**، برسالة واضحة ودون استثناءات غير ملتقطة.

22. **مدير المطعم عبر الواجهة:** سجّل الخروج من حساب المالك، ثم سجّل الدخول إلى `/admin/` بحساب `role: manager`.
    - يجب رفض الدخول، تسجيل الخروج تلقائياً (`signOut`)، وإظهار رسالة: «هذا الحساب لا يملك صلاحيات المالك.»
    - يجب ألا تظهر لوحة الإدارة (`#view-app` مخفية)، ولا يظهر `#menuDesignMount`/`#menuPreviewMount`، ولا أي حقل محرر أو iframe معاينة.
23. **مدير المطعم عبر حارس المحرر (منع الواجهة):** في Console الصفحة (بعد استيراد الوحدة) جرّب تهيئة المحرر بحساب مدير:
    ```js
    const mod = await import('/js/branding/branding-editor.js');
    const box = document.createElement('div');
    document.body.appendChild(box);
    const ctrl = mod.initialize(box, {
      tenantId: 'rest-5c',
      db: <adapter>,
      role: 'manager',
      user: { role: 'manager', active: true, tenantId: 'rest-5c' },
      userId: 'mgr-1'
    });
    ctrl.accessDenied; // true
    box.textContent;   // يحتوي: «محرر تصميم المنيو متاح لمالك المنصة فقط.»
    ```
    - تحقق من عدم وجود `data-be-form` (لا نموذج تحرير ولا أزرار حفظ/نشر/معاينة).
    - استدعاء `saveDraft()`/`publish()` يعيد `null` دون أي كتابة، و`isDirty()`/`getConfig()`/`getModel()` تعيد `false`/`null`/`null`.
    - كرّر مع `user: { role: 'owner', active: false }` (مالك معطّل) ومع `role: 'owner'` مع `user` مدير → يجب المنع في كل الحالات.
    - `ctrl.destroy()` يفرّغ الحاوية.
24. **رفض `publishDesign` دون `userId` صالح:** من Console استدعِ `publishDesign(db, slug, config, options)` لكل حالة:
    - `userId` مفقود (`undefined`)، `''`، `'   '`، رقم `123`، `null`، كائن `{}`، نص يحوي محرف تحكم (`'bad\nid'`)، نص أطول من 200 محرف.
    - المتوقع: خطأ `err.code === 'invalid-user-id'` **قبل** أي قراءة `published` أو كتابة `published`/`auditLogs`.
25. **رفض `publishDesign` بصلاحية مدير/مالك معطّل:**
    - `{ userId: 'mgr-1', role: 'manager' }`
    - `{ userId: 'mgr-1', user: { role: 'manager', active: true } }`
    - `{ userId: 'mgr-1', role: 'owner', user: { role: 'manager', active: true } }`
    - `{ userId: 'owner-x', role: 'owner', user: { role: 'owner', active: false } }`
    - المتوقع: خطأ `err.code === 'forbidden'` **قبل** أي قراءة أو كتابة.
26. **رفض النشر من الواجهة دون `userId` صحيح:** في تهيئة المحرر بحساب مالك نشط لكن دون تمرير `userId` (أو بقيمة فارغة/غير صالحة)، اضغط **«نشر»**.
    - تظهر رسالة خطأ/توست تذكر أن معرّف المستخدم (`userId`) مفقود أو غير صالح، ولا تُكتب أي بيانات، ويبقى المحرر دون تغيير.
27. **المسار المسموح:** مالك نشط + `userId` نصي صحيح (مثل `owner-5c`) → `publishDesign` ينجح ويكتب `published` ثم `auditLogs` (كتابتان فقط).
28. **توثيق الضامن النهائي:** سجّل في التقرير أن الحراسات أعلاه (23–27) هي **دفاع عميل/واجهة**، وأن الضامن النهائي هو قواعد Firestore المنشورة من `docs/PLANNED_RULES.md`:
    - الكتابة إلى `tenants/{tenantId}/branding/published` للمالك فقط (وليس مدير المطعم).
    - `auditLogs` إنشاء فقط (append-only) بلا تحديث/حذف.
    - `firestore.rules` الحالي لم يُعدّل في 5C؛ محاولة الكتابة مع القواعد الحالية تُرفض بـ `permission-denied`.

---

## د) الواجهة والوضع الداكن وسلامة الملفات

29. بدّل الوضع الداكن من إعدادات الأدمن → تحقق من مقروءة المحرر والمعاينة (`.be-*`، `.bp-shell/.bp-head/.bp-toolbar/.bp-view-btn/.bp-stage/.bp-frame`، `.design-split`) ومن عدم وجود تجاوز أفقي.
30. أثناء وجود تغييرات غير محفوظة في المحرر، حاول مغادرة تبويب «تصميم المنيو» أو إغلاق الصفحة → يظهر تحذير مناسب، وعند الخروج تُنظَّف حاويتا المحرر والمعاينة (`destroyBrandingEditor` / `destroyBrandingPreview`).
31. تنقّل بين تبويبات المطعم الأخرى (المعلومات، المنتجات، المزايا، الحسابات، سجل التعديلات) وتأكد أنها تعمل كما كانت، وأن المعاينة الأصلية للمنيو في تبويب المعلومات غير متأثرة.
32. راجع `git status` وتأكد من عدم تعديل الملفات الممنوعة:
    - `manager/index.html`
    - `firestore.rules`
    - `storage.rules`
    - `js/tenant-editor.js`
    - `js/ui-utils.js`
    - `js/firebase-config.js`

---

## الاختبار الآلي (self-check)

```bash
node --check js/branding/branding-editor.js
node --check js/branding/branding-preview.js
node js/templates/self-check.mjs   # 62 ناجح، 0 فاشل
node js/branding/self-check.mjs    # 107 ناجح، 0 فاشل (5A + 5B + 5C)
node js/admin/self-check.mjs       # 112 ناجح، 0 فاشل (4 + A1–A4 + 5A + 5B + 5C)
```

## اختبارات Chrome Headless المنفذة

- **المعاينة المباشرة (19/19):** انظر `docs/PHASE5B_MANUAL_TEST.md` — سلوك `?preview=1`/`?preview=draft`، رسائل `ready`/`design-update`، الأحجام 375/768/1280، عدم قراءة published في المعاينة، الوضع الطبيعي.
- **تكامل الأدمن 5B (13/13):** split view، تحديث حي للون/القالب، حفظ draft فقط، النشر إلى published + auditLogs.
- **التدفق الكامل والأمان 5C (18/18):** سكربت Chrome بمزوّد Firestore وهمي (يستبدل Firebase SDK عبر CDP ويستخدم `localStorage` لمشاركة المستندات بين الصفحات والإطارات):
  - القيم الافتراضية من `legacy` ثم تغيير اللون فوراً ثم القالب `luxury` بالكامل.
  - حفظ مسودة إلى `branding/draft` فقط، ثم إعادة تحميل تُظهر المسودة في المحرر والمعاينة.
  - `r/index.html` العادي قبل النشر يبقى legacy ولا يقرأ draft؛ التعديل غير المحفوظ يظهر في المعاينة فقط دون كتابة.
  - «نشر» يكتب `published` (`createdAt/by/merge`) + `auditLogs` (`publish-design/before/after/userId/timestamp`) دون draft؛ ثم `r/index.html?tenant=rest-smoke` بدون preview يعرض المنشور الجديد.
  - تعديل غير محفوظ بعد النشر لا يغيّر `published` ولا الوضع الطبيعي.
  - مدير المطعم لا يفتح المحرر (`accessDenied` + رسالة القفل + لا قراءة/كتابة/معاينة)، ودخوله `/admin` مرفوض.
  - `publishDesign` يرفض `userId` المفقود/غير الصالح (`invalid-user-id`) والمدير/المالك المعطّل (`forbidden`) قبل أي قراءة/كتابة، ويسمح للمالك مع `userId` صحيح.

> ملاحظة تقنية للاختبار الآلي: `r/sw.js` (Service Worker) يعترض طلبات `gstatic.com` ويعيد توجيهها، لذا يعطّل سكربت 5C الـ Service Worker عبر CDP (`Network.setBypassServiceWorker`) حتى تصل طلبات Firebase داخل إطارات `r/index.html` إلى المزوّد الوهمي.

## قيود معروفة (5C)
- `firestore.rules` لم يُعدّل؛ النشر الفعلي وقراءة `branding/published` تحتاج نشر القواعد المقترحة في `docs/PLANNED_RULES.md` (أو Emulator). بدونها `permission-denied` متوقعة ومعالجة برسائل لطيفة.
- وضع المعاينة لا يقرأ `branding/draft` تلقائياً من Firestore؛ التصميم يصل حصراً عبر `postMessage` من الصفحة الأب.
- الحارس على العميل (5C) لا يمنع مستخدماً خبيثاً من تعديل طلبات الشبكة؛ الضامن النهائي هو قواعد Firestore المنشورة.
- مفاتيح `visibility` تُرسل ضمن المعاينة لكن `r/index.html` لا يملك تطبيقاً بصرياً لها بعد.
- زر «معاينة» في مكتبة القوالب (`/r/index.html?template=<id>`) لا يقرأ باراميتر `template`؛ خارج نطاق 5C.
