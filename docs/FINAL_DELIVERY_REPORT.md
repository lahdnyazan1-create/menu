# تقرير التسليم النهائي — Lamsa Desktop / Control Plane / E-Menu

> **الفرع:** `arena/99270195-menu` · **PR:** [#32](https://github.com/lahdnyazan1-create/menu/pull/32) (مفتوح، غير مدموج)
> **التاريخ:** 2026-12-21 · **آخر تحقق محلي:** `npm test` 536 / 527 ناجح / 0 فاشل / 9 متخطى
> **آخر تحقق CI:** Build desktop (Windows) run `52992710218` ✅ · security-rules/emulator ✅
>
> **حالات الاستخدام في هذا التقرير:**
> **Implemented** = موجود وموصول · **Verified** = نُفّذ فعلياً بدليل ·
> **Prepared** = جاهز لكن لم يُثبَّت/يُنشر · **Blocked** = يحتاج جهازاً/بيئة/موافقة ·
> **Not done** = غير منفّذ.
>
> **لا يعني أي بند «Verified» أنه مجرّب إنتاجياً على جهاز المطعم.**

---

## 1. ما الذي تغيّر فعلاً؟

### 1.1 Desktop كمنتج مستقل (لا Vite/لا localhost كواجهة ويب)

- `desktop/server-host.mjs` أصبحت **الخدمة الخلفية الحقيقية**: SQLite، ترخيص،
  TLS، قفل نسخة واحدة، `runtime.json`، إيقاف لطيف يغلق SQLite.
- `desktop/main.js` نافذة Electron + Tray. إغلاق النافذة لا يوقف الخدمة،
  والإيقاف صريح من Tray.
- **مشرف `--watchdog`** (جديد): يبدأ مع Windows عبر Startup، يطلق
  `server-host.mjs` تحت `ELECTRON_RUN_AS_NODE`، ويعيد تشغيله عند التوقف
  غير الطبيعي (backoff، سقف محاولات).
- `powerMonitor` يتعامل مع النوم/الاستئناف بإعادة فحص الخدمة.
- المثبّت لا يبدأ الخدمة من عملية مثبّت مرتفعة الصلاحيات (لتجنّب كتابة
  بيانات تحت حساب Administrator خاطئ)؛ Startup للمستخدم يشغّلها عند الدخول.

### 1.2 ثقة الشبكة (LAN) — لم تعد شهادة ذاتية فقط

- **بصمة CA** = SHA-256 لشهادة CA (DER/hex) تُوضع في QR و`runtime.json`.
- **بصمة مفتاح الهوية** (`caKeyFingerprint`/`kp`) تُوضع في QR أيضاً.
- `POST /api/local/identity` يوقّع تحدياً عشوائياً بمفتاح CA الخاص، ويعيد
  المفتاح العام. المتصفح يتحقق من:
  1. بصمة شهادة CA المطابقة لـQR،
  2. أن المفتاح المقدَّم هو المفتاح المثبّت في QR،
  3. توقيع التحدي.
- `POST /api/local/pair/claim` يرفض بصمة شهادة غير مطابقة
  (`409 CA_FINGERPRINT_MISMATCH`) أو مفتاحاً غير مطابق
  (`409 CA_KEY_FINGERPRINT_MISMATCH`).
- كل دخول LAN لاحق يعيد التحقق من المفتاح/التوقيع **قبل** إرسال كلمة المرور.
- زر «مسح الثقة وإعادة الإقران» يمسح اعتماد الجهاز فقط، لا SQLite.
- عند تغيّر IP: مراقب كل 30 ثانية، تجديد شهادة TLS بنفس CA، `reloadTls`
  دون إعادة تشغيل، وتحديث `runtime.json`.
- عند بقاء أقل من 14 يوماً من CA: **تدوير CA** وتحديث الهوية حياً؛
  الأجهزة القديمة يجب أن تعيد تثبيت CA وإعادة الإقران.

### 1.3 البناء والتوزيع

- `.github/workflows/build-desktop.yml` يثبّت Inno Setup 6.7.1 (مع
  `Arabic.isl`)، يبني `Lamsa-Setup-3.0.0.exe`، يرفعه كأثر وكـrelease.
- تم إصلاح ترميز `build-installer.ps1` إلى UTF-8 مع BOM (PowerShell 5.1
  كان يقرأ العربية كـANSI ويفشل).
- CI run `52992710218` نجح: المثبّت `Lamsa-Setup-3.0.0.exe` بحجم
  **117,031,157 بايت**، والنسخة المحمولة **164,300,221 بايت**.

---

## 2. الأنظمة الثلاثة: ما هو مكتمل فعلاً؟

| النظام | الحالة | ما يمكن قوله بثقة |
|---|---|---|
| **A. Lamsa Desktop** | 🟡 Implemented + Node Verified + Installer Built | خدمة SQLite محلية، ترخيص، TLS/CA، إقران، نسخ/استعادة، إيقاف لطيف، Startup مع مشرف. المثبّت مبني في CI. **لم يُثبَّت/يُشغَّل GUI على Windows.** |
| **B. Control Plane** | 🟡 Implemented / Prepared / Not deployed | شاشات وخطط/تراخيص/أجهزة/فواتير/تدقيق في `js/platform` و`functions/platform`، وقيود Firestore. **لم تُنشر Functions/Firebase.** |
| **C. E-Menu** | 🟡 Implemented / Not deployed | لوحة `menu-admin` مستقلة (Firebase Auth/Firestore/Storage)، منيو عام `/r/`، QR/SEO/هوية/ساعات/لغات/نشر. **لا تعمل بلا نشر سحابي**، ولا تحتاج Desktop أو ترخيصاً. |

**لا يوجد نظام «مكتمل 100%»** بالمفهوم الإنتاجي؛ الموجود كود واختبارات وبناء
مثبّت، مع غياب التثبيت/النشر/الأجهزة الحقيقية.

---

## 3. هل Desktop قابل للتثبيت؟

**نعم من ناحية وجود مثبّت Windows مبني:** CI أنتج
`Lamsa-Setup-3.0.0.exe` ورفعه في release `desktop-v1.0.0`.

**لكن لا يمكن ادعاء أن التثبيت مجرّب:**
- لم يُثبَّت الملف على Windows في هذه البيئة.
- UAC، SmartScreen/Defender، إنشاء اختصار Startup، فتح المنفذ 8787،
  وتشغيل الخدمة بعد إعادة تشغيل Windows: **Blocked/غير مختبَرة**.
- المثبّت غير موقّع بشهادة code-signing؛ قد يظهر تحذير SmartScreen.

---

## 4. أين تُخزَّن قاعدة البيانات؟

```text
%LOCALAPPDATA%\Lamsa Desktop\data\
  <tenantId>\tenant.db          ← SQLite (WAL) — المصدر الوحيد
  <tenantId>\backups\           ← نسخ محلية
  desktop-device-key.txt        ← مفتاح جهاز سطح المكتب
  runtime.json                  ← المنفذ/العناوين/البصمات/رمز الإيقاف
  tenant-config.json            ← الترخيص الموقّع (Ed25519)
  tls\cert.pem, key.pem         ← شهادة الخادم ومفتاحه
  tls\ca-cert.pem, ca-key.pem   ← CA المحلية (الخاص يبقى هنا فقط)
  server.lock                   ← نسخة واحدة
  desktop.log / server.log      ← السجلات
```

لا يصل المتصفح على LAN إلى SQLite مباشرة؛ كل الطلبات تمر عبر Local API.
لا تُحذف البيانات عند إلغاء تثبيت التطبيق.

---

## 5. ما الذي يصل إلى السحابة؟

**يصل (مسموح):**
- حسابات/ملفات المطاعم التجارية، الخطط، التراخيص، الاشتراكات، الأجهزة
  (IDs/حالة)، الفواتير التجارية، سجل التدقيق.
- **بيانات المنيو الإلكتروني** المنشورة: أقسام/أصناف/صور/أسعار/خيارات/
  أحجام/هوية/ساعات/SEO، ونسخة `public/profile`.
- طلبات Online العامة عبر مسارها المخصص (Function) — ليست بيانات POS.

**لا يصل (ممنوع ومُغلق):**
- مبيعات، فواتير POS، قيود، مخزون، موردون، عملاء، ورديات، رواتب،
  تقارير تشغيلية، أو أي جدول SQLite تشغيلي.
- نسخ احتياطي سحابي: `cloudBackupEnabled = () => false`، وكل
  `upload/download` يعيد **410 `CLOUD_BACKUP_DISABLED`**، بلا أي متغير
  بيئة يفعّله.
- قواعد Firestore تمنع قراءة/كتابة المجموعات التشغيلية، و`ops` المحلي
  هو المصدر.

---

## 6. كيف يعمل الترخيص؟

1. المالك يصدر **إعداد مطعم موقّعاً** بمفتاح المنصة **Ed25519** الخاص
   (خارج جهاز المطعم).
2. التطبيق/الخدمة يحمل فقط `platform-public.pem` ويتحقق من التوقيع
   محلياً (`platform-service/config.mjs`).
3. الإعداد يحتوي: `tenantId`، الخطة، الميزات، الحدود، بداية/نهاية
   الترخيص، `graceDays`، الحالة.
4. الحالة تُحسب محلياً: نشط/تجربة/سماح/منتهٍ/موقوف.
5. عند الانتهاء: **الكتابة تتوقف، القراءة والنسخ تبقى**؛ لا حذف للبيانات.
6. لا يوجد مفتاح خاص في المستودع أو التطبيق. لا يوجد ترخيص افتراضي
   ثابت، ولا كلمة مرور مالك ثابتة (كلمة المالك الأولى عشوائية).
7. إعادة التحقق السحابي اختيارية عبر وكيل ترخيص HMAC إذا ضُبط
   `LAMSA_LICENSE_URL/SECRET`؛ غير منشور افتراضياً.
8. Local API يرفض الإقران/الكتابة عند غياب ترخيص فعّال.

---

## 7. كيف يعمل المنيو الإلكتروني المستقل؟

- الواجهة العامة: `/r/{slug}` — تقرأ **المنشور فقط**
  (`menu_versions/published`, `branding/published`, `public/profile`).
- لوحة الإدارة: `/menu-admin/` — تسجيل دخول Firebase Auth بعضوية
  المطعم؛ لا تحتاج Desktop، ولا SQLite، ولا ترخيص.
- تشمل: أقسام/أصناف/صور/أسعار/خيارات/أحجام/إتاحة/ساعات/لغات/هوية/
  قوالب/QR/SEO/نشر.
- النشر إلى السحابة عمل مستقل؛ لا يمنح أي صلاحية على بيانات POS.
- **غير منشورة حالياً**؛ شغّلها يحتاج Firebase project/Auth/Firestore/
  Storage وHosting. لا Firebase deploy في هذه الجولة.

---

## 8. الميزات المقيدة بالخطة (Plan-gated)

- المصدر: `js/platform/plans.js` و`js/platform/catalog.js`.
- الخطط: `trial`, `starter`, `growth`, `pro`, `enterprise`.
- حدود: `products`, `branches`, `users`, `devices`, `monthlyOrders`,
  `storageMb` — تُفحص بخادم (`ensureCapacity`/`limitFor`).
- ميزات محجوبة/مفعّلة حسب الخطة: `digitalMenu`, `onlineOrders`,
  `kitchenDisplay`, `tableOrdering`, `pos`, `sales`, `discounts`,
  `payments`, `inventory`, `purchasing`, `recipes`, `wasteCount`,
  `accounting`, `vat`, `reports`, `analyticsPro`, `loyalty`, `coupons`,
  `staffManagement`, `delivery`, `drivers`, `branches`, `customDomain`,
  `aiAssistant`, `auditLog`, `customRoles`, `backups`, `apiAccess`.
- `enterprise` = كل الميزات. لا يمكن تفعيل ميزة غير مشتراة بتعديل محلي
  لأن الإعداد موقّع.
- ملاحظة: اسم `cloudSync` في الخطط يعني وضع التخزين/الربط، وليس مزامنة
  بيانات تشغيلية؛ لا يوجد مسار يرفع POS إلى السحابة.

---

## 9. الأدلة والاختبارات

```text
npm test          536 إجمالاً / 527 ناجح / 0 فاشل / 9 متخطى
npm run check     15/15
npm run smoke     29/29
npm run pwa:build 89 أصلاً — إصدار 0968537b39c2
```

اختبارات جوهرية:
- `desktop-server-host` / `desktop-background-server`: TLS، قفل، runtime،
  توقيع هوية CA، إغلاق SQLite.
- `local-pairing` (2): بصمة CA/مفتاح، رفض المطابقة، إثبات الهوية،
  تعطيل الإقران بلا مفتاح.
- `server-identity` (6): تحقق المتصفح من البصمة والمفتاح والتوقيع،
  ورفض المفتاح المختلف.
- `windows-packaging` (6): ثابت AppId، عدم حذف البيانات، UTF-8/BOM،
  Startup `--watchdog`، CI يبني Inno.
- `service-devices`, `devices-ui`, `backup-cloud` (410), `rules-security`,
  `cloud-boundary`, `licensing-*`, `config-signing`.

CI:
- Build desktop #32 (run `52992710218`) ✅ — مثبّت فعلي.
- security-rules/emulator ✅.

---

## 10. مُنفّذ لكن غير منشور / غير مثبّت

| البند | الحالة |
|---|---|
| مثبّت Windows `Lamsa-Setup-3.0.0.exe` | CI بناه؛ **لم يُثبَّت** |
| نسخة محمولة zip | CI بناها؛ **لم تُشغَّل على Windows** |
| Control Plane (Firebase Functions/Hosting) | كود/اختبارات؛ **لم يُنشر** |
| E-Menu (Firebase) | كود/اختبارات؛ **لم يُنشر** |
| وكيل الترخيص السحابي | كود؛ يحتاج endpoint/secret ونشر |
| ربط النشر من Desktop | كود؛ يحتاج `LAMSA_PUBLISH_URL/SECRET` |
| خدمة Windows SCM قبل تسجيل الدخول | غير منفّذة؛ Startup + مشرف فقط |
| التوقيع الرقمي للمثبّت (code signing) | غير منفّذ |

---

## 11. ما لم يُنفّذ / يحتاج جهازاً أو موافقة

- **Windows:** تثبيت فعلي، UAC، Defender/SmartScreen، إعادة تشغيل،
  ترقية إصدار فوق بيانات موجودة، فحص Startup/المنفذ.
- **الأجهزة:** CA على Android/iOS/Windows حقيقي، متصفح حقيقي، طابعة
  حرارية، درج نقد، باركود، شاشة لمس، KDS.
- **الشبكة:** تغيّر IP فعلي، DHCP، جدار حماية، تدوير CA على تركيب قديم.
- **السحابة:** نشر Firebase/Functions، Storage/Auth حقيقي، دومين،
  نسخ احتياطي سحابي (ممنوع)، بوابة دفع.
- **المالية:** تحقق سلوكي يدوي للآجل/الدفعات، تدقيق بيانات تاريخية
  (يحتاج موافقة)، محرك رواتب كامل، تعدد عمليات على SQLite (R-13).
- **البيانات:** Backfill فواتير آجلة تاريخية (يحتاج موافقة)، فتح XLSX
  فعلياً في Excel، قياس أداء على بيانات كبيرة.

---

## 12. الحدود والادعاءات المسموحة

**يمكن الادعاء:**
- Desktop أصبح خدمة محلية حقيقية بـSQLite وTLS وترخيص، وليس Vite/localhost.
- الإقران LAN محمي ببصمة شهادة + مفتاح هوية + توقيع تحدٍّ.
- لا نسخ سحابي ولا بيانات تشغيلية إلى Firebase؛ القيود مُختبرة.
- الترخيص Ed25519 محلي، والمفتاح الخاص غير موجود في التطبيق.
- E-Menu مستقل عن Desktop/الترخيص في التصميم والاختبارات.
- CI ينتج مثبّت Windows فعلياً.

**لا يمكن الادعاء:**
- أن المثبّت «مُجرَّب» أو أن التطبيق يعمل على Windows/طابعة حقيقية.
- أن Control Plane أو E-Menu «منشوران» أو «جاهزان للإنتاج».
- أن كل السيناريوهات المالية/الضريبية «متحققة يدوياً».
- أن النظام «مكتمل 100%».

---

## 13. الخطوة التالية

1. تثبيت `Lamsa-Setup-3.0.0.exe` على Windows 10/11 اختباري كمسؤول.
2. اختبار Startup/إعادة التشغيل، فتح 8787، الترخيص، إقران جهاز LAN،
   تثبيت CA، ثم تغيير IP وتجديد الشهادة.
3. اختبار إغلاق النافذة + بقاء الخدمة + إيقافها من Tray + إعادة تشغيل
   Windows.
4. تجربة طابعة/درج نقد إن وُجدت.
5. عند الموافقة: نشر Control Plane/E-Menu في staging، ثم اختبارات
   القبول قبل أي إنتاج.
