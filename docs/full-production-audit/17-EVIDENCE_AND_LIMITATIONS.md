# 17 — Evidence and Limitations

## What was actually executed (commit `f5659a9`, 2027-01-02)

| # | Command / check | Result | Notes |
|---|---|---|---|
| E-1 | `git status` / branch / log; `git fetch origin --no-tags`; `gh pr view 35` | Clean tree; `arena/17077b2b-menu` = `main` = `origin/main` = `f5659a9`; PR #35 **MERGED** (head `c4e9c26`, merge commit `f5659a9`) | Brief's "PR #35 open / head c4e9c26 / branch arena/99270195-menu" was superseded before the audit started — see 01 |
| E-2 | `git ls-files` inventory + extension/dir counts | 443 tracked files; counts as in 02 | Reproducible from the repo |
| E-3 | `wc -l` over js/platform-service/desktop/functions/tests | 56,207 lines sampled | 02 |
| E-4 | Private-key scan `git grep "BEGIN .*PRIVATE KEY"` | Only the bootstrap workflow's detection string + a packaging-test assertion; `platform-public.pem` header is `BEGIN PUBLIC KEY` | No secrets in tracked text |
| E-5 | `npm test` (timeout 900s) | **543 tests: 536 pass, 7 fail, exit 1, 174.6s** — all 7 failures are `ERR_MODULE_NOT_FOUND` (`jsdom` ×5 files, `node-forge` ×2 files); `node_modules` verified absent in the sandbox (`ls` + `require.resolve`). Environmental, not assertion failures | Log: `/tmp/lamsa-npm-test.log` (ephemeral, sandbox-local) |
| E-6 | `npm run check` | **Exit 0** — 15/15; self-check 563 seed invoices, trial balance/balance sheet balanced ₪67,320.42 | `js/ops/self-check.mjs` |
| E-7 | `npm run pwa:check` | **Exit 0** — 92 assets, version `6449ad4f8164` | `tools/build-pwa.mjs --check` |
| E-8 | Targeted code verification of every P1 (re-run at report time) | P1-01 TDZ: `relational-schema.mjs` `add()` closure (line ~825) writes `issueScopes` declared `const` later (~838), count-mismatch `add('documents',…)` fires first ✔. P1-02: `payroll.js:99` filters advances by `employeeId` only; `memberInBranch:77-81` empty `branchIds` ⇒ true ✔. P1-03: `server.mjs:4015` journal POST checks branch *existence* only ✔. P1-04: `:4178` VAT same pattern; `:4276` reopen no scope check ✔. P1-05: `:3631` advances pass `body.branchId` through unchecked ✔. P1-06: `:3487` customer advance/credit-apply, `sales.create` gate, no sale/branch scope check ✔. P1-07: `order-delivery-worker.mjs:113-123` ACK-after-store, cursor only on full ACK ✔ (local ticket commit is a separate later step) | Line numbers approximate where ranges are cited with `~` |
| E-9 | Hosting exposure check | `firebase.json` ignore list vs `git ls-files` root files: `POS Restaurant.rar 2`, `pos_app.rar`, `platform-public.pem`, `package-lock.json`, 5×`.cmd` tracked and **not** ignored ✔ (P2-03) | Confirmed at report time |
| E-10 | Full-state load count | `grep -c stateForServerSale` = 59 lines (58 call sites + definition); `since: 0` = 60 lines ✔ (P2-16) | 13 |

## What was inspected but not executed

- `npm run smoke` — requires `jsdom` (absent, E-5). Not run; recorded as environment-blocked.
- `npm run functions:build` — writes generated copies into `functions/platform/` (gitignored). Not run to keep the tree read-only; function logic is covered by unit tests that did execute.
- `npm run test:rules` (Firestore emulator) — requires `@firebase/rules-unit-testing` + Java emulator (absent). Static rules tests inside `npm test` did run and pass.
- Browser/Electron/desktop runs, real Windows install/uninstall, printers, LAN multi-device, live Firebase project (hosting headers, functions, Secret Manager, quotas), and any production restaurant data — **none accessed** (read-only audit mandate + sandbox limits).

## Limitations and honesty notes

1. **No real-environment verification.** Every Windows/LAN/printer/live-cloud statement in 11/12 is labelled V (code/test) or U (unverified). Scores in 03/10 already price this in; nothing is scored 100.
2. **Sandbox dependency gap.** The 7 unexecuted test files (connect-ui, devices-ui, platform-console, platform-console-saas, rules-emulator, desktop-background-server, desktop-server-host) mean UI/Electron/rules-emulator behaviour is evidenced by structure + the other 94 files, not by execution. First remediation step in 15 is a clean `npm ci` baseline.
3. **Coverage depth varies** (16). UI views, Arabic docs, generated `ops/sw.js`/`package-lock.json`, and both RAR archives were inventoried/sampled, not line-audited or extracted. RAR contents are unknown — a residual unknown for P2-03.
4. **Line numbers drift.** Citations are to `f5659a9`; any fix landing will shift them. Defect identities (IDs) are the stable reference.
5. **Preliminary items flagged as candidates** (e.g. rate-limit expiry arithmetic in 12, tables AND-permission semantics P3-06, release-notes wording in 11) were not promoted to confirmed defects — they need a targeted test/run to confirm or refute.
6. **Documentation-only output.** This audit changed no source, config, rules, workflows or data. All 17 reports are new files under `docs/full-production-audit/`. Defects remain open until fixed and re-verified per 15.
7. **Test log ephemerality.** `/tmp/lamsa-npm-test.log` lives only in the audit sandbox; the durable evidence is the counts in E-5 plus the ability to re-run `npm ci && npm test` anywhere.

## Reproducing the baseline

```bash
git checkout f5659a93b7c9c2e7d42915a928af563ce2d8e134
npm ci
npm test            # expect 543/543 on a networked machine
npm run check       # expect 15/15 exit 0
npm run pwa:check   # expect exit 0
npm run test:rules  # needs Java + emulator download
```
