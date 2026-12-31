# Lamsa — مخطط قاعدة البيانات والترحيل (Database Schema)

> **حالة المستند:** تدقيق فقط — لا migrations منفذة ولا تعديل على المخطط.
> **المصدر الفعلي:** `platform-service/db.mjs` (`SCHEMA_VERSION = 5`) وفحص
> `sqlite_master` على قاعدة جديدة. **Firestore:** من الشيفرة والقواعد.

---

## 1. الواقع الحالي — SQLite المحلية

### 1.1 ملف القاعدة

- المسار: `<dataDir>/<tenant>/tenant.db`.
- عزل بنيوي: ملف مستقل لكل مطعم.
- WAL: `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`.
- معاملات الكتابة: `BEGIN IMMEDIATE` حول دفعة `applyCommit`.
- `SCHEMA_VERSION = 5`، مع ترقيات عمودية بسيطة (`session_epoch`, `key_epoch`, `branch_ids`).

### 1.2 الجداول الفعلية

| الجدول | الحقول | القيود/الفهارس | الغرض |
|---|---|---|---|
| `meta` | `key TEXT PK`, `value TEXT NOT NULL` | — | إصدار المخطط، سر الخدمة، seq، تاريخ الإنشاء، آخر نسخة |
| `docs` | `store`, `id`, `data TEXT`, `version`, `seq`, `deleted`, `updated_at` | PK(`store`,`id`), `idx_docs_seq(seq)` | **كل** بيانات التشغيل كوثائق JSON |
| `ops_log` | `key PK`, `type`, `store`, `id`, `payload`, `base_version`, `append_only`, `created_at`, `applied_at`, `result`, `pushed`, `pushed_at` | `idx_ops_pending(pushed, applied_at)` | idempotency + outbox + سجل العمليات |
| `users` | `id PK`, `email UNIQUE`, `name`, `role`, `permissions JSON`, `branch_ids JSON NULL`, `password_hash`, `salt`, `active`, `created_at`, `updated_at`, `session_epoch` | UNIQUE(email) | مستخدمون وصلاحيات محلية + نطاق فروع |
| `audit_log` | `id AUTOINCREMENT PK`, `at`, `actor`, `action`, `detail`, `meta` | `idx_audit_at(at DESC)` | تدقيق |
| `devices` | `id PK`, `name`, `key_hash UNIQUE`, `key_hint`, `key_epoch`, `status`, `app_version`, `platform`, `last_seen_at`, `last_ip`, `created_at`, `revoked_at`, `revoked_by`, `revoked_reason` | `idx_devices_status(status)` | أجهزة ومفاتيح قابلة للإلغاء |

### 1.3 مخازن `docs.store` المستخدمة فعلياً

`branches, members, products, categories, items, levels, stockMoves, suppliers,
purchaseOrders, recipes, accounts, journals, sales, payments, refunds,
customers, coupons, drivers, deliveries, sessions, domains`، إضافة إلى
`tenant:ops` و`settings:ops` و`auditLog` (الأخير يُقرأ منفصلاً في بعض
المسارات).

كل مخزن هو **JSON blob** بلا أعمدة أعمال، بلا Foreign Keys بين المنتج
والوصفة والمخزون، وبلا قيود مالية على مستوى SQLite. الحماية الوحيدة هي
`append-only` لمخازن محددة في الشيفرة.

---

## 2. الواقع الحالي — Firestore

