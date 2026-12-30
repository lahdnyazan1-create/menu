# مصفوفة اكتمال الميزات (Feature Completion Matrix)

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **تعريف «مكتمل»:** موجود + موصول + له اختبار + لا يعتمد على TODO.
> ✅ COMPLETED · 🟡 PARTIAL · ❌ NOT IMPLEMENTED · ⛔ EXTERNAL BLOCK

## 1. المراحل

| المرحلة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| R0 — فحص وخط أساس | ✅ | `TEST_REPORT`، `git status` | — |
| R1 — هوية التثبيت | ✅ | `tenant-identity` (6)، SQLite `meta.tenant_id` | — |
| R2 — ترخيص إلزامي | ✅ | `desktop-license` (5)، `licensing-*` | — |
| R3 — إغلاق الكتابة السحابية | ✅ | `rules-security` (11)، حذف `ops-sync` | — |
| R4 — توقيع/ترقيم الطلبات | ✅ | `order-delivery` (7)، `order-inbox-v1` (5) | — |
| R5 — idempotency ووكيل الترخيص | ✅ | `outbox-v1` (3)، `license-worker` (3) | — |
| R6 — حذف مسار الكتالوج القديم | ✅ | `rules-security` R6؛ `loadMenuFromDb` محذوف | — |
| R7 — واجهة الأجهزة | ✅ | `devices-ui`، `service-devices` (6) | UI منصة سحابية |
| R8 — تكلفة صفرية | ✅ | `ZERO_COST_ARCHITECTURE` | — |
| R9 — مثبّت ويندوز | 🟡 | `windows-packaging` (5)، CI packaged smoke | تثبيت Inno/UAC على Windows |
| R10 — بوابات وتوثيق | ✅ | `npm test` 388/0، `check` 14/14، `smoke` 18/18 | staging |
| R11 — طبقة SaaS والمطاعم | ✅ | `platform-saas` (8)، `platform-console-saas` (1)، `SAAS_PLATFORM` | مزامنة الفروع المحلية، بوابة دفع |
| R12 — لوحة المنصة 13 مساراً | ✅ | `platform-console` (2)، CI emulator | staging/نشر |

## 2. البيانات والتشغيل

| الميزة | الحالة | الملف/الاختبار |
|---|---|---|
| SQLite مصدر وحيد | ✅ | `platform-service/db.mjs` |
| بيع خادمي v1 | ✅ | `local-sales-v1` |
| مخزون/شراء/وصفات | ✅ | `inventory|purchasing|recipes-v1` |
| محاسبة/ضريبة | ✅ | `accounting|vat-v1` |
| تحصيل آجل العملاء | 🟡 | `collectReceivable` + `/api/v1/sales/{id}/collect` + `customerStatement` + `BATCH_01_CREDIT_PAYABLES` | حد ائتمان/شروط/استحقاق/توزيع دفعة/دفعات مقدمة منفّذة آلياً؛ لم تُختبر سلوكياً يدوياً، وتوزيع الدفعة قيود متعددة لا قيد واحد |
| مستحقات الموردين وأعمارها | 🟡 | `supplierDueRows` + `supplierBalance` + `recordSupplierPrepayment` | أعمار FIFO ودفعات مقدمة ومقارنة أسعار؛ لا ربط خصم الدفعة باستلام محدد، ولم يُختبر يدوياً |
| كتالوج v1 + idempotency | ✅ | `catalog-v1` |
| `/api/commit` إنتاجاً 410 | ✅ | `catalog-v1` |
| منع الكتابة السحابية | ✅ | `rules-security` |
| فروع/إعدادات/مستخدمون | ✅ | `local-service`, `auth-*` |
| استيراد/تصدير JSON | ✅ | `import-export` + نسخة أمان إلزامية |

## 3. النشر والمنيو

| الميزة | الحالة | الاختبار |
|---|---|---|
| Snapshot منقّى | ✅ | `publishing-v1` |
| SHA-256 + HMAC | ✅ | `publishing-v1` |
| لا نشر مكرر | ✅ | `publishing-v1` |
| history + rollback | ✅ | `publishing-v1` |
| منيو عام من المنشور فقط | ✅ | `public-order`, `rules-security` |
| حذف fallback القديم | ✅ | `loadMenuFromDb` غير موجود |
| manager/admin read-only | ✅ | `rules-security` |
| PWA عام | ✅ | `browser-smoke` |

