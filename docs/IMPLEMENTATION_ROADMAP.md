# Lamsa — خطة التنفيذ المرحلية (Implementation Roadmap)

> **حالة المستند:** خطة للموافقة فقط. **لا كود منفذ.**
> الترتيب إلزامي: كل مرحلة تفترض إنجاز ما قبلها. لا يُبدأ أي بند قبل
> موافقة المالك الصريحة على هذا المستند.

---

## 0. المبادئ

1. التبني التدريجي، لا إعادة كتابة.
2. إعادة استخدام كل ما يعمل (Auth، Ed25519، Ops log، Domain modules).
3. لا كسر لروابط المطاعم أو الأجهزة المثبتة.
4. كل مرحلة قابلة للتراجع ولها اختبار قبول.
5. لا إنتاج قبل staging + Backup + Rollback plan.
6. لا تعديل على `docs/CURRENT_STATE.md` قبل المراجعة.

---

## M0 — تثبيت الأساس وتقليل الانحراف (Foundation)

**الهدف:** تثبيت الحالة الحالية، إزالة الالتباس، وبناء قنوات الإصدار.

| # | المهمة | الملفات | الاعتماديات | المخاطر | الاختبار | القبول | Rollback |
|---|---|---|---|---|---|---|---|
| M0.1 | إصدار APIs `/api/v1` بالتوازي مع القديمة (Alias) | `platform-service/server.mjs`, `platform-service/routes/*` (جديد) | — | كسر عملاء | `tests/local-service.test.mjs` + جديد | القديم والجديد يعملان | حذف Alias |
| M0.2 | إصلاح زر Backup/Restore ليستدعي `/api/backup|restore` | `js/ops/ui/views/settings.js`, `js/ops/ui/actions.js` | M0.1 | فقدان بيانات | اختبار E2E + يدوي | زر ينشئ SQLite حقيقياً | إرجاع الواجهة |
| M0.3 | Checksum + `integrity_check` للنسخ | `platform-service/db.mjs` | M0.2 | فشل على ملفات قديمة | اختبار ملف تالف | رفض ملف تالف | تعطيل الفحص |
| M0.4 | `/api/state` Pagination | `db.mjs`, `server.mjs` | M0.1 | عملاء لا يتعاملون مع `next` | اختبار 10k وثيقة | تحميل تدريجي | حد أقصى قديم |
| M0.5 | إزالة/تعطيل `cloud-store.js` الميت أو توثيقه | `js/ops/data/cloud-store.js`, `js/ops/boot.js` | — | مسار مزدوج | `npm run check` | لا كود ميت غير موثق | إرجاع الملف |
| M0.6 | Installation ID في SQLite meta | `platform-service/db.mjs` | — | Conflict مع meta | اختبار ترحيل | ID ثابت | حذف المفتاح |
| M0.7 | `npm run pwa:build` بعد أي تعديل UI | `ops/sw.js` | M0.2 | فشل PWA test | `npm run pwa:check` | 61 أصل/الهاش | إعادة بناء |

**الحالة الفعلية (2026-12-21):** M0.5 ✅ موثّق ومعطّل مع حارس اختبار
(`tests/m0-foundation.test.mjs`)؛ M0.6 ✅ `installation_id` ثابت في meta
واختبار إعادة الفتح. **M0 لم يكتمل بعد**: S4/S6 وبقية بنود الأساس مفتوحة.

**مخرج M0:** لا تغيير سلوكي ملحوظ، لكن النسخ/الاستعادة صحيحة والـ API مؤصّل.

---

## M1 — Domain Authority المحلي (Local Authoritative)

**الهدف:** نقل الحساب إلى السيرفر المحلي بدل المتصفح.

