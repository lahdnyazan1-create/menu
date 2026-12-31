# Lamsa — مواصفات الـ API (API Specification)

> **حالة المستند:** تدقيق للعقود الحالية + اقتراح عقود v1. **لا تغيير منفذ.**
> **المرجع الفعلي:** `platform-service/server.mjs` و`functions/index.js`.
> **ملاحظة:** لا يوجد اليوم أي مسار `/api/v1/`؛ كل المسارات الحالية غير مُصدَّرة
> برقم إصدار. هذا أحد أهم النواقص.

---

## 1. المصادقة والعزل

### Local API

كل طلب بيانات (ما عدا `/health` و`POST /api/auth/login` و`POST /api/local/session`)
يتطلب:

```http
X-Device-Key: <device-key>
Authorization: Bearer <token>
X-Lamsa-Client: ops
X-Tenant-Id: <tenant>        # اختياري لكن يتحقق منه
X-App-Version: <version>     # اختياري للتتبع
Content-Type: application/json  # للطلبات المتغيرة
```

- مفتاح الجهاز يُخزَّن كـ SHA-256 فقط، ويمكن إلغاؤه/تدويره.
- الجلسة HMAC-SHA256، صالحة 12 ساعة، مربوطة بـ `uid + deviceId + session_epoch + key_epoch`.
- `POST` يتطلب JSON + `X-Lamsa-Client` (حماية CSRF) + Origin مسموح.
- `Host` غير مسموح → `421 HOST_NOT_ALLOWED` (منع DNS rebinding).
- حد دخول: 6 محاولات / 15 دقيقة لكل بريد+IP؛ حد أخطاء جهاز لكل IP.

### Cloud API

- Firebase Auth ID Token + Custom Claims (`platformAdmin` للوحة المنصة).
- Cloud Functions تتحقق من العضوية والدور والميزة والترخيص والحدود.
- `opsHealth` عام عمداً ولا يعيد بيانات.
- Public Menu يقرأ Firestore مباشرة، وليس عبر API منشور (انحراف).

---

## 2. Local API — الحالي

