# مخطط Lamsa العلائقي — Schema Documentation

> **الإصدار:** 6 (`SCHEMA_VERSION = 6`) · **الترحيل:** `007-relational-core`
> **الكود المرجعي:** `platform-service/relational-schema.mjs`
> **آخر تحقق:** 2026-12-21 — 552 اختباراً، 0 فشل.

## 1. المبدأ

كل كيان تشغيلي (فاتورة، سطر فاتورة، قيد، حركة مخزون، سلفة، كشف رواتب،
طاولة، تذكرة مطبخ، مطابقة بنكية…) يُخزَّن في **جدول SQLite حقيقي بأعمدة
صريحة**. لا تُستخدم نصوص JSON كوسيلة تخزين تشغيلية. يبقى `docs` **View
توافقياً للقراءة فقط** يعيد بناء شكل الوثائق القديم للواجهة والمزامنة
ووكيل النشر، دون أن يكون مصدر الحقيقة.

## 2. اصطلاحات كل جدول جذر

| العمود | النوع | المعنى |
|---|---|---|
| `doc_id` | `TEXT PRIMARY KEY` | معرّف الوثيقة (بديل `id`) |
| أعمدة المجال | `INTEGER/TEXT/REAL/ANY` | حقول الكيان بأسمائها snake_case |
| `record_deleted` | `INTEGER` | حذف ناعم (0/1) |
| `record_version` | `INTEGER` | نسخة المزامنة |
| `record_seq` | `INTEGER` | تسلسل التغيير |
| `record_updated_at` | `TEXT` | وقت آخر كتابة ISO |
| `record_extra` | `TEXT NULL` | شبكة أمان لحقول غير مُنمذجة بعد (سياسة أدناه) |
| `record_nulls` | `TEXT NULL` | قائمة مسارات القيم `null` الصريحة |

المبالغ المالية كلها **أعداد صحيحة بالقروش** (أغورة) كما في التطبيق،
وليست نصوصاً. القيم المنطقية تُخزَّن `INTEGER 0/1` ويعيد الـView تحويلها
إلى `true/false`.

## 3. الجداول

- **39 متجراً جذرياً** (store) → 39 جدولاً جذرياً.
- **28 جدولاً تابعاً** للصفوف المتداخلة والخرائط والقوائم.
- **67 جدول مجال** + `app_state` + جداول التدقيق `migration_ledger`،
  `migration_runs`، و`legacy_docs_v5` (فارغ في التثبيت الجديد).
- قاعدة مستأجر كاملة: **82 جدولاً + View واحد `docs` + 135 فهرساً**
  (بحسب `sqlite_master` بعد الترحيلات 001–007).

### خريطة المتجر → الجدول

| المتجر | الجدول الجذري | أعمدة صريحة | الجداول التابعة |
|---|---|---|---|
| `branches` | `branches` | 10 | — |
| `members` | `members` | 11 | `member_branches` |
| `categories` | `categories` | 4 | — |
| `products` | `products` | 20 | `product_prices`، `product_extras` |
| `items` | `items` | 15 | — |
| `levels` | `inventory_levels` | 5 | — |
| `stockMoves` | `stock_moves` | 13 | — |
| `suppliers` | `suppliers` | 10 | — |
| `purchaseOrders` | `purchase_orders` | 14 | `purchase_order_lines` |
| `fees` | `fees` | 21 | `fee_branches`، `fee_channels` |
| `employeeAdvances` | `employee_advances` | 18 | `advance_settlements` |
| `payrollRuns` | `payroll_runs` | 11 | `payroll_lines`، `payroll_deductions` |
| `financialAccounts` | `financial_accounts` | 15 | — |
| `financialTransfers` | `financial_transfers` | 27 | — |
| `reconciliations` | `reconciliations` | 12 | `reconciliation_rows`، `reconciliation_internals`، `reconciliation_import_errors` |
| `financialPeriods` | `financial_periods` | 12 | — |
| `costCenters` | `cost_centers` | 7 | — |
| `costAllocations` | `cost_allocations` | 7 | `cost_allocation_targets` |
| `recipes` | `recipes` | 11 | `recipe_lines` |
| `accounts` | `accounts` | 6 | — |
| `journals` | `journals` | 8 | `journal_lines` |
| `sales` | `sales` | 41 | `sale_lines`، `sale_payments`، `sale_fees`، `sale_discount_breakdown`، `sale_line_modifiers` |
| `payments` | `payments` | 13 | — |
| `refunds` | `refunds` | 12 | — |
| `customers` | `customers` | 14 | `customer_coupon_uses` |
| `coupons` | `coupons` | 14 | — |
| `drivers` | `drivers` | 15 | `driver_zones` |
| `deliveries` | `deliveries` | 20 | — |
| `sessions` | `sessions` | 15 + 14 totals | `session_payment_methods` |
| `diningZones` | `dining_zones` | 7 | — |
| `diningTables` | `dining_tables` | 14 | — |
| `tableSessions` | `table_sessions` | 17 | `table_session_lines`، `table_session_kitchen_tickets`، `table_session_line_modifiers` |
| `reservations` | `reservations` | 15 | — |
| `kitchenTickets` | `kitchen_tickets` | 30 | `kitchen_ticket_items`، `kitchen_ticket_item_modifiers` |
| `kitchenPrinters` | `kitchen_printers` | 11 | — |
| `zones` | `delivery_zones` | 10 | — |
| `expenses` | `expenses` | 9 | — |
| `domains` | `domains` | 7 | — |
| `auditLog` | `operational_audit` | 6 | — |

