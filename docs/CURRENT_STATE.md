# Lamsa Menu — الحالة الحالية (CURRENT_STATE)

> **الفرع:** `arena/99270195-menu` · **القاعدة:** `main` · **آخر دفعة:** خدمة المطعم الخلفية + شبكة LAN
> **التاريخ:** 2026-12-21 · **الإصدار:** V3 Local-First Hybrid — Desktop Background Host
>
> هذا المستند يصف الكود الحالي فقط. المستندات التاريخية عن «الكتابة السحابية
> للمنيو» أو «onSnapshot للأقسام» لم تعد تصف الإنتاج.

## 1. القاعدة الحاكمة

1. **SQLite المحلية** هي المصدر الوحيد لكل بيانات التشغيل. خدمة المطعم
   تعمل كعملية خلفية مستقلة عن نافذة Electron (`desktop/server-host.mjs`)،
   وتخدم سطح المكتب وأجهزة LAN عبر HTTPS واحد.
2. **السحابة** تعرض المنيو المنشور، تستقبل طلبات عامة، وتمنح ترخيصاً. لا
   تقبل كتابة تشغيلية ولا تقرأ مبيعات/مخزون/محاسبة، ولا تخزّن نسخاً احتياطية
   لبيانات المطعم (رفع النسخ السحابي معطّل افتراضياً).
3. **المنيو العام** `r/` يقرأ `menu_versions/published` فقط. لا fallback إلى
   `categories/products` الحية.
4. **لوحات admin/manager** للقراءة فقط في V3؛ تحرير بيانات التشغيل من
   Local/Desktop، وتحرير المنيو الإلكتروني من `menu-admin/` المستقلة أو من
   Desktop ثم النشر.
5. **الترخيص** إعداد Ed25519 موقّع؛ غيابه يمنع التشغيل، والإلغاء يمنع
   الكتابات الجديدة مع إبقاء القراءة والنسخ.

## 2. الملفات الأساسية

