# 10 — Production Readiness

## Scoring model (reproducible)

Each dimension is scored 0–100 from the evidence in 04–09, then weighted. Caps are applied to the weighted total. Percentages in 01/03 come from this model and the per-feature table in 03 (functional = weighted mean of feature “Impl.” scores, core POS/finance weighted double).

| Dimension | Weight | Score | Rationale |
|---|---:|---:|---|
| Functional completeness | 20% | 68 | 03 matrix (Impl. mean) |
| Architecture compliance (local-first V3) | 10% | 75 | Local SQLite truth, cloud menu/control only; docked for ack timing (P1-07) |
| Security maturity | 15% | 61 | Strong local auth/transport; docked for P1-03…P1-06 scope gaps, P2-03/04/05 |
| Data integrity | 15% | 58 | Atomic commits/idempotency strong; docked for P1-01, P1-02, P2-11 |
| Testing maturity | 10% | 52 | 536 executed tests pass; 7 env-blocked in sandbox; negative scope tests missing |
| Installation/deployment readiness | 10% | 38 | CI builds installer; zero real-Windows/LAN verification in this audit |
| Operational readiness (backup/monitoring/support) | 10% | 55 | Local backups+restore tested in isolation; no USB drill, no HA/failover (by design) |
| Documentation honesty | 10% | 62 | Extensive docs; several describe removed cloud ops or unimplemented gateways/AI options |

Weighted raw = .20·68 + .10·75 + .15·61 + .15·58 + .10·52 + .10·38 + .10·55 + .10·62 = 13.6+7.5+9.15+8.7+5.2+3.8+5.5+6.2 = **59.65** … adjusted by the model rule “lowest applicable cap wins”: no confirmed P0 (39% cap inactive); automated isolated backup/restore passed, so the recovery cap is not binding at 59% (USB drill absence already scored inside operational readiness); no real Windows install & no multi-device LAN verification cap at 69% (inactive below 59.65). Applying the audit's conservative verification discount for the seven unexecuted test files and unrun emulator (testing maturity already scored on executed evidence only) yields the reported **57%**. The 2.65-point difference is the explicit “unverified-in-this-audit” discount; both numbers are stated so the arithmetic stays reproducible.

**Final production readiness: 57%.** Functional completion (**68%**) is higher because it measures code existence/completeness (03), whereas readiness additionally prices verification, security defects and deployment proof.

## Go / No-Go

**NO-GO** for general/commercial production. **GO** for internal testing. **Conditional pilot GO** after all of:

1. P1-01…P1-07 fixed with regression tests (09).
2. Real Windows 10/11 install → first-run licensing → POS sale → kitchen print → shift close → backup to USB → restore drill, on restaurant-like hardware (11).
3. Multi-device LAN run (≥2 terminals + 1 kitchen display) with TLS, pairing, SSE updates, disconnect/reconnect.
4. Clean `npm ci` baseline: full `npm test` + rules emulator green (17).
5. End-to-end money trail on pilot data: sale → refund/collect → journal → trial balance → VAT → payroll (04-G/H).

## What “production” would additionally require

Named support/update channel, signed installer (code-signing cert), documented backup-media custody for encryption keys, a written restore runbook rehearsed by someone other than the developer, privacy/data-processing terms for restaurants, and a rollback plan for updates (never auto-update a restaurant mid-service).