### جداول تابعة إضافية

- `sale_line_modifiers` — إضافات سطر البيع (متداخلة).
- `table_session_line_modifiers` — إضافات سطر الطاولة.
- `kitchen_ticket_item_modifiers` — إضافات صنف تذكرة المطبخ.
- `payroll_deductions` — خصومات السلف داخل كشف الرواتب.
- `session_payment_methods` — `totals.byMethod`.
- `sale_discount_breakdown` — تفصيل الخصم.
- `customer_coupon_uses` — عدّاد استخدام الكوبون لكل عميل.
- `fee_branches` / `fee_channels` — نطاق تعريف الرسم.
- `cost_allocation_targets` — أهداف توزيع مراكز التكلفة.
- `reconciliation_rows` / `reconciliation_internals` /
  `reconciliation_import_errors` — المطابقة البنكية.

## 4. كيف يُبنى `docs` (View)

`createDocsView(db)` يبني:

```sql
CREATE VIEW docs AS
  SELECT store, doc_id AS id, data, version, seq, deleted, updated_at FROM sales
  UNION ALL … كل الجداول …
  UNION ALL
  SELECT store, doc_id AS id, data, … FROM app_state;
```

داخل كل فرع:

1. `json_object(...)` يبني الحقول الصريحة.
2. `json_remove` يحذف القيم `NULL` كي لا تُفقد الأسماء.
3. `json_patch` يدمج `record_extra`.
4. `json_set($.__nulls, record_nulls)` يعيد القيم `null` الصريحة.
5. المصفوفات التابعة تُبنى بـ`json_group_array` مرتّبة بـ`pos`.
6. الخرائط تُبنى بـ`json_group_object(map_key, value)`.
7. المصفوفات المتداخلة تُبنى بعلاقة `(parent_id, parent_pos)` مع
   `json_group_array` وربط `ON DELETE CASCADE`.
8. `totals` في جلسات الصندوق تُبنى من 14 عموداً صريحاً + `totals_by_method`
   + `totals_extra` للحقول الإضافية.

`docs` غير قابل للكتابة: أي `INSERT/UPDATE` مباشر يفشل، والكتابة تمرّ
حصرياً عبر `writeDoc`.

## 5. الفهارس

لا يُنشأ فهرس لكل حقل. `INDEXED_FIELDS` قائمة مسموحة صريحة تغطي مسارات:

- البيع: `sales(branch_id, created_at, customer_id, status)` و`sale_lines(product_id)`.
- المخزون: `stock_moves(item_id, at, branch_id, ref_id)` و`inventory_levels(item_id)`.
- المحاسبة: `journals(date, branch_id)` و`journal_lines(account)`.
- الصالة: `table_sessions`، `kitchen_tickets`، `reservations`، `dining_tables`.
- المالية: `financial_accounts`، `financial_transfers`، `reconciliations`.
- رواتب/سلف/مصروفات/توصيل/عملاء/فروع.

كل جدول تابع له `PRIMARY KEY(parent_id, pos)` وفهرس أب، والجداول المتداخلة
لها مفتاح `(parent_id, parent_pos, pos)` ومفتاح أجنبي متسلسل الحذف.
الهدف: boot سريع وحجم قاعدة صغير؛ القائمة تُراجع يدوياً عند إضافة تقرير
ثقيل جديد.

## 6. سياسة `record_extra` (الشبكة الوحيدة المتبقية)

`record_extra` ليس مخزناً موازياً. المسموح فيه فقط:

