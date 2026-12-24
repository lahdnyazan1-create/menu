# المنصة السحابية (Cloud Platform)

> السحابة ليست مصدر تشغيل. وظائفها: المنيو المنشور، استقبال الطلبات،
> الترخيص/الأجهزة، النسخ المشفرة، المراقبة، ولوحة المنصة.

## 1. الدوال المنشورة

| الدالة | النوع | الغرض | المصادقة |
|---|---|---|---|
| `publicOrder` | HTTP | استقبال طلب عام | Rate limit + كتالوج منشور |
| `publishMenu` | HTTP | نشر Snapshot | HMAC |
| `orderDelivery` | HTTP | list/ack للطلبات | HMAC + توقيع Order |
| `licenseStatus` | HTTP | register/refresh | HMAC متبادل |
| `uploadEncryptedBackup` | HTTP | رفع/تنزيل نسخة | HMAC + checksum |
| `monitoringHeartbeat` | HTTP | مراقبة | HMAC |
| `opsHealth` | HTTP | صحة النشر | عام بلا بيانات |
| `syncPublicProfile` | Firestore | مزامنة الملف العام | Admin SDK |
| `platform*` | Callable | إدارة المنصة | `platformAdmin` |

> **أُزيلت:** `opsCommitSale`, `opsRunOperation`, `opsSyncPush`,
> `opsSyncPull`. لا مسار كتابة تشغيلية سحابي.

## 2. بنية Firestore

```
tenants/{slug}
  public/profile                 # عام: اسم/هوية/عملة
  menu_versions/published        # كتالوج منشور
  menu_versions/{version}        # أرشيف
  orders/{id}                    # intake + deliveryStatus
  devices/{installationId}       # تسجيل/إلغاء
  members/{uid}
  settings/ops                   # للقراءة السحابية فقط
  categories|products            # read-only بعد V3
platformTenants/{slug}
platformPlans/{planId}
platformAudit/{logId}
users/{uid}
```

## 3. الأسرار

| Secret | الاستخدام |
|---|---|
| `PLATFORM_SIGNING_KEY` | توقيع إعداد المطعم |
| `PUBLISH_SECRET` | HMAC النشر |
| `DELIVERY_SECRET` | HMAC تسليم الطلبات |
| `LICENSE_SECRET` | HMAC الترخيص |
| `BACKUP_UPLOAD_SECRET` | HMAC النسخ |
| `MONITORING_SECRET` | HMAC المراقبة |

تُضبط في Secret Manager أو بيئة الدالة. **لا** تُوضع في `firebase.json`
أو Git أو المتصفح.

## 4. الفهارس

`firestore.indexes.json` يشمل:

- `orders(deliveryStatus ASC, createdAtIso ASC)` — Worker.
- فهارس المبيعات/القيود/التسليمات/المخزون القديمة.

## 5. القواعد

- `menu_versions`: قراءة `published` عامة، كتابة `false`.
- `public/profile`: قراءة عامة، كتابة `false`.
- `orders`: كتابة `false` (Admin SDK فقط).
- `categories/products`: قراءة فقط بعد V3.
- `members/users/platform*`: سيرفر فقط.
- Storage النسخ: خاص، Admin فقط.

## 6. التدفقات

### نشر

`Local → HMAC → publishMenu → menu_versions/published → r/`

### طلب

`r/ → publicOrder → orders(pending_delivery) → worker → ACK`

### ترخيص

`Local → register/refresh → devices + license state → Local meta`

### نسخة

`Local encrypt → HMAC → Storage → download → verify → restore`

## 7. لوحة المنصة

- `platform/` و`admin/` واجهات إدارة.
- الدوال: tenants, plans, license, entitlements, limits, storage, status,
  audit, invite owner, issue config, devices/revoke.
- لا تُنشئ كلمات مرور ثابتة؛ الدعوة عبر رابط تعيين لمرة واحدة.

## 8. النشر (خارج نطاق V3)

> **ممنوع في V3:** لا Firebase deploy، لا Billing، لا ترقية.
> عند الاكتمال لاحقاً:

```bash
npm --prefix functions run build
firebase deploy --only functions,firestore:rules,firestore:indexes,storage
```

يتطلب موافقة مالك + staging + نسخة احتياطية + خطة rollback.

## 9. المراقبة

- `monitoringHeartbeat` يستقبل حالة ملخصة بلا PII.
- تنبيهات: `license_read_only`, فشل مزامنة, إصدار قديم.
- `opsHealth` للتوفر فقط.
- لا تخزين حمولات مالية/شخصية في السجلات.

## 10. الاختبارات

`public-order`, `publishing-v1`, `publishing-core`, `order-delivery`,
`licensing-v1`, `backup-cloud`, `monitoring`, `rules-emulator`,
`platform-*`.
