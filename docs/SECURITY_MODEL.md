# نموذج الأمان (Security Model)

> **الافتراض:** الشبكة المحلية غير موثوقة، والمتصفح غير موثوق، والسحابة
> ليست مصدر التشغيل. كل قرار أمني يُتخذ على السيرفر.

## 1. الحدود والأصول

| الأصل | الحماية |
|---|---|
| SQLite | ملف محلي، صلاحيات نظام، نسخ مشفرة اختيارية |
| مفاتيح الأجهزة | بصمة SHA-256 فقط + تدوير/إلغاء |
| جلسات المستخدمين | HMAC موقّعة، مربوطة بـ`did` و`key_epoch` و`session_epoch` |
| إعداد الترخيص | Ed25519، مفتاح عام فقط في العميل |
| أسرار السحابة | Environment/Secret Manager، لا تظهر في السجلات |
| النسخ السحابية | AES-256-GCM قبل الرفع، HMAC للبيانات الوصفية |
| سجل التدقيق | SQLite، لا تعديل من المتصفح |

## 2. المصادقة والجلسات

- كلمات المرور: scrypt + salt فريد.
- الجلسة: HMAC-SHA256، انتهاء، `did`، `key_epoch`، `session_epoch`.
- تغيير كلمة المرور يزيد `session_epoch` فيُبطل الجلسات.
- تدوير مفتاح الجهاز يزيد `key_epoch` فيُبطل الجلسات.
- Rate limit على تسجيل الدخول ومفاتيح الأجهزة، مع تخزين دائم.

## 3. الصلاحيات

- RBAC محلي: `owner`, `manager`, `cashier`, `accountant`, `storekeeper`,
  `dispatcher`, `driver` + أدوار مخصصة.
- كل مسار كتابة يتحقق من الصلاحية + الميزة + حد الخطة + الترخيص.
- بوابة عامة تمنع كل مسار غير `GET/HEAD` عند `expired/revoked/suspended`،
  باستثناء الدخول/القراءة/التصدير/النسخ المحلي/وكيل الترخيص/الصادر/
  معاينة الاستيراد (لا تطبيقه).
  `authorizeOps` يبقى طبقة ثانية للتحقق من الميزة والحد.
- مدير المنصة لا يكتب بيانات تشغيلية.

## 4. حماية الطلبات المحلية

- `content-type: application/json` إلزامي للكتابة.
- `x-lamsa-client: ops` إلزامي.
- Origin: قائمة صريحة؛ غيابها = لا CORS.
- Host allowlist ضد DNS rebinding.
- رفض الطلبات غير الآمنة بلا JSON.
- TLS إلزامي خارج `127.0.0.1`؛ `allowInsecureNetwork` للتطوير فقط.

## 5. Idempotency والتعارض

- `ops_log` مفتاح فريد لكل عملية.
- إعادة نفس المفتاح بنفس البصمة = إعادة النتيجة (لا تنفيذ).
- نفس المفتاح ببصمة مختلفة = `409 IDEMPOTENCY_CONFLICT`.
- `baseVersion` يمنع الكتابة فوق تغيير أحدث = `409 CONFLICT`.

## 6. السحابة

| الوظيفة | التحقق |
|---|---|
| النشر | HMAC + timestamp + tenant + hash |
| تسليم الطلبات | HMAC للطلب والاستجابة + توقيع v2 لكل Order + عمر توقيع |
| الترخيص | HMAC للطلب والاستجابة + nonce + timestamp |
| النسخ | HMAC + checksum + size + اسم `.enc` فقط |
| المراقبة | HMAC + حمولة بلا PII |
| المنيو العام | قراءة منشورة فقط + Rate limit |

## 7. الأسرار

| السر | مكانه | لا يظهر في |
|---|---|---|
| `PLATFORM_SIGNING_KEY` | Secret Manager | العميل/السجلات |
| `PUBLISH_SECRET` | Secret Manager / env | Git |
| `DELIVERY_SECRET` | Secret Manager / env | Git |
| `LICENSE_SECRET` | Secret Manager / env | Git |
| `BACKUP_UPLOAD_SECRET` | Secret Manager / env | Git |
| `LAMSA_BACKUP_KEY` | env فقط | أي ملف/نسخة/سجل |

## 8. قواعد Firestore/Storage

- المنيو التشغيلي: قراءة فقط، كتابة `false`.
- `menu_versions`: كتابة Cloud Function فقط.
- `orders`: كتابة Cloud Function فقط.
- `members/users/platform*`: سيرفر فقط.
- النسخ: bucket خاص، Admin SDK فقط.
- لا قواعد مفتوحة `allow write: if true` في أي مجموعة.

## 9. المخاطر المتبقية

| # | الخطر | الحالة | التخفيف |
|---|---|---|---|
| R1 | سطح سحابي للكتابة | مُغلق | لوحات admin/manager للقراءة فقط؛ `saveMenuToDb` يرمي `CLOUD_WRITES_DISABLED`؛ القواعد `write:false` للبيانات التشغيلية |
| R2 | لا فحص اختراق خارجي | مفتوح | staging + مراجعة دورية |
| R3 | شهادة LAN داخلية تحتاج ثقة يدوية | مقبول | `platform:cert` + تثبيت CA يدوياً على كل جهاز |
| R4 | نسخ احتياطي بلا مفتاح = غير قابل للاستعادة | مقبول | مفتاح خارج الجهاز + Runbook |
| R5 | الطلبات القديمة بلا `deliveryStatus` | مفتوح | Backfill قبل التفعيل |

## 10. المراجعة

- `npm run test:rules` يتطلب Java/Emulator؛ محلياً يُتخطى، وCI يشغّله.
- `tests/rules-security.test.mjs` (11) ثابتة ولا تحتاج Java.
- `tests/service-security`, `auth-rate-limit`, `config-signing`,
  `backup-cloud`, `licensing-v1`, `order-delivery`.
- أي تغيير في الحدود الأمنية يحتاج تحديث هذا المستند + اختبار.

## طبقة SaaS (R11–R12)

- `platformActor` يتحقق من `platformAdmin === true` من مستند المستخدم/التوكن،
  ثم يحسب دور المنصة من السيرفر (`token.platformRole || user.platformRole`).
- 9 صلاحيات `platform.*` جديدة؛ `platform_support` للقراءة فقط
  (`billing.view`، `devices.view`).
- `platformListDevices` يتطلب `platform.devices.view`، والإبطال يتطلب
  `platform.devices.manage`.
- صلاحيات عضو المطعم تُقرأ من `tenants/{id}/members/{uid}.permissions`،
  وتُقصّ عبر `validatePermissions`، ويستخدمها `authorizeTenant` بدل الدور وحده.
- مجموعات SaaS في Firestore: قراءة `platformAdmin` فقط، وكل كتابة
  `false` من المتصفح؛ الدوال تكتب عبر Admin SDK.
- دعوة مستخدم: ترفض بريداً مرتبطاً بمطعم آخر، وتعيد رابط تعيين كلمة مرور
  بدل إرسال كلمة مرور.