| الملف | الدور الحالي |
|---|---|
| `desktop/server-host.mjs` | خدمة المطعم الخلفية: قفل، TLS، runtime، ترخيص إقلاع، إيقاف لطيف |
| `desktop/main.js` | نافذة Electron + Tray؛ تتصل بالخدمة ولا تشغّل SQLite داخل النافذة |
| `ops/pair.html` + `js/ops/pair.js` | إقران جهاز LAN برمز لمرة واحدة |
| `platform-service/server.mjs` | API المحلي الوحيد: auth، صلاحيات، ترخيص، كتالوج، بيع، نشر، طلبات، صادر، نسخ، SSE |
| `platform-service/db.mjs` | SQLite WAL، `ops_log` idempotency، `audit_log`، نسخ/تشفير |
| `platform-service/sync/outbox.mjs` | مهام خارجية متينة مع retry/backoff/`payloadFingerprint` |
| `platform-service/sync/license-agent.mjs` | register مرة + refresh يومي + حالة `license_cloud` |
| `platform-service/sync/order-delivery-worker.mjs` | سحب الطلبات، تحقق توقيع v2، تثبيت، ACK صارم |
| `platform-service/sync/publishing-agent.mjs` | Snapshot منقّى + SHA-256 + HMAC + history/rollback |
| `platform-service/sync/signatures.mjs` | مرآة توقيع v2 للتطبيق المحزّم (لا يستورد `functions/`) |
| `platform-service/migrations/001..006` | فهارس، inbox، outbox، بصمة idempotency، سجل أحداث وطابور طباعة، نطاق فروع المستخدم |
| `functions/public-orders.js` | استقبال الطلب، إعادة تسعير، `pending_delivery`، `createdAtIso` |
| `functions/publishing.js` | نشر موقّع إلى `menu_versions/published` |
| `functions/order-delivery.js` | `list` مرقّم + `ack` |
| `functions/licensing.js` | register/refresh/revoke موقّع |
| `functions/index.js` | لا دوال كتابة تشغيلية (`opsCommitSale` وغيرها محذوفة) |
| `firestore.rules` | سيرفر فقط للبيانات الحساسة، `write:false` للتشغيل |
| `js/platform/saas.js` | طبقة SaaS: فروع، أعضاء، اشتراكات، فواتير، قوالب، منيو، إضافات، إشعارات، إصدارات، تهيئة |
| `js/platform/ui/saas-pages.js` | 13 شاشة للوحة المنصة + مسارات `SAAS_ROUTES` |
| `platform/index.html` | لوحة المنصة: 4 مسارات قديمة + 13 مسار SaaS |
| `r/index.html` | منيو عام منشور فقط + سلة + طلب + PWA |
| `admin/index.html` | إدارة منصة للقراءة فقط + ترحيل/استيراد معطّلان |
| `manager/index.html` | لوحة مدير للقراءة فقط + CSV من النسخة المنشورة |
| `js/tenant-editor.js` | `loadPublishedMenu`، محرر منيو معطّل، `saveMenuToDb` يرمي |
| `js/ops/**` | واجهة التشغيل المحلية (21 شاشة) + إدارة الأجهزة + الصالة/النادل/KDS + التقارير |
| `js/ops/domain/tables.js` | مناطق وطاولات وجلسات وحجوزات — dispatcher واحد للسيرفر والواجهة |
| `js/ops/domain/kitchen.js` | محرك تذاكر المطبخ الموحّد لكل المصادر + المحطات + الفروقات |
| `js/ops/domain/kitchen-print.js` | قالب تذكرة المطبخ العربي (نص/HTML) |
| `js/ops/domain/printers.js` | إعداد الطابعات ومحطاتها |
| `js/ops/connect/event-stream.js` | عميل SSE مع إعادة اتصال واستئناف |
| `platform-service/print/*` | طابور طباعة SQLite + عامل + محوّل شبكة/ملف |
| `js/ops/ui/views/tables.js` | خريطة الصالة والحجوزات وإعداد الطاولات |
| `js/ops/ui/views/waiter.js` | شاشة النادل: طلب/إرسال/نقل/دمج/تقسيم/تسوية |
| `js/ops/ui/views/kitchen.js` | KDS لحظي عبر SSE: كل المصادر، المحطات، التأخير، إلغاء صنف، إعادة فتح |
| `js/ops/ui/views/printers.js` | إدارة المحطات/الطابعات/الطابور/الأخطاء/إعادة الطباعة |
| `js/ops/domain/reports.js` | تجميع تقارير التشغيل بالأبعاد الخمسة + مقارنة الفترة السابقة |
| `js/ops/core/xlsx.js` | كاتب XLSX/OOXML + ZIP/CRC32 بلا اعتماديات |
| `js/ops/ui/views/reports.js` | شاشة التقارير والرسوم ومقارنة الفترات وتصدير XLSX/CSV |
| `desktop/main.js` | Electron: خدمة 127.0.0.1، جلسة محلية، smoke، ترخيص إلزامي، حد أجهزة، إغلاق آمن |
| `tools/windows/Lamsa.iss` | مثبّت Inno Setup (لا يحذف بيانات المستخدم، أيقونة + اختصارات) |
| `menu-admin/` | لوحة المنيو الإلكتروني المستقلة (سحابة فقط، بلا Desktop/ترخيص) |
| `functions/menu-admin-service.js` | منطق get/save/publish/versions مع تحقق عضوية `menu.manage` (مُختبَر بلا Firebase) |
| `functions/menu-admin.js` | غلاف callables رفيع يحوّل الأخطاء إلى HttpsError |
| `functions/menu-admin-core.js` | تطبيع المنيو، الأسعار/الأحجام/الإضافات/الساعات/SEO، وبصمة النشر |
| `platform-service/print/adapters.mjs` | شبكة ESC/POS، ملف، وطابعة نظام (Desktop فقط) |

## 3. مسارات API المحلية (مختصر)

