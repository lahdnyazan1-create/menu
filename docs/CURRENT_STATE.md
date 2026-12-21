# Lamsa Menu — نقطة البداية الحالية (CURRENT_STATE)

> **نوع المستند:** توثيق مرجعي للكود كما هو الآن، دون أي تعديل على السلوك أو الملفات البرمجية.
> **تاريخ التوثيق:** 2026-12-21
> **الملفات المفحوصة:** `r/index.html`، `admin/index.html`، `manager/index.html`، `js/tenant-editor.js`، `js/ui-utils.js`، `js/firebase-config.js`، `firestore.rules`، `storage.rules`، `firebase.json`.
> **ملاحظة:** تم في نفس الجلسة حذف الملفات غير المستخدمة `project_context.txt` و`dj.py` و`run-tests.mjs` (بالإضافة إلى التنظيف السابق)، ولم يُعدَّل أي كود تطبيق.

---

## 0) خريطة سريعة للملفات ومسؤولياتها

| الملف | الدور الفعلي |
|---|---|
| `r/index.html` | صفحة المنيو العامة لكل المطاعم. تستقبل `slug` من المسار، تقرأ بطاقة المطعم ثم تستمع حياً للأقسام والأصناف، وتعرض السلة والطلب عبر واتساب، مع وضع ليلي وPWA. |
| `admin/index.html` | لوحة المطور/المالك: إدارة المطاعم، الحسابات، استيراد JSON، ترحيل البيانات القديمة، وإحصائيات Dashboard. |
| `manager/index.html` | لوحة مدير المطعم: تسجيل الدخول بصلاحية `manager`/`owner` مسندة لمطعم (`users/{uid}.tenantId`)، تعديل بيانات مطعمه ومنيوه، تغيير كلمة مروره. |
| `setup/index.html` | إنشاء حساب المالك الأول لمرة واحدة باستخدام مفتاح الإعداد، ثم قفل `config/bootstrap`. (غير مطلوب فحصه تفصيلياً لكنه يظهر في عقد البيانات.) |
| `js/firebase-config.js` | تصدير `firebaseConfig` (مشروع `lamsa-menu`). |
| `js/ui-utils.js` | أدوات مشتركة: `toast`, `copyText`, `renderQr`, `chunkArray`, `esc`, `fmtDate`, `SLUG_RE`, `isValidSlug`, `downloadProductsCsv`. |
| `js/tenant-editor.js` | عقد بيانات المطعم/القسم/الصنف، التحقق، الاستيراد/التصدير JSON، عمليات Firestore (`saveTenantToDb`, `saveMenuToDb`, `loadMenuFromDb`)، ومكوّنا المحرر المشتركان (`createTenantInfoEditor`, `createMenuEditor`) مع رفع الصور إلى Storage. |
| `firestore.rules` | قواعد أمان Firestore متعددة المستأجرين + صلاحيات المالك/المدير + إنشاء الطلبات العامة + قراءة/كتابة المجموعات القديمة. |
| `storage.rules` | قراءة عامة لصور المطاعم، وكتابة للمالك/مدير المطعم فقط بشرط `image/*` وحجم أقل من 6MB. |
| `firebase.json` | Hosting (public = الجذر، `cleanUrls`، rewrite لكل `/r/**` إلى `/r/index.html`) + ربط قواعد Firestore/Storage وملف الفهارس. |

---

## 1) كيف يُحدَّد المطعم (slug / tenantId) في `r/index.html`؟

### 1.1 مصدر الـ slug

في بداية سكربت `type="module"` (داخل `r/index.html`) تُستدعى الدالة `getSlug()`:

```js
function getSlug() {
    const parts = location.pathname.split('/').filter(Boolean);
    // /r/{slug} — مع استثناء /r/index.html الذي يُستخدم مع ?tenant={slug}
    if (parts[0] === 'r' && parts[1] && parts[1] !== 'index.html') return decodeURIComponent(parts[1]);
    const qp = new URLSearchParams(location.search);
    return qp.get('r') || qp.get('slug') || qp.get('tenant');
}
```

- **المسار الأساسي:** `/r/{slug}` → يُؤخذ الجزء الثاني بعد `r/` بعد `decodeURIComponent`.
- **بديل عبر Query String:** إذا لم يكن المسار بصيغة `/r/{slug}` (مثلاً `/?r=slug` أو `/?slug=slug` أو `/r/index.html?tenant=slug`) يُقرأ `r` ثم `slug` ثم `tenant` من `location.search`.
- **وضع المعاينة (5B):** إضافة `?preview=1` أو `?preview=draft` تتخطى قراءة `branding/published` وتستقبل التصميم من الصفحة الأب عبر `postMessage`؛ التفاصيل في القسم 11.
- إذا لم يوجد slug إطلاقاً → `showState('🔗', 'رابط غير صالح', ...)` ولا يبدأ أي اتصال بـ Firestore.
- `firebase.json` يملك rewrite: `source: "/r/**"` → `destination: "/r/index.html"`، لذلك كل روابط `/r/اسم-المطعم` تُخدم بنفس الصفحة.
- `r/manifest.json` يحمل `start_url: "/r/"` وscope `/r/`، لكن `applyTenantManifest()` يستبدل رابط الـ manifest ديناميكياً بـ blob يحتوي:
  - `start_url: /r/${encodeURIComponent(slug)}`
  - `name/short_name/description` من بيانات المطعم
  - `theme_color: #1e272e`, `background_color: #fcfcfc`, `scope: /r/`, `display: standalone`, `orientation: portrait`, `lang: ar`, `dir: rtl`.
- **العلاقة مع `tenantId`:** الـ `slug` هو نفسه **معرّف مستند المطعم** `tenants/{slug}`. لا يوجد حقل `tenantId` منفصل في صفحة `r/index.html`. في `users/{uid}` يُخزَّن نفس الـ slug تحت الاسم `tenantId`؛ وفي لوحة المدير يُستخدم `tenantId` كـ `tenantSlug` لمحرري البيانات والمنيو.

### 1.2 تدفق الإقلاع في `r/index.html`

1. إن لم يوجد `slug` → حالة «رابط غير صالح».
2. `boot()` ينفّذ `getDoc(doc(db, "tenants", slug))`:
   - المستند غير موجود → حالة «المطعم غير موجود» برسالة تحتوي الـ slug.
   - `tenant.active === false` → حالة «القائمة غير متاحة حالياً» (انظر ملاحظة القواعد في 2.4).
   - غير ذلك: `tenant = { slug, ...snap.data() }`.
3. يُحدَّث `document.title = "${tenant.name} - قائمة الطعام"`، ويُستدعى `applyTenantManifest()`.
4. تُحدَّد الصور:
   - `logoUrl = safeHttpUrl(tenant.logo) || defaultLogoSVG`
   - `loadingIconUrl = safeHttpUrl(tenant.loadingIcon) || logoUrl`
   - `#splashLogo` و`#splashLogoFill` = `loadingIconUrl`، و`#headerLogo` و`#infoLogo` = `logoUrl`.
   - `tenant.headerImage` إن كان رابط http(s) صالحاً يوضع كـ `background-image` على `#headerBg` (وإلا تبقى صورة Unsplash الافتراضية من CSS).
5. تعبئة نصوص السبلاش/الهيدر/المعلومات، وبناء مودال المعلومات (`buildInfoModal()`).
6. إظهار `#menuApp`، رسم هياكل التحميل (`renderSkeletons()`)، تحميل السلة من التخزين المحلي (`loadCart()`)، وتحديث واجهة السلة (`updateCartUI()`).
7. بدء مستمعي `onSnapshot` للأقسام والمنتجات (التفاصيل في القسم 2).

### 1.3 الروابط والوظائف العامة (Globals) في الصفحة

- التنقل بين الأقسام: `window.scrollToCategory(catId)` مع `headerOffset = 70`.
- Scroll Spy عبر `IntersectionObserver` على `.category-section` (rootMargin `-20% 0px -60% 0px`) مع تجاهل التمرير اليدوي لمدة 600ms.
- المنتج/السلة/المودالات: `openProduct(id)`, `selectSize(size)`, `updateQty(v)`, `calculateLivePrice()`, `addToCart()`, `updateCartUI()`, `openCart()`, `removeFromCart(i)`, `closeModals()`, `closeModalOutside(event)`, `openInfoModal()`, `checkout()`.
- الوضع الليلي: `window.toggleTheme()`، يُخزَّن في `localStorage` تحت `lamsa-theme` ويطبق `data-theme` على `<html>`.
- السبلاش: `window.__startSplashFill()` و`window.__hideSplash()` تُستدعيان من `finishSplash()`.

---

## 2) قراءة بيانات المطعم والأقسام والمنتجات من Firestore

### 2.1 أسماء المجموعات والمستندات الفعلية

| المسار في Firestore | نوع المستند | الحقول الفعلية المتوقعة/المستخدمة | من يقرأ/يكتب |
|---|---|---|---|
| `tenants/{slug}` | بطاقة المطعم | `name`, `tagline`, `logo`, `headerImage`, `loadingIcon`, `currency`, `whatsapp`, `phone`, `address`, `mapsUrl`, `instagram`, `facebook`, `tiktok`, `telegram`, `snapchat`, `active`, `createdAt` (وثيقة المنشأ) | `r/index.html` يقرأ مرة واحدة؛ `admin`/`manager` يقرآن عبر المحررين والتقارير. الكتابة عبر `setDoc(..., {merge:true})`. |
| `tenants/{slug}/categories/{id}` | قسم منيو | `name`, `badge` (قيمة أو `null`), `order` (رقم), `createdAt` | قراءة حية في `r`؛ CRUD في `tenant-editor.js` و`saveMenuToDb`. |
| `tenants/{slug}/products/{id}` | صنف منيو | `name`, `cat` (= id مستند القسم), `img`, `desc`, `hasSizes`, `hasExtras`, `prices`, `extraData`, `extras`, `badge`, `order`, `createdAt` | قراءة حية في `r`؛ CRUD في `tenant-editor.js` و`saveMenuToDb`. |
| `tenants/{slug}/orders/{id}` | طلب عميل | `customerName`, `location`, `orderType`, `items[{name, qty, total}]`, `total`, `status`, `source`, `createdAt` | إنشاء عام من `r/index.html` (`addDoc`)؛ قراءة/تحديث الحالة للمالك/المدير؛ حذف للمالك فقط. |
| `users/{uid}` | حساب/دور | `role` (`owner` أو `manager`), `tenantId` (slug أو `null`), `name`, `email`, `active`, `createdAt`, وعند الإعداد الأول فقط `setupKey` | إنشاء أول مالك عبر `/setup`؛ باقي الحسابات من `/admin`؛ التحقق في `admin`/`manager` عبر `getDoc(doc(db,"users",user.uid))`. |
| `config/bootstrap` | علامة الإعداد الأول | `uid`, `setupKey`, `createdAt` | قراءة عامة؛ إنشاء مرة واحدة فقط عند عدم وجوده وبالمفتاح؛ لا تعديل/حذف. |
| `categories/{catId}` (قديم) | مجموعة الموقع القديم | حقول قديمة (`name`, `products`...) | قراءة للمالك فقط، كتابة ممنوعة (`allow write: if false`)؛ تُقرأ في تبويب الترحيل. |
| `products/{prodId}` (قديم) | مجموعة الموقع القديم | حقول قديمة (`name`, `cat`, `prices`, ...) | قراءة للمالك فقط، كتابة ممنوعة؛ تُقرأ في تبويب الترحيل. |
| Storage: `tenants/{tenantId}/{allPaths=**}` | ملفات الصور | مسار الرفع الفعلي من المحرر: `tenants/{slug}/products/{timestamp}-{rand}.{ext}` | قراءة عامة؛ كتابة `owner` أو `manager` لنفس `tenantId`، `contentType` من نوع `image/*`، والحجم `< 6MB`. |

> ملاحظة: `tenants/{slug}` و`categories` و`products` في `r/index.html` هي البنية الفعلية. لا توجد مجموعة عليا باسم `tenants/{slug}/menu` أو ما شابه.

### 2.2 قراءة بطاقة المطعم

- في `r/index.html`: قراءة **مرة واحدة** بـ `getDoc(doc(db, "tenants", slug))` (ليست `onSnapshot`). أي تغيير في اسم المطعم/شعاره/عملته/تفعيله لا يظهر على صفحة مفتوحة إلا بعد إعادة تحميل (ولهذا زر «تحديث المعاينة» في `/admin` يعيد تحميل الـ iframe مع `?_=timestamp`).
- قواعد Firestore تسمح بقراءة مستند `tenants/{slug}` إذا: المستند غير موجود (لكي تظهر رسالة «غير موجود» بدلاً من خطأ صلاحيات)، أو `active == true`، أو كان القارئ مالكاً/مديراً لهذا المطعم.

### 2.3 قراءة الأقسام والمنتجات (حيّة)

```js
onSnapshot(collection(db, "tenants", slug, "categories"), ...)
onSnapshot(collection(db, "tenants", slug, "products"), ...)
```

- كل لقطة جديدة **تستبدل** المصفوفتين المحليتين `categories` و`products` بالكامل:
  - `categories = snap.docs.map(d => ({ id: d.id, ...d.data() }))`
  - `products = snap.docs.map(d => ({ id: d.id, ...d.data() }))`
- تُنتظر أول لقطة من المجموعتين (`catsReady` و`prodsReady`) ثم يُستدعى `paint()`.
- في `paint()`:
  - ترتيب `categories` و`products` تصاعدياً حسب `order` مع افتراضي `999999` عند غياب الحقل.
  - إذا كانت `categories` فارغة → رسالة «القائمة قيد التحضير حالياً» ثم إخفاء السبلاش.
  - بناء أزرار التبويبات من الأقسام (أول قسم يحصل على `active`).
  - استدعاء `renderFullMenu()` ثم `finishSplash()`.

### 2.4 تفصيل عرض المنيو والمنطق المرتبط

- **ربط الصنف بالقسم:** `products.filter(p => p.cat === cat.id)`.
  - القسم الذي لا يحتوي أصنافاً لا يُرسم له HTML (يُعاد `''`).
  - الأصناف التي تحتوي `cat` غير مطابق لأي قسم لا تظهر في المنيو.
- **حماية المعرّفات:** `safeId(id)` تقبل فقط `^[A-Za-z0-9_-]{1,80}$`؛ القسم/الصنف ذو معرّف غير صالح يُتجاهل عند الرسم. المعرّفات المولّدة من المحرر تبدأ بـ `cat-` و`prod-` وتطابق الشرط.
- **الأسعار:**
  - إذا `p.hasSizes` → السعر المعروض للبطاقة = `p.prices['M'] || p.prices['S'] || p.prices['L'] || 0` مع بادئة «يبدأ من».
  - إذا `!p.hasSizes` → `p.prices['عادي'] || 0`.
  - مفاتيح الأسعار الفعلية: `"عادي"` للسعر الموحد (بالحروف العربية) و`S`/`M`/`L` للأحجام. (ملف CSV يستخدم أيضاً `regular` كقراءة احتياطية فقط، لكن صفحة المنيو لا تستخدمه.)
- **الإضافات (Extras):**
  - `normalizeExtras(p)` تدعم:
    1. `p.extras` مصفوفة كائنات `{name, price}` (تُقصّ إلى 12 عنصراً وتُنظّف الاسم).
    2. وإلا إذا `p.hasExtras && p.extraData?.name` → عنصر واحد.
  - المحرر الحالي في `tenant-editor.js` يحفظ خياراً إضافياً واحداً عبر `extraData` فقط، بينما قارئ `r/index.html` والمستورد و`saveMenuToDb` يدعمون `extras` المصفوفة أيضاً.
- **الشارات (Badges):** الخريطة المسموحة في الصفحة: `new → جديد`, `featured → مميز`, `bestseller → الأكثر طلباً`, `offer → عرض`. الأقسام تدعم الأربعة، والمنتجات تُعرض بنفس الخريطة (المحرر يتيح للمنتج `new`/`featured`/`bestseller`، والمستورد يقبل الثلاثة فقط للمنتجات).
- **صور المنتجات:** `safeHttpUrl(p.img)` أو صورة SVG بديلة (`FALLBACK_IMG`)؛ `onerror` يعيد تعيين الصورة البديلة.
- **البحث في الصفحة:** سكربت مستقل يفلتر `.product-card` حسب نص `h3`، يخفي الأقسام غير المطابقة، ويعرض «لا توجد نتائج» عند الحاجة.
- **السلة والتخزين المحلي:**
  - المفتاح: `lamsa-cart-${slug}` (لا سلة إذا لا يوجد slug).
  - عنصر السلة: `{ name, qty, total }`؛ الاسم النهائي يضم `[حجم X]` والإضافات المختارة.
  - عند التحميل تُنظَّف العناصر (qty بين 1 و99، total رقم).
  - السعر الحي في مودال الصنف: `(prices[selectedSize] || prices['عادي'] || 0 + مجموع الإضافات) × الكمية`. عند فتح صنف بأحجام يُختار الحجم الافتراضي `M` إن كان سعره > 0، وإلا `S`، وإلا `L`، وتُخفى صناديق الأحجام التي سعرها 0.
