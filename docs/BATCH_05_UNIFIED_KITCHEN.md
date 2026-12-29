# الدفعة 5 — المطبخ الموحّد، البث الدائم، وطباعة المحطات

> **الفرع:** `arena/99270195-menu` · **القاعدة:** `main` @ `df0c82d`
> **التاريخ:** 2026-12-21 · **التزام التنفيذ:** `b4ea5ab` + تلحقات P0 في التزام التوثيق
> **الحالة:** كود + اختبارات + واجهات. **ليست** شهادة جاهزية مادية: حدود الطباعة
> الحقيقية معلنة في §13–§14، ولم يُجرّب على طابعة حرارية فعلية.

## 1. الحالة قبل الدفعة

قبل هذه الدفعة كانت تذاكر المطبخ موجودة، لكنها كانت جزيرة معزولة:

- `sendTableToKitchen` فقط هو من ينشئ التذاكر. أي بيع POS أو توصيل أو طلب
  أونلاين لا ينتج تذكرة مطبخ.
- `POST /api/v1/orders/inbox/:id/ack` كان يغيّر `status` في
  `online_order_inbox` فقط. لا فاتورة ولا تذكرة ولا ربط بدورة التشغيل.
- KDS يعتمد على `setInterval` كل 10 ثوانٍ. لا SSE فعلي، ولا `id:`
  ولا استئناف بعد الانقطاع.
- `broadcastEvent` كان يكتب `event:` و`data:` فقط في الذاكرة، ويحذف
  المشترك عند إغلاق الاتصال. لا سجل أحداث دائم، ولا تصفية فرع.
- لا طباعة تشغيلية: `window.print()` فقط. لا إعداد طابعة، لا ربط محطة،
  لا طابور، لا إعادة محاولة، لا إعادة طباعة.
- تعديل صنف أُرسل للمطبخ (كمية/ملاحظة) لا يصل KDS. لا إلغاء صنف واحد.
- لا صلاحيات `kitchen.manage/print/reprint/printers.manage`، ولا شاشة إدارة
  محطات/طابعات منفصلة عن KDS.

## 2. المشاكل الحقيقية المكتشفة

1. **مصادر متعددة، محرك واحد مفقود:** بناء تذكرة من POS مباشرة كان سيكرر
   منطق المحطات والتذاكر الموجود في `tables.js`.
2. **الـ ACK ليس قبولاً تشغيلياً:** وسم الطلب `acked` لا يعني أن المطبخ رآه.
   الربط كان ناقصاً بالكامل.
3. **SSE غير قابل للاستئناف:** إعادة الاتصال تفقد كل الأحداث السابقة؛
   KDS لا يمكنه الاعتماد عليه لوحده.
4. **الطباعة قد تُفشل البيع:** أي استدعاء طباعة داخل `commitSale` كان سيجعل
   فشل الطابعة فشلاً للفاتورة. يجب فصلها بعد التثبيت.
5. **تكرار الطباعة/التذاكر:** لا مفتاح idempotency على مستوى التذكرة/المهمة.
6. **غياب ربط المنتج↔المحطة في نموذج المنتج الديناميكي:** النموذج كان
   يعرض محطات ثابتة، فلا يعرف المحطات التي أضافها المدير.
7. **تعديل الطلب بعد الإرسال:** لا توجد مسار تحديث لتذكرة قائمة، ولا
   تمييز بصري للصنف المعدّل/الملغى في KDS.
8. **عزل الفروع:** لا تصفية للبث حسب الفرع، ولا تحقق من صلاحية
   `kitchen.view` عند الاشتراك.

## 3. الإصلاحات