| # | المهمة | الملفات | الاعتماديات | المخاطر | الاختبار | القبول | Rollback |
|---|---|---|---|---|---|---|---|
| M1.1 | `POST /api/v1/sales` يحسب الإجمالي/الخصم/الضريبة/الولاء | `platform-service/domain/sales.mjs` (جديد)، `db.mjs` | M0.1 | اختلاف تقريب | اختبار حالات ضريبة | نفس نتائج `opsCommitSale` | استخدام `/api/commit` |
| M1.2 | `POST /api/v1/sales/{id}/refund` | `domain/sales.mjs` | M1.1 | استرداد مزدوج | اختبار Idempotency | لا استرداد > المدفوع | تعطيل المسار |
| M1.3 | Cash Sessions + Z-report ✅ 2026-12-21 | `platform-service/server.mjs`, `js/ops/domain/operations.js` | M1.1 | فروقات درج | `tests/cash-v1.test.mjs` (6) | تقرير مطابق + منع ورديتين | إرجاع الحقل |
| M1.4 | Inventory Movements + Balances ✅ 2026-12-21 | `platform-service/domain/inventory.mjs`, `server.mjs` | M1.1 | رصيد سالب | `tests/inventory-v1.test.mjs` (8) | رصيد دقيق + مستندات مثبتة | تعطيل التحقق |
| M1.5 | Purchasing/Receive ✅ 2026-12-21 | `domain/purchasing.mjs`, `server.mjs` | M1.4 | مخزون مزدوج | `tests/purchasing-v1.test.mjs` (5) | GRN جزئي/كامل صحيح | تعطيل المسار |
| M1.6 | Recipes + Costing ✅ 2026-12-21 | `domain/recipes.mjs`, `server.mjs` | M1.4 | تكلفة قديمة | `tests/recipes-v1.test.mjs` (5) | Cost snapshot ثابت | إرجاع الحساب المحلي |
| M1.7 | Accounting Journal متوازن ✅ 2026-12-21 | `domain/accounting.mjs`, `server.mjs` | M1.1–M1.6 | قيد غير متوازن | `tests/accounting-v1.test.mjs` (5) | رفض غير المتوازن | تعطيل المسار |
| M1.8 | VAT Settlement + Fiscal Periods ✅ 2026-12-21 | `domain/vat.mjs`, `server.mjs` | M1.7 | فترة مفتوحة | `tests/vat-v1.test.mjs` (5) | إقفال/إعادة فتح موثق | إعادة فتح بصلاحية |
| M1.9 | تحويل `service-store` لاستخدام v1 ✅ 2026-12-21 | `js/ops/connect/service-store.js` | M1.1 | ازدواج طلبات | `tests/service-cutover.test.mjs` (2) | كل الكتابات/القراءات عبر v1 | flag للقديم |
| M1.10 | تعطيل `js/ops/**` كحساب مصدر ✅ 2026-12-21 | `js/ops/ui/actions.js`, `views/*` | M1.9 | شاشات تعتمد عليه | `npm test` + smoke | لا كتابة تشغيلية من المتصفح | إرجاع الحساب |
| M1.11 | ترحيل بيانات `docs` إلى جداول ✅ 2026-12-21 | `platform-service/migrations/001-normalized-indexes.mjs` | M1.7 | فقدان/تعارض | `tests/migration-v1.test.mjs` (3) | عدد السجلات مطابق + Triggers | Rollback يحذف الفهارس فقط |

**الحالة (2026-12-21):** M1.1–M1.8 مكتملة ومختبرة. M1.3 (`tests/cash-v1.test.mjs`،
6 اختبارات)، M1.4 (`tests/inventory-v1.test.mjs`، 8)، M1.5
(`tests/purchasing-v1.test.mjs`، 5)، M1.6 (`tests/recipes-v1.test.mjs`، 5)،
M1.7 (`tests/accounting-v1.test.mjs`، 5)، M1.8 (`tests/vat-v1.test.mjs`، 5).
M1.9 (`tests/service-cutover.test.mjs`، 2)، M1.10 (كل الإجراءات التشغيلية في
`actions.js` تفضّل v1 في وضع `service`)، M1.11 (فهارس `sales/journal/stock`
مع Triggers وRollback، `tests/migration-v1.test.mjs`، 3).

**ملاحظة:** M1 هو أكبر عمل. يجب تقسيمه إلى PRs صغيرة، كل واحد مع Migration
اختبارية ونسخة احتياطية إلزامية.

---

## M2 — القنوات السحابية (Publishing / Orders / Licensing)