- **إرسال الطلب (`checkout`):**
  - تحقق: الاسم والموقع/الطاولة مطلوبان، السلة غير فارغة، ورقم واتساب المطعم غير فارغ.
  - يحاول `addDoc(collection(db, "tenants", slug, "orders"), orderPayload)`؛ إذا فشل الحفظ يُسجّل تحذيراً فقط ثم يكمل فتح واتساب.
  - يبني نص الطلب ويفتح `https://wa.me/{digits}?text=...`، ثم يفرّغ السلة ويحفظها.
  - حقول الطلب مطابقة تماماً لشروط قاعدة `orders` في `firestore.rules` (بما فيها `status: 'new'` و`source: 'whatsapp'`).
- **ملاحظة مهمة حول حالة إيقاف المطعم:** الكود يحتوي فرع `if (tenant.active === false) showState(...)`. لكن قاعدة `get` الحالية على `tenants/{tenantId}` لا تسمح للزائر غير المسجل بقراءة مستند غير مفعّل (`resource.data.active == true` فقط)، لذا فإن أول `getDoc` لمطعم متوقف سيرمي `permission-denied` للزوار ويظهر مسار `catch` العام («تعذر الاتصال بقاعدة البيانات...») بدلاً من رسالة «القائمة غير متاحة مؤقتاً»، إلا إذا كان القارئ مسجلاً كمالك/مدير. هذا سلوك القواعد الحالية كما هي، وليس تعديلاً.

### 2.5 قواعد الأمان المرتبطة بالقراءة والكتابة (`firestore.rules`)

- `isOwner()`: وجود مستند `users/{uid}` و`role == 'owner'` و`active != false`.
- `isManagerOf(tenantId)`: وجود المستند و`role == 'manager'` و`active != false` و`tenantId` مطابق.
- `canManageTenant(tenantId) = isOwner() || isManagerOf(tenantId)`.
- `tenants/{tenantId}`:
  - `get`: مسموح إذا المستند غير موجود أو `active == true` أو `canManageTenant(tenantId)`.
  - `list`: للمالك أو للمستندات المفعّلة.
  - `create`, `delete`: للمالك فقط.
  - `update`: `canManageTenant(tenantId)` مع منع المدير من تغيير `active` أو `slug` عبر `affectedKeys().hasAny(['active','slug'])`.
- `categories/{catId}` و`products/{prodId}` تحت المطعم: قراءة عامة إذا المطعم `active == true`، أو `canManageTenant`؛ الكتابة `canManageTenant`.
- `orders/{orderId}`:
  - قراءة: `canManageTenant`.
  - إنشاء: المطعم `active == true` + المفاتيح محصورة في القائمة المذكورة + تحقق أنواع وحدود الأطوال/العدد/الإجمالي + `status == 'new'` و`source == 'whatsapp'`.
  - تحديث: `canManageTenant` مع تغيير `status` فقط.
  - حذف: المالك فقط.
- `users/{uid}`: قراءة للمالك أو المستخدم لنفسه؛ إنشاء للمالك أو للإعداد الأول بمفتاح `LAMSA-OWNER-SETUP-2026` بشرط عدم وجود `config/bootstrap`؛ تحديث للمالك مع منع تخفيض رتبة `owner`؛ حذف للمالك مع منع حذف حسابات `owner`.
- `config/bootstrap`: قراءة عامة، إنشاء مرة واحدة بالمفتاح وبشرط عدم الوجود، لا تحديث/حذف.
- `storage.rules`: `match /tenants/{tenantId}/{allPaths=**}` → قراءة عامة؛ كتابة `canManageTenant(tenantId)` + `size < 6MB` + `contentType` يبدأ بـ `image/`. تعتمد القواعد على `firestore.get(...users/$(auth.uid))`.

---

## 3) كيف يحفظ `js/tenant-editor.js` البيانات وما الدوال المشتركة بين اللوحتين؟

### 3.1 الدوال/الصادرات المشتركة (`js/tenant-editor.js` و`js/ui-utils.js`)

| التصدير | الملف | الوظيفة |
|---|---|---|
| `emptyTenant()` | `tenant-editor.js` | إرجاع كائن مطعم فارغ بالحقول الافتراضية (`slug`, `name`, `tagline` = "أهلاً وسهلاً بكم", `logo`, `headerImage`, `currency` = "₪", `whatsapp`, `phone`, `address`, `mapsUrl`, `instagram`, `facebook`, `tiktok`, `telegram`, `snapchat`, `loadingIcon`, `active:true`, `createdAt`). |
| `TENANT_FIELDS` | `tenant-editor.js` | تعريف حقول نموذج بيانات المطعم (بدون `slug` عند العرض في المحرر): `name`, `slug`, `tagline`, `logo`, `headerImage`, `currency` (خيارات ₪/$/€/JD/SAR/AED/TRY), `whatsapp`, `phone`, `address`, `mapsUrl`, `instagram`, `facebook`, `tiktok`, `telegram`, `snapchat`, `loadingIcon`. |
| `validateTenant(t, {requireSlug})` | `tenant-editor.js` | التحقق: الاسم مطلوب؛ slug (3–40 حروف إنجليزية صغيرة/أرقام/شرطة) حسب `requireSlug`؛ واتساب 8–15 رقماً بعد إزالة غير الأرقام؛ الحقول الرابطية (`logo`, `headerImage`, `mapsUrl`, وروابط السوشيال و`loadingIcon`) يجب أن تبدأ بـ `http(s)://` إن وُجدت. |
| `tenantToJson(tenant, categories, products)` | `tenant-editor.js` | تصدير كائن JSON يحتوي `slug`, `info` (الحقول القابلة للتصدير بما فيها `active`), `categories[{id,name,badge}]`, `products[{id,name,cat,img,desc,hasSizes,hasExtras,prices,extraData,extras,badge}]`. |
| `parseImportPayload(rawText)` | `tenant-editor.js` | تحليل JSON الاستيراد (يدعم `{info,categories,products}` أو البنية المسطحة/الصيغة القديمة)، توليد معرّفات `cat-*`/`prod-*` عند الحاجة، تحويل `price` إلى `{"عادي": ...}` أو `sizes` إلى `prices` مع `hasSizes`، دعم `title`/`description`/`image`/`extra`/`category`، إنشاء قسم تلقائي عند الإشارة لقسم غير موجود مع تسجيل `warnings`، وإرجاع `{tenant, categories, products, warnings}`. |
| `saveTenantToDb(db, tenant, {isNew})` | `tenant-editor.js` | يتحقق ثم يزيل `slug` من الحمولة (لأنه معرّف المستند) وينفّذ `setDoc(doc(db,"tenants",tenant.slug), payload, {merge:true})`. إذا `isNew` والمستند موجود يرمي خطأ «الرابط المختصر مستخدم مسبقاً». |
| `saveMenuToDb(db, slug, categories, products, {replace=true})` | `tenant-editor.js` | إذا `replace` يحذف كل مستندات `categories` و`products` الحالية للمطعم؛ ثم يبني عمليات `set` للأقسام (`name`, `badge`, `order`, `createdAt: new Date()`) والأصناف (`name`, `cat`, `img`, `desc`, `hasSizes`, `hasExtras`, `prices`, `extraData`, `extras`, `badge`, `order`, `createdAt: new Date()`). ينفّذها على دفعات `writeBatch` بحجم 400 عملية. |
| `loadMenuFromDb(db, slug)` | `tenant-editor.js` | `getDocs` لمجموعتي `categories` و`products`، يرجع `{categories, products}` مع `id = doc.id` وترتيب تصاعدي حسب `order` (افتراضي 999999). |
| `createTenantInfoEditor(container, options)` | `tenant-editor.js` | يبني نموذج بيانات المطعم داخل حاوية ويعيد `{refresh}`. الخيارات: `db`, `tenantSlug`, `canEditStatus`, `getPublicLink`, `onSaved`. |
| `createMenuEditor(container, options)` | `tenant-editor.js` | يبني محرر الأقسام والأصناف داخل حاوية ويعيد `{refresh, getState, setCurrency}`. الخيارات: `db`, `tenantSlug`, `tenantCurrency`, `onDirty`, `readonly`. |
| `toast`, `copyText`, `renderQr`, `chunkArray`, `esc`, `fmtDate`, `isValidSlug`, `SLUG_RE`, `downloadProductsCsv` | `ui-utils.js` | أدوات مشتركة. `renderQr` يعتمد مكتبة `qrcode` المحمّلة عبر CDN في الصفحات (`window.qrcode`). |

### 3.2 استخدام الدوال في اللوحتين

| الدالة/المكوّن | `admin/index.html` | `manager/index.html` |
|---|---|---|
| `createTenantInfoEditor` | نعم، مع `canEditStatus: true` (يظهر مفتاح تفعيل/إيقاف المطعم) و`getPublicLink` و`onSaved` (إعادة تحميل القائمة والمعاينة). | نعم، مع `canEditStatus: false` (لا يظهر مفتاح التفعيل) و`getPublicLink`. |
| `createMenuEditor` | نعم، مع `tenantCurrency` و`onDirty` (تحديث القائمة والمعاينة). | نعم، مع `tenantCurrency: t.currency || '₪'`. |
| `loadMenuFromDb` | نعم (تصدير JSON من إدارة المطعم + تصدير CSV). | نعم (تصدير CSV). |
| `saveTenantToDb` / `saveMenuToDb` | نعم (إضافة مطعم جديد، تنفيذ الاستيراد، الترحيل). | لا تُستدعى مباشرة؛ الحفظ عبر المحررين. |
| `sendOobCode` (بريد إعادة تعيين كلمة المرور) | نعم (في صفحة «نسيت كلمة المرور» وفي إدارة الحسابات) باستخدام `firebaseConfig.apiKey`. | لا (مدير المطعم يغيّر كلمة مروره بنفسه عبر `reauthenticateWithCredential` + `updatePassword`). |
| إنشاء حسابات | نعم عبر تطبيق Firebase مؤقت (`deleteApp`/`initializeApp` باسم مؤقت) ثم `createUserWithEmailAndPassword` ثم `setDoc(users/{uid})`. | لا يوجد إنشاء حساب إطلاقاً. |

**تفاصيل `createTenantInfoEditor`:**
- يفلتر `TENANT_FIELDS` لاستبعاد `slug`، ويبني `<input>`/`<select>` لكل حقل.
- يقرأ `tenants/{tenantSlug}` عبر `getDoc` عند التحميل، ويعرض رابطاً عاماً من `getPublicLink(tenantSlug)` إن مُرر وإلا `/r/{tenantSlug}`، مع زر نسخ.
- عند الحفظ (`lc-btn-save`): يجمع قيم الحقول، يزيل كل غير الأرقام من `whatsapp`/`phone`، يضع `payload.slug = tenantSlug` للتحقق مع `validateTenant(..., {requireSlug:false})`، إن `canEditStatus` يضيف `active` من المفتاح، ثم يحذف `slug` من الحمولة وينفّذ `setDoc(doc(db,"tenants",tenantSlug), payload, {merge:true})` ويستدعي `onSaved?.(payload)`.
- مهم: الحقول المُرسلة هي فقط المفاتيح الموجودة في `TENANT_FIELDS` (بعد استبعاد `slug`) + `active` عند المالك. أي حقل جديد في مستند المطعم لن يُحفظ من هذا المحرر إلا إذا أُضيف إلى `TENANT_FIELDS` (أو أُرسل من مسار آخر).

**تفاصيل `createMenuEditor`:**
- التحميل الأولي عبر `loadMenuFromDb`، وتخزين الحالة محلياً في `state.categories` و`state.products`.
- **الأقسام:**
  - إضافة: `setDoc` بمعرّف مولّد `cat-{base36 timestamp}-{rand}` مع `{name, badge, order: state.categories.length, createdAt: new Date()}`.
  - تعديل الاسم/الشارة: `updateDoc` على `{name, badge}`.
  - ترتيب: أزرار أعلى/أسفل وسحب وإفلات؛ كل عملية ترتيب تنفّذ `writeBatch` بتحديث `{order: k}` لكل الأقسام.
  - حذف: ممنوع إذا كان القسم يحتوي أصنافاً مرتبطة (`p.cat === id`)؛ وإلا `deleteDoc` للقسم.
- **الأصناف:**
  - إضافة: `setDoc` بمعرّف `prod-{base36 timestamp}-{rand}` مع `{name, cat, img, desc, hasSizes, hasExtras, prices, extraData, badge, order: state.products.length, createdAt: new Date()}`.
  - تعديل: `updateDoc` بنفس الحمولة بدون `order`/`createdAt` (عبر `state.editingProdId`).
  - حذف: `deleteDoc` مباشرة.
  - ترتيب: أزرار/سحب وإفلات عبر `writeBatch` لتحديث `order`.
  - تحديث سريع للصورة: `updateDoc(..., {img})` من حقل الرابط السريع.
  - **الأسعار:** عند `hasSizes` = true → `prices = {S: ..., M: ..., L: ...}`؛ وإلا → `prices = {"عادي": ...}`؛ يجب أن يكون أحد الأسعار > 0.
  - **الإضافات:** الواجهة الحالية تعرض حقلاً واحداً `me-extra-name`/`me-extra-price` وتحوّله إلى `extraData: {name, price}` مع `hasExtras`، رغم وجود دوال غير مستخدمة (`renderExtraRows`, `collectExtras`) لدعم مصفوفة. `r/index.html` يدعم `extras` أيضاً.
- **رفع صورة الصنف:**
  - زر الرفع يفتح `<input type="file" accept="image/*">`، الحد الأقصى في الواجهة 5MB.
  - `compressImageBeforeUpload` يضغط الصور الكبيرة (>300KB) عبر Canvas إلى أقصى بُعد 1600px وJPEG بجودة 0.82 (مع إبقاء الصور الصغيرة كما هي).
  - يستورد Firebase Storage ديناميكياً من `https://www.gstatic.com/firebasejs/10.0.0/firebase-storage.js`، ويستخدم `getStorage(getApp())` ثم `uploadBytesResumable` للمسار `tenants/{tenantSlug}/products/{timestamp}-{rand}.{ext}`، ثم `getDownloadURL`.
  - الرابط الناتج يوضع في حقل `img` فقط، ولا يُحفظ في Firestore إلا عند الضغط على «حفظ ونشر الصنف»/«حفظ التعديل».
- **مسودة تلقائية:** حفظ مسودة نموذج الصنف غير المحفوظ في `localStorage` تحت `lamsa-draft-prod-{tenantSlug}` (استعادة بعد 400ms عند التحميل، ومسحها عند الحفظ).
- **تنسيقات مشتركة:** `tenant-editor.js` يحقن `<style id="lamsa-shared-css">` مرة واحدة في `<head>` عند الاستيراد، وتعمل التنسيقات في اللوحتين (`.lamsa-component`, `.menu-editor`, `.tenant-info-editor`, ...).

### 3.3 تدفقات الحفظ في اللوحات (ملخص)

- **`/admin` إنشاء مطعم:** نموذج ثابت الحقول (`tName`, `tSlug`, ...) → `emptyTenant()` → تعبئة الحقول → `validateTenant` → فحص عدم تكرار `slug` محلياً → `saveTenantToDb(db, t, {isNew:true})`.
- **`/admin` استيراد JSON:** `parseImportPayload` → `validateTenant` + التأكد من وجود أقسام → فحص وجود `tenants/{slug}` → عند التنفيذ `saveTenantToDb` ثم `saveMenuToDb(..., {replace: exists})` (يتطلب موافقة صريحة عند الاستبدال).
- **`/admin` ترحيل القديم:** قراءة `categories` و`products` القديمة (بدون حذفها) → بناء أقسام/أصناف جديدة بمعرّفات `legacy-cat-*` → `saveTenantToDb` + `saveMenuToDb(..., {replace: exists})`.
- **`/admin` حذف مطعم:** فصل حسابات `manager` المرتبطة (`tenantId: null, active: false`) ثم `writeBatch` يحذف مستندات الأقسام والمنتجات ومستند المطعم. لا يحذف ملفات Storage ولا مستندات الطلبات (`orders`).
- **`/manager` تعديل بيانات/منيو:** عبر `createTenantInfoEditor` (بدون `active`) و`createMenuEditor`؛ الكتابة المباشرة داخل `tenant-editor.js` بـ `setDoc`/`updateDoc`/`deleteDoc`/`writeBatch`.
- **`/manager` كلمة المرور:** `reauthenticateWithCredential` ثم `updatePassword` (يتطلب كلمة المرور الحالية، الجديدة 8+ أحرف ومتطابقة).
- **`/manager` الصلاحيات:** يقبل الكود `role === 'manager'` أو `role === 'owner'` مع `active !== false`، ثم يشترط `u.tenantId` موجوداً ومستند المطعم موجوداً؛ خلاف ذلك يعرض رسالة «لا يوجد مطعم مسند».

