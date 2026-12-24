# Lamsa — مواصفات الترخيص (Licensing Specification)

> **حالة المستند:** تدقيق + تصميم. لا تغيير منفذ.
> **الشيفرة:** `platform-service/config.mjs`, `platform-service/issue-config.mjs`,
> `js/platform/licensing.js`, `functions/platform-config.js`,
> `functions/platform-functions.js` (`platformIssueConfig`).

---

## 1. الوضع الحالي — ما يعمل

### 1.1 التوقيع

- الخوارزمية: **Ed25519**.
- Private key: `PLATFORM_SIGNING_KEY` في Secret Manager فقط (لا في المستودع).
- Public key: `platform-public.pem` في المستودع (عام، ليس سراً) أو يُمرَّر
  للخدمة عبر `--public-key`.
- التوقيع على Canonical JSON (ترتيب مفاتيح متداخل) بعد استبعاد `signature`.

### 1.2 Config الموقّع الحالي

```json
{
  "version": 1,
  "tenantId": "bl-lbn",
  "issuedAt": "2026-...",
  "plan": { "id": "pro", "features": [], "limits": {} },
  "tenant": {
    "id": "bl-lbn",
    "name": "...",
    "status": "active",
    "license": { "startsAt": "...", "endsAt": "...", "graceDays": 7, "status": "active" },
    "features": {},
    "limits": {},
    "storage": { "mode": "local" },
    "branding": {},
    "version": {}
  },
  "signature": "base64..."
}
```

### 1.3 التحقق المحلي

`POST /api/platform/config`:

1. `config.tenantId === tenantSlug` وإلا `INVALID_CONFIG`.
2. إن وُجد Public Key: `verifyTenantConfig` وإلا `BAD_SIGNATURE`.
3. يرفض `issuedAt` أقدم من الحالي (`STALE_CONFIG`) لمنع التراجع.
4. يخزّن Config في SQLite ويحسب الاستحقاقات.

`resolveLocalEntitlements` يستخدم `licenseState` و`mergePlan`:

- `active`, `grace`, `expired`, `suspended`, `scheduled`.
- Grace افتراضي 7 أيام (قابل للضبط `graceDays`).
- عند الانتهاء: `writable=false` مع بقاء القراءة.
- الميزات تأتي من `SYSTEM_IDS` + خطة + Overrides + Dependencies.

### 1.4 الاختبارات الموجودة

- `tests/local-service.test.mjs`: توقيع صحيح/خاطئ، Config لمطعم آخر،
  replay، ترخيص منتهٍ، إيقاف مطعم.
- `tests/platform-core.test.mjs`: حالات license/entitlements/limits.
- `tests/platform-api.test.mjs`: تعديل ترخيص المنصة.

---

## 2. الفجوات مقابل المتطلب

| المتطلب | الحالة |
|---|---|
| توقيع غير متماثل | ✅ Ed25519 |
| Private key سحابي فقط | ✅ Secret Manager |
| Local يحمل Public فقط | ✅ |
| `expiration` | ✅ `tenant.license.endsAt` |
| `tenant identity` | ✅ `tenantId` |
| `installation identity` | ❌ غير موجود |
| `feature entitlements` | ✅ |
| `device limits` | ⚠️ `limits` قد تحتوي `devices` لكنها غير مربوطة بالجهاز/التثبيت |
| `offline grace` قابل للضبط مركزياً | ⚠️ `graceDays` داخل Config، لا Refresh مركزي |
| منع نسخ Config لجهاز آخر | ❌ |
| Revocation فوري | ⚠️ يتطلب Config جديد يدوي |
| License refresh channel | ❌ |
| Clock tampering | ❌ لا حماية موثقة |
| Key rotation | ❌ لا إجراء/إصداران |
| Desktop | ⚠️ ترخيص اصطناعي دائم «نسخة سطح المكتب» بدون Cloud |

**الخلاصة:** التحقق من التوقيع جيد، لكن الربط بالتركيب والأجهزة ودورة
التحديث غير مكتمل. Config الحالي يمكن نسخه إلى جهاز آخر بنفس `tenantId`،
ولا توجد قناة تجديد تلقائية.

---

## 3. التصميم المستهدف

### 3.1 هوية التثبيت

عند أول تشغيل:

```text
installation_id = UUID (يُخزَّن في SQLite meta + ملف محمي)
installation_keypair = Ed25519 (اختياري للتحقق المتبادل)
```