| Method | Path | Auth | الوظيفة | ملاحظات |
|---|---|---|---|---|
| GET | `/health` | عام | `ok`, `tenantId`, `storage`, `schema`, `provisioned`, `license`, `edition`, `cursor` | لا بيانات تشغيل |
| POST | `/api/local/session` | loopback فقط + `x-lamsa-client` | جلسة سطح مكتب تلقائية | موجود فقط `desktopMode`; يعيد token/user/deviceKey |
| POST | `/api/auth/login` | مفتاح جهاز | بريد/كلمة مرور | يعيد token + user |
| POST | `/api/platform/config` | مفتاح جهاز | تطبيق Config موقّع | يتحقق التوقيع، يرفض config أقدم |
| GET | `/api/me` | جلسة | المستخدم + الاستحقاقات | `storage` من config |
| POST | `/api/auth/password` | جلسة | تغيير كلمة المرور | يبطل الجلسات ويعيد token جديداً |
| GET | `/api/config` | جلسة | Config الحالي/الترخيص | يعيد config كاملاً |
| GET | `/api/state?since=N&limit=N` | جلسة | Pagination بمؤشر ثابت | حد 1000/صفحة، `INVALID_LIMIT`/`INVALID_CURSOR` |
| GET | `/api/stats` | جلسة | عدّادات/حجم/seq | — |
| GET | `/api/audit?limit=N` | `audit.view` | سجل التدقيق | حد 1000 |
| GET | `/api/v1/inventory/balances` | `inventory.view` | أرصدة المخزون + قيمة + حالة | من SQLite فقط |
| GET | `/api/v1/inventory/movements` | `inventory.view` | حركات المخزون مع Pagination | `limit` 1..500 + `cursor` |
| POST | `/api/v1/inventory/receipts` | `inventory.receive` | استلام مخزون ومتوسط تكلفة | idempotency + قيد مشتريات |
| POST | `/api/v1/inventory/waste` | `inventory.waste` | تالف + قيد | لا يتجاوز المتاح |
| POST | `/api/v1/inventory/count` | `inventory.count` | جرد + تسوية | قيد فرق متوازن |
| POST | `/api/v1/inventory/transfers` | `inventory.transfer` | تحويل بين الفروع | منع النقص |
| POST | `/api/v1/inventory/items` | `inventory.items.manage` | صنف مخزون + رصيد افتتاحي | idempotent |
| POST | `/api/v1/shifts` | `shift.manage` | فتح وردية صندوق خادمية | idempotency + وردية واحدة/فرع |
| POST | `/api/v1/shifts/{id}/close` | `shift.manage` | إقفال الوردية + قيد الفرق | replay لا يضاعف |
| POST | `/api/v1/shifts/{id}/cash` | `shift.manage` | إيداع/سحب نقدي صريح داخل الوردية (`direction`, `amount`, `counterAccount`, `memo`) | قيد `shift_cash` + idempotency + يظهر في Z |
| GET | `/api/v1/shifts/{id}/z-report` | `shift.manage` | تقرير Z + إجماليات | بلا بيانات عملاء |
| POST | `/api/commit` | `sales.create`/... حسب store | كتابة دفعة وثائق JSON | **نقطة الخطر الأساسية** |
| GET | `/api/ops/pending` | `sync.view` | بيانات وصفية للعمليات المعلّقة | لا `payload`؛ Pagination `cursor` |
| GET | `/api/ops/pending?view=payload` | `sync.manage` | حمولات كاملة لعامل مزامنة مصرّح | تدقيق `sync.payload.view` |
| POST | `/api/ops/ack` | `sync.manage` | تعليم عمليات كمُرسلة | تدقيق `sync.ack` بلا مفاتيح |
| GET | `/api/devices` | `devices.view` | قائمة الأجهزة + الحد | — |
| POST | `/api/devices` | `devices.manage` | إنشاء جهاز ومفتاح | المفتاح يُعرض مرة واحدة |
| PATCH | `/api/devices` | `devices.manage` | إعادة تسمية/إلغاء | منع إلغاء الجهاز الحالي |
| POST | `/api/devices/rotate` | `devices.manage` | تدوير مفتاح الجهاز | token جديد |
| GET | `/api/users` | `staff.view` | المستخدمون | — |
| POST | `/api/users` | `staff.manage` | إنشاء مستخدم | scrypt، حد المستخدمين |
| PATCH/POST | `/api/users/update` | `staff.manage` | تعديل مستخدم | حماية المالك |
| POST | `/api/backup` | `settings.manage` | SQLite backup | يعيد مسار/حجم |
| GET | `/api/backups` | `settings.view` | قائمة النسخ | — |
| POST | `/api/restore` | `settings.manage` | استعادة نسخة | نسخ ملف فوق القاعدة |
| POST | `/api/import/preview` | `settings.manage` | Dry-run صارم لملف JSON أساسي | لا كتابة؛ 422 `IMPORT_INVALID` |
| POST | `/api/import/apply` | `settings.manage` | تطبيق ذرّي بعد نسخة موثقة | 400 `BACKUP_REQUIRED`/409 `BACKUP_NOT_VERIFIED` |

### 2.1 شكل `/api/commit`

```json
{
  "idempotencyKey": "c_...",
  "atomic": true,
  "ops": [
    { "type": "set", "store": "sales", "id": "sale_...", "payload": {}, "baseVersion": null },
    { "type": "delete", "store": "products", "id": "prod_..." }
  ]
}
```

الاستجابة:

```json
{ "ok": true, "duplicate": false, "applied": [], "duplicates": [], "conflicts": [], "cursor": 42 }
```

- كل `store/id` يمر عبر `SAFE_ID`.
- `appendOnly` للمبيعات/القيود/الحركات/المدفوعات/المرتجعات/التسليم/أوامر الشراء.
- تعارض `baseVersion` = `409` وإلغاء الدفعة كاملة.
- **لكن** السيرفر لا يعيد حساب البيع أو المخزون أو الضريبة؛ يثق بالـ payload.

