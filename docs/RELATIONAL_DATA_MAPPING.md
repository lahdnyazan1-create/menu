# خريطة تحويل البيانات — Data Mapping Documentation

> **الغرض:** بيان كيف يتحول كل حقل من وثيقة JSON القديمة إلى عمود/جدول
> علائقي، وما التحويلات النوعية، وما يبقى خارج التمثيل العلائقي ولماذا.
> **المرجع الكامل للمتاجر:** `RELATIONAL_SCHEMA.md §3`.

## 1. القواعد العامة

| من (JSON) | إلى (SQLite) | القاعدة |
|---|---|---|
| `doc.id` | `doc_id` | المعرّف لا يُكرر داخل الأعمدة |
| `doc.someField` | `some_field` | `camelCase → snake_case` |
| `null` صريح | `NULL` + `record_nulls` | يُعاد بنفس الموضع |
| `true/false` | `1/0` | `BOOLEAN_FIELDS` تحدد الأعمدة |
| مبلغ بالقرش | `INTEGER` | لا تحويل إلى عائم |
| كمية/نسبة | `REAL` | `REAL_FIELDS` |
| مصفوفة كائنات | جدول تابع `(parent_id, pos)` | ترتيب `pos` محفوظ |
| مصفوفة نصوص | جدول تابع بقيمة واحدة | `kind:'values'` |
| كائن خريطة | جدول `(parent_id, map_key, value)` | `kind:'map'` |
| مصفوفة داخل صف تابع | جدول متداخل `(parent_id, parent_pos, pos)` | `nested` |
| كائن مالي ثابت | أعمدة صريحة | مثل `sessions.totals` |
| حقل تدقيق append-only | `record_extra` | مسموح ومقصود |

## 2. البيع (`sales`)

### 2.1 رأس الفاتورة — 41 عموداً

| JSON | العمود | النوع |
|---|---|---|
| `number` | `number` | TEXT |
| `branchId` / `sessionId` | `branch_id` / `session_id` | TEXT |
| `channel` / `table` / `tableId` | `channel` / `table` / `table_id` | TEXT |
| `guestCount` | `guest_count` | INTEGER |
| `customerId` / `customerName` / `customerPhone` | نفسها snake_case | TEXT |
| `subtotal` … `total` | أعمدة مالية | INTEGER (قرش) |
| `discountTotal` / `couponCode` | عمودان | INTEGER / TEXT |
| `taxRate` / `taxMode` / `taxTotal` | أعمدة | INTEGER/TEXT |
| `costTotal` / `feeTotal` / `costFeeTotal` | أعمدة | INTEGER |
| `paid` / `change` / `due` | أعمدة | INTEGER |
| `status` / `cashier` / `notes` | أعمدة | TEXT |
| `createdAt` / `paidAt` / `dueDate` | أعمدة | TEXT ISO |
| `journalId` | `journal_id` | TEXT |
| `discountBreakdown` | `sale_discount_breakdown` | خريطة |
| `items[]` | `sale_lines` | جدول تابع |
| `items[].modifiers[]` | `sale_line_modifiers` | جدول متداخل |
| `payments[]` | `sale_payments` | جدول تابع |
| `fees[]` / `costFees[]` / `waivedFees[]` | `sale_fees` + `bucket` | جدول تابع |

### 2.2 سطر البيع (`sale_lines`)

`productId, name, qty, unitPrice, size, gross, discount, total, cost, note`
تصبح أعمدة. `modifiers` يُفصَل إلى `sale_line_modifiers` بالحقول
`name, price, qty, group, id`. القيد `CHECK(qty > 0)`.

### 2.3 المدفوعات (`sale_payments`)

`method, amount, tendered, change, reference, ref, status, at` أعمدة،
والقيد `CHECK(amount > 0)`. الحقل `ref` أُضيف لأن بعض المدفوعات تستخدمه
بدل `reference`.

### 2.4 الرسوم (`sale_fees`)

الجدول يشترك فيه `fees` و`costFees` و`waivedFees` عبر عمود `bucket`.
الحقول: `code, name, amount, type, account, id, kind, method, value,
taxable, builtin, taxAmount`. هذا يغطي **شكل تعريف الرسم** وشكل لقطة
الفاتورة معاً.

## 3. المحاسبة

### 3.1 القيود (`journals` / `journal_lines`)

- رأس القيد: `date, memo, refType, refId, branchId, createdBy, status,
  createdAt` → أعمدة.
- السطور: `account, debit, credit, memo, branchId, costCenterId` →
  `journal_lines`.
- قيود سلامة:
  - `debit >= 0 && credit >= 0`.
  - لا يجتمع مدين ودائن في سطر واحد.
- المبالغ أعداد صحيحة بالقروش.

### 3.2 الحسابات المالية (`financial_accounts`)

`code, name, kind, glAccount, currency, system, branchId, active,
openingBalance, provider, accountRef, notes, createdBy, createdAt,
updatedAt`. `history` تدقيق يبقى في `record_extra`.

