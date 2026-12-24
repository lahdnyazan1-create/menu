# Lamsa — تدقيق الأمان (Security Audit)

> **حالة المستند:** تدقيق ثابت للشيفرة، ليس اختبار اختراق ديناميكياً.
> لا كود منفذ. التصنيف: Critical / High / Medium / Low / Info.
> **مجال التدقيق:** `platform-service/`, `functions/`, `firestore.rules`,
> `storage.rules`, `js/platform/`, `js/ops/`, `js/tenant-editor.js`.

---

## 0. ملخص تنفيذي

- **نقاط قوة حقيقية:** كلمات مرور scrypt، جلسات HMAC مربوطة بالجهاز/epoch،
  مفاتيح أجهزة مُهشّرة، Ed25519 للترخيص، CSRF + Origin + Host، TLS إلزامي
  على الشبكة، SQLite Transactions، Audit log، لا أسرار خاصة في Git.
- **أخطر ما وُجد:** قواعد Firestore تسمح لأي زائر بإنشاء طلب بأسعار من
  العميل؛ مستند المطعم العام يكشف خطة/ترخيص/حدود؛ قواعد Storage تسمح
  بالكتابة عبر مستأجرين وبقراءة عامة؛ تطبيق Config غير موقّع إن لم يُمرَّر
  المفتاح العام؛ `/api/commit` يثق بالحسابات المالية من العميل.
- **عدد النتائج:** 4 High، 6 Medium، 5 Low، 3 Info.

---

## 1. النتائج

### S1 — Critical: إنشاء طلبات عامة بأسعار يحددها العميل

**الدليل:** `firestore.rules` → `tenants/{tenantId}/orders`:

```text
allow create: if tenantActive(tenantId)
  && keys().hasOnly([... 'items','total' ...])
  && total >= 0 && total <= 1000000
  && status == 'new' && source == 'whatsapp';
```

**الأثر:**

- لا مصادقة، لا App Check، لا Rate Limit → إغراق قائمة الطلبات.
- `total` و`items` من العميل دون إعادة حساب من المنيو/الأسعار.
- أي زائر يعرف الـ slug يمكنه تزوير طلب/سعر/كميات.
- لا حماية من Replay أو تكرار.

**التوصية:** إغلاق الكتابة المباشرة (`allow create: if false`)، وإنشاء
`POST /api/v1/orders/{slug}` يعيد الحساب على السيرفر + Rate Limit + App Check.

---

### S2 — High: مستند المطعم العام يكشف بيانات الترخيص

**الدليل:** `firestore.rules`:

```text
match /tenants/{tenantId} {
  allow get: if !exists(...) || tenantActive(tenantId) || canReadTenant(tenantId);
```

لا توجد قائمة حقول مسموحة للقراءة العامة. المستند يحتوي (وفق
`functions/platform-config.js`/`platform-functions.js`) على:
`plan`, `license`, `subscription`, `features`, `limits`, `storage`,
`provisioning`, وربما جهات اتصال.

**الأثر:** كشف شروط التعاقد والحدود والميزات لأي زائر؛ يساعد في التنمّر
التجاري/الاستهداف.

**التوصية:** فصل `tenants/{slug}/public/{profile}` بحقول محددة، أو قاعدة
قراءة عامة مشروطة بحقول، ونقل الحقول الحساسة إلى `platformTenants`.

---

### S3 — High: قواعد Storage — كتابة عبر المستأجرين وقراءة عامة

**الدليل:** `storage.rules`:

```text
function isOwner() {
  return ... firestore.get(/users/$(uid)).data.role == 'owner' ...
}
function isManagerOf(tenantId) { ... userDoc().tenantId == tenantId ... }
allow read: if true;
allow write: if canManageTenant(tenantId) && size < 6MB && contentType image/*
```

**المشكلات:**

1. `isOwner()` **لا يتحقق من `tenantId`** → أي مستخدم لديه `role='owner'`
   في بطاقة `users` القديمة يمكنه الكتابة في **أي** مطعم.
2. مصدر الصلاحية `users.role/tenantId` **قديم**، بينما النظام الحالي
   يستخدم `tenants/{slug}/members` → إما كتابة شرعية مرفوضة أو صلاحية
   قديمة باقية.
3. `read: if true` لكل الملفات تحت `tenants/**`، وليس الصور العامة فقط.

**التوصية:** ربط الكتابة بعضوية `members` ودور/صلاحية، قصر القراءة على
`public/branding/**`، فرض المحتوى/الحجم على السيرفر، وإبطال الحقول القديمة.

---

### S4 — High: قبول Config غير موقّع عند غياب المفتاح العام

**الدليل:** `platform-service/server.mjs`:

```js
if (platformPublicKey) {
  const verdict = verifyTenantConfig(config, platformPublicKey);
  ...
}
db.setConfig(config);
```

