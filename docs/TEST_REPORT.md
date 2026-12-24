# تقرير الاختبارات — V3

> **التاريخ:** 2026-12-21
> **الفرع:** `arena/99270195-menu` (PR #15 مفتوح)
> **البيئة:** Node v22.22.3 · npm 10.9.8 · Linux x86_64 · لا Java
> **النطاق:** R0→R12 — الهوية، الترخيص، إغلاق السحابة، توقيع الطلبات،
> idempotency، حذف المسار القديم، واجهة الأجهزة، الحزم، التوثيق،
> ثم طبقة SaaS: المطاعم/الفروع/المستخدمون/الاشتراكات/الفوترة/القوالب/المنيو/الإضافات/الإشعارات/الإصدارات/التهيئة.

## 1. الملخص

| الأمر | النتيجة | ملاحظة |
|---|---|---|
| `npm test` | ✅ **388 ناجح / 0 فشل / 9 تخطٍ** (397) | التخطي = rules emulator بلا Java |
| `npm run check` | ✅ **14/14** | محاسبة/مخزون/ضريبة/واجهات |
| `npm run smoke` | ✅ **18/18** | 13 مساراً + بيع + سجل + لا أخطاء JS |
| `npm run pwa:check` | ✅ 62 أصلاً | آخر تحقق قبل هذه الدورة |
| `npm run test:rules` | ⚠️ 0 ناجح / 9 تخطٍ محلياً | Java غير مثبت محلياً |
| PR `emulator` | ✅ pass (56s) | run `51638029411` على GitHub |
| `node --check` | ✅ | كل الملفات المعدلة/الجديدة |
| Windows packaged smoke | ✅ CI `51638016961` | الحزمة فقط، **ليس** تثبيت Inno فعلي |

**الحكم:** لا فشل محلي. لا ادعاء باختبار قواعد Firestore محلياً أو مثبّت ويندوز.

## 2. اختبارات هذه الدورة

| الملف | العدد | يثبت |
|---|---|---|
| `tests/order-delivery.test.mjs` | 7 | توقيع v2، رفض v1/قديم/مستقبلي، ACK صارم، 26 طلباً بنفس الوقت، تجميد المؤشر |
| `tests/order-inbox-v1.test.mjs` | 5 | التثبيت idempotent، ACK، الحالات، عدم التكرار |
| `tests/public-order.test.mjs` | 9 | المنشور فقط، إعادة التسعير، `pending_delivery`، `createdAtIso` |
| `tests/outbox-v1.test.mjs` | 3 | idempotency، `payloadFingerprint`، 409، recover stale |
| `tests/license-worker.test.mjs` | 3 | تسجيل مرة، تجديد يومي، إلغاء يوقف الكتابة، لا مهام بلا إعداد |
| `tests/licensing-v1.test.mjs` | 3 | register/refresh/revoke، جهاز غير مسجل، grace |
| `tests/licensing-heartbeat.test.mjs` | 2 | heartbeat، grace/expired + بقاء القراءة/النسخ ومنع الاستيراد |
| `tests/rules-security.test.mjs` | 12 | لا كتابة سحابية، read-only، R6، مجموعات SaaS للمسؤول فقط |
| `tests/platform-saas.test.mjs` | 8 | فروع/حدود/رموز، أعضاء وصلاحيات مخصّصة، اشتراكات، فواتير، قوالب، منيو، إضافات، إشعارات، إصدارات، تهيئة |
| `tests/platform-console-saas.test.mjs` | 1 | رسم 13 مساراً في لوحة المنصة ببيانات حقيقية بلا أخطاء |
| `tests/rules-emulator.test.mjs` | 9 (skip) | قواعد Firestore/Storage — تحتاج Java |
| `tests/service-devices.test.mjs` | 6 | قائمة/حد/مفتاح/إلغاء/تدوير/كلمة مرور + بيانات الترخيص والسجل |
| `tests/devices-ui.test.mjs` | 1 | عرض الأجهزة والمطعم والترخيص والتسجيل |
| `tests/windows-packaging.test.mjs` | 5 | AppId ثابت، عدم حذف بيانات، لا أسرار، SMOKE يكتب SQLite |
| `tests/tenant-identity.test.mjs` | 6 | هوية التثبيت |
| `tests/desktop-license.test.mjs` | 5 | ترخيص إلزامي للديسكتوب |

## 3. ما يغطيه `npm test`

- Auth، أجهزة، صلاحيات، rate limit، إعداد موقّع، تدوير مفاتيح.
- مبيعات/مخزون/شراء/وصفات/محاسبة/ضريبة/ورديات.
- كتالوج v1، نشر، طلبات، ترخيص، صادر، نسخ.
- Service store، sync، desktop، PWA، رسم الواجهات.
- لا اختبار متصفح E2E حقيقي غير smoke (jsdom).

## 4. القيود

| القيد | الأثر |
|---|---|
| Java غير مثبت | 9 اختبارات قواعد Skipped |
| لا Windows | مثبّت Inno لم يُبنَ/يُثبّت هنا |
| لا Firebase deploy | الدوال مختبرة كوحدات لا على مشروع حي |
| لا staging | لا قبول إنتاجي |
| لا جهاز POS فعلي | لا اختبار طباعة/ماسح |
| لا بيانات مطاعم حقيقية | لا اختبار ترحيل إنتاجي |

## 5. سجل العينة

```text
# tests 397
# pass 388
# fail 0
# skipped 9

14/14 فحصاً ناجحاً • 299ms
18/18 فحص متصفح ناجح
```

## 6. مخاطر غير مغطاة آلياً

- انقطاع كهرباء فعلي أثناء الكتابة (يُختبر Transaction فقط).
- ساعة نظام خاطئة بشدة (يُختبر skew فقط).
- تعارض نسخ متزامنة على LAN.
- استعادة بمفتاح تشفير مفقود (غير ممكن رياضياً).
- MITM/هجمات شبكة حقيقية.
- UAC/Defender/توقيع كود على Windows.
- ترحيل طلبات قديمة موقّعة v1.

## 7. معايير القبول

- [x] 0 فشل في `npm test`.
- [x] كل مسار جديد في هذه الدورة له اختبار.
- [x] لا كتابة تشغيلية سحابية.
- [x] لا TODO في ميزة أساسية.
- [x] `check` و`smoke` ناجحان.
- [~] rules emulator محلياً (Java) — نجح في CI، ولم يُشغّل محلياً.
- [ ] تثبيت Windows فعلي + UAC.
- [ ] staging + موافقة مالك.
