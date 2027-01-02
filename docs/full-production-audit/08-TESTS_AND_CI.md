# 08 — Tests and CI

## Suite inventory

94 files in `tests/*.test.mjs` (96 files incl. `support/`), 550 `test(` declarations by grep; `npm test` (`node --test tests/*.test.mjs`) executed **543 tests** in this audit. Coverage areas: domain engines (operations, ledger/COA, tables/kitchen, payroll/advances, inventory/recipes, purchasing, finance/reconciliation/periods, VAT, loyalty, reports, forecast), API/service (auth, branch ACL, state projection, devices/pairing, licensing gate, backup/restore, import, printers), migrations 001–007 incl. relational hydration/validation/rollback, cloud functions logic (public orders repricing, publishing, order delivery acks, tenant access), Firestore rules (static-analysis tests + emulator suite gated on deps), desktop/packaging (packaging content assertions, server-host, installer scripts), PWA build checks.

## Results in this audit (commit `f5659a9`, sandbox without `node_modules`)

| Command | Result |
|---|---|
| `npm test` | **536 passed, 7 failed** — all 7 are `ERR_MODULE_NOT_FOUND` at import (`jsdom`: connect-ui, devices-ui, platform-console, platform-console-saas, rules-emulator; `node-forge`: desktop-background-server, desktop-server-host). No assertion failures. Exit 1 due solely to missing devDependencies in the sandbox. |
| `npm run check` | **Pass** 15/15 (self-check: 563 seed invoices, trial balance & balance sheet balanced ₪67,320.42) |
| `npm run pwa:check` | **Pass** (92 assets, version `6449ad4f8164`) |
| `npm run smoke` | Not run — needs `jsdom` (missing here); recorded as environment-blocked, not failed (17) |
| `npm run functions:build` | Not run — writes generated copies (`functions/platform/` is gitignored); logic covered by unit tests instead |
| Rules emulator (`test:rules`) | Not run — needs `@firebase/rules-unit-testing` + Java/emulator (absent); static rules tests did run inside `npm test` |

Action required: re-run `npm ci && npm test && npm run test:rules` on a networked machine to obtain the true 543/543 baseline before any release (A-17).

## CI workflows (`.github/workflows/`, 10 files)

- `build-desktop.yml` — Windows-latest, Node 22: `npm install` (not `npm ci`), smoke fixture run, electron-packager build, Inno Setup installer build, release assets. **Gap:** no install-and-launch verification of the produced installer on a clean VM (11).
- `firebase-deploy.yml` — manual dispatch: installs, runs tests/check/pwa-check/functions-build, deploys hosting+functions+rules, then live-checks `/`, `/ops/`, SW, manifest, `/platform/` + CSP header presence.
- `bootstrap-functions.yml` — one-time secret/function bootstrap; contains the repo's only private-key-shaped grep guard (detection string, not a key).
- Remaining workflows are repo-maintenance/deploy helpers; none runs the rules emulator in CI as far as inspected — add it (A-17).

## Honest coverage assessment

- **Strong:** migration 007 happy paths + rollback, backup/restore on temp DBs, idempotency/fingerprint conflicts, branch-scope projections, public-order repricing, kitchen/print queue logic, payroll journal shapes.
- **Missing/weak:** the P1-01 TDZ path (count-mismatch) has no test — the bug survived because happy-path migrations never call `add('documents',…)` early; cross-branch payroll/advance/journal negative tests (P1-02…P1-06) don't exist; real Windows/Electron run, real printers, real LAN multi-device, real Firebase project, load/soak, and upgrade-from-production-data tests are absent by environment, not by code.
- Test fixtures are isolated temp dirs/DBs (`tests/support/tenant-fixture.mjs`) — no test touches a real tenant DB.
