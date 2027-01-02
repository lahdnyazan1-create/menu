# 12 — Cloud, Firebase and Electronic Menu

## Deployment surface (`firebase.json`, project `lamsa-menu`)

Hosting `public: "."` with a long ignore list (gaps: P2-03), SPA rewrite `/r/** → /r/index.html`, functions Node 22. Headers: global nosniff/no-referrer/frame-deny/HSTS; CSP only on `/ops/**` (P2-04). `.firebaserc` pins `lamsa-menu`.

## Firestore rules (`firestore.rules`)

- Platform collections (`tenants`, `plans`, `licenses`, `platform/*`): platform-admin read (custom claim `platformAdmin` + active user doc), writes server-only.
- Tenant operational collections (`sales`, `journals`, `inventory`, …): **browser deny-all read/write** — the V3 local-first boundary is enforced by rules, not convention.
- Menu catalog (`categories`/`products`): readable when tenant is active (public-menu compatibility through the published doc is the intended path; preliminary draft-exposure question noted in 07 — confirm no draft fields leak via these collections in the published-site data path).
- `menu_versions/published` + `public/profile`: public read by design (electronic menu).
- `orders`: deny-all to clients (functions only).

## Storage rules (`storage.rules`)

Public read only `tenants/{id}/products/*` + `branding/*`; writes require member + `menu.manage` (or platform admin), image MIME, <6 MB; `backups/**` deny-all; other tenant paths member-read / `settings.manage`-write.

## Indexes (`firestore.indexes.json`, 13)

Menu/control-plane queries are covered; operational-collection indexes are stale post-V3 (P2-10) — harmless but deploy-noise.

## Functions security posture

58 exports (05). Pattern is consistent: `tenant-access.js` resolves tenant (platform doc → legacy fallback) and actor (Firebase user doc; platformAdmin from claim *or* user doc — confirm claim-only is not required by any sensitive callable), then `authorizeTenant` checks feature/license/permission server-side before work. Signed endpoints (`publishMenu`, `orderDelivery`, `licenseStatus`, `monitoringHeartbeat`) verify HMAC + tenant match + timestamp window + nonce where applicable. `publicOrder` re-prices from the published catalog only (client totals ignored), caps payload/items/qty/extras, rate-limits by slug+IP-hash, and creates idempotently in a transaction. Rate-limit expiry arithmetic (`windowSeconds*2000` candidate noted during inspection) should be re-checked with a targeted unit test (P3 candidate, 17 follow-ups).

## Electronic menu (`r/index.html`)

Reads only the published catalog + public profile; renders categories/products/variants/extras/branding + template/QR surfaces; ordering posts to `publicOrder`. Menu availability is independent of the restaurant desktop (correct V3 behaviour). Custom-domain/SEO depth is documentation-driven; not live-verified here.

## Control plane licensing flow

`platformIssueConfig` → Ed25519 `signTenantConfig` (Secret Manager key) → local verify (`config.mjs`, rotation-aware) → entitlements in `js/platform/licensing.js` (trial/grace 0–120d/active/expired/suspended). Daily agent refresh + revocation ⇒ local read-only. Expiry never deletes restaurant data. Bootstrap ambiguity between the shipped `platform-public.pem` and inline keys is P2-13.

## Not verified (no live project access)

Rules emulator run, real hosting header responses, real function invocations, Secret Manager contents, quota/cost behaviour, custom domain/TLS. `firebase-deploy.yml` live-checks headers/paths post-deploy, which partially compensates.