---

## 4) جميع متغيرات التصميم الثابتة والقواعد الثابتة في `r/index.html`

### 4.1 متغيرات CSS في `:root`

| المتغير | القيمة (الوضع الفاتح) | الاستخدام الأساسي |
|---|---|---|
| `--main-white` | `#ffffff` | (محفوظ/مستخدم في الوضع الداكن) |
| `--bg-soft` | `#fcfcfc` | خلفية الصفحة والتبويبات والسبلاش overlay |
| `--gold` | `#b38f4f` | اللون الذهبي الأساسي: الأسعار، العناوين، التحديد، الأزرار |
| `--dark-gold` | `#8c6d31` | نص الشارات/الجمل الترحيبية |
| `--bg` | `#f5f6fa` | خلفية رمادية فاتحة (تُستبدل في الداكن) |
| `--white` | `#ffffff` | البطاقات والمودالات والتبويبات |
| `--dark` | `#1e272e` | النصوص الأساسية والأزرار الداكنة |
| `--shadow` | `0 10px 25px rgba(0,0,0,0.05)` | ظل بطاقات المنتجات والهياكل |

### 4.2 تجاوزات الوضع الداكن `html[data-theme="dark"]`

| المتغير | القيمة الداكنة |
|---|---|
| `--bg-soft` | `#0f1216` |
| `--white` | `#1c2128` |
| `--main-white` | `#1c2128` |
| `--bg` | `#15181e` |
| `--dark` | `#e8eaed` |
| `--gold` | `#d4a961` |
| `--dark-gold` | `#d4a961` |
| `--shadow` | `0 10px 25px rgba(0,0,0,0.4)` |

ألوان داكنة إضافية مثبتة في قواعد `html[data-theme="dark"]`:
- `.header-overlay`: `linear-gradient(to bottom, rgba(15,18,22,.92) 0%, rgba(15,18,22,.55) 60%, var(--bg-soft) 100%)`
- `.cart-bar` / `.btn-main`: خلفية `#2a3038` ونص `#f0f2f5` (`.cart-count` نص `#1a1f26`).
- `.tab`: خلفية `#242930` ونص `#b5b8c4`؛ `.tab.active::before` خلفية `var(--gold)`؛ `.tab.active` نص `#1a1f26`.
- `.modal-content` / `.product-card` / `.search-input`: خلفية `#1c2128` (النص `#e8eaed` حيث ينطبق).
- `#splash`: خلفية `#0f1216`؛ `#splash h1`: `#f0f2f5`.
- `.nav-icon-btn`: `rgba(28,33,40,0.85)` ونص `#e8eaed`.
- `.header-bg`: `filter: blur(5px) brightness(0.45)`.
- `.category-title`: خلفية `var(--bg-soft)` ولون `#e8eaed`.
- حقول `.customer-form input/select`: خلفية `#242930`، نص `#e8eaed`، حدود `#333a44`.
- `.qty-control`: `#242930`؛ `.qty-btn`: `#2f3640` ونص `#e8eaed`؛ `.size-box`: حدود `#333a44`؛ `.extra-option`: خلفية `#242930` وحدود `#333a44`.
- `.splash-logo-wrap`: خلفية `#232830` وظل `0 6px 24px rgba(0,0,0,0.4)`.
- `.product-badge`: ظل `0 2px 8px rgba(0,0,0,0.4)`.
- `#installBtn`: ظل `0 10px 24px rgba(179,143,79,.25)`.

### 4.3 متغيرات تُكتب من JavaScript

- `--fly-x` و`--fly-y` على عنصر `.fly-item` أثناء أنيميشن الطيران إلى السلة (يُحسبان من `getBoundingClientRect`).

### 4.4 لوحة الألوان الثابتة داخل القواعد (غير متغيرات)

| المجال | القيم الثابتة |
|---|---|
| الشارات | `new`: `linear-gradient(135deg, #10b981, #008450)`؛ `featured`: `linear-gradient(135deg, #f59e0b, #d97706)`؛ `bestseller`: `linear-gradient(135deg, #ef4444, #b91c1c)`؛ `offer`: `linear-gradient(135deg, #8b5cf6, #6d28d9)` |
| الحالة/التفاعل | أخضر التحديد `#008450` (حدود `.size-box.selected` وخلفية `rgba(0,132,80,0.04)`، `accent-color`)، أحمر `#e74c3c` (زر حذف السلة inline، شارة عدم الاتصال)، أصفر/برتقالي `#e67e22` لزر الخرائط |
| أزرار التواصل | هاتف `#2980b9`، واتساب `#25D366`، خرائط `#e67e22` |
| السوشيال | فيسبوك `#1877F2`، انستغرام `linear-gradient(45deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%)`، تيك توك `#000000`، تيليجرام `#229ED9`، سناب `#FFFC00` مع نص أسود |
| نصوص/حدود/خلفيات محايدة | `#8a8e9b` (تبويبات وفوتر)، `#7f8c8d` (وصف/أسعار الأحجام)، `#555` (نصوص المعلومات)، `#b5b8c4` (أيقونات البحث والفوتر)، `#95a5a6`/`#d5d8de` (الحالة الفارغة)، `#e4e7eb` (حدود الحقول/البطاقات)، `#e0e0e0` (مقبض المودال)، `#fafafa` (خلفية الإضافات)، `#f5f6fa` (خلفية عداد الكمية)، `#f5f5f5` (خلفية صورة المنتج)، `#eee` (حد السوشيال)، `#fff`/`#ffffff` |
| الخلفيات الافتراضية | صورة الهيدر: `https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?q=80&w=1500` (مموهة `blur(5px)` + طبقة تدرج بيضاء)؛ شعار افتراضي SVG (`#1e272e` + `#b38f4f`)؛ صورة بديلة للمنتج SVG (`#f0ebe3`) |
| زر التثبيت | `linear-gradient(135deg, #b38f4f, #8c6d31)` |

### 4.5 الخطوط والأساسيات

- الخط: `Cairo` من Google Fonts بأوزان `400;600;700;900` (سطر `<link>` في `<head>`).
- الأيقونات: Font Awesome 6.4.0 من `cdnjs.cloudflare.com`.
- `* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }`
- `*:focus { outline: none; }` و`*:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }`
- `body`: خلفية `var(--bg-soft)`، خط Cairo، لون `var(--dark)`، `padding-bottom: 100px`، `overflow-x: hidden`، اتجاه الصفحة RTL عبر `<html dir="rtl" lang="ar">`.
- `html { scroll-behavior: smooth; }`
- meta: `theme-color: #1e272e`, `robots: noindex, nofollow`, PWA meta، manifest `/r/manifest.json`، favicon/أبل أيقونة `/r/icon.svg`.

### 4.6 القواعد الثابتة للمكوّنات (Layout & Components)

> القيم أدناه هي القيم الفعلية النهائية بعد تطبيق طبقات CSS المتعددة (`v1`, `v3`, `v4`, `v8`, `v8.1`, `v8.2`)؛ حيث توجد تجاوزات لاحقة فهي المذكورة.

| المكوّن / المحدد | القواعد الثابتة الفعلية |
|---|---|
| `#splash` | `position: fixed; inset: 0; width/height 100%; background: var(--white); z-index: 9999; display:flex; flex-direction:column; justify-content:center; align-items:center; transition: opacity .5s ease, visibility .5s;` مع `height: 100dvh` عند الدعم. |
| `.splash-logo-wrap` | `position:relative; width:130px; height:130px; margin-bottom:18px; border-radius:28px; overflow:hidden; background:#fafbfc; box-shadow:0 6px 24px rgba(179,143,79,0.14);` (تصبح `120px` تحت 768px، `110px` في media أقدم). |
| `.splash-logo-wrap::before` | حلقة نبض: `position:absolute; inset:-20px; border-radius:50%; border:2px solid rgba(179,143,79,0.25); animation: pulseRing 2s ease-out infinite; z-index:-1`. |
| `.splash-logo` / `.splash-logo-ghost` / `.splash-logo-fill` | `position:absolute; top/left 0; width/height 100%; object-fit:contain; transform: translateZ(0); backface-visibility:hidden;`؛ ghost: `filter: grayscale(1) opacity(0.18)`؛ fill: `opacity:0; transform: translate3d(0,100%,0); will-change: transform, opacity;` ثم مع `.splash-animate`: `animation: splashSlideUp 1.8s cubic-bezier(.45,0,.2,1) forwards`. `.splash-logo` القديم كان عليه `animation: logoIn .8s` لكن تعريف v8.1/8.2 اللاحق يعيد ضبط الخصائص (بدون إلغاء صريح للأنيميشن القديم). |
| `#splash h1` | `font-size:1.8rem; color:var(--dark); font-weight:900; margin:0; text-align:center; padding:0 20px;` (تحت 768px: `1.5rem`). |
| `#splash p` | `font-size:1rem; color:var(--gold); font-weight:600; margin:5px 0 0 0; text-align:center;`. |
| `header` | `position:relative; height:290px; width:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; overflow:hidden; padding-top:50px;`. |
| `.header-bg` | `position:absolute; inset:0; background-size:cover; background-position:center; filter:blur(5px); z-index:-2;` (صورة Unsplash افتراضية). |
| `.header-overlay` | `position:absolute; inset:0; background:linear-gradient(to bottom, rgba(255,255,255,.95) 0%, rgba(255,255,255,.5) 60%, var(--bg-soft) 100%); z-index:-1;`. |
| `.top-navbar` | `position:absolute; top:45px; left:0; right:0; padding:0 20px; display:flex; justify-content:space-between; align-items:center; z-index:10;`. |
| `.nav-icon-btn` | `width:42px; height:42px; background:rgba(255,255,255,.85); border:none; border-radius:14px; color:var(--dark); font-size:1.1rem; box-shadow:0 4px 15px rgba(0,0,0,.04); backdrop-filter: blur(10px);` (زرّا المعلومات والوضع الليلي). |
| `#headerLogo` (inline) | `width:80px; height:80px; object-fit:contain; border-radius:50%`. (قاعدة `.main-logo` بقيمة 110px/26px موجودة لكن غير مستخدمة). |
| `header p` (`#headerTagline`) | `background:rgba(179,143,79,.08); color:var(--dark-gold); padding:6px 20px; border-radius:50px; font-size:.85rem; font-weight:700; z-index:2; text-align:center; max-width:92%;`. |
| `.tabs` | `position:sticky; top:0; background:var(--bg-soft); z-index:100; padding:15px; display:flex; gap:10px; overflow-x:auto; scrollbar-width:none; box-shadow:0 4px 10px rgba(0,0,0,.03);` (شريط تمرير مخفي). |
| `.tab` | `padding:10px 22px; border-radius:16px; border:none; font-weight:700; font-size:.9rem; color:#8a8e9b; white-space:nowrap; position:relative; z-index:1; background:var(--white);`؛ `.tab.active` نص أبيض على `var(--dark)` مع ظل `0 6px 15px rgba(30,39,46,.15)`؛ `.tab::before` طبقة خلفية `var(--dark)` بحجم `scale(0)` تتحول إلى `scale(1)` عند `.active`. |
| `.container` (`#menu-grid`) | `padding:10px 15px; max-width:600px; margin:auto;`. |
| `.category-section` | `scroll-margin-top:80px; margin-bottom:25px;`. |
| `.category-title` | `position:sticky; top:62px; background:var(--bg-soft); padding:12px 5px 12px 0; z-index:40; font-size:1.2rem; font-weight:800; color:var(--dark); margin:20px 0 12px 5px; display:flex; align-items:center; gap:8px;`؛ `::before` شريط ذهبي `width:6px; height:20px; background:var(--gold); border-radius:4px;`. |
| `.product-card` | `background:var(--white); border-radius:22px; padding:12px; margin-bottom:15px; display:flex; flex-direction:row-reverse; align-items:center; box-shadow:var(--shadow); cursor:pointer;`؛ hover: `translateY(-3px)` وظل `0 16px 32px rgba(0,0,0,.09)`؛ active: `scale(.97)`. |
| `.product-img` | `width:85px; height:85px; border-radius:16px; object-fit:cover; background:#f5f5f5; opacity:0; transition:opacity .6s ease;` وتصبح `.loaded` = `opacity:1`. |
| `.product-info` | `flex:1; text-align:right; padding-left:15px; padding-right:5px;`؛ `h3`: `font-size:1rem; font-weight:700; color:var(--dark); line-height:1.4`؛ `.price-tag`: `color:var(--gold); font-weight:800; font-size:.95rem; display:block; margin-top:6px`. |
| `.product-badge` / `.cat-badge-inline` | `display:inline-block; padding:3px 9px; border-radius:50px; font-size:.62rem; font-weight:800; color:#fff; box-shadow:0 2px 6px rgba(0,0,0,.12)` مع تدرجات الألوان أعلاه. |
| `.modal` | `position:fixed; inset:0; width/height:100%; background:rgba(0,0,0,.4); z-index:2000; display:none; align-items:flex-end; backdrop-filter: blur(4px);` (2px تحت 768px). |
| `.modal-content` | `background:var(--white); width:100%; border-radius:30px 30px 0 0; padding:30px 20px 20px; max-height:85vh; overflow-y:auto; box-shadow:0 -10px 30px rgba(0,0,0,.15); position:relative; transform:translateY(100%); transition: transform .5s cubic-bezier(.34,1.4,.4,1);` ثم `.modal.open .modal-content { transform: translateY(0); }` (تحت 768px: `.35s cubic-bezier(.32,.72,0,1)`). |
| `.sheet-handle` | `width:36px; height:5px; background:#e0e0e0; border-radius:10px; position:absolute; top:12px; left:50%; transform:translateX(-50%);`. |
| `.size-selector` / `.size-box` | حاوية `display:flex; gap:12px; margin:15px 0`؛ الصندوق `flex:1; border:2px solid #e4e7eb; border-radius:16px; padding:12px; text-align:center;`؛ `.selected`: حدود `#008450` وخلفية `rgba(0,132,80,.04)`؛ `.size-title`: `font-weight:900; font-size:1.1rem; color:var(--dark)`؛ `.size-price`: `.85rem; color:#7f8c8d; font-weight:700`. |
| `.extra-option` | `display:flex; align-items:center; justify-content:space-between; background:#fafafa; padding:14px; border-radius:16px; margin:10px 0; border:1px solid #e4e7eb;`؛ checkbox `20px` و`accent-color:#008450`. |
| `.qty-control` / `.qty-btn` | `display:flex; align-items:center; gap:18px; background:#f5f6fa; padding:6px 16px; border-radius:50px; width:fit-content; margin-top:10px`؛ الزر `34px × 34px; border-radius:50%; background:var(--white); font-size:1.2rem; box-shadow:0 2px 4px rgba(0,0,0,.05)`. |
| `.customer-form input/select` | `width:100%; padding:14px; margin-bottom:12px; border-radius:14px; border:1px solid #e4e7eb; font-family:inherit; font-size:.95rem;`. |
| `.btn-main` | `background:var(--dark); color:white; width:100%; padding:16px; border:none; border-radius:18px; font-weight:700; font-size:1rem; margin-top:10px;` (زر الإضافة/الإرسال/الإغلاق). |
| `.info-section` | `margin-bottom:20px; text-align:right;`؛ `h4` ذهبي `1rem/700`؛ `p` `.95rem/600` لون `#555`. |
| `.info-buttons-grid` / `.info-btn` | شبكة عمودين `gap:10px`؛ الزر `padding:12px; border-radius:14px; font-weight:700; font-size:.9rem; color:white;` مع ألوان الهاتف/واتساب/الخرائط؛ `.info-btn-maps` يمتد `grid-column: 1 / -1`. |
| `.social-row` / `.social-icon-btn` | `display:flex; justify-content:center; gap:15px; margin-top:15px; padding-top:10px; border-top:1px solid #eee`؛ الأيقونة `45px × 45px; border-radius:50%; color:white; font-size:1.3rem;`. |
| `.cart-bar` | `position:fixed; bottom:20px; left:15px; right:15px; background:var(--dark); color:white; padding:16px 20px; border-radius:20px; display:none; justify-content:space-between; align-items:center; z-index:500; cursor:pointer; box-shadow:0 10px 25px rgba(0,0,0,.2);` مع `.showing` أنيميشن `cartSlideUp .55s`؛ `.cart-count` خلفية `var(--gold)` وحشو `2px 10px` وحواف `10px`. |
| `.developer-footer` | `text-align:center; padding:20px; margin-top:30px; color:#b5b8c4; font-size:.75rem`؛ الروابط `#8a8e9b; font-weight:800`. |
| `.state-wrap` / `.state-box` | الحالة تملأ الشاشة (`min-height:100vh`, `100dvh` عند الدعم) وتوسّط الصندوق؛ الصندوق `background:#fff; border-radius:26px; padding:40px 30px; max-width:420px; width:100%; box-shadow:0 15px 40px rgba(0,0,0,.07)`؛ `.logo-fallback` مربع `90px` بحواف `24px` خلفية `var(--dark)` ونص `var(--gold)`. **ملاحظة:** خلفية `.state-box` بيضاء ثابتة ولا تتغير في الوضع الداكن. |
| `.search-wrap` / `.search-input` | الحاوية `position:relative; padding:0 15px 10px; max-width:600px; margin:0 auto`؛ الحقل `width:100%; padding:13px 44px; border-radius:16px; border:2px solid transparent; background:var(--white); font-size:.9rem; font-weight:600; color:var(--dark); box-shadow:0 4px 12px rgba(0,0,0,.04)`؛ التركيز: حدود `var(--gold)` وظل `0 6px 20px rgba(179,143,79,.15)`؛ الأيقونات `top:20px` يمين/يسار. |
| السكيليتون | `.skeleton-card` بنفس أبعاد بطاقة المنتج (حواف 22px، `row-reverse`، ظل `var(--shadow)`)؛ `.skeleton-img` `85px` حواف 16px؛ `.skeleton-line` ارتفاع 12px؛ `.tab-skeleton` `80px × 38px` حواف 16px؛ التدرج `linear-gradient(90deg,#f0f0f0 25%,#e8e8e8 50%,#f0f0f0 75%)` مع `shimmer 1.5s infinite`. |
| `.fly-item` | `position:fixed; width/height:60px; border-radius:16px; object-fit:cover; z-index:9999; pointer-events:none; animation: flyToCart .9s cubic-bezier(.4,0,.2,1) forwards; will-change: transform, opacity`. |
| `#installBtn` | `position:fixed; top:100px; left:20px; padding:11px 18px; border-radius:14px; font-size:.82rem; font-weight:800; color:#fff; background:linear-gradient(135deg,#b38f4f,#8c6d31); z-index:400; display:none;` ويظهر بـ `.show` كـ `inline-flex`؛ تحت 480px: `top:100px; left:15px; font-size:.76rem; padding:10px 14px`. |
| `.offline-badge` | `position:fixed; bottom:90px; left:50%; transform:translateX(-50%); background:#e74c3c; color:#fff; padding:8px 16px; border-radius:50px; font-size:.78rem; font-weight:700; z-index:300; display:none` وتظهر بـ `.show`. |
| `.empty-state` | `text-align:center; padding:60px 20px; color:#95a5a6;` والأيقونة `3.5rem` بلون `#d5d8de`. |
| `.search-clear` | `position:absolute; left:24px; top:20px; transform:translateY(-50%); color:#b5b8c4; display:none` وتظهر `.show`. |