### 3.3 التحويلات (`financial_transfers`)

`number, kind, fromAccountId, toAccountId, fromAccountName,
toAccountName, amount, fee, total, currency, date, branchId, reference,
reason, status, createdBy, approvedBy, cancelledBy, createdAt, updatedAt,
postedAt, notes, journalId, pendingJournalId, reversalJournalId, token,
fingerprint`. `history` تدقيق.

### 3.4 المطابقة البنكية (`reconciliations`)

- الرأس: `accountId, accountName, from, to, openingBalance, status,
  notes, createdBy, createdAt, updatedAt, closedAt, closedBy`.
- `rows[]` → `reconciliation_rows`: `id, date, description, amount,
  direction, balance, ref, externalId, status, matchType, matchReason,
  matchedBy, matchedAt, difference, varianceId`.
- `internals[]` → `reconciliation_internals`: `id, journalId, date,
  description, amount, direction, ref, refType, status, matchedAt,
  matchedExternalId`.
- `importErrors[]` → `reconciliation_import_errors`.
- `rows[].internalIds[]` و`variances[]` و`closeReport` تبقى لقطات JSON
  (ارتباطات/تقرير إقفال) في `record_extra`، مع بقاء الصفوف والحركات
  كجداول مستقلة.

### 3.5 الفترات ومراكز التكلفة

- `financial_periods`: `from, to, status, closedAt, closedBy, reason,
  exceptionReason, exceptionApprovedBy, reopenedAt, reopenedBy,
  reopenReason, notes`. `preflight` و`history` لقطتا تدقيق.
- `cost_centers`: `code, name, parentId, branchId, active, notes,
  createdAt`.
- `cost_allocations`: `sourceCenterId, method, from, to, notes, createdAt,
  createdBy` + `targets[]` → `cost_allocation_targets`
  (`costCenterId, value, weight`).

## 4. المخزون والمشتريات

| JSON | الجدول/الأعمدة |
|---|---|
| `items` | `items`: `name, unit, unitCost, category, parLevel, reorderPoint, shelfLifeDays, storage, supplierId, sku, active, packSize, notes, createdAt, updatedAt` |
| `levels` | `inventory_levels`: `branchId, itemId, qty, avgCost, updatedAt` |
| `stockMoves` | `stock_moves`: `itemId, branchId, type, qty, unitCost, value, refType, refId, note, by, at, balanceAfter, createdAt` |
| `purchaseOrders` | `purchase_orders` + `purchase_order_lines` |
| `recipes` | `recipes` + `recipe_lines` |
| `suppliers` | `suppliers` |

`stock_moves` هو سجل الحركة الدائم؛ لا يُشتق الرصيد من JSON. القيد
`CHECK(qty > 0)` على أسطر الشراء.

## 5. الصالة والمطبخ

### 5.1 جلسة الطاولة (`table_sessions`)

`tableId, branchId, tableNumber, status, openedAt, closedAt, guests,
guestCount, waiter, customerName, subtotal, total, saleId, reservationId,
cancelReason, createdAt, updatedAt` أعمدة.
- `lines[]` → `table_session_lines`: `lineId, productId, name, qty,
  unitPrice, size, sentQty, note, status`.
- `lines[].modifiers[]` → `table_session_line_modifiers`.
- `kitchenTicketIds[]` → `table_session_kitchen_tickets`.
- `history` تدقيق.

### 5.2 تذكرة المطبخ (`kitchen_tickets`)

- الرأس: `number, tenantId, branchId, source, orderId, sourceOrderId,
  saleId, tableSessionId, tableId, tableNumber, tableName, waiter,
  customerName, guestCount, station, status, notes, dedupeKey, printSeq,
  idempotencyKey, createdBy, updatedBy, createdAt, startedAt, readyAt,
  servedAt, cancelledAt, cancelReason, reopenedAt, updatedAt`.
- `items[]` → `kitchen_ticket_items` (`lineId, productId, name, qty, note,
  station, status, cancelled, change`).
- `items[].modifiers[]` → `kitchen_ticket_item_modifiers`.
- `history` و`lastAppend` لقطات تدقيق.

## 6. الرواتب والسلف

| JSON | العلائقي |
|---|---|
| `payrollRuns` | `payroll_runs` |
| `payrollRuns.rows[]` | `payroll_lines` (`memberId, memberName, role, salary, allowances, gross, advanceDeduction, advanceOutstanding, net`) |
| `rows[].deductions[]` | `payroll_deductions` (`advanceId, advanceNumber, amount`) |
| `payrollRuns.totals` | `payroll_totals` خريطة |
| `employeeAdvances` | `employee_advances` |
| `employeeAdvances.settlements[]` | `advance_settlements` |
| `employeeAdvances.history` | `record_extra` (تدقيق) |

## 7. جلسات الصندوق (`sessions`)

