# 06 — Database and Migrations

Engine: SQLite via `node:sqlite` in `platform-service/db.mjs`, one file per tenant (`%LOCALAPPDATA%\Lamsa Desktop\data\<tenant>\lamsa.db` via server-host dir resolution; `./data` in dev). Pragmas: WAL, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`. `SCHEMA_VERSION = 6` is the `docs`-era schema marker; relational migration 7 is tracked in `schema_migrations`.

## Schema

- **Pre-007:** `docs(store,id,body)` + `ops_log(token,fingerprint,result)` idempotency ledger, `users`, `sessions`, `devices`, `device_keys`, `meta_json`, `app_state`, `rate_limits`, `inbox`/`outbox_jobs`, `pending_cloud_orders`, `event_log`, `kitchen_print_jobs`, metrics/audit tables.
- **Migration 007 (`platform-service/relational-schema.mjs`, `migrations/007`), 39 store tables** via `entry(name, pk, indexed, columns)`:
  `tenant`, `settings`, `branches`, `users`, `roles`, `products`, `categories`, `product_variants`, `product_extras`, `fees`, `zones`, `customers`, `customer_groups`, `suppliers`, `purchase_orders`, `purchase_order_lines`, `supplier_prepayments`, `items`, `inventory_levels`, `stock_moves`, `recipes`, `recipe_lines`, `sales`, `sale_lines`, `sale_payments`, `refunds`, `receivables`, `sessions` (shifts), `cash_movements`, `shifts`, `dining_zones`, `dining_tables`, `table_sessions`, `kitchen_tickets`, `reservations`, `journals`, `journal_lines`, `financial_accounts`, `bank_accounts`, `reconciliations`, `cost_centers`, `employees`, `employee_advances`, `payroll_runs`, `payroll_lines`, `coupons`, `customer_coupon_uses`, `deliveries`, `drivers`, `delivery_zones`, `audit_log`, `online_order_inbox`, `print_jobs`, `outbox_jobs`, `loyalty_transactions` (child/extra tables follow the same pattern). plus `app_state` (settings/tenant), `record_extra` (non-column fields), `record_nulls` (explicit-null marker), `record_version_meta`.
- **`docs` becomes a read-only VIEW** (`SELECT store,id,body FROM <store tables> UNION…` hydration): `writeDoc` decomposes a document into the store table + typed child rows (arrays of line objects decompose into child tables, scalar arrays become `json` columns), preserves unmapped fields in `record_extra`, and records explicit nulls so `readDoc` reconstructs the exact original document. Writes to a relational store replace child rows atomically in one transaction.
- **Indexes:** `docs_store_id`, `ops_log_token`, `inbox_cloud_id` UNIQUE, `outbox_kind_fingerprint`, `event_log_cursor`, plus per-store indexed columns declared in `entry(...)`; FK constraints declared `ON DELETE RESTRICT` for parent stores. 13 Firestore composite indexes live separately in `firestore.indexes.json` (P2-10).

## Migrations 001–007 (all idempotent, wrapped in `BEGIN IMMEDIATE`…`COMMIT`, numbered in `schema_migrations`)

| # | Content | Notes |
|---|---|---|
| 001 | Base tables/indexes/triggers | `docs`, ops_log, users/devices/meta |
| 002 | `online_order_inbox` (cloud order staging) | UNIQUE cloud_id |
| 003 | `outbox_jobs` + fingerprint dedupe | retry bookkeeping |
| 004 | `event_log` + `kitchen_print_jobs` | SSE replay + kitchen printing |
| 005 | `users.branch_ids` JSON column | per-user branch scoping |
| 006 | Rate-limit/metrics hardening | persisted counters |
| 007 | Relational core: 39 store tables, child decomposition, `docs`→VIEW, backfill from existing docs, strict `validateMigration` | See findings below |

Pre-migration safety: `VACUUM INTO` snapshot to `backups/pre-migration-v{n}-…`, keep 5, verified by `PRAGMA integrity_check` + SHA-256 before proceeding. Downgrade protection: refuses to open a DB whose schema version is newer than the binary. Rollback: a failed migration restores the snapshot file and rethrows (`restoreSnapshot`). Verified by tests incl. concurrent-migration and integrity cases (08).

## Validation (`validateMigration`)

Per-document canonical-JSON equality between source `docs` and hydrated relational reads, `record_extra` completeness, counts per store, and business totals: sales count/`totalMinor` sums, journal debit=credit sums (per journal in `validateJournalInput` + aggregate in migration), stock-move balance consistency, FK integrity (`PRAGMA foreign_key_check`). Any mismatch aborts with `MIGRATION_VALIDATION_FAILED` — **except** P1-01: the count-mismatch branch calls `add()` before `issueScopes` is initialised (TDZ), so that specific failure crashes with `ReferenceError` instead of the typed error. `relationalExtraAudit()` (P2-11) exists and is tested but is not invoked as a gate during migration/startup.

## Transaction & concurrency model

Single-process, `BEGIN IMMEDIATE` for mutations; `applyCommit` executes domain diffs + `ops_log` insert atomically (same token+fingerprint ⇒ replay original result; different fingerprint ⇒ 409-style conflict surfaced to the client). Readers use WAL snapshots. There is no multi-process writer: the desktop host enforces a single-instance lock file, and a second local service on the same data dir is refused. Cross-branch/location clustering is out of scope by design (local-first, single restaurant server).

## Data-integrity findings

- Strong: atomic commits, balanced journals enforced in domain (`invalidJournal`/`validateJournalInput`), stock moves appended for every stock change, idempotency+fingerprint on financial mutations, FK RESTRICT, integrity-checked backups.
- Weak: P1-01 validation crash path; P2-11 extra-audit not gating; full-state loads (`db.state({since:0})`, 58 call sites) make per-request cost grow with history (13); `docs` VIEW hydration cost on cold start grows with tenant size (unmeasured at restaurant scale).
- No silent `catch`-and-continue around commit paths was found in the traced financial routes; errors surface as typed domain errors or HTTP 4xx/5xx with audit rows.