| المسار | الاستخدام | ملاحظة |
|---|---|---|
| `tenants/{slug}` | بطاقة المطعم/الترخيص/الميزات/التخزين | **قراءة عامة** إذا كان نشطاً؛ تحتوي حقولاً داخلية |
| `tenants/{slug}/settings/ops` | إعدادات | قراءة عضو |
| `tenants/{slug}/categories`, `products` | منيو التشغيل | يقرأها المنيو العام مباشرة؛ كتابة مباشرة من Manager |
| `tenants/{slug}/orders` | طلبات المنيو | كتابة مباشرة من المتصفح |
| `tenants/{slug}/members` | عضوية | سيرفر فقط |
| `tenants/{slug}/{branches,suppliers,recipes,drivers,zones,domains,coupons}` | تشغيل | كتابة مباشرة من بعض الواجهات |
| `tenants/{slug}/{inventoryItems,stockLevels,stockMoves,purchaseOrders,accounts,journals,sales,payments,refunds,deliveries,sessions,auditLog}` | تشغيل | قراءة فقط من المتصفح؛ الكتابة عبر Functions |
| `tenants/{slug}/syncKeys`, `meta/sync` | مزامنة | سيرفر فقط |
| `platformTenants`, `platformPlans`, `platformAudit`, `platformConfig` | منصة | سيرفر/مسؤول المنصة |
| `users/{uid}` | بطاقة مستخدم | قراءة محدودة |
| `config/bootstrap`, `config/health` | تهيئة/صحة | قراءة محدودة |
| `tenants/{slug}/branding/{draft|published}` | هوية/قالب | نشر التصميم، ليس كتالوج منيو |

**لا يوجد** في Firestore:
`menu_versions`, `published_menu_state`, `online_order_inbox`,
`online_order_items`, `online_order_events`, `online_order_acknowledgements`.

---

## 3. الفجوة مقابل المخطط المستهدف

| المجموعة المطلوبة | الموجود | الحالة |
|---|---|---|
| Identity: tenants/branches/users/roles/permissions/devices/installations/settings | users/devices في SQLite؛ branches/members في docs؛ لا roles/permissions/installations كجداول | **جزئي** |
| Menu: categories/products/variants/modifiers/media/menu_versions/published_state | categories/products JSON فقط؛ Variants/Modifiers غير كيانات؛ لا Versions/Published | **ناقص جوهرياً** |
| Sales: sales/sale_items/invoices/payments/cash_sessions/movements/refunds/discounts | sales/payments JSON، sessions JSON؛ لا sale_items ولا invoice مستقل | **جزئي** |
| Inventory: items/units/movements/balances/warehouses/transfers | items/levels/stockMoves JSON؛ لا units/warehouses/stock_balances كجداول | **جزئي** |
| Purchasing: suppliers/POs/items/GRN | suppliers/purchaseOrders JSON | **جزئي** |
| Recipes: recipes/items/versions/cost_history | recipes JSON | **جزئي** |
| Accounting: accounts/journal_entries/lines/fiscal_periods | accounts/journals JSON | **جزئي** |
| Customers/Loyalty | customers/coupons JSON؛ لا loyalty_accounts/transactions/rewards | **جزئي** |
| Online orders | لا شيء محلي | **مفقود** |
| Sync: operations/checkpoints/failures/conflicts/state | ops_log + محرك IndexedDB؛ لا جداول Checkpoints/Failures/Conflicts دائمة على السيرفر | **جزئي** |
| Backup/Audit | audit_log؛ لا backup_history/restore_history | **جزئي** |
| Installation identity | لا شيء | **مفقود** |

المخطط المعياري الكامل مطلوب، لكن **لا يُنشأ دفعة واحدة**؛ يجب أن يمر بترحيل
تدريجي محافظ يحافظ على الشيفرة الحالية.

---

## 4. المخطط المستهدف (مرجع التصميم، غير منفذ)

> المفاتيح `TEXT` (UUID/ULID) أو `INTEGER` حسب الجدول، كل التواريخ UTC ISO.
> كل جدول تشغيلي يحمل `tenant_id` و`branch_id` عند الانطباق، و`created_at`,
> `updated_at`, `deleted_at` (Soft Delete عند الحاجة)، و`version` للتفاؤل.

### 4.1 الهوية والإعدادات

