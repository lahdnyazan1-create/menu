# ترحيل JSON → SQLite العلائقي — Migration Documentation

> **الترحيل:** `007-relational-core` · **من:** `schema_version = 5` (docs JSON)
> **إلى:** `schema_version = 6` (جداول علائقية + View توافقي)
> **الكود:** `platform-service/migrations/007-relational-core.mjs`،
> `platform-service/relational-schema.mjs`

## 1. نطاق الترحيل

الترحيل ينقل **كل وثائق `docs` القديمة** إلى 39 جدولاً جذرياً و28 جدولاً
تابعاً، ثم يستبدل جدول `docs` بـView للقراءة فقط. لا يتعامل الترحيل مع
`meta` أو `ops_log` أو `audit_log` أو `devices` — تبقى كما هي.

## 2. تسلسل التنفيذ عند الإقلاع

`platform-service/db.mjs` → `runMigrations(db)`:

1. `ensureMigrationTable` يتأكد من وجود `schema_migrations`.
2. الترحيلات 001–006 تُطبَّق أولاً (توافقاً مع قواعد قائمة).
3. 001 `normalized-indexes` تعيد `{supersededBy:'007-relational-core'}`
   ولا تنشئ فهارس JSON قديمة.
4. 007:
   - `createRelationalTables(db)` — كل الجداول والفهارس والقيود.
   - `migrateLegacyDocs(db, {schemaFrom:5, schemaTo:6})`.
   - إن لم يوجد جدول `docs` (قاعدة جديدة): `skipped:true` ثم
     `createDocsView(db)` مباشرة.
5. كل ترحيل داخل `BEGIN IMMEDIATE`؛ أي خطأ → `ROLLBACK` كامل.
6. عند النجاح: `schema_migrations` + `meta.schema_version = 6` +
   `meta.relational_migration = 'complete'`.

## 3. خطوات `migrateLegacyDocs`

| # | الخطوة | ماذا يحدث عند الفشل |
|---|---|---|
| 1 | فتح `migration_runs` بحالة `running` | تراجع المعاملة |
| 2 | قراءة كل صفوف `docs` وفرزها بترتيب المتاجر | — |
| 3 | `JSON.parse` لكل `data` | يُسجَّل في `rejected` ويُلغى الترحيل |
| 4 | رفض أي payload ليس كائناً | `MIGRATION_REJECTED` |
| 5 | `writeDoc` لكل وثيقة مع `version/seq/deleted/updated_at` | يُسجَّل ويُلغى |
| 6 | `migration_ledger` سطر لكل وثيقة (`migrated`) | — |
| 7 | إسقاط فهارس/Triggers القديمة (`sales_index`…) | — |
| 8 | `ALTER TABLE docs RENAME TO legacy_docs_v5` | — |
| 9 | `createDocsView` | — |
| 10 | مطابقة `COUNT(*)` بين الأرشيف والـView | `count-mismatch` |
| 11 | حفظ `counts` و`sums` في `migration_runs.status='complete'` | — |

> **ملاحظة:** `migration_ledger` يبقى فارغاً في التثبيت الجديد لأن الترحيل
> يُختصر (`skipped`) ولا توجد وثائق قديمة. هذا سلوك مقصود وليس عطلاً.

## 4. التحقق المدمج (Invariants)

بعد الترحيل يتحقق الكود من:

- عدد الوثائق في `legacy_docs_v5` = عدد الصفوف في `docs` (غير المحذوفة).
- `SUM(sales.total)` محفوظ في `counts/sums`.
- مجموع مدين `journal_lines` = مجموع دائن.
- مجموع كميات `stock_moves`.
- `docs` نوعه `view` و`legacy_docs_v5` نوعه `table`.

اختبار `tests/migration-v1.test.mjs` يثبت:

1. `docs` View و`legacy_docs_v5` جدول.
2. تكافؤ عدد الصفوف بعد الترحيل.
3. `SUM(sales.total) = 2000` في بيانات الاختبار.
4. `journal_lines` متوازنة.
5. آخر `migration_runs.status = 'complete'`.
6. `down()` يصدّر الـView إلى جدول `docs` ثم يعيد التطبيق بلا فقد.

## 5. الرجوع (Rollback)

```js
import { rollbackMigration } from './platform-service/migrations/index.mjs';
rollbackMigration(db, '007-relational-core');
```

`down()`:

1. `exportViewToDocs(db)`:
   - ينشئ `docs_restore` ويصبّ كل صفوف View فيه.
   - يحذف View.
   - يحذف `legacy_docs_v5` (الأرشيف الأصلي) ويحوّل `docs_restore` إلى
     جدول `docs`.
   - يعيد `idx_docs_seq`.
2. يحذف سطر `schema_migrations`.
3. **لا يحذف الجداول العلائقية**، فإعادة التطبيق آمنة وتستعيد الحالة.

> تحذير: الرجوع بعد الترحيل يستبدل `legacy_docs_v5` الأصلي بنسخة مصدّرة
> من الـView. إن كان الأرشيف الأصلي مطلوباً للتدقيق طويل الأمد، خُذ نسخة
> من ملف القاعدة قبل الرجوع.