### 2.2 أخطاء حالية

`UNAUTHORIZED`, `UNAUTHENTICATED`, `FORBIDDEN`, `TENANT_MISMATCH`,
`DEVICE_REVOKED`, `TOO_MANY_ATTEMPTS`, `INVALID_CREDENTIALS`,
`CONFIG_REQUIRED`, `LICENSE_INACTIVE`, `TENANT_INACTIVE`,
`FEATURE_NOT_ENTITLED`, `PERMISSION_DENIED`, `LIMIT_EXCEEDED`,
`INVALID_INPUT`, `NOT_FOUND`, `BACKUP_NOT_FOUND`, `STALE_CONFIG`,
`BAD_SIGNATURE`, `ORIGIN_NOT_ALLOWED`, `CSRF_HEADER_REQUIRED`,
`UNSUPPORTED_MEDIA_TYPE`, `HOST_NOT_ALLOWED`.

---

## 3. Cloud API — الحالي

### 3.1 Callable Functions

| Function | المنطقة | الوظيفة | التحقق |
|---|---|---|---|
| `opsCommitSale` | europe-west1 | بيع كامل (مخزون/قيد/ولاء/توصيل) | عضو + صلاحية + ميزة + ترخيص + حدود |
| `opsRunOperation` | europe-west1 | استرداد/هدر/جرد/تحويل/شراء/توصيل/وردية/ضريبة | عملية محددة + صلاحية |
| `opsSyncPush` | europe-west1 | دفع دفعات وثائق عامة | access map + idempotency + limits |
| `opsSyncPull` | europe-west1 | سحب تغييرات منذ cursor | عضوية |
| `tenantResolve` | europe-west1 | هوية/ميزات/صلاحيات المطعم | عضوية |
| `platform*` | europe-west1 | 17 دالة إدارة منصة/ترخيص/دعوة | `platformAdmin` + Permission |
| `opsHealth` | europe-west1 | HTTP صحة | عام، بلا بيانات |

### 3.2 الثغرة التعاقدية

- `opsSyncPush` يقبل `products/sales/...` كوثائق عامة، وليس عبر Domain API؛
  أي عميل مخوّل يمكنه كتابة بيع غير محسوب إذا استخدمه مباشرة.
- Public Menu لا يستدعي `GET /api/v1/public/menu/{slug}`؛ يقرأ Firestore.
- Orders لا تمر بـ Callable/HTTP؛ `addDoc` مباشر من المتصفح.
- لا توجد APIs لـ:
  `publishing`, `orders delivery`, `backup upload`, `monitoring`.

---

## 4. عقود v1 المقترحة (للمراجعة)

### 4.1 Local API v1

