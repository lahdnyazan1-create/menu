# Lamsa — الهندسة المعمارية الرئيسية (V3)

> **الإصدار:** V3 — Local-First Hybrid Cloud SaaS
> **الفرع:** `arena/99270195-menu` · **التاريخ:** 2026-12-21
> **القاعدة الحاكمة:** SQLite المحلية هي المصدر الوحيد لبيانات التشغيل.
> السحابة لا تحتفظ بنسخة تشغيلية موازية ولا تقبل كتابة تشغيلية من المتصفح.

---

## 1. الشكل العام

```
                         ┌──────────────────────────────┐
   الهواتف/الكاشير  ───► │  Local API (platform-service) │
   الشبكة المحلية        │  Auth · RBAC · Domain · SQLite│
                         └──────────────┬───────────────┘
                                        │ اتصال صادر فقط + HMAC
                                        ▼
                         ┌──────────────────────────────┐
                         │        Lamsa Cloud           │
                         │ Public Menu · Orders intake  │
                         │ Licensing · Backup · Monitor │
                         └──────────────────────────────┘
```

- **Local** يحسب ويقيّد ويخزّن: المبيعات، المخزون، المشتريات، الوصفات،
  المحاسبة، الضريبة، الولاء، الموظفين، الإعدادات.
- **Cloud** يعرض ويعبر فقط: المنيو المنشور، استقبال الطلبات العامة، الترخيص
  والأجهزة، النسخ المشفرة الاختيارية، المراقبة، لوحة المنصة.
- **Desktop** (Electron) هو تغليف لـ Local + Ops، وليس قاعدة بيانات جديدة.

## 2. حدود الثقة

| الحد | الضمان |
|---|---|
| المتصفح ↔ Local | جلسة HMAC مربوطة بالجهاز، CSRF/Origin/Host، Rate limit، RBAC على السيرفر |
| Local ↔ Cloud | توقيع HMAC لكل طلب/استجابة، أسرار في متغيرات البيئة/Secret Manager فقط |
| Public ↔ Cloud | قراءة المنيو المنشور فقط، تسعير الطلب على السيرفر، Rate limit |
| مدير المنصة ↔ Cloud | Custom Claim `platformAdmin` + تدقيق، لا أسرار تشغيلية |
| أي متصفح ↔ SQLite | ممنوع تماماً؛ لا يوجد SQLite في المتصفح |

## 3. المكوّنات الفعلية

### 3.1 Local (`platform-service/`)

- `server.mjs`: API واحد، مصادقة، صلاحيات، ترخيص، كتالوج، نشر، صندوق طلبات،
  صادر متين، نسخ/استعادة، SSE.
- `db.mjs`: SQLite WAL + `synchronous=FULL`، `ops_log` idempotency،
  `audit_log`، نسخ متسقة، تشفير AES-256-GCM.
- `domain/*`: كتالوج، مبيعات، مخزون، مشتريات، وصفات، محاسبة، ضريبة.
- `sync/*`: `publishing-agent`, `backup-agent`, `order-delivery-worker`,
  `license-agent`, `outbox`.
- `migrations/001..004`: فهارس مطبّعة، صندوق طلبات، صادر متين، بصمة idempotency.
- `sync/outbox.mjs`: مهام متينة مع retry/backoff و`payloadFingerprint`؛
  نفس المفتاح بنفس الحمولة = تكرار، وبحمولة مختلفة = `409 IDEMPOTENCY_CONFLICT`.
- `sync/license-agent.mjs`: تسجيل مرة واحدة لكل تثبيت، وتجديد يومي عبر
  outbox (مفتاح `license.refresh:<tenant>:<YYYY-MM-DD>`) بلا مؤقتات مكررة.

### 3.2 Cloud (`functions/`)

- `public-orders.js`: استقبال الطلب، إعادة التسعير، idempotency،
  `deliveryStatus=pending_delivery`.
- `publishing.js` + `publishing-core.js`: بناء Snapshot، نسخة، SHA-256، HMAC.
- `order-delivery.js` + `order-delivery-core.js`: تسليم at-least-once مع ACK.
  التوقيع v2 يشمل `tenantId|cloudId|version|signedAt|canonicalJson(order)`،
  والترقيم بـ`createdAtIso + documentId`، وACK يتطلب تطابق مجموعة المعرفات.
- `licensing.js` + `licensing-core.js`: تسجيل/تجديد/إلغاء جهاز.
- `backups.js`: رفع وتنزيل النسخة المشفرة فقط.
- `monitoring.js`: Heartbeat بلا PII.
- **أُزيلت** دوال الكتابة التشغيلية: `opsCommitSale`, `opsRunOperation`,
  `opsSyncPush`, `opsSyncPull`.

### 3.3 Public (`r/` و`ops/`)

