# TornScope 2.17.0 Quality Follow-up — Final Report

## A. Executive summary

All **12 remaining PARTIAL findings** from the 2.16.0 release were independently audited, implemented where safe, regression-tested, independently reviewed, and reconciled:

- **Resolved (PASS): 12** — AUD-16, AUD-21, AUD-23, AUD-36, AUD-37, AUD-40, AUD-41, AUD-42, AUD-47, AUD-49, AUD-55, AUD-57
- Accepted limitations: **0** (every ticket fully closed; two documented design decisions remain inside AUD-41/AUD-57 — process-local limiter and non-null-assertion rule off — both pre-existing, justified, and not part of the ticket defects)
- Partial / Blocked / Obsolete: **0**
- **New findings:** none at P0/P1. Reviewer minors F1 (companion tsconfig flag), F2 (backup chmod order) and F3/F4-class items were fixed before PR; remaining nits are documented in the review (§D).
- No version bump (all versions remain 2.16.0), no release/tag, no deployment. Production untouched.

## B. Ticket reconciliation

See `docs/audits/2.17.0-quality-followup-final.md` (+ `.json`) for the complete matrix with per-ticket evidence. Headlines:

- **AUD-16 (accounting):** explicit-null price observation is now stale (undefined legacy path unchanged); three valuation callers that lacked freshness now pass it explicitly. Tests strengthened, not weakened.
- **AUD-47 (data integrity):** write-side catalog sanity — >10×/<0.1× glitch prices no longer overwrite the stored catalog price while the raw snapshot (evidence) is preserved verbatim; legitimate regime shifts restore on the next daily cycle via previous-day corroboration (reviewer-endorsed interpretation, documented in code).
- **AUD-21 (worker):** alerts/notifications engines bulk-fetch users and process with the extracted bounded-concurrency pool; identical results, per-user isolation kept.
- **AUD-37 (architecture):** notifications import cycle broken by extracting ingest+delivery into leaf modules; byte-identical move verified by reviewer; re-exports keep all import paths working.
- **AUD-23/AUD-42 (supply chain/deployment):** base images digest-pinned (registry-verified); runtime images pruned through a dedicated prod-install stage (migrator deliberately keeps the full build stage for the prisma devDep). Boot proof: CI docker job green on the final head.
- **AUD-36 (tests):** jsdom DOM harness with a real mounted ItemPicker keyboard test (only new dependency: jsdom devDep); coverage CI step already existed from PR #31.
- **AUD-49 (frontend/companion):** decimal half-up percent rendering adopted at all 2dp and remaining 0/1dp sites in web + companion.
- **AUD-55 (ops):** `scripts/backup-prod.sh` (dry-run, retention with both-conditions guard, SHA256SUMS, mock-tested incl. hardened `mkdir -m 700` + prefix asserts) and documented resource-limit recommendations (no active limits set).
- **AUD-40/AUD-41/AUD-57 (maintainability):** lint 47→0 warnings; single `StoredCredential` in shared + notifications now shares the worker Torn limiter; strict TS flags on everywhere (`noUncheckedIndexedAccess` web, `noUnusedLocals` all packages incl. companion) with real-guard fixes and zero new non-null assertions.

## C. Implementation

- **Commits (branch `feat/2.17.0-quality-followup`, base `aafad7e`):** `066d47d` WS-A (AUD-16/47/21/37) · `5000e9e` WS-C (AUD-23/42/36/49/55) · `491f960` WS-B (AUD-40/41/57) · `4dbb6fd` test isolation follow-up · `96aa09d` audit doc · `b8f2d2a` review minors · `517da3b`+`eb16ac6` bucket-flake hardening (generic retry-with-cleanup in `bucketDelta`, all 8 call sites).
- **Files:** 88 changed vs base (+2,153/−900 at first push; final head adds the test-hardening commits).
- **Architecture impact:** notifications module graph is now acyclic (engine → ingest → delivery leaf); concurrency pool extracted to `apps/worker/src/concurrency.ts`; one shared credential type; DOM test capability in the root vitest config (plugin include deliberately scoped to ItemPicker).
- **Database changes:** none. No migrations; migration-41 CHECKs untouched; no data deletions (catalog sanity only *withholds* glitch prices from the catalog row, raw snapshots preserved).
- **API/frontend changes:** no contract changes. Freshness semantics internally stricter only where callers now pass explicit observations. Percent rendering is display-only rounding.
- **Worker/queue changes:** engine user loops parallelized (bounded, env-clamped), scheduler tick unchanged. Retry/DLQ/heartbeat semantics unchanged.
- **Companion changes:** percent formatting only; bundle version remains 2.16.0; harness 98/98.