| Group | Endpoints | ملاحظات |
|---|---|---|
| Auth | `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout` | Refresh صريح |
| POS/Sales | `POST /api/v1/sales`, `POST /api/v1/refunds`, `POST /api/v1/sales/{id}/collect`, `GET /api/v1/sales/{id}` | السيرفر يحسب؛ التحصيل يقبل `{idempotencyKey,amount,paymentAccount,date,memo}` |
| Cash | `POST /api/v1/cash-sessions`, `POST /api/v1/cash-sessions/{id}/close` | — |
| Inventory | `GET/POST /api/v1/inventory/items`, `POST /api/v1/inventory/movements`, `POST /api/v1/inventory/counts` | Domain validation |
| Purchasing | `GET/POST /api/v1/purchase-orders`, `POST /api/v1/purchase-orders/{id}/send`, `POST /api/v1/purchase-orders/{id}/receive` | استلام جزئي/كامل + Idempotency |
| Recipes | `GET /api/v1/recipes`, `GET /api/v1/recipes/{productId}`, `PUT /api/v1/recipes/{productId}` | تكلفة من مخزون الفرع + Cost snapshot |
| Accounting | `GET/POST /api/v1/journals`, `GET /api/v1/accounting/trial-balance` | رفض القيد غير المتوازن |
| VAT | `GET /api/v1/vat/summary`, `POST /api/v1/vat/settlements`, `GET /api/v1/fiscal-periods`, `POST /api/v1/fiscal-periods/{id}/reopen` | إقفال فترة + إعادة فتح بصلاحية |
| Menu/Publishing | `GET /api/v1/publishing/preview`, `GET /api/v1/publishing/status`, `POST /api/v1/publishing/menu` | HMAC + Hash idempotent؛ بلا تكلفة/مخزون |
| Orders | `GET/POST /api/v1/orders/inbox`, `POST /api/v1/orders/inbox/{id}/ack`, `GET /api/v1/events` | ACK صريح بعد Commit + SSE |
| Devices | `GET/POST/PATCH /api/v1/devices` | تدوير/إبطال موجود |
| Sync | `GET /api/v1/sync/status`, `POST /api/v1/sync/retry` | — |
| Backup | `POST /api/backup`, `GET /api/backups`, `POST /api/restore` | `encrypt:true` + `retentionKeep`؛ مفتاح `LAMSA_BACKUP_KEY` |
| Health/License | `GET /api/health`, `GET /api/v1/licensing/status`, `POST /api/v1/licensing/heartbeat` | Grace ثم Read-only + Clock skew |
| Migration | `platform-service/migrations/index.mjs` | فهارس `sales/journal/stock` + Inbox مع Rollback |
| Monitoring | `POST /api/v1/monitoring/heartbeat`, `GET /api/v1/monitoring/status` | حمولة بلا PII + HMAC |
| Backup Cloud | `POST /api/backups/upload` | يرفع `.enc` فقط ويوقّع البيانات الوصفية |

### 4.1.1 عقود v1 المنفذة (M1.4–M1.8)

كل المسارات التالية تتطلب `Authorization: Bearer <token>` وصلاحية محددة، وترجع
`{ ok: true, ... }` أو `{ ok: false, error, message }`.