| المشكلة | الإصلاح |
|---|---|
| محرك تذاكر مكرر | `js/ops/domain/kitchen.js` أصبح المصدر الوحيد للإنشاء/التوزيع/الدمج |
| لا تذاكر POS/توصيل | `commitSale` ينشئ التذاكر داخل نفس الحالة/المعاملة قبل `applyCommit` |
| ACK لا ينتج تذاكر | `createTicketsForInboxOrder` ينشئها ذرّياً قبل وسم الطلب `acked` |
| SSE بلا استئناف | `event_log` في SQLite + `id:` + `Last-Event-ID` + `reset` عند الفجوة |
| KDS polling | `event-stream.js` يطبّق الأحداث فوراً، ومصالحة 60 ثانية احتياطية فقط |
| طباعة تفشل البيع | الطابور بعد commit؛ كل أخطاء الطباعة `fail-open` ومسجلة |
| تكرار | `dedupeKey` لكل محطة + `idempotencyKey` للطباعة + `ops_log` |
| تعديل بعد الإرسال | دمج الكمية في التذكرة، تحديث الملاحظة، إلغاء صنف، إعادة فتح |
| محطات ثابتة في المنتج | نموذج المنتج يقرأ `settings.kitchenStations` الفعلية |
| عزل الفرع | `branchId` على الحدث، تصفية المشتركين وإعادة التشغيل |

## 4. ما تم بناؤه

| المكوّن | الحالة | الملف |
|---|---|---|
| محرك تذاكر موحّد (إنشاء/دمج/إعادة فتح/إلغاء صنف) | ✅ | `js/ops/domain/kitchen.js` |
| ربط POS داخل `commitSale` بذرّية البيع | ✅ | `js/ops/domain/operations.js` |
| ربط الطاولات مع إرسال الفروقات فقط | ✅ | `js/ops/domain/tables.js` |
| ربط الطلبات الأونلاين المقبولة | ✅ | `platform-service/server.mjs` |
| سجل أحداث دائم + تقليم آمن | ✅ | `platform-service/events/event-log.mjs` |
| SSE v2: id/replay/heartbeat/reset/permission | ✅ | `platform-service/server.mjs` |
| عميل SSE مع إعادة اتصال | ✅ | `js/ops/connect/event-stream.js` |
| KDS لحظي + حالة اتصال + سجل مغلق + إعادة فتح | ✅ | `js/ops/ui/views/kitchen.js` |
| إعداد محطات/طابعات/ربط/طابور | ✅ | `js/ops/ui/views/printers.js` |
| قالب تذكرة نصي عربي + HTML | ✅ | `js/ops/domain/kitchen-print.js` |
| طابور طباعة SQLite + retry/backoff | ✅ | `platform-service/print/queue.mjs` |
| عامل طباعة + محوّل شبكة/ملف | ✅ | `platform-service/print/worker.mjs`, `adapters.mjs` |
| إعدادات طابعات في المستندات + تدقيق | ✅ | `js/ops/domain/printers.js` |
| صلاحيات المطبخ الخمس | ✅ | `js/platform/roles.js`, `access-map.js` |

## 5. الملفات المتغيرة

**مضاف:**

- `js/ops/domain/kitchen.js`
- `js/ops/domain/kitchen-print.js`
- `js/ops/domain/printers.js`
- `js/ops/connect/event-stream.js`
- `js/ops/ui/views/printers.js`
- `platform-service/events/event-log.mjs`
- `platform-service/print/queue.mjs`
- `platform-service/print/worker.mjs`
- `platform-service/print/adapters.mjs`
- `platform-service/migrations/005-kitchen-operations.mjs`
- `tests/kitchen-unified.test.mjs`

**معدّل:**

- `js/ops/domain/operations.js` (تذاكر البيع + clone)
- `js/ops/domain/tables.js` (إرسال موحّد + تعديل ملاحظة + dispatcher)
- `js/ops/data/seed.js` (البيانات التجريبية لا تُنتج تذاكر مطبخ)
- `js/ops/connect/service-store.js` (`kitchenPrinters` + تطبيق حدث SSE)
- `js/ops/connect/local-transport.js` (`getToken` للبث)
- `js/ops/ui/actions.js` (إجراءات الطابعات/الطابور)
- `js/ops/ui/app.js` (مسار `printers`)
- `js/ops/ui/views/kitchen.js` (SSE + إلغاء صنف + إعادة فتح)
- `js/ops/ui/views/menu.js` (محطات ديناميكية)
- `js/ops/self-check.mjs` (الشاشة العشرون)
- `js/platform/roles.js`, `js/platform/access-map.js`
- `ops/styles.css`, `ops/sw.js`
- `platform-service/server.mjs`, `db.mjs`, `migrations/index.mjs`
- `tests/local-service.test.mjs` (إصدار المخطط من الثابت)
- `docs/BATCH_05_UNIFIED_KITCHEN.md`, `docs/MASTER_PLATFORM_PROGRESS.md` (هذا الالتزام)

