# Lamsa — بروتوكول المزامنة (Sync Protocol)

> **حالة المستند:** تدقيق + تصميم مقترح. لا تغيير منفذ.
> **الشيفرة الحالية:** `js/platform/sync.js`, `js/ops/connect/service-store.js`,
> `js/ops/connect/local-transport.js`, `functions/ops-sync.js`,
> `platform-service/db.mjs`, `platform-service/server.mjs`.

---

## 1. ما هو موجود فعلاً

### 1.1 محرك العميل (موجود ومختبر)

```
UI action → state change → diffState → engine.enqueue
   → IndexedDB persistence → pushOnce(pullOnce) → Local API
```

- طابور دائم في IndexedDB (وليس الذاكرة/الوقت فقط).
- `idempotencyKey` لكل عملية + مفتاح دفعة.
- Backoff أسّي + jitter، حد محاولات، `dead` queue، `retryDead`.
- كشف تعارض `baseVersion` وإزالته من الطابور إلى `conflicts`.
- `push` → `{applied, duplicates, conflicts, cursor}`.
- `pull` → `{changes, cursor}`.
- `syncNow` يسحب ثم يدفع حتى 20 دفعة.
- اختبارات: `tests/sync.test.mjs`, `tests/sync-e2e.test.mjs`,
  `tests/service-store.test.mjs`.

### 1.2 Local API (موجود)

- `POST /api/commit`: معاملة `BEGIN IMMEDIATE` + `ops_log` idempotency.
- `GET /api/state?since=seq`: كل الوثائق بعد cursor (بلا Pagination).
- `GET /api/ops/pending`: بيانات وصفية فقط (`sync.view`) — بلا `payload`.
  Pagination: `limit` (1..1000) + `cursor` + `hasMore/nextCursor`.
- `GET /api/ops/pending?view=payload`: الحمولات الكاملة لعامل مزامنة يملك
  `sync.manage`؛ كل كشف يُدقَّق (`sync.payload.view`).
- `POST /api/ops/ack`: يتطلب `sync.manage` ويُدقَّق (`sync.ack`).
- السجلات المالية append-only (نفس المحتوى = duplicate؛ محتوى مختلف = conflict).
- الورديات: `POST /api/v1/shifts` ثم `/{id}/close` و`/{id}/z-report`
  (`shift.manage`)؛ البيع يرتبط تلقائياً بالوردية المفتوحة لنفس الفرع.

### 1.3 Cloud (موجود جزئياً)

- `opsSyncPush` / `opsSyncPull`: مزامنة وثائق Firestore مع `_version`,
  `_syncSeq`, `syncKeys` داخل Transaction.
- `opsCommitSale` / `opsRunOperation`: عمليات سحابية تحسب على السيرفر.
- `js/platform/sync.js` نفسه قابل للحقن بـ Cloud/Local transport.

### 1.4 ما هو **غير موجود** — الفجوة الحرجة

| القناة | الحالة |
|---|---|
| Local → Cloud (تشغيل) | **غير موصولة**: لا Sync Agent دائم في `platform-service` يستدعي `/api/ops/pending` ثم يدفع |
| Cloud → Local (تشغيل) | **غير موصولة** |
| Menu Publishing | **مفقودة** |
| Online Order Delivery | **مفقودة** |
| License Refresh | **مفقودة** (config يُطبَّق يدوياً) |
| Backup Upload | **مفقودة** |
| Monitoring Heartbeat | **مفقودة** |
| Conflict resolution UI | عرض عدّادات فقط، لا دمج/تجاهل |
| `cloud-store` | معطّل عمداً وموثّق (M0.5)؛ غير مستورد في الإقلاع |

`GET /api/ops/pending` موجود لكنه بلا مستهلك؛ `POST /api/ops/ack` يدوي.
هذا يعني أن Desktop/Local لا يزامن نفسه مع السحابة تلقائياً.

---

## 2. مبادئ البروتوكول المستهدف

1. **Outbox دائم قبل الإرسال**، ينجو من انقطاع الكهرباء.
2. **Idempotency** على مستوى العملية والطلب.
3. **ACK فقط بعد Commit محلي** (للطلبات القادمة).
4. **Cursor/Pagination** بدل تحميل كل الحالة.
5. **فصل القنوات**: Menu, Orders, License, Backup, Monitoring.
6. **لا فقدان صامت**: كل فشل مرئي + Retry + Dead Letter.
7. **No second source of truth**: السحابة لا تصبح نسخة تشغيلية.

---

## 3. القناة A — نشر المنيو (Local → Cloud)

### الخطوات

1. المستخدم يحفظ المنيو محلياً.
2. SQLite transaction تثبت `categories/products` أو تزيد `menu_version`.
3. `buildPublicCatalog()` ينتج:
   - الهوية العامة، الفئات، المنتجات، الأسعار، الصور، التوفر.
   - **بلا** تكلفة/هامش/مخزون/مورد/موظف/ملاحظات داخلية.
