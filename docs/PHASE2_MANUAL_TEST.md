# قائمة اختبار يدوي — المرحلة 2 (ربط محرك القوالب مع `r/index.html`)

> هذه القائمة يقيس أن تعديل ربط المحرك بالقوالب **لم يتغيّر الشكل** في الوضع الافتراضي، وأن القوالب الثلاثة (`coffee-house`، `luxury`، `dessert`) تُستخدم عند تخصيص `templateId` عبر `branding/published`.

## المتطلبات
- تشغيل المشروع محليًا (Firebase Hosting أو واجهة شبكية تُعيد rewrite لـ `/r/**`).
- DevTools → Console لمراقبة الأخطاء.
- لكل مطاعم تجريبي، قم بتعريف `tenants/{slug}` في Firestore (مثلاً `t1`)، ثم ضع `branding/published` للمطاعم التجريبية.

## الخطوات

1. **افتح الرابط الأساسي** (مثل `/r/al-rawnaq` أو `/r/t1`) وسجّل لقطة شاشة للوضع الافتراضي (قالب `legacy`).
2. **افتح DevTools → Console** وتأكد من عدم وجود أي `console.error`/`console.warn` غير متوقع.
3. **تحقق من المتغيرات في `:root`** (في DevTools أو عبر `getComputedStyle(document.documentElement)`):
   - `--gold: #b38f4f`
   - `--dark-gold: #8c6d31`
   - `--bg: #f5f6fa`
   - `--font-family: 'Cairo', sans-serif` (أو `Cairo, sans-serif`)
   - لا توجد قيم inline جديدة على `document.documentElement.style` (لأن القيم مطابقة للافتراضي، فلا يُضبَّط أي شيء).
4. **اختبر حالة «مطاعم متوقف»**: أنشئ/عدّل مستند `tenants/{slug}` بحقل `active:false`، ثم أعد فتح الرابط → يجب أن تظهر الصفحة «المنيو غير متاح حالياً».
5. **اختبر «منيو فارغ»**: أنشئ مطاعم بدون أقسام/أصناف (أو أزل كل المستندات) → يجب أن تظهر رسالة «لا توجد أصناف».
6. **اختبر مطاعم بـ branding/published مخصص**: أنشئ `tenants/{slug}/branding/published` بحقل `theme: { primary: '#ff0000' }` (مع `saveBranding` أو من Firebase Console) → الصفحة تُطبَّق `--color-primary` و `--gold` بقيمة `#ff0000`، بينما بقية القيم تبقى مطابقة للافتراضي.
7. **اختبر أن branding/draft لا يُقرأ**: ضع قيمة مميزة في `tenants/{slug}/branding/draft` (مثل `theme.primary: '#00ff00'`) ولا في `published` → لا يوجد أي تأثير على الصفحة العامة (الوصف 6 يخص published فقط).
8. **اختبار القالب Coffee House**: ضع في `branding/published` `{ templateId: 'coffee-house' }` → تُستخدم قيم Coffee House (`--color-primary` = `#6F4E37`, `--radius-card` = `24`، و`--shadow` = `0 8px 24px rgba(111,78,55,0.12)`).
9. **اختبار تبديل القالب**: مع نفس المنتجات والأقسام، عيّن `templateId` إلى `luxury` ثم إلى `dessert` → نفس البيانات، شكل مختلف (قيم `--color-primary`/`--radius-card`/`--shadow` تتغير).
10. **اختبر templateId غير موجود**: ضع `templateId: 'غير-مووجد'` في branding/published مع `templateId: 'legacy'` كخيار → النتيجة: fallback إلى `legacy` + warning في Console (`template غير مسجل: nonexistent`).
11. **اختبر RTL**: افتح الصفحة على شاشة باتجاه RTL (متصفح بـ RTL) في القوالب الثلاثة → تظهر الأزرار والنصوص بشكل صحيح، ولا تجاوز الأفق.
12. **الوضع الداكن**: فعّل الوضع الداكن (زر القمر في الصفحة) مع كل القوالب → لا يُخفى أي نص أو زر؛ ومع قالب Luxury (الألوان الداكنة) تظهر القيم الصحيحة.

## ملاحظات
- القيم الافتراضية (قالب `legacy`) لا تُضبَّط inline style إطلاقاً، لذا الشكل مطابق تلقائياً.
- أي تعديل على القالب يظهر فقط عند اختلاف القيمة عن الافتراضي.