| # | المهمة | الملفات | الاعتماديات | المخاطر | الاختبار | القبول | Rollback |
|---|---|---|---|---|---|---|---|
| M2.1 | `menu_versions` + `published_state` سحابياً ✅ 2026-12-21 | `functions/publishing-core.js`, `publishing.js`, `firestore.rules` | M1.11 | تسريب حقول | `tests/publishing-core.test.mjs` (3) | Public بلا تكلفة/مخزون | حذف Collection |
| M2.2 | `POST /api/v1/publishing/menu` + Sync Agent محلي ✅ 2026-12-21 | `platform-service/sync/publishing-agent.mjs` | M2.1 | فشل صامت | `tests/publishing-v1.test.mjs` (5) | Publish Idempotent + HMAC | إيقاف Agent |
| M2.3 | Public Menu يقرأ المنشور لا الحي ✅ 2026-12-21 | `functions/index.js` (`getPublishedCatalog`) | M2.2 | رابط قديم | `public-order` tests | يعرض Published، والحي fallback مؤقت معلن | إرجاع القراءة الحية |
| M2.4 | `POST /api/v1/orders/{slug}` سحابياً ✅ 2026-12-21 (موجود) | `functions/public-orders.js` | M2.2 | أسعار مزيفة | `tests/public-order.test.mjs` | يعيد الحساب على السيرفر | تعطيل Endpoint |
| M2.5 | Order Inbox محلي + ACK بعد Commit ✅ 2026-12-21 | `migrations/002-online-order-inbox.mjs`, `server.mjs` | M2.4, M1.1 | طلب مكرر | `tests/order-inbox-v1.test.mjs` (4) | لا تكرار + ACK صريح | مسح Inbox |
| M2.6 | Realtime/SSE لإشعار الطلبات ✅ 2026-12-21 (محلي) | `server.mjs` (`/api/v1/events`) | M2.5 | حمل | اختبار اتصال | إشعار فوري | Polling |
| M2.7 | Heartbeat + License Refresh + Installation ✅ محلي 2026-12-21 | `server.mjs` (`/api/v1/licensing/*`), `config.mjs` | M0.6 | Clock skew | `tests/licensing-heartbeat.test.mjs` (2) | Grace ثم Read-only | تعطيل Heartbeat؛ Refresh السحابي عبر config الموقّع |
| M2.8 | Device registration/revocation ✅ 2026-12-21 (موجود) | `server.mjs`, `functions/` | M2.7 | قفل مستخدم | `tests/service-devices.test.mjs` | حد مطبق + تدوير مفتاح | إعادة تفعيل يدوي |

---

## M3 — الأمان والنسخ والمراقبة

| # | المهمة | الملفات | الاعتماديات | المخاطر | الاختبار | القبول | Rollback |
|---|---|---|---|---|---|---|---|
| M3.1 | تشفير Backup (AES-256-GCM) ✅ 2026-12-21 | `platform-service/backup-crypto.mjs`, `db.mjs` | M0.3 | فقدان مفتاح | `tests/backup-v1.test.mjs` (4) | نسخة مشفرة `LAMSA_BACKUP_KEY` | نسخة محلية فقط |
| M3.2 | Retention Policy ✅ 2026-12-21 | `db.mjs` (`pruneBackups`) | M3.1 | حذف خاطئ | `tests/backup-v1.test.mjs` | آخر نسخة + نسخ safety محفوظة | تعطيل التنظيف |
| M3.3 | Restore إلى تركيب نظيف ✅ 2026-12-21 | `db.mjs` (`restoreEncrypted`), `server.mjs` | M3.1 | فشل جزئي | `tests/backup-v1.test.mjs` | استعادة ناجحة + safety backup | رجوع للـ Snapshot |
| M3.4 | Cloud Backup API + Storage Rules ✅ كود 2026-12-21 | `functions/backups.js`, `sync/backup-agent.mjs`, `storage.rules` | M3.1 | وصول غير مصرح | `tests/backup-cloud.test.mjs` (4) | مالك فقط + Admin فقط للكتابة | حذف Bucket |
| M3.5 | Monitoring Heartbeat + Alert ✅ كود 2026-12-21 | `functions/monitoring.js`, `monitoring-core.js` | M2.7 | PII | `tests/monitoring.test.mjs` (3) | بلا PII | تعطيل |
| M3.6 | تدوير مفاتيح التوقيع ✅ 2026-12-21 | `config.mjs` (`verifyTenantConfigWithKeys`) | M2.7 | تراجع Config | `tests/config-signing.test.mjs` | مفتاحان متوافقان | إبقاء القديم |
| M3.7 | Rate limiting دائم + Origin صارم ✅ 2026-12-21 (موجود) | `server.mjs`, `auth.mjs` | — | حجب شرعي | `tests/auth-rate-limit.test.mjs` | حد مستقر | تخفيف الحد |
| M3.8 | تدقيق `storage.rules` و`firestore.rules` ✅ 2026-12-21 | Rules | M2.1 | وصول واسع | `tests/rules-emulator.test.mjs` (CI) | مبدأ الحد الأدنى | نسخة سابقة |

---

## M4 — التمكين والإنتاج

| # | المهمة | الاعتماديات | القبول |
|---|---|---|---|
| M4.1 | Emulator tests للـ Rules/Callable ✅ 2026-12-21 (CI) | M2/M3 | CI أخضر |
| M4.2 | E2E على Windows Build | M1–M3 | Smoke + Backup + Restore |
| M4.3 | Staging Rollout لمطعم واحد | M4.2 | 7 أيام بلا P1 |
| M4.4 | Runbooks + On-call + مراقبة ✅ 2026-12-21 | `docs/RUNBOOKS.md` | M4.3 | Docs مكتملة |
| M4.5 | إيقاف Legacy `/api/commit` للكتابة | M4.3 | كل العملاء محدثون |
| M4.6 | Documentation Sign-off ✅ (نطاق محلي) 2026-12-21 | `docs/M4_SIGNOFF.md` | M4.4 | `docs/` مكتملة |