| Endpoint | الصلاحية | الطلب/الاستجابة |
|---|---|---|
| `POST /api/v1/sales/{id}/collect` | `sales.create` | `{idempotencyKey,amount,paymentAccount,date?,memo?}`؛ يرفض `amount > due` (400 `OVERPAYMENT`) و`due=0` (409 `NOTHING_DUE`)؛ القيد مدين صندوق/بنك/محفظة ودائن `1100`. يُثبِّت تحديث الفاتورة عبر `overwriteStores:['sales']` |
| `POST /api/v1/refunds` | `sales.refund` | `{idempotencyKey,saleId,amount?,reason?,items?,refundAccount?}`؛ `refundAccount` ∈ `1000/1010/1020/1030`. يُلغي الذمة أولاً ثم يرد المدفوع؛ `cashRefund` للصندوق فقط. يحدّث `sales` و`deliveries` عبر `overwriteStores` |
| `GET /api/v1/inventory/balances?branchId&low=1` | `inventory.view` | `rows[{itemId,name,unit,qty,avgCost,value,minQty,low}]` |
| `GET /api/v1/inventory/movements?branchId&itemId&limit&cursor` | `inventory.view` | حركات مثبتة + `total/hasMore/nextCursor` |
| `POST /api/v1/inventory/receipts` | `inventory.receive` | `{idempotencyKey,branchId,lines[{itemId,qty,unitCost}],supplierId?,invoiceNo?,paid?,paymentMethod?}` |
| `POST /api/v1/inventory/waste` | `inventory.waste` | `{idempotencyKey,branchId,itemId,qty,reason}` |
| `POST /api/v1/inventory/count` | `inventory.count` | `{idempotencyKey,branchId,counts[{itemId,countedQty}]}` |
| `POST /api/v1/inventory/transfers` | `inventory.transfer` | `{idempotencyKey,fromBranchId,toBranchId,lines,note}` |
| `POST /api/v1/inventory/items` | `inventory.manage` | `{idempotencyKey,name,unit,unitCost,minQty,openingQty,branchId}` |
| `GET /api/v1/purchase-orders?branchId&status&supplierId&limit&cursor` | `purchasing.view` | `rows[+supplierName,remainingLines]` |
| `POST /api/v1/purchase-orders` | `purchasing.manage` | `{idempotencyKey,branchId,supplierId,lines[{itemId,qty,unitCost}],notes}` |
| `POST /api/v1/purchase-orders/{id}/send` | `purchasing.manage` | يرجع `duplicate:true` عند الإرسال المكرر |
| `POST /api/v1/purchase-orders/{id}/receive` | `purchasing.receive` | `{idempotencyKey,receivedLines?,paid?,paymentMethod?,invoiceNo?}`؛ الافتراضي استلام المتبقي؛ يرفض تجاوز المتبقي (`INVALID_QTY`) |
| `GET /api/v1/recipes?branchId` | `recipes.view` | `recipes[{productId,cost,margin,suggestion,snapshot}]` |
| `GET /api/v1/recipes/{productId}?branchId` | `recipes.view` | وصفة واحدة (404 `RECIPE_NOT_FOUND`) |
| `PUT /api/v1/recipes/{productId}` | `recipes.manage` | `{idempotencyKey,lines,yieldQty,laborMinutes,laborRatePerHour,overheadPct,targetMarginPct}` ← تكلفة من مستويات الفرع + snapshot |
| `GET /api/v1/journals?branchId&from&to&limit&cursor` | `accounting.view` | قيود مرتبة تنازلياً + صفحات |
| `POST /api/v1/journals` | `accounting.journal` | `{idempotencyKey,date,memo,lines[{account,debit,credit}],branchId}`؛ 422 `UNBALANCED_JOURNAL` |
| `GET /api/v1/accounting/trial-balance?branchId` | `accounting.view` | `rows[] + debit + credit + balanced` |
| `GET /api/v1/vat/summary?from&to&branchId` | `accounting.view` | `outputVat,inputVat,due,rows[]` |
| `POST /api/v1/vat/settlements` | `accounting.vat` | `{idempotencyKey,from,to,branchId}`؛ يقفل الفترة وينشئ قيد تسوية متوازن؛ 409 `PERIOD_CLOSED` |
| `GET /api/v1/fiscal-periods` | `accounting.view` | `periods[{id,from,to,status,journalId,due}]` |
| `POST /api/v1/fiscal-periods/{id}/reopen` | `settings.manage` | يحوّل الحالة إلى `reopened` ويسجل تدقيقاً |

**النسخ الاحتياطي (M3):** حاوية AES-256-GCM بصيغة `LMBK1 | salt(16) | iv(12) | tag(16) | ciphertext`؛
لا يُقبل `encrypt` بلا `LAMSA_BACKUP_KEY` (503)، والاستعادة المشفرة تنشئ نسخة
`safety-` قبل الاستبدال. `retentionKeep` بين 1 و365 ويحفظ الأحدث ونسخ safety.

**قواعد الاستلام:** لا مخزون مزدوج (سطر `stockMove` واحد لكل استلام)، أرصدة متوسط
مرجح، تجاوز الكمية أو الكلفة يُرفض بذرّة كاملة (لا تغيير في الحالة)، والقيد
المحاسبي الناتج متوازن دائماً.

### 4.2 Cloud API v1

| Group | Endpoints |
|---|---|
| Public Menu | `GET /api/v1/public/menu/{slug}`, `GET /api/v1/public/menu/{slug}/version` |
| Orders | `POST /api/v1/orders/{slug}`, `GET /api/v1/orders/{slug}/status/{orderId}` |
| Licensing | `POST /api/v1/licensing/refresh`, `GET /api/v1/licensing/config/{installationId}` |
| Devices | `POST /api/v1/devices/register`, `POST /api/v1/devices/revoke` |
| Publishing | `POST /api/v1/publishing/menu` (Local/Server-to-Server) |
| Backups | `POST /api/v1/backups/upload`, `GET /api/v1/backups` |
| Monitoring | `POST /api/v1/monitoring/heartbeat` |