| المجموعة | أمثلة | الحماية |
|---|---|---|
| صحة/جلسة | `GET /health`, `POST /api/auth/login`, `POST /api/local/session` | جهاز/جلسة حسب المسار |
| قراءة | `GET /api/state`, `/api/v1/categories`, `/api/v1/products` | جلسة + صلاحية عرض |
| بيع | `POST /api/v1/sales` | `sales.create` + ميزة + ترخيص — يثبت تذكرة مطبخ مع الفاتورة |
| مطبخ/طباعة | `/api/v1/kitchen/printers|print-jobs|stations`, `/api/v1/events` | `kitchen.*` + ترخيص + نطاق فرع السيرفر |
| كتالوج | `POST/PATCH /api/v1/categories|products` | صلاحية + ميزة + ترخيص |
| نشر | `POST /api/v1/publishing/publish` | `settings.manage` + توقيع HMAC |
| طلبات | `GET /api/v1/orders/inbox`, `POST .../sync` | `sales.view/create` |
| ترخيص | `GET/POST /api/v1/licensing/*` | جلسة؛ الكتابة تبقى متاحة عند الإلغاء |
| صادر | `GET/POST /api/v1/outbox*` | `settings.manage` |
| نسخ | `/api/backup`, `/api/backups*`, `/api/v1/backups*` | `settings.*`؛ متاحة عند الإلغاء |
| أجهزة | `GET/POST/PATCH /api/devices`, `POST /api/devices/rotate` | `devices.view/manage` |
| صالة | `GET /api/v1/tables`, `POST /api/v1/tables/actions` | `tables.*`, `reservations.*` |
| مطبخ | `GET /api/v1/kitchen`, `ticket.status` ضمن actions | `kitchen.view/update` |

> `/api/commit` في الإنتاج: `410 LEGACY_COMMIT_REMOVED`. `allowLegacyCommit`
> لاختبارات التخزين فقط.

## 4. عقود حرجة

### 4.1 توقيع الطلب (v2)

```
message = tenantId + "\n" + cloudId + "\n" + version + "\n" + signedAt + "\n" + canonicalJson(order)
signature = HMAC-SHA256(secret, message)
```

- `version=2`، `signedAt` ISO.
- 10 دقائق ماضياً، دقيقتان مستقبلاً.
- الطلب غير الموقّع أو v1 يُرفض.
- الترقيم `createdAtIso|cloudId`، ويُتحمّل المؤشر القديم (ISO فقط).
- ACK يتطلب تطابق مجموعة المعرفات؛ الرفض يجمّد المؤشر.

### 4.2 idempotency

- `ops_log`: نفس المفتاح + نفس البصمة = إعادة النتيجة.
- `outbox_jobs.payload_fingerprint = sha256(canonicalJson({type,payload}))`.
- نفس مفتاح المهمة + بصمة مختلفة = `409 IDEMPOTENCY_CONFLICT`.
- UNIQUE race يُلتقط ويعيد قراءة الصف.

### 4.3 الترخيص

- إعداد موقّع Ed25519؛ المفتاح العام فقط في العميل.
- `license.register:<tenant>:<installationId>` مرة واحدة.
- `license.refresh:<tenant>:<YYYY-MM-DD>` يومياً (UTC).
- انتهاء/إلغاء/إيقاف ⇒ كل كتابة جديدة `403`، مع بقاء:
  الدخول، القراءة، التصدير، النسخ المحلي، ووكيل الترخيص، ومعاينة الاستيراد.

## 5. ما أُزيل نهائياً

- `functions/ops-sync.js` ودوال `opsCommitSale`/`opsRunOperation`/`opsSyncPush`/`opsSyncPull`.
- كتابة المنيو من المتصفح: `saveMenuToDb` يرمي `CLOUD_WRITES_DISABLED`.
- `loadMenuFromDb` والقراءة الحية لـ`categories/products` في اللوحات.
- `createCloudTransport` من الناقل المحلي.
- محرر المنيو السحابي وكتابة الصلاحيات من admin.

## 6. الحالة التشغيلية

- `npm test`: **495 اختباراً / 486 ناجح / 0 فشل / 9 تخطٍ** (Java غير متاح) — بعد الدفعة 6.
- `npm run check`: **15/15** (21 شاشة).
- `npm run smoke`: **29/29**.
- PWA: **89 أصلاً** — الإصدار `863327904cf2` في `ops/sw.js` (يُعاد بناؤه بعد أي تعديل UI).
- Windows packaged smoke: نجح في CI (run `51638016961`، commit `efa5536`)؛ **مثبّت Inno لم يُشغّل فعلياً**.
- `firestore.rules` emulator: نجح في CI (`emulator` — run `51644469208`، commit `8b2a734`)؛ لم يُشغّل محلياً لغياب Java.
- طبقة SaaS: `platform-saas` 8/8 و`platform-console-saas` 1/1 (13 مساراً) — محلياً.
- لا Firebase deploy، لا Billing، لا بيانات إنتاج.

