# الدفعات A/B/C/G — التنفيذ الفعلي والحدود

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **القاعدة:** `main` @ `d36a01e` · **آخر commit قبل هذه الدفعة:** `3b53eb9`
> هذا المستند يفصل بين **منفّذ** و**متحقق منه** و**مُعدّ ولم يُنشر** و**غير منفّذ**.
> لا يُعدّ أي بند مكتملاً لمجرد وجود كود.

## 1. الدفعة A — الصلاحيات وتسريب البيانات والتشغيل القديم

### ما تغيّر فعلاً

1. **`GET /api/state` لم يعد يصبّ قاعدة البيانات كاملة في أي جلسة.**
   - `STATE_STORE_POLICIES` في `platform-service/server.mjs`: سياسة لكل مخزن،
     ومخزن غير معروف = **رفض افتراضي**.
   - صلاحية القراءة من صلاحيات المستخدم (`any` للمخازن الأساسية فقط).
   - تصفية الفروع من `resolveUserBranchScope` على السيرفر:
     `branchId`, `branchIds`, `optionalBranchId`, `self`.
   - حجب `costTotal/cost/profit/margin` وتكلفة بنود الفاتورة عن من لا يملك
     `reports.view` أو `accounting.view` أو `accounting.journal` أو `finance.reports.view`.
   - الحفاظ على عقد `cursor/hasMore/nextCursor/pageSize`، مع تجميع صفحات
     حتى يصل عدد المستندات المسموحة إلى `limit` أو تنتهي الصفحات (سقف 25 صفحة).
   - إضافة `branchScope` وصفي للعميل.
2. **البيع** `POST /api/v1/sales`: إذا أرسل العميل `branchId` خارج نطاقه → `403 BRANCH_FORBIDDEN`.
   وإذا لم يرسل فرعاً → يُعيَّن **الفرع الأساسي للمستخدم**، لا أول فرع في المطعم.
3. **الاسترداد** `POST /api/v1/refunds`: يُرفض قبل أي كتابة إذا كانت الفاتورة في فرع خارج النطاق.
4. **الصالة** `GET /api/v1/tables`: `branchId=all` ممنوع لغير المالك، والطلب الصريح
   لفرع خارج النطاق `403`، والافتراضي هو فرع المستخدم الأساسي.
5. **إجراءات الصالة** `POST /api/v1/tables/actions`: بعد حساب التغييرات وقبل تثبيتها،
   تُفحص كل مستندات الفروع المتغيرة عبر `findOutOfScopeChange` → `403`.
6. **المخزون** قراءةً وكتابةً: نطاق فرع السيرفر، والتحويل بين الفروع يتطلب نطاقاً على الفرعين.
7. **أوامر الشراء** قراءة/إنشاء/إرسال/استلام: نطاق فرع السيرفر.
8. **الورديات** فتح/إقفال/Z/قراءة: نطاق فرع السيرفر.
9. **القيود وميزان المراجعة**: `branchId` مقيّد بالنطاق، والافتراضي فرع المستخدم.
10. **`/api/commit` القديم**: حتى في وضع الاختبار/التوافق، يُرفض أي تغيير صريح
    على فرع خارج النطاق (`branches` نفسها + `branchId` + `branchIds`).
11. **إعادة تشغيل البيع idempotent**: فاتورة موجودة في فرع خارج النطاق ترجع
    `403 BRANCH_FORBIDDEN` قبل أي replay/conflict.
12. **صندوق الطلبات**: `GET` يرشّح الصفوف بالفرع **قبل** حساب
    `total/hasMore/nextCursor` (لا ترقيم مضلّل)، و`ack` يرفض طلباً خارج النطاق.
    الطلب بلا فرع لا يظهر لمستخدم مقيّد بفرع.
13. **مركز المالية**: تقارير `finance/summary`, `finance/transfers`,
    `finance/reports*`, `vat/summary`, `cost-centers/report` ترفض `branchId`
    خارج النطاق، والافتراضي فرع المستخدم. و`commitFinance` يفحص كل تغيير
    على مخزن مرتبط بفرع قبل التثبيت → `403 BRANCH_FORBIDDEN`.

### ما لم يتغيّر

- لم تُحذف أي شاشة أو صلاحية موجودة.
- لم يُحوّل POS/المخزون/المحاسبة إلى Web.
- `allowLegacyCommit` ما زال `false` في الإنتاج؛ الحماية إضافية لا بديل عن الإزالة.

### التحقق

- `tests/state-scope.test.mjs` (2): الكاشير يرى فرعه فقط، لا موردين/قيود/موظفين،
  والتكلفة محجوبة، والمالك يرى الكل.
- `tests/branch-routes.test.mjs` (3): البيع/الاسترداد/الصالة/المخزون/أوامر الشراء/
  الورديات/الكتابة القديمة/تقارير المالية.
