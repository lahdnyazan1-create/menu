# مصفوفة اكتمال الميزات (Feature Completion Matrix)

> **الحالة النهائية لهذه الدورة:** 2026-12-21
> **تعريف «مكتمل»:** موجود + موصول + له اختبار + لا يعتمد على TODO.
> الحالات: ✅ COMPLETED · 🟡 PARTIALLY COMPLETED · ❌ NOT IMPLEMENTED ·
> ⛔ BLOCKED BY EXTERNAL ACCESS.

## 1. المراحل الإلزامية

| المرحلة | الحالة | الدليل | المتبقي |
|---|---|---|---|
| P0 — تدقيق المستودع | ✅ | `docs/MASTER_ARCHITECTURE.md`, `FEATURE_AUDIT` | — |
| P1 — ملكية البيانات وإزالة القديم | ✅ | حذف دوال الكتابة السحابية؛ `/api/commit` = `410` إنتاجاً؛ كتالوج v1 | مدير منيو سحابي read-only للمنيو فقط |
| P2 — نشر المنيو | ✅ | Snapshot + version + SHA-256 + HMAC + history/rollback + إزالة fallback | — |
| P3 — تسليم الطلبات | ✅ | عامل at-least-once + ACK بعد SQLite + توقيع Order | backfill للطلبات القديمة |
| P4 — الترخيص/الأجهزة | 🟡 | register/refresh/revocation + grace + منع الكتابة | واجهة منصة لعرض/إلغاء الأجهزة |
| P5 — النسخ المحلي/السحابي | ✅ | AES-256-GCM + retention + restore + رفع/تنزيل/استعادة سحابية | — |
| P6 — الصادر المتين/العمال | ✅ | `outbox_jobs` + retry/backoff/recover + 4 أنواع | — |
| P7 — تعدد الأجهزة/مثبّت ويندوز | 🟡 | LAN TLS + devices + Inno Setup + PowerShell | لم يُختبر مثبّت فعلي على Windows هنا |
| P8 — التنظيف والتوثيق | ✅ | 19 مستنداً + تقرير + قبول | — |

## 2. الميزات التفصيلية

### البيانات والتشغيل

| الميزة | الحالة | الملف/الاختبار |
|---|---|---|
| SQLite مصدر وحيد | ✅ | `platform-service/db.mjs` |
| بيع خادمي v1 | ✅ | `tests/local-sales-v1.test.mjs` |
| مخزون/شراء/وصفات | ✅ | `tests/inventory|purchasing|recipes-v1` |
| محاسبة/ضريبة | ✅ | `tests/accounting|vat-v1` |
| كتالوج v1 + idempotency | ✅ | `tests/catalog-v1.test.mjs` |
| إزالة الكتابة السحابية | ✅ | `functions/index.js` |
| تعطيل `/api/commit` إنتاجاً | ✅ | `410 LEGACY_COMMIT_REMOVED` |
| إعدادات/فروع محلية | ✅ | Local API + UI |
| مدير منيو سحابي | 🟡 | read-only للمنيو؛ شاشات أخرى تحتاج تقليصاً |

### النشر والمنيو

| الميزة | الحالة | الاختبار |
|---|---|---|
| Snapshot منقّى | ✅ | `publishing-v1` |
| SHA-256 + HMAC | ✅ | `publishing-v1` |
| لا نشر مكرر | ✅ | `publishing-v1` |
| history + rollback | ✅ | `publishing-v1` |
| منيو عام من المنشور فقط | ✅ | `public-order` |
| إزالة `live_fallback` | ✅ | `public-order` |
| PWA عام | ✅ | `r/index.html` |

### الطلبات

| الميزة | الحالة | الاختبار |
|---|---|---|
| استقبال سحابي | ✅ | `public-order` |
| إعادة تسعير خادمية | ✅ | `public-order` |
| idempotency طلب | ✅ | `public-order` |
| Inbox محلي | ✅ | `order-inbox-v1` |
| Worker at-least-once | ✅ | `order-delivery` |
| ACK بعد SQLite | ✅ | `order-delivery` |
| رفض توقيع تالف | ✅ | `order-delivery` |
| SSE للطلبات | ✅ | `server.mjs` |

