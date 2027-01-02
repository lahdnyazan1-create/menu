# 13 — Performance, Reliability and Scalability

Method: code-path analysis (query shapes, load patterns, transaction scope) — no load testing was performed (no production data, no multi-device rig here).

## Performance findings

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| P2-16 | P2 | ~58 handlers load the entire tenant state (`db.state({since:0})` → `stateForServerSale`) per request, incl. finance reads that need one aggregate | `platform-service/server.mjs` grep count |
| P3-08 | P3 | Inbox listing materialises ≤10,000 rows then filters in memory | `server.mjs` inbox GET |
| P3-09 | P3 | `/api/state` full-sync path returns paged docs (≤1000) but cold hydration of the 007 VIEW grows with tenant history | `db.mjs state()`; `relational-schema.mjs` hydration |
| P3-10 | P3 | Hand-written XLSX writer builds the whole workbook in memory | `js/ops/core/xlsx.js` |

Mitigations already present: paged state sync (`since` cursors), indexed relational child tables post-007, SQLite WAL, domain computations bounded to the loaded state (no N+1 SQL), SSE instead of polling for kitchen/tables.

## Reliability findings

- **Commit atomicity:** single `BEGIN IMMEDIATE` per mutation incl. idempotency `ops_log`; crash mid-commit ⇒ rollback, retry with same token is safe.
- **Outbox/workers:** fingerprint dedupe, maxAttempts 8 with exponential backoff, stale-job recovery; order-delivery cursor advances only on full-page ACK (poison entry blocks progress — visible stall, not silent loss; pair with P1-07 fix).
- **Print queue:** enqueue-after-commit, retry/backoff, branch-safe 404s on retry/cancel; printer absence does not block sales by design (operational risk to train: "sold ≠ printed" states must be surfaced in UI — partially done via job states).
- **SSE:** heartbeat 15s, `Last-Event-Id` replay, gap ⇒ `reset` snapshot; per-event re-authorisation closes revoked sessions.
- **Backups:** online SQLite backup + integrity + SHA-256 verify; safety backup precedes restore; keep-7 rotation.
- **Process supervision:** Electron watchdog with restart cap/backoff (11); single-instance lock prevents split-brain writers.
- **No HA/failover** between servers (by design, single restaurant server). Recovery = backup restore to spare PC; RTO depends on the unverified USB drill (11).

## Scalability verdict

Per-tenant single-server is the architecture; the ceilings are (a) full-state loads (P2-16) as sales/journal history grows into hundreds of thousands of rows, and (b) whole-document child replacement on hot stores. A single busy restaurant (few thousand sales/day) is plausibly fine for years if P2-16 is addressed incrementally (projected per-handler queries instead of full-state materialisation); multi-branch central reporting beyond the local server is out of scope. Load/soak testing with synthetic 12-month data is a pilot-phase task (15), not evidenced today.