**الأثر:** إذا شُغّلت الخدمة بلا `--public-key`/`PLATFORM_PUBLIC_KEY_FILE`،
فأي جهاز لديه مفتاح جهاز (أو مثبت) يمكنه رفع Config يمنح ميزات/حدوداً
وهمية. الافتراضي `requireConfig` يمنع التشغيل قبل Config، لكنه لا يمنع
Config مزيفاً.

**التوصية:** رفض التشغيل الإنتاجي بلا مفتاح عام؛ أو قبول Config غير موقّع
فقط في `edition=desktop`/وضع التطوير مع تحذير صريح.

---

### S5 — High: `/api/commit` يثق بالحسابات المالية من العميل

**الدليل:** `platform-service/db.mjs` `applyCommit` يتحقق من:

- ID آمن، Idempotency، `baseVersion`، append-only، حدود.
  ولا يتحقق من:
- صحة `total = sum(items) - discount + tax`، الضريبة، الخصم، تكلفة البيع،
  رصيد المخزون، توازن القيد، صلاحية المنتجات/الأسعار.

**الأثر:** عميل مخترق (أو XSS) يستطيع كتابة بيع بإجمالي سالب/صفر أو ربح
مزيف، وقيود غير متوازنة؛ السجلات append-only لكنها غير صحيحة محاسبياً.

**التوصية:** Domain endpoints خادمية (`/api/v1/sales`) تعيد الحساب، مع
إبقاء `/api/commit` كمسار توافق مضبوط ومحدود.

---

### S6 — Medium: تعطيل التحقق من شهادة TLS في أداة تطبيق Config

**الدليل:** `platform-service/apply-config.mjs:73` → `rejectUnauthorized: false`.

**الأثر:** أداة إدارية تتعرض لاعتراض Config (MITM) عند التشغيل عن بعد.
التوقيع يخفف الأثر إن كان المفتاح العام مفعّلاً، لكن الأداة قد تُستخدم
لأول Config.

**التوصية:** CA محلي/Pinning/بصمة شهادة، أو تشغيل محلي فقط افتراضياً.

---

### S7 — Medium: قلب صلاحية في تحديث الطلبات

**الدليل:** `firestore.rules` → `orders`:

```text
allow update: if hasPerm(tenantId, 'sales.view')
  && ... affectedKeys().hasOnly(['status']);
```

**الأثر:** من يملك «عرض المبيعات» فقط يستطيع تغيير حالة الطلب (قبول/رفض).
كذلك لا تحقق من انتقالات الحالة (مثلاً من `delivered` إلى `new`).

**التوصية:** صلاحية `sales.manage`/`orders.manage` + آلة حالات صريحة.

---

### S8 — Medium: حد محاولات الدخول في الذاكرة فقط

**الدليل:** `platform-service/auth.mjs` / `server.mjs` (متغيرات داخل العملية).

**الأثر:** إعادة تشغيل الخدمة تصفّر العدّاد؛ تعدد العمليات/المنافذ يوزع
المحاولات؛ لا قفل تدريجي دائم.

**التوصية:** جدول `login_attempts` في SQLite + قفل أسّي + تنبيه.

---

### S9 — Medium: `/api/state` بلا Pagination + حد جسم 2MB

**الدليل:** `server.mjs` (`MAX_BODY = 2MB`)، `db.state({since})` يعيد كل
التغييرات بعد Cursor دفعة واحدة.

**الأثر:** قاعدة كبيرة/عميل بطيء → استهلاك ذاكرة وشبكة، واحتمال تعطيل
الخدمة (DoS محلي/شبكي).

**التوصية:** `limit/nextCursor` إلزامي، ضغط، ومهلة، وحد أقصى للحجم.

---

### S10 — Medium: استيراد JSON بلا Schema — **مُغلق (2026-12-21)**

**الحالة:** `js/ops/domain/import-schema.js` يفرض إصداراً/حقولاً/أنواعاً/حدوداً
ومراجع، والسيرفر يقدم `POST /api/import/preview|apply` مع نسخة موثقة وتطبيق
ذرّي وتدقيق. الواجهة تفصل «بيانات JSON» عن نسخة SQLite.
**الدليل (قبل الإصلاح):** `js/ops/ui/actions.js` (`importData`) →
`service-store.importJson` → `replaceState` → `diffState` → `/api/commit`.

**الأثر:** يعتمد فقط على `access-map` لمنع المتاجر؛ لا تحقق من شكل/أنواع
الحقول. ملف تالف قد يفسد الأرصدة/التقارير أو يزرع حقولاً غير متوقعة.
كما أن الواجهة تسميه «نسخة احتياطية» وهو ليس SQLite.

**اختبارات:** `tests/import-security.test.mjs` (11 حالة: صالح/قديم/تالف/
ضخم/مكرر/مراجع/خطر/صلاحيات/نسخة/rollback).

---

### S11 — Medium: قائمة عمليات المزامنة تكشف حمولات — **مُغلق (2026-12-21)**

