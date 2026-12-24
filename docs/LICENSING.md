# الترخيص (Licensing)

> **المصدر:** إعداد موقّع Ed25519 من المنصة، تُطبّقه Local. السحابة تضيف
> تسجيل الجهاز، التجديد، والإلغاء. لا يثق الخادم بترخيص قادم من العميل.

## 1. الطبقات

| الطبقة | الملف | الدور |
|---|---|---|
| توقيع الإعداد | `platform-service/config.mjs` | تحقق Ed25519 واستحقاقات |
| سياسة الترخيص | `js/platform/licensing.js` | الحالات/السماح/الحدود/السماح المؤقت |
| وكيل محلي | `platform-service/sync/license-agent.mjs` | تسجيل/تجديد/تخزين الحالة وجدولة المهام |
| صادر | `platform-service/sync/outbox.mjs` | تسجيل مرة واحدة وتجديد يومي متين |
| سحابة | `functions/licensing.js` + `licensing-core.js` | جهاز + حالة المطعم |
| إدارة | `platformListDevices` / `platformRevokeDevice` | إلغاء جهاز |

## 2. الحالات

| الحالة | الكتابة | القراءة | المعنى |
|---|---|---|---|
| `active` | ✅ | ✅ | داخل المدة |
| `grace` | ✅ | ✅ | بعد الانتهاء داخل فترة السماح |
| `expired` | ❌ | ✅ | انتهت المدة والسماح |
| `revoked` | ❌ | ✅ | الجهاز ملغى من المنصة |
| `suspended` | ❌ | ✅ | المطعم موقوف |
| `unknown` | حسب الإعداد | ✅ | لا إعداد موقّع |

## 3. العقد السحابي

`licenseStatus` — `POST` فقط، HMAC.

Body مشترك:

```json
{
  "action": "register|refresh",
  "tenantId": "rest-a",
  "installationId": "uuid",
  "deviceId": "dev-...",
  "platform": "windows",
  "appVersion": "3.0.0",
  "nonce": "..."
}
```

الاستجابة موقّعة أيضاً:

- `x-lamsa-timestamp`
- `x-lamsa-signature = HMAC(secret, timestamp\ncanonicalJson(payload))`

### register

يُنشئ/يحدّث `tenants/{slug}/devices/{installationId}`.

- مطعم غير موجود → `404 TENANT_NOT_FOUND`.
- مطعم موقوف → `ok:false TENANT_INACTIVE`.
- جهاز ملغى → `ok:false DEVICE_REVOKED`.

### refresh

يعيد:

```json
{
  "ok": true,
  "revoked": false,
  "status": "active",
  "tenantStatus": "active",
  "writeAllowed": true,
  "license": { "startsAt": "...", "endsAt": "...", "graceDays": 7 }
}
```

- جهاز غير مسجل → `404 DEVICE_NOT_REGISTERED`.
- الجهاز الملغى يعيد `revoked:true` و`writeAllowed:false`.

## 4. الإلغاء (Revocation)

1. مسؤول المنصة يستدعي `platformRevokeDevice`.
2. تُحدّث وثيقة الجهاز `status=revoked`.
3. عند أول `refresh` محلي تُكتب `license_cloud` في SQLite.
4. بوابة عامة قبل كل مسار غير `GET/HEAD` تمنع الكتابة:
   `LICENSE_INACTIVE 403` أو `TENANT_INACTIVE 403` عند إيقاف المطعم.
5. تبقى متاحة: الدخول، القراءة، التصدير، النسخ الاحتياطي المحلي
   (`/api/backup`, `/api/backups*`, `/api/v1/backups*`)، ووكيل الترخيص
   (`/api/v1/licensing*`)، وصندوق المهام (`/api/v1/outbox*`)، ومعاينة
   الاستيراد للقراءة (`/api/import/preview`) — لا تطبيق (`apply`).
6. لا يوجد مسار استيراد أو بيع أو كتالوج يتجاوز البوابة.

## 5. فترة السماح