## 4. الطلبات

| الميزة | الحالة | الاختبار |
|---|---|---|
| استقبال سحابي | ✅ | `public-order` (9) |
| إعادة تسعير خادمية | ✅ | `public-order` |
| idempotency طلب | ✅ | `public-order` |
| `pending_delivery` + `createdAtIso` | ✅ | `public-order` |
| Inbox محلي | ✅ | `order-inbox-v1` (5) |
| Worker at-least-once | ✅ | `order-delivery` (7) |
| توقيع v2 إلزامي | ✅ | `order-delivery` |
| ACK صارم + تجميد المؤشر | ✅ | `order-delivery` |
| ترقيم createdAt+id | ✅ | 26 طلباً بنفس الوقت |
| Backfill للطلبات القديمة | ❌ | يحتاج ترحيلاً بموافقة المالك |

## 5. الترخيص والأجهزة

| الميزة | الحالة | الاختبار |
|---|---|---|
| تحقق Ed25519 | ✅ | `config-signing` |
| Installation ID | ✅ | `tenant-identity`, `m0-foundation` |
| Heartbeat + clock skew | ✅ | `licensing-heartbeat` |
| تسجيل/تجديد سحابي | ✅ | `licensing-v1` (3) |
| تسجيل تلقائي + تجديد يومي | ✅ | `license-worker` (3) |
| إلغاء يوقف الكتابة | ✅ | `licensing-v1`, `local-service` |
| القراءة/النسخ تبقى | ✅ | `licensing-heartbeat` |
| Grace period | ✅ | `licensing-v1` |
| حد الأجهزة | ✅ | `service-devices` |
| إدارة أجهزة محلية | ✅ | `devices-ui`, `service-devices` |
| واجهة منصة سحابية للأجهزة | ❌ | لا UI؛ الدوال موجودة |

## 6. النسخ والتعافي

| الميزة | الحالة | الاختبار |
|---|---|---|
| SQLite Backup API | ✅ | `backup-restore` |
| AES-256-GCM | ✅ | `backup-encryption` |
| checksum/integrity | ✅ | `backup-restore` |
| retention/safety | ✅ | `backup-restore` |
| استعادة محلية | ✅ | `backup-restore` |
| رفع/تنزيل/استعادة سحابية | ✅ | `backup-cloud` (5) |
| تمرين إنتاجي | ⛔ | يحتاج staging ومفتاحاً حقيقياً |

## 7. الصادر والعمال

| الميزة | الحالة | الاختبار |
|---|---|---|
| جدول متين | ✅ | `outbox-v1` (3) |
| retry/backoff | ✅ | `outbox-v1` |
| recover stale | ✅ | `outbox-v1` |
| `payloadFingerprint` + 409 | ✅ | `outbox-v1` |
| استئناف بعد restart | ✅ | `outbox-v1` |
| أنواع: publish/backup.upload/license/order | ✅ | `outbox-v1` |

## 8. Windows/LAN

| الميزة | الحالة | الاختبار/الدليل |
|---|---|---|
| Electron Desktop | ✅ | `desktop-main`, `desktop-license` |
| TLS + CA + firewall | ✅ | `make-cert`, `LOCAL_SERVICE` |
| تعدد أجهزة | ✅ | `service-devices` |
| Inno script | ✅ | `windows-packaging` (5) |
| PowerShell + npm script | ✅ | `package.json` |
| CI packaged smoke (كتابة SQLite) | ✅ | `build-desktop.yml` |
| تثبيت Inno/UAC/Defender | ⛔ | لا Windows في البيئة |
| ترقية فعلية | ⛔ | يحتاج جهازاً حقيقياً |

## 9. التوثيق

| المستند | الحالة |
|---|---|
| 12 مستنداً مرجعياً محدّثاً | ✅ |
| `CURRENT_STATE` مطابق للكود | ✅ |
| تقرير نهائي عربي | ✅ |
| لا ادعاء نجاح مثبّت/نشر لم يُنفّذ | ✅ |

## 10. الحكم

- **الوظائف الأساسية:** مكتملة ومختبرة.
- **الجاهزية الإنتاجية:** **غير مكتملة** بسبب بنود Windows/staging/backfill/
  rules emulator/موافقة المالك.

## 4. طبقة SaaS (R11–R12)

