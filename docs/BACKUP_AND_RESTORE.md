# Lamsa — النسخ الاحتياطي والاستعادة (Backup & Restore)

> **حالة المستند:** تدقيق. لا تغيير منفذ.
> **الشيفرة:** `platform-service/db.mjs` (`createBackup`, `listBackups`, `restore`)،
> `platform-service/server.mjs` (`/api/backup`, `/api/backups`, `/api/restore`)،
> `js/ops/ui/views/settings.js`, `js/ops/ui/actions.js`.

---

## 1. الوضع الحالي — Local

### 1.1 ما يعمل

- `POST /api/backup` (صلاحية `settings.manage`):
  - يستخدم `backup()` من `node:sqlite` (SQLite Online Backup).
  - يكتب ملفاً في `<dataDir>/<tenant>/backups/<tenant>-<timestamp>.db`.
  - يسجل `last_backup_at` و`audit`.
  - يعيد `{file, name, size, at}`.
- `GET /api/backups`: قائمة النسخ.
- `POST /api/restore`:
  - يتحقق أن الملف داخل مجلد النسخ (أو مسار مسموح).
  - يغلق DB، ينسخ الملف، يحذف `-wal/-shm`، ويعيد فتح DB.
  - يعيد `restored` + cursor.
- اختبار: `tests/local-service.test.mjs` ينشئ نسخة ويستعيدها.

### 1.2 ما لا يعمل

| المتطلب | الحالة |
|---|---|
| واجهة Settings تستدعي `/api/backup` | ❌ — زر التصدير يصدّر JSON من الذاكرة، وليس SQLite |
| زر Restore يستدعي `/api/restore` | ❌ — الاستيراد `importJson` يمر كعمليات Sync، ليس Restore |
| Checksum/SHA-256 | ❌ |
| `PRAGMA integrity_check` قبل/بعد | ❌ |
| تشفير النسخة | ❌ |
| Retention/تنظيف | ❌ |
| نسخة سحابية مشفرة | ❌ |
| Restore على تركيب نظيف | ❌ غير مختبر |
| نسخة قبل Migration | ⚠️ إجراء يدوي غير موثق في الواجهة |
| Metadata history | ❌ لا `backup_history` |

**تنبيه:** JSON Export ليس نسخة SQLite؛ لا يحتوي meta/service secret/
ops_log/الأجهزة/الأسرار، وقد يكون كبيراً وغير متسق مع الكتابة. يجب ألا
يُسمَّى «نسخة احتياطية كاملة» في الواجهة.

---

## 2. الوضع الحالي — Cloud

- **لا يوجد** Cloud Backup:
  - لا Storage archive، لا Metadata، لا Retention، لا Restore API.
  - لا يوجد تشفير قبل الرفع.
- لا يجوز اعتبار Firestore نسخة احتياطية للتشغيل (وهو ليس كذلك).

---

## 3. التصميم المستهدف

### 3.1 Local Backup

1. **Snapshot متسق** عبر SQLite Backup API أو `VACUUM INTO` أثناء تشغيل.
2. **Checksum** SHA-256 للملف.
3. **Metadata**:
   `id, tenant, created_at, size, checksum, schema_version, app_version, encrypted`.
4. **Verification**:
   - `PRAGMA integrity_check` على نسخة مؤقتة.
   - `PRAGMA foreign_key_check`.
   - فتح read-only والتحقق من عدد الجداول/السجلات الأساسية.
5. **Retention**: سياسة أيام/عدد، لا حذف آخر نسخة ناجحة.
6. **Storage**: مجلد backups محمي، وخيار قرص خارجي/شبكة.
7. **Audit**: `backup.create`, `backup.verify`, `backup.delete`.
8. **UI**: شاشة واضحة: إنشاء، قائمة، تحقق، استعادة، تنزيل.

### 3.2 تشفير

- AES-256-GCM.
- مفتاح مشتق من Passphrase قوية عبر Argon2id/scrypt + Salt + Nonce.
- لا يُخزَّن Passphrase في Cloud أو Git.
- checksum يُحسب على ciphertext أو plaintext مع تسجيل الطريقة.
- النسخة المحلية يمكن أن تكون غير مشفرة افتراضياً إذا كان الجهاز محمياً؛
  النسخة السحابية **إلزامية التشفير**.

### 3.3 Cloud Backup (اختياري)

- رفع Archive مشفّر إلى Storage/Backend.
- Metadata: tenant, installation, backup_id, size, checksum, created_at,
  retention_until, encryption=AEAD.
- صلاحية الرفع: Installation/Server key + License feature.
- صلاحية التنزيل/الاستعادة: مالك المنصة/المطعم + تدقيق.
- لا يعيد Cloud مفتاح التشفير.

### 3.4 Restore

1. التحقق من checksum.
2. فك التشفير (إن لزم).
3. `integrity_check` على ملف منفصل.
4. إيقاف الكتابة/الخدمة أو وضع Maintenance.
5. نسخة أمان من الحالة الحالية قبل الاستبدال.
6. استبدال ذري (ملف مؤقت + rename) مع حذف WAL/SHM.
7. فتح القاعدة، `integrity_check`، فحص migrations.
8. اختبار وظيفي: تسجيل دخول، قراءة منيو، فاتورة تجريبية في بيئة اختبار.
9. تسجيل `restore_history`.
10. إعادة الخدمة.

### 3.5 Restore إلى تركيب جديد

- تثبيت نظيف.
- توفير مفتاح الجهاز/Installation أو إعادة تسجيل.
- استعادة الملف.
- إعادة ربط الترخيص.
- اختبار قبول: بيانات ومنيو وفواتير وقيود ومخزون.
- **لا يُعاد استخدام service secret من جهاز قديم دون وعي أمني.**

