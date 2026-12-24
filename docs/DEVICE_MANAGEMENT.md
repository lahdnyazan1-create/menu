# إدارة الأجهزة (Device Management)

> كل جهاز تشغيل يحمل مفتاحاً فريداً مخزّناً كبصمة SHA-256 فقط. الجلسات
> مربوطة بالجهاز وبإصدار مفتاحه وبإصدار جلسة المستخدم.

## 1. نموذج البيانات

SQLite `devices`:

| الحقل | المعنى |
|---|---|
| `id` | `dev-...` |
| `name` | اسم الجهاز |
| `key_hash` | SHA-256 للمفتاح (لا يُخزّن الأصل) |
| `key_hint` | آخر 4 أحرف للعرض |
| `key_epoch` | إصدار المفتاح؛ التدوير يبطل الجلسات |
| `status` | `active` / `revoked` |
| `platform`, `app_version`, `last_seen_at`, `last_ip` | تشخيص |
| `revoked_at/by/reason` | التدقيق |

## 2. دورة الحياة

1. **الإنشاء**: المالك/الإعداد ينشئ جهازاً ويعرض المفتاح مرة واحدة.
2. **Auth**: `x-device-key` + جلسة Bearer؛ يجب تطابق `did`.
3. **التحديث**: `touchDevice` عند اختلاف الإصدار/المنصة أو بعد 5 دقائق.
4. **التدوير**: `POST /api/devices/rotate` يصدر مفتاحاً جديداً و`key_epoch++`.
5. **الإلغاء**: `PATCH /api/devices {status:'revoked'}` يمنع الدخول فوراً.
6. **الإلغاء السحابي**: `platformRevokeDevice` → أول refresh محلي يوقف الكتابة.

## 3. المسارات المحلية

| المسار | الصلاحية |
|---|---|
| `GET /api/devices` | `devices.view` |
| `POST /api/devices` | `devices.manage` + حد الخطة |
| `PATCH /api/devices` | `devices.manage` (إلغاء/إعادة تسمية) |
| `POST /api/devices/rotate` | `devices.manage` (للجهاز الحالي) |

## 4. حدود الخطة

- `devices` في `limits` يُفحص قبل الإنشاء.
- الجهاز الملغى لا يُحتسب ضمن النشط.
- تجاوز الحد → `409 LIMIT_EXCEEDED` مع `resource=devices`.

## 5. تعدد الأجهزة على الشبكة المحلية

```
        ┌────────────┐
        │ Local Main │  ← SQLite + API + TLS
        └─────┬──────┘
     ┌────────┼────────┐
   POS     Kitchen    Manager
```

- كل الأجهزة تتصل بالخادم المحلي عبر HTTPS.
- لا جهاز يفتح SQLite مباشرة.
- لا كتابة سحابية متزامنة.
- كل جهاز له مفتاح وجلسة مستقلة.
- `allowedHosts` يمنع DNS rebinding، و`allowedOrigins` يمنع CSRF.

## 6. السحابة

- `tenants/{slug}/devices/{installationId}`: سجل التثبيت.
- `platformListDevices(tenantId)`: آخر الأجهزة.
- `platformRevokeDevice(tenantId, installationId)`: إلغاء.
- لا تُخزّن مفاتيح الأجهزة السحابية أبداً.

## 7. الأمان

| التهديد | الضابط |
|---|---|
| سرقة مفتاح | تخزين بصمة فقط + إلغاء/تدوير فوري |
| إعادة استخدام جلسة | ربط `did` + `key_epoch` + `session_epoch` |
| جهاز غير مصرح | Rate limit على المحاولات الفاشلة |
| نسخ DB لجهاز آخر | بيانات الاعتماد مشتقة من إعداد/جهاز، لا من المسار |
| MITM على LAN | TLS إلزامي خارج loopback |

## 8. الاختبارات

- `tests/service-devices.test.mjs`
- `tests/service-security.test.mjs`
- `tests/licensing-v1.test.mjs`
- `tests/desktop.test.mjs`

## 9. Runbook سريع

**جهاز مفقود:**

```bash
curl -X PATCH https://host/api/devices \
  -H "authorization: Bearer <owner>" -H "x-device-key: <current>" \
  -H "content-type: application/json" \
  -d '{"id":"dev-...","status":"revoked"}'
```

**تدوير مفتاح جهاز حالي:** `POST /api/devices/rotate` ثم حدّث عميل الجهاز.

## 9. واجهة الأجهزة في V3 (R7)

- المسار: `js/ops/ui/views/settings.js` → تبويب «الأجهزة».
- المصدر: `GET /api/devices` عبر الناقل المحلي.
- تعرض لكل جهاز: الاسم، `deviceId`، المطعم/`tenantId`، المنصة،
  إصدار التطبيق، آخر اتصال/IP، `keyHint` وإصدار المفتاح، الحالة،
  سبب/وقت الإلغاء، وسجل إجراءات `device.*`.
- تعرض أعلى الصفحة: حالة الترخيص، والتسجيل السحابي
  (`installationId`، آخر تحقق، `writeAllowed`) للقراءة فقط.
- الإجراءات: إضافة جهاز، تدوير مفتاح الجهاز الحالي، إلغاء جهاز آخر،
  تحديث القائمة. لا يوجد إجراء لإعادة تفعيل جهاز ملغى.
- المفتاح يُعرض مرة واحدة فقط عند الإنشاء/التدوير.
- الاختبارات: `tests/devices-ui.test.mjs`، `tests/service-devices.test.mjs`.

## 10. ما لم يُنفّذ

- واجهة منصة سحابية لعرض/إلغاء الأجهزة (`platformListDevices` موجودة كدالة).
- تدوير مفتاح جهاز آخر عن بُعد (التدوير الحالي للجهاز الحالي فقط).
- إلغاء فوري دون اتصال (يستحيل بطبيعته؛ يلزم refresh واحد).