## 6.1 الدفعة 4 — الصالة والطاولات (2026-12-21)

- المخازن الجديدة: `diningZones`, `diningTables`, `tableSessions`, `reservations`, `kitchenTickets`.
- واجهات: `#/tables`, `#/waiter`, `#/kitchen`؛ وربط اختيار الطاولة بنقطة البيع.
- تسوية الطاولة تمر عبر `commitSale` نفسها: فاتورة + قيد + مخزون + وردية، لا مسار بيع موازٍ.
- API: `GET /api/v1/tables`, `GET /api/v1/kitchen`, `POST /api/v1/tables/actions` (idempotency إلزامي).
- الصلاحيات: `tables.view/manage/operate`, `reservations.view/manage`, `kitchen.view/update`.
- الأدوار الجديدة: `waiter`, `kitchen`.
- الحدود المعلنة (KDS باستطلاع ١٠ث بلا SSE/طباعة، لا QR طاولة، لا حجز عام) في `docs/BATCH_04_TABLES_KITCHEN.md`.
- المرجع الكامل: `docs/BATCH_04_TABLES_KITCHEN.md` و`docs/MASTER_PLATFORM_PROGRESS.md`.

## 7. الحواجز المتبقية قبل الإنتاج

1. تثبيت `Lamsa-Setup` فعلياً على Windows مع UAC/Defender واختبار ترقية.
2. تمرين استعادة كامل على staging + مفتاح نسخ محفوظ خارج الجهاز.
3. backfill للطلبات السحابية القديمة (`pending` → `pending_delivery`) وتوقيعها.
4. تشغيل rules emulator في CI والتحقق من `firestore.rules` المنشورة.
5. موافقة المالك الصريحة على الدمج والنشر.
6. إغلاق حدود SaaS: بوابة دفع، بريد/Push، تجديد تلقائي، ومزامنة الفروع
   مع التطبيق المحلي (انظر `SAAS_PLATFORM` §10).

## 8. المستندات المرجعية

`MASTER_ARCHITECTURE` · `DATA_OWNERSHIP_MATRIX` · `LICENSING` ·
`ONLINE_ORDER_DELIVERY` · `BACKUP_AND_RESTORE` · `SECURITY_MODEL` ·
`ZERO_COST_ARCHITECTURE` · `FEATURE_COMPLETION_MATRIX` · `TEST_REPORT` ·
`V3_ACCEPTANCE_CHECKLIST` · `V3_FINAL_REPORT` · `WINDOWS_INSTALLATION` ·
`DEVICE_MANAGEMENT` · `SAAS_PLATFORM`.

## 9. آخر تحسينات الفرع (2026-12-21)

تم تنفيذ إصلاحات سلامة بيانات في الواجهة والمحرك معاً، أهمها: احتساب ذمم
الموردين من الاستلامات الفعلية فقط، استثناء القيود الملغاة، الحفاظ على الرصيد
الافتتاحي للمورد، منع السداد الزائد عند الاستلام، تصحيح الاستلام الجزئي، توحيد
النقد المتوقع في الوردية، وفصل «الآجل» عن المحصّل في البيع والاسترداد.

- إضافة كشف حساب عميل وأعمار ذمم (0–30/31–60/61–90/+90) من ملف العميل مع تصدير CSV.
- إضافة تحصيل الآجل من شاشة المبيعات (فاتورة/جزئي)، مع قيد ذمم مدينة وحركة
  نقد داخلة في الوردية، ومؤشر «ذمم العملاء» في لوحة التحكم.
- التفاصيل والأثر: `docs/PRODUCT_IMPROVEMENT_LOG.md`.
- القرارات والمبررات: `docs/ENGINEERING_DECISIONS.md`.
- ما لم يُنفَّذ ويحتاج موافقة: `docs/REMAINING_WORK.md`.
- **التحقق قبل النشر:** `npm test` 412 ناجح / 9 متخطى / 0 فشل، `npm run check` 14/14،
  `pwa:check` و`functions:build` ناجحان.
