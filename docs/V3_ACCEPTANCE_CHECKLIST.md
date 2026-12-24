# قائمة قبول V3

> تُقرأ مع `FEATURE_COMPLETION_MATRIX`، `TEST_REPORT`، و`V3_FINAL_REPORT`.
> [x] = منفذ ومختبر آلياً. [~] = منفذ لكن يحتاج تحققاً خارجياً. [ ] = غير مكتمل.
> **الحكم:** القائمة ليست 100%؛ البنود المفتوحة خارجية/تشغيلية وموثقة.

## A. الملكية وإزالة المسارات القديمة

- [x] SQLite مصدر التشغيل الوحيد.
- [x] السحابة لا تحتفظ بمبيعات/مخزون/محاسبة تشغيلية.
- [x] حذف `opsCommitSale`, `opsRunOperation`, `opsSyncPush`, `opsSyncPull`.
- [x] حذف `functions/ops-sync.js`.
- [x] `/api/commit` إنتاجاً → `410 LEGACY_COMMIT_REMOVED`.
- [x] `allowLegacyCommit` للاختبارات فقط.
- [x] `write:false` لمجموعات التشغيل في `firestore.rules`.
- [x] `saveMenuToDb` يرمي `CLOUD_WRITES_DISABLED`.
- [x] حذف `loadMenuFromDb` و`getDocs(categories/products)` من اللوحات.
- [x] admin/manager read-only مع إشعارات.
- [x] حذف `createCloudTransport`.
- [x] لا بيانات وهمية في مسارات الإنتاج.
- [x] كل زر ظاهر موصول أو معطّل برسالة.

## B. نشر المنيو

- [x] Snapshot منقّى بلا تكلفة/مخزون/PII.
- [x] SHA-256 مستقر.
- [x] HMAC للنشر.
- [x] رقم إصدار وتاريخ.
- [x] منع النشر المكرر بنفس البصمة.
- [x] history + rollback كإصدار جديد.
- [x] `r/` يقرأ المنشور فقط.
- [x] لا `onSnapshot` تشغيلي ولا `live_fallback`.
- [x] رفض `source !== published`.

## C. تسليم الطلبات

- [x] استقبال سحابي بتسعير خادمي.
- [x] idempotency للطلب.
- [x] `deliveryStatus=pending_delivery` + `createdAtIso`.
- [x] Worker محلي.
- [x] HMAC للطلب والاستجابة.
- [x] توقيع v2 إلزامي لكل Order + عمر توقيع.
- [x] `INSERT` idempotent.
- [x] ACK بعد التثبيت، وبتطابق مجموعة المعرفات.
- [x] فشل ACK/رفض الدفعة لا يقدّم المؤشر.
- [x] ترقيم `createdAtIso|cloudId` (اختبار 26 طلباً بنفس الوقت).
- [x] لا تكرار بعد restart.
- [ ] Backfill وتوقيع الطلبات القديمة.

## D. الترخيص والأجهزة

- [x] تحقق Ed25519.
- [x] Installation ID.
- [x] register/refresh موقّعان.
- [x] استجابة موقّعة.
- [x] revocation/expiry/suspension توقف كل كتابة جديدة.
- [x] القراءة/التصدير/النسخ المحلي/الدخول تبقى متاحة.
- [x] grace period.
- [x] حد الأجهزة.
- [x] تدوير/إلغاء/تسمية.
- [x] تسجيل تلقائي مرة + تجديد يومي عبر outbox.
- [x] واجهة أجهزة محلية: المطعم/الترخيص/التسجيل/آخر اتصال/الإلغاء/السجل.
- [x] منع إحياء جهاز ملغى (لا API لإعادة التفعيل؛ التدوير مرفوض).
- [ ] واجهة منصة سحابية للأجهزة (الدوال موجودة، لا UI).
- [ ] إلغاء دون اتصال (يحتاج اتصالاً واحداً؛ محدود بالتصميم).

## E. النسخ والاستعادة

- [x] SQLite Backup API.
- [x] AES-256-GCM.
- [x] checksum/integrity.
- [x] retention + safety.
- [x] استعادة محلية.
- [x] رفع/تنزيل/استعادة سحابية.
- [x] لا plaintext في backups.
- [x] لا كشف `LAMSA_BACKUP_KEY`.
- [~] تمرين استعادة إنتاجي موثق (يحتاج staging ومفتاحاً حقيقياً).

## F. الصادر والعمال

- [x] جدول متين.
- [x] idempotency + `payloadFingerprint`.
- [x] `409 IDEMPOTENCY_CONFLICT` عند نفس المفتاح بحمولة مختلفة.
- [x] retry/backoff.
- [x] recover stale.
- [x] استئناف بعد restart.
- [x] نشر/نسخ/ترخيص/طلبات.
- [x] API list/retry/cancel/drain.

## G. Windows/LAN

- [x] Electron Desktop.
- [x] TLS + CA + firewall (إعداد يدوي موثق).
- [x] تعدد أجهزة بمفاتيح.
- [x] Inno Setup script + PowerShell + npm script.
- [x] المثبّت لا يحذف بيانات المستخدم عند الإلغاء.
- [x] CI يبني الحزمة ويشغّل smoke يكتب في SQLite.
- [ ] تثبيت Inno Setup فعلي + UAC/Defender على Windows.
- [ ] اختبار ترقية من إصدار سابق على جهاز حقيقي.

## H. الاختبارات والتوثيق

- [x] `npm test`: **397 / 388 ناجح / 0 فشل / 9 تخطٍ**.
- [x] `npm run check`: **14/14**.
- [x] `npm run smoke`: **18/18**.
- [x] `node --check` للملفات المعدلة.
- [x] 12 مستنداً محدّثاً + تقرير نهائي عربي.
- [~] rules emulator محلياً (Java غير متاح) — **نجح في CI** (`emulator`, run `51644469208`).
- [ ] staging acceptance.

## J. طبقة SaaS (R11–R12)

- [x] فروع بحدود الباقة ورموز فريدة وفرع افتراضي واحد.
- [x] مستخدمون وأدوار، منع إزالة المالك الوحيد، دعوة عبر Auth.
- [x] صلاحيات مخصّصة تُفرض في `authorizeTenant` وتُقصّ للمعروف.
- [x] اشتراكات وفواتير بحالات وانتقالات محمية.
- [x] قوالب وهوية + استوديو منيو + إضافات مرتبطة بالميزات.
- [x] إشعارات داخل اللوحة + تنبيهات مشتقة.
- [x] إصدارات مسجّلة + تحديث `publishedMenu` داخل معاملة النشر.
- [x] تهيئة 8 خطوات محسوبة من بيانات حقيقية.
- [x] 13 مسار واجهة مرسومة بلا أخطاء (`platform-console-saas`).
- [x] قواعد Firestore: قراءة مسؤول المنصة فقط وكتابة سيرفر فقط.
- [ ] بوابة دفع/بريد/Push/تجديد تلقائي.
- [ ] مزامنة ثنائية للفروع مع التطبيق المحلي.

## I. حواجز خارجية

- ⛔ Firebase deploy: لا وصول/موافقة.
- ⛔ Billing/خطط: ممنوع.
- ⛔ إنتاج/مطاعم حقيقية: بلا موافقة مالك.
- ⛔ Windows حقيقي: بيئة Linux.
- ⛔ دمج PR #15: بانتظار موافقة المالك.