---

## 1. ترتيب مقترح للـ PRs

1. `docs:` هذه الحزمة (10 مستندات) — **الحالي**.
2. `fix(backup):` ربط الواجهة بـ API + checksum.
3. `feat(api):` v1 aliases + pagination.
4. `feat(sales):` Server-side sale.
5. `feat(inventory):` movements/balances.
6. `feat(accounting):` journal/VAT.
7. `feat(publishing):` menu versions + agent.
8. `feat(orders):` intake + inbox + ack.
9. `feat(licensing):` installation + refresh.
10. `feat(backup-cloud):` encryption + upload.
11. `chore:` rules/emulator + monitoring.

كل PR: ≤500 سطر تغيير منطقي إن أمكن، مع اختبار، وتحديث `TEST_REPORT.md`.

---

## 2. معايير Gate بين المراحل

| Gate | الشرط |
|---|---|
| M0→M1 | 193 اختبار أخضر + Restore يعمل + لا كسر واجهة |
| M1→M2 | كل كتابة تشغيلية عبر v1 + Migration معكوسة مختبرة |
| M2→M3 | نشر/طلب/ترخيص E2E + لا تسريب Public |
| M3→M4 | Backup/Restore مشفّر + Rules مختبرة |
| M4 | Staging مستقر + موافقة المالك |

---

## 3. ما لا يدخل الخطة

- إعادة كتابة الواجهة.
- Microservices.
- الاعتماد على Cloud للتشغيل.
- حذف `/api/commit` قبل تحديث كل الأجهزة.
- تشغيل AI/توصيات قبل استقرار الأساس.

---

## 4. تقدير تقريبي (لا التزام)

| المرحلة | الحجم النسبي |
|---|---|
| M0 | صغير |
| M1 | كبير (الأكبر) |
| M2 | كبير |
| M3 | متوسط |
| M4 | متوسط تشغيلي |

التقدير الزمني يجب أن يقدمه المالك/الفريق وفق الموارد؛ لا أرقام مُفبركة.

---

# V3 — خارطة التنفيذ الفعلية (2026-12-21)

> هذا القسم هو الحالة المعتمدة. الأقسام أعلاه أرشيف تخطيط سابق.

## الحالة

| المرحلة | الحالة | المنجز | المتبقي |
|---|---|---|---|
| P0 تدقيق | ✅ | حدود، ملكية، انحرافات | — |
| P1 ملكية وإزالة | ✅ | حذف 4 دوال سحابية؛ `410` للـcommit؛ كتالوج v1 | مدير سحابي read-only للمنيو |
| P2 نشر | ✅ | snapshot/version/hash/HMAC/history/rollback؛ إزالة fallback | — |
| P3 تسليم | ✅ | worker + ACK + توقيع Order | backfill قديم |
| P4 ترخيص | 🟡 | agent + register/refresh/revoke + grace | واجهة منصة للأجهزة |
| P5 نسخ | ✅ | AES + retention + cloud download/restore | — |
| P6 صادر | ✅ | outbox_jobs + retry + 4 handlers | — |
| P7 ويندوز/LAN | 🟡 | LAN TLS + devices + Inno script | اختبار Windows فعلي |
| P8 توثيق | ✅ | 19 مستنداً + تقرير + قبول | — |

## الترتيب المنفذ

1. **P0** جرد المستودع وتحديد الانحرافات.
2. **P1** كتالوج Local + إزالة مسارات التشغيل السحابية + تعطيل commit.
3. **P2** نشر Snapshot + إصدارات + rollback + منيو عام منشور فقط.
4. **P3** عامل تسليم + ACK بعد SQLite + توقيعات.
5. **P4** وكيل ترخيص + تسجيل/تجديد/إلغاء + منع كتابة.
6. **P5** تنزيل/استعادة سحابية + safety.
7. **P6** صادر متين + handlers + استئناف.
8. **P7** سكربت مثبّت + LAN.
9. **P8** 19 docs + final report.

## القرارات

- لا إعادة كتابة: أُعيد استخدام DB/Auth/Domain/Config.
- لا Firebase deploy/Billing.
- لا حذف بيانات أو ترحيل تخريبي.
- `/api/commit` يبقى كوداً للاختبارات فقط، ومرفوض إنتاجاً.
- كل MFA/Secrets خارج المستودع.

## بوابة الإنتاج

- [ ] Windows build + installer test.
- [ ] staging + restore drill.
- [ ] Rules emulator في CI.
- [ ] موافقة مالك.
- [ ] Backup + rollback plan.
