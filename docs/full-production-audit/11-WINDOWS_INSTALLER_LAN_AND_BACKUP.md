# 11 — Windows Installer, LAN and Backup

Status codes: **V** verified by code+test in this audit · **U** unverified (no real environment) · **N** not implemented.

## Windows desktop & installer

| Claim | Status | Evidence |
|---|---|---|
| Electron shell, sandboxed renderer, no Node bridge | V (code) | `desktop/main.js` webPreferences; navigation locked to loopback runtime URL |
| Background service survives UI close; tray hide; quit-UI ≠ stop-service | V (code+host tests env-blocked here) | `main.js` close→hide; `server-host.mjs` detached process, `--watchdog`, runtime.json 0600, shutdown token |
| Single-instance lock; second service refused | V (code) | lock file in data dir |
| LAN TLS with local CA; cert reload on IP change; CA rotation signal | V (code), U (real LAN) | `server-host.mjs` watcher + node-forge certs; `certutil -addstore Root` for CA install |
| Inno Setup installer: fixed AppId `{7C4A2E91-…}`, x64, admin, Startup `--watchdog` shortcut, firewall 8787 private | V (script read) | `tools/windows/Lamsa.iss` |
| Uninstall keeps `%LOCALAPPDATA%\Lamsa Desktop\data` (restaurant data preserved) | V (script) | `Lamsa.iss` |
| Clean-machine install → first-run licence import → POS → print → uninstall→data-intact | **U** | CI (`build-desktop.yml`) packages + smoke-runs app, builds installer; no install proof on a retail-like PC in this audit |
| Physical receipt/kitchen printers (USB/Bluetooth/network), cash drawer kick | **U** | Print queue/adapters implemented (`platform-service/print/*`); zero hardware runs |
| Code-signed installer/exe | **N** | No signing step found in `build-desktop.yml`/ps1 — SmartScreen warnings expected |

CI uses `npm install` rather than `npm ci` (build-desktop.yml) — reproducibility nit (P3). Release-notes copy in the workflow claims “no account/subscription” while the app requires signed-licence activation — wording inconsistency to fix before publishing (candidate P3, confirm intended message).

## LAN / multi-device

Implemented and code-verified: TLS-required LAN mode (or explicit insecure flag), device-key provisioning via pairing (CA-pinned), per-device sessions, SSE with replay+gap-reset, kitchen channel re-authorisation per event. **Not verified here:** two+ real terminals, printer stations, Wi-Fi drop/reconnect behaviour, IP-change mid-service, clock skew across devices. Failover/HA between two restaurant servers: **N** (single-server by design; the restart/watchdog covers process death only).

## Backup & restore

| Aspect | Status |
|---|---|
| Local-only backups (`db.mjs` SQLite online backup + integrity + SHA-256 + sidecar meta; retention keep-7 periodic, safety backups never pruned by count) | V (code + isolated tests passed in `npm test`) |
| Optional AES-256-GCM encryption with per-backup salt/IV (`backup-crypto.mjs`) | V (code/tests) |
| Restore: verify → safety backup → close → replace → reopen → rebind workers/queue/events | V (code/tests) |
| Encrypted restore decrypts to temp plaintext file in backup dir | V (code) — crash during restore can leave plaintext residue; add secure-delete + boot-time temp sweep (P3 candidate) |
| Cloud backup upload | Disabled by design: local `cloudBackupEnabled()===false`; cloud handler HTTP 410 |
| USB/external-media drill (copy off-PC, restore on second machine) | **U** — required before pilot (10) |
| Encryption-key custody guidance for restaurant owners | **Partial** — needs a plain-language runbook (15) |
| Scheduled automatic backups | Implemented via `backup.agent` + settings; verify the retention/interval defaults on a fresh install during pilot |

## Verdict

The Windows/LAN/backup *implementation* is credible and coherent; the *proof* does not exist yet. Every “U” above is a pilot-gate item in 10/15, not a code defect.
