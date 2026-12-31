# الخدمة المحلية (Local Service)

> `platform-service/server.mjs` هو الخادم الوحيد لبيانات المطعم. يعمل على
> جهاز واحد (Desktop) أو خادم LAN، ويستخدم SQLite محلية.

## 1. التشغيل

```bash
node platform-service/server.mjs \
  --tenant rest-a \
  --data ./platform-service/data \
  --host 127.0.0.1 \
  --port 8787
```

للشبكة المحلية:

```bash
node platform-service/server.mjs --tenant rest-a --host 0.0.0.0 \
  --tls-cert cert.pem --tls-key key.pem
```

بدون TLS خارج loopback → يرفض التشغيل. `--allow-insecure-network` للتطوير فقط.

> **Lamsa Desktop** يشغّل نفس الخدمة كعملية خلفية مستقلة عبر
> `desktop/server-host.mjs` (أو `Lamsa Local.exe --server`)، ويكتب
> `runtime.json` ليكتشفه التطبيق وأجهزة LAN. لا تُشغّل نسخة ثانية على نفس
> مجلد البيانات؛ `server.lock` يمنعها. راجع `docs/LAN_DEPLOYMENT.md`.
>
> نقاط إضافية في وضع سطح المكتب: `GET /lamsa-ca.pem` (الشهادة العامة)،
> `GET /api/local/identity` (بصمات الشهادة والمفتاح)، `POST /api/local/identity`
> (`{challenge}` → توقيع RSA-SHA256 بمفتاح CA؛ معدّل الطلبات 60/دقيقة/IP)،
> `POST /api/local/session` (loopback فقط)، `POST /api/local/pair`
> (يتطلب `caFingerprint`)، `POST /api/local/pair/claim` (يرفض بصمة غير
> مطابقة بـ`409 CA_FINGERPRINT_MISMATCH`)، و`POST /api/local/shutdown`
> (loopback + رمز `shutdownToken` من `runtime.json`؛ يغلق SQLite بأمان).

## 2. البنية الداخلية

| المكوّن | الوظيفة |
|---|---|
| `createLocalService` | يفتح DB، يبني الراوتر، المصادقة، العمال |
| `requestHandler` | CORS/Host/JSON/CSRF + توجيه |
| `db` | SQLite + ops_log + audit + backups |
| `domain/*` | حساب خادمي نقي |
| `sync/*` | نشر/نسخ/طلبات/ترخيص/outbox |
| `static` | يخدم `ops/` و`r/` من نفس الأصل |

## 3. المصادقة

- `POST /api/auth/login` بالبريد وكلمة المرور + `x-device-key`.
- يعيد `token` (HMAC) و`expiresAt`.
- كل طلب محمي: `Authorization: Bearer` + `x-device-key`.
- `x-lamsa-client: ops` مطلوب للكتابة.
- الجلسة مرتبطة بالجهاز وإصداراته.

## 4. مسارات التشغيل الأساسية

| المجال | المسارات |
|---|---|
| صحة | `GET /health`, `GET /api/me` |
| مبيعات | `POST /api/v1/sales`, `GET /api/v1/sales` |
| كتالوج | `GET/POST/PATCH/DELETE /api/v1/categories|products` |
| نشر | `GET /api/v1/publishing/preview|status|history` |
| | `POST /api/v1/publishing/menu|rollback` |
| طلبات | `GET /api/v1/orders/inbox`, `POST .../:id/ack` |
| | `POST /api/v1/orders/inbox/sync` |
| ترخيص | `GET /api/v1/licensing/status`, `POST heartbeat|register|refresh` |
| صادر | `GET/POST /api/v1/outbox`, `POST /drain`, `/:id/retry` |
| نسخ | `POST /api/backup`, `POST /api/restore`, `GET /api/backups` |
| | `POST /api/backups/upload|download|verify` |
| أجهزة | `GET/POST/PATCH /api/devices`, `POST /api/devices/rotate` |
| أحداث | `GET /api/v1/events` (SSE) |
| حالة | `GET /api/state` (pagination) |

## 5. العمال

| العامل | البدء | الإيقاف |
|---|---|---|
| `order-delivery-worker` | مع `listen` | `close()` |
| `outbox` | مع `listen` | `close()` |

في الاختبارات: `autoStartDelivery:false`, `autoStartOutbox:false`.
الإنتاج: يعملان تلقائياً عند توفر الإعداد.

## 6. بيانات القرص

```
<data>/<tenant>/
  tenant.db
  tenant.db-wal
  backups/
    tenant-<stamp>.db(.enc)(.json)
    safety-<stamp>.db
  tls/
```

- لا تُخزّن الأسرار في `tenant.db` عدا بصمات الأجهزة.
- `installation_id` ثابت في `meta`.
- النسخ تُنشأ بـSQLite Backup API وليست نسخ ملف.

## 7. متغيرات البيئة

| المتغير | الغرض |
|---|---|
| `DEVICE_KEY` | مفتاح الجهاز الأساسي |
| `ALLOW_UNPROVISIONED` | تجهيز أولي |
| `ALLOW_UNSIGNED_CONFIG` | تطوير فقط |
| `LAMSA_PUBLISH_URL/SECRET` | النشر |
| `LAMSA_DELIVERY_URL/SECRET` | تسليم الطلبات |
| `LAMSA_LICENSE_URL/SECRET` | الترخيص |
| `LAMSA_BACKUP_KEY` | تشفير النسخ المحلي (لا يُسجَّل) |

> النسخ السحابي ممنوع نهائياً؛ لا متغير لتفعيله. مسارات
> `/api/backups/upload|download` تعيد `410 CLOUD_BACKUP_DISABLED` دائماً.

## 8. الصحة والتشخيص

```bash
curl https://host/health
curl -H "authorization: Bearer ..." -H "x-device-key: ..." \
  https://host/api/v1/outbox
```

- `health` لا يكشف أسراراً.
- `audit_log` يسجل كل عملية إدارية.
- السجلات لا تحتوي مفاتيح/كلمات مرور.

## 9. النسخ الاحتياطي

```bash
curl -X POST https://host/api/backup \
  -H "content-type: application/json" ... \
  -d '{"encrypt":true,"retentionKeep":14}'
```

- `encrypt` يتطلب `LAMSA_BACKUP_KEY`.
- `safety-*` لا تُحذف بالـretention.
- الاستعادة تنشئ نسخة أمان أولاً.

## 10. الاختبارات

`tests/local-service.test.mjs`, `service-*`, `catalog-v1`,
`publishing-v1`, `order-delivery`, `outbox-v1`, `backup-*`,
`licensing-v1`.
