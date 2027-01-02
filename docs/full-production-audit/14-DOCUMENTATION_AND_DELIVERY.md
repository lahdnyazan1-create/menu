# 14 — Documentation and Delivery

## Documentation inventory (88 Markdown files)

`docs/` (73) is extensive Arabic-first product/engineering documentation (architecture/V3 decisions, POS, accounting, payroll, kitchen, delivery, licensing, backup, deployment), plus 14 files under `docs/product-excellence/` and the root README. Quality is high for intent and domain rules; several documents still describe the removed cloud-operational model or unimplemented gateways/AI-provider options — those were treated as claims and checked against code (04–07). Where docs and code disagree, this audit follows code and flags the doc.

| Doc area | Verdict |
|---|---|
| Local-first/V3 architecture | Accurate vs code (04-M/R/S) |
| Accounting/payroll domain rules | Accurate; branch-scope gaps (P1-02…P1-06) are code bugs, not doc promises |
| Backup/restore runbooks | Present; USB drill + key-custody plain-language guide still needed (11) |
| Payment gateways | Docs/UI overstate integration (P2-06) |
| AI assistant | Docs/UI overstate external provider (P2-08) |
| Windows install/support | Installer script accurate; end-user install/uninstall/printer guides need a real-machine pass (11) |
| This audit | 17 reports in `docs/full-production-audit/` (01–17 + this file chain) |

## Delivery / CI-CD

- `build-desktop.yml`: Windows build + smoke fixture + Inno Setup; uses `npm install` (prefer `npm ci`), no code-signing, release-notes wording mismatch (11).
- `firebase-deploy.yml`: manual dispatch, full local verification chain (test/check/pwa/functions-build) then deploy + live header/path checks — good practice.
- `bootstrap-functions.yml`: one-time bootstrap with a private-key grep guard.
- No rules-emulator job in CI (17); add `npm ci && npm run test:rules` on a Java-capable runner.
- Versioning: package `3.0.0` hardcoded in workflow (11) — tie to git tag.

## Repository hygiene

Two RAR archives and the public key at repo root are deploy-surface hazards (P2-03) and repo bloat; move to release assets/LFS or delete from the tree. `.gitignore` already excludes DBs/backups/secrets (`*.pem` except the tracked public key, `*serviceAccount*.json`, `functions/.env*`, `functions/platform/`, `platform-service/data/`).

## What a buyer/operator should trust

Trust the code-traced behaviour in 04–07 and the test evidence in 08. Treat marketing-level claims (gateways, AI provider, HA) as roadmap until P2-06/P2-08 close.
