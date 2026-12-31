# النسخ الاحتياطي والاستعادة (Backup & Restore)

> **القاعدة:** النسخة الاحتياطية ليست مزامنة، والمزامنة ليست نسخة احتياطية.
> المصدر الوحيد هو SQLite المحلية. السحابة أرشيف اختياري مشفّر.

## 1. النسخ المحلي

| العنصر | القيمة |
|---|---|
| المسار | `<dataDir>/<tenantId>/backups/` |
| الأسماء | `<tenant>-<timestamp>.db` أو `.enc` أو `safety-*.db` |
| المحرك | SQLite Online Backup API (متسق أثناء التشغيل) |
| التشفير | AES-256-GCM اختياري عبر `LAMSA_BACKUP_KEY` |
| التحقق | checksum + `PRAGMA integrity_check` |
| Retention | `retentionKeep` بين 1 و365، افتراضياً بلا حذف تلقائي |
| التدقيق | `audit_log` + `last_backup_at` |

### المسارات

| المسار | الصلاحية | الوظيفة |
|---|---|---|
| `POST /api/backup` | `settings.manage` | إنشاء نسخة؛ `{encrypt, retentionKeep}` |
| `GET /api/backups` | `settings.view` | قائمة العادي/المشفّر + حالة السحابة |
| `POST /api/backups/verify` | `settings.view` | checksum + integrity لنسخة محددة |
| `POST /api/restore` | `settings.manage` | استعادة محلية مع نسخة `safety-*` |
| `POST /api/backups/upload` | `settings.manage` | رفع فوري أو `queue:true` عبر outbox |
| `POST /api/backups/download` | `settings.manage` | تنزيل `.enc`، و`restore:true` يستعيد مباشرة |

## 2. النسخ السحابي (معطّل افتراضياً)

بيانات المطعم لا تُرفع للسحابة افتراضياً. حتى مع ضبط العنوان والسر،
لن يعمل الرفع/التنزيل إلا بقرار صريح `LAMSA_CLOUD_BACKUP=1`.

```bash
LAMSA_CLOUD_BACKUP=1
LAMSA_CLOUD_BACKUP_URL=https://.../backups
LAMSA_BACKUP_UPLOAD_SECRET=<سر>
LAMSA_BACKUP_KEY=<مفتاح تشفير النسخ>
```

- يُرفع **المشفّر فقط** بامتداد `.enc`؛ لا plaintext.
- الرفع قابل للجدولة في outbox (`backup.upload`).
- التنزيل يتحقق من الاسم `[A-Za-z0-9._-]{1,160}.enc` وHMAC.
- بدون `LAMSA_CLOUD_BACKUP=1` ⇒ `410 CLOUD_BACKUP_DISABLED`.
- مع الإذن وغياب العنوان/السر ⇒ `503 CLOUD_BACKUP_NOT_CONFIGURED`.
- غياب `LAMSA_BACKUP_KEY` مع التشفير ⇒ `503 BACKUP_KEY_MISSING`.

## 3. الاستعادة

1. تحقق أن النسخة موجودة وداخل مجلد النسخ.
2. إن كانت مشفرة: تحقق من المفتاح وchecksum قبل اللمس.
3. أنشئ `safety-*` للحالة الحالية دائماً.
4. أغلق DB، استبدل، احذف `-wal/-shm`.
5. أعد الفتح + `rebindAfterRestore()` (outbox/worker/license agent).
6. أعِد `cursor` و`integrity` و`checksum` واسم نسخة الأمان.

> لا استعادة بلا نسخة أمان. فشل أي خطوة يترك الحالة الحالية سليمة.

## 4. ملكية المفتاح

- `LAMSA_BACKUP_KEY` **لا** يُخزّن في SQLite ولا في Git ولا في السحابة.
- يجب حفظه خارج الجهاز (مدير أسرار/خزنة).
- فقدانه يعني أن النسخ المشفّرة غير قابلة للاستعادة رياضياً.
- تدوير المفتاح يحتاج إعادة تشفير النسخ القديمة أو الاحتفاظ بالمفتاح القديم.

## 5. ويندوز وإلغاء التثبيت

- بيانات المطعم في `%LOCALAPPDATA%\Lamsa Desktop\data`.
- مثبّت Inno **لا يحذف** هذا المجلد عند إلغاء التثبيت (لا `[UninstallDelete]`).
- إعادة التثبيت/الترقية تستخدم نفس البيانات ونفس الهوية.
- أخذ نسخة قبل أي ترقية أو استعادة إنتاجية.

## 6. الاستعادة على تثبيت نظيف

1. ثبّت التطبيق/الخدمة دون تشغيلها بمطعم آخر.
2. ضع نسخة `.db` أو `.enc` في مجلد `backups`.
3. شغّل الخدمة ثم `POST /api/restore` بجلسة `settings.manage`.
4. تحقق من `integrity` و`cursor` ثم افحص آخر مبيعات وتقارير.
5. أعد تشغيل العمال وتأكد من `GET /api/v1/outbox`.

## 7. الاختبارات

| الملف | يثبت |
|---|---|
| `tests/backup-v1.test.mjs` | نسخة/استعادة/تحقق/تشفير/retention/safety |
| `tests/backup-cloud.test.mjs` (5) | رفع/تنزيل/استعادة مشفرة و503 عند غياب الإعداد |
| `tests/licensing-heartbeat.test.mjs` | النسخ المحلي يبقى متاحاً عند انتهاء الترخيص |
| `tests/windows-packaging.test.mjs` | المثبّت لا يحذف بيانات المستخدم |

## 8. ما لم يُنفّذ

- تمرين استعادة إنتاجي موثق على staging.
- اختبار استعادة على جهاز Windows حقيقي.
- إدارة دورة حياة مفتاح النسخ (KMS) — خارج النطاق الحالي.
