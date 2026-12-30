# الدفعة 1 — العملاء/الذمم والموردون/المستحقات

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **الحالة:** منفّذ ومغطى باختبارات آلية. **التحقق السلوكي اليدوي على بيئة حقيقية لم يُجرَّب بعد.**

## 1. ما كان موجوداً قبل الدفعة
- تحصيل آجل لفاتورة واحدة عبر `collectReceivable`، وقيد نقد/بنك/محفظة مقابل `1100`.
- كشف حساب عميل وأعمار ذمم من `customerStatement`، لكن التقادم يعتمد على عمر الفاتورة لا تاريخ استحقاق.
- `supplierBalance` و`supplierPayments` وكشف مورد بسيط، بلا أعمار مستحقات ولا دفعات مقدمة.
- لا حقول `creditLimit` أو `paymentTermsDays` أو `dueDate` على العميل/الفاتورة.

## 2. ما بُني

### العملاء والذمم
| البند | التنفيذ |
|---|---|
| حد ائتمان | `customer.creditLimit` (minor، 0 = غير محدود)، يُفحص داخل `commitSale` قبل أي كتابة. الرفض برسالة تعرض المتاح والمطلوب. |
| شروط الدفع | `customer.paymentTermsDays` (0–365، افتراضي 30)، تُنسخ إلى الفاتورة. |
| تاريخ الاستحقاق | `sale.dueDate` يُحسب من تاريخ البيع + المهلة، ويُحفظ على الفاتورة الآجلة. |
| التقادم | `customerStatement` يعيد `overdueDays` و`isOverdue` و`totals.overdue/current`، والأعمار تُبنى على تاريخ الاستحقاق مع fallback للبيانات القديمة. |
| توزيع دفعة | من كشف العميل: اختيار عدة فواتير وتخصيص مبلغ لكل منها. كل تخصيص يمر عبر `collectReceivable` نفسه (قيد مستقل + مرجع دفعة موحد) لضمان العمل في الوضع المحلي والخادمي. |
| دفعات مقدمة/رصيد دائن | `recordCustomerAdvance`: مدين نقد/بنك/محفظة، دائن `2300` (التزام)، وزيادة `customer.creditBalance` وسجل `creditLedger`. |
| خصم رصيد دائن | `applyCustomerCredit`: مدين `2300`، دائن `1100`، تخفيض متبقي الفاتورة، بلا حركة نقدية. |

### الموردون والمستحقات
| البند | التنفيذ |
|---|---|
| شروط السداد | `supplier.paymentTermsDays` (0–365، افتراضي 30) مع حقل في نموذج المورد. |
| استحقاق الاستلام | كل استلام يسجل `dueDate` مشتقاً من شروط المورد. |
| أعمار المستحقات | `supplierDueRows`: صفوف من الاستلامات + الرصيد الافتتاحي، وتخصيص السدادات FIFO، وأعمار `d0_30…d90_plus` ومتأخر/جاري. |
| كشف المورد | يعرض المتأخر والمستحقات حسب الاستلام وتاريخ الاستحقاق، مع ملاحظة سياسة FIFO. |
| دفعة مقدمة | `recordSupplierPrepayment`: مدين `1150` (سلف ومقدمات)، دائن نقد/بنك/محفظة، بلا تخفيض ذمة. |
| خصم دفعة مقدمة | `applySupplierPrepayment`: مدين `2000`، دائن `1150`، مع تحديث الرصيد المخزّن؛ تظهر كسداد FIFO في الأعمار. |
| مقارنة أسعار الموردين | `itemSupplierPrices`: آخر/أقل/أعلى تكلفة لكل مورد من الاستلامات، تُعرض في حركات المادة. |

## 3. الملفات والدوال
- `js/ops/domain/sales.js`: `buildSale` (حقول `dueDate/paymentTermsDays`)، `customerStatement` (تقادم بالاستحقاق، `creditApplied`).
- `js/ops/domain/operations.js`: `customerCreditSummary`، `supplierDueRows`، `itemSupplierPrices`، `recordCustomerAdvance`، `applyCustomerCredit`، `recordSupplierPrepayment`، `applySupplierPrepayment`، فحص الحد وتاريخ الاستحقاق في `commitSale`، `dueDate` في استلام الشراء.
- `js/ops/domain/alerts.js` و`js/ops/ui/views/dashboard.js`: التنبيهات والمؤشرات تستخدم تاريخ الاستحقاق.
- `js/ops/ui/views/loyalty.js`: حقول الائتمان في ملف العميل، كشف محسّن، توزيع دفعة، دفعة مقدمة، خصم رصيد.
- `js/ops/ui/views/inventory.js`: شروط السداد، أعمار المستحقات، دفعات المورد المقدمة، مقارنة الأسعار.
- `js/ops/ui/actions.js` و`js/ops/connect/service-store.js`: إجراءات ومسارات الخدمة الجديدة.
- `platform-service/domain/profile.mjs`: تطبيع `creditLimit/paymentTermsDays` للعميل.
- `platform-service/server.mjs`: مسارات `customers/:id/advance`, `customers/:id/credit-apply`, `suppliers/:id/prepay`, `suppliers/:id/prepay-apply` مع idempotency و`diffState` وتدقيق.
- `js/ops/domain/coa.js`: رمز `SUPPLIER_ADVANCES = '1150'`.
- `tests/credit-terms.test.mjs`: 4 اختبارات محرك.
- `tests/credit-api.test.mjs`: اختباران لمسارات الخدمة (عميل ومورد) وidempotency.

## 4. تغييرات البيانات
- **إضافية فقط:** `customers.creditLimit`, `customers.paymentTermsDays`, `customers.creditBalance`, `customers.creditLedger`, `suppliers.paymentTermsDays`, `suppliers.prepaidBalance`, `suppliers.prepaidLedger`, `sales.dueDate`, `sales.paymentTermsDays`, `purchaseOrders.receipts[].dueDate/paymentTermsDays`.
- لا هجرة تدميرية، ولا تعديل على فواتير/قيود تاريخية. العملاء والموردون القدامى يعملون بقيم افتراضية (حد 0، مهلة 30).

## 5. القيود المعروفة
- توزيع الدفعة على عدة فواتير ينتج **قيد تحصيل لكل فاتورة** بمرجع دفعة موحد، وليس قيداً واحداً لكل الدفعة. المبالغ والنقد والذمم صحيحة، لكن عدد القيود أكبر.
- تطبيق دفعة المورد المقدمة يتم على إجمالي المستحق (FIFO في العرض)، لا بربط صريح باستلام معيّن.
- لا يكسر الحد الائتماني تلقائياً عند تغيير بيانات عميل قديم؛ الفحص عند البيع التالي.
- لم يُجرَّب أي من السيناريوهات يدوياً على واجهة حقيقية أو قاعدة إنتاج.

## 6. التحقق
- `node --test tests/credit-terms.test.mjs`: 4/4.
- `node --test tests/credit-api.test.mjs`: 2/2.
- `npm test`: 434 اختباراً — 425 ناجحاً، 9 متخطاة، 0 فشل.
- `npm run check`: 14/14.
- `npm run smoke`: 21/21.
