# 09 — Defect Register

Severity: **P0** blocker (data loss/corruption, cross-tenant breach, cannot operate) · **P1** critical financial/security correctness · **P2** major · **P3** minor · **P4** cosmetic. Status: all **Open** (this audit fixes nothing). “Verified” = confirmed in code at `f5659a9` during this audit.

| ID | Sev | Title | Location | Impact | Fix direction |
|---|---|---|---|---|---|
| P1-01 | P1 | Migration validation TDZ crash on count-mismatch path | `platform-service/relational-schema.mjs:825,834,838` | `add()` writes `issueScopes` before its `const` executes ⇒ `ReferenceError` masks `MIGRATION_VALIDATION_FAILED`; failed 007 on a real tenant crashes opaquely instead of rolling back cleanly with a typed error | Hoist `issueScopes` initialisation above first `add()` call; add regression test forcing a count mismatch |
| P1-02 | P1 | Payroll deducts advances from other branches; empty `branchIds` = all branches | `js/ops/domain/payroll.js:77-105`; `employee-advances.js:149,172` | Branch A payroll run deducts an advance paid by Branch B; multi-branch payroll misstated | Filter advances by `advance.branchId === run.branchId`; treat empty `branchIds` as primary-branch-only except owners |
| P1-03 | P1 | Manual journal creation lacks branch-scope enforcement | `platform-service/server.mjs` POST `/api/v1/journals` (~4015–4100) | `accounting.journal` holder posts into other branches' accounts/centres | Apply `assertBranchScope` to every line's branch/account mapping like sales |
| P1-04 | P1 | VAT settlement & fiscal reopen lack branch-scope checks | `server.mjs:4178` (`accounting.vat`), `:4276` (`settings.manage`) | Cross-branch VAT posting / period reopen by branch-limited accountant | Scope-check branch param; forbid all-branch postings unless scope is all |
| P1-05 | P1 | Advance endpoints accept arbitrary `branchId` | `server.mjs:3631`; `employee-advances.js:147-172` | Advance created/paid in a branch the caller cannot access | Validate `branchId ∈ caller scope` on create and approve/pay |
| P1-06 | P1 | Customer advance / credit-apply lack branch/sale scope checks | `server.mjs:3487`; `operations.js:1178-1310` | Cashier of Branch A applies credit against Branch B sale/receivable | Scope-check target customer advance's branch and sale's branch |
| P1-07 | P1 | Cloud order ACK at inbox ingestion, before local business commit | `platform-service/sync/order-delivery-worker.mjs` (`runOnce`); local ack `server.mjs:2614-2655` | Restore to pre-ack backup loses an order the cloud believes delivered; no cloud redelivery | ACK cloud only after ticket/sale commit (or persist inbox in the same backup domain + redelivery window); document restore semantics |
| P2-03 | P2 | Hosting exposes non-ignore-listed root files (RARs, pem, lockfile, .cmd) | `firebase.json` | Public download surface; information disclosure | Move hosting `public` to an allow-listed dir or extend `ignore`; remove RARs from repo root |
| P2-04 | P2 | CSP only on `/ops/**` | `firebase.json` headers | XSS blast radius on `/r`, `/admin`, `/platform` | Add restrictive CSP per surface (public menu needs its own policy) |
| P2-05 | P2 | Loopback auto-owner session | `server.mjs` `/api/local/session` | Any same-machine process gets owner session; wrong on shared PCs | Gate behind desktop-launched token or single-user opt-in flag |
| P2-06 | P2 | Payment gateways not integrated (catalogue/intent model only) | `js/ops/domain/payments.js` | “Online payments” claim exceeds implementation | Wire a provider (charge/webhook/refund) or remove claim from UI/docs |
| P2-07 | P2 | Platform-admin Features tab placeholder | `admin/index.html` (~700–713) | Per-tenant feature toggles not operable there (covered in platform console instead) | Implement or remove the tab |
| P2-08 | P2 | AI view offers OpenAI-via-Cloud-Function with no backing function | `js/ops/ui/views/ai.js`; `forecast.js` is local-rules | Misleading capability; dead option | Implement function or remove option |
| P2-09 | P2 | Legacy `cloud-store.js` dead code still references removed ops | `js/ops/data/cloud-store.js` | Maintenance trap; accidental reactivation risk | Delete or quarantine with hard runtime guard |
| P2-10 | P2 | Firestore indexes retain operational collections no longer used post-V3 | `firestore.indexes.json` (13) | Deploy drift; wasted quota | Prune to menu/control-plane reality |
| P2-11 | P2 | `relationalExtraAudit()` not wired as migration/startup gate | `relational-schema.mjs:1085` | Extra-field loss could pass silently on future schema edits | Call in 007 validation and startup self-check |
| P2-12 | P2 | Legacy commit path behind flag; packaging must never enable it | `db.mjs`/`server.mjs` | If enabled, bypasses v1 permission/idempotency model | Assert flag false in packaging tests; remove path in next major |
| P2-13 | P2 | Key-bootstrap ambiguity (pem file vs inline keys); dup-key detection preliminary | `config.mjs` | Operator confusion; misreported rotation errors | Single source of truth + correct dup handling |
| P2-14 | P2 | No password reset flow | auth routes | Locked-out restaurant needs manual DB surgery | Owner-initiated reset (in-person, audited) |
| P2-15 | P2 | Cashier role holds `finance.transfers.create` | `js/platform/roles.js` | Segregation-of-duties weakness | Remove from cashier; keep in accountant/manager |
| P2-16 | P2 | Full-state loads per request (58 sites) | `platform-service/server.mjs` | Latency/memory growth with history | Paged/projected queries per handler (13) |
| P3-01 | P3 | `keyIndex` in signed config is cosmetic/misleading | `config.mjs` | Operator confusion during rotation | Document or drop |
| P3-06 | P3 | Table settle requires *all* listed permissions (AND) | `server.mjs` tables actions | Waiter-only role cannot settle; confirm dual-control intent | Make permission spec explicit per action |

No P0 was confirmed. P1-01…P1-07 must be fixed and re-verified before commercial pilot (01, 10, 15).