- المصدر: `license.graceDays` في الإعداد الموقّع (افتراضي 7).
- تُحسب محلياً؛ لا تعتمد على ساعة السحابة.
- بعد نهاية السماح: `expired` وكتابة متوقفة.
- فرق ساعة الدورة (heartbeat) يُسجّل؛ فرق > 300 ثانية يُنبّه.

## 6. المسارات المحلية

| المسار | الصلاحية | الوظيفة |
|---|---|---|
| `GET /api/v1/licensing/status` | جلسة | الحالة + cloud + heartbeat |
| `POST /api/v1/licensing/heartbeat` | جلسة | نبضة + فرق ساعة |
| `POST /api/v1/licensing/register` | `settings.manage` | تسجيل التثبيت |
| `POST /api/v1/licensing/refresh` | `settings.manage` | تجديد الحالة |

## 7. الإعداد

```bash
LAMSA_LICENSE_URL=https://.../licenseStatus
LAMSA_LICENSE_SECRET=<سر قوي>
```

- بلا إعداد: `503 LICENSE_NOT_CONFIGURED`.
- استجابة بتوقيع خاطئ: `502 BAD_LICENSE_RESPONSE_SIGNATURE`.
- كل نتيجة تُخزّن في `meta.license_cloud` مع وقت/نوع العملية.
- عند توفر الإعداد يبدأ المجدول تلقائياً بعد `outbox.start()`:
  - `license.register:<tenant>:<installationId>` مرة واحدة لكل تثبيت.
  - `license.refresh:<tenant>:<YYYY-MM-DD>` مرة يومياً (UTC).
  - يتوقف مع `close()` ويُعاد تشغيله بعد `rebindAfterRestore()`.
- فشل التسجيل/التجديد لا يُبتلع: الوكيل يرمي الخطأ ليُعاد في outbox.
- `autoLicenseAgent:false` للاختبارات فقط.

## 8. الأمان

- لا يُعاد `platformSigningKey` أو أي سر للعميل.
- المقارنات ثابتة الزمن.
- `installationId` ثابت في SQLite ولا يُشتق من MAC.
- منع replay: `nonce` + timestamp ±5 دقائق.
- لا كتابة سحابية للترخيص من المتصفح.

## 9. الاختبارات

`tests/licensing-v1.test.mjs` (3):

1. توقيع الطلب/الاستجابة وفترة السماح.
2. register → refresh → revoke → `403 LICENSE_INACTIVE`.
3. جهاز غير مسجل → `404` (بلا مسجّل تلقائي).

`tests/license-worker.test.mjs` (3):

1. تسجيل مرة واحدة + تجديد يومي بلا تكرار.
2. استجابة الإلغاء توقف الكتابة محلياً.
3. لا مهام عند غياب الإعداد.

`tests/licensing-heartbeat.test.mjs` (2): الحالة/النبضة، وgrace ثم الانتهاء
مع بقاء القراءة والنسخ المحلي ومنع الاستيراد.

## 10. قيود حالية

- الإلغاء يحتاج اتصالاً واحداً على الأقل ليصل Local.
- واجهة الأجهزة المحلية تعرض المطعم/الترخيص/التسجيل/آخر اتصال/الإلغاء
  وسجل الإجراءات؛ لا تعدّل الترخيص. واجهة المنصة السحابية للأجهزة خارج
  هذه الدورة (الدوال موجودة).
- `installationId` واحد لكل قاعدة مطعم؛ الأجهزة المتعددة تُدار بجدول
  `devices` منفصل.

## الاشتراك التجاري مقابل الترخيص التقني

- **الترخيص** (Ed25519) يحدد صلاحية التشغيل على الجهاز.
- **الاشتراك** في `platformTenants/{id}.subscription` سجل تجاري
  (خطة/دورة/حالة/سعر/تجديد) لأغراض الفوترة والتقارير.
- تغيير الاشتراك لا يغيّر الترخيص تلقائياً، وتغيير الترخيص لا ينشئ فاتورة.
- الفواتير في `platformInvoices` يدوية؛ لا خصم تلقائي ولا بوابة دفع.
- التجديد التلقائي غير منفّذ: استخدم `platformSetSubscription` ثم
  `platformSetLicense`.