### 4.7 ترتيب الطبقات (z-index)

`#splash` ‎9999‎ → `.fly-item` ‎9999‎ → `.modal` ‎2000‎ → `.cart-bar` ‎500‎ → `#installBtn` ‎400‎ → `.offline-badge` ‎300‎ → `.tabs` ‎100‎ → `.category-title` ‎40‎ → `.top-navbar` ‎10‎ → `.tab` ‎1‎.

### 4.8 الحركات والـ keyframes

- `spin` (دوران سبينر), `shimmer` (سكيليتون), `flyToCart`, `cartBounce`, `cartSlideUp`, `logoIn`, `progress`, `logoFillMask` (+webkit), `logoFadeFallback`, `pulseRing`, `splashSlideUp` (+webkit), `installInV4`.
- `@media (prefers-reduced-motion: reduce)`: تقليل كل الأنيميشن/الترانزيشن إلى `.01ms`، وإيقاف نبض السبلاش وحركاته وإظهار الشعار فوراً.
- `@media (hover: none), (pointer: coarse)`: إلغاء تأثيرات hover على `.product-card` والاحتفاظ بـ active.
- استعلامات العرض: `@media (max-width: 768px)` (تعديلات السبلاش/المودال/الحواف)، `@media (max-width: 480px)` (زر التثبيت)، `@supports (height: 100dvh)` و`@supports not ((mask-size: 100% 100%) or (-webkit-mask-size: 100% 100%))`.
- قواعد CSS موجودة لكنها غير مرتبطة بعناصر حالية في الصفحة: `.main-logo`، `.splash-progress` (ومعها keyframe `progress`)، `.feature:hover`، وبعض قواعد `.btn` الموروثة من طبقات التصميم.

---

## 5) نقاط التعديل المشتركة التي يجب الحفاظ عليها عند إضافة نظام القوالب

> الهدف: إضافة طبقة قوالب/ثيمات لكل مطعم دون كسر صفحة المنيو أو المحررين أو القواعد. النقاط التالية هي العقد الفعلي بين الملفات.

### 5.1 عقد البيانات (Firestore)

1. **`tenants/{slug}` هوية المطعم:** `slug` = معرّف المستند = مفتاح الرابط `/r/{slug}` = `users/{uid}.tenantId` = مجلد Storage `tenants/{slug}/...`. لا تغيّر هذه العلاقة.
2. **إضافة حقول قالب للمطعم** (مثلاً `template` أو `theme` أو `templateConfig`) يتطلب تحديث:
   - `emptyTenant()` في `js/tenant-editor.js` (القيمة الافتراضية).
   - `TENANT_FIELDS` إذا أردت أن يعدّلها المالك/المدير من المحرر (تنتبه: هذا المحرر مشترك بين `/admin` و`/manager`؛ `canEditStatus` فقط يتحكم بمفتاح `active`).
   - `validateTenant()` إذا كان للقالب قيم مسموحة أو تحقق خاص.
   - `EXPORTABLE_KEYS` و`tenantToJson()` ليشملها التصدير.
   - `parseImportPayload()` لقراءة القالب من JSON الاستيراد (وإلا سيُفقد عند الاستيراد).
   - نموذج «إضافة مطعم» في `/admin` (حقول `t*` الثابتة ثم تعبئة `emptyTenant()` ثم `saveTenantToDb`) — يعتمد على `emptyTenant()` للقيمة الافتراضية إن لم يُضف حقل للنموذج.
   - تبويب الترحيل في `/admin` (`emptyTenant()` ثم حقول `mig*`) — القيمة الافتراضية للقالب ستُطبق تلقائياً إن وُضعت في `emptyTenant()`.
   - `firestore.rules`: قواعد `tenants/{tenantId}` تسمح للمدير بتحديث أي حقل في بطاقة المطعم ما عدا `active` و`slug` (`affectedKeys().hasAny(['active','slug'])`). إن أردت تقييد تغيير القالب للمالك فقط أو التحقق من قيمه، أضف شرطاً في `allow update`. لا تنسَ نشر القواعد (`firebase deploy --only firestore:rules`).
3. **`categories` و`products`:** أي حقول قالب/وسوم/تخطيط على مستوى القسم أو الصنف يجب أن تُمرَّر في:
   - `saveMenuToDb()` (قائمة الحقول المثبتة يدوياً).
   - `createMenuEditor` (جمع الحمولة عند الإضافة/التعديل، وعرض الحقول).
   - `tenantToJson()` و`parseImportPayload()` إن كانت تُصدَّر/تُستورد.
   - `r/index.html` (`renderFullMenu`, `openProduct`, `buildInfoModal`).
   - قواعد `firestore.rules` لا تقيّد حقول `categories`/`products` (سماح كامل لمن يملك `canManageTenant`).
4. **الطلبات:** إذا أضافت القوالب حقولاً للطلب أو غيّرت بنيته، يجب تحديث `checkout()` في `r/index.html` وقاعدة `orders` في `firestore.rules` معاً (قائمة `hasOnly` صارمة جداً).
5. **الصور:** مسار الرفع الفعلي `tenants/{slug}/products/{...}` وقواعد Storage تعتمد على `tenantId` في المسار ونوع `image/*` وحجم `< 6MB`. أي قالب يرفع صوراً في مسار آخر يحتاج قاعدة جديدة أو استخدام نفس المسار.

### 5.2 عقد القراءة والرسم في `r/index.html`

- **نقطة اختيار القالب:** أفضل مكان لاختيار القالب هو بعد نجاح `getDoc(tenants/{slug})` مباشرة وقبل إظهار `#menuApp`/`finishSplash()` (داخل `boot` قرب `applyTenantManifest()`)، مع تطبيق `data-template` على `<html>` أو `<body>` (أبقِ `data-theme` للوضع الليلي/الفاتح كما هو، ومفتاح `localStorage` الحالي `lamsa-theme`).
- **لا تغيّر المعرّفات (IDs) التي تعتمد عليها السكربتات:**
  `#splash`, `#splashLogo`, `#splashLogoFill`, `#splashName`, `#splashTagline`, `#headerBg`, `#headerLogo`, `#headerTagline`, `#themeToggle`, `#infoLogo`, `#infoName`, `#infoTagline`, `#addressSection`, `#addressText`, `#contactSection`, `#contactButtons`, `#socialSection`, `#socialRow`, `#menuApp`, `#stateBox`, `#dynamicTabs`, `#menu-grid`, `#menuSearch`, `#searchClear`, `#productModal`, `#mTitle`, `#mDesc`, `#modalSizeSection`, `#sizeBoxS/M/L`, `#sizePriceS/M/L`, `#modalExtraSection`, `#dynamicExtras`, `#mQty`, `#addBtn`, `#cartModal`, `#cartItemsList`, `#custName`, `#custLoc`, `#orderType`, `#infoModal`, `#cartBar`, `#cCount`, `#cTotal`.
- **لا تغيّر الدوال/السلوكيات العامة المستدعاة من HTML أو السكربتات:**
  `scrollToCategory`, `openProduct`, `selectSize`, `updateQty`, `calculateLivePrice`, `addToCart`, `updateCartUI`, `openCart`, `removeFromCart`, `closeModals`, `closeModalOutside`, `openInfoModal`, `checkout`, `toggleTheme`, `__startSplashFill`, `__hideSplash`.
- **عقد CSS:**
  - الثيم الحالي مبني على المتغيرات في `:root` و`html[data-theme="dark"]` (القسم 4.1–4.2)؛ أي قالب يجب أن يعيد تعريف هذه المتغيرات (أو يضيف `[data-template="..."]` بمحدد أعلى/أخص) مع تغطية الوضع الداكن، لأن JS/HTML يستخدمان `var(--gold)`, `var(--dark)`, `var(--white)`, `var(--bg-soft)`, `var(--shadow)` في أماكن inline عديدة.
  - انتبه للاعتماد المتبادل بين CSS وJS:
    - `scroll-margin-top` و`top: 62px` للعنوان اللاصق و`headerOffset = 70` في `scrollToCategory`.
    - ألوان/ظلال العناصر المولدة داخل JS (`product-badge`, `cat-badge-inline`, `size-box`, `extra-option`, `btn-main`, `cart-bar`, `splash`).
    - حالات العرض التي يضبطها JS مباشرة: `display:flex/none` على `.modal` و`.cart-bar` و`#menuApp` و`#stateBox` و`#splash`؛ `transform` على `.modal-content` عبر `.open`.
    - حالة الوضع الداكن تُطبَّق عبر `html[data-theme="dark"]` (يجب إبقاء هذه السمة).
  - أنيميشن السبلاش الحالي طبقات v8.1/v8.2 متداخلة؛ أي قالب يغيّر السبلاش يجب أن يحافظ على وجود `#splashLogo`, `#splashLogoFill`, `.splash-logo-wrap` وسلوك `__startSplashFill`/`__hideSplash` أو يعدّل السكربت المخصص للقالب.
- **PWA/الكاش:**
  - `r/sw.js` يخزن `CACHE_NAME = 'lamsa-menu-v3'` وقائمة `SHELL_URLS`: `/r/`, `/r/index.html`, `/r/icon.svg`, `/r/manifest.json`, `/js/firebase-config.js`, `/404.html`.
  - إذا أضاف القالب ملفات CSS/JS/صور جديدة أو عدّل `r/index.html`، يجب تحديث `SHELL_URLS` ورفع `CACHE_NAME` (مثلاً `v4`) وإلا سيبقى العملاء على نسخة الكاش القديمة.
  - `applyTenantManifest()` يبني manifest ديناميكياً بألوان ثابتة `theme_color:#1e272e`, `background_color:#fcfcfc` وأيقونة `/r/icon.svg`؛ إن كان للقالب ألوان/أيقونة خاصة، عدّل هذه الدالة مع الحفاظ على `start_url`/`scope`.
  - `firebase.json` يعيد توجيه `/r/**` إلى `/r/index.html` مع `cleanUrls: true`؛ لا تضف مسارات `/r/...` تتعارض مع الـ rewrite.

### 5.3 عقد المحرر المشترك واللوحات

- أي حقل جديد في نموذج المطعم يجب أن يكون في `TENANT_FIELDS` ليُعرض في **اللوحتين** (`/admin` مع `canEditStatus:true`، `/manager` مع `canEditStatus:false`) ويُحفظ عبر `createTenantInfoEditor`. إذا كان الحقل خاصاً بالمالك فقط، أضف خياراً (مثلاً `canEditTemplate`) على غرار `canEditStatus`.
- `createMenuEditor` يُستخدم في اللوحتين؛ أي تغيير في حمولة الصنف/القسم يجب أن ينعكس على `saveMenuToDb` و`tenantToJson` و`parseImportPayload` و`r/index.html`.
- الروابط النسبية للاستيراد في `/admin` و`/manager` تحمل `?v=2` (مثل `../js/tenant-editor.js?v=2`, `../js/ui-utils.js?v=2`, `../js/firebase-config.js?v=2`). عند تغيير ملفات `js/` يجب رفع رقم النسخة (أو تغييره) لكسر كاش المتصفح. أما `r/index.html` و`setup/index.html` فيستوردان `../js/firebase-config.js` بدون `?v`.
- `/manager` يعتمد على `users/{uid}.tenantId` لتحديد المطعم، و`/admin` يمرر `slug` مباشرة لمحرري المطعم. حافظ على نفس عقد الخيارات (`db`, `tenantSlug`, `tenantCurrency`, `canEditStatus`, `getPublicLink`, `onDirty`, `onSaved`, `onDirty`) لأي قالب محرر.
- حماية القواعد: المدير لا يستطيع تغيير `active` أو `slug` على مستند المطعم؛ لا تعتمد على الواجهة وحدها. المالك يستطيع كل شيء. المستندات غير المفعّلة لا تُقرأ علناً (انظر ملاحظة 2.4).

### 5.4 قائمة تحقق سريعة قبل/بعد إضافة نظام القوالب

- [ ] القالب الافتراضي يعمل لمطعم بدون حقل قالب (توافق رجعي).
- [ ] `r/index.html` يعرض القالب الصحيح بعد `getDoc(tenants/{slug})` وقبل إخفاء السبلاش.
- [ ] الوضع الليلي (`data-theme="dark"`) يعمل مع كل قالب.
- [ ] تعديل البيانات من `/admin` و`/manager` يظهر في `r` (مع إعادة تحميل/onSnapshot).
- [ ] `saveMenuToDb` / الاستيراد / الترحيل / التصدير ما زالت تحفظ كل الحقول الجديدة.
- [ ] `firestore.rules` و`storage.rules` منشورتان ومتوافقتان.
- [ ] `r/sw.js` و`CACHE_NAME` محدّثان إن أُضيفت ملفات.
- [ ] لا تغيير في مفاتيح `localStorage` (`lamsa-cart-{slug}`, `lamsa-theme`, `lamsa-draft-prod-{slug}`).

---

## 6) اختبارات يدوية سريعة للتأكد من أن المنيو الحالي يعمل

> يمكن تنفيذها على مطعم موجود مثل `/r/al-rawnaq` (أو مطعم تجريبي). افتح DevTools → Console وراقب الأخطاء.