- `npm test` كامل: لا فشل.

## 2. الدفعة B — مراجعة Firebase وحدود السحابة

### ما تغيّر فعلاً

1. `firestore.rules`: كل مجموعة تشغيلية (settings, branches, suppliers, recipes,
   sales, journals, customers, inventory, purchaseOrders, employees, shifts,
   loyalty, drivers, zones, coupons, auditLog, orders...) أصبحت
   `allow read: if false; allow write: if false;`.
   - بقي المسموح سحابياً: سجل المنصة/الترخيص/الأعضاء/الأجهزة، والمنيو المنشور
     `menu_versions/published`، و`public/profile`، و`branding/published`،
     وصور المنيو في Storage.
2. `storage.rules`: مسار `backups/{tenant}` أصبح **مرفوضاً قراءةً وكتابةً**.
3. `functions/index.js`: `uploadEncryptedBackup` لا يُنشأ إلا إذا
   `LAMSA_CLOUD_BACKUP === '1'`؛ وإلا يعيد `410 CLOUD_BACKUP_DISABLED`.
   الافتراضي = لا نسخ احتياطي سحابي لبيانات المطعم.
4. `functions/publishing-core.js`: توسيع حقول المنتج/القسم العامة (أحجام، إضافات،
   صور، توفر، سعرات) مع إبقاء التكلفة/المخزون خارجها.
5. **heartbeat المراقبة** لم يعد يرسل `salesToday` (رقم أعمال) ولا `pendingOps`
   (طابور تشغيل). المسموح: إصدار التطبيق، حالة الترخيص، حجم القاعدة (حد تخزين
   تجاري)، وعدد الأجهزة.

### ما لم يُنفّذ

- **لم يُنشر** أي تعديل Firebase/Functions من هذه الجلسة (ممنوع).
- `tests/rules-emulator.test.mjs` لم يُشغّل محلياً (Java غير مثبت) — 9 skip.

### التحقق

- `tests/cloud-boundary.test.mjs` (3) يثبت نص القواعد وحدود الحقول وتعطيل النسخ
  في الدالة والخدمة معاً.
- `tests/monitoring.test.mjs` (3) يثبت غياب المبيعات/الطوابير من الحمولة.
- `tests/rules-security.test.mjs` 12/12.

## 3. الدفعة C — Lamsa Desktop

### ما تغيّر فعلاً

1. **إغلاق آمن**: `before-quit` يمنع الخروج مرة واحدة، ينتظر `service.close()`
   (إغلاق SQLite)، ثم يستأنف `app.quit()`. أُضيفت معالجة `SIGINT/SIGTERM`.
2. **ترقية آمنة**: قبل أي ترقية مخطط تُنشأ نسخة `tenant.db.pre-v<old>-<ts>.bak`
   بعد `wal_checkpoint(TRUNCATE)`، ويُحتفظ بآخر 3 نسخ.
3. **الترحيلات ذرّية**: كل ترحيل داخل `BEGIN IMMEDIATE` + `COMMIT` أو `ROLLBACK`.
4. **`busy_timeout = 5000`** لتقليل فشل القراءة/النسخ المتزامن.
5. **طابعة النظام**: نوع اتصال جديد `system` يستخدم `Out-Printer` على ويندوز
   و`lp` على Linux/macOS. مُفعّل في Desktop فقط؛ السحابة ترفضه.
6. **المثبّت**: `AppName=Lamsa Desktop`، أيقونة `SetupIconFile`،
   `CloseApplications=yes`، اختصارات Start Menu وسطح المكتب باسم Lamsa Desktop،
   مع بقاء AppId ومسار البيانات (`%LOCALAPPDATA%\Lamsa Desktop\data`) كما هو
   للحفاظ على بيانات الترقية.
7. **حزمة Desktop** تستثني `menu-admin` و`js/menu-admin` (لوحة سحابية لا تُشحن محلياً)،
   وتُبنى بـ asar، وإصدار الحزمة/المثبّت موحّد `3.0.0`.
8. **حد الأجهزة على الجلسة التلقائية**: `POST /api/local/session` يرفض
   `403 LIMIT_EXCEEDED` إذا تجاوز عدد الأجهزة النشطة حد الخطة. الجهاز الملغى
   لا يُعاد إنشاؤه محلياً؛ إعادة التفعيل من المنصة فقط.
9. **`docs/DESKTOP_APP.md`** حُدّث ليطابق الترخيص الموقّع ومسار البيانات الحقيقي
   `<dataDir>/<tenantId>/tenant.db` واسم المثبّت.

### ما لم يُنفّذ / يحتاج جهازاً