## 6. تغييرات نموذج البيانات

### 6.1 مستند `kitchenTickets` (توسعة متوافقة)

كل الحقول القديمة باقية (`sessionId`, `tableNumber`, `waiter`, `items`, `history`).
أُضيف:

| الحقل | المعنى |
|---|---|
| `tenantId` | عزل صريح إضافي فوق عزل ملف SQLite |
| `source` | `pos / table / delivery / online / takeaway / external` |
| `orderId` + `sourceOrderId` | معرّف الطلب الخارجي/الأونلاين |
| `saleId` | الفاتورة المرتبطة (POS/توصيل/تسوية) |
| `tableSessionId` | الجلسة إن وُجدت؛ غير مطلوب لـ POS/التوصيل |
| `idempotencyKey` / `dedupeKey` | منع التكرار على مستوى المحطة |
| `printSeq` | رقم نسخة الطباعة (1 = الأصل، 2+ = فرق/تعديل) |
| `lastAppend` | آخر فرق مُرسل للمحطة (كمية/ملاحظة/إلغاء) للطباعة فقط |
| `createdBy` / `updatedBy` | المسؤول |
| `cancelledAt` / `cancelReason` / `reopenedAt` | دورة الإلغاء/إعادة الفتح |
| `guestCount` | عدد الضيوف عند وجود جلسة |

> `tableId/tableNumber/tableSessionId` **ليست مطلوبة** لتذاكر POS أو التوصيل.

### 6.2 جدول `event_log` (ترحيل 005)

```
id INTEGER PK AUTOINCREMENT, tenant_id, branch_id, type, data JSON, actor, at
```

- فهارس `(type,id)` و`(branch_id,id)`.
- `id` متزايد وفريد، وهو `Last-Event-ID`.
- الاحتفاظ: **7 أيام** وحد أقصى **50,000** حدث، يُطبّق عند الإقلاع.
  التقليم لا يمس `docs` ولا التذاكر ولا المبيعات ولا مهام الطباعة.

### 6.3 جدول `kitchen_print_jobs` (ترحيل 005)

```
id, tenant_id, ticket_id, ticket_number, printer_id, printer_type,
station, branch_id, kind, status, attempts, max_attempts, last_error,
payload, idempotency_key UNIQUE, created_by, created_at, updated_at,
last_attempt_at, printed_at, next_attempt_at
```

- الحالات: `queued / printing / printed / failed / cancelled`.
- `idempotency_key` يمنع تكرار المهمة لنفس التذكرة/النسخة/الطابعة.
- `payload` نص التذكرة المجهّز وقت الإنشاء (يبقى حتى لو تغيّرت التذكرة).

### 6.4 مستند `kitchenPrinters`

`id, name, branchId, station, connectionType(network|file|browser), host,
port, charsPerLine, active, isDefault, createdAt, updatedAt`

- طابعة أساسية واحدة لكل `(branchId, station)`؛ عند تعيين أساسية جديدة
  تُلغى الأساسية السابقة في نفس المعاملة.
- المحطة↔الطابعة هي `station` على الطابعة. المنتج↔المحطة هو `product.station`.

## 7. واجهات API الجديدة/المعدلة

| Method | Route | الصلاحية | الملاحظات |
|---|---|---|---|
| GET | `/api/v1/events?channels=kitchen&branchId=` | `kitchen.view` لقناة المطبخ | SSE؛ `Last-Event-ID` في الترويسة |
| GET | `/api/v1/kitchen/stations` | `kitchen.view` | قراءة المحطات |
| POST | `/api/v1/kitchen/stations` | `kitchen.manage` | استبدال القائمة + حدث + تدقيق |
| GET | `/api/v1/kitchen/printers` | `kitchen.view` | طابعات + آخر مهمة + إحصاءات |
| POST | `/api/v1/kitchen/printers` | `kitchen.printers.manage` | `save|delete|test` |
| GET | `/api/v1/kitchen/print-jobs?status=&limit=&offset=` | `kitchen.print` | الطابور والإحصاءات |
| POST | `/api/v1/kitchen/print-jobs` | حسب الإجراء | `retry|cancel|reprint|mark-printed` |
| POST | `/api/v1/tables/actions` | حسب الإجراء | أُضيف `ticket.item.cancel`, `ticket.reopen` |
| POST | `/api/v1/orders/inbox/:id/ack` | `sales.create` | ينشئ تذاكر الطلب قبل الوسم |
| POST | `/api/v1/sales` | `sales.create` | يثبت تذاكر البيع مع الفاتورة |