- `tenants(id PK, slug UNIQUE, name, status, timezone, currency, created_at, updated_at)`
- `branches(id PK, tenant_id FK, code, name, warehouse_id, active, UNIQUE(tenant_id, code))`
- `users(id PK, tenant_id FK, email, password_hash, salt, role_id FK, active, session_epoch, UNIQUE(tenant_id,email))`
- `roles(id PK, tenant_id FK, name, permissions_json, is_system, UNIQUE(tenant_id,name))`
- `permissions(code PK, description)` — كتالوج ثابت.
- `devices(id PK, tenant_id FK, installation_id FK, name, key_hash UNIQUE, status, key_epoch, last_seen_at, revoked_at)`
- `installations(id PK, tenant_id FK, public_key, app_version, os, created_at, last_seen_at, UNIQUE(tenant_id, id))`
- `settings(tenant_id PK, key PK, value_json, updated_at)` — أو أعمدة صريحة حسب المفتاح.

### 4.2 المنيو

- `menu_categories(id PK, tenant_id, name, sort_order, active, created_at)`
- `products(id PK, tenant_id, category_id FK, sku, name, description, price_minor, tax_class, active, sort_order)`
- `product_variants(id PK, product_id FK, name, price_delta_minor, sku, active)`
- `modifiers(id PK, tenant_id, name, min_select, max_select, required)`
- `modifier_options(id PK, modifier_id FK, name, price_delta_minor, active)`
- `product_modifiers(product_id FK, modifier_id FK, PK(product_id,modifier_id))`
- `product_media(id PK, product_id FK, url, alt, sort_order, checksum)`
- `menu_versions(id PK, tenant_id, version_no, content_hash UNIQUE, catalog_json, created_by, created_at, published_at)`
- `published_menu_state(tenant_id PK, version_id FK, published_at, published_by)`
- فهارس: `(tenant_id, category_id, sort_order)`, `(tenant_id, active)`.

### 4.3 البيع والخزينة

- `sales(id PK, tenant_id, branch_id, session_id FK, number, channel, status, subtotal_minor, discount_minor, tax_minor, total_minor, paid_minor, currency, customer_id, created_at, voided_at)`
- `sale_items(id PK, sale_id FK, product_id, variant_id, name_snapshot, qty, unit_price_minor, tax_minor, discount_minor, total_minor)`
- `invoices(id PK, sale_id FK UNIQUE, number, issued_at, pdf_url, checksum)`
- `payments(id PK, sale_id FK, method, amount_minor, gateway_ref, status, created_at)`
- `cash_sessions(id PK, tenant_id, branch_id, opened_by, opening_float_minor, opened_at, closed_at, counted_minor, expected_minor, variance_minor)`
- `cash_movements(id PK, session_id FK, type, amount_minor, reason, created_at)`
- `refunds(id PK, sale_id FK, amount_minor, reason, approved_by, created_at)`
- `discounts(id PK, sale_id FK, type, value, reason, approved_by)`
- قيود: `UNIQUE(tenant_id, number)`, `CHECK(total_minor >= 0)`, فهارس تاريخ/فرع/عميل.

### 4.4 المخزون والمشتريات

- `inventory_items(id PK, tenant_id, sku, name, unit_id FK, cost_method, reorder_point, active)`
- `inventory_units(id PK, tenant_id, name, factor, base_unit_id)`
- `warehouses(id PK, tenant_id, branch_id FK, name, active)`
- `stock_balances(item_id FK, warehouse_id FK, qty, avg_cost_minor, PK(item_id,warehouse_id))`
- `inventory_movements(id PK, item_id, warehouse_id, type, qty, unit_cost_minor, ref_type, ref_id, created_at)`
- `stock_transfers(id PK, from_warehouse FK, to_warehouse FK, status, created_at)`
- `suppliers(id PK, tenant_id, name, phone, terms, active)`
- `purchase_orders(id PK, tenant_id, supplier_id FK, branch_id, number UNIQUE, status, ordered_at)`
- `purchase_items(po_id FK, item_id FK, qty, unit_cost_minor, PK(po_id,item_id))`
- `goods_receipts(id PK, po_id FK, received_at, received_by, invoice_no)`
- قيود: كميات غير سالبة، فهارس `(item_id, created_at)`, `(tenant_id,status)`.

### 4.5 الوصفات والتكاليف

