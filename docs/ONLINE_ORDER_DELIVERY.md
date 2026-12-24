# تسليم طلبات الأونلاين (Online Order Delivery)

> **الضمان:** at-least-once على مستوى التسليم، وidempotent على مستوى التثبيت.
> لا ACK قبل تثبيت الطلب في SQLite.

## 1. التدفق

```
العميل → publicOrder (Cloud)
            │ تحقق + إعادة تسعير + idempotency
            ▼
Firestore orders { deliveryStatus: pending_delivery }
            ▲
            │ POST action=list (HMAC + timestamp)
            │
order-delivery-worker (Local)
            │ 1) تحقق من HMAC للطلب
            │ 2) INSERT OR IGNORE في online_order_inbox
            │ 3) COMMIT محلي
            ▼
POST action=ack { ids } → deliveryStatus=acknowledged
```

## 2. نقاط النهاية السحابية

`orderDelivery` — Cloud Function، `POST` فقط:

| action | الحقول | النتيجة |
|---|---|---|
| `list` | `tenantId, cursor?, limit≤50` | `{ ok, orders[], nextCursor }` |
| `ack` | `tenantId, ids[]` | `{ ok, acknowledged[] }` |

- الترويسات: `x-lamsa-timestamp`, `x-lamsa-signature`.
- التوقيع: `HMAC-SHA256(secret, timestamp\ncanonicalJson(body))`.
- فرق الوقت المسموح ±300 ثانية.
- كل Order يحمل `signature` = HMAC v2 على
  `tenantId\ncloudId\nversion\nsignedAt\ncanonicalJson(order)`،
  مع `signatureVersion:2` و`signedAt`؛ التوقيع إلزامي للطلبات الجديدة.
- صلاحية التوقيع: 10 دقائق في الماضي، ودقيقتان في المستقبل كحد أقصى.

## 3. العامل المحلي

`platform-service/sync/order-delivery-worker.mjs`

| العنصر | القيمة |
|---|---|
| الدورة الافتراضية | 15 ثانية + backoff حتى 60 ثانية |
| حجم الدفعة | 25 |
| مهلة الشبكة | 15 ثانية |
| التخزين | `online_order_inbox` (`cloud_id UNIQUE`) |
| المؤشر | `meta.order_delivery_cursor` (`createdAtIso|cloudId`) |
| آخر نتيجة | `meta.order_delivery_last` |
| عدّاد الفشل | `failures` في حالة العامل |

### قواعد الأمان

1. توقيع الطلب يُتحقق قبل الإدخال. توقيع تالف = رفض + لا ACK.
2. إعادة استلام نفس `cloudId` لا تُنشئ صفاً ثانياً.
3. ACK لا يُرسل إلا للطلبات المثبتة أو الموجودة مسبقاً.
4. فشل ACK لا يقدّم المؤشر؛ تُعاد المحاولة.
5. لا حذف للطلبات المكررة؛ UNIQUE يكفي.
6. ACK يتطلب تطابق مجموعة المعرفات المرسلة مع المثبتة (`ACK_MISMATCH`)،
   فلا تأكيد جزئي يخفي طلباً.
7. أي رفض توقيع/تحقق يجمّد المؤشر (`ORDER_REJECTED`) ويُعيد الدفعة لاحقاً.
8. الدفعات مرتبة بـ`createdAtIso` ثم `documentId`، فلا تفويت عند تساوي الوقت.

## 4. نقاط النهاية المحلية

| المسار | الصلاحية | الوظيفة |
|---|---|---|
| `POST /api/v1/orders/inbox/sync` | `sales.create` | تشغيل دورة فورية |
| `GET /api/v1/orders/inbox/sync/status` | `settings.manage` | الحالة/المؤشر/آخر نتيجة |
| `GET /api/v1/orders/inbox` | `sales.view` | عرض الصندوق |
| `POST /api/v1/orders/inbox/:id/ack` | `sales.create` | ACK يدوي |

## 5. الحالات

| الحالة | المعنى |
|---|---|
| `pending_delivery` | في السحابة، لم يُستلم محلياً |
| `pending` | في SQLite، لم يُعتمد في الواجهة |
| `acked` | تم التسليم والتأكيد |
| `acknowledged` | حالة السحابة بعد ACK |

## 6. الإعداد

```bash
LAMSA_DELIVERY_URL=https://.../orderDelivery
LAMSA_DELIVERY_SECRET=<سر عشوائي قوي>
```

غياب الإعداد:

- `POST /api/v1/orders/inbox/sync` → `503 DELIVERY_NOT_CONFIGURED`.
- العامل التلقائي لا يبدأ.

## 7. التشغيل والمراقبة

- يبدأ تلقائياً مع `listen` ما لم يُضبط `autoStartDelivery: false`.
- يُوقف عند `close()`.
- راقب `GET /api/v1/orders/inbox/sync/status` و`stats.pending`.
- كل دورة تنجح تكتب تدقيق `orders.delivery`.

## 8. الاختبارات

- `tests/order-delivery.test.mjs` (7): توقيع v2، رفض القديم/المستقبلي،
  تثبيت مرة واحدة، ACK صارم، ترقيم 26 طلباً بنفس الوقت (25+1)، تعافي المؤشر.
- `tests/order-inbox-v1.test.mjs` (5): الصندوق، idempotency، ACK، الحالات.
- `tests/public-order.test.mjs` (9): التسعير، المنشور فقط،
  `deliveryStatus=pending_delivery` و`createdAtIso`.

## 9. مخاطر معروفة

- `deliveryStatus` يخص الطلبات الجديدة؛ الطلبات القديمة تحتاج backfill
  (`pending` → `pending_delivery`) قبل تفعيل العامل.
- الطلبات القديمة قد تحمل توقيعاً v1؛ worker v2 يرفضها عمداً كـ
  `UNSUPPORTED_SIGNATURE_VERSION`، ولا تُعاد كتابتها سحابياً.
- لا توجد حاليًا قائمة سحابية لعرض الطلبات المعلّقة في لوحة المنصة؛
  التشخيص عبر Firestore/Logs أو Worker status.