- كل مسارات الكتابة تمر عبر `db.applyCommit`/`diffState` أو طابور مخصص،
  مع `ops_log` وتدقيق.
- `GET /api/v1/events` لا يحمل توكن في الرابط. المصادقة في الترويسات فقط.
- إعادة تشغيل نفس حدث البيع لا تنشئ تذكرة جديدة (نفس `saleId`/`ops_log`).
- `POST /api/v1/kitchen/print-jobs`:
  - `retry` → `kitchen.print`
  - `cancel` → `kitchen.printers.manage`
  - `reprint` → `kitchen.reprint` (تنبيه واجهة: قد تتكرر الورقة)
  - `mark-printed` → `kitchen.print` (طابعة المتصفح فقط)

## 8. دورة حياة التذكرة

```
new ──> preparing ──> ready ──> served
 │          │           │
 └──────────┴───────────┴──> cancelled
served/cancelled ──(ticket.reopen + kitchen.manage)──> new
```

- **طلب جديد:** إنشاء تذكرة لكل محطة مستهدفة.
- **إضافة أصناف:** إذا كانت تذكرة الطاولة لنفس المحطة ما زالت `new/preparing`
  تُدمج الكمية في نفس التذكرة وتُطبع الفروقات فقط؛ وإلا تُفتح تذكرة جديدة.
- **تغيير كمية على سطر مُرسل:** مسموح بالزيادة؛ النقص تحت `sentQty` مرفوض.
- **تغيير ملاحظة:** يُحدّث بند التذكرة نفسه، يزيد `printSeq`، ويُطبع تنبيه.
- **إلغاء صنف:** `ticket.item.cancel` يوسم البند `cancelled` ويطبع «ملغى»;
  إذا أُلغي كل البنود تُلغى التذكرة.
- **إلغاء تذكرة:** `ticket.status=cancelled` مع سبب؛ لا حذف.
- **إعادة إرسال/Retry:** `dedupeKey` و`idempotencyKey` يمنعان التذكرة
  والمهمة المكررة.
- **إعادة فتح:** من KDS أو API، بصلاحية `kitchen.update + kitchen.manage`.
- **KDS:** الأحداث تُطبق في الذاكرة؛ لا حاجة لإعادة تحميل الصفحة.

## 9. SSE والاستئناف

- الحدث: `id: <event_log.id>`, `event: <type>`, `data: <JSON>`.
- الأنواع: `kitchen.ticket.created|updated|cancelled|ready`,
  `kitchen.station.updated`, `kitchen.printer.updated`, `kitchen.printer.status`.
- كل بث يكتب في `event_log` **بعد** نجاح `applyCommit`. إذا فشل البث
  تبقى العملية ناجحة؛ المصالحة الاحتياطية تغطي الحدث الضائع.
- عند الاتصال:
  - بلا `Last-Event-ID`: يبدأ من الأحدث، ويرسل `ready`.
  - مع `Last-Event-ID`: يعيد الأحداث الأحدث فقط، ثم `ready`.
  - إذا قُلمت الأحداث المطلوبة (فجوة): يرسل `event: reset` ويطلب لقطة كاملة.
- `heartbeat` كل 15 ثانية كتعليق SSE (`: ping`)، والعميل يعيد الاتصال
  بتراجع أسّي 1.5s→30s.
- التصفية: `channels=kitchen` يبث أنواع `kitchen.*` فقط، و`branchId`
  يمنع تسريب أحداث فرع آخر. الأحداث غير المرتبطة بفرع (محطات عامة) تصل
  للمشتركين كإعداد عام.