## D. Validation

| Check | Result (this run, exact) |
|---|---|
| Install (frozen) | PASS (jsdom added by WS-C; lockfile regenerated only for it) |
| Lint | **0 errors, 0 warnings** (baseline 47 warnings) |
| Typecheck | PASS (with all new strict flags on) |
| Svelte-check | 0 errors, 0 warnings |
| Hermetic suite | **2471 passed / 459 skipped** (238 files) |
| PostgreSQL 16.16 + Redis suite | **2930/2930 passed** (final full run; earlier parallel flakes in deal-finder/daily-summary addressed structurally — see below) |
| Worker integration | real BullMQ/Redis failed-jobs test green in suite (Redis via tunnel to scratch container, cleaned up after) |
| Companion harness | **98/98** + bundle check OK (@version 2.16.0) |
| Production build | PASS (tsc + companion + bundle-check + web) |
| Docker/Compose | No local Docker — CI docker job on final head PASS (build all images + smoke up→`/api/ready`), which is also the AUD-42 boot evidence. Compose files digest-pinned and `config`-valid in CI |
| Security audit | `pnpm audit --prod --audit-level=high` clean (local + CI) |
| Coverage | **76.53% lines / 83.82% branches / 77.39% functions**, floors (70/78/70) pass — measured on a green coverage run (two prior coverage attempts each hit a different known parallel-load flake at 2929/2930; isolated files pass 22/22 and the non-coverage full suite is 2930/2930) |
| ShellCheck | Ran via host Docker (`koalaman/shellcheck`): **0 findings in new files**; 24 pre-existing findings in untouched legacy lines (exit 1 attributable to legacy only). Previous "unavailable" status superseded |
| Independent review | Phase-6 reviewer: no blockers/majors proven; minors F1 (companion flag), F2 (backup chmod) fixed pre-PR; AUD-42 boot explicitly left to CI (now green); AUD-47 interpretation endorsed as safe-direction |
| Test-isolation fixes (not weakenings) | deal-finder bucket tests: generic retry-with-cleanup + `q:"Deal"` scoping (global counters move under parallel seeding); daily-summary: isolated Teddy ID 989438 + creation-aware Xanax-row cleanup. Both verified in the 5-file interference subset (105/105) and full suite |

## E. Git and PR

- **Branch:** `feat/2.17.0-quality-followup` @ `eb16ac6` (+ docs commit carrying this report)
- **PR:** #33 — https://github.com/Cyxno/tornscope/pull/33 (**open, deliberately not merged**)
- **CI:** run `49520440595` on the code head — verify PASS (6m24s, incl. new GHCR-env and backup tests + coverage floors), audit PASS, docker PASS. Earlier attempts exposed the bucket flakes fixed in `517da3b`/`eb16ac6`.
- **Merge status:** not merged (per mission). No tags created, no release, no Dependabot PRs touched.

## F. Production safety

Confirmed unchanged: version **2.16.0**, SHA **9eee32b**, container IDs/image IDs/start times identical to the pre-task snapshot, restart counts 0, `/api/health` + `/api/ready` ok, worker heartbeat fresh JSON, Redis PONG, PostgreSQL connectivity OK. No deployment, migration, Compose operation, container restart, or data change was performed at any point. (Only read-only checks plus the earlier scratch Redis/PG validation infrastructure, all removed afterward.)

## G. Recommended next steps

1. Review + merge PR #33 (CI already green on its head; docs commit on top triggers a standard rerun).
2. Optional follow-ups, in order: (a) broaden jsdom plugin `include` when more components get DOM tests; (b) aged-corroboration bound for AUD-47 sanity (recency window); (c) remaining legacy ShellCheck findings (24, cosmetic patterns in old scripts); (d) helper `TS_GHCR_SECRETS_ROOT` is test-only — if the host secrets root ever moves, update the default in one place.
3. Keep Dependabot separate (prisma-7/svelte majors need their own compatibility review).

## Final status

**PASS — ALL 12 FINDINGS RESOLVED OR EXPLICITLY ACCEPTED**