4. `content_hash = sha256(canonical_json(catalog))`.
5. `menu_versions(id, tenant, version_no, content_hash, catalog_json, created_at)`.
6. Job في `sync_operations` (`channel='menu_publish'`, state=`pending`).
7. Sync Agent يدفع إلى `POST /api/v1/publishing/menu` (Server-to-Server + مفتاح
   Installation).
8. Cloud يتحقق من التوقيع/التينانت/Schema/Hash.
9. Cloud يخزّن Version ويحدّث `published_menu_state` في **Transaction واحدة**.
10. Cloud يرجع `version_id` + `published_at`.
11. Local يعلّم Job مكتملاً.

### سلوك الفشل

- فشل النشر لا يمس النسخة المنشورة السابقة.
- Hash مكرر = No-op idempotent.
- Version أقدم = رفض `STALE_VERSION`.
- Rollback = Pointer إلى Version سابقة (مع تدقيق).

---

## 4. القناة B — طلبات الأونلاين (Cloud → Local)

### 4.1 Cloud intake

- `POST /api/v1/orders/{slug}`:
  - يتحقق من `tenant active`، المنتجات/الأسعار/التوفر من **Published Catalog**.
  - يعيد حساب الإجمالي والضريبة على السيرفر.
  - `order_id` فريد (ULID/UUID) + `idempotency_key` إلزامي.
  - يخزّن `status='pending'`, `attempts`, `next_attempt_at`, `expires_at`.
  - يرفض الطلبات غير المتاحة/الأسعار المزيفة/الكميات غير المعقولة.
- Public Menu لا يكتب Firestore مباشرة؛ يستدعي هذه الـ API.

### 4.2 Local inbox

- Local Sync Agent يسحب:
  `GET /api/v1/orders/inbox?cursor=...&limit=...` بمفتاح Installation.
- لكل طلب:
  1. تحقق Schema + `cloud_order_id`.
  2. إذا موجود في `online_order_acknowledgements` → أعد نفس ACK (No duplicate).
  3. Transaction محلية: أنشئ Sale/Payment/Inventory/Journal وفق Domain.
  4. احفظ `online_order_inbox` + `acknowledgements`.
  5. **بعد Commit فقط** أرسل ACK إلى Cloud.
- ACK:
  `POST /api/v1/orders/{id}/ack { local_sale_id, accepted, reason? }`.
- Cloud يحدّث حالة التسليم/القبول ويعيد الحالة للعميل.

### 4.3 ضمانات

| حالة | السلوك |
|---|---|
| نفس الطلب مرتين | ACK سابق، لا Sale ثانٍ |
| Local يموت قبل ACK | Cloud يعيد التسليم؛ Local يتعرف على `cloud_order_id` |
| Cloud يموت بعد ACK | Local لا يكرر؛ ACK idempotent |
| Order غير صالح | rejected + سبب مرئي، لا حذف صامت |
| Local offline | يبقى pending في Cloud حتى الاتصال |

---

## 5. القناة C — الترخيص (Cloud → Local)

1. Local يرسل `installation_id` + `app_version` + `license_version` في Heartbeat.
2. Cloud يتحقق من الجهاز/الاشتراك، ويعيد Config موقّعاً (Ed25519) يحتوي:
   - `tenant_id`, `installation_id`, `license_version`, `issued_at`, `expires_at`,
     `grace_days`, `features`, `limits`, `device_limit`, `policy`.
3. Local يتحقق من التوقيع + التينانت + Installation + عدم الرجوع (`version`).
4. يخزّن Config محلياً مع `last_verified_at`، ويعمل Offline داخل فترة السماح.
5. إذا انتهت Grace → Read-only وليس حذف بيانات.

---

## 6. القناة D — النسخ الاحتياطي السحابي (اختياري)

1. Backup Manager ينشئ Snapshot متسقاً (`sqlite.backup`) + SHA-256.
2. يشفّر AES-256-GCM قبل الرفع (المفتاح لا يُخزَّن Cloud plaintext).
3. يرفع Metadata + Archive عبر API/Storage.
4. Cloud يتحقق من checksum + الحجم + التينانت، ويحفظ Metadata/Retention.
5. Restore يتطلب تصريحاً + مفتاح العميل.

**المزامنة ليست Backup**؛ لا يُستخدم Outbox كبديل.

---

## 7. القناة E — المراقبة

Heartbeat دوري (مثلاً كل 5 دقائق) يحتوي فقط:

- `installation_id`, `tenant_id`, `app_version`, `schema_version`,
  `last_sync_at`, `last_backup_at`, `pending_orders`, `sync_failures`,
  `license_state`, `active_devices`, `db_size`.
- لا مبيعات/أسماء عملاء/رواتب/بيانات شخصية.
- Cloud يعرض Last Seen/Health دون كشف بيانات تشغيل.

---

## 8. جداول/حالات المزامنة المستهدفة

```text
sync_operations(
  id, channel, direction, operation_key UNIQUE, payload_json,
  status[pending|sending|retry|dead|done], attempts, next_retry_at,
  last_error, created_at, completed_at
)
sync_checkpoints(channel PK, cursor, updated_at)
sync_conflicts(id, operation_key, local_version, server_version, resolution)
sync_failures(id, operation_key, code, message, at)
```

