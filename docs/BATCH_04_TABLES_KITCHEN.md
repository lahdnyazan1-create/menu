# الدفعة 4 — الصالة والطاولات والحجوزات وشاشة المطبخ

> **التاريخ:** 2026-12-21 · **الفرع:** `arena/99270195-menu`
> **النطاق:** Phase 2 (الطاولات والحجوزات والنادل) + الجزء الأول من Phase 3 (تذاكر المطبخ/KDS).
> **ليست** دفعة «مكتملة تجارياً»: توجد حدود صريحة في §7.

## 1. ما أُضيف

| المكوّن | الحالة | الملفات |
|---|---|---|
| مناطق صالة لكل فرع (اسم/لون/ترتيب/تفعيل) | ✅ منطق + UI + API | `js/ops/domain/tables.js`, `js/ops/ui/views/tables.js` |
| طاولات (سعة/شكل/إحداثيات/حالة/تفعيل) | ✅ | نفس الملفات |
| خريطة صالة بصرية لكل منطقة | ✅ | `tables.js` + `ops/styles.css` |
| فتح طاولة وجلسة طلب | ✅ | `openTableSession` |
| إضافة/تعديل أصناف الجلسة من الكتالوج | ✅ | `addTableItem`, `updateTableItem` |
| إرسال الأصناف غير المرسلة إلى المطبخ حسب المحطة | ✅ | `sendTableToKitchen`, `stationForProduct` |
| تذاكر مطبخ بانتقالات صارمة | ✅ | `updateKitchenTicket` |
| شاشة نادل | ✅ | `js/ops/ui/views/waiter.js` |
| شاشة مطبخ KDS | ✅ | `js/ops/ui/views/kitchen.js` |
| نقل طاولة | ✅ | `transferTableSession` |
| دمج جلستين | ✅ | `mergeTableSessions` |
| تقسيم أصناف غير مرسلة إلى طاولة أخرى | ✅ | `splitTableSession` |
| طلب الفاتورة وتسوية عبر `commitSale` | ✅ | `requestTableBill`, `settleTableSession` |
| حجوزات مع منع تعارض زمني | ✅ | `createReservation`, `reservationConflict` |
| تأكيد/جلوس/إلغاء/لم يحضر/إكمال الحجز | ✅ | `transitionReservation` |
| ربط الطاولة بفاتورة البيع | ✅ | `sale.tableId`, `sale.tableSessionId`, `sale.guestCount` |
| ربط تسوية الطاولة بالوردية المفتوحة | ✅ | `settleTableSession` |
| تنبيهات طاولات مفتوحة وتذاكر متأخرة | ✅ | `js/ops/domain/alerts.js` |
| محطة مطبخ لكل صنف | ✅ | `station` في الصنف + نموذج المنيو |

## 2. نموذج البيانات (مخازن SQLite/doc-store)

لا تغيير في مخطط SQLite: المخازن مستندية عبر `ops_log`، لذا تعملقواعد البيانات القائمة دون إعادة إنشاء.

| المخزن | الحقول الأساسية |
|---|---|
| `diningZones` | `id, branchId, name, color, order, active` |
| `diningTables` | `id, branchId, zoneId, number, name, capacity, shape, x, y, w, h, status, active` |
| `tableSessions` | `id, number, branchId, tableId, tableNumber, status, guestCount, waiter, lines[], kitchenTicketIds[], saleId, reservationId, history[]` |
| `reservations` | `id, number, branchId, tableId, customerName, phone, date, time, durationMinutes, partySize, status, sessionId, history[]` |
| `kitchenTickets` | `id, number, branchId, station, sessionId, tableId, status, items[], createdAt, startedAt, readyAt, servedAt, history[]` |

**حالات الطاولة المشتقة:** `available / occupied / billing / reserved / dirty / blocked`.
الحالة لا تُخزّن كزر مستقل فقط؛ `floorSnapshot` يشتقها من الجلسات والحجوزات القريبة، ثم من `status` المخزّن (`dirty/blocked`).

**انتقالات التذكرة:** `new → preparing → ready → served`، مع `cancelled` من `new/preparing` فقط.
**انتقالات الحجز:** `pending → confirmed → seated → completed`، مع `cancelled/no_show` حسب الحالة.

## 3. واجهات API الخادمية

| Method | Route | الصلاحية |
|---|---|---|
| GET | `/api/v1/tables?branchId=` | `tables.view` |
| GET | `/api/v1/kitchen?branchId=&station=` | `kitchen.view` |
| POST | `/api/v1/tables/actions` | حسب الإجراء أدناه |

إجراءات `POST /api/v1/tables/actions`:

```
zone.save | zone.toggle | zone.delete                 → tables.manage
table.save | table.delete                             → tables.manage
table.clean                                           → tables.operate
session.open | add-item | update-item | send | bill
session.transfer | merge | split | cancel              → tables.operate
session.settle                                        → tables.operate + sales.create
reservation.create | reservation.status               → reservations.manage
ticket.status                                         → kitchen.update
```

- كل طلب كتابة يتطلب `idempotencyKey` 8–120 حرفاً.
- إعادة الطلب نفسه تعيد النتيجة الأصلية (بما فيها `session.id` / `sale.number`) من سطر `_commit`.
- نفس المفتاح مع جسم مختلف = `409 IDEMPOTENCY_CONFLICT`.
- البيع الناتج عن `session.settle` يمر عبر `commitSale` و`diffState` و`db.applyCommit` الذرّي، ويُنشئ قيداً ومخزوناً حقيقياً.
- `commitSale` يرفض بيع POS مباشر على طاولة لها جلسة مفتوحة ما لم يحمل `tableSessionId`؛ لا فاتورتان لطاولة واحدة.
- فحص الصلاحيات على السيرفر قبل التنفيذ؛ لا يكفي إخفاء الزر.