1. **علامات مجموعات فارغة** مثل `{"branchIds":[]}` أو
   `{"fees":[],"costFees":[],"waivedFees":[]}` كي لا يختفي الحقل من الشكل.
2. **سجلات تدقيق append-only** مثل `reservations.history`،
   `tableSessions.history`، `kitchenTickets.history`،
   `employeeAdvances.history`، `fees.history`، `financialAccounts.history`،
   `financialTransfers.history`، `financialPeriods.history`.
3. **لقطات تقارير غير قابلة للتعديل** مثل `closeReport` و`preflight`،
   و`lastAppend` في تذكرة المطبخ.
4. **حقول إضافية من إصدار أحدث** أثناء ترقية متدرجة — تُحفظ ولا تُفقد.

ما لا يجوز إضافته إلى `record_extra`: مبلغ مالي، كمية، حالة، معرّف كيان،
تاريخ عمل، أو أي حقل تُبنى عليه تقارير/فهارس. هذه تُضاف كعمود صريح أو
جدول تابع.

فحص سريع على قاعدة مشغّلة:

```sql
SELECT 'sales' AS store, doc_id, record_extra FROM sales
 WHERE record_extra IS NOT NULL AND record_extra <> '{}'
UNION ALL
SELECT 'customers', doc_id, record_extra FROM customers
 WHERE record_extra IS NOT NULL AND record_extra <> '{}';
```

على بيانات العرض (`buildDemoState({days:2})`، 841 وثيقة) لم يتبقَّ
غير العلامات الفارغة وتواريخ الحجز التدقيقية، والتحويل الكامل
`readDoc` يعيد **0 فروقات**.

## 7. ملكية الحقول الخاصة

- `settings` و`tenant` فقط يبقيان وثيقة JSON في `app_state`، لأنهما
  إعدادات مرنة (شعار، ألوان، نصوص) وليست بيانات تشغيلية قابلة للاستعلام.
- `ops_log.payload` سجل نقل/idempotency للمزامنة، وليس مصدر قراءة.
- `audit_log.detail` نص تدقيق حر.
- `legacy_docs_v5` أرشيف استرجاع فقط بعد ترقية قاعدة قديمة؛ لا يقرأ منه
  التطبيق إطلاقاً.

## 8. ثوابت يجب ألا تُكسر

- `docs` View وليس جدولاً.
- لا `CREATE INDEX ... ON docs(...)` (يفشل عند كل إعادة فتح).
- `legacy_docs_v5` لا يُحذف تلقائياً بعد ترقية ناجحة (أرشيف رجوع).
- كل مصفوفة كائنات جديدة تحتاج `child(..., { nested })` وإلا ستُحفظ في
  `record_extra` وتُفقد من الـView.
- كل خريطة جديدة تحتاج `kind:'map'` للحفاظ على `{}` الفارغ.
- `null` الصريح يحتاج `record_nulls`؛ لا يُعاد بإضافته في SQL الـView.

---

## 9. تقوية 2026-12-21

- **`set` استبدال كامل**: `writeDoc` ينادي `purgeChildRows` بعد تحديث الأب وقبل إعادة الإدراج.
  يشمل كل `children`, `children[*].nested`, و`flatten.maps`. لا صفوف يتيمة بعد `items: []` أو `fees: []`.
- **FK**: `ON DELETE RESTRICT` لكل `parent_id`، وليس CASCADE. الحذف الناعم فقط عبر `record_deleted`.
  `foreign_keys=ON` على كل اتصال كتابة.
- **تدقيق الشبكة**: `EXTRA_ALLOWLIST` = `history, closeReport, preflight, lastAppend, variances,
  internalIds, matchedInternalIds, importErrors`. أي مفتاح آخر غير فارغ يُبلَّغ عنه
  عبر `relationalExtraAudit(db)`.
- **جداول جديدة**: `supplier_prepayments`, `customer_tags`.
- **أعمدة جديدة**: `members.salary_monthly`, `members.salary_allowances`,
  `customers.email/address/birthday/credit_limit/credit_balance/payment_terms_days`,
  `suppliers.balance/opening_balance/prepaid_balance`.
- **قراءة مباشرة**: `readDoc` يبني المستند من جدول المتجر (لا UNION على `docs`)،
  و`applyCommit` يقرأ النسخة الحالية بنفس الطريقة.
- **`null` الصريح**: يبقى في `record_nulls` ويظهر كـ`$.__nulls` في الـView؛
  `hydrateNulls` يعيده، و`exportViewToDocs` يصدّر JSON نظيفاً بلا العلامة.
