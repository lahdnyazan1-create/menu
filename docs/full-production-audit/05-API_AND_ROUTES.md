# 05 — API and Routes

Two HTTP surfaces exist. The **Local API** (`platform-service/server.mjs`) is the operational source of truth. The **Cloud Functions** surface (`functions/`) exposes 58 exports. There is no GraphQL, WebSocket API (SSE only), or versioned `/v2` surface.

## Local API route table (deduplicated; router is inline pathname dispatch, `server.mjs`)

Method + path | Auth | Permission check | Idempotent
---|---|---|---
GET `/healthz` | public* | — (system info only after device auth) | n/a
GET `/api/public-key` | public* | — (public key only) | n/a
GET `/ca.crt`, `/ca-fingerprint`, GET `/pair/info` | public* | fingerprint-only payloads | n/a
POST `/api/auth/login` | device key | rate-limited 6/15min/email + 40/15min/IP | token dedupe
POST `/api/auth/change-password` | session | self | epoch bump
GET `/api/auth/me` | session | — | —
POST `/api/auth/logout` | session | — | —
GET `/api/local/session` | loopback only | — | auto-owner (P2-05)
GET `/api/state?since=` | session | per-store projection RBAC+branch | paged ≤1000
GET `/api/events` (SSE) | session | per-channel, re-checked per event | Last-Event-Id replay
POST `/api/menu/publish` | session | `menu.publish` | agent idempotency
GET `/api/v1/branches`, `/api/v1/public-profile`, `/api/v1/settings/{general,fees,zones}` | session | settings/branch read perms | —
GET `/api/v1/products`, `/api/v1/categories`, `/api/v1/fees`, `/api/v1/zones` (categories/products: any authenticated via `any:true` state policy) | session | `menu.manage` for writes | —
POST `/api/v1/categories`, `/api/v1/products`; PUT `/api/v1/recipes/{id}` | session | `menu.manage` / `recipes.manage` | domain token checks where applicable
POST `/api/v1/sales` | session | `sales.create` | yes (token+fingerprint)
POST `/api/v1/refunds` | session | `sales.refund` | yes
POST `/api/v1/sales/{id}/collect` | session | `sales.collect` | yes
POST `/api/v1/customers/{id}/advance`, `/credit-apply` | session | `sales.collect` | yes — **scope gap P1-06**
GET `/api/v1/customers` | session | `customers.view` | —
POST `/api/v1/tables/actions` | session | per-action permission map | yes (`finance:tables…`)
GET `/api/v1/tables`, `/api/v1/kitchen` | session | `tables.view` / `kitchen.view` | —
GET `/api/v1/staff` | session | `staff.manage` | —
POST `/api/v1/staff/advances`, `/{id}/edit|approve|pay|settle|cancel` | session | granular `staff.advances.create|approve|pay|settle|cancel` | yes — **scope gap P1-05**
GET `/api/v1/payroll`; POST `/api/v1/payroll/run`, `/api/v1/payroll/{id}/pay` | session | `staff.payroll.view` / `staff.payroll.manage` | yes — **P1-02**
GET/POST `/api/v1/inventory/*` (balances, movements, receipts, waste, count, transfers, items) | session | per-kind inventory perms + branch scope | yes
POST `/api/v1/purchase-orders`, `/{id}/send`, `/{id}/receive` | session | `purchasing.manage` | yes
POST `/api/v1/suppliers/{id}/prepay|prepay-apply` | session | `accounting.journal` | yes
POST `/api/v1/journals` | session | `accounting.journal` | yes — **scope gap P1-03**
GET `/api/v1/finance/coa|trial-balance|balance-sheet|vat*|periods*` | session | accounting/finance read perms | —
POST `/api/v1/finance/vat/settlements`, `/periods/{id}/reopen` | session | `accounting.period` | — **scope gap P1-04**
GET/POST `/api/v1/finance/accounts|transfers|reconciliations|banks|cost-centers` + actions | session | finance perms (see 07) | domain token checks
GET/POST `/api/v1/loyalty/*`, `/api/v1/delivery/*` (state-projected stores) | session | `loyalty.manage` / delivery perms | —
POST `/api/v1/import/{preview,apply}` | session, license-bypass for preview | `settings.import` (apply) | —
GET/POST `/api/v1/devices` + pair/rotate/revoke | session | `devices.manage` | —
GET/POST `/api/v1/users` + reset-password/disable | session | `users.manage` | epoch bumps
GET `/api/licensing/pairing*`, POST `/api/licensing/pair`, `/refresh` | session/device | `licensing.manage` for pairing-code issue | —
POST `/api/backup`, GET `/api/backups`, GET `/api/backup/{id}/download`, POST `/api/backup/upload` (410 cloud), POST `/api/backup/{id}/restore`, `/api/restore` | session | `settings.backup` / `settings.restore` | safety backup pre-restore
GET `/api/health`, `/api/health/detail` | session | `setup.view` for detail | —
POST `/api/commit` (legacy) | session | n/a | **410 in production** (`allowLegacyCommit` default false)

