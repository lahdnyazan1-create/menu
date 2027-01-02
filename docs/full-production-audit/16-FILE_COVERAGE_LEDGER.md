# 16 — File Coverage Ledger

443 tracked files at `f5659a9`. Depth key: **D** = read in detail (logic traced) · **S** = inspected structurally (imports/exports/handlers skimmed + targeted reads) · **M** = metadata only (binary/generated). Every file is listed; nothing is silently omitted.

## Platform service (39) — D unless noted
`platform-service/server.mjs` D · `db.mjs` D · `relational-schema.mjs` D · `auth.mjs` D · `config.mjs` D · `backup-crypto.mjs` D · `migrations/001…007` D · `migrations/index.mjs` D · `domain/catalog.mjs` S · `domain/inventory.mjs` S · `domain/purchasing.mjs` S · `domain/recipes.mjs` S · `domain/accounting.mjs` S · `domain/vat.mjs` S · `domain/profile.mjs` S · `sync/outbox.mjs` D · `sync/order-delivery-worker.mjs` D · `sync/license-agent.mjs` D · `sync/publishing.mjs`/`publishing-agent.mjs` S · `sync/backup.mjs`/`backup-agent.mjs` S · `sync/signatures.mjs` S · `print/queue.mjs` S · `print/worker.mjs` S · `print/adapters.mjs` S · `events/event-log.mjs` S · `cert.mjs`/`provision.mjs`/`setup.mjs`/`issue-config.mjs` S

## Functions (29)
`index.js` D · `public-orders.js` D · `order-delivery-core.js` D · `publishing.js` D · `licensing.js` D · `tenant-access.js` D · `platform-functions.js` S(head+exports) · `platform-config.js` S · `monitoring.js` S · `menu-admin.js` S · `lib/*` S · `scripts/*` S (purge/repair/set-admin/sync-domain inventoried, not executed) · `package.json` D

## Browser/shared JS (107) — ops/ui views S, domain D/S as noted
`js/ops/domain/*` (operations, ledger, coa, tables, inventory-adjacent, payroll, employee-advances, payments, forecast, reports, finance-*, loyalty, import-schema, periods, reconciliation, cost-centers…) D for money paths, S for peripheral engines · `js/ops/connect/service-store.js` D · `local-transport.js` S · `event-stream.js` S · `js/ops/ui/*` + `ui/views/*` (21 screens) S · `js/ops/data/cloud-store.js` D (dead-code finding) · `local-store.js` D · `js/platform/licensing.js` D · `roles.js` D · `access-map.js` S · `catalog/plans/entitlements` S · `js/ops/core/xlsx.js` S · `self-check.mjs` D (executed)

## Desktop / tools / ops shell
`desktop/main.js` D · `desktop/server-host.mjs` D · `tenant-identity.mjs` S · `smoke-fixture.mjs` S · `tools/windows/Lamsa.iss` D · `tools/windows/build-installer.ps1` D · `tools/build-pwa.mjs` S · `ops/index.html` S · `ops/sw.js` M (generated; `pwa:check` executed) · `ops/pair.html`, `pair-code.html` S · ops styles/icons/fonts M/S

## HTML entries (12)
`index.html` S · `404.html` S · `admin/index.html` D (Features placeholder) · `manager/index.html` S · `menu-admin/index.html` S · `platform/index.html` S · `r/index.html` D (data path) · `setup/index.html` S · `local/index.html` S · `ops/index.html` S (+pair pages counted under ops)

## Config / CI / data
`package.json` D · `package-lock.json` M (dependency presence noted) · `functions/package.json` D · `firebase.json` D · `.firebaserc` D · `firestore.rules` D · `storage.rules` D · `firestore.indexes.json` D · `.gitignore` D · `.github/workflows/*.yml` (10) D/S per 08/14 · `platform-public.pem` D (PUBLIC KEY verified) · `*.cmd` (5 launchers) S · `POS Restaurant.rar 2` M (19.5 MB, metadata only) · `pos_app.rar` M (metadata only)

## Tests (96)
All 94 `tests/*.test.mjs` executed via `npm test` (536 pass; 7 files env-blocked at import — recorded by name in 08) + `tests/support/tenant-fixture.mjs` S + `tests/browser-smoke.mjs` S (not executed: jsdom absent)

## Docs (88 incl. this audit's 17 outputs)
`docs/**` + root README: inventoried and sampled as claims (14); two deep-read topics (architecture/V3, domain rules) where they intersect code paths in 04. This audit adds reports 01–17 under `docs/full-production-audit/` (also counted here as outputs, not audited inputs).

## Honest gaps in depth
UI view internals, Arabic prose docs, generated files, and RAR contents were not line-audited. Any future delta audit should re-read `server.mjs` finance/kitchen/purchase/backup ranges end-to-end (they were read across multiple passes with some truncated ranges knitted together) once P1 fixes land.
