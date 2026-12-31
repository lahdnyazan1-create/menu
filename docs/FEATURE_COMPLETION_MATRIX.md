# مصفوفة اكتمال الميزات (Feature Completion Matrix)

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **آخر commits:** `b24b960` (تعليق/خيارات/حركة نقدية) وما بعده في PR #33 · الأساس المدموج `e79c48f`
> **CI:** Build desktop #32 نجح (run `52992710218`) وبني `Lamsa-Setup-3.0.0.exe` (117MB) ورفعه كأثر/release.
> **تعريف الحالات:**
> - **Implemented** = الكود موجود وموصول، و`node --check`/الاختبارات ذات الصلة تمر.
> - **Verified** = نُفّذ فعلياً في بيئة الاختبار (Node/HTTP/متصفح محاكى) مع دليل.
> - **Prepared** = الملف/السكربت جاهز لكن لم يُبنَ أو يُثبَّت في بيئته الحقيقية.
> - **Blocked** = يحتاج جهازاً/Windows/شبكة/نشراً أو موافقة، ولا يُعدّ مكتملاً.
>
> لا تعني ✅ في هذا الملف أن الميزة «مجرّبة إنتاجياً». كل صف يذكر الدليل والحد.

## 1. الأنظمة الثلاثة (المعمارية الملزمة)

| النظام | الحالة | ما هو موجود فعلاً | ما ينقص / الحد |
|---|---|---|---|
| **A. Lamsa Desktop** | 🟡 Implemented / Prepared | Electron shell + `desktop/server-host.mjs` كخدمة مستقلة، SQLite محلية، Tray، إقران QR، TLS/CA، ترخيص موقّع، نسخ محلي، إيقاف لطيف | لم يُشغّل Electron GUI (تعذّر تنزيل binary)، لم يُبنَ مثبّت Windows، لا Windows Service، لا اختبار طابعة/جهاز حقيقي |
| **B. Lamsa Control Plane** | 🟡 Implemented / Blocked | `js/platform/*`, `functions/platform/*`, `platform/index.html`, Firebase rules، خطط/تراخيص/أجهزة/فواتير/تدقيق | لم يُنشر Firebase/Functions؛ لا بوابة دفع؛ لا staging؛ بعض شاشات الأجهزة السحابية ناقصة |
| **C. Lamsa E-Menu** | 🟡 Implemented / Blocked | `menu-admin/`, `js/menu-admin/app.js`, `r/`, النشر/الـQR/SEO/الهوية/الساعات/اللغات | يعتمد Firebase Auth/Firestore/Storage؛ لم يُنشر؛ لا اختبار نشر حقيقي |
| **الفصل بين A وC** | ✅ Verified (rules/tests) | المنيو المنشور فقط يصل للسحابة؛ لا مبيعات/مخزون/قيود/أجهزة تشغيلية | ربط النشر من Desktop يحتاج `LAMSA_PUBLISH_URL/SECRET` ولم يُجرّب |

## 2. مراحل البناء

| المرحلة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| R0 — فحص وخط أساس | ✅ Verified | `TEST_REPORT`, `git status`, فحوص الجولة | — |
| R1 — هوية التثبيت | ✅ Verified | `tenant-identity` (6)، SQLite `meta.tenant_id` | — |
| R2 — ترخيص إلزامي | ✅ Verified (Node) | `desktop-license` (5)، `licensing-*` | تحقق على تثبيت Windows |
| R3 — إغلاق الكتابة السحابية | ✅ Verified | `rules-security` (11)، `cloud-boundary` | — |
| R4 — توقيع/ترقيم الطلبات | ✅ Verified | `order-delivery` (7)، `order-inbox-v1` | — |
| R5 — idempotency ووكيل الترخيص | ✅ Verified | `outbox-v1`، `license-worker` | — |
| R6 — حذف مسار الكتالوج القديم | ✅ Verified | `rules-security` R6 | — |
| R7 — واجهة الأجهزة | ✅ Verified (Node/UI) | `devices-ui`, `service-devices` | لا واجهة منصة سحابية كاملة للأجهزة |
| R8 — تكلفة صفرية | ✅ | `ZERO_COST_ARCHITECTURE` | — |
| R9 — مثبّت ويندوز | 🟡 Build Verified (CI) | `windows-packaging` (6)، CI run `52992710218` بنى `Lamsa-Setup-3.0.0.exe` | لا UAC/Defender/تثبيت/تشغيل فعلي على Windows |
| R10 — بوابات وتوثيق | ✅ Verified | `npm test` 544/535/0/9، `check` 15/15، `smoke` 34/34 | staging |
| R11 — SaaS والمطاعم | 🟡 Implemented / Blocked | `platform-saas`, `platform-console-saas` | لا نشر؛ لا مزامنة فروع ثنائية |
| R12 — لوحة المنصة | 🟡 Implemented / Blocked | `platform-console`؛ Firebase emulator tests | لا staging/نشر |

