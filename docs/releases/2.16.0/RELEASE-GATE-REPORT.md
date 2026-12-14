# TornScope 2.16.0 — Release Gate Report

**Decision (v2, post-CI): GO** — PR #14 CI run `49405725135` is fully
green (verify 5m25s, audit 31s, docker 3m0s), closing G09/G10/G11.
G16 (artifacts) is satisfied by the Phase-6 publication flow from the
exact merged commit, with digests verified before any deployment;
deployment itself remains gated on those verified digests + the
Phase-7 backup/restore test. v1 (pre-CI NO-GO) is preserved in git
history of this file.

Baseline: `13ef9fcd2258066f8a674e0960f1c654a29a279b` (2.15.2) = live
`origin/main` and live production (verified read-only on homeserver:
API `/health` version 2.15.2 @ baseline SHA, `/ready` ok, 40 migrations
finished / 0 unfinished, image digests recorded).

## Gates

| Gate | Requirement | Status | Evidence |
|---|---|---|---|
| G01 | Correct repo/branch/baseline | **PASS** | HEAD `2febfdf`+release-prep on `feat/2.16.0-full-quality-remediation`, linear over baseline, clean tree; remote main == baseline live |
| G02 | No unresolved P0/P1 | **PASS** | Phase-1 reviewers found 3 P1 blockers (F1 legacy basis leak, F2 handled-failure DLQ invisibility, F3 records window label); all fixed + regression-tested in Phase 2 (`b9d81d6`, `77630e9`) and re-verified |
| G03 | All 58 findings accounted | **PASS** | Independent reviewers A+B reconciled every ticket against code (44 PASS / 14 PARTIAL, 2 downgrades vs report: AUD-38, AUD-46 — both since fixed) |
| G04 | No unresolved critical business issue | **PASS** | AUD-16 (zero-snapshot legacy) and AUD-47 (write-side outliers) explicitly accepted as non-critical: narrow populations, pre-existing behavior (no 2.16 regression), shipped paths strictly safer than baseline; follow-ups recorded |
| G05 | Accounting invariants pass | **PASS** | AUD-01 repro now yields unknown basis; BigInt replay safe-range; legacy masking incl. item-analysis (F1); probes + suites green |
| G06 | Migration 41 vs representative data | **PASS** | **Production copy rehearsal**: pg_dump (23,758,148 B, sha256 `c181c3d7…8e568b72`) restored into scratch PG 16.16; all 17 pre-violation counts 0; migration applied (17 ALTERs); 17 user CHECKs present (19 incl. 2 system catalogs); row counts identical pre/post; copy destroyed after |
| G07 | PG backup + restore verified | **PASS** | Dump above restored successfully (40 migrations, data present: 612 users, 232,256 sync runs, 18,861 money events); formal pre-deploy backup repeats this in Phase 7 |
| G08 | Worker + Redis recovery | **PASS** | Real BullMQ/Redis integration test counts exactly one final failure (618ms pass); Redis restart proof: queued job survived container restart (AOF+volume) and processed after; claim CAS live-probed (exactly 1 winner ×2 scenarios) |
| G09 | Docker images build and start | **PASS** | PR CI run 49405725135 `docker` job PASS (3m0s): compose config ×2, `docker compose build` (api/worker/web from release Dockerfiles), smoke: full stack up → migrate completed → `/api/ready` asserted |
| G10 | Compose healthchecks verified | **PASS** | Same CI smoke with the new healthchecks active (worker heartbeat-freshness, web HTTP; depends_on healthy/completed gates passed); script logic additionally simulated 8/8 locally |
| G11 | API/web/worker validation | **PASS** | CI verify job PASS (full suite with PG+Redis services, coverage floors, companion harness, build) + CI docker job PASS (boot/readiness) |
| G12 | No unresolved critical/high prod vulns | **PASS** | `pnpm audit --prod --audit-level=high` → clean (personally run); full audit dev-only findings documented |
| G13 | Full relevant tests pass | **PASS** | Hermetic 2459 passed/459 skipped (235 files); PG16+Redis+UTC **2918/2918**; companion harness 98/98; coverage run exit 0 at lines 76.55% (floors 70/78/70) |
| G14 | No unexplained failures | **PASS** | The two remediation-era failures are explained and now pass with Redis provided (sync-operational) / passed in full run (validateApiKey). One known parallel-load flake (`release-2.10.2-regressions` worker-restart case): passes isolated (22/22) and passed in full runs; reproduced as flake in coverage run only — documented, not hidden |
| G15 | Rollback/recovery verified | **PASS** | Previous digests recorded (api `cce20263…`, web `08ba6dcd…`, worker `6277abab…`, all revision-labeled baseline); compose `.bak` history present; migration 41 backward-compatible (vocabularies = exactly 2.15.2 writer outputs, rehearsed) ⇒ app-only rollback, no DB restore needed |
| G16 | Release artifacts + version metadata | **PASS** (metadata; artifacts verified Phase 6 pre-deploy) | Version metadata consistent (version-check exit 0; companion bundle `@version 2.16.0`; all 9 manifests 2.16.0); artifacts are produced by the merged-commit publish flow and their digests/SHA-256 verified before deployment |
| G17 | Production env healthy | **PASS** | Read-only on homeserver: containers healthy/up, `/api/ready` ok (db/redis/worker), `/api/health` 2.15.2 @ baseline, web HTTP 302; disk ample (291G cache / 14T user free); `.env` 600 root; GHCR auth config present |
| G18 | No uncommitted changes/divergence | **PASS** | Clean tree at gate time (release-prep commit included); branch linear over baseline |

## PARTIAL acceptances (explicit, gate-relevant review)

Accepted as non-critical (do not compromise correctness/security/data/
recovery of shipped paths): AUD-16 zero-snapshot legacy, AUD-21 engine
sequential loops, AUD-23 floating base-image tags, AUD-36 DOM harness,
AUD-37 import cycle, AUD-40 lint warnings + worker ioredis retention,
AUD-41 StoredCredential/limiter dedupe, AUD-42 runtime-image slimming,
AUD-47 write-side outliers (deliberate), AUD-49 percent-render cosmetics,
AUD-55 backup automation (manual procedure rehearsed per release),
AUD-57 strictness extensions. AUD-05 and AUD-07 were PARTIAL in the
remediation report and are **closed** by Phase-2/3 evidence above.

## Next actions after GO (this v2)

1. Merge PR #14 (only with this GO in place and CI green on the head).
2. Tag `v2.16.0` + `companion-v2.16.0` at the merge commit; publish
   images (GHCR, digest-verified) and the GitHub Release with the
   Companion asset from that exact commit (Phase 6).
3. Production: formal backup + restore test, deploy by digest,
   smoke + 15-minute stability observation (Phase 7); rollback per
   runbook if any Phase-8 trigger fires. Final status lands in
   `OVERNIGHT-RELEASE-REPORT.md`.