### الترخيص والأجهزة

| الميزة | الحالة | الاختبار |
|---|---|---|
| تحقق Ed25519 | ✅ | `config-signing` |
| Installation ID | ✅ | `m0-foundation` |
| Heartbeat + clock skew | ✅ | `licensing-heartbeat` |
| تسجيل سحابي | ✅ | `licensing-v1` |
| تجديد سحابي | ✅ | `licensing-v1` |
| إلغاء يوقف الكتابة | ✅ | `licensing-v1` |
| Grace period | ✅ | `licensing-v1` |
| حد الأجهزة | ✅ | `service-devices` |
| واجهة منصة للأجهزة | ❌ | لا UI؛ الدوال موجودة |

### النسخ والتعافي

| الميزة | الحالة | الاختبار |
|---|---|---|
| نسخ SQLite متسق | ✅ | `backup-v1` |
| AES-256-GCM | ✅ | `backup-v1` |
| retention + safety | ✅ | `backup-v1` |
| استعادة مشفرة | ✅ | `backup-v1` |
| رفع سحابي | ✅ | `backup-cloud` |
| تنزيل سحابي | ✅ | `backup-cloud` |
| استعادة سحابية | ✅ | `backup-cloud` |

### الصادر والعمال

| الميزة | الحالة | الاختبار |
|---|---|---|
| جدول صادر متين | ✅ | `outbox-v1` |
| idempotency مهمة | ✅ | `outbox-v1` |
| retry/backoff | ✅ | `outbox-v1` |
| استئناف بعد إعادة تشغيل | ✅ | `outbox-v1` |
| نشر/نسخ/ترخيص/طلبات | ✅ | `outbox` handlers |

### ويندوز والشبكة

| الميزة | الحالة | الدليل |
|---|---|---|
| Electron Desktop | ✅ | `desktop/`, `desktop.test` |
| تغليف win32 | ✅ | `desktop:pack:win` |
| مثبّت Inno Setup | 🟡 | سكربت جاهز؛ لم يُبنَ على Windows هنا |
| LAN TLS + CA | ✅ | `setup-windows.mjs` |
| Firewall rule | ✅ | `setup-windows.mjs` |
| تعدد الأجهزة | ✅ | device keys + sessions |
| مصادقة LAN | ✅ | TLS + device key |

## 3. الأمان والجودة

| الميزة | الحالة |
|---|---|
| Rate limiting دائم | ✅ |
| CSRF/Origin/Host | ✅ |
| RBAC + اشتراك + ترخيص | ✅ |
| تدقيق | ✅ |
| قواعد Firestore محدّدة | ✅ |
| اختبارات القواعد | ⛔ محلياً (Java غير متاح) / ✅ CI |
| PWA متزامن | ✅ 62 أصلاً |
| Smoke 18/18 | ✅ |

## 4. غير منفذ / خارج النطاق

| العنصر | الحالة | السبب |
|---|---|---|
| Cloud Billing/ترقية | ⛔ | ممنوع بتوجيه V3 |
| Firebase deploy | ⛔ | لا وصول/موافقة |
| اختبار مثبّت Windows فعلي | ⛔ | بيئة Linux |
| محرر منيو سحابي | 🟡 | أُبقي read-only للمنيو |
| Backfill طلبات قديمة | ❌ | يحتاج نافذة صيانة |
| واجهة أجهزة المنصة | ❌ | نطاق لاحق |

## 5. معيار القبول النهائي

- [x] لا كتابة تشغيلية سحابية.
- [x] المنيو العام لا يقرأ الحيّ.
- [x] طلب لا يُفقد ولا يتكرر.
- [x] ترخيص ملغى يوقف الكتابة.
- [x] نسخة مشفرة قابلة للاستعادة محلياً وسحابياً.
- [x] مهام خارجية تنجو من إعادة التشغيل.
- [x] 19 مستنداً مطلوباً موجودة.
- [x] Tests خضراء بلا فشل.
- [ ] بناء/اختبار مثبّت Windows على جهاز Windows حقيقي.
- [ ] staging وموافقة مالك قبل الإنتاج.