### A. التوجيه والإقلاع
1. افتح `/r/al-rawnaq` → يظهر السبلاش ثم يختفي ويظهر الهيدر والتبويبات والمنيو.
2. افتح `/r/` أو `/r/اسم-غير-موجود` → تظهر حالة واضحة (رابط غير صالح/المطعم غير موجود) دون أخطاء غير معالجة.
3. جرّب `/?r=al-rawnaq` أو `/?slug=al-rawnaq` → يجب أن يفتح نفس المنيو (مسار الاستعلام البديل).
4. راقب `document.title` → يجب أن يصبح «اسم المطعم - قائمة الطعام».
5. تأكد من عدم وجود أخطاء `permission-denied` أو فشل استيراد وحدات في Console.

### B. بيانات المطعم والأقسام والمنتجات
6. طابق بيانات الهيدر/المودال مع مستند `tenants/{slug}`: الاسم، الجملة الترحيبية، الشعار، الغلاف، العملة، الهاتف، واتساب، الخرائط، العنوان، السوشيال.
7. أضف/عدّل/احذف قسماً أو صنفاً من `/admin` أو `/manager` (أو من Firebase Console) أثناء فتح صفحة المنيو → يجب أن تتحدث القائمة فوراً عبر `onSnapshot` دون تحديث الصفحة.
8. تحقق من ترتيب الأقسام والأصناف حسب حقل `order`.
9. احذف جميع أصناف قسم مؤقت → يجب ألا يظهر القسم في الصفحة. اجعل كل الأقسام فارغة → تظهر «القائمة قيد التحضير حالياً».
10. أضف صنفاً بمعرّف يحتوي رموزاً غير مسموحة (`safeId`) → يجب ألا يكسر الصفحة (يتجاهل العنصر).

### C. عرض المنتج والمودال والسلة
11. بطاقة صنف بسعر موحد: يظهر السعر الصحيح مع العملة؛ صنف بـ `hasSizes`: يظهر «يبدأ من» والسعر المختار (M ثم S ثم L).
12. افتح صنفاً بـ `hasSizes: true` → تظهر صناديق الأحجام ذات السعر > 0 فقط، والافتراضي M إن وُجد؛ بدّل الحجم وتأكد من تحديث السعر في زر «إضافة للطلب».
13. افتح صنفاً بـ `hasSizes: false` → لا يظهر قسم الأحجام.
14. صنف بـ `hasExtras: true` و`extraData` → تظهر الإضافة مع سعرها، وتفعيل/إلغاء الـ checkbox يغيّر السعر الإجمالي في الزر.
15. غيّر الكمية +/- وتأكد من تحديث الإجمالي؛ جرّب إضافة الصنف → يزيد عداد السلة وعرض الإجمالي، ويظهر شريط السلة إذا كان مخفياً.
16. افتح السلة → عدّل عناصر/احذف عنصراً → يتحدث العداد والإجمالي؛ أفرغ السلة → يختفي الشريط.
17. أعد تحميل الصفحة → تُستعاد السلة من `localStorage` تحت `lamsa-cart-{slug}` (وتأكد أن مطعماً آخر له مفتاحه المستقل).

### D. الطلب عبر واتساب والطلبات
18. اضغط «تأكيد وإرسال الطلب» دون اسم أو موقع → تظهر رسالة تنبيه ولا يُرسل شيء.
19. أدخل اسمك وموقعك/الطاولة واختر نوع الطلب ثم أرسل → يفتح واتساب برسالة منسقة تحتوي اسم المطعم والزبون والعناصر والإجمالي والعملة.
20. من Firebase Console افتح `tenants/{slug}/orders` → يجب أن يوجد مستند جديد بالحقول `customerName`, `location`, `orderType`, `items`, `total`, `status:'new'`, `source:'whatsapp'`, `createdAt`.
21. اختبر مع مطعم `active:false` (أو بعد إيقافه من `/admin`): يجب ألا تعمل القائمة للزوار (السلوك الحالي وفق القواعد: رسالة خطأ اتصال عامة) وتأكد من عدم إمكانية إنشاء طلب.

### E. البحث والوضع الليلي والمعلومات وPWA
22. اكتب في البحث نصاً موجوداً → تُصفّى البطاقات وتُخفى الأقسام الفارغة؛ اكتب نصاً غير موجود → تظهر «لا توجد نتائج»؛ زر المسح يعيد كل شيء.
23. بدّل الوضع الليلي من زر القمر/الشمس → تتغير الخلفيات والنصوص والبطاقات والمودالات؛ أعد التحميل → يبقى الاختيار محفوظاً (`lamsa-theme`)؛ امسح المفتاح واختبر اتباع إعداد النظام.
24. افتح زر المعلومات (ⓘ) → تظهر كل الأقسام المتاحة (عنوان/اتصال/واتساب/خرائط/سوشيال) فقط عند وجود قيم صالحة، وروابط `http(s)`/`tel:` صحيحة.
25. اختبر Escape وإغلاق المودال بالنقر خارجه، وافتح المنيو على شاشة موبايل ضيقة (RTL، عدم تمرير أفقي).
26. راقب Service Worker: من DevTools → Application → Service Workers يجب أن يكون `/r/sw.js` مسجلاً بنطاق `/r/`؛ اقطع الاتصال واختبر ظهور شارة «لا يوجد اتصال» وسلوك الكاش.
27. تحقق من manifest الديناميكي (Application → Manifest) أن `start_url` يطابق `/r/{slug}` والاسم/الوصف من بيانات المطعم؛ واختبر زر «ثبّت التطبيق» عند توفره.

### F. اختبارات سلامة اللوحات المشتركة (سريعة)
28. `/admin`: تسجيل دخول حساب `owner` فقط يعمل؛ حساب `manager` يُرفض ويُسجَّل خروجه.
29. `/admin` → إدارة مطعم: «حفظ بيانات المطعم» يحدّث `tenants/{slug}` (مع `merge`) ويظهر بعد تحديث المعاينة/الصفحة.
30. `/admin` → محرر المنيو: إضافة قسم/صنف، تعديل، حذف، إعادة ترتيب (أزرار وسحب)، رفع صورة (تصل إلى `tenants/{slug}/products/...` في Storage ويُحفظ الرابط بعد حفظ الصنف) — كلها تعمل، وحذف قسم به أصناف مرفوض.
31. `/manager`: يدخل مدير مرتبط بمطعم واحد فقط، لا يرى مفتاح «المطعم مفعّل»، يعدّل بيانات مطعمه ومنيوه، ويستطيع تغيير كلمة مروره.
32. استيراد JSON من `/admin`: «فحص وتحليل» يعرض الأخطاء/التحذيرات والملخص؛ التنفيذ يحدّث المطعم والمنيو؛ الاستبدال يتطلب تأكيداً.
33. تصدير JSON وCSV من `/admin` (ومن `/manager` لـ CSV) يفتح/ينزّل ملفاً صالحاً.
34. فحوصات قواعد سريعة من نافذة متصفح مجهولة أو Console: قراءة `tenants/{slug}` لمطعم مفعّل تعمل، الكتابة تُرفض، قراءة `users` تُرفض، وقراءة المجموعات القديمة `categories`/`products` تُرفض.

---

## ملاحظات ختامية (مخاطر/ديون تقنية موثقة دون تغيير)

1. تعارض بسيط بين رسالة «القائمة غير متاحة مؤقتاً» في `r/index.html` وقاعدة `get` التي تمنع قراءة المطعم غير المفعّل للزوار (القسم 2.4).
2. `createMenuEditor` يدعم حالياً إضافة اختيارية واحدة (`extraData`) بينما قارئ المنيو والمستورد و`saveMenuToDb` يدعمون `extras` كمصفوفة؛ أي قالب/ميزة جديدة يجب أن تحدد مصدر الحقيقة.
3. فحص معرّفات `safeId` يتجاهل بصمت أي معرّف مستورد لا يطابق `^[A-Za-z0-9_-]{1,80}$` (بما فيها شرطات/رموز أخرى).
4. `r/index.html` يحمل طبقات CSS تاريخية متعددة (`v1`, `v3`, `v4`, `v8`, `v8.1`, `v8.2`) وبعض القواعد غير المستخدمة؛ أي إعادة تنظيم للقوالب يجب أن تراعي ترتيب التجاوزات وحالة السبلاش.
5. `applyTenantManifest` ألوانه وأيقونته ثابتة (لا تعتمد على بيانات القالب/المطعم حالياً).
6. `deleteTenant` لا يحذف مستندات `orders` ولا ملفات Storage التابعة للمطعم.
7. `run-tests.mjs` لم يعد موجوداً (حُذف بطلب المالك)؛ لا توجد اختبارات آلية حالياً، لذا فإن قائمة الاختبار اليدوية أعلاه هي خط الأساس.

---

## الفصل بين identity و design

| المجال | الحقول |
|---|---|
| **identity** | `logo`, `cover`, `socialLinks`, `welcomeText`, `contact` |
| **design** | `templateId`, `templateVersion`, `theme`, `typography`, `layout`, `visibility` |

ملاحظة: في المرحلة الحالية تُستخدم بيانات `tenants/{slug}` كبيانات هوية (name, tagline, logo, headerImage, loadingIcon, currency, whatsapp, phone, address, mapsUrl, instagram, facebook, tiktok, telegram, snapchat, active). أما design فهي الطبقة الجديدة للتصميم (templateId, templateVersion, theme, typography, layout, visibility). أي دالة `getTenantDesign` يجب أن تُرجع design فقط (لا identity).

---

## 7) بعد ربط المحرك مع `r/index.html` (مرحلة 2)

### 7.0 قيم DESIGN_DEFAULTS (القالب legacy)
| المفتاح | القيمة |
|---|---|
| `templateId` | `legacy` |
| `templateVersion` | `1` |
| `theme.primary` | `#b38f4f` |
| `theme.secondary` | `#8c6d31` |
| `theme.background` | `#f5f6fa` |
| `theme.surface` | `#ffffff` |
| `theme.text` | `#1e272e` |
| `theme.muted` | `#8a8e9b` |
| `theme.backgroundSoft` | `#fcfcfc` |
| `typography.fontFamily` | `'Cairo', sans-serif` |
| `typography.headingWeight` | `900` |
| `typography.bodyWeight` | `400` |
| `layout.header.height` | `290` |
| `layout.categories.stickyTop` | `62` |
| `layout.products.maxWidth` | `600` |
| `layout.productCard.radius` | `22` |
| `layout.productCard.shadow` | `0 10px 25px rgba(0,0,0,0.05)` |
| `layout.cart.bottom` | `20` |
| `layout.cart.radius` | `20` |
| `layout.headerStyle` | `cover` |
| `layout.categoriesStyle` | `horizontal` |
| `layout.productsStyle` | `grid` |
| `layout.productCardStyle` | `image-top` |
| `layout.cartStyle` | `bottom-bar` |
| `visibility` | `{showOffers: true, showSocialLinks: true, showRestaurantInfo: true}` |

ملاحظة: `theme.backgroundSoft` أُضيف ويُربط بـ `--bg-soft` (قيمته الافتراضية `#fcfcfc` مطابقة لـ `:root`).

### 7.1 كيف يُقرأ التصميم في `r/index.html`
في سكربت الموديل داخل `r/index.html` (بعد استيراد `loadDesign` من `../js/templates/template-loader.js` و`readBranding` من `../js/branding/branding-service.js`):

1. دالة مساعدة `getTenantDesignFromBranding(db, tenantId)` تُقرأ `tenants/{tenantId}/branding/published` فقط (لا draft) عبر `readBranding`، ثم تُستخرج مفاتيح التصميم: `templateId`, `templateVersion`, `theme`, `typography`, `layout`, `visibility`.
2. تُمرَّر هذه الدالة كخيار `getTenantDesign` لـ `loadDesign({ tenantId: slug, getTenantDesign })` بدون تثبيت `templateId` (الأولوية لـ `tenantDesign.templateId` ثم `options.templateId` ثم `legacy`).
3. `loadDesign` يدمج القالب (المختار من السجل) مع تخصيص المطاعم، ثم تعيد النتيجة `{ ok, design, templateId, warnings? }`.
4. دالة `applyDesignVariables(design)` تطبّق قيم التصميم كـ CSS custom properties على `document.documentElement`:
   - `theme.primary` → `--gold` و`--color-primary`
   - `theme.secondary` → `--dark-gold` و`--color-secondary`
   - `theme.background` → `--bg`
   - `theme.surface` → `--white` و`--main-white`
   - `theme.text` → `--dark`
   - `theme.backgroundSoft` → `--bg-soft`
   - `layout.productCard.shadow` → `--shadow`
   - `typography.fontFamily` → `--font-family`
   - `layout.productCard.radius` → `--radius-card` (px)
   - `layout.header.height` → `--header-height` (px)
   - `layout.products.maxWidth` → `--products-max-width` (px)
   - `layout.cart.bottom` → `--cart-bottom` (px)
   - `layout.cart.radius` → `--cart-radius` (px)
5. دالة `applyTemplateLayout(design)` تطبّق تخطيط القالب:
   - تضيف classes على `document.body`: `template-{templateId}` و`layout-header-{headerStyle}` و`layout-categories-{categoriesStyle}` و`layout-products-{productsStyle}` و`layout-card-{productCardStyle}` و`layout-cart-{cartStyle}`.
   - تحقن `design.style` (CSS الخاص بالقالب) في عنصر `style#template-style` في `head` (تُنشئه إن لم يوجد وتحدّثه عند تبديل القالب).
   - القيم غير الصالحة (خارج whitelist) تعود تلقائياً للافتراضي.
6. القيم الافتراضية في `DESIGN_DEFAULTS` (القالب `legacy`) مطابقة للقيم الحالية في `r/index.html`، فلا تُكتب inline وتُطبَّق قواعد الـ CSS الافتراضية دون أي تغيير بصري.

### 7.2 المسارات Firestore الجديدة التي تُقرأ
- `tenants/{tenantId}/branding/published` (وحدها؛ لا تُقرأ `draft` في الصفحة العامة).

### 7.3 تعديلات متغيرات CSS الأصلية في `r/index.html`
- `:root` أُضيفت متغيرات جديدة بقيم الافتراضية الحالية: `--color-primary`, `--color-secondary`, `--font-family`, `--radius-card`.
- قاعدة `body` تغيّرت من `font-family: 'Cairo', sans-serif;` إلى `font-family: var(--font-family, 'Cairo', sans-serif);`.
- عنوان حالة «المطاعم متوقف» تغيّر من «القائمة غير متاحة حالياً» إلى «المنيو غير متاح حالياً».
- رسالة المنيو الفارغ (بوجود أقسام ودون أصناف) أصبحت «لا توجد أصناف».

### 7.4 ملاحظات سلوكية (يجب أن تكون صفراً تغيير)
- منطق الأقسام/المنتجات/السلة/نافذة تفاصيل المنتج لم يتغيّر.
- فشل قراءة `branding/published` أو تخطّئه يُتجاهل (القالب الافتراضي يُستخدم) ويُسجَّل في `console.warn` كـ `warnings` في نتيجة `loadDesign`.
- قالب غير موجود (خطأ في القالب نفسه) يعطي `ok:false` مع `error` (فرق جوهري عن فشل التخصيص العابر).

### 7.5 تفصيل `applyDesignVariables`
- القيم مطابقة للافتراضي (`DESIGN_DEFAULTS`) لا تُضبَّط كـ inline style، لتفادي فرض قيم تُكسر قواعد الوضع الداكن (`html[data-theme="dark"]`).
- القيم المختلفة تُكتب على `document.documentElement` (inline style) وبالتالي تُلغي القيم الثابتة في `:root`.

---

## 8) خريطة التخطيط الجديدة (المرحلة 3)

### 8.0 حقول layout الـ enum (5) وخريطة CSS

كل حقل يُترجَم إلى class على `<body>` (`layout-<type>-<value>`)، وقواعد CSS موجودة في كتلة `Phase 3: Template Layout Renderer` داخل `<style>` في `r/index.html`. القيم الافتراضية تطابق `legacy` تماماً.

| الحقل | القيم المسموحة (whitelist) | الافتراضي (legacy) | class على body | CSS |
|---|---|---|---|---|
| `layout.headerStyle` | `cover` \| `compact` \| `hero` | `cover` | `layout-header-{value}` | `body.layout-header-compact header` (قصير 190px)، `body.layout-header-hero header` (كبير 440px مع صورة خلفية)؛ `cover` يطابق الأصل |
| `layout.categoriesStyle` | `horizontal` \| `vertical` \| `segmented` | `horizontal` | `layout-categories-{value}` | `vertical`: أقسام عمودية ممتدة بعرض كامل؛ `segmented`: شرائح أفقية منفصلة بإطار وحشوة دوّارة؛ `horizontal` يطابق الأصل |
| `layout.productsStyle` | `grid` \| `list` | `grid` | `layout-products-{value}` | `grid`: الشبكة/العمود الحالي؛ `list`: صفوف قائمة بعرض كامل بلا بطاقات بارزة مع خط سفلي وفاصل |
| `layout.productCardStyle` | `image-top` \| `image-side` \| `image-full` | `image-top` | `layout-card-{value}` | `image-top`: بطاقة legacy الحالية (صورة بجانب النص)؛ `image-side`: صورة جانبية (يمين في RTL) ونص بجانبها؛ `image-full`: صورة ممتدة أعلى البطاقة بحواف منحنية |
| `layout.cartStyle` | `bottom-bar` \| `floating` | `bottom-bar` | `layout-cart-{value}` | `bottom-bar`: شريط سفلي ممتد؛ `floating`: زر عائم دائري يعرض عدد الأصناف |