\* `healthz`/`public-key`/CA helpers are reachable without a session by design (pairing needs the CA fingerprint before any session exists); they return no tenant data. Everything else requires a device key + session, checked centrally in `requireSession` before dispatch.

Structural notes: route conditions are inline `if (route === …)` checks (~131 grep hits incl. sub-actions); `STATE_STORE_POLICIES` is deny-by-default with explicit per-store permission (`state:`/`v1:` keys), `any:true` only for low-sensitivity catalog/settings stores, and per-user branch filtering (`branchScopeForUser`, owners/explicit `*` = all). Static file serving is restricted to `/ops/`, `/js/ops/`, `/js/platform/`, `/shared/` with path normalisation, traversal rejection and extension allow-list. Mutations require `Content-Type: application/json` + `x-lamsa-client: lamsa-ui` and a valid Origin/Host pair.

## Cloud Functions (58 exports, `functions/index.js`)

| Export group | Invoker / auth | Purpose |
|---|---|---|
| `publicOrder` | public invoker, CORS | Server-repriced public order intake; slug+IP rate limit; idempotent create |
| `syncPublicProfile` | internal publish path | Derives public profile doc from published catalog |
| `publishMenu` | HMAC (`PUBLISH_SECRET`) + timestamp window | Archives prior version, writes `menu_versions/published` |
| `orderDelivery` | HMAC (`ORDER_DELIVERY_SECRET`) + timestamp | Signed pull/ack of pending deliveries; cursor-safe batching |
| `licenseStatus` | HMAC (`LICENSE_SECRET`) | Signed licence answers for `license-agent` |
| `monitoringHeartbeat` | HMAC (`MONITORING_SECRET`) | Tenant heartbeat intake |
| `menuAdminGet/Save/Publish/Versions` | Firebase Auth + tenant member + `menu.manage` | Menu-admin UI backend |
| ~45 `platform*` callables | Firebase Auth + platform-admin claim/user doc | Tenants, plans, licensing, entitlements, templates, invoices, storage, notifications, devices, releases, onboarding, purge |
| `uploadEncryptedBackup` | HTTPS handler | **Permanently 410** (`CLOUD_BACKUP_DISABLED`) — compliant |
| `opsHealth` | public | Health probe |

All function handlers validate tenant binding and, where signed, HMAC + nonce/timestamp freshness before touching Firestore; secrets come from Secret Manager (`defineSecret`), never from the request. Client-supplied prices/totals are never trusted in `publicOrder`.

## API findings summary

- Broken/unreachable: legacy `/api/commit` is intentionally 410 in production (verify test-mode flag never enables it in packaged builds — P2-12).
- Inconsistent: credit/advance, manual journal, VAT/reopen scope checks lag sales/purchases patterns (P1-03…P1-06).
- Dead/placeholder: cloud backup upload is deliberately disabled (not a defect — V3); `opsHealth` is a probe only.
- Performance: several finance/ops handlers load full tenant state (see 13/A-08).