| الميزة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| مطاعم متعددة | ✅ | `platform-saas`، `platformOverview` | — |
| فروع إدارية | ✅ | `platform-saas`، `platformListBranches` | مزامنة ثنائية مع المحلي |
| مستخدمون وأدوار | ✅ | `platform-saas`، دعوة Auth | — |
| صلاحيات مخصّصة | ✅ | `policy.authorizeTenant` + اختبار | — |
| اشتراكات | ✅ | `setSubscription`، حالات | تجديد تلقائي |
| فوترة | ✅ | فواتير وحالات | بوابة دفع |
| قوالب وهوية | ✅ | `saveTemplate`/`assignTemplate` | تطبيق على الواجهة |
| استوديو منيو | ✅ | `getMenuExperience`/`saveMenuExperience` | نشر من التطبيق |
| إضافات | ✅ | `setTenantAddon` + `features` | — |
| إشعارات | ✅ | مركز + تنبيهات مشتقة | بريد/Push |
| إصدارات | ✅ | `createRelease` + `pushUpdate` | نشر Firebase |
| تهيئة أولى | ✅ | 8 خطوات محسوبة | — |

## 11. دفعة سلف الموظفين والرسوم (2026-12-21)

| الميزة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| سلف موظفين بدورة معتمدة | ✅ | `advances-fees` (5)، `advances-api` (2) | تحقق يدوي |
| صرف كأصل `1120` لا مصروف | ✅ | قيد الصرف في الاختبار | — |
| تسويات جزئية/متعددة | ✅ | اختبار المحرك والـAPI | — |
| خصم راتب بلا محرك رواتب | ⚠️ | تسوية `pending` بلا قيد | محرك رواتب R-14 |
| ملف مالي وكشف وطباعة | ✅ | `views` 32/32 | تحقق يدوي |
| صلاحيات وتدقيق | ✅ | `roles.js` + `ACTION_PERMISSIONS` + `db.audit` | — |
| مركز رسوم محصل/تكلفة | ✅ | `fees` + `views` | — |
| لقطة على الفاتورة | ✅ | `sale.fees`/`journalForSale` | — |
| منع الازدواج مع الخدمة/التوصيل | ✅ | فلترة builtin + تعريف فريد | — |
| تقرير رسوم حسب الفرع/القناة | ✅ | `feeReport` + `#/fees` | — |
| عكس مخصص لإيراد الرسوم | ⚠️ | صافي التقرير يعكس المسترد | R-15 |

## 9. الدفعة 4 — الصالة والحجوزات والمطبخ

| الميزة | المستوى | الدليل | الحد |
|---|:---:|---|---|
| مناطق وطاولات وخريطة صالة | 4 | `tables.js`, `views/tables.js`, `/api/v1/tables` | لا سحب/إفلات للطاولة (إحداثيات يدوية) |
| فتح جلسة طاولة وأصناف | 3 | `openTableSession`, `addTableItem`, واجهة النادل | لا طلب QR عام |
| إرسال للمطبخ وتذاكر | 4 | `sendTableToKitchen`, `kitchenTickets` | KDS بلا realtime/طباعة |
| شاشة نادل | 3 | `views/waiter.js` | لا دفع جزئي/تقسيم مبلغ |
| حجز طاولة ومنع تعارض | 3 | `createReservation`, `reservationConflict` | يدوي؛ لا صفحة حجز عامة |
| نقل/دمج/تقسيم | 3 | `transferTableSession`, `mergeTableSessions`, `splitTableSession` | التقسيم للأصناف غير المرسلة فقط |
| تسوية طاولة → فاتورة/قيد/مخزون | 4 | `settleTableSession`, `tables-api` | تحتاج وردية مفتوحة سياسياً حسب الإعداد |
| ربط الفاتورة بالطاولة/الوردية | 4 | `sale.tableId`, `tableSessionId`, `sessionId` | — |
| KDS | 3 | `views/kitchen.js`, `/api/v1/kitchen` | استطلاع ١٠ث، لا SSE، لا شاشة/طابعة شبكية |
| محطة مطبخ لكل صنف | 3 | `station` في المنيو + fallback | لا إدارة محطات كاملة من الإعدادات |

**مستوى 5 غير مطلوب الآن:** لا يمكن اعتبارها جاهزة تشغيلياً قبل جهاز/شاشة/طابعة حقيقية واختبار خدمة.
