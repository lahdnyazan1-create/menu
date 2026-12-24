# Lamsa — M4 Documentation Sign-off

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **الحكم:** التوثيق والاختبارات الآلية جاهزة، لكن **الإنتاج غير موقّع** لأن
> M4.2/M4.3 يتطلبان جهاز Windows وStaging حقيقيين لم يُنفّذا في هذه البيئة.

## 1. حالة البوابات

| البوابة | الحالة | الدليل |
|---|---|---|
| `npm test` | ✅ | 332 اختباراً، 0 فشل، 5 تخطٍ (Java) |
| `npm run check` | ✅ | 14/14 فحصاً محاسبياً/مخزونياً/ضوائياً |
| `npm run smoke` | ✅ | 18/18 مسار متصفح |
| `npm run pwa:check` | ✅ | 62 أصلاً متزامناً |
| `security-rules` CI | ✅ | Emulator tests عند توفر Java في CI |
| Backup/Restore مشفر | ✅ آلي | `tests/backup-v1.test.mjs`, `tests/backup-cloud.test.mjs` |
| Publishing/Inbox | ✅ آلي | `tests/publishing-v1.test.mjs`, `tests/order-inbox-v1.test.mjs` |

## 2. ما لم يُنفّذ في هذه الجولة

- **M4.2:** E2E على Windows Build فعلي (البيئة Linux فقط).
- **M4.3:** Staging لمطعم واحد لمدة 7 أيام.
- **M4.5:** إيقاف `/api/commit` نهائياً — ما زال مسموحاً للبيانات غير المالية
  وللتوافق مع الأجهزة القديمة. المسارات المالية ممنوعة عليه منذ M0.
- **M3.4/M3.5 السحابيان:** الكود والاختبارات موجودان، لكن نشر Firebase
  (`PUBLISH_SECRET`, `BACKUP_UPLOAD_SECRET`, `MONITORING_SECRET`) يحتاج صلاحية
  مشروع Firebase ولم تُنشر من هذه الجلسة.

## 3. شروط الانتقال إلى الإنتاج

1. نشر Functions والأسرار الثلاثة ثم اختبار `publishMenu` و`uploadEncryptedBackup`.
2. تشغيل M4.2 على Windows: بيع، استرداد، وردية، نسخة مشفرة، استعادة.
3. Staging 7 أيام بلا P1، ثم موافقة المالك الصريحة.
4. الاحتفاظ بمفتاح المنصة القديم في keyring أثناء تدوير المفاتيح (M3.6 مدعوم).

## 4. المراجع

- `docs/RUNBOOKS.md` — الطوارئ والاستعادة والتصعيد.
- `docs/BACKUP_AND_RESTORE.md` — التشفير والاحتفاظ.
- `docs/API_SPECIFICATION.md` — عقود v1.
- `docs/IMPLEMENTATION_ROADMAP.md` — حالة كل مهمة.
- `docs/TEST_REPORT.md` — نتائج التشغيل الأخير.
