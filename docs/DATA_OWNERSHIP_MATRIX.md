# مصفوفة ملكية البيانات (Data Ownership Matrix)

> **القاعدة:** لكل بيانات مالك واحد ومصدر معتمد واحد. أي نسخة أخرى هي
> Projection أو أرشيف، وليست مصدراً قابلاً للتحرير.

| # | البيانات | المصدر المعتمد | مكان التخزين | نسخة سحابية | من يكتب | من يقرأ | الحالة |
|---|---|---|---|---|---|---|---|
| 1 | المبيعات والفواتير | Local | SQLite `sales` | لا | `/api/v1/sales` فقط | Local UI / تقارير | ✅ |
| 2 | المدفوعات والاستردادات | Local | SQLite `payments`, `refunds` | لا | Domain API | Local UI | ✅ |
| 3 | المخزون والحركات والجرد | Local | SQLite `items`, `stockMoves` | لا | Domain API | Local UI | ✅ |
| 4 | المشتريات والموردون | Local | SQLite `purchaseOrders` | لا | Domain API | Local UI | ✅ |
| 5 | الوصفات والتكاليف | Local | SQLite `recipes` | لا | Domain API | Local UI | ✅ |
| 6 | المحاسبة والقيود | Local | SQLite `journals`, `accounts` | لا | Domain API | Local UI | ✅ |
| 7 | الضريبة والفترات | Local | SQLite `vat*`, `fiscal*` | لا | Domain API | Local UI | ✅ |
| 8 | الولاء والعملاء | Local | SQLite `customers`, `loyalty*` | لا | Domain API | Local UI | ✅ |
| 9 | الموظفون والصلاحيات | Local | SQLite `users`, `roles` | لا | Local Admin | Local UI | ✅ |
| 10 | إعدادات التشغيل | Local | SQLite `settings` | لا | Local UI | Local UI | ✅ |
| 11 | الفروع والأجهزة | Local | SQLite `branches`, `devices` | سجل جهاز للتسجيل فقط | Local Admin | Local UI | ✅ |
| 12 | الكتالوج التشغيلي (تصنيفات/أصناف) | Local | SQLite `categories`, `products` | لا | `/api/v1/categories|products` | Local UI | ✅ |
| 13 | المنيو العام | Local ثم Cloud | `tenants/{slug}/menu_versions/published` | **Snapshot منشور** | `publishing-agent` فقط | `r/` عام | ✅ |
| 14 | طلبات الأونلاين | Cloud intake ثم Local | Firestore `orders` + SQLite `online_order_inbox` | حالة التسليم فقط | `publicOrder` + Worker | Local UI | ✅ |
| 15 | الترخيص | Cloud/Platform ثم Local | إعداد موقّع Ed25519 + `meta.license_cloud` | حالة/إلغاء | Platform Admin | Local | ✅ |
| 16 | سجل التدقيق | Local | SQLite `audit_log` | لا | Local | Local/منصة | ✅ |
| 17 | النسخ الاحتياطي | Local | `backups/*.db(.enc)` | أرشيف مشفر اختياري | Local | Local | ✅ |
| 18 | المراقبة | Local → Cloud | Heartbeat ملخص | مؤشرات بلا PII | Local | Platform | ✅ |
| 19 | الرصيد والقيود المالية | Local | SQLite `journals` + `fiscal_periods` | لا | Domain API | Local UI | ✅ |
| 20 | ربط الجهاز بالتثبيت | Local | `meta.installation_id` + `devices` | `installationId` فقط | Local | Local/Platform | ✅ |

## قواعد غير قابلة للتفاوض

1. لا تُكتب بيانات تشغيلية من المتصفح إلى Firestore.
2. لا تُقرأ مجموعات Firestore التشغيلية (`categories`, `products`) من المنيو العام.
3. لا تُعدّل السحابة كتالوج التشغيل؛ تستقبل Snapshot منشوراً فقط.
4. `orders` السحابية ليست مصدر البيع؛ المصدر هو إثبات الاستلام المحلي.
5. النسخة الاحتياطية ليست مزامنة، والمزامنة ليست نسخة احتياطية.
6. لا حذف بيانات مستخدم أو ترحيل تخريبي بلا موافقة مالك ونسخة أمان.
7. منصة الإدارة ومدير المطعم السحابيان للقراءة فقط في V3؛ التحرير من Local.

## الاستثناءات الموثقة

- `allowLegacyCommit` خيار **اختبارات تخزين فقط**؛ الإنتاج يرد
  `410 LEGACY_COMMIT_REMOVED` على `/api/commit`.
- `js/ops/data/cloud-store.js` ملف توافق معطّل صراحةً (`CLOUD_STORE_STATUS`)،
  وليس مسار قراءة أو كتابة فعلياً.
- الطلبات السحابية القديمة بلا `deliveryStatus` تحتاج backfill قبل تشغيل
  العامل عليها؛ هذا ترحيل بيانات لا مصدر جديد.
- `r/index.html` يقرأ `menu_versions/published` (وإن وُجد `public/profile`)
  فقط. لا fallback إلى `categories/products` الحية.

## مجموعات المنصة SaaS (R11)

| المجموعة | المالك | القراءة | الكتابة | الاحتفاظ |
|---|---|---|---|---|
| `platformTenants/{id}` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |
| `platformTenants/{id}/branches` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |
| `platformTenants/{id}/members` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |
| `tenants/{id}/members` | المطعم/المنصة | عضو مصرح | Admin SDK | دائم |
| `platformInvoices` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم (لا حذف) |
| `platformTemplates` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |
| `platformAddons` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |
| `platformReleases` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |
| `platformNotifications` | المنصة | مسؤول المنصة فقط | Admin SDK | دائم |

لا تحتوي هذه المجموعات بيانات تشغيل (مبيعات/مخزون)؛ تلك تبقى في SQLite
المحلية ولا تُرفع إلا في نسخة مشفّرة اختيارية.

## الدفعة 4 — بيانات الصالة

| البيانات | مصدر الحقيقة | الكاتب | النسخ/الاستعادة | التصدير |
|---|---|---|---|---|
| مناطق/طاولات | SQLite المحلية | `tables/actions` بعد صلاحية | يشملها نسخ SQLite | نعم (`diningZones`,`diningTables`) |
| جلسات الطاولة | SQLite المحلية | `session.*` | نعم | لا (تشغيلية) |
| الحجوزات | SQLite المحلية | `reservation.*` | نعم | لا (تشغيلية) |
| تذاكر المطبخ | SQLite المحلية | `send` / `ticket.status` | نعم | لا (تشغيلية) |
| فاتورة الطاولة | `sales` + `journals` | `commitSale` عند `session.settle` | نعم | حسب تصدير المبيعات |

- لا كتابة سحابية لهذه المخازن في V3؛ المنيو العام لا يقرؤها.
- `kitchenTickets` تُنشأ فقط من أسطر لم تُرسل، ولا تتكرر بإعادة الإرسال (idempotency).