- `r/index.html` يقرأ `tenants/{slug}/public/profile` و
  `tenants/{slug}/menu_versions/published` فقط.
- `admin/` و`manager/` للقراءة فقط: بيانات المطعم والمنيو من النسخة المنشورة،
  وكل أزرار الكتابة/الاستيراد/الترحيل معطّلة برسالة واضحة.
- لا `onSnapshot` على بيانات تشغيلية، ولا `live_fallback`.
- `ops/` واجهة Local وتعمل بلا إنترنت بعد التحميل.

## 4. تدفق الطلب السحابي

1. العميل يرسل الطلب إلى `publicOrder`.
2. السحابة تعيد التسعير من الكتالوج المنشور وترفض الأسعار المزوّرة.
3. تُخزّن الطلب بـ `deliveryStatus=pending_delivery`.
4. `order-delivery-worker` محلياً يسحب الطلب، يتحقق من توقيعه، يثبته في
   `online_order_inbox` (UNIQUE `cloud_id`).
5. بعد التثبيت فقط يرسل ACK، فتصبح الحالة `acknowledged`.
6. أي فشل قبل التثبيت يترك الطلب في السحابة لإعادة المحاولة.
7. مؤشر السحب يتقدم فقط بعد ACK كامل؛ رفض دفعة يجمّد المؤشر (`ORDER_REJECTED`).
8. الترقيم يستخدم `createdAtIso|cloudId`، مع تحمّل المؤشر القديم (ISO فقط).

## 5. تدفق النشر

1. المشغّل يطلب النشر من Local.
2. `publishing-agent` يبني Snapshot منقّى (بلا تكلفة/مخزون/PII).
3. يحسب SHA-256 ويرسل HMAC إلى `publishMenu`.
4. السحابة تخزّن `menu_versions/published` والإصدار في `menu_versions`.
5. `r/` يقرأ المنشور فقط. `live_fallback` أُزيل نهائياً.
6. `history` + `rollback` يعيدان إصداراً سابقاً كإصدار جديد.

## 6. الاستمرارية

- كل مهمة خارجية تُسجّل في `outbox_jobs` قبل التنفيذ، وتُستأنف بعد إعادة
  التشغيل، مع محاولات وbackoff وidempotency.
- النسخ المحلي مشفّر اختيارياً بـ AES-256-GCM مع retention واستعادة
  `safety-*`.
- النسخة السحابية اختيارية، مشفرة قبل الرفع، ويمكن تنزيلها واستعادتها.
- لا استعادة بلا نسخة أمان من الحالة الحالية.
- الإلغاء يمنع كل كتابة جديدة (`LICENSE_INACTIVE` / `TENANT_INACTIVE`) مع
  إبقاء الدخول والقراءة والتصدير والنسخ المحلي ووكيل الترخيص.

## 7. ما ليس في النطاق

- Firebase deploy أو تغيير خطط/Billing (ممنوع في V3).
- أي كتابة تشغيلية سحابية.
- تخزين أسرار في المتصفح أو في Git.
- تشغيل إنتاجي بلا staging وموافقة المالك.

## 8. المستندات المرتبطة

`DATA_OWNERSHIP_MATRIX` · `API_SPECIFICATION` · `MENU_PUBLISHING` ·
`ONLINE_ORDER_DELIVERY` · `LICENSING` · `DEVICE_MANAGEMENT` ·
`SYNC_PROTOCOL` · `BACKUP_AND_RESTORE` · `SECURITY_MODEL` ·
`LOCAL_SERVICE` · `CLOUD_PLATFORM` · `WINDOWS_INSTALLATION` ·
`DISASTER_RECOVERY` · `RUNBOOKS` · `FEATURE_COMPLETION_MATRIX` ·
`IMPLEMENTATION_ROADMAP` · `TEST_REPORT` · `ZERO_COST_ARCHITECTURE`.

## طبقة SaaS (R11–R12)

```
platform/index.html + js/platform/ui/saas-pages.js (13 مساراً)
        │  Callable + __LAMSA_PLATFORM_SDK
        ▼
functions/platform-functions.js (26 دالة، platformActor + صلاحيات platform.*)
        │  Admin SDK فقط
        ▼
platformTenants/{id} + branches/members + platformInvoices/Templates/Addons/
Releases/Notifications
        │  publishMenu
        ▼
tenants/{id}/menu_versions/published ← المنيو العام r/
```

- مصدر الحقيقة للمجال: `js/platform/saas.js`، ويُنسخ إلى `functions/`
  عند النشر عبر `sync-domain.mjs`.
- لا كتابة تشغيلية من اللوحة؛ الفروع هنا سجلات إدارية، والتشغيل محلي.
- كل شاشة تقرأ عبر Callable؛ لا قراءة مباشرة من Firestore في المتصفح.
- التفاصيل والعقود: `docs/SAAS_PLATFORM.md`.