### 4.3 قواعد العقد

- كل طلب: Schema تحقق + حدود حجم + مفاتيح Idempotency حيث يلزم.
- كل استجابة: `{ ok, data?, error?, code?, requestId }` موحّد.
- كل خطأ: رمز ثابت + HTTP Status + رسالة عربية + تفاصيل آمنة.
- كل مسار إنتاجي: إصدار في المسار، و`Sunset` للقديم.
- لا تُرجع الأسرار/مسارات الملفات الداخلية/هاشات كلمات المرور.

---

## 5. خطة التوافق

1. إبقاء `/api/commit` و`/api/state` للتوافق مع الأجهزة المثبتة.
2. إضافة `/api/v1/*` بجانبها، مع تحويل الواجهة تدريجياً.
3. تفعيل `Legacy Commit: read-only/flag` بعد اجتياز كل الوحدات.
4. توثيق كل انتقال في `docs/SYNC_PROTOCOL.md` و`TEST_REPORT.md`.
5. لا حذف مسار قبل إصدار عميل جديد واختبار تراجع.

---

## 6. فجوات الاختبار

- لا اختبار Emulator لعقود Callable أو Firestore Rules.
- لا اختبار عقد OpenAPI/JSON Schema.
- لا اختبار Fuzz للـ payload أو أحجام كبيرة.
- لا اختبار إعادة المحاولة/الانقطاع على مستوى HTTP الحقيقي.
- لا اختبار توافق إصدارات العملاء.

---

# V3 — الإضافات المنفذة (2026-12-21)

> **سياق:** هذا القسم يحدّث المستند أعلاه. المستند الأصلي كان تدقيقاً قبل
> التنفيذ؛ كل ما يلي منفّذ ومختبر.

## 7. كتالوج v1

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/v1/categories` | GET, POST | `menu.manage` |
| `/api/v1/categories/:id` | GET, PATCH, DELETE | `menu.manage` |
| `/api/v1/products` | GET, POST | `menu.manage` |
| `/api/v1/products/:id` | GET, PATCH, DELETE | `menu.manage` |

قواعد:

- الكتابة تتطلب `idempotencyKey` (body أو `x-idempotency-key` أو query)
  بصيغة `^[A-Za-z0-9:_-]{8,120}$`.
- نفس المفتاح + نفس البصمة = إعادة النتيجة (`duplicate:true`).
- نفس المفتاح + حمولة مختلفة = `409 IDEMPOTENCY_CONFLICT`.
- `GET /api/v1/products` يدعم `categoryId`, `active`, `limit≤500`, `cursor`.
- الاستجابة: `{ok, rows, total, hasMore, nextCursor}`.
- أخطاء: `UNKNOWN_CATEGORY`, `INVALID_PRICES`, `INVALID_EXTRAS`,
  `CATEGORY_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `CATEGORY_NOT_EMPTY`,
  `ID_REQUIRED`, `INVALID_LIMIT`, `INVALID_CURSOR`.
- الكتابة تمر بـ`authorizeOps` (ميزة + ترخيص + حدود).

## 8. النشر

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/v1/publishing/preview` | GET | `settings.view` |
| `/api/v1/publishing/status` | GET | `settings.view` |
| `/api/v1/publishing/history` | GET | `settings.view` |
| `/api/v1/publishing/menu` | POST | `settings.manage` |
| `/api/v1/publishing/rollback` | POST | `settings.manage` |

- `menu`: `{force?, queue?}` → `200 {version,hash,...}` أو `202 {job}`.
- `rollback`: `{version}` → إصدار جديد ببصمة الهدف.
- `PUBLISH_NOT_CONFIGURED` = 503، فشل السحابة = 502.

## 9. الطلبات

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/v1/orders/inbox` | GET, POST | `sales.view` / `sales.create` |
| `/api/v1/orders/inbox/:id/ack` | POST | `sales.create` |
| `/api/v1/orders/inbox/sync` | POST | `sales.create` |
| `/api/v1/orders/inbox/sync/status` | GET | `settings.manage` |