## اختبارات التخطيط (المرحلة 3)

> للتحقق أن القوالب تختلف في التخطيط وطريقة العرض لا في الألوان فقط. افتح DevTools → Elements وتأكد من classes على `<body>`.

13. **قالب `luxury` (تخطيط مختلف بالكامل)**: ضع في `branding/published` `{ templateId: 'luxury' }` ثم أعد فتح الصفحة. تحقق من:
    - `<body>` يحمل `template-luxury layout-header-compact layout-categories-vertical layout-products-list layout-card-image-side layout-cart-floating`.
    - الهيدر أقصر ورسمي (190px) مع خط سفلي ذهبي.
    - الأقسام تظهر كقائمة عمودية (أزرار بعرض كامل) بدل الشرائح الأفقية.
    - المنتجات تظهر كقائمة عمودية: كل منتج صف بعرض كامل، صورة جانبية (يمين في RTL) ونص بجانبها، بلا بطاقة ظاهرة بل خط فاصل سفلي.
    - عند إضافة منتج للسلة يظهر زر السلة العائم الدائري أسفل اليسار يعرض العدد (بدل الشريط الممتد).
    - فتح تفاصيل المنتج وإضافة للسلة والبحث تعمل جميعها كما هي.
14. **قالب `dessert` (شرائح + صور ممتدة)**: عيّن `templateId: 'dessert'` ثم أعد فتح الصفحة. تحقق من:
    - `<body>` يحمل `template-dessert layout-header-hero layout-categories-segmented layout-products-grid layout-card-image-full layout-cart-bottom-bar`.
    - الهيدر كبير (440px) بصورة خلفية بارزة وشعار أكبر.
    - الأقسام تظهر كشرائح أفقية منفصلة بإطار وردي وحشوة دائرية (المحدد ممتلئ باللون الأساسي).
    - بطاقات المنتجات: الصورة تملأ أعلى البطاقة بحواف منحنية من الأعلى، والنص أسفلها، مع حواف بطاقة مستديرة أكبر (28px).
    - شريط السلة السفلي الممتد ظاهر عند وجود عناصر.
15. **قالب `coffee-house` (شبكة + شريط سفلي)**: عيّن `templateId: 'coffee-house'`. تحقق من:
    - `<body>` يحمل `template-coffee-house layout-header-cover layout-categories-horizontal layout-products-grid layout-card-image-top layout-cart-bottom-bar`.
    - الهيدر غلافي دافئ (380px) مع تعتيم بني خفيف.
    - الأقسام أفقية والمنتجات بشبكة/عمود البطاقات المعتاد مع إطار بني خفيف.
    - شريط السلة السفلي الممتد يظهر عند إضافة منتج.
16. **العودة إلى `legacy`**: أزل `templateId` من `branding/published` (أو عيّنه `legacy`) ثم أعد فتح الصفحة. تحقق من:
    - `<body>` يحمل `template-legacy layout-header-cover layout-categories-horizontal layout-products-grid layout-card-image-top layout-cart-bottom-bar`.
    - لا يوجد CSS مخصص في `style#template-style` (فارغ).
    - الشكل مطابق تماماً للقطات الأصلية قبل المرحلة 3 (الهيدر 290px، البطاقات 22px، الشريط السفلي الممتد).
17. **RTL و 320px**: كرر الخطوات 13–16 على عرض 320px مع `dir="rtl"`. تأكد من:
    - لا يوجد تمرير أفقي (`document.documentElement.scrollWidth <= 320`).
    - الصور الجانبية في `luxury` تظهر يمين النص ولا تنضغط، والنص يلتف داخل المساحة المتاحة.
    - الأزرار قابلة للنقر ولا تخرج عن الشاشة.
18. **الوضع الداكن**: فعّل الوضع الداكن مع القوالب الثلاثة و`legacy` → النصوص والأزرار والمحدد (segmented) تبقى مقروءة، ولا يختفي زر السلة العائم في `luxury`.
19. **قالب `templateId` غير موجود**: عيّن `templateId: 'غير-موجود'` → fallback إلى `legacy` مع warning في Console، وتعود classes `<body>` إلى `template-legacy` مع القيم الافتراضية.