- **النشر:** Firebase Hosting + Firestore rules/indexes — run `52122504594`،
  والتحقق الآلي أعاد HTTP 200 لكل المسارات المطلوبة.
- **لم يُنشر:** Cloud Functions (يحتاج Blaze وأسراراً). **التحقق اليدوي على الإنتاج ما زال مطلوباً.**

## 10. تحديث جولة الماستر (2026-12-21)

كان الفرع عند هذه الجولة متقدماً عن `main` بثلاث دفعات (تنبيهات/إجراءات سريعة،
تفاصيل الطلبات، سجل الولاء والطباعة والمشاركة). **لقطة الدفعة 4:**
`npm test` **487 اختباراً / 478 ناجح / 0 فشل / 9 تخطٍ**، `npm run check` **15/15**،
`npm run smoke` **27/27**، PWA `88f4eaa86876`.

المتبقي المعلن في `REMAINING_WORK.md`: تقارير متعددة الأبعاد، إدارة تكاليف إضافية
عامة، محافظ إلكترونية كحسابات مستقلة، وحركات نقدية صريحة داخل الوردية.


## 11. دفعة الائتمان والمستحقات (2026-12-21)
- حد ائتمان العميل وشروط الدفع وتاريخ الاستحقاق والتقادم بالاستحقاق.
- توزيع دفعة من كشف العميل على عدة فواتير عبر محرك التحصيل نفسه.
- دفعات مقدمة/رصيد دائن للعميل (`2300`) وخصمها على فاتورة.
- أعمار مستحقات الموردين FIFO، دفعات مقدمة (`1150`)، ومقارنة أسعار الموردين.
- التفاصيل والقيود: `docs/BATCH_01_CREDIT_PAYABLES.md`. التحقق اليدوي لم يُجرَّب.

## 12. دفعة سلف الموظفين والرسوم الموحّدة (2026-12-21)
- سلف موظفين بدورة مسودة→اعتماد→صرف→تسوية جزئية/كاملة/إلغاء، وقيد الصرف `1120` مدين/nقد أو بنك أو محفظة دائن (ليس مصروفاً).
- تسويات نقد/بنك/محفظة/إداري معتمد، وخصم راتب يبقى `pending` بلا قيد لعدم وجود محرك رواتب.
- صفحة `#/staff`: ملف مالي وكشف حساب وطباعة، وصلاحيات `staff.advances.*`.
- مركز رسوم `#/fees`: محصل مقابل تكلفة، طرق حساب ونطاق فرع/قناة وصلاحية وإعفاء ويدوي، لقطة على الفاتورة وقيد `4040`/المصروف.
- الخدمة والتوصيل المدمجان يظهران في التقرير ولا يُرحّلان مرتين؛ لا تعريف SERVICE/DELIVERY مكرر عند وجود المدمج.
- التفاصيل والحدود: `docs/BATCH_02_ADVANCES_FEES.md`. التحقق اليدوي لم يُجرَّب.


## 13. الدفعة 3 — المالية الموحدة (2026-12-21)

- مركز حسابات مالية موحّد (`financialAccounts`) لأصناف: صندوق/بنك/محفظة/تحصيل/تسوية/عمولات، ورصيد يُحسب من القيود لا من حقل مخزّن.
- تحويلات داخلية متوازنة بين كل الأنواع، عمولة `5400`، ومعلّق/قيد تسوية عبر حساب جديد `1290`.
- محافظ كحسابات مالية حقيقية: إيداع/سحب/عمولة/كشف/تعطيل، بلا أي ادعاء تكامل مزوّد.
- مطابقة كشوف CSV/صف يدوي: معاينة قبل التثبيت، مطابقة آلية متحفظة، يدوية/جزئية/متعدد، فك بسبب، وفروقات لا تُنشئ قيوداً تلقائية.
- فترات شهرية مستقلة عن فترات ضريبة القيمة المضافة، فحص إقفال، منع الترحيل في المقفلة، استثناء موثق، وإعادة فتح بسبب.
- مراكز تكلفة شجرية وتوزيعات تحليلية مستقلة عن القيد، مع «غير موزع» وأساس توزيع معلن.
- تقارير موحدة بفلاتر مالية وCSV/طباعة، وتستبعد التحويلات الداخلية من التدفق النقدي.
- صلاحيات `finance.*` ومسارات `/api/v1/finance/*` مع idempotency وتدقيق.
- البوابة: `npm test` 460 اختباراً (451 ناجح / 9 متخطى / 0 فشل)، `npm run check` 14/14، `npm run smoke` 24/24، PWA `bbb02b4a4168` (يُعاد بناؤه بعد أي تغيير أصول).
- التفاصيل والحدود: `docs/BATCH_03_FINANCE.md`. **لم يُدمج ولم يُنشر، ولا تكامل بنكي/محفظة، والتحقق اليدوي لم يُجرَّب.**