- **لم يُبنَ مثبّت Windows هنا** (بيئة Linux بلا Inno Setup/Windows). الملفات جاهزة
  لكن لا ادعاء بأن `Lamsa-Setup-*.exe` أُنتج أو ثُبّت.
- لم تُختبر طابعة USB/حرارية حقيقية، ولا إعادة التشغيل بعد انقطاع كهرباء.
- لم يُختبر التحديث فوق تثبيت قديم فعلي على Windows.

### التحقق

- `tests/desktop-print.test.mjs` (3): طابعة النظام، إغلاق آمن/أيقونة/اختصارات،
  نسخة أمان وذرّية الترحيل.
- `tests/windows-packaging.test.mjs` 5/5 (ثابت AppId، لا حذف بيانات، لا أسرار).

## 4. الدفعة G — Lamsa Electronic Menu المستقل

### ما تغيّر فعلاً

1. **نواة مستقلة** `functions/menu-admin-core.js`:
   - تطبيع أقسام/أصناف/أسعار/أحجام/إضافات/صور/ساعات/لغات/هوية/قالب/SEO/نطاق.
   - بناء كتالوج عام متوافق مع `r/` + بصمة SHA-256.
   - **لا يحتفظ بالتكلفة أو المخزون** حتى لو أرسلهما العميل.
2. **خدمة سحابية مستقلة** `functions/menu-admin-service.js` (قابلة للاختبار بلا Firebase SDK) + غلاف callables في `functions/menu-admin.js`:
   - `menuAdminGet`, `menuAdminSave`, `menuAdminPublish`, `menuAdminVersions`.
   - تتحقق من Firebase Auth + عضوية `tenants/{slug}/members/{uid}` + دور
     owner/manager أو `menu.manage`، **بلا فحص ترخيص**.
   - المسودة في `tenants/{slug}/menuAdmin/draft` (سحابة).
   - النشر يكتب `menu_versions/published` + `public/profile` + `branding/published`
     فقط، ويؤرشف النسخة السابقة.
3. **لوحة إدارة مستقلة** `menu-admin/index.html` + `js/menu-admin/app.js`:
   - تسجيل دخول Firebase Auth + slug المطعم.
   - أقسام/أصناف/أحجام/إضافات/صور (رفع Storage)/هوية/ساعات/لغات/SEO/نطاق.
   - حفظ مسودة، نشر، نسخة حالية، QR وتنزيله، فتح المنيو العام.
   - لا تستدعي أي API محلي ولا SQLite.

### ما لم يُنفّذ / يحتاج نشراً

- **لم يُنشر** `menuAdmin*` ولا `menu-admin/` إلى Firebase (ممنوع).
- لم يُختبر تسجيل دخول حقيقي ولا رفع صورة على مشروع Firebase فعلي.
- لا محرر سحب/إفلات متقدم، ولا استيراد Excel، ولا جدولة نشر.
- النطاق المخصص يُحفظ كبيانات؛ ربط DNS/شهادة يتم خارج هذه الجلسة.

### التحقق

- `tests/menu-admin.test.mjs` (5): تطبيع، نشر، حذف حقول التشغيل، استقلال الخدمة،
  وفرض العضوية/الصلاحية والنشر بلا ترخيص عبر Firestore وهمي.
- `tests/cloud-boundary.test.mjs`: حدود الحقول العامة.

## 5. الحالة النهائية المختصرة

| الأمر | النتيجة |
|---|---|
| `npm test` | **518 اختباراً · 509 ناجح · 0 فشل · 9 skip** |
| `npm run check` | **15/15** |
| `npm run smoke` | **29/29** |
| `npm run pwa:check` | متزامن · 89 أصلاً · `6c7932269d36` |
| Firebase deploy | **لم يُنفّذ** |
| Windows installer build | **لم يُنفّذ** (بيئة Linux) |
| Physical printer test | **لم يُنفّذ** |

## 6. ما تبقّى بصراحة

- Batch D: تعميق قيود المخزون/المالية (FIFO، إقفال سنة، maker-checker).
  (تمت إضافة فرض الفرع على كل كتابة مالية عبر `commitFinance`.)
- Batch E: تمت إضافة إعادة تفعيل الأجهزة (PATCH /api/devices {reactivate:true})
  مع فرض حد الخطة وواجهة في الإعدادات؛ يبقى اختبار طابعة USB/حرارية حقيقية
  واكتشاف الطابعات وESC/POS عربي.
- Batch F: control plane UI للأجهزة/التراخيص على السحابة، وتجربة تنشيط/إلغاء حقيقية.
- Batch H: UX/reports/تحليلات إضافية.
- نشر Firebase/Functions، إنشاء مثبّت ويندوز، واختبار جهاز/طابعة فعلي — تتطلب إذناً وبيئة Windows.
