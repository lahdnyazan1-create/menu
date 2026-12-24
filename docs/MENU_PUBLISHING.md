# نشر المنيو (Menu Publishing)

> **المبدأ:** Local يملك الكتالوج، والسحابة تعرض Snapshot منشوراً ثابتاً.
> المنيو العام لا يقرأ أي بيانات تشغيلية حيّة.

## 1. المسار

```
Local SQLite categories/products
        │ snapshot() + sanitize
        ▼
PublicCatalog { tenant, categories, products, settings, version, hash }
        │ SHA-256(canonical JSON)
        │ HMAC(PUBLISH_SECRET)
        ▼
POST /api/v1/publishing/menu  →  publishMenu (Cloud Function)
        ▼
tenants/{slug}/menu_versions/published
tenants/{slug}/public/profile
        ▼
r/index.html  (قراءة فقط)
```

## 2. التنقية الإلزامية

يُحذف من المنتج قبل النشر:

- `cost`, `recipeCost`, `unitCost`, `hasRecipe`, `stock`, `unitCost`
- أي حقول داخلية أو PII للعملاء/الموظفين
- التصنيفات والأصناف غير النشطة

يُبقي المنشور ما يحتاجه العرض: `id, name, cat, desc, img, badge, prices,
hasSizes, hasExtras, extraData, order`.

## 3. العقد

### `GET /api/v1/publishing/preview`

يعيد `{ ok, catalog, hash }` من Local دون نشر. مفيد للمراجعة.

### `POST /api/v1/publishing/menu`

Body: `{ force?: boolean, queue?: boolean, idempotencyKey? }`

- النشر المتزامن يعيد `{ ok, version, hash, publishedAt }`.
- `queue: true` يضع المهمة في outbox ويعيد `202`.
- نفس البصمة لا تُنشر مرة أخرى إلا بـ`force: true`.
- فشل السحابة يعيد `502`؛ غياب الإعداد `503 PUBLISH_NOT_CONFIGURED`.

### `GET /api/v1/publishing/status`

آخر إصدار/بصمة/تاريخ وحالة الإعداد.

### `GET /api/v1/publishing/history`

آخر 20 إصداراً (يُحذف `catalog` من الاستجابة لتقليل الحجم).

### `POST /api/v1/publishing/rollback`

Body: `{ version }` — يعيد نشر كتالوج إصدار سابق كإصدار جديد.
`404 PUBLISH_VERSION_NOT_FOUND` عند عدم وجوده.

## 4. توقيع السحابة

- Headers: `x-lamsa-tenant`, `x-lamsa-version`, `x-lamsa-hash`,
  `x-lamsa-timestamp`, `x-lamsa-signature`.
- التوقيع: `HMAC-SHA256(secret, tenant\nversion\nhash\ntimestamp)`.
- السحابة ترفض أي توقيع/وقت غير صالح.
- تُخزّن النسخة والبصمة وتُرفض إعادة النشر بنفس البصمة.

## 5. الواجهة العامة

`r/index.html`:

- يقرأ `public/profile` و`menu_versions/published` فقط.
- إذا لم يكن هناك نشر: رسالة «المنيو غير متاح» لا fallback حي.
- إذا كان الإصدار قديماً/غير نشط: يظهر حالة واضحة.
- لا `onSnapshot`، لا قراءة `categories/products` التشغيلية.
- يضبط `window.__LAMSA_PUBLISHED_VERSION__` و`__HASH__` للتشخيص.

## 6. Rollback

1. اختر إصداراً من `history`.
2. Local يعيد بناء الحمولة من `catalog` المحفوظ.
3. يُنشر كإصدار جديد (لا حذف للإصدارات).
4. البصمة تعود لبصمة الإصدار الهدف، مع رقم إصدار جديد.

## 7. الاختبارات

- `tests/publishing-v1.test.mjs` (6): تنقية، HMAC، عدم التكرار، فشل 502/503،
  history/rollback.
- `tests/public-order.test.mjs` (9): المنشور فقط، رفض fallback، تسعير،
  صلاحية الكتالوج.
- `tests/catalog-v1.test.mjs` (4): الكتالوج المحلي وكتمان مسار commit.

## 8. أخطاء شائعة

| الخطأ | السبب | الحل |
|---|---|---|
| `PUBLISH_NOT_CONFIGURED` | لا `LAMSA_PUBLISH_URL/SECRET` | اضبطهما في بيئة الخدمة |
| `PUBLISH_REJECTED` | HMAC/وقت/tenant | تحقق من السر والساعة |
| `CATALOG_NOT_PUBLISHED` | لا إصدار منشور | انشر من Local |
| `CATALOG_STALE` | إصدار قديم | أعد النشر |
| لا يظهر المنيو | `r/` يقرأ Slug مختلفاً | تحقق من `tenantId` |