## 14. الدفعة 4 — الصالة والطاولات والحجوزات والمطبخ (2026-12-21)

- كيانات جديدة: مناطق وطاولات وخريطة صالة، جلسات طاولة، حجوزات، تذاكر مطبخ، شاشة نادل، KDS.
- كل الإجراءات تمر عبر موزّع واحد `dispatchTableAction` تستخدمه الواجهة والسيرفر؛ لا منطق مزدوج.
- تسوية الطاولة = `commitSale` نفسها (فاتورة/قيد/مخزون/وردية)، مع فحص فترة مالية مفتوحة ووسيلة دفع نشطة.
- API: `GET /api/v1/tables`, `GET /api/v1/kitchen`, `POST /api/v1/tables/actions` + idempotency.
- صلاحيات: `tables.*`, `reservations.*`, `kitchen.*`؛ دورا `waiter` و`kitchen`.
- البوابة: **487/478/0/9**، check 15/15، smoke 27/27، PWA 81 أصلاً `88f4eaa86876`.
- **حدود صريحة:** KDS باستطلاع ١٠ث بلا SSE/طباعة، الحجز يدوي، لا QR طاولة، والتقسيم للأصناف غير المرسلة فقط.
- التفاصيل: `docs/BATCH_04_TABLES_KITCHEN.md` و`docs/MASTER_PLATFORM_PROGRESS.md`.

## 15. الدفعة 6 — التقارير متعددة الأبعاد وتصدير XLSX (2026-12-21)

- شاشة `reports` تحت «المال»: صافي/ربح/متوسط/عدد + مقارنة الفترة السابقة.
- أبعاد: القناة، الفرع، الصنف/الوصفة، الوردية، اليوم؛ وكل بُعد يتقاطع مجموعه مع صافي الملخص.
- `net = gross − tax − refunds`؛ `profit = net − cost`؛ الفواتير الملغاة مستبعدة.
- XLSX بأربع أوراق (الملخص/الأبعاد/الأيام/الفواتير) عبر ZIP/CRC32 وOOXML بلا مكتبة.
- البوابة: **495/486/0/9**، check 15/15 · 21 شاشة، smoke 29/29، PWA 89 أصلاً `863327904cf2`.
- **حدود:** لم يُفتح XLSX في Excel/LibreOffice فعلياً؛ الوردية تُطابق زمنياً؛ لا تصدير مجدول.
- التفاصيل: `docs/BATCH_06_REPORTS_XLSX.md`.


## 9) إصلاحات تدقيق الدفعتين 5 و6 (فرع مستقل)

- عزل الفروع أصبح سلطة سيرفر عبر `users.branch_ids` (ترحيل `006`)، ويشمل SSE
  ولوحة المطبخ والطابعات ومهام الطباعة وإجراءاتها. غياب `branchId` لا يعني
  كل الفروع لغير المصرّح.
- قناة SSE `all` لا تتلقى `kitchen.*`؛ قناة `kitchen` تتطلب `kitchen.view`
  قبل الاشتراك وقبل الإعادة وعند كل حدث.
- تقارير المنتجات توزّع الصافي والتكلفة بوحدات النقد الصغرى؛ مجموعها يطابق
  الملخص، و`gross` من `item.gross`.
- حذف طابعة يلغي مهامها المعلّقة، والمهمة الملغاة لا تتحول إلى مطبوعة.
- التفاصيل والتحقق: `docs/BATCH_5_6_AUDIT_FIXES.md`.