## 6. النسخ الاحتياطي والاستعادة

- النسخة الاحتياطية نسخة ملف SQLite كاملة، وتشمل الجداول العلائقية
  والـView و`legacy_docs_v5`.
- الاستعادة في خدمة أحدث: `schema_version` 6 مقبول.
- استعادة نسخة من خدمة أحدث من 6 → `409 BACKUP_SCHEMA_NEWER`.
- استعادة نسخة قديمة (5) → الترحيل يعمل عند الإقلاع التالي.
- التحقق من السلامة: `integrity:'ok'` + نسخة أمان `safety-…`.

## 7. الأداء المقاس

بيانات عرض 21 يوماً (`buildDemoState({days:21})`):

| المقياس | النتيجة |
|---|---|
| عدد الوثائق | 7,543 |
| زمن الترحيل في الذاكرة | ~1.2 ثانية |
| وثائق العرض 2 يوم | 841 وثيقة |
| فروقات التحويل الكامل | **0** |

قاعدة مستأجر جديدة بعد 007:

| المقياس | النتيجة |
|---|---|
| الحجم (مع WAL/SHM) | ≈ 2.7 MB |
| الصفحات | 582 × 4096 B |
| الجداول | 82 |
| الفهارس | 135 |
| زمن الإنشاء | < 1 ثانية |

> الحد الأدنى العملي لباقة التخزين يجب أن يتجاوز ~3 MB بسبب بنية SQLite
> الثابتة. الباقات الفعلية تبدأ من 200 MB، والنسبة < 1.5%.

## 8. ماذا يحدث للبيانات غير الصالحة؟

- JSON غير قابل للقراءة → الترحيل يفشل بالكامل ولا يترك نصف حالة.
- مستند ليس كائناً → مرفوض.
- متجر غير معروف في `STORE_SCHEMA` → `UNKNOWN_STORE` ويفشل الترحيل.
  هذا مقصود: لا نريد تحويل بيانات كيان غير مُنمذج بصمت.
- حقل غير مُنمذج → يُحفظ في `record_extra` ولا يُفقد، ويظهر في تقرير
  الشبكة الاحتياطية (انظر `RELATIONAL_SCHEMA.md §6`).

## 9. التشغيل اليدوي والفحص

```bash
npm test
npm run check
npm run smoke
```

فحص قاعدة فعلية:

```sql
SELECT type FROM sqlite_master WHERE name = 'docs';            -- view
SELECT status, counts, sums FROM migration_runs ORDER BY started_at DESC LIMIT 1;
SELECT COUNT(*) FROM migration_ledger;                         -- 0 للجديد
SELECT COUNT(*) FROM legacy_docs_v5;                           -- 0 للجديد
```

---

## 10. ترحيل v5 الحقيقي (2026-12-21)

اختبار جديد `tests/relational-migration-v5.test.mjs` يبني قاعدة v5 يدوياً
(جدول `docs` + `meta.schema_version=5`) ثم يقلع الخدمة:

1. نسخة أمان `VACUUM INTO` موثقة بـ SHA-256 قبل أي ترحيل.
2. `007` داخل `BEGIN IMMEDIATE`؛ أي فشل يرمي `MIGRATION_REJECTED`.
3. تحقق قبل `complete`: كل وثيقة (بما فيها المحذوفة) بمقارنة JSON قانونية
   صارمة، مجاميع المبيعات والمدفوعات والمرتجعات والرسوم، كل قيد متوازن،
   سطور المخزون ومستوياته، `PRAGMA integrity_check`, `PRAGMA foreign_key_check`.
4. لا يُسجَّل `complete` ولا `meta.relational_migration` قبل نجاح التحقق.
5. عند فشل وثيقة: `migration_failures` يُكتب خارج المعاملة ويبقى بعد `ROLLBACK`.

النتيجة: 3,116 وثيقة في 2.08s، 0 فروقات، و2 وثيقة محذوفة محفوظة.

## 11. الرجوع والأرشيف

- `rollbackMigration` أصبح ذرّياً (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`).
- `exportViewToDocs`:
  - يصدّر JSON نظيفاً بعد `hydrateNulls` (بلا `__nulls`).
  - ينقل `legacy_docs_v5` إلى `legacy_docs_v5_archive_<timestamp>` بدل حذفه.
  - لا يحذف أي أرشيف.
- إعادة التطبيق بعد الرجوع تُختبر على نفس البيانات بلا فقد وثيقة.

## 12. قاعدة جديدة مقابل قديمة

- جديدة: لا `docs` جدول، لا `legacy_docs_v5`؛ 001 و006 يتجاوزان بأمان،
  و007 ينشئ الجداول والـView مباشرة.
- قديمة: `docs` جدول → نسخة أمان → 001/006 ثم 007 → `legacy_docs_v5` + View.
- جزئية (بعد رجوع): `docs` جدول موجود؛ يُعاد الترحيل والتحقق.