## 3. Desktop والتشغيل المحلي

| الميزة | الحالة | الدليل | الحد |
|---|---|---|---|
| نافذة Electron أصلية | 🟡 Prepared | `desktop/main.js` | لم تُشغّل في البيئة |
| خدمة خلفية مستقلة عن النافذة | ✅ Verified (Node) | `desktop-background-server` (3) | ليست Windows Service |
| بدء مع Windows | 🟡 Prepared | Startup shortcut `--watchdog` في `Lamsa.iss` | يبدأ عند تسجيل الدخول لا قبلها؛ لم يُختبر |
| البقاء بعد إغلاق النافذة | ✅ Implemented | Tray + `window-all-closed` يبقي الخدمة | يحتاج اختبار Windows GUI |
| إيقاف صريح «إيقاف خدمة المطعم» | ✅ Verified (Node) | `/api/local/shutdown` + `local-shutdown` | — |
| نسخة واحدة لكل قاعدة بيانات | ✅ Verified | `server.lock`, `acquireServerLock` | — |
| إعادة تشغيل/تعافٍ | 🟡 Implemented | مشرف `--watchdog` يعيد تشغيل العملية + watchdog الواجهة + `powerMonitor.resume` | لم يُختبر على Windows فعلياً؛ `--server` وحده بلا مشرف |
| النوم/الاستئناف | 🟡 Implemented | `powerMonitor` يفحص ويعيد التشغيل | لم يُختبر على Windows فعلياً |
| SQLite محلية | ✅ Verified | `platform-service/db.mjs`, `desktop-server-host` | — |
| نسخة/استعادة محلية | ✅ Verified | `backup-v1`, `backup-cloud` (410 للسحابة) | تمرين إنتاجي |
| ترقية تحفظ البيانات | 🟡 Prepared | Inno `[Files]` لا يمس `%LOCALAPPDATA%` | لم تُبنَ/تُجرّب ترقية فعلية |
| أيقونة/اختصار/Start Menu | 🟡 Build Verified (CI) | `[Icons]`, `icon.ico`؛ المثبّت 117MB في Release | لم يُثبَّت على جهاز |
| ثقة TLS/CA | ✅ Verified (Node) | `desktop-background-server`؛ `certificateFingerprint`؛ `identity` | تثبيت CA على أجهزة حقيقية غير مختبَر |
| تجديد شهادة بعد تغيّر IP | ✅ Verified (Node) | `ensureTlsMaterial`, `reloadTls`, مراقب 30ث | لا اختبار شبكة حقيقية |
| تدوير CA قرب الانتهاء | ✅ Verified (Node) | `caRotated` + `updateIdentity` + اختبار الإقران | إعادة إقران ميدانية |
| إقران جهاز + بصمة + توقيع تحدٍّ | ✅ Verified | `local-pairing`, `server-identity`, `desktop-background-server` | متصفح/جهاز حقيقي |
| حماية من خادم مزيّف | ✅ Verified | مقارنة SHA-256 للشهادة + تثبيت مفتاح الهوية (`kp`) + توقيع RSA-SHA256 + منع submit | شبكة معادية حقيقية |
| ترخيص Ed25519 محلي | ✅ Verified | `config-signing`, `desktop-license` | مفتاح إنتاجي/نشر |
| ترخيص منتهٍ لا يحذف البيانات | ✅ Verified | `licensing-heartbeat`, `local-service` | — |
| حدود الخطة (أجهزة/مستخدمون/فروع…) | ✅ Verified | `service-limits`, `devices-ui` | — |
| طابعات/أجهزة طرفية | 🟡 Implemented | `desktop-print`, `print-integrity` (محاكي) | لا طابعة/درج نقد فعلي |