## 4. الواجهة

- `/ops/#/tables`: خريطة الصالة، حجوزات اليوم/القادمة، إعداد المناطق والطاولات.
- `/ops/#/waiter`: طاولة مختارة، أصناف، إرسال للمطبخ، طلب الفاتورة، تسوية، نقل/دمج/تقسيم.
- `/ops/#/kitchen`: 3 أعمدة (جديدة/تحضير/جاهز)، فلترة محطة، أزمنة انتظار وتأخير، تحديث تلقائي كل ١٠ ثوانٍ، وإلغاء تذكرة.
- نقطة البيع: اختيار طاولة من كيان حقيقي بدل نص حر عند وجود طاولات للفرع، ويُحفظ `tableId` على الفاتورة.
- المنيو: حقل «محطة المطبخ» لكل صنف (تلقائي حسب التصنيف إن تُرك فارغاً).

## 5. الصلاحيات والأدوار

صلاحيات جديدة:

```
tables.view, tables.manage, tables.operate,
reservations.view, reservations.manage,
kitchen.view, kitchen.update
```

| الدور | الصالة | الحجوزات | المطبخ |
|---|---|---|---|
| owner/manager | كل شيء | كل شيء | كل شيء |
| cashier | عرض + تشغيل + تسوية | عرض + إدارة | عرض |
| waiter (جديد) | عرض + تشغيل | عرض + إدارة | عرض |
| kitchen (جديد) | — | — | عرض + تحديث |

## 6. الاختبارات

- `tests/tables.test.mjs`: 18 اختباراً (فتح/ازدواج، تسعير، تذاكر، انتقالات، إلغاء تذكرة جاهزة، تسوية/قيد، حجز/تعارض، نقل/دمج/تقسيم، تنظيف، إعداد، منع بيع POS مزدوج على طاولة مفتوحة).
- `tests/tables-api.test.mjs`: 3 اختبارات عبر خدمة محلية حقيقية (SQLite + auth + idempotency + settle → فاتورة + صلاحيات النادل).
- `tests/views.test.mjs`: الشاشات الثلاث ضمن فحص الرسم.
- `tests/browser-smoke.mjs`: المسارات الثلاثة + الميزات.
- `npm run check`: يشمل 19 شاشة.

## 7. حدود صريحة (لا تُعلن مكتملة)

1. **KDS ليست Realtime**: لا SSE/push؛ التحديث تلقائي بالاستطلاع كل ١٠ ثوانٍ + يدوي بعد كل إجراء. لا تُدّعى اللحظية.
2. **لا طباعة تذاكر مطبخ** ولا طابعات شبكية لكل محطة.
3. **KDS تعرض تذاكر النادل فقط**. فواتير POS المباشرة لا تُنشئ تذاكر مطبخ بعد؛ الربط موحّد لاحقاً في Phase 1/3.
4. **الطلب من QR الطاولة غير مبني**؛ `tableOrdering` ميزة اشتراك لكنها لا تعني وجود صفحة طلب عام للطاولة.
5. **الحجز يدوي فقط**؛ لا صفحة حجز عامة/واتساب/تأكيد آلي.
6. **تقسيم الفاتورة** ينقل أصنافاً غير مرسلة إلى جلسة/طاولة أخرى؛ لا تقسيم مبلغ/دفع جزئي متعدد على نفس الطاولة بعد.
7. **الدمج** يدمج أسطر الجلسة كاملة؛ لا يدمج دفعات أو فواتير صادرة.
8. **الوضع الخدمي**: عمليات الصالة تُنفَّذ على السيرفر عبر LAN؛ لا طابور offline خاص بها. في حال انقطاع الخدمة لا تُحفظ العملية محلياً (البيع نفسه له مسار v1 المستقل).
9. **لا تأكيد سعة إلزامي** عند وجود حجز بعيد؛ الجلوس يتطلب حجزاً ضمن نافذته الزمنية فقط عند تمرير `reservationId`.
10. **لا صلاحية مخصصة** لـ«إغلاق تذكرة متأخرة»؛ صلاحية `kitchen.update` تكفي حالياً.

## 8. التوافق والترحيل

- لا Migration جديدة: المخازن الجديدة تُنشأ عند أول كتابة.
- المستأجرون القدامى يبدؤون بلا مناطق/طاولات؛ شاشة الإعداد تعرض حالة فارغة.
- `stateFromDocs` يقرأ المخازن الجديدة مباشرة؛ النسخ الاحتياطي والاستعادة يشملانها تلقائياً.
- التصدير/الاستيراد يشمل `diningZones` و`diningTables` فقط؛ الجلسات/الحجوزات/التذاكر عمليات تشغيلية لا تُستورد.

## 9. الخطوة التالية المقترحة

1. توحيد إنشاء تذاكر المطبخ من **كل** مصادر البيع (POS/توصيل/أونلاين) عبر `commitSale` أو خدمة `orders`.
2. KDS SSE/push حقيقي + إعادة طباعة التذكرة + طابعة لكل محطة.
3. طلب QR للطاولة وربطه بجلسة الطاولة نفسها.
4. دفع جزئي/تقسيم فاتورة الطاولة مع إغلاق جزئي محاسبي.