- `recipes(id PK, tenant_id, product_id FK, name, yield_qty, version, active)`
- `recipe_items(recipe_id FK, item_id FK, qty, waste_pct, PK(recipe_id,item_id))`
- `recipe_versions(id PK, recipe_id FK, version_no, cost_minor, snapshot_json, created_at)`
- `product_cost_history(id PK, product_id FK, cost_minor, computed_at, source)`
- قيود: `UNIQUE(product_id, version)`, فهارس زمنية.

### 4.6 المحاسبة

- `accounts(id PK, tenant_id, code, name, type, parent_id FK, active, UNIQUE(tenant_id,code))`
- `journal_entries(id PK, tenant_id, number, date, memo, status, source_type, source_id, created_at)`
- `journal_lines(id PK, entry_id FK, account_id FK, debit_minor, credit_minor, branch_id, CHECK(debit_minor=0 OR credit_minor=0))`
- `fiscal_periods(id PK, tenant_id, starts_on, ends_on, status, closed_at)`
- **لا تُعدّل القيود المرحّلة**؛ التصحيح بقيد عكسي.

### 4.7 العملاء والولاء

- `customers(id PK, tenant_id, phone, name, email, created_at, UNIQUE(tenant_id,phone))`
- `customer_addresses(id PK, customer_id FK, label, address, lat, lng)`
- `loyalty_accounts(customer_id PK, tenant_id, points_balance, tier, updated_at)`
- `loyalty_transactions(id PK, account_id FK, delta, reason, sale_id, created_at)`
- `rewards(id PK, tenant_id, name, points_cost, active)`

### 4.8 طلبات الأونلاين

- `online_order_inbox(id PK, cloud_order_id UNIQUE, payload_json, status, received_at, acked_at, attempts, last_error)`
- `online_order_items(id PK, inbox_id FK, product_id, name_snapshot, qty, unit_price_minor, total_minor)`
- `online_order_events(id PK, inbox_id FK, type, at, meta_json)`
- `online_order_acknowledgements(cloud_order_id PK, local_order_id, acked_at, response_json)`
- فهارس: `status, received_at`, `cloud_order_id UNIQUE` — تمنع التكرار.

### 4.9 المزامنة والنسخ والتدقيق

- `sync_operations(id PK, direction, channel, operation_key UNIQUE, payload_json, status, attempts, next_retry_at, created_at, completed_at)`
- `sync_checkpoints(channel PK, cursor, updated_at)`
- `sync_failures(id PK, operation_key, error_code, error_text, at)`
- `sync_conflicts(id PK, operation_key, server_version, local_version, resolution, created_at)`
- `sync_state(channel PK, status, last_success_at, last_error)`
- `backup_history(id PK, type, path/object_key, size, checksum, encrypted, created_at, verified_at)`
- `restore_history(id PK, backup_id FK, restored_by, restored_at, result)`
- `audit_logs(id PK, tenant_id, actor, action, entity, entity_id, detail, meta_json, at)` مع فهرس `(tenant_id, at DESC)`.

---

## 5. استراتيجية الترحيل (مقترحة للاعتماد)

### المرحلة M0 — تجميد وتحقق

1. إيقاف الكتابة مؤقتاً أو وضع Read-only.
2. `PRAGMA integrity_check` + `PRAGMA foreign_key_check`.
3. نسخة SQLite كاملة (`VACUUM INTO` أو backup API) + checksum + تخزين خارجي.
4. تسجيل `schema_version` وعدد المستندات/المبالغ المرجعية.

### المرحلة M1 — إضافة الجداول بالتوازي

- إنشاء الجداول الجديدة فقط (Additive) مع `schema_migrations`.
- لا حذف `docs` ولا تغيير قراءات الإنتاج.
- Dual-write اختياري خلف Feature Flag، مع مقارنة Shadow (عدد/مجموع/عينة).

### المرحلة M2 — Backfill والتحقق

- سكربت idempotent يحوّل كل Store إلى صفوف.
- التحقق: عدد السجلات، مجاميع المبيعات/الضريبة، توازن القيود، علاقات
  المنتج/الوصفة/المخزون.