- لا يبدأ KDS بالبث إلا بعد تحميل الحالة من `/api/state`؛ البث ليس مصدر
  الحقيقة، بل مسرّع.

## 10. ربط المحطة بالطابعة

1. المدير ينشئ محطات في `POST /api/v1/kitchen/stations` ويحدد `id/name/order/active`.
2. يربط كل منتج بمحطة من نموذج المنتج (القائمة ديناميكية من الإعدادات).
3. ينشئ طابعة في `POST /api/v1/kitchen/printers` ويحدد `station` و`branchId`.
4. طابعة أساسية واحدة لكل محطة/فرع. إن لم توجد أساسية، تُستخدم أول طابعة نشطة.
5. عند إنشاء تذكرة لمحطة لا طابعة لها: **لا تفشل التذكرة**؛ لا تُنشأ مهمة طباعة،
   ويمكن إعادة الطباعة يدوياً بعد إضافة الطابعة.

## 11. سلوك طابور الطباعة

- `queued`: بانتظار العامل أو بانتظار طباعة المتصفح.
- `printing`: حُجزت للعامل.
- `printed`: نجح الإرسال إلى الشبكة/الملف أو أكّد المستخدم طباعة المتصفح.
- `failed`: استُنفدت المحاولات (`max_attempts=3` افتراضياً).
- `cancelled`: إلغاء يدوي.
- الخطأ يُحفظ في `last_error`، و`attempts` يزداد، والتراجع
  `30s, 60s, 120s…` قبل `failed`.
- **exactly-once الطباعة الفيزيائية غير مضمون.** انقطاع بعد إرسال ESC/POS
  قد يخرج ورق مكرر. إعادة الطباعة اليدوية تُظهر تنبيهاً صريحاً.
- طابعة `browser` تبقى `queued` حتى يفتحها الموظف ويطبعها ثم يؤكد
  `mark-printed`؛ لا يستطيع العامل الخلفي طباعة المتصفح.
- إعادة طباعة مهمة = مهمة جديدة (`kind=reprint`) بمفتاح فريد وسجل تدقيق.
- الطابور لا يُحذف تلقائياً؛ هو سجل تشغيلي. لا توجد سياسة تقليم لمهام الطباعة.

## 12. الصلاحيات المضافة

| الصلاحية | المعنى |
|---|---|
| `kitchen.manage` | إدارة محطات المطبخ وإعادة فتح التذاكر |
| `kitchen.print` | عرض الطابور وتأكيد طباعة المتصفح |
| `kitchen.reprint` | إعادة طباعة مهمة |
| `kitchen.printers.manage` | إضافة/تعديل/حذف الطابعات والربط |

الأدوار:

| الدور | view | update | manage | print | reprint | printers.manage |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| owner | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| manager | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| cashier | ✅ | — | — | ✅ | — | — |
| waiter | ✅ | — | — | — | — | — |
| kitchen | ✅ | ✅ | — | ✅ | — | — |

- الفحص على السيرفر قبل كل مسار. إخفاء الزر ليس حماية.
- `/api/v1/kitchen/printers` GET متاح بـ`kitchen.view` لعرض حالة الطابور في KDS؛
  التعديل يتطلب `kitchen.printers.manage`.
- كل إنشاء/تعديل/إلغاء/حالة/إعادة طباعة/إعداد طابعة/ربط يُسجّل في
  `audit_log` (السيرفر) و`state.auditLog` حيث ينطبق.

## 13. الحدود المعروفة

1. **لم تُختبر طابعة حرارية حقيقية** في هذه البيئة. اختبار العامل استخدم
   محوّل ملف (`connectionType=file`) وطابعة شبكة مغلقة للتأكد من retry.
2. **ESC/POS:** النص يُرسل UTF-8. بعض الطابعات القديمة تحتاج ضبط صفحة
   ترميز عربية/`ESC t`، وهذا غير مُعرّض في الإعدادات بعد.
3. **متصفح:** الطباعة من المتصفح يدوية وتتطلب وجود واجهة مفتوحة؛ لا worker
   خلفي لها.