كل قالب يضيف أيضاً `style` (نص CSS اختياري) يُحقن في `<style id="template-style">` عند تحميله (ويُفرَّغ عند العودة إلى قالب بلا style مثل `legacy`).

### 8.1 جدول تخطيط القوالب الأربعة

| القالب | headerStyle | categoriesStyle | productsStyle | productCardStyle | cartStyle |
|---|---|---|---|---|---|
| `legacy` | `cover` | `horizontal` | `grid` | `image-top` | `bottom-bar` |
| `coffee-house` | `cover` | `horizontal` | `grid` | `image-top` | `bottom-bar` (+ `style` دافئ) |
| `luxury` | `compact` | `vertical` | `list` | `image-side` | `floating` |
| `dessert` | `hero` | `segmented` | `grid` | `image-full` | `bottom-bar` |

### 8.2 كيف يضيف القالب الجديد تخطيطه

1. أنشئ ملف قالب جديد (مثلاً `js/templates/my-template.js`) يحتوي كائن `design` كامل: `templateId`, `templateVersion`, `theme`, `typography`, `visibility`, و`layout` يحتوي الحقول العددية القديمة + الخمسة enums (بقيم من الـ whitelist) + `style` (نص CSS اختياري يُفضَّل تقييده بـ `body.template-<id>`).
2. سجّله في `js/templates/template-registry.js` عبر `registerTemplate({ id: ..., design: ... })` — `normalizeConfig` يتحقق من القيم ويستبدل أي قيمة خارج الـ whitelist بالافتراضي.
3. لا تحتاج لتعديل `r/index.html` إن اكتفيت بالأنماط المدعومة؛ إن احتجت شكلاً جديداً أضف قاعدة CSS في كتلة `Phase 3` مربوطة بكلاس `body.layout-*` أو بكلاس `body.template-<id>`، واحرص على:
   - عدم تغيير الأصل (legacy) — اجعل أي قاعدة جديدة خاصة بكلاس غير افتراضي.
   - دعم RTL (استخدم `flex-direction: row/row-reverse` و`padding-inline` حيث أمكن).
   - عدم إحداث تجاوز أفقي على شاشة 320px.

---

## 9) المرحلة 4 — إدارة القوالب في لوحة الأدمن

### 9.1 الملفات الجديدة/المعدّلة
- `admin/index.html` (معدّل): تنظيم القائمة الرئيسية، تبويب مكتبة القوالب، تبويب المزايا (placeholder)، تبويب الإعدادات (يجمع الاستيراد والترحيل)، وتبويبات صفحة المطعم الستة.
- `js/admin/template-manager.js` (جديد): وحدة ES نقية (لا تستورد Firebase) لمكتبة القوالب.
- `docs/PERMISSIONS.md` (جديد): جدول الصلاحيات (مالك المنصة × مدير المطعم).
- `docs/PHASE4_MANUAL_TEST.md` (جديد): خطوات الاختبار اليدوي.
- `js/admin/self-check.mjs` (جديد): 77 اختباراً.

### 9.2 بنية القائمة الرئيسية الجديدة في `/admin`
`الرئيسية (dashboard)` → `المطاعم (restaurants)` → `القوالب (templates)` → `المزايا (features)` → `الحسابات (accounts)` → `الإعدادات (settings)`.
- أقسام الاستيراد (`#tab-import`) والترحيل (`#tab-migrate`) بقيت كما هي، وتُفتح من بطاقات داخل تبويب **الإعدادات** عبر `data-open-tab` (مع إبقاء التبويب «الإعدادات» نشطاً في الشريط العلوي).
- `switchTab(name)` يعالج `import`/`migrate` كأقسام تابعة لـ «الإعدادات»، ويغلق `#view-manage` عند الانتقال لأي تبويب رئيسي.

### 9.3 تبويبات صفحة المطعم (`#view-manage`)
| التبويب | data-mtab | الحاوية | الحالة |
|---|---|---|---|
| معلومات المطعم | `info` | `#tenantInfoMount` | الحالي — `createTenantInfoEditor` |
| تصميم المنيو | `design` | `#menuDesignMount` + `#menuDesignPreviewPane`/`#menuPreviewMount` | **المرحلتان 5A + 5B** — محرر التصميم (`branding-editor.js`) بجانب المعاينة المباشرة (split view عبر `branding-preview.js`): قراءة published/draft، حفظ draft، نشر إلى published + auditLogs |
| المنتجات والأقسام | `menu` | `#menuMount` | الحالي — `createMenuEditor` |
| المزايا | `features` | `#manageFeaturesMount` | عرض تمهيدي من `feature-registry.js` + `feature-access.js` |
| الحسابات والصلاحيات | `accounts` | `#manageAccountsMount` | قراءة حسابات المطعم (`users` حيث `tenantId == slug`) + زر انتقال لتبويب الحسابات |
| سجل التعديلات | `audit` | `#manageAuditMount` | يقرأ `tenants/{slug}/auditLogs` إن وُجدت (يحتمل فشل الصلاحيات الحالي بدون أخطاء) |

### 9.4 وحدة `js/admin/template-manager.js`
- **تصديرات:** `readTemplates`, `saveTemplate`, `publishTemplateVersion`, `loadTemplateLibrary`, `createTemplateManager`, `seedTemplates`, `canManageTemplates`, `isPermissionDeniedError`, `countTenantsByTemplate`, `normalizeLayoutEnums`, `buildClonedTemplate`, `formatTemplateDate`, `TEMPLATE_STATUSES`, `LAYOUT_ENUM_KEYS`, `LAYOUT_ENUM_VALUES`, `LAYOUT_ENUM_LABELS`, `TEMPLATE_STATUS_LABELS`.
- **مصدر المكتبة:** القوالب الأربعة من `template-registry.js` (seed) + دمج `platform/templates` إن أمكنت قراءتها.
- **الصلاحيات:** `canManageTemplates(user)` تشترط `role === 'owner' && active !== false`؛ مطبقة في `loadTemplateLibrary` و`createTemplateManager` و`handleAction`.
- **الإجراءات المحلية (بدون كتابة Firestore):** إنشاء بالاستنساخ، نسخ، تعديل الإعدادات (الاسم/التصنيف/الحالة/الـ enums/`style`)، معاينة، تعطيل/تفعيل. كلها تعديلات حالة داخل الواجهة فقط.
- **تحديثات مراجعة المرحلة 4 (A1–A4):**
  - **A1:** رفض قراءة `platform/templates` بـ `permission-denied` يُتجاهل بصمت (بدون `console.error` وبدون تنبيه مزعج) وتُعرض قوالب السجل؛ الأخطاء الأخرى فقط تظهر في `cloudError`.
  - **A2:** تبويب «سجل التعديلات» يميز `permission-denied` (تنبيه لطيف مع سبب الصلاحيات) عن عدم وجود سجلات/مسار (empty state عادي).
  - **A3:** القوالب المُنشأة/المُعدَّلة محلياً تحمل شارة **«محلي (مؤقت)»** مع نص المصدر «تعديل محلي غير محفوظ».
  - **A4:** زر **«معاينة»** أصبح رابط `<a target="_blank">` يفتح `/r/index.html?template=<id>`؛ زر **«معاينة سريعة»** منفصل يعرض النموذج المحلي داخل اللوحة. `r/index.html` لم يُعدّل في 5A ولا يقرأ باراميتر `template` بعد، لذا يفتح الصفحة العامة مع الباراميتر فقط إلى حين ربطه في مرحلة لاحقة.
- **الدوال الهيكلية للكتابة (غير مستدعاة من الواجهة):**
  - `saveTemplate(fs, template)` → `platform/templates/{templateId}` بالحقول `{ id, name, category, version, status, layoutEnums, style, createdAt, updatedAt }`.
  - `publishTemplateVersion(fs, payload)` → `platform/templateVersions/{versionId}` بالحقول `{ templateId, version, snapshot, createdAt, changelog }`.
  - `readTemplates(fs)` → قراءة `platform/templates`.
- **ملاحظة حول قواعد Firestore:** `firestore.rules` لم تُعدّل؛ قراءة/كتابة `platform/*` تحتاج نشر القواعد المقترحة في `docs/PLANNED_RULES.md`. حالياً تظهر القوالب المدمجة مع تنبيه لطيف عند تعذر قراءة `platform/templates`. ربط المطعم بالقالب يبقى عبر `templateId` + `templateVersion` في `tenants/{tenantId}/branding/published`.

### 9.5 الاختبارات
- `node js/templates/self-check.mjs` → 62 ناجح، 0 فاشل.
- `node js/branding/self-check.mjs` → 92 ناجح، 0 فاشل (كان 57 عند إنجاز 5A؛ أُضيفت اختبارات 5B في القسم 11).
- `node js/admin/self-check.mjs` → 104 ناجح، 0 فاشل (كان 93 عند إنجاز 5A؛ أُضيفت/حُدّثت فحوص 5B في القسم 11).

---

## 10) المرحلة 5A — محرر تصميم المنيو (Branding Editor)

> **ملاحظة:** هذا القسم يوثّق حالة 5A وقت إنجازها (قبل تفعيل النشر والمعاينة). تحديثات **5B** (المعاينة المباشرة، النشر إلى `branding/published`، و`auditLogs`) في **القسم 11**، وهي المرجع الحالي.

### 10.1 الملفات
- `js/branding/branding-editor.js` (جديد): وحدة ES نقية لا تستورد Firebase؛ تعمل في المتصفح وNode.
- `admin/index.html` (معدّل): استبدال placeholder تبويب «تصميم المنيو» بمحرر التصميم + adapter لـ Firestore modular + CSS `.be-*` + دعم الوضع الداكن.
- `js/branding/self-check.mjs` (جديد): اختبارات المرحلة 5A.
- `docs/PHASE5A_MANUAL_TEST.md` (جديد): خطوات الاختبار اليدوي.
- `docs/PHASE4_MANUAL_TEST.md` و`docs/PLANNED_RULES.md`: تحديث توثيق A1–A4 ومتطلبات قواعد draft.

### 10.2 واجهة المحرر
`initialize(container, { tenantId, db, templateRegistry, defaults, toast?, onSaved? })` تبني داخل `#menuDesignMount`:
- **اختيار القالب** من `template-registry.js` (legacy / coffee-house / luxury / dessert).
- **7 ألوان** (`theme.primary, secondary, background, backgroundSoft, surface, text, muted`): color picker + حقل hex + تحقق فوري.
- **الخطوط:** `fontFamily` من قائمة مسموحة، و`headingWeight`/`bodyWeight` من 100 إلى 900 خطوة 100.
- **Layout enums الخمسة:** `headerStyle, categoriesStyle, productsStyle, productCardStyle, cartStyle` من whitelist المخطط.
- **أبعاد Layout السبعة:** `header.height`, `header.top`, `products.maxWidth`, `productCard.radius`, `productCard.shadow`, `cart.bottom`, `cart.radius`.
- **Visibility:** `showOffers`, `showSocialLinks`, `showRestaurantInfo`.
- **أزرار:** «إعادة الإعدادات الافتراضية» (من القالب المختار)، «حفظ مسودة» (draft فقط)، و«نشر»/«معاينة» معطّلان حتى المرحلة 5B.
- **مؤشر «غير محفوظ»** + تحذير `beforeunload` عند وجود تغييرات، وتأكيد عند مغادرة صفحة المطعم من لوحة الأدمن.
- **تحقق فوري** يعرض الخطأ أسفل الحقل ويمنع الحفظ عند وجود أي قيمة غير صالحة.

### 10.3 أولوية تحميل القيم
1. **القالب المختار** من `template-registry.js` هو الأساس (أو `legacy` إن لم يُحدَّد قالب).
2. تُدمج قيم `tenants/{tenantId}/branding/published` إن وُجدت.
3. تُدمج قيم `tenants/{tenantId}/branding/draft` إن وُجدت (لها الأولوية على published).
4. إذا كان `draft` يحمل `templateId` مختلفاً عن `published`، يُعتمد قالب draft ولا تُدمج قيم published (لتجنّب خلط قالبين).
5. «إعادة الإعدادات الافتراضية» تعيد قيم **القالب المختار حالياً** من السجل، وليس `DESIGN_DEFAULTS` مباشرة.
6. أي `templateId` غير مسجل يرجع إلى `legacy` مع إبقاء قيم الحقول الصالحة.

### 10.4 الحفظ والكتابة
- المسار الوحيد للكتابة في 5A: **`tenants/{tenantId}/branding/draft`**.
- الحمولة: `{ templateId, templateVersion, theme, typography, layout, visibility, updatedAt }` مع `setDoc(..., { merge: true })`.
- `updatedAt` من `serverTimestamp()` عبر adapter، وليس `branding/published`.
- لا تُستدعى أي دالة كتابة إلى `platform/*` أو `branding/published` من واجهة 5A.
- عند تعذر الحفظ (مثل `permission-denied` بسبب القواعد الحالية) تظهر رسالة لطيفة في الحالة و`toast`، مع بقاء التغييرات ومؤشر «غير محفوظ».

### 10.5 قيود التحقق والقيم الافتراضية
| الحقل | النطاق/القيد |
|---|---|
| الألوان | hex ثلاثي `#abc` أو سداسي `#aabbcc`؛ الـ picker يعرض 6 خانات |
| `typography.fontFamily` | `Cairo, sans-serif`، `Tajawal, sans-serif`، `Almarai, sans-serif`، `Noto Kufi Arabic, sans-serif`، `Changa, sans-serif`، `system-ui, sans-serif` |
| أوزان الخطوط | 100–900 خطوة 100 |
| `layout.header.height` | 120–600px |
| `layout.header.top` | 0–240px |
| `layout.products.maxWidth` | 320–1200px |
| `layout.productCard.radius` | 0–60px |
| `layout.productCard.shadow` | نص CSS حتى 120 حرفاً، بأحرف/رموز آمنة فقط (بدون `;` أو `{}` أو وسوم) |
| `layout.cart.bottom` | 0–120px |
| `layout.cart.radius` | 0–60px |
| `layout.categories.stickyTop` | يُحفظ كما هو من القالب (62px) ولا يُعرض كحقل مستقل في 5A |

كل القيم الافتراضية للقوالب الأربعة تقع داخل هذه النطاقات، لذا لا يظهر خطأ عند فتح المحرر أول مرة.

### 10.6 الصلاحيات وقواعد Firestore
- `firestore.rules` **لم تُعدّل** في 5A. المسارات `tenants/{tenantId}/branding/*` و`platform/*` و`auditLogs` ما زالت تحتاج نشر القواعد المقترحة في `docs/PLANNED_RULES.md`.
- القراءة من published/draft تُلتقط بهدوء عند `permission-denied`: تُعرض قيم القالب المختار مع تنبيه لطيف، دون `console.error` أو استثناءات غير ملتقطة.
- الوصول إلى محرر التصميم داخل `/admin` محمي أصلاً بحساب المالك (`role: owner` و`active !== false`) عبر حارس الصفحة.
- النشر إلى `branding/published` (الذي تقرأه `r/index.html`) مؤجل إلى المرحلة 5B؛ أي حفظ في 5A لا يغيّر المنيو العام.

### 10.7 الاختبارات المنفذة
- `node js/branding/self-check.mjs` → 57 ناجح، 0 فاشل وقت إنجاز 5A (ألوان، enums، أبعاد، reset من القالب، شكل draft ومساره، dirty، permission-denied، initialize). العدد الحالي بعد 5B: **92**.
- `node js/admin/self-check.mjs` → 93 ناجح، 0 فاشل وقت إنجاز 5A (يشمل فحص ربط المحرر في `admin/index.html` وA1–A4). العدد الحالي بعد 5B: **104**.
- فحص Chrome Headless لمحرر التصميم: 7 color pickers، 5 enums، 6 حقول رقمية + حقل ظل، 3 visibility، تحقق فوري، reset من القالب، حفظ draft فقط، مؤشر غير محفوظ وbeforeunload، permission-denied، الوضع الداكن، وبدون أخطاء console/استثناءات.
- فحص Chrome Headless لمكتبة القوالب: شارة «محلي (مؤقت)»، رابط المعاينة `/r/index.html?template=luxury` في تبويب جديد، ومعاينة سريعة منفصلة.
- فحص تحميل `/admin/`: لا أخطاء JS؛ 404 وحيد لـ favicon غير موجود.

