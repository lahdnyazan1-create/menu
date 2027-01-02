# 15 — Roadmap and Remediation Plan

Ordered by dependency. Timeboxes are planning estimates for one experienced engineer, not commitments.

## Phase 0 — Correctness blockers (before any pilot) — ~1–2 weeks
1. Fix P1-01 (hoist `issueScopes`; regression test with forced count mismatch). *0.5d*
2. Fix P1-02…P1-06 branch-scope enforcement + negative tests per endpoint (payroll advance branch filter; journal/VAT/reopen scope; advance & credit scope). *3–5d*
3. Fix P1-07 ACK timing: cloud ACK after local business commit, or persisted readelivery window + restore-semantics doc/test. *2–3d*
4. Re-run full baseline on a networked machine: `npm ci`, `npm test`, `npm run test:rules`, `npm run smoke`, `npm run functions:build` (17). *0.5d*

## Phase 1 — Controlled pilot gate — ~1 week (hardware time dominates)
5. Real Windows 10/11 clean install → licence activation → POS → kitchen printer → cash drawer → shift/Z close → USB backup → restore on second PC → uninstall (data intact). Record timings/screenshots; fix SmartScreen/code-signing decision. (11)
6. LAN soak: 2 POS terminals + kitchen display + 1 printer station, 4-hour service with device drop/reconnect and IP change. (11)
7. Money-trail drill on pilot data: sale → refund/collect → journal → trial balance → VAT settlement → payroll run+pay; accountant sign-off. (04-G/H)
8. Operator runbooks: backup-media custody + encryption-key keeping, restore rehearsal by non-developer, password recovery procedure (P2-14 interim doc). *1d*

## Phase 2 — Pre-commercial hardening — ~2–4 weeks
9. Hosting exposure fix (P2-03), CSP everywhere (P2-04), loopback-session hardening (P2-05), cashier transfer permission (P2-15). *2d*
10. Wire `relationalExtraAudit()` as gate (P2-11); prune Firestore indexes (P2-10); delete/quarantine `cloud-store.js` (P2-09); remove/implement Features tab (P2-07) and AI provider option (P2-08); decide gateway scope honestly (P2-06). *3–5d*
11. Performance pass P2-16: replace full-state loads with projected queries in the hottest finance handlers; synthetic 12-month load test. *1wk*
12. Password-reset flow (P2-14); key-bootstrap cleanup (P2-13); legacy-commit removal plan (P2-12); CI: `npm ci`, rules-emulator job, installer install-proof job on Windows VM, version from tag. *3d*

## Phase 3 — Commercial readiness
13. Code-signing certificate + signed installer; support/update channel; privacy/data-processing pack for restaurants; monitoring/alerting on heartbeat absence; SLA-backed support terms.
14. Re-audit (delta) against this report: verify P1/P2 closures, re-run 11's physical checklist, then revisit the 57% readiness score (10).

## Explicit non-goals carried from the product decisions
Cloud operational storage, cross-location clustering, automatic mid-service updates, and statutory filing compliance remain out of scope; do not reintroduce them via roadmap creep.