4. **exactly-once** الفيزيائية غير مضمون (موثّق أعلاه).
5. عامل الطباعة **عملية واحدة**. لا يوجد قفل موزّع بين عدة عمليات خدمة على
   نفس ملف SQLite، رغم أن `claimNext` يمنع السباق داخل العملية.
6. **عزل الفروع** على مستوى البيانات والبث، لكن لا يوجد ACL مستخدم↔فرع؛
   أي مستخدم لديه `kitchen.view` يرى فروع المستأجر (كما كان في الدفعات السابقة).
7. سجل الأحداث يُقلم بعد 7 أيام/50k؛ التذاكر والمهام لا تُقلم.
8. لا توجد إعادة طباعة تلقائية بعد إضافة طابعة لمحطة كانت بلا طابعة؛
   يلزم إجراء يدوي.
9. KDS يعيد رسم اللوحة عند الأحداث (`requestAnimationFrame`) ولا يستخدم
   virtual scrolling؛ عدد كبير جداً من التذاكر المفتوحة قد يبطئ جهازاً ضعيفاً.
10. الطلبات الأونلاين تصبح تذاكر عند **ACCEPT المحلي (ACK)**، لا عند وصولها
    إلى `online_order_inbox`. الطلب المعلّق لا يُطبخ ولا يُطبع.

## 14. ما لم يُنفّذ ولماذا

| البند | السبب |
|---|---|
| دعم ESC/POS codepage عربي قابل للضبط | يحتاج جهازاً/طابعة حقيقية لمعايرة `ESC t` |
| اكتشاف طابعات الشبكة تلقائياً (mDNS/SNMP) | خارج نطاق الدفعة، ويحتاج شبكة حقيقية |
| طباعة الفواتير الحرارية من الخادم | الدفعة تخص تذاكر المطبخ؛ فاتورة العميل ما زالت من المتصفح |
| عمل worker طباعة مستقل متعدد العمليات | يحتاج قفل موزّع/طابور خارجي؛ غير مبرر محلياً |
| ACL مستخدم↔فرع | قرار معماري أوسع من المطبخ؛ يتطلب مراجعة كل المسارات |
| تقليم مهام الطباعة | سجل تشغيلي؛ لا حذف تلقائي بلا سياسة معتمدة |
| virtual scrolling في KDS | تحسين أداء لاحق عند وجود قياس ميداني |
| طابعة كاشير/فاتورة منفصلة عن محطة | يمكن تمثيلها كمحطة `cashier` لاحقاً |
| إشعار صوتي/Desktop notification في KDS | لم يُطلب صراحة؛ يمكن إضافته لاحقاً |

## 15. الفرع وآخر التزام

- **الفرع:** `arena/99270195-menu`
- **القاعدة:** `main` @ `df0c82d`
- **آخر التزام تنفيذ (كود + اختبارات):** `b4ea5ab`
  — `feat(kitchen): unified tickets, durable SSE replay, and print queue`
- **التوثيق:** هذا الملف + تحديث `docs/MASTER_PLATFORM_PROGRESS.md`.
- **PR #30:** مفتوح، غير مدموج، وغير منشور. لا نشر سحابي/دوال في هذه الدفعة.

## 16. التحقق المنفّذ

- `npm test`: **491 اختباراً — 482 ناجح، 0 فاشل، 9 متجاوز**.
- `npm run check`: **15/15** (20 شاشة).
- `npm run smoke`: **28/28** (أضيف مسار `printers`).
- `npm run pwa:build`: **86 أصلاً**.
- فحص تشغيلي إضافي:
  - بيع POS أنشأ تذكرة `grill` ومهمة طباعة ملف، وطُبعت فعلياً في ملف اختبار.
  - إعادة نفس `idempotencyKey` لم تضاعف الفاتورة/التذكرة.
  - طابعة شبكة مغلقة أبقَت البيع ناجحاً، والمهمة `queued` بعد محاولة فاشلة.
  - ACK أونلاين أنشأ تذكرة واحدة، وإعادة ACK أعادت `duplicate`.
  - SSE أعاد `kitchen.ticket.created` من `Last-Event-ID` دون `reset`.
- **غير مختبر:** طابعة حرارية مادية، انقطاع كهرباء أثناء الطباعة، عدة
  عمليات خدمة على نفس الملف.
