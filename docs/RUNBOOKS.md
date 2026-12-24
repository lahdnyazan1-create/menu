# Lamsa — Runbooks التشغيل والطوارئ (M4.4)

> هذه إجراءات مختصرة قابلة للتنفيذ أثناء الخدمة. كل أمر يُنفّذ من جذر المستودع
> على جهاز الخدمة (وليس من متصفح العميل). لا تشارك `LAMSA_BACKUP_KEY` أو
> `LAMSA_PUBLISH_SECRET` في المحادثات أو السجلات.

## 1. الخدمة لا تستجيب

1. `GET /api/health` — إن فشل الاتصال، تحقق من عملية الخدمة والمنفذ.
2. `GET /api/me` مع رمز الجلسة — 401 يعني جلسة/جهاز، وليس تعطلاً.
3. راجع آخر سطور سجل الخدمة، ثم أعد التشغيل عبر `start-local.cmd` أو خدمة Windows.
4. لا تحذف `tenant.db` ولا `-wal` أثناء العمل. إن كانت القاعدة مقفلة، أوقف الخدمة
   أولاً ثم أعد التشغيل.

## 2. نسخة احتياطية مشفرة دورية

```bash
# مفتاح قوي (32 بايت عشوائية) يُخزَّن في مدير أسرار الجهاز
export LAMSA_BACKUP_KEY='<base64-32-bytes>'
# من جلسة المالك:
curl -X POST https://127.0.0.1:8787/api/backup \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"encrypt":true,"retentionKeep":14}'
```

- الاستجابة تحتوي `backup.encrypted.name` و`checksum`.
- `retentionKeep` يحذف الأقدم فقط، ولا يحذف `safety-*` ولا آخر نسخة.
- انسخ `.enc` و`.enc.json` إلى التخزين السحابي (M3.4) بشكل منفصل عن المفتاح.

## 3. استعادة نسخة مشفرة

1. أوقف الكتابة من كل الأجهزة (أو أعلن الصيانة).
2. `POST /api/restore` مع `{"encrypted":true,"name":"<file>.enc"}`.
3. الخدمة تنشئ نسخة `safety-*` تلقائياً قبل الاستبدال، ثم تتحقق من `integrity`.
4. تحقق من `GET /api/me` و`GET /api/state?since=0&limit=1000` ثم أعد فتح البيع.
5. إن فشل الفك: `BACKUP_DECRYPT_FAILED` = مفتاح خاطئ/ملف تالف. لا تحاول بمفتاح
   آخر على نفس الملف أكثر من مرة؛ استخدم نسخة أخرى.

## 4. ترخيص منتهٍ / Grace

- `GET /api/v1/licensing/status` يعرض `license.state` و`writable`.
- `grace`: البيع مسموح حتى نهاية المهلة؛ جهّز التجديد فوراً.
- `expired`: الكتابة ترجع `403 LICENSE_INACTIVE`. لا تحاول تجاوزها من المتصفح.
  طبّق إعداداً موقّعاً جديداً عبر `POST /api/platform/config`.

## 5. فشل نشر المنيو

- `GET /api/v1/publishing/status` → `last.ok=false` والخطأ.
- تحقق من `LAMSA_PUBLISH_URL` و`LAMSA_PUBLISH_SECRET` على الخدمة.
- أعد المحاولة `POST /api/v1/publishing/menu`؛ نفس البصمة لا تكرر النشر.
- `PUBLISH_NOT_CONFIGURED` = إعداد ناقص، وليس عطلاً في المنيو المحلي.
- لا تنشر كتالوجاً يحتوي تكلفة/مخزون: الوكيل يزيلها، لكن راجع `preview`.

## 6. صندوق الطلبات

- `GET /api/v1/orders/inbox?status=pending` — الطلبات غير المؤكدة.
- بعد تثبيت الطلب محلياً: `POST /api/v1/orders/inbox/{id}/ack`.
- الطلب المكرر بـ `cloudId` نفسه لا يُنشئ صفاً جديداً.
- إن امتلأ الصندوق، عالج `pending` أولاً؛ لا تحذف الصفوف يدوياً.

