# 01 — Executive Summary

- **Repository:** `lahdnyazan1-create/menu`
- **Audited commit:** `f5659a93b7c9c2e7d42915a928af563ce2d8e134` (merge of PR #35; PR #35 head `c4e9c2611e34ff8f89faa0aef4bff9562d370b84`)
- **Audit date:** 2027-01-02 (UTC)
- **Mode:** Read-only. No source code, configuration, rules, workflows, databases, deployments, commits, pushes or merges were performed by this audit. The only files created are the 17 reports in this directory.
- **Branch note:** The task brief named `arena/99270195-menu` / PR #35 open / head `c4e9c26`. At audit time PR #35 was already merged into `main` as `f5659a9`, and the working branch was `arena/17077b2b-menu` at the same commit. This report audits `f5659a9` and says so explicitly.

## Overall result

Lamsa is a substantially implemented local-first restaurant platform: a Node local API over SQLite with server-authoritative sales, refunds, inventory, purchasing, accounting, payroll, tables/kitchen, finance centre, backups, device pairing and Ed25519-signed licensing; plus Firebase Hosting/Functions for the electronic menu, public orders, control plane and signed sync endpoints. The architecture implemented in code is broadly the approved local-first design, and cloud operational writes have been removed (V3).

It is **not ready for general commercial production**. The main reasons are seven P1 financial/branch-isolation defects (09), the absence of a verified real Windows installation and real multi-device LAN run in this audit, and several incomplete adjacent features (online payment gateways, admin feature toggles, external AI provider).

## Headline percentages (reproducible model in 10-PRODUCTION_READINESS.md)

| Measure | Score |
|---|---:|
| Functional completion (weighted feature model) | **68%** |
| Overall production readiness (after caps) | **57%** |
| Architecture compliance | **75%** |
| Security maturity | **61%** |
| Data integrity | **58%** |
| Testing maturity | **52%** |
| Installation / deployment readiness | **38%** |

Raw weighted production readiness is 57.1%. Caps evaluated: no confirmed P0 (39% cap not triggered); automated isolated backup/restore tests passed, so the 59% recovery cap is not the binding constraint (operational USB restore is still unverified and penalised in the sub-score); no real Windows install and no multi-device LAN verification cap at 69% and are not binding below 57%. The lowest applicable cap does not raise the score; final = **57%**.

## Critical findings (P0/P1)

- **P0 confirmed: 0.** No defect was confirmed that silently corrupts data, crosses tenants, or loses orders without trace.
- **P1 confirmed: 7** — see 09-DEFECT_REGISTER.md:
  1. P1-01 Migration validation can crash with a TDZ `ReferenceError` on the count-mismatch path (`platform-service/relational-schema.mjs:825,834,838`) instead of reporting `MIGRATION_VALIDATION_FAILED`.
  2. P1-02 Payroll deducts employee advances regardless of the advance's branch, and members with empty `branchIds` are treated as belonging to every branch (`js/ops/domain/payroll.js:77-105`).
  3. P1-03 Manual journal creation does not enforce the caller's branch scope (`platform-service/server.mjs:4015-4100`).
  4. P1-04 VAT settlement and fiscal-period reopen do not enforce branch scope (`platform-service/server.mjs:4178,4276`).
  5. P1-05 Employee-advance endpoints accept an arbitrary `branchId` and perform no branch-scope check (`platform-service/server.mjs:3631`; `js/ops/domain/employee-advances.js:147-172`).
  6. P1-06 Customer advance / credit-apply paths do not scope-check the target branch/sale (`platform-service/server.mjs:3487`; `js/ops/domain/operations.js:1178-1310`).
  7. P1-07 Cloud orders are acknowledged to the cloud after inbox storage but before local business acceptance (ticket/sale commit); a restore to an older backup can therefore lose an acknowledged order (`platform-service/sync/order-delivery-worker.mjs` `runOnce`; local ack in `platform-service/server.mjs:2614-2655`).

## Main strengths

- Local-first boundary is real in code: operational stores live in per-tenant SQLite (`platform-service/db.mjs`), `/api/state` is permission- and branch-projected, legacy generic commit is disabled in production (`allowLegacyCommit=false` default), and Firestore rules deny operational collections to browsers.
- Money paths are server-authoritative: sale/refund/collect, journals, payroll, purchases and inventory compute prices, stock effects and balanced journals on the server from the local menu/state, with idempotency keys and fingerprint conflict detection.
- Security baseline is strong for a local service: device key + user session bound to device/session/device epochs, scrypt passwords, rate limits persisted in SQLite, Host/Origin/CSRF-header checks, TLS-required LAN mode, pairing codes bound to CA fingerprints, and Ed25519 tenant configs with key rotation.
- Backups are local-only by product decision in both local service (`cloudBackupEnabled() === false`) and cloud (`uploadEncryptedBackup` returns HTTP 410). Encrypted backup/restore is implemented and covered by isolated tests.
- Electronic menu correctly depends only on the published catalog (`tenants/{slug}/menu_versions/published`) and the `publicOrder` function, not on the restaurant desktop being online.

## Main weaknesses

- Branch-scope enforcement is inconsistent: several financial endpoints validate that a branch *exists* but not that the caller may act in it (P1-03…P1-06).
- Migration 007 has a latent crash in its validation-reporting path (P1-01) and `relationalExtraAudit()` is not wired as a migration/startup gate (P2-11).
- Most server operations materialise the entire tenant state (`db.state({since:0})`, 58 call sites), which will degrade as sales/journals grow (P2-16).
- Windows/LAN behaviour is implemented and unit-tested in Linux-safe ways, but this audit did **not** perform a real Windows install, uninstall, firewall, printer, or multi-device LAN verification.
- Adjacent features are incomplete: online payment gateways are a catalogue/intent model only (P2-06); the platform-admin Features tab is an explicit placeholder (P2-07); the AI view's OpenAI option has no backing function (P2-08).

## Go / No-Go recommendation

**NO-GO for general production / limited commercial deployment.**
**GO for internal testing now. Conditional GO for a controlled, single-branch pilot only after** P1-01…P1-07 are fixed and re-verified, a real Windows install + LAN multi-device run + USB backup/restore drill on restaurant-like hardware pass, and a complete end-to-end financial workflow (sale → refund/collect → shift close → journal/trial balance → payroll) is executed on that pilot data.

## Important limitations

- No production system, Firebase project, real restaurant database, Windows machine, printer, or LAN device set was accessed. Live external-service tests were skipped by design.
- `npm test` was run in a sandbox without `node_modules`: 536 passed, 7 test files failed to import (`jsdom`, `node-forge`, rules-unit-testing missing). Those seven are recorded as environmental, not product failures (08, 17).
- Binary archives (`POS Restaurant.rar 2`, `pos_app.rar`) were inventoried by metadata only; their contents were not extracted or reviewed.
- This audit creates documentation only. Defects remain open; nothing was fixed, merged or deployed.
