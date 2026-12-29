# الدفعة 2 — سلف الموظفين ومركز الرسوم الموحّد

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **الحالة:** منفّذ آلياً (محرك + خدمة + واجهة + تقارير). **التحقق السلوكي اليدوي على بيئة حقيقية لم يُجرَّب بعد.**

## 1. ما كان موجوداً قبل الدفعة
- الموظفون مجرد `members` (اسم/بريد/دور/فروع/نشاط) بلا ملف مالي.
- زر «سلفة موظف» في لوحة التحكم كان يفتح **نموذج مصروف** ويُرحّل السلفة إلى حساب `5xxx`، أي مصروفاً تشغيلياً فور الصرف. هذا كان خطأ محاسبياً وتم استبداله.
- لا محرك رواتب؛ لذلك أي «خصم راتب» وهمي ممنوع.
- الخدمة والتوصيل مبعثران في `priceCart`/إعدادات الفروع والمناطق، بلا تعريف رسوم موحّد ولا لقطة على الفاتورة.

## 2. سلف الموظفين

### النموذج
`sale` لا يتغير. تُخزّن السلف في `state.employeeAdvances` (مستند مستقل لكل سلفة) وبها:
`id, number (ADV-YYYY-NNNNNN), employeeId, employeeName, amount (minor), date, dueDate (اختياري), reason, notes, branchId, status, paymentAccount, paidAt, journalId, settlements[], history[], createdBy, approvedBy, updatedAt`.

كل تسوية داخل `settlements[]`: `id, number (STL-YYYY-NNNNNN), amount, method, methodLabel, account, date, notes, by, approvedBy, status (posted|pending), journalId, token`.

### دورة الحياة
`draft → approved → paid → partially_settled → settled`، و`cancelled` من `draft/approved` فقط.
- الصرف ممنوع قبل الاعتماد.
- الإلغاء بعد الصرف مرفوض؛ الطريق هو تسوية/تصحيح موثق.
- لا تعديل بعد الصرف؛ التعديل متاح للمسودة/المعتمدة فقط ويُسجَّل في `history`.
- لا حذف لأي حركة مالية.

### القيود (باستخدام COA نفسه)
| الحركة | مدين | دائن | المرجع |
|---|---|---|---|
| صرف سلفة | `1120` سلف وعُهد الموظفين | `1000/1010/1020` حسب وسيلة الصرف | `employee_advance` |
| تسوية نقد/بنك/محفظة | `1000/1010/1020` | `1120` | `employee_advance_settlement` |
| تسوية إدارية معتمدة | `5800` مصروفات متنوعة (أو حساب المصروف المختار) | `1120` | `employee_advance_settlement` |
| خصم راتب | **لا قيد** | — | تسوية `pending` فقط |

`1120` أُضيف إلى `DEFAULT_COA` وإلى `ACCOUNTS.EMPLOYEE_ADVANCES`. لا يُستخدم `1150` (سلف الموردين) للسلف كي لا تختلط الذمم. للمستأجرين القدامى يُضاف `1120` في الذاكرة عبر `mergeChartOfAccounts` عند تحميل الحالة.

### الحالات المالية
- `employeeAdvanceSummary`: الإجمالي المصروف، المسدد، المعلق، المتبقي، المتأخر، عدد السلف المفتوحة.
- `employeeStatement`: سطور مدينة/دائنة برصيد جارٍ، مع إظهار طلبات الرواتب المعلقة بلا تأثير على الرصيد.
- كشف الطباعة مستقل ولا يُعد إقراراً باستلام.

### الواجهة
- صفحة جديدة `#/staff` (مجموعة «المال») — الموظفون/السلف/التسويات.
- مبالغ إجمالية، فلترة بالحالة والموظف، والفترة من شريط الفترات.
- أزرار كل سلفة تُظهر فقط التحولات المنطقية: اعتماد، صرف، تسوية، تعديل (قبل الصرف)، إلغاء.
- نافذة الملف المالي فيها كشف حساب، سجل التسويات، وطباعة.
- زر «سلفة موظف» في لوحة التحكم ينقل إلى `#/staff` ويفتح نموذج سلفة حقيقياً، لم يعد يفتح مصروفاً.