**الحالة:** `sync.view` للبيانات الوصفية فقط، و`sync.manage` للحمولات/ACK،
مع تدقيق وتقسيم صفحات. `settings.view` لم تعد تكفي.
**الدليل (قبل الإصلاح):** `GET /api/ops/pending` متاح بـ `settings.view` ويعيد `payload`.

**الأثر:** حمولات مبيعات/عملاء قد تحتوي بيانات شخصية لمن يملك عرض الإعدادات.

**اختبارات:** `tests/sync-pending-security.test.mjs` (7 حالات: صلاحيات،
حجب الحمولات، تدقيق، صفحات، ACK، مدخلات، عزل مستأجرين).

---

### S12 — Low: ازدواجية Canonical JSON للتوقيع

**الدليل:** `platform-service/config.mjs` و`functions/platform-config.js`
كلاهما ينفذ ترتيب مفاتيح متداخل.

**الأثر:** أي اختلاف مستقبلي يسبب `BAD_SIGNATURE` أو توقيعاً غير متوافق.

**التوصية:** مكتبة مشتركة أو ناقل JSON Canonical (JCS) مع اختبار توافق.

---

### S13 — Low: جلسة سطح المكتب التلقائية

**الدليل:** `POST /api/local/session` يعمل من loopback بلا كلمة مرور.

**الأثر:** أي عملية محلية على نفس الحساب يمكنها الحصول على جلسة/مفتاح.

**التوصية:** توثيق الاعتماد على عزل حساب OS، تقييد العملية، وربما تحقق
بإيماءة مستخدم عند الطلب.

---

### S14 — Low: Audit log بلا تنقيح

**الدليل:** `audit_log.detail/meta` نصوص حرة.

**الأثر:** قد تُسجل بيانات شخصية (اسم عميل/هاتف) بلا سياسة احتفاظ.

**التوصية:** سياسة حقول، Retention، وتنقيح قبل العرض/التصدير.

---

### S15 — Low: لا App Check على Firestore/Storage

**الأثر:** استدعاءات مباشرة من خارج التطبيق (سكربتات) مسموحة بالقدر الذي
تسمح به القواعد.

**التوصية:** تفعيل App Check تدريجياً بعد إغلاق الكتابة المباشرة.

---

### S16 — Info: نقاط قوة يجب الحفاظ عليها

- scrypt N=16384 + Salt عشوائي + `timingSafeEqual`.
- جلسة مربوطة بـ `uid + deviceId + session_epoch + key_epoch`.
- جهاز: SHA-256 فقط، Revoke/Rotate مسجلان.
- Ed25519 + Canonicalization + رفض Config أقدم.
- `SAFE_ID` + Idempotency + `BEGIN IMMEDIATE` + Rollback.
- CSRF header + Origin allowlist + 421 لـ Host غير مسموح.
- رفض الاستماع على الشبكة بدون TLS إلا بعلم صريح.
- لا مفتاح خاص في المستودع (`platform-public.pem` عام؛ مفتاح التوقيع
  يُقرأ من Secret Manager في CI).

---

## 2. جدول الأولويات

| # | الخطورة | الإصلاح | يعتمد على |
|---|---|---|---|
| S1 | Critical | إغلاق كتابة الطلبات + API | M2.4 |
| S2 | High | فصل الحقول العامة | M2.1 |
| S3 | High | إعادة كتابة Storage Rules | M3.8 |
| S4 | High | إلزام المفتاح العام إنتاجياً | M0 |
| S5 | High | Domain sales API | M1.1 |
| S6 | Medium | TLS تحقق | M0 |
| S7 | Medium | آلة حالات + صلاحية | M2.4 |
| S8 | Medium | Limiter دائم | M3.7 |
| S9 | Medium | Pagination | M0.4 |
| S10 | Medium | Schema + Dry-run | ✅ 2026-12-21 |
| S11 | Medium | صلاحية Sync | ✅ 2026-12-21 |

---

## 3. اختبارات أمنية مطلوبة

1. Emulator: زائر يحاول إنشاء طلب/قراءة `license`/كتابة صورة لمطعم آخر.
2. محاولة `POST /api/platform/config` بلا مفتاح/بتوقيع مزيف/Replay.
3. `/api/commit` بيع بإجمالي سالب/قيد غير متوازن.
4. تجاوز Rate Limit بإعادة التشغيل.
5. `/api/state` على 100k وثيقة.
6. استيراد JSON تالف/ضخم.
7. Restore ملف تالف/Checksum خاطئ.
8. جهاز ملغى/مفتاح مدوّر.
9. Header injection/Origin متعدد.
10. فحص ألا تُرجع أي استجابة هاش/سر/مسار داخلي.

---

## 4. الخلاصة

الأمان المحلي **جيد نسبياً** ومبني على قرارات صحيحة. الخطر الأكبر اليوم
في **السحابة**: قواعد Firestore/Storage تمنح المتصفح سلطات يجب أن تكون
على السيرفر. الأولوية القصوى هي **إغلاق S1–S4 قبل أي توسع تجاري**.