## 4. الأمان والحدود

| الميزة | الحالة | الدليل |
|---|---|---|
| Deny-by-default + RBAC | ✅ Verified | `service-security`, `branch-acl-sse`, `roles` |
| نطاق الفروع من الخادم لا العميل | ✅ Verified | `branch-acl-sse`, `state-scope` |
| جلسات/تدوير مفاتيح/إلغاء أجهزة | ✅ Verified | `service-devices`, `devices-ui` |
| CSRF/Host/CORS/الحدود | ✅ Verified | `service-security`, `auth-rate-limit` |
| لا بيانات تشغيلية إلى Firebase | ✅ Verified | `rules-security`, `cloud-boundary`, قواعد `allow read: false` |
| لا نسخ سحابي إطلاقاً | ✅ Verified | `cloudBackupEnabled = () => false`; `backup-cloud` 410 |
| المفتاح الخاص للترخيص خارج التطبيق | ✅ Verified | `config-signing`; `platform-public.pem` فقط |
| بصمة/توقيع الهوية على LAN | ✅ Verified | `server-identity` (6), `local-pairing` (2) |
| Rate limit لطلبات توقيع الهوية | ✅ Implemented | 60/دقيقة/IP؛ لا اختبار حِمل |

## 5. المالية والمخزون والعمليات

| الميزة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| بيع خادمي v1 + idempotency | ✅ Verified | `local-sales-v1` | — |
| POS: أحجام/إضافات/تعليق/استئناف | ✅ Verified (Node/jsdom) | `local-sales-v1` (تسعير خيارات)، `browser-smoke` (تعليق/دفع) | تعليق مشترك بين الأجهزة غير منفّذ |
| POS: دفع مختلط | 🟡 Partial | دفعتان في الواجهة؛ السيرفر يقبل 8 | واجهة 3+ دفعات |
| مخزون/شراء/وصفات | ✅ Verified | `inventory|purchasing|recipes-v1` | جرد فعلي |
| محاسبة/ضريبة/قيود | ✅ Verified | `accounting|vat-v1`, `ledger` | اعتماد محاسب |
| آجل العملاء (حد/شروط/استحقاق) | 🟡 Implemented | `credit-api`, `credit-terms`, `BATCH_01` | تحقق سلوكي يدوي؛ توزيع الدفعات قيود متعددة |
| مستحقات الموردين وأعمار FIFO | 🟡 Implemented | `purchasing-v1` | ربط الخصم باستلام محدد |
| سلف موظفين | ✅ Verified | `advances-fees`, `advances-api` | — |
| رواتب أساسية (كشف/خصم سلف/صرف) | ✅ Verified | `payroll`, `payroll-api` | ضرائب/تأمينات/حضور/صرف جزئي |
| رسوم/تكاليف | ✅ Verified | `fees`, `views` | عكس مخصص R-15 |
| تقارير/XLSX/مقارنات | ✅ Verified | `reports`, `BATCH_06` | فتح الملف في Excel فعلياً |
| KDS/صالة/حجوزات | 🟡 Implemented / Verified (Node) | `kitchen-unified`, `tables-api`, SSE وطباعة محطات | شاشة/شبكة/طابعة حقيقية |
| وردية وإيداع/سحب نقدي | ✅ Verified (API/Node) | `cash-v1` + `POST /api/v1/shifts/:id/cash` + زر POS | درج نقد فعلي |

## 6. المنصة السحابية والمنيو