- `operation_key` يمنع التكرار عبر restart.
- `status=dead` يحتاج تدخلاً يدوياً + واجهة Retry.
- Checkpoint لا يتقدم إلا بعد Commit/ACK.

---

## 9. سياسة Retry

- Backoff: `min(max, base * 2^attempt) + jitter`.
- أخطاء قابلة للإعادة: 5xx, timeout, network, 429.
- أخطاء غير قابلة: 400/401/403/409 (تحتاج تدخلاً/دمجاً).
- Dead بعد حد المحاولات + تنبيه.
- لا تعليق عملية واحدة لكل الطابور (Head-of-line blocking).

---

## 10. اختبارات القبول المطلوبة

| السيناريو | المتوقع |
|---|---|
| انقطاع أثناء Push | العملية تبقى وتُعاد بعد restart |
| ACK ضائع | إعادة تسليم لا تنشئ طلباً ثانياً |
| نشر منيو ثم فشل | النسخة السابقة تبقى |
| نشر نسخة أقدم | رفض `STALE_VERSION` |
| تعارض Edit | Conflict مرئي، لا Overwrite صامت |
| Power loss أثناء Commit | SQLite Transaction تعيد الحالة المتسقة |
| Local restart أثناء Inbox | لا تكرار ولا فقدان |
| License offline 8 أيام | Grace ثم Read-only |
| Backup upload مقطوع | Resume/Retry مع checksum |

---

## 11. ما يجب ألا يفعله التنفيذ

- لا يعتمد على `setInterval` في المتصفح فقط.
- لا يحذف عملية فاشلة بصمت.
- لا يعتبر «تم الإرسال» مساوياً لـ«تم التثبيت».
- لا يرسل ACK قبل Commit محلي.
- لا يزامن بيانات تشغيلية كوثائق عامة تتجاوز Domain.
- لا يستخدم Sync كـ Backup.

---

# V3 — بروتوكول المزامنة المنفذ (2026-12-21)

> يحلّ هذا القسم محل التوصيات أعلاه حيث تتعارض. لم تعد هناك مزامنة
> بيانات تشغيلية ثنائية الاتجاه.

## 12. المبدأ

| البيانات | الاتجاه | البروتوكول |
|---|---|---|
| الكتالوج | Local → Cloud | نشر Snapshot موقّع |
| الطلبات | Cloud → Local | سحب + تثبيت + ACK |
| الترخيص | Cloud → Local | register/refresh موقّع |
| النسخ | Local → Cloud | رفع مشفر (اختياري) |
| الاستعادة | Cloud → Local | تنزيل مشفر |
| المبيعات/المخزون/المحاسبة | لا مزامنة | Local فقط |

## 13. الضمانات

- **At-least-once** للتسليم: الطلب يبقى سحابياً حتى ACK.
- **Idempotent** محلياً: `cloud_id UNIQUE` + `INSERT OR IGNORE`.
- **مؤشر دائم**: `meta.order_delivery_cursor`.
- **تراجع**: فشل ACK لا يقدّم المؤشر.
- **توقيع متبادل**: طلب واستجابة HMAC + timestamp ±5 دقائق.
- **توقيع كل Order**: منع تغيير أي طلب أثناء النقل.

## 14. الصادر المتين

`outbox_jobs`:

| الحقل | الوظيفة |
|---|---|
| `type` | menu.publish/backup.upload/license.refresh/orders.delivery |
| `status` | pending/running/done/failed |
| `attempts`, `max_attempts` | retry |
| `next_run_at` | backoff |
| `last_error`, `result` | تشخيص |
| `idempotency_key` | منع التكرار |

- استعادة `running` العالقة عند البدء (>5 دقائق).
- Backoff تصاعدي حتى 30 دقيقة.
- `retry`/`cancel` يدويان من API.
- العامل يعمل مع `listen` ويتوقف مع `close()`.

## 15. أسرار وروابط

| الوظيفة | URL | Secret |
|---|---|---|
| نشر | `LAMSA_PUBLISH_URL` | `LAMSA_PUBLISH_SECRET` |
| طلبات | `LAMSA_DELIVERY_URL` | `LAMSA_DELIVERY_SECRET` |
| ترخيص | `LAMSA_LICENSE_URL` | `LAMSA_LICENSE_SECRET` |
| نسخ | `LAMSA_CLOUD_BACKUP_URL` | `LAMSA_BACKUP_UPLOAD_SECRET` |

## 16. ما أُزيل

- `opsSyncPush` / `opsSyncPull`.
- `/api/commit` من الإنتاج.
- `live_fallback` للمنيو.
- أي `onSnapshot` على بيانات تشغيلية في `r/`.

## 17. اختبارات

`sync-e2e`, `sync`, `sync-pending-security`, `order-delivery`,
`outbox-v1`, `publishing-v1`, `backup-cloud`, `licensing-v1`.