- أي فرق = إيقاف وRollback، لا تجاهل.

### المرحلة M3 — التبديل لكل وحدة

- الترتيب: Menu → Inventory → Sales → Accounting → Purchasing → Loyalty
  → Delivery → Backup.
- قراءة من الجداول الجديدة، وكتابة مزدوجة مؤقتة حتى اجتياز فترة مراقبة.
- `/api/commit` القديم يبقى للتوافق مع أجهزة قديمة، لكن يوجَّه لمحرك Domain
  الجديد أو يُرفض تدريجياً.

### المرحلة M4 — إزالة `docs` التشغيلية

- فقط بعد اعتماد المالك ونجاح اختبارات القبول والنسخ/الاستعادة.
- الاحتفاظ بأرشيف `docs` للقراءة لمدة محددة، لا حذف فوري.

### Rollback

- ملف القاعدة الأصلي محفوظ؛ الرجوع = إيقاف الخدمة، استبدال الملف بالنسخة
  الموقعة، وإعادة تشغيل الإصدار السابق.
- `schema_migrations` يمنع تشغيل migration أحدث على نسخة أقدم.
- Feature Flags تفصل القراءة/الكتابة الجديدة.

---

## 6. مخاطر الترحيل

| الخطر | التخفيف |
|---|---|
| فقدان بيانات JSON غير متوقعة | Backfill مع تقرير فروقات + عدم حذف المصدر |
| ازدواج الكتابة وانحراف | Shadow compare ومراقبة، ثم إيقاف Dual-write |
| سجلات مالية غير متوازنة | منع الترحيل إذا فشل توازن القيود؛ مراجعة يدوية |
| IDs مختلفة بين docs والجداول | جدول `id_map` مؤقت أو الحفاظ على ID الأصلي |
| توقف المطعم أثناء الترحيل | نافذة صيانة، Read-only، Plan B |
| أداء SQLite على أجهزة ضعيفة | فهارس مناسبة، Batches، WAL checkpoint، قياس قبل/بعد |

---

## 7. قبول المخطط

- كل علاقة مالية لها Foreign Key أو تحقق برمجي مكافئ.
- كل جدول تشغيلي له فهرس استعلام أساسي.
- كل قيد فريد يمنع التكرار (رقم فاتورة، `cloud_order_id`, مفتاح جهاز).
- `PRAGMA integrity_check` و`foreign_key_check` ينجحان بعد الترحيل.
- تقرير Backfill يطابق الأعداد والمجاميع قبل/بعد.
- اختبار استعادة على تركيب نظيف ينجح.

## مخازن الصالة (Batch 4)

لا تغيير في مخطط SQLite أو `SCHEMA_VERSION`؛ المخازن مستندية في `docs` عبر `ops_log`.

| store | الاستخدام | العلاقات |
|---|---|---|
| `diningZones` | مناطق الصالة لكل فرع | `branchId → branches.id` |
| `diningTables` | طاولات بإحداثيات وسعة | `zoneId → diningZones.id`, `branchId` |
| `tableSessions` | جلسة طاولة بأسطر وتذاكر وسياق بيع | `tableId`, `branchId`, `saleId → sales.id` |
| `reservations` | حجز زمني وربط بجلسة | `tableId`, `sessionId` |
| `kitchenTickets` | تذاكر محطات المطبخ | `sessionId`, `saleId` |

- لا مفاتيح أجنبية على مستوى SQLite لهذه المخازن؛ التحقق في `js/ops/domain/tables.js` قبل الكتابة.
- الفهارس الحالية لا تشملها؛ الاستعلامات تمر بالحالة الكاملة مثل بقية مخازن Ops.

## تشغيل المطبخ (Batch 5) — أُضيف في `SCHEMA_VERSION = 4` ثم ارتفع إلى 5 مع ترحيل 006

الترحيل `005-kitchen-operations` يضيف جدولين تشغيليين فقط، ولا يحذف/يعيد تسمية
أي عمود قائم. `docs` يبقى مصدر الحالة التشغيلية.