## 7. ترحيل/رجوع الفهارس

```bash
node -e "import('./platform-service/migrations/index.mjs').then(async m=>{
  const {openTenantDatabase}=await import('./platform-service/db.mjs');
  const db=openTenantDatabase({dataDir:'./data',tenantId:'my-restaurant'});
  console.log(m.migrationStatus(db.raw));
})"
```

- `down` لا يحذف `docs`؛ يحذف الفهارس والـ triggers فقط.
- قبل أي Rollback: خذ نسخة مشفرة. بعد Rollback أعد `runMigrations`.

## 8. تصعيد

| الحالة | التصعيد | البيانات المطلوبة |
|---|---|---|
| فقدان بيانات | مالك + مسؤول المنصة | آخر checksum، وقت الحادث، سجل audit |
| تسريب مفتاح | مسؤول المنصة | نوع المفتاح، وقت الاكتشاف |
| تعطل البيع | مدير المطعم | حالة الوردية، آخر فاتورة، رسالة الخطأ |
| فشل نشر | مسؤول المنصة | `publishing/status` والبصمة |

---

# V3 — Runbooks جديدة

## R-V3-1: عامل الطلبات متوقف

**الأعراض:** `orders` سحابية `pending_delivery` لا تنقص.

```bash
curl -H "authorization: Bearer $TOKEN" -H "x-device-key: $KEY" \
  https://host/api/v1/orders/inbox/sync/status
```

1. تحقق من `configured` و`last.error`.
2. اختبر الشبكة/الوقت (`STALE_OR_INVALID_TIMESTAMP` = ساعة).
3. شغّل دورة يدوية:
   `POST /api/v1/orders/inbox/sync`.
4. راقب `stored/acknowledged/rejected`.
5. `BAD_ORDER_SIGNATURE` = سر مختلف أو تعديل؛ لا تعتمد الطلب.

## R-V3-2: مهمة صادر عالقة

```bash
GET  /api/v1/outbox?status=pending
POST /api/v1/outbox/{id}/retry
POST /api/v1/outbox/drain
```

- `attempts >= maxAttempts` → أصلح السبب ثم retry.
- `running` عالقة تُعاد تلقائياً بعد 5 دقائق عند restart.
- لا تحذف صفوف الصادر يدوياً.

## R-V3-3: جهاز ملغى

1. تأكد من `GET /api/v1/licensing/status` → `cloud.revoked=true`.
2. الكتابة ممنوعة `403 LICENSE_INACTIVE`.
3. إن كان الإلغاء خاطئاً: أعد تفعيل الجهاز سحابياً ثم `refresh`.
4. لا تنسخ مفتاح جهاز ملغى.

## R-V3-4: منيو عام لا يظهر

1. `GET /api/v1/publishing/status`.
2. إن لم يوجد نشر: `POST /api/v1/publishing/menu`.
3. تحقق من `tenants/{slug}/menu_versions/published`.
4. تحقق من `public/profile`.
5. لا تعِد `live_fallback`؛ أصلح النشر.

## R-V3-5: استعادة سحابية

1. `GET /api/backups` → `cloud.last`.
2. `POST /api/backups/download {name}` للفحص.
3. `POST /api/backups/download {name, restore:true}`.
4. تحقق من `integrity` و`safety`.
5. اختبر بيعاً/تقريراً.

## R-V3-6: تسريب سر

1. أوقف العمال/الخدمة.
2. دوّر السر في Secret Manager/البيئة.
3. أعد نشر الدوال (خارج V3) أو حدّث env المحلي.
4. ألغِ الأجهزة المشبوهة.
5. راجع السجلات بلا نسخ الأسرار.

## R-V3-7: فشل بناء مثبّت ويندوز

1. تأكد Node 22 + Inno Setup 6.
2. `npm run desktop:pack:win` منفصلاً.
3. تحقق من `dist\Lamsa Local-win32-x64\Lamsa Local.exe`.
4. `ISCC /DAppVersion=3.0.0 tools/windows/Lamsa.iss`.
5. راجع `dist\installer`.