---

## 4. سياسة Retention مقترحة

| النسخة | الاحتفاظ |
|---|---|
| كل ساعة أثناء ساعات العمل | 24 نسخة |
| يومية | 30 يوماً |
| أسبوعية | 12 أسبوعاً |
| شهرية | 12 شهراً |
| قبل Migration/تحديث | نسخة دائمة حتى اعتماد |

- لا حذف النسخة الوحيدة الناجحة.
- تنبيه إذا مرّ أكثر من 7 أيام بلا Backup ناجح.

---

## 5. الاختبارات المطلوبة

| الاختبار | المتوقع |
|---|---|
| Backup أثناء كتابة متزامنة | Snapshot متسق |
| `integrity_check` | `ok` |
| Checksum معدّل | رفض الاستعادة |
| Restore على قاعدة نظيفة | كل البيانات والعلاقات |
| Restore مع WAL قديم | لا تلف |
| Power loss بعد نسخ الملف | إما الحالة القديمة أو الجديدة، لا مزيج |
| Backup مشفّر + كلمة خطأ | رفض واضح |
| Retention | لا حذف آخر نسخة |
| Cloud upload مقطوع | Retry/Checksum، لا Backup ناقص |
| Permission | فقط `settings.manage` |

---

## 6. المخاطر

- **الخلط بين JSON Export وSQLite Backup** قد يوهم المستخدم بوجود نسخة
  قابلة للاستعادة الكاملة.
- `restore` الحالي لا يتحقق من سلامة الملف قبل الاستبدال.
- لا حماية تشفير للنسخ المحلية/السحابية.
- نسخ Cloud بلا مفتاح واضح قد تفقد القدرة على الاستعادة.
- Retention خاطئ قد يحذف النسخة الوحيدة.
- استعادة Service Secret قديمة قد تبطل الجلسات/الأجهزة.

---

## 7. معايير القبول

- زر Backup في Settings ينشئ SQLite Snapshot حقيقياً ويعرض Metadata.
- Restore يتحقق من checksum + integrity + يعمل على تركيب نظيف.
- Cloud Backup (إن فُعّل) مشفّر، وله Retention وسياسة وصول.
- كل العمليات مسجلة في Audit.
- اختبارات أعلاه منفذة وموثقة في `TEST_REPORT.md`.


---

## التشفير والاحتفاظ (M3.1–M3.3)

- التشفير: AES-256-GCM بحاوية `LMBK1 | salt(16) | iv(12) | tag(16) | ciphertext`.
- المفتاح: `LAMSA_BACKUP_KEY` (16 بايت على الأقل؛ 32 مفضل)، ولا يُخزَّن في النسخة.
- `POST /api/backup {"encrypt":true,"retentionKeep":14}` ينشئ `.enc` + metadata.
- `POST /api/restore {"encrypted":true,"name":"..."}` يفك إلى ملف مؤقت، يتحقق من
  `PRAGMA integrity_check`، ينشئ `safety-*`، ثم يستبدل. أي خطأ فك/تحقق لا يغيّر الحالة.
- `retentionKeep` بين 1 و365؛ يحذف النسخ الدورية الأقدم فقط ولا يمس `safety-*`.
- تفاصيل الطوارئ في `docs/RUNBOOKS.md`.

---

# V3 — إضافات النسخ والاستعادة (2026-12-21)

## 9. النسخة السحابية

### الرفع

`POST /api/backups/upload {name?, queue?}`

- يُرفع الملف `.enc` فقط.
- ترويسات: `x-lamsa-tenant`, `x-lamsa-backup-name`, `x-lamsa-backup-checksum`,
  `x-lamsa-backup-size`, `x-lamsa-signature`.
- السحابة تتحقق من HMAC + SHA-256 + الحجم + الامتداد.
- نفس الاسم + نفس checksum = `duplicate:true`.
- فشل السحابة يظهر كما هو (لا يتحول لنجاح).

### التنزيل

`POST /api/backups/download {name}`

- توقيع `HMAC(tenant\nname\ndownload)`.
- التحقق من checksum المُعلن.
- الكتابة في `backups/` بصلاحيات 0600.

### الاستعادة

`POST /api/backups/download {name, restore:true}`

1. تنزيل + checksum.
2. نسخة أمان `safety-*`.
3. `restoreEncrypted` يفك ويتحقق من integrity.
4. استبدال القاعدة وفتحها.
5. إرجاع `safety`, `cursor`, `checksum`, `integrity`.

## 10. الصادر

يمكن جدولة الرفع:

```json
POST /api/v1/outbox
{ "type": "backup.upload", "payload": { "name": "tenant-....enc" },
  "idempotencyKey": "backup-2026-12-21" }
```

- المهمة تنجو من إعادة التشغيل.
- retry تلقائي مع backoff.
- `backup.upload` لا يحذف النسخة المحلية.

## 11. ضوابط إضافية

- `LAMSA_BACKUP_KEY` لا يُسجَّل ولا يُرجع في API.
- لا رفع لملف غير `.enc`.
- حد الحجم 64MB لكل عملية.
- لا استعادة أثناء كتابة نشطة؛ أغلق العملاء أو استخدم نافذة صيانة.
- تحقق بعد الاستعادة: عدد الفواتير، ميزان المراجعة، آخر إيصال.

## 12. اختبارات V3

`tests/backup-v1.test.mjs` (محلي) و`tests/backup-cloud.test.mjs` (5):
رفع، تنزيل، استعادة، checksum، رفض الإعداد الناقص.