---

## 11) المرحلة 5B — المعاينة المباشرة ونشر التصميم

### 11.1 الملفات
- `js/branding/branding-preview.js` (جديد): وحدة ES نقية (بلا Firebase) للمعاينة المباشرة عبر iframe و`postMessage`.
- `js/branding/branding-editor.js` (معدّل): تفعيل زرّي «نشر» و«معاينة»، إرسال كل تغيير إلى المعاينة، ودالة `publishDesign` + `buildPublishedPayload`.
- `r/index.html` (معدّل بأقل تغيير): دعم `?preview=1` و`?preview=draft`، استقبال `design-update` عبر `postMessage`، إرسال `ready`، وعدم قراءة `branding/published` في وضع المعاينة.
- `admin/index.html` (معدّل): تهيئة المعاينة بجانب المحرر (split view) عند فتح تبويب «تصميم المنيو»، وتمرير controller المعاينة و`userId` للمحرر، وأنماط `.design-split`/`.bp-*` مع الوضع الداكن.
- `js/branding/self-check.mjs` (موسّع): 92 ناجحاً (35 اختباراً جديداً لـ 5B).
- `js/admin/self-check.mjs` (موسّع): 104 ناجحاً (فحوص 5B لـ preview/publish/split view/r/index.html).
- `docs/PHASE5B_MANUAL_TEST.md` (جديد): خطوات الاختبار اليدوي للمرحلة.
- `docs/PLANNED_RULES.md` (محدّث): متطلبات قواعد `published` (بما فيها `createdAt`/`by`) و`auditLogs` الفعلية.

### 11.2 وضع المعاينة في `r/index.html`
- **حدود التغيير:** لم يُعدَّل السلوك الطبيعي لروابط `/r/{slug}`؛ الوضع الطبيعي ما زال يقرأ `branding/published` عبر `loadDesign` ويطبق التصميم بنفسه.
- **`getSlug()`:** تُعالج `/r/{slug}` كما سابقاً مع استثناء المسار `/r/index.html` (الذي يُستخدم للمعاينة) ثم يُقرأ `r` أو `slug` أو **`tenant`** من الـ query.
- **`isPreviewMode`:** يصبح `true` عند `?preview=1` أو `?preview=draft` فقط.
- **في وضع المعاينة:**
  - تُطبَّق القيم الافتراضية (`applyDesignVariables(DESIGN_DEFAULTS)` + `applyTemplateLayout(DESIGN_DEFAULTS)`) **مرة واحدة متزامنة** عند تحميل السكربت؛ ولا يُعاد تطبيقها بعد `await getDoc(...)` كي لا تطمس تصميماً وصل عبر `postMessage` أثناء انتظار الشبكة.
  - يُتخطّى `loadDesign` تماماً؛ **لا تُقرأ `tenants/{tenantId}/branding/published`** (ولا `draft`) من صفحة المعاينة. تُقرأ فقط بطاقة المطعم والأقسام والمنتجات لعرض المنيو.
  - مستمع `message` يُسجَّل في وضع المعاينة فقط، ويتحقق من `event.source === window.parent` ثم من `{ type: 'design-update', design }`. عند الاستقبال يُطبَّق فوراً:
    `applyDesignVariables(design)` ثم `applyTemplateLayout(design)`.
  - إذا لم تحمل الرسالة حقل `style` (CSS القالب) يُثرى التصميم من `getTemplate(design.templateId).design.style` في `template-registry.js` قبل التطبيق.
  - `applyDesignVariables` تستخدم `removeProperty` عند القيمة الافتراضية/الفارغة، فتعمل المعاينة الحية عند الرجوع إلى لون أو بُعد افتراضي.
  - تُرسل `{ type: 'ready' }` إلى `window.parent` عند جاهزية الصفحة، **فقط** إذا كانت الصفحة داخل iframe وفي وضع المعاينة (لا رسائل في الوضع الطبيعي).
- **`notifyPreviewParentReady()`** تُستدعى بعد بدء `boot()`؛ ومع ذلك يبقى `boot()` غير قادر على إعادة القيم الافتراضية لاحقاً لأنها طُبّقت قبل بدء التحميل.

### 11.3 وحدة `branding-preview.js`
- **تصديرات:** `initialize`, `buildPreviewUrl`, `buildDesignUpdateMessage`, `isPreviewReadyMessage`, `getPreviewTargetOrigin`, `getPreviewView`, `PREVIEW_VIEW_PRESETS`, `DEFAULT_PREVIEW_VIEW`, `PREVIEW_DOCUMENT_PATH = '/r/index.html'`, `PREVIEW_READY_MESSAGE_TYPE = 'ready'`, `PREVIEW_DESIGN_UPDATE_TYPE = 'design-update'`.
- **`initialize(container, options)`:** يبني iframe داخل `container` بمصدر `viewUrl` + `?tenant={encodeURIComponent(tenantId)}&preview=1` (الافتراضي `/r/index.html?...`، ويحافظ على أي query موجود)، ويعيد controller فوراً.
- **الخيارات:** `{ tenantId, viewUrl?, panel?, getDesign?, window?, targetOrigin?, initialView?, visible?, design? }`.
- **أحجام العرض:** `mobile = 375px`، `tablet = 768px`، `desktop = 1280px` (الافتراضي desktop)؛ أزرار العرض تغيّر عرض iframe وwrapper وتحدّث `aria-pressed` وتسمية العرض.
- **`sendDesign(design)`:** يرسل `{ type: 'design-update', design }` عبر `frame.contentWindow.postMessage(...)` بأصل الهدف (`getPreviewTargetOrigin`).
- **استقبال `ready`:** يتحقق من أن المصدر هو نافذة الـ iframe، يحل وعد `ready`، ثم يرسل التصميم الحالي (من `getDesign()` إن وُجد وإلا آخر تصميم).
- **التحكم:** `sendDesign`, `setView`, `getView`, `getWidth`, `setVisible`, `show`, `hide`, `toggle`, `isVisible`, `isReady`, `getCurrentDesign`, `destroy()`. اللوحة تُظهر/تُخفى عبر `panel.hidden` و`style.display`، وزر الإخفاء داخل الرأس `[data-bp-action="hide"]` يخفيها.
- **`destroy()`:** يزيل مستمعي النقر/الرسائل، ينظف الحاوية، ويعيد وعد `ready` إلى `null`.

### 11.4 المحرر (`branding-editor.js`) ولوحة الأدمن
- **إرسال كل تغيير:** بعد إنشاء `model` يشترك المحرر في `model.subscribe(...)` ويرسل `preview.sendDesign(config)` عند كل تغيير في أي حقل (لون، خط، enum، بُعد، ظهور، قالب، إعادة افتراضي...)، مع إرسال أولي بعد التحميل.
- **زر «معاينة»:** يُظهر لوحة المعاينة الجانبية (`preview.setVisible(true)`) ويرسل التصميم الحالي (`preview.sendDesign(model.getConfig())`) ويعرض رسالة حالة. لا يوجد modal.
- **Split view في `admin/index.html`:**
  - داخل `#manage-pane-design`: `.design-split` يضم `#menuDesignMount.design-split-editor` و`#menuDesignPreviewPane.design-split-preview` الذي يحتوي `#menuPreviewMount`.
  - `ensureBrandingEditor(slug)` يهيّئ `initializeBrandingPreview` على `#menuPreviewMount` بـ `tenantId`, `viewUrl: `${publicBase()}/r/index.html``, `panel: #menuDesignPreviewPane`, `getDesign`، ثم يمرّر `preview` و`userId` (`currentUserRecord.uid || email || 'owner'`) إلى `initializeBrandingEditor`.
  - `switchManageTab('design')` يضمن تهيئة المحرر/المعاينة ويظهر اللوحة. `destroyBrandingEditor` يدمر المعاينة مع المحرر وينظف الحاويتين.
  - CSS: `.design-split` (flex، عمودان مع تكديس عند `max-width: 1024px`)، `.bp-shell/.bp-head/.bp-toolbar/.bp-view-btn/.bp-hide-btn/.bp-stage/.bp-frame-wrap/.bp-frame/.bp-foot` + متغيرات الوضع الداكن `html[data-theme="dark"]`.
- **النشر (`publishDesign`):**
  - يتحقق أولاً عبر `validateBrandingConfig(config)`؛ عند الفشل يرمي خطأ `code = 'validation-failed'` دون أي كتابة.
  - يقرأ `tenants/{tenantId}/branding/published` الحالي لتسجيل `before` (فشل القراءة يُسجَّل `null` ولا يمنع النشر).
  - يكتب إلى `tenants/{tenantId}/branding/published` بـ `setDoc(..., { merge: true })` الحمولة: حقول التصميم (`templateId, templateVersion, theme, typography, layout, visibility`) + `createdAt` + `by`.
  - يكتب سجلاً في `tenants/{tenantId}/auditLogs/{auditId}` (معرّف يُولَّد تلقائياً أو عبر `options.auditId`) بالحقول:
    `action: 'publish-design'`, `before`, `after` (الحمولة المنشورة), `userId`, `timestamp`.
  - `createdAt` و`timestamp` من `db.serverTimestamp()` إن توفر؛ `by`/`userId` من خيارات المحرر (`userId` الممرر من الأدمن).
  - إذا فشلت كتابة `auditLogs` بعد نجاح `published`: يُعلَّم الخطأ بـ `auditFailed = true` و`publishedWritten = true`، وتعرض الواجهة رسالة تحذير واضحة (تم النشر لكن تعذر السجل).
- **واجهة النشر:**
  - «حفظ مسودة» بقي كما هو في 5A: يكتب فقط إلى `tenants/{tenantId}/branding/draft` مع `updatedAt` و`{ merge: true }`.
  - «نشر» يتحقق من كل الحقول عبر واجهة المحرر ثم ينفّذ `publishDesign`، يعرض حالة نجاح و`toast`، يعلّم النموذج محفوظاً (`markSaved('published')`) فيختفي مؤشر «غير محفوظ»، ولا يكتب إلى `draft`.
  - عند فشل `permission-denied` (على `published` أو `auditLogs`) تظهر رسائل لطيفة دون استثناءات أو `console.error`، وتبقى التغييرات ومؤشر «غير محفوظ» عند فشل كتابة `published`.
  - أثناء النشر يُعطَّل زر «نشر» مؤقتاً ويعرض «جاري النشر...».

### 11.5 الاختبارات المنفذة
- `node js/templates/self-check.mjs` → **62 ناجح، 0 فاشل**.
- `node js/branding/self-check.mjs` → **92 ناجح، 0 فاشل** (يشمل 5B: بناء رابط المعاينة، أحجام 375/768/1280، رسائل ready/design-update، sendDesign، ready من المصدر الصحيح، إخفاء/إظهار/تدمير، `publishDesign` مع mock لـ published وauditLogs و`before/after` وpermission-denied وفشل audit، وربط المحرر بكل تغيير + زر المعاينة + النشر من الواجهة).
- `node js/admin/self-check.mjs` → **104 ناجح، 0 فاشل** (فحوص 5B: وجود `branding-preview.js` ونقاؤه، تهيئة split view في الأدمن، أنماط `.design-split`/`.bp-*` والوضع الداكن، تفعيل أزرار publish/preview، استجابة المحرر، `publishDesign` والتحقق، ودعم `r/index.html` لوضع المعاينة دون قراءة published).
- **Chrome Headless — المعاينة المباشرة (19/19):**
  - iframe يفتح `/r/index.html?tenant=rest-smoke&preview=1` ويستقبل `ready` من الإطار فقط (وليس من الوضع الطبيعي).
  - تصميم يصل عبر `postMessage` يطبّق متغيرات CSS (ألوان/ارتفاع/عرض)، كلاسات `template-*`/`layout-*`، وCSS القالب من السجل.
  - `?preview=draft` يعمل بنفس السلوك.
  - الرجوع لقيمة افتراضية يزيل الخاصية inline ويعيد القيمة من `:root`.
  - لا طلب لـ `branding/published` داخل إطار المعاينة.
  - تأخير متعمد لقراءة بطاقة المطعم (700ms) لا يطمس التصميم الواصل بعد `ready` (اختبار عدم وجود race).
  - الوضع الطبيعي (بدون preview) يقرأ `branding/published` ويطبّق `coffee-house` ولا يرسل `ready`.
- **Chrome Headless — تكامل الأدمن (13/13):**
  - المعاينة بجانب المحرر (split view)، إطار `preview=1`، عدم قراءة published داخل المعاينة.
  - تغيير لون/قالب يحدّث المعاينة فوراً.
  - أزرار 375/768/1280 وإخفاء/إظهار المعاينة.
  - «حفظ مسودة» يكتب draft فقط (بدون published/auditLogs).
  - «نشر» يكتب published مع `createdAt/by` + auditLogs (`publish-design`, `before/after`, `userId`, `timestamp`) ويعرض نجاحاً ويخفي مؤشر غير المحفوظ، بلا أخطاء console أو استثناءات.

---

## 12) المرحلة 5C — التدفق الكامل والأمان وتوثيق التسليم

> هذا القسم هو المرجع الحالي لنتيجة 5C. الأقسام 9–11 تحتفظ بأرقامها التاريخية وقت إنجاز كل مرحلة؛ الأعداد النهائية بعد 5C في §12.5.

### 12.1 الملفات والتغييرات
- `js/branding/branding-editor.js` (معدّل):
  - **`canManageBranding(user)`** (مُصدَّر): يعيد `true` فقط إذا كان `user` كائناً و`user.role === 'owner'` و`user.active !== false`.
  - **`publishDesign(db, tenantId, config, options)`**: حراس قبل أي قراءة/كتابة:
    1. التحقق من `tenantId`.
    2. رفض `options.role !== undefined && options.role !== 'owner'`، أو `options.user` غير مالك/معطّل، بكود `err.code = 'forbidden'`.
    3. رفض `userId` المفقود/غير النصي/الفارغ/الأبيض/الأطول من 200/ذي محارف تحكم `\u0000-\u001f` بكود `err.code = 'invalid-user-id'` (تحقق قبل `validateBrandingConfig` وقبل أي `doc().get()/set()`).
    4. ثم `validateBrandingConfig` ← قراءة `published` السابقة لتسجيل `before` ← كتابة `published` بـ `{ merge: true }` + `createdAt/by` ← كتابة `auditLogs`.
  - **`initialize(container, options)`**: حارس واجهة عند تمرير `role !== 'owner'` أو `user` غير مالك/معطّل؛ يعرض رسالة قفل «محرر تصميم المنيو متاح لمالك المنصة فقط.» ويعيد controller بـ `accessDenied: true` دون أي قراءة/كتابة/معاينة، وجميع دوال الحفظ/النشر/الحالة تعيد قيماً آمنة (`null`/`false`)، و`destroy()` ينظف الحاوية.
  - **`handlePublish`**: يمرّر `userId` و`user` و`role` إلى `publishDesign`؛ `publishErrorMessage` يعرض رسائل واضحة لـ `forbidden` و`invalid-user-id` (إضافة إلى `validation-failed` و`permission-denied` وفشل `auditLogs`).
- `admin/index.html` (معدّل):
  - استيراد `canManageBranding` من `branding-editor.js`.
  - حارس `onAuthStateChanged`: لا يسمح إلا بحساب `role === 'owner' && u.active !== false` (مدير المطعم يُسجَّل خروجه ويعرض رسالة «هذا الحساب لا يملك صلاحيات المالك.»).
  - `ensureBrandingEditor(slug)`: حارس إضافي بـ `canManageBranding(currentUserRecord)` قبل تهيئة المعاينة/المحرر، ويعرض رسالة القفل في `#menuDesignMount` ويعيد `null` بدون أي قراءة/كتابة.
  - تمرير `user: currentUserRecord` و`role` و`userId: currentUserRecord.uid || email || 'owner'` إلى `initializeBrandingEditor`.
  - تنبيه في `#manage-pane-design` أن المحرر والمعاينة للمالك فقط.
- `r/index.html` (معدّل):
  - الوضع الطبيعي (بدون preview) يقرأ `tenants/{slug}/branding/published` ويطبّق `loadDesign` كما هو. أُصلح `getTenantDesignFromBranding` ليمرّر adapter معيارياً (`doc(db, ...segments)` + `getDoc(ref)`) إلى `readBranding` (التي تتوقع واجهة `db.doc(...).get()`)، لأن تمرير SDK Firestore المعياري مباشرة كان يجعل القراءة تفشل بصمت ويعود الوضع الطبيعي للقالب الافتراضي.
  - وضع المعاينة (`?preview=1` أو `?preview=draft`) بقي كما في 5B: لا يقرأ `branding/published` ولا `draft`؛ يطبّق الافتراضيات ثم `postMessage` فقط، ويرسل `ready` للأب في المعاينة فقط.