| الميزة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| مطاعم/خطط/اشتراكات | ✅ Implemented | `platform-saas`, `platform-core` | لا نشر |
| تراخيص موقّعة/تجديد/سماح | ✅ Implemented | `licensing-v1`, `license-worker` | لا نشر Functions |
| أجهزة (تسجيل/إلغاء/إعادة/تدوير) | ✅ Implemented | `service-devices`, `devices-ui` | UI سحابي ناقص |
| فواتير/مدفوعات | 🟡 Implemented | `platform-saas` | لا بوابة دفع |
| تدقيق المنصة | ✅ Implemented | `platform-console` | لا تصدير |
| منيو مستقل (أقسام/أصناف/صور/أسعار/خيارات/أحجام) | 🟡 Implemented | `menu-admin.test` | لا نشر/اختبار Storage حقيقي |
| ساعات/لغات/هوية/قوالب/QR/SEO | 🟡 Implemented | `js/menu-admin/app.js` | لا اختبار متصفح فعلي على دومين |
| تحليلات منيو | 🟡 Partial | لوحة المنصة/الطلبات | لا تحليلات زيارات كاملة |
| نشر من Desktop (بيانات منشورة فقط) | 🟡 Implemented | `publishing-agent`, `MENU_PUBLISHING` | يحتاج إعداد URL/secret |
| منيو بلا Desktop/ترخيص | ✅ Verified (rules/design) | `rules-security`, `public-profile` | لا نشر سحابي |

## 7. البوابات الأخيرة

```text
npm test          544 إجمالاً / 535 ناجح / 0 فاشل / 9 متخطى
npm run check     15/15
npm run smoke     34/34
npm run pwa:build يعاد توليده بعد تغييرات PR #33
```

> الأرقام أعلاه من آخر تشغيل في هذه الجولة. أي تغيير لاحق في الكود يستلزم
> إعادة التشغيل قبل اعتمادها.

## 8. ما لم يُنفَّذ أو يحتاج جهازاً/موافقة

| البند | الحالة | السبب |
|---|---|---|
| تثبيت `Lamsa-Setup-3.0.0.exe` | 🟡 Build ✅ / ⛔ Install | CI بنى المثبّت ورفعه؛ UAC/Defender/تشغيل يحتاج جهازاً |
| تشغيل Electron GUI/Tray فعلياً | ⛔ Blocked | تعذّر تنزيل Electron binary |
| Windows Service قبل تسجيل الدخول | ❌ Not done | الحالي Startup shortcut فقط |
| اختبار CA على Android/iOS/Windows حقيقي | ⛔ Blocked | يحتاج أجهزة وشبكة |
| طابعة/درج نقد/باركود فعلي | ⛔ Blocked | محاكي فقط |
| نشر Firebase/Functions | ⛔ Blocked | لا نشر إنتاجي بلا موافقة/خطة |
| بوابة دفع/فواتير حقيقية | ❌ Not done | خارج النطاق |
| Backfill فواتير آجلة تاريخية | ⛔ Blocked | يحتاج موافقة ومصالحة |
| تعدد عمليات على نفس SQLite | ❌ Not proven | R-13 |
| ضرائب/تأمينات/حضور الرواتب | ❌ Not done | R-14 (الأساس منفّذ) |
| فتح XLSX في Excel فعلياً | ⛔ Blocked | لا Office في البيئة |
| اختبار حِمل/أداء على بيانات كبيرة | ❌ Not done | R-11 |

## 9. الحكم

- **الأنظمة الثلاثة موجودة كهيكل وكود عامل**، لكن **ليست منشورة/مثبّتة إنتاجياً**.
- **Desktop** هو الأقرب: خدمة خلفية وSQLite وترخيص وإقران آمن ونسخ محلي مختبرة في Node.
- **Control Plane** و**E-Menu** كود واختبارات، لكن نشرهما السحابي وStorage/Auth الحقيقي غير مختبَر.
- **لا يمكن ادعاء «مكتمل 100%»** ما دامت بنود Windows/الأجهزة/النشر/الموافقات مفتوحة.