`totals` لم يبقَ كائناً JSON. أصبح **14 عموداً صريحاً**:

| JSON totals | العمود |
|---|---|
| `count` | `totals_count` |
| `gross` | `totals_gross` |
| `refunds` | `totals_refunds` |
| `cashRefunds` | `totals_cash_refunds` |
| `netSales` | `totals_net_sales` |
| `cashSales` | `totals_cash_sales` |
| `driverCash` | `totals_driver_cash` |
| `changeGiven` | `totals_change_given` |
| `expectedCash` | `totals_expected_cash` |
| `avgTicket` | `totals_avg_ticket` |
| `cashIn` / `cashOut` / `net` | أعمدة |
| `stored` | `totals_stored` (0/1) |
| `byMethod` | `session_payment_methods` خريطة |

أي حقل إضافي في `totals` يذهب إلى `totals_extra` (لقطة مرنة).

## 8. العملاء والولاء

`customers` أعمدة: `name, phone, points, totalSpend, visits, ordersCount,
totalSaved, tier, createdAt, lastVisitAt, lastEarnAt,
lastBirthdayRewardYear, source, notes`.
`couponUses` خريطة → `customer_coupon_uses` (`map_key = code`,
`value = uses`). القيمة عدد صحيح، لا نص.

## 9. التوصيل والمناطق

`drivers.zoneIds[]` → `driver_zones`؛ `zones` → `delivery_zones`؛
`deliveries` أعمدة كاملة تشمل `cod, commission, zoneId, assignedAt,
deliveredAt`. `cod` منطقي 0/1.

## 10. الإعدادات والهوية

`settings` و`tenant` يبقيان في `app_state.data` كوثيقة JSON. هذا استثناء
مقصود: إعدادات مرنة (ألوان/شعار/قوالب/قنوات) لا تُستعلم في تقارير مالية،
وتغييرها لا يمسّ الجداول التشغيلية.

## 11. القيم `null` الصريحة

الوثيقة القديمة قد تحتوي `"email": null`. لا يمكن تمييزها عن غياب العمود
بعد التخزين، لذلك:

1. الكتابة تحفظ أسماء الحقول ذات القيمة `null` في `record_nulls`.
2. الـView يضيف `$.__nulls` إلى JSON.
3. `hydrateNulls` في `db.mjs` يعيدها عند كل قراءة.
4. `readDoc` يعيد الشكل الأصلي بما فيه `null`.

هذا يشمل الحقول المعروفة والحقول الموجودة في `record_extra`.

## 12. ما لم يُحوَّل بعد (بوعي)

| العنصر | السبب | المخزن |
|---|---|---|
| `settings` / `tenant` | إعدادات مرنة | `app_state.data` JSON |
| `history[]` في الحجوزات/الطاولات/المطبخ/السلف/الرسوم/الحسابات/الفترات | سجل تدقيق append-only | `record_extra` |
| `closeReport` / `preflight` / `lastAppend` | لقطة تقرير غير قابلة للتعديل | `record_extra` |
| `rows[].internalIds[]` في المطابقة | ارتباط متعدد صغير | `record_extra` للصف |
| `ops_log.payload` | سجل نقل/idempotency | عمود `payload` |
| `legacy_docs_v5` | أرشيف رجوع | جدول مستقل |

لا يوجد مبلغ مالي أو كمية أو حالة أو معرّف كيان أو تاريخ عمل في
`record_extra` على بيانات العرض. أي إضافة جديدة تُراجع مقابل
`RELATIONAL_SCHEMA.md §6`.

---

## تحديث 2026-12-21 — إغلاق تغطية `record_extra`

### عملاء
| الحقل | العمود/الجدول |
|---|---|
| `email`, `address`, `birthday` | `customers.email/address/birthday` |
| `creditLimit`, `creditBalance`, `paymentTermsDays` | أعمدة INTEGER |
| `tags[]` | `customer_tags(parent_id, pos, value)` |
| `couponUses{}` | `customer_coupon_uses(parent_id, map_key, value)` |

### موردون
| الحقل | العمود/الجدول |
|---|---|
| `balance`, `openingBalance`, `prepaidBalance` | أعمدة INTEGER |
| `prepaidLedger[]` | `supplier_prepayments` مع كل حقول القيد (token, fingerprint, type, amount, balance, journalId, at, date, memo, by) |

### موظفون
| الحقل | العمود |
|---|---|
| `salaryMonthly`, `salaryAllowances` | `members.salary_monthly`, `members.salary_allowances` |

### تدقيق بدل الصمت
`relationalExtraAudit(db)` يعيد `{clean, findings}`. المسموح فقط:
`history, closeReport, preflight, lastAppend, variances, internalIds,
matchedInternalIds, importErrors` أو علامات فارغة (`[]`, `{}`).
أي مفتاح آخر يُعدّ حاجة نمذجة جديدة، لا يُحذف تلقائياً.