- `js/branding/self-check.mjs` (موسّع): **107** اختباراً (92 سابقاً + 15 اختبار 5C للتدفق الكامل والأمان).
- `js/admin/self-check.mjs` (موسّع): **112** اختباراً (104 سابقاً + 8 فحوص 5C لحراسة الصلاحيات، حارس `ensureBrandingEditor`، رسالة مدير المطعم، وقراءة `r/index.html` المعيارية).
- `docs/PHASE5_MANUAL_TEST.md` (جديد): خطوات الاختبار اليدوي الكامل لـ 5C (تدفق + أمان + وضع طبيعي + وضع داكن + قيود القواعد).
- `README.md` (محدّث): قسم «محرر التصميم» يشرح الوصول، المسارات، الوضع الطبيعي، المعاينة، والأمان.
- `docs/PLANNED_RULES.md` (محدّث): توضيح أن قواعد Firestore المنشورة هي الضامن النهائي لحراسة النشر/السجل، مع بقاء `firestore.rules` دون تعديل.
- **الملفات الممنوعة لم تُلمس:** `manager/index.html`، `firestore.rules`، `storage.rules`، `js/tenant-editor.js`، `js/ui-utils.js`، `js/firebase-config.js` (`git diff --exit-code` يعيد 0).

### 12.2 خريطة التدفق: editor → draft → published → `r/index.html`

```
[admin/index.html]
  فتح «إدارة» المطعم ← تبويب «تصميم المنيو» (للمالك النشط فقط)
        │ ensureBrandingEditor(slug): canManageBranding(currentUserRecord)
        ├─ initializeBrandingPreview → iframe /r/index.html?tenant={slug}&preview=1
        │      (المعاينة لا تقرأ branding/*؛ تستقبل design-update وتُرسل ready)
        └─ initializeBrandingEditor → loadBrandingDocs (published ثم draft)
               ├─ نموذج المحرر: draft له الأولوية على published عند الدمج مع قالب السجل
               ├─ أي تغيير: pushPreview → preview.sendDesign(config) → design-update
               ├─ «حفظ مسودة»: saveDraft → tenants/{slug}/branding/draft (merge + updatedAt)
               ├─ إعادة تحميل: تهيئة جديدة تقرأ draft → يظهر في المحرر والمعاينة (source=draft)
               └─ «نشر»: publishDesign
                      ├─ حراس: role/user owner نشط + userId نصي صحيح (forbidden / invalid-user-id)
                      ├─ validateBrandingConfig
                      ├─ قراءة published السابقة (before)
                      ├─ كتابة tenants/{slug}/branding/published (merge + createdAt + by)
                      └─ كتابة tenants/{slug}/auditLogs/{id} (publish-design + before/after/userId/timestamp)

[r/index.html — الوضع الطبيعي بدون preview]
  getDoc(tenants/{slug}) ← بطاقة المطعم
  getTenantDesignFromBranding (adapter: doc/getDoc → readBranding(published) فقط)
  loadDesign({ tenantId, getTenantDesign }) → merge قالب السجل + published
  applyDesignVariables + applyTemplateLayout ← تطبق التصميم المنشور
  (لا يقرأ draft، لا يستمع design-update، ولا يرسل ready)

[r/index.html — وضع المعاينة ?preview=1|draft]
  لا يقرأ branding/published ولا draft
  applyDesignVariables(DESIGN_DEFAULTS) + applyTemplateLayout(DESIGN_DEFAULTS) مرة واحدة متزامنة
  يستمع message من window.parent فقط لنوع design-update → يطبق design فوراً
  يرسل { type: 'ready' } إلى window.parent مرة واحدة عند الجاهزية
```

تفاصيل الكتابة:
| العملية | المسار المكتوب | الحقول | ملاحظات |
|---|---|---|---|
| حفظ مسودة | `tenants/{slug}/branding/draft` | `templateId`, `templateVersion`, `theme`, `typography`, `layout`, `visibility`, `updatedAt` | `merge: true`؛ لا يكتب `published` ولا `auditLogs` |
| نشر | `tenants/{slug}/branding/published` | `templateId`, `templateVersion`, `theme`, `typography`, `layout`, `visibility`, `createdAt`, `by` | `merge: true`؛ لا يكتب `draft` |
| نشر (سجل) | `tenants/{slug}/auditLogs/{auditId}` | `action: 'publish-design'`, `before`, `after`, `userId`, `timestamp` | يُكتب بعد نجاح `published`؛ فشله يُعلَّم `auditFailed` |

### 12.3 بروتوكول `postMessage` (المرحلة 5B/5C)

| الرسالة (`type`) | الاتجاه | الحمولة | متى تُرسل | التحقق عند الاستقبال | الأثر |
|---|---|---|---|---|---|
| `ready` | إطار المعاينة (الابن) ← الصفحة الأب | `{ type: 'ready' }` | في وضع المعاينة فقط (`?preview=1` أو `?preview=draft`)، بعد تحميل الصفحة وقبل/بعد بدء `boot()`، وبشرط `window.parent !== window` | الأب يتحقق أن `event.source === frame.contentWindow` وأن `isPreviewReadyMessage(event.data)` صحيح (ويُهمل التكرار/المصادر الأخرى) | الأب يحل وعد `ready` ثم يرسل التصميم الحالي عبر `sendDesign(getDesign())` |
| `design-update` | الصفحة الأب ← إطار المعاينة (الابن) | `{ type: 'design-update', design }` (`design` = حقول التصميم، ويمكن أن تحمل `style` أو يُثرى من `getTemplate(templateId).design.style`) | عند كل تغيير في نموذج المحرر، وعند التحميل الأولي، وعند زر «معاينة»، وبعد استقبال `ready` | المعاينة تتأكد أن `isPreviewMode === true`، و`event.source === window.parent`، وأن النوع `design-update` وأن `design` كائن؛ غير ذلك يُتجاهل | `resolvePreviewDesign` (إثراء `style`) ثم `applyDesignVariables(design)` ثم `applyTemplateLayout(design)` فوراً |

- أصل الهدف: الأب يستخدم `getPreviewTargetOrigin()` (أصل الصفحة الحالي أو `'*'` احتياطاً)، والمعاينة ترسل إلى أصلها الخاص هي (`location.origin`).
- في الوضع الطبيعي (بدون `preview`) **لا** يُسجَّل مستمع `message`، **ولا** تُرسل `ready`، ولا يُقبل `design-update`.
- `?preview=1` و`?preview=draft` يتشاركان البروتوكول نفسه؛ لا فرق وظيفياً في المعاينة.

### 12.4 ملخص الأمان (5C)
- **منع مدير المطعم في الواجهة:** `onAuthStateChanged` في الأدمن يرفض أي حساب ليس `owner` نشطاً ويسجّله خروجه؛ `ensureBrandingEditor` يمنع تهيئة المعاينة/المحرر؛ `initialize` في المحرر يعيد `accessDenied: true` ومحتوى قفل دون أي قراءة/كتابة/معاينة.
- **منع النشر غير المصرح:** `publishDesign` يرفض `role`/`user` غير المالك بكود `forbidden`، و`userId` المفقود/غير الصالح بكود `invalid-user-id` **قبل** أي قراءة لـ `published` أو كتابة لـ `published`/`auditLogs`.
راجع §12.7: المدير النشط مسموح له بنشر التصميم مع `userId` صحيح.
- **الضامن النهائي:** قواعد Firestore المنشورة (المقترحة في `docs/PLANNED_RULES.md`) هي الضامن الحقيقي: السماح بالكتابة إلى `branding/published` و`auditLogs` للمالك فقط (ومنع مدير المطعم)، و`auditLogs` إنشاء فقط (append-only). حراسات العميل أعلاه دفاع في العمق ولا تكفي وحدها ضد عميل خبيث.
- `firestore.rules` الحالي لم يُعدّل ولا يسمح بعد بمسارات `branding/*` و`auditLogs`؛ لذلك `permission-denied` محلياً متوقعة وتُعرض برسائل لطيفة دون استثناءات.

### 12.5 الاختبارات والأعداد النهائية
| الأمر / الاختبار | النتيجة |
|---|---|
| `node js/templates/self-check.mjs` | **62 ناجح، 0 فاشل** |
| `node js/branding/self-check.mjs` | **121 ناجح، 0 فاشل** (5A + 5B + 5C + المرحلة 6) |
| `node js/admin/self-check.mjs` | **112 ناجح، 0 فاشل** (4 + A1–A4 + 5A + 5B + 5C + المرحلة 6) |
| `node js/manager/self-check.mjs` | **28 ناجح، 0 فاشل** (12 بنداً قبول للمرحلة 6) |
| `node --check js/branding/branding-editor.js` و`branding-preview.js` و`js/admin/self-check.mjs` | ناجح |
| Chrome Headless — المعاينة المباشرة | **19/19** |
| Chrome Headless — تكامل الأدمن 5B | **13/13** |
| Chrome Headless — تدفق وأمان 5C (`/tmp/opencode/admin-5c-smoke.mjs`) | **18/18** |
| `git diff --exit-code` على الملفات الممنوعة الستة | **0 (لم تُلمس)** |

اختبارات 5C المضافة في `self-check`:
- `branding/self-check.mjs` (15 اختباراً): تدفق كامل بـ mock DB (تهيئة بقيم القالب legacy ← تغيير لون ← قالب luxury ← حفظ draft فقط ← إعادة تهيئة تُظهر draft ← تعديل غير محفوظ لا يمس published/الوضع الطبيعي ← نشر published+auditLogs ← قراءة `loadDesign`/`readBranding` للوضع الطبيعي تعرض المنشور ← تعديل غير محفوظ بعد النشر لا يغيّر published)، و`canManageBranding`، ورفض `publishDesign` لثماني حالات `userId` غير صالح و4 حالات مدير/مالك معطّل قبل أي قراءة/كتابة، والسماح للمالك مع `userId` صحيح، ومنع `initialize` لمدير/مالك معطّل (3 حالات) دون قراءة/كتابة/معاينة، ورسالة النشر دون `userId` صحيح.
- `admin/self-check.mjs` (8 فحوص): استيراد `canManageBranding`، حارس `ensureBrandingEditor` قبل تهيئة المعاينة/المحرر، تمرير `user/role/userId`، رفض مدير المطعم في `onAuthStateChanged`، ترتيب حراس `publishDesign` قبل `doc(...published)`، حارس `initialize`، قراءة `r/index.html` عبر adapter لـ published فقط، وتنبيه القفل في الواجهة.
- Chrome 5C: تغطية split view، القيم الافتراضية من legacy، تحديث اللون/القالب luxury للمعاينة، حفظ draft فقط، إعادة تحميل تُظهر draft، بقاء `r/index.html` العادي legacy قبل النشر، تعديل غير محفوظ لا يكتب/لا يؤثر على normal، نشر published+auditLogs فقط، ظهور المنشور في `r/index.html?tenant=rest-smoke` بدون preview، ثبات published/الوضع الطبيعي بعد تعديل غير محفوظ لاحق، منع فتح المحرر لمدير المطعم، رفض `publishDesign` للمدير/`userId` غير الصالح، السماح للمالك الصحيح، ورفض دخول `/admin` بحساب مدير — بلا استثناءات JS.

### 12.6 قيود معروفة (5C)
- قواعد Firestore الحالية لا تسمح بمسارات `branding/*` و`auditLogs`؛ الاختبار الفعلي للنشر الناجح يحتاج نشر القواعد المقترحة في `docs/PLANNED_RULES.md` أو Firestore Emulator. بدونها `permission-denied` متوقعة ومُعالجة برسائل لطيفة.
- وضع المعاينة لا يقرأ `draft` من Firestore؛ يعتمد على `postMessage` من المحرر فقط.
- **مرحلة 6:** مفاتيح `visibility` (`showOffers`, `showSocialLinks`, `showRestaurantInfo`) تُطبَّق في `r/index.html` عبر `applyVisibility`: `showOffers=false` يخفي `#menuGrid` (قسم الأصناف/العروض)، `showSocialLinks=false` يخفي `#socialSection` (روابط التواصل الاجتماعي)، `showRestaurantInfo=false` يخفي `#infoModal` وزر معلومات المطعم في الترويسة.
- زر «معاينة» في مكتبة القوالب (`/r/index.html?template=<id>`) لا يقرأ باراميتر `template`؛ خارج نطاق 5C.

### 12.7 المرحلة 6 — تمكين مدير المطاعم وفق الصلاحيات

نطاق: `r/index.html` (FIX 1–3)، `js/branding/branding-editor.js` (scope/permissions)، `manager/index.html` (لوحة مدير)، `admin/index.html` (صلاحيات المدير)، `js/manager/self-check.mjs`، التوثيق (`docs/PERMISSIONS.md` §5، `docs/PLANNED_RULES.md` §6).

- **FIX 1 (`r/index.html`):** دعم `?template=<id>` بدون `preview=1` — يُحمَّل القالب الخام عبر `loadDesign({ tenantId, templateId })` مع `DESIGN_DEFAULTS` (normalizeConfig يملؤ الفراغات)، دون قراءة `branding/published`/`draft`، ويُظهر تنبيه «معاينة قابل خام».
- **FIX 2 (`r/index.html`):** `applyVisibility(visibility)` يُطبَّق في مسارات boot/preview/onPreviewDesignMessage: `showOffers=false` → إخفاء `#menuGrid` (قسم الأصناف/العروض)، `showSocialLinks=false` → إخفاء `#socialSection` (روابط التواصل الاجتماعي)، `showRestaurantInfo=false` → إخفاء `#infoModal` وزر معلومات المطعم في الترويسة.
- **FIX 3 (`r/index.html`):** `onPreviewDesignMessage` تُتجاهل أي رسالة `postMessage` من origin مختلف (`event.origin !== window.location.origin`).
- **branding-editor.js:** `initialize` يقبل `scope: 'manager'` مع `user = { role: 'manager', active: true }`؛ `createEditorModel`/`setField`/`setTemplate`/`validateEditorConfig` يمنعون تغيير `templateId` عندما `allowTemplateSelection === false`، وتعديل `theme.*` غير ضمن `allowedColorKeys`، وتغيير الخطوط/التخطيط (enums + أبعاد) دائماً للمدير، وتبديل `visibility.*` عندما `allowVisibilityToggle === false`. `buildEditorFormHtml` يخفي اختيار القالب (عند `allowTemplateSelection === false`) ويبقي فقط المفاتيح المسموحة للألوان، ويخفي الخطوط والتخطيط على المدير. `publishDesign` يسمح الآن للمدير النشط مع `userId` صحيح (أما `role='manager'` بلا user أو user غير نشط فيُرفض بكود `forbidden`).
- **manager/index.html:** لوحة المدير تضيف بطاقات: حالة المنيو (`t.active`), القالب الحالي (`branding/published.templateId`), آخر تعديل (`updatedAt`/`createdAt` + `by`), حالة المنتجات (نشط/مخفي)، وأزرار «تخصيص التصميم» (يُهيئ محرر التصميم بنفس مسار الأدمن مع `scope: 'manager'` و`permissions` من `tenants/{tenantId}/settings/permissions`) و«إدارة المنتجات». بيانات الهوية (logo, headerImage, phone, whatsapp, instagram, address, tagline) تُدار عبر مكوّن `createTenantInfoEditor` الموجود.
- **admin/index.html:** تبويب «صلاحيات المدير» (manage tab `permissions`) مع حقول `allowTemplateSelection`, `allowedColorKeys` (من `THEME_KEYS`), `allowCoverUpload`, `allowLogoUpload`, `allowVisibilityToggle`؛ القراءة من `tenants/{slug}/settings/permissions` والحفظ في الذاكرة أولاً (`managerPermissionsBySlug`) ثم محاولة `setDoc` إلى المسار نفسه (permission-denied متوقعة حالياً).
- **self-checks:** `js/branding/self-check.mjs` أصبح **121 ناجح، 0 فاشل**؛ `js/admin/self-check.mjs` **112 ناجح، 0 فاشل**؛ `js/manager/self-check.mjs` (جديد) يغطي 12 بنداً القبول؛ `js/templates/self-check.mjs` **62 ناجح، 0 فاشل**.
- **القواعد:** `firestore.rules` و`storage.rules` لم تُعدَّل؛ `tenants/{tenantId}/settings/permissions` و`branding/*` مقترنان في `docs/PLANNED_RULES.md`.