### الصلاحيات
`staff.advances.view/create/approve/pay/settle/cancel/report` مسجلة في `js/platform/roles.js` ومحمية في `ACTION_PERMISSIONS` وعلى السيرفر. الكاشير يرى ويصرف فقط؛ المدير/المحاسب اعتماد وتسوية وتقارير حسب الدور.

### API
- `POST /api/v1/staff/advances` (create)
- `POST /api/v1/staff/advances/:id/edit`
- `POST /api/v1/staff/advances/:id/approve`
- `POST /api/v1/staff/advances/:id/pay`
- `POST /api/v1/staff/advances/:id/settle`
- `POST /api/v1/staff/advances/:id/cancel`

كلها تتطلب `idempotencyKey` (8–120 حرفاً)، وتستخدم `diffState` و`db.applyCommit`، وتتحقق من الصلاحية على السيرفر، وتكتب `db.audit` + سجل التدقيق، وتعيد `duplicate:true` عند الإعادة.

## 3. مركز الرسوم والتكاليف

### النموذج
`state.fees` تعريف مستقل: `id, code (فريد), name, description, kind (collected|cost), method (fixed|percent|per_item|per_unit), value, active, startDate, endDate, account, offsetAccount, branches[], channels[], minSubtotal, maxSubtotal, minAmount, maxAmount, order, waivable, autoApply, taxable, history[]`.

- **collected**: يضاف إلى الفاتورة ويُرحّل إلى حساب إيراد (افتراضي `4040` رسوم خدمة وإضافات محصلة). لا يُخلط مع إيراد المبيعات.
- **cost**: يتحملها المطعم؛ لا يُضاف إلى الفاتورة، ويُرحّل مديناً على حساب المصروف ودائناً على الحساب المقابل.
- النسبة تُحسب من صافي البضاعة بعد الخصومات؛ `per_item` لكل سطر و`per_unit` لكل كمية.
- الشروط: صلاحية زمنية، فرع، قناة، حد أدنى/أعلى للفاتورة وللرسم، ترتيب تطبيق.
- `autoApply=false` لا يُطبق إلا باختيار صريح من POS («رسوم يدوية»).
- `waivable=true` يمكن إعفاؤه من POS («إعفاء رسوم»).

### منع الازدواج
- كود الرسم فريد، والمحرك يتجاهل التكرار.
- الخدمة والتوصيل المدمجان يُلقطان في `sale.fees` كـ`builtin` للتقارير، ولا يُرحّلان مرة ثانية في القيد (القيود القائمة تتولاهما).
- إذا كان رسم الخدمة المدمج > 0 فلا يُطبق تعريف إضافي بكود `SERVICE`، وكذلك `DELIVERY` عند وجود رسم توصيل.
- كل فاتورة تحتفظ **بلقطة** الرسوم (`sale.fees`, `sale.costFees`, `sale.waivedFees`)، فلا تغيّر تعديلات الإعدادات فاتورة قديمة.

### القيود
- رسم محصل: مدين نقد/بنك/محفظة (مع بقية الفاتورة)، دائن حساب الإيراد `4040` أو حساب الرسم.
- ضريبة الرسم: تدخل `taxTotal` و`VAT_OUTPUT`، و`fee.taxAmount` يُلقط للتقارير.
- تكلفة: مدين حساب المصروف، دائن `2000` أو الحساب المقابل. لا تزيد إجمالي الفاتورة.
- الأسعار/الخصومات/الاسترداد تمر عبر `priceCart` و`journalForSale` و`refundSaleCompletely` نفسها.

### الواجهة والتقارير
- صفحة `#/fees` (مجموعة «المال»): تعريفات، إضافة/تعديل/إيقاف، قوالب جاهزة (بدون SERVICE/DELIVERY)، نطاق الفروع والقنوات، حسابات، إعفاء/يدوي/ضريبي/صلاحية.
- تقرير من لقطات الفواتير فقط: محصل، تكاليف، صافي الأثر، مسترد/ملغى، حسب النوع/الكود/الفرع/القناة/الفترة، مع قائمة الإعفاءات وتصدير CSV.
- عرض الرسوم المحصلة في POS والإيصال، ولا تُعرض التكاليف للعميل.

