# TornScope 2.16.0 — Overnight Release Report

## A. Executive decision

- **Decision: GO** (gate report v2, `docs/releases/2.16.0/RELEASE-GATE-REPORT.md` + `.json` — 18/18 gates PASS)
- **Release completed: yes** — PR #14 merged, tags pushed, GHCR images published by CI, GitHub Releases published (main + Companion), Companion asset attached to both.
- **Production deployed: yes** — 2.16.0 live on homeserver (all containers healthy, smoke green, 16-minute stability observation clean).
- **Rollback performed: no** — no Phase-8 trigger fired.

One infrastructure deviation, handled transparently (see §E/G): the
host's stored GHCR pull credential lost package access (manifest pulls
return 403 for every tag, including the previously-working 2.15.2).
CI published the images successfully; production was therefore deployed
from images **built on the host from the exact merged commit**
(the repository's own `scripts/deploy-prod.sh` default path), tagged
identically. Refreshing the host PAT (needs `read:packages`) is an
operator follow-up (see §G) — it does not affect the running release.

## B. Code and Git

| Item | Value |
|---|---|
| Baseline | `13ef9fcd2258066f8a674e0960f1c654a29a279b` (2.15.2 = production = `origin/main` at start, live-verified) |
| Implementation branch | `feat/2.16.0-full-quality-remediation` (worktree `/home/node/work/tornscope-2160`) |
| PR | #14 — https://github.com/Cyxno/tornscope/pull/14 (MERGED) |
| Merge commit (main HEAD, release source) | `9eee32b3e798ada3591775a88c01315d674f214a` |
| Commits baseline→merge | 21 (incl. merge commit) |
| Files changed | 238 (+15,184 / −5,937) |
| CI evidence | Run `49405725135` (pre-merge head): verify PASS 5m25s · audit PASS 31s · docker PASS 3m0s. Run `49407598985` (gate-v2 head): verify PASS 4m50s · audit PASS 15s · docker PASS 2m54s. Publish-images run `49409199873`: PASS. Companion publish `49411515172`: PASS. GitHub Release `49411520981`: PASS |

## C. Audit reconciliation

Final status over AUD-01…AUD-58 (independent Phase-1 review by two
reviewers against code+tests, then Phase-2 closures):

- **44 PASS** as in the remediation report, **plus AUD-05 raised to PASS**
  (real BullMQ/Redis integration test: exactly one counted final failure,
  persisted; handled-failure counting fixed — F2) **and AUD-07 raised to
  PASS** (forced Redis restart proof: queued job survived via AOF+volume
  and was processed after restart).
- **Reviewer downgrades since fixed:** AUD-01 (F1 legacy basis leak in
  item-analysis — masked like `positionToView`), AUD-09 (F3 window-
  truncation disclosure), AUD-38 (compose `TRUST_PROXY` sentinel so the
  fail-safe engages; production `.env` sets it explicitly — verified
  unchanged), AUD-46 (Companion cap chip added).
- **Remaining PARTIAL (12), all explicitly accepted non-critical:**
  AUD-16 zero-snapshot legacy valuation, AUD-21 engine sequential loops,
  AUD-23 floating base-image tags, AUD-36 DOM harness absence,
  AUD-37 notifications import cycle, AUD-40 47 lint warnings + worker
  ioredis retention, AUD-41 StoredCredential/limiter dedupe, AUD-42
  runtime-image slimming, AUD-47 deliberate write-side outlier pass,
  AUD-49 percent-render cosmetics, AUD-55 manual backup automation,
  AUD-57 strictness extensions. None affects shipped-path correctness,
  security, data integrity or recovery (see gate report).
- **New findings during release review:** F1/F2/F3 (P1, fixed+tested),
  F4 outlier regime-shift (fixed), F5 tick-zombie overlap (mutex added),
  F7 DLQ counter reset/race (hydrate + serialized persists), F9 target
  freshness surface (fixed), F6 migration lock-window documented.
  No new P0/P1 remains open.
- **Release blockers at decision time:** none.

## D. Validation (exact, this run)

| Check | Result |
|---|---|
| Hermetic suite | **2459 passed / 459 skipped** (235 files), 0 failed |
| PostgreSQL 16.16 + Redis (UTC/tunnel) suite | **2918 passed / 0 failed** |
| Coverage (v8, PG+Redis) | exit 0; lines **76.55%**, branches 83.79%, functions 77.27% (floors 70/78/70) |
| Lint | 0 errors, 47 warnings |
| Typecheck / svelte-check | PASS / 0 errors 0 warnings |
| Production build | PASS |
| Companion harness | **98/98** (S15–S19 incl.) |
| `pnpm audit --prod --audit-level=high` | clean (locally and in CI) |
| Version coherence | `version-check.mjs` exit 0; companion bundle `@version 2.16.0` |
| CI (PR runs above) | verify/audit/docker all PASS on both pre-merge heads |
| Migration 41 rehearsal (prod copy) | dump 23,758,148 B → scratch restore OK; **17/17 violation counts 0 pre/post**; 17 CHECKs applied; row counts identical (users 612, sync runs 232,256, money events 18,861) |
| Benchmarks re-run | ingest-batching suite 170ms; walk-resume C2 (45k rows) **5.5s** (baseline-era 70.1s); roster/ingest figures from remediation re-verified by suites |
| Known flake | `release-2.10.2-regressions` worker-restart case flakes only under full parallel+coverage load (passes isolated 22/22 and in full runs) — documented in gate G14 |

## E. Release artifacts

| Artifact | Value |
|---|---|
| Tags (annotated, → merge commit `9eee32b`) | `v2.16.0`, `companion-v2.16.0` |
| GitHub Release | https://github.com/Cyxno/tornscope/releases/tag/v2.16.0 (notes from `docs/RELEASE-NOTES-2.16.0.md`; companion asset attached) |
| Companion release | https://github.com/Cyxno/tornscope/releases/tag/companion-v2.16.0 — asset `tornscope-companion.user.js`, 95,194 bytes, sha256 `74876fde640f12f7be03c77e972c08ec9b5a9ad84efbb6d37e283a1afecbc8d2` (byte-identical local/CI builds, workflow-verified) |
| GHCR images (CI-published) | `ghcr.io/cyxno/tornscope-api:2.16.0`, `tornscope-web:2.16.0`, `tornscope-worker:2.16.0` — publish run `49409199873` PASS, floating promotion completed |
| Host-pulled verification | **403 denied** — host PAT lost package access (see §G); deployed images instead built on-host from the exact merge-commit tree: api `sha256:9877e807…`, web `sha256:6a002adc…`, worker `sha256:89093593…` (local image IDs; revision/version OCI labels absent on local builds, present on CI images) |

## F. Production deployment

| Item | Value |
|---|---|
| Backup directory | `/mnt/user/appdata/tornscope/backups/pre-2.16.0-20261214-234520/` (db dump 23,766,298 B, sha256 `df2135e603550adcd4be9036fa0aca1c93effe9d5714aebbdbc7b4c2619e8bb3`, compose + `.env` copies (600 preserved), image refs, migration state, pre-health) |
| Restore test | Formal backup restored into scratch PG 16.16: 40 migrations, 612 users, 18,861 money events ✓ (scratch destroyed after) |
| Previous production | 2.15.2 @ `13ef9fc…`, 40 migrations, digests recorded in backup |
| New production | **2.16.0 @ `9eee32b…`** — `/api/health` reports exactly that |
| Migration count | **41** (`20261215120000_db_check_constraints` finished; 17 user CHECKs present) |
| Deployment edits | Redis: AOF everysec + bind volume `/mnt/cache/appdata/tornscope/redis`; worker/web image pins → 2.16.0 local builds; worker healthcheck added; `.env` `TORNSCOPE_VERSION=2.16.0`. All other production config/data/volumes untouched |
| Smoke | web `/` 302 (baseline behavior), proxy `/api/health` 2.16.0 ✓, guest-mint `/api/me` ✓, Companion file via web `@version 2.16.0` ✓, zero restarts across stack |
| Stability observation | 16 minutes, 4 samples: all healthy, heartbeat age ~22s steady (JSON payload post-tick), `ready` ok throughout, **0 error-level logs**, 31 sync jobs completed since deploy, writes succeeding under CHECKs |
| Rollback | Not needed, not performed |

## G. Recovery

- Rollback path is intact and rehearsed-by-evidence: previous image
  digests/tags remain on host, pre-deploy compose + env backups exist in
  the backup directory above, and migration 41 is expand-only and
  backward-compatible with 2.15.2 writers (vocabularies = exactly what
  2.15.2 produces; rehearsal applied it to a production copy with no row
  changes). App-only rollback (restore compose+env, `up` previous
  images) requires no database restore.
- **Operator follow-up (non-blocking):** refresh the host GHCR credential
  (PAT with `read:packages`, or re-login `docker login ghcr.io`).
  Current stored credential authenticates (token endpoint 200) but its
  scoped token gets 403 on every package manifest — including 2.15.2,
  so future pulls will fail until refreshed. CI publication is
  unaffected. Local host builds remain a valid fallback meanwhile.
- Remaining risks: CI-only evidence for container runtime on GH runners
  (docker smoke) complements the now-proven production boot; live
  Tampermonkey validation not performed (fixture harness 98/98 is the
  Companion evidence); one documented parallel-load test flake (G14).

## H. Final status

**RELEASED — PRODUCTION HEALTHY**