- `sync` يشغّل Worker دورة واحدة؛ `503 DELIVERY_NOT_CONFIGURED` بلا إعداد.
- `GET inbox` يدعم `status=pending|acked|all`, `limit≤100`, `cursor`.

## 10. الترخيص

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/v1/licensing/status` | GET | جلسة |
| `/api/v1/licensing/heartbeat` | POST | جلسة |
| `/api/v1/licensing/register` | POST | `settings.manage` |
| `/api/v1/licensing/refresh` | POST | `settings.manage` |

## 11. الصادر

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/v1/outbox` | GET, POST | `settings.view` / `settings.manage` |
| `/api/v1/outbox/drain` | POST | `settings.manage` |
| `/api/v1/outbox/:id` | GET | `settings.manage` |
| `/api/v1/outbox/:id/retry` | POST | `settings.manage` |
| `/api/v1/outbox/:id/cancel` | POST | `settings.manage` |

الأنواع: `menu.publish`, `backup.upload`, `license.refresh`,
`orders.delivery`.

## 12. النسخ

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/backups/upload` | POST | `settings.manage` |
| `/api/backups/download` | POST | `settings.manage` |

- `queue:true` يضع المهمة في الصادر.
- `download {name, restore?}`: تنزيل مشفر، واختيارياً استعادة بنسخة أمان.

## 13. إزالة القديم

- `/api/commit` → `410 LEGACY_COMMIT_REMOVED` في الإنتاج.
- `allowLegacyCommit` خيار اختبارات فقط.
- حُذفت دوال الكتابة السحابية الأربع.
- `/api/state` يبقى للقراءة/المزامنة.

## 14. صيغة الأخطاء

```json
{ "ok": false, "error": "CODE", "message": "رسالة عربية" }
```

رموز الحالة: 400 مدخل، 401 جلسة، 403 صلاحية/ترخيص، 404 غير موجود،
405 طريقة، 409 تعارض/تكرار، 410 مسار مُزال، 413 حجم، 422/409 قاعدة عمل،
502 فشل سحابي، 503 إعداد ناقص، 500 داخلي.

## 15. الصالة والطاولات والمطبخ (الدفعة 4)

| المسار | الطريقة | الصلاحية |
|---|---|---|
| `/api/v1/tables?branchId=` | GET | `tables.view` |
| `/api/v1/kitchen?branchId=&station=` | GET | `kitchen.view` |
| `/api/v1/tables/actions` | POST | حسب `action` |

`POST` body:

```json
{ "action": "session.open", "idempotencyKey": "8-120 chars", "...": "حقول الإجراء" }
```

الإجراءات: `zone.save|toggle|delete`, `table.save|delete|clean`,
`session.open|add-item|update-item|send|bill|transfer|merge|split|cancel|settle`,
`reservation.create|status`, `ticket.status`.

- الرد الناجح: `{ "ok": true, ...نتيجة الإجراء }` (مثلاً `session`, `sale`, `tickets`).
- إعادة الإرسال بنفس المفتاح/الجسم: `{ "ok": true, "duplicate": true, "result": {...} }`.
- نفس المفتاح بجسم مختلف: `409 IDEMPOTENCY_CONFLICT`.
- رفض قاعدة العمل: `422` مع `error` و`message` عربيين.
- `session.settle` يتطلب `tables.operate` + `sales.create`، ويُنشئ فاتورة/قيداً/مخزوناً عبر نفس محرك البيع.
- `/api/v1/sales` يرفض `TABLE_HAS_OPEN_SESSION` إذا أُرسل `tableId` لطاولة لها جلسة مفتوحة؛ التسوية من `session.settle` فقط.

## 16. المطبخ الموحّد والبث والطباعة (الدفعة 5)

| المسار | الطريقة | الصلاحية | ملاحظات |
|---|---|---|---|
| `/api/v1/events?channels=kitchen&branchId=` | GET | `kitchen.view` | SSE؛ `Last-Event-ID` في الترويسة، `id:` لكل حدث |
| `/api/v1/kitchen/stations` | GET | `kitchen.view` | المحطات الفعلية |
| `/api/v1/kitchen/stations` | POST | `kitchen.manage` | `{ stations: [{id,name,order,active}], idempotencyKey }` |
| `/api/v1/kitchen/printers` | GET | `kitchen.view` | طابعات + `lastJob` + `stats`؛ `?branchId=` |
| `/api/v1/kitchen/printers` | POST | `kitchen.printers.manage` | `{ action: save|delete|test, ... }` |
| `/api/v1/kitchen/print-jobs` | GET | `kitchen.print` | `status`, `branchId`, `limit≤500`, `offset` |
| `/api/v1/kitchen/print-jobs` | POST | حسب الإجراء | `retry` (`kitchen.print`), `cancel` (`kitchen.printers.manage`), `reprint` (`kitchen.reprint`), `mark-printed` (`kitchen.print`) |

إجراءات المهام تقبل `branchId` اختيارياً وترفض المهمة إن كانت لفرع آخر.
مهام `printing` العالقة تُعاد إلى `queued` عند إعادة تشغيل الخدمة.

إضافات `POST /api/v1/tables/actions`:

- `ticket.item.cancel` → `kitchen.update`: `{ id, lineId?|index?, reason? }`
- `ticket.reopen` → `kitchen.update + kitchen.manage`: `{ id, reason? }`

تذاكر المطبخ تُنشأ أيضاً من:

- `POST /api/v1/sales` داخل نفس معاملة `db.applyCommit` (POS/توصيل).
- `POST /api/v1/orders/inbox/:id/ack` قبل وسم الطلب `acked` (أونلاين).
- `session.send` للطاولات (فروقات فقط، مع دمج في التذكرة المفتوحة).

أنواع أحداث SSE: `kitchen.ticket.created|updated|cancelled|ready`,
`kitchen.station.updated`, `kitchen.printer.updated`, `kitchen.printer.status`.
`event: reset` يعني فجوة في السجل ويجب إعادة تحميل الحالة.

## 17. الرواتب الأساسية (Basic Payroll)

| المسار | الطريقة | الصلاحية | ملاحظات |
|---|---|---|---|
| `/api/v1/payroll?month=YYYY-MM&branchId=` | GET | `staff.payroll.view` | معاينة كشف الشهر/الفرع + آخر 24 كشفاً؛ لا كتابة |
| `/api/v1/payroll/run` | POST | `staff.payroll.manage` | `{ month, branchId?, idempotencyKey }` — كشف واحد لكل شهر/فرع، قيد `5100/1120/2200` |
| `/api/v1/payroll/{id}/pay` | POST | `staff.payroll.manage` | `{ paymentAccount: 1000|1010|1020, date?, idempotencyKey }` — صرف الصافي مرة واحدة، قيد `2200/حساب الصرف` |

- «معاينة» تعيد `rows`, `totals`, `postedRun`, `blockedReason`؛ لا تعدّل الحالة.
- الراتب والبدلات من `members.salaryMonthly` و`salaryAllowances` (بالقرش).
- خصم السلف يستهلك السلف المستحقة (`1120`) حتى سقف الإجمالي، ويُلغي طلبات
  خصم الراتب المعلّقة ويستبدلها بتسوية `payroll` مرحّلة — بلا خصم مزدوج.
- كشف الشهر/الفرع الواحد لا يُكرّر؛ إعادة الإرسال بنفس `idempotencyKey` ترجع
  نفس الكشف/القيد.
- **حدود:** لا ضرائب/تأمينات/حضور/بصمة، لا صرف جزئي، لا توزيع مراكز تكلفة.