## 4. الملفات
- `js/ops/domain/employee-advances.js` (جديد): المحرك.
- `js/ops/domain/fees.js` (جديد): التعريف والاحتساب والتقرير.
- `js/ops/domain/operations.js`: `fees`/`employeeAdvances` في `createEmptyState` و`cloneState`، عدادات السلف/التسويات، تمرير الرسوم من `priceDraft`.
- `js/ops/domain/sales.js`: `priceCart` (رسوم ولقطة، ضريبة بلا ازدواج)، `buildSale` (حفظ اللقطة).
- `js/ops/domain/ledger.js`: `journalForSale` (إيراد الرسوم وتكلفة الرسوم، تجاهل builtin).
- `js/ops/domain/coa.js`: `1120`, `4040`, `EMPLOYEE_ADVANCES`, `FEE_REVENUE`.
- `js/ops/ui/views/staff.js`, `js/ops/ui/views/fees.js` (جديدتان).
- `js/ops/ui/views/pos.js`, `receipt.js`, `dashboard.js` (عرض ورسوم/إعفاء/سلفة).
- `js/ops/ui/actions.js`, `app.js`.
- `js/platform/roles.js`, `access-map.js`.
- `js/ops/connect/service-store.js`, `js/ops/data/cloud-store.js`.
- `platform-service/server.mjs` (6 مسارات سلف + عدادات).
- `tests/advances-fees.test.mjs` (5), `tests/advances-api.test.mjs` (2)، وتحديث `tests/views.test.mjs` و`self-check`.

## 5. تغييرات البيانات
إضافية فقط: مفاتيح `fees` و`employeeAdvances`، وعدّادا `advance/settlement`، وحقل `sale.fees/costFees/waivedFees/feeTotal/costFeeTotal`، وحسابا `1120/4040`. لا حذف ولا تعديل تاريخي. الاستيراد/التصدير (`import-schema`) لم يتغير عمداً: هذه سجلات مالية لا تدخل عقد الاستيراد.

## 6. حدود معروفة
- **لا محرك رواتب**: خصم الراتب يُسجَّل `pending` بلا قيد، ويحجز الجزء المتبقي كي لا يُخصم مرتين. أي تسوية نقدية فعلية تُلغي الطلب المعلّق تلقائياً وتُسجّله في التاريخ. لا خصم وهمي.
- لا تعديل لسلفة مصروفة/مسددة؛ قيد تصحيح موثق فقط (غير مبني كشاشة مستقلة).
- لا عكس مخصص لإيراد الرسوم في قيد الاسترداد: `refundSaleCompletely` يعكس الإيراد عبر `4900`، وتقرير الرسوم يخصم المسترد/الملغى من اللقطات. لا ازدواج في الإيراد، لكن تحليل حساب `4040` يبقى إجمالياً قبل المردودات.
- «نوع الخدمة» (صالة/سفري/توصيل) يُمثّل بالقناة؛ لا بعد إضافي منفصل.
- `fees`/`employeeAdvances` خارج ملف التصدير/الاستيراد؛ النسخ الاحتياطي هو SQLite الكامل.
- لم يُجرَّب أي سيناريو يدوياً على واجهة/قاعدة إنتاج.

## 7. التحقق
- `node --test tests/advances-fees.test.mjs`: 5/5.
- `node --test tests/advances-api.test.mjs`: 2/2.
- `node --test tests/views.test.mjs`: 32/32 (تشمل الشاشتين الجديدتين).
- `npm run check`: 14/14، و15 واجهة تُرسم.
- `npm test`: 445 اختباراً — 436 ناجحاً، 9 متخطاة، 0 فشل.
- `npm run smoke`: 23/23 (تشمل مساري `staff` و`fees`).
- `npm run pwa:build`: 71 أصلاً، إصدار `eba678a9ce65`، و`tests/pwa` 10/10.
