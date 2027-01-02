# 07 — Security and Permissions

Scope: authentication, authorization, tenant/branch isolation, transport, secrets, cloud rules/functions, privacy. Method: code trace of every auth boundary (05) plus `firestore.rules`/`storage.rules`/`firebase.json` review.

## What is implemented well

- **Local credentials:** scrypt (N=16384,r=8,p=1), password floor 10 chars, per-user salt; session tokens are HMAC-SHA256 (server secret in DB), expiry 12h, bound to `uid + deviceId + sessionEpoch + deviceKeyEpoch`; password change/role change/branch change/disable all bump epochs or delete sessions so old tokens die immediately.
- **Devices:** SHA-256-hashed device keys, revocable + rotatable, plan device limits enforced at pairing/claim, per-device fingerprint logged in audit.
- **Rate limiting (persisted in SQLite):** login 6/15min per email + 40/15min per IP; pairing 8-digit code, 10-min TTL, single-use, rate-limited claim, and **CA + CA-key fingerprint pinning** for LAN claims (a rogue LAN responder cannot mint a trusted session).
- **Transport hardening (local):** loopback-only default; LAN requires TLS (local CA) or explicit insecure flag; Host allow-list (rebinding), Origin allow-list, `x-lamsa-client` custom header + JSON content-type on mutations (CSRF), traversal-safe static serving with extension allow-list, CSP + `X-Content-Type-Options` + frame denial on served HTML.
- **Authorization (server-side, deny-by-default):** every route checks a named permission before dispatch; `/api/state` additionally projects stores per permission (`STATE_STORE_POLICIES`), filters by caller's branch scope, and redacts cost/profit fields without `reports`/`accounting` rights. Cloud operational writes from browsers are denied by Firestore rules; functions re-check membership/claims/permission (`tenant-access.js`).
- **Licensing integrity:** Ed25519-signed tenant configs verified locally with shipped public keys, key rotation table, `tenantId` binding, stale-`issuedAt` rejection; revocation ⇒ read-only (writes refused) without deleting data.
- **Secrets:** no private keys in the repo (02). Cloud secrets via Secret Manager; local DB holds only hashes/HMACs; backups optionally AES-256-GCM with per-backup salt/IV stored in sidecar metadata (key custody is the operator's — see 11).
- **Hosting headers:** global `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, HSTS 180d; CSP on `/ops/**`.

## Findings

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| P1-03 | P1 | Manual journal endpoint does not branch-scope the caller; any `accounting.journal` holder can post journals whose lines reference another branch's accounts/cost centre | `server.mjs` POST `/api/v1/journals` (~4015–4100) vs sales pattern |
| P1-04 | P1 | VAT settlement + fiscal-period reopen lack branch-scope checks | `server.mjs:4178`, `:4276` |
| P1-05 | P1 | Advance create/pay accept arbitrary `branchId` without scope check | `server.mjs:3631`; `employee-advances.js:147-172` stores unchecked branch |
| P1-06 | P1 | Customer advance / credit-apply do not scope-check target branch/sale | `server.mjs:3487`; `operations.js:1178-1310` |
| P1-02 | P1 | Payroll deducts advances across branches; empty `branchIds` means "all branches" in `memberInBranch` | `payroll.js:77-105`; `employee-advances.js:149,172` |
| P2-03 | P2 | Firebase Hosting serves repo-root files not in the ignore list (RAR archives, `platform-public.pem`, `package-lock.json`, `.cmd` launchers) at predictable URLs | `firebase.json` `public:"."` ignores vs tracked root files |
| P2-04 | P2 | CSP is set only for `/ops/**`; `/r/**`, `/admin/**`, `/platform/**`, `/manager/**` rely on defaults | `firebase.json` headers |
| P2-05 | P2 | Loopback desktop auto-session mints an owner session for same-machine callers | `server.mjs` `/api/local/session` (~1721/1932) — acceptable for single-PC model, document the threat boundary |
| P2-12 | P2 | Legacy `/api/commit` exists behind `allowLegacyCommit`; ensure packaged builds never enable it | `db.mjs`/`server.mjs` legacy path; grep in 04 |
| P2-13 | P2 | Two public keys (`platform-public.pem` file + inline list) invite bootstrap confusion; `keys.indexOf` dup detection in `verifyTenantConfigWithKeys` preliminary-misreports duplicates | `config.mjs`; root pem |
| P2-14 | P2 | No password-reset/recovery flow; recovery is manual DB/owner action | auth routes inventory (05) |
| P2-15 | P2 | Cashier role includes `finance.transfers.create` | `js/platform/roles.js` |
| P3-07 | P3 | Public `publicOrder` accepts any Origin by design (CORS `*` with server repricing + rate limits) — acceptable, keep abuse monitoring | `functions/public-orders.js` |

## Tenant isolation verdict

Cross-tenant leakage: **none found.** Cloud functions bind every operation to the authenticated tenant/member or to an HMAC-verified tenant claim; the local service is per-tenant-file; published-menu reads are the only intentionally public tenant surface and contain only the published catalog + public profile. Cross-branch isolation is **mostly** enforced (state projection, sales, tables, purchases, inventory) but fails on the five P1 financial paths above — these are privilege-escalation-within-tenant defects, not cross-tenant breaches.

## Privacy

Local-first means operational/customer data does not leave the restaurant except: published menu catalog, online orders (customer-entered), signed licensing heartbeats, and monitoring heartbeats. No analytics/advertising SDKs were found in the traced frontend code. Data-processing documentation for restaurants (customer names/phones in orders) remains an operator/legal task (11).
