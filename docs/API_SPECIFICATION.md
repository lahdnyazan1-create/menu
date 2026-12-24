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
| POS/Sales | `POST /api/v1/sales`, `POST /api/v1/sales/{id}/refund`, `GET /api/v1/sales/{id}` | السيرفر يحسب |
| Cash | `POST /api/v1/cash-sessions`, `POST /api/v1/cash-sessions/{id}/close` | — |
| Inventory | `GET/POST /api/v1/inventory/items`, `POST /api/v1/inventory/movements`, `POST /api/v1/inventory/counts` | Domain validation |
| Purchasing | `POST /api/v1/purchase-orders`, `POST /api/v1/purchase-orders/{id}/receive` | — |
| Recipes | `POST /api/v1/recipes`, `GET /api/v1/recipes/{id}/cost` | — |
| Accounting | `POST /api/v1/journal-entries`, `POST /api/v1/vat/settle` | قيود متوازنة فقط |
| Menu | `POST /api/v1/menu/categories`, `POST /api/v1/menu/products`, `POST /api/v1/menu/publish` | Publish = outbox |
| Orders | `GET /api/v1/orders/inbox?cursor=`, `POST /api/v1/orders/{id}/ack` | ACK بعد Commit |
| Devices | `GET/POST/PATCH /api/v1/devices` | — |
| Sync | `GET /api/v1/sync/status`, `POST /api/v1/sync/retry` | — |
| Backup | `POST /api/v1/backups`, `GET /api/v1/backups`, `POST /api/v1/backups/{id}/restore` | — |
| Health | `GET /api/v1/health` | — |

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