### `event_log`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | متزايد وفريد، يُستخدم `Last-Event-ID` |
| `tenant_id` | TEXT NOT NULL | عزل إضافي فوق عزل ملف SQLite |
| `branch_id` | TEXT NULL | تصفية البث حسب الفرع |
| `type` | TEXT NOT NULL | `kitchen.ticket.*`, `kitchen.station.updated`, `kitchen.printer.*`... |
| `data` | TEXT JSON | حمولة الحدث |
| `actor` | TEXT NULL | المستخدم/العامل |
| `at` | TEXT | ISO |

- فهارس: `(type,id)`, `(branch_id,id)`.
- الاحتفاظ: 7 أيام و/أو 50,000 حدث، يُقلم عند الإقلاع وكل 500 حدث.
- **ليس مصدر الحقيقة**: إعادة البناء تأتي من `docs` عند `reset`.

### `kitchen_print_jobs`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | TEXT PK | `pj_...` |
| `tenant_id` | TEXT | عزل |
| `ticket_id`, `ticket_number` | TEXT | مرجع التذكرة |
| `printer_id`, `printer_type` | TEXT | snapshot وقت الإنشاء |
| `station`, `branch_id` | TEXT | تصفية/عرض |
| `kind` | TEXT | `print|reprint|test` |
| `status` | TEXT CHECK | `queued|printing|printed|failed|cancelled` |
| `attempts`, `max_attempts` | INTEGER | retry |
| `last_error` | TEXT | آخر خطأ |
| `payload` | TEXT | نص التذكرة المجهّز (لا يتغير) |
| `idempotency_key` | TEXT UNIQUE | يمنع تكرار المهمة |
| `created_by`, `created_at`, `updated_at` | TEXT | تدقيق |
| `last_attempt_at`, `printed_at`, `next_attempt_at` | TEXT | retry/backoff |

- فهارس: `(status,next_attempt_at,created_at)`, `(ticket_id,created_at)`, `(printer_id,created_at)`.
- لا تقليم تلقائي: سجل تشغيلي.
- عند إقلاع الخدمة تُعاد مهام `printing` إلى `queued` مع
  `last_error='RECOVERED_AFTER_RESTART'` (عامل واحد فقط).

### مستندات جديدة

| store | الحقول | العلاقة |
|---|---|---|
| `kitchenPrinters` | `id, name, branchId, station, connectionType, host, port, charsPerLine, active, isDefault, timestamps` | `branchId → branches`, `station → settings.kitchenStations` |

`kitchenTickets` توسّع بحقول `tenantId, source, orderId, sourceOrderId, saleId,
tableSessionId, idempotencyKey, dedupeKey, printSeq, lastAppend, createdBy,
updatedBy, cancelledAt, cancelReason, reopenedAt, guestCount` — كلها إضافية
وبدون كسر التذاكر القديمة.

## تقارير الدفعة 6

لا ترحيل خاص بالتقارير؛ `SCHEMA_VERSION` الحالي 5 بسبب ترحيل نطاق الفروع. التقارير تقرأ من:
`sales`, `sessions`, `branches`, `products`, `recipes` عبر `buildOperationsReport`
دون كتابة أي جدول. XLSX/CSV يُبنيان في الذاكرة من نتيجة التقرير.


## نطاق فروع المستخدم (إصلاح تدقيق 5/6) — الترحيل `006`

- `users.branch_ids TEXT NULL` يحمل مصفوفة JSON من معرّفات الفروع.
- `null` = مستخدم قديم؛ يُحسم وقت الطلب من `members.branchIds` بنفس البريد
  ثم سياسة الدور (إداري = الكل، تشغيلي = الفرع الأساسي).
- `[]` = كل الفروع للأدوار الإدارية (`owner/manager/accountant`).
- تعبئة اختيارية عند الترحيل من `members` بنفس البريد.
- تغيير `branch_ids`/الدور/الصلاحيات/التفعيل يزيد `session_epoch` فيُبطل
  الجلسات القائمة. لا يحذف الترحيل أي عمود.
