# قائمة قبول V3

> تُقرأ مع `FEATURE_COMPLETION_MATRIX` و`V3_FINAL_REPORT`.
> [x] = منفذ ومختبر. [ ] = غير مكتمل أو خارج الوصول.

## A. الملكية والإزالة

- [x] SQLite مصدر تشغيل وحيد.
- [x] Cloud لا تحتفظ بمبيعات/مخزون/محاسبة تشغيلية.
- [x] حذف `opsCommitSale` و`opsRunOperation` من `functions/index.js`.
- [x] حذف `opsSyncPush` و`opsSyncPull`.
- [x] `/api/commit` إنتاجاً → `410 LEGACY_COMMIT_REMOVED`.
- [x] `allowLegacyCommit` للاختبارات فقط.
- [x] منع كتابة المنيو من Firestore (`categories/products`: false).
- [ ] مدير المطعم السحابي read-only في كل الشاشات (المنيو فقط الآن).
- [x] لا بيانات وهمية في مسارات الإنتاج.
- [x] لا أزرار غير موصولة في الميزات المضافة.

## B. نشر المنيو

- [x] Snapshot منقّى بلا تكلفة/مخزون/PII.
- [x] SHA-256 مستقر.
- [x] HMAC للنشر.
- [x] رقم إصدار وتاريخ.
- [x] منع النشر المكرر بنفس البصمة.
- [x] history لآخر 20.
- [x] rollback كإصدار جديد.
- [x] `r/` يقرأ المنشور فقط.
- [x] لا `onSnapshot` تشغيلي.
- [x] إزالة `live_fallback`.
- [x] رفض `source !== published` للطلبات.

## C. تسليم الطلبات

- [x] استقبال سحابي بتسعير خادمي.
- [x] idempotency للطلب.
- [x] `deliveryStatus=pending_delivery`.
- [x] Worker محلي.
- [x] HMAC للطلب والاستجابة.
- [x] توقيع كل Order.
- [x] `INSERT` idempotent.
- [x] ACK بعد التثبيت.
- [x] فشل ACK لا يقدّم المؤشر.
- [x] لا تكرار بعد restart.
- [ ] Backfill للطلبات القديمة.

## D. الترخيص والأجهزة

- [x] تحقق Ed25519.
- [x] Installation ID.
- [x] register/refresh.
- [x] استجابة موقّعة.
- [x] revocation يوقف الكتابة.
- [x] grace period.
- [x] حد الأجهزة.
- [x] تدوير/إلغاء/تسمية.
- [ ] صفحة منصة للأجهزة.
- [ ] إلغاء دون اتصال (مستحيل بطبيعته؛ يحتاج refresh).

## E. النسخ والاستعادة

- [x] SQLite Backup API.
- [x] AES-256-GCM.
- [x] checksum/integrity.
- [x] retention + safety.
- [x] استعادة محلية.
- [x] رفع سحابي.
- [x] تنزيل سحابي.
- [x] استعادة سحابية.
- [x] لا plaintext في backups.
- [x] لا كشف `LAMSA_BACKUP_KEY`.
- [ ] تمرين استعادة إنتاجي موثق.

## F. الصادر والعمال

- [x] جدول متين.
- [x] idempotency.
- [x] retry/backoff.
- [x] recover stale.
- [x] استئناف بعد restart.
- [x] نشر/نسخ/ترخيص/طلبات.
- [x] API list/retry/cancel/drain.

## G. Windows/LAN

- [x] Electron Desktop.
- [x] TLS + CA + firewall.
- [x] تعدد أجهزة بمفاتيح.
- [x] Inno Setup script.
- [x] PowerShell build script.
- [x] npm script.
- [x] بناء التطبيق الحزم وsmoke على Windows (CI).
- [ ] تثبيت Inno Setup فعلي على Windows.
- [ ] اختبار UAC/Defender.

## H. الاختبارات والتوثيق

- [x] `npm test` 347/0/5.
- [x] `npm run check` 14/14.
- [x] `npm run smoke` 18/18.
- [x] PWA 62 أصلاً.
- [x] 19 مستنداً مطلوباً.
- [x] Final report.
- [ ] Rules emulator محلياً (Java).
- [ ] Staging.

## I. حواجز خارجية

- ⛔ Firebase deploy: لا وصول/موافقة.
- ⛔ Billing/خطط: ممنوع.
- ⛔ إنتاج/مطاعم حقيقية: بلا موافقة مالك.
- ⛔ Windows حقيقي: بيئة Linux.