- تُسجَّل في Cloud: `installation_id`, `tenant_id`, `public_key`, `device_limit`.
- Config الموقّع يحمل `installation_id` و`device_limit`.
- Local يرفض Config لتثبيت آخر (`INSTALLATION_MISMATCH`).

### 3.2 Config v2

```json
{
  "schema": 2,
  "tenantId": "bl-lbn",
  "installationId": "inst_...",
  "licenseId": "lic_...",
  "licenseVersion": 12,
  "issuedAt": "...",
  "notBefore": "...",
  "expiresAt": "...",
  "graceDays": 7,
  "features": { "pos": true },
  "limits": { "devices": 5, "branches": 2, "products": 500 },
  "deviceLimit": 5,
  "policy": { "offlineGrace": true, "allowReadOnlyAfterExpiry": true },
  "signature": "..."
}
```

### 3.3 التحقق

1. Signature.
2. `tenantId` يطابق القاعدة.
3. `installationId` يطابق التثبيت.
4. `licenseVersion >= storedVersion` (منع Replay).
5. `notBefore <= now <= expiresAt + graceDays`.
6. عدد الأجهزة النشطة <= `deviceLimit`.
7. الميزات/الحدود تُحسب على السيرفر فقط.
8. تحذير مرئي قبل انتهاء Grace.

### 3.4 Refresh

- Heartbeat كل 5–15 دقيقة عندما يوجد إنترنت:
  `POST /api/v1/licensing/refresh` مع Installation + Version.
- Cloud يعيد Config v2 موقّعاً إذا تغيّر.
- Local يخزّن `last_verified_at`, `offline_until`.
- لا يوقف التشغيل فوراً عند انقطاع الإنترنت؛ يطبق Grace.
- بعد Grace: Read-only + رسالة واضحة، لا حذف.

### 3.5 الأجهزة

- `POST /api/v1/devices/register` من Local/Cloud.
- Device limit يُفرض على السيرفر عند التسجيل.
- Revocation: Cloud يعلّم الجهاز؛ Local يرفض مفتاحه عند أول اتصال/Heartbeat.
- لا يكفي حذف الجهاز من الواجهة فقط.

### 3.6 Desktop

- النسخة المكتبية الحالية تعمل بترخيص محلي دائم (`planId: desktop`) بلا Cloud.
- هذا **استثناء جوهري** عن «Licensing authority belongs to Cloud».
- يحتاج قرار المالك: إما:
  1. قبول Desktop كمنتج Offline منفصل بلا اشتراك (الوضع الحالي)، أو
  2. ربطه بترخيص Cloud عند توفر الإنترنت مع Grace غير محدود للعمل المحلي.
- لا يُغيَّر هذا السلوك قبل قرار صريح.

---

## 4. الأمان

- Private key لا يدخل Git/جهاز المطعم.
- Public key يمكن تدويره بإصدار متعدد المفاتيح (Key ID).
- Config موقّع لكن غير مشفّر؛ لا يحتوي أسراراً.
- `apply-config` يستخدم TLS مع `rejectUnauthorized=false` حالياً؛ يجب
  تثبيت CA محلي أو التحقق من بصمة الشهادة (Certificate Pinning).
- Clock rollback: يمكن استخدام آخر وقت موثوق/Heartbeat + تخزين
  `last_seen_at` مشفر؛ يحتاج تصميم.
- Replay: `licenseVersion` + `issuedAt` + Installation.
- Revocation: يجب أن تصل خلال Heartbeat، مع سياسة Grace.

---

## 5. اختبارات القبول

| الاختبار | المتوقع |
|---|---|
| Config صحيح | يُقبل، كل الميزات |
| Signature معدّلة | رفض |
| Config لمطعم آخر | رفض |
| Config لتثبيت آخر | رفض |
| Replay أقدم | رفض |
| Expired + Grace | Read-only بعد Grace |
| Revocation | الجهاز يُرفض |
| Device limit | رفض الجهاز الزائد |
| Offline 30 يوماً | لا تعطيل قبل Grace، ثم Read-only |
| Clock rollback | لا يمدد الترخيص |
| Key rotation | إصدار قديم يظل صالحاً حسب السياسة |

---

## 6. خطة التنفيذ المقترحة (بعد الموافقة)

1. إضافة `installation_id` إلى SQLite + تسجيله.
2. توسيع Config v2 + التحقق + اختبارات.
3. إضافة Heartbeat/Refresh.
4. ربط Device Limit/Revocation.
5. تدوير المفاتيح وسياسة Grace.
6. توثيق Desktop كاستثناء معتمد أو ربطه.

لا يُنفَّذ أي بند قبل اعتماد المالك.
