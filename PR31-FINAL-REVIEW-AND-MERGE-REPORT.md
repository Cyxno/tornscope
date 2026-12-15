# PR #31 — Final Review & Merge Report

## A. PR review

- **PR:** https://github.com/Cyxno/tornscope/pull/31 (`fix/deploy-ghcr-docker-config` → `main`)
- **Reviewed head:** `b53fcd6` (commits `d759b46` fix(deploy), `97548cf` progression flake fix, `4ed4554` hardening report, `88b1a40` shellcheck cd-guard, `b53fcd6` review fixes F1/F3/F4/F8)
- **Review:** independent read-only reviewer (full diff, repo-wide entry-point search, own mutation tests) + lead diff read. Helper logic, script integration points (all before first docker use), test quality, docs accuracy, CI-only separation and security were verified line by line.
- **Findings & dispositions:**
  - **F1 (major, test gap):** no testcase with preseeded wrong `DOCKER_CONFIG` — a mutant respecting the inherited value passed the suite. **Fixed** in `b53fcd6`: preseeded-value cases added (override + production branch), all 6 cases pass locally and in CI.
  - **F2 (minor, accepted):** production detection keys on the secrets dir existing; if the whole tree were missing the helper no-ops (documented trade-off vs CI no-op; mount failure is loud elsewhere).
  - **F3 (minor, fixed):** pre-existing runbook `docs/runbooks/ghcr-private-pull.md` taught `docker login` into the default config; now directs exclusively to the persistent secrets config.
  - **F4 (minor, addressed):** production branch was untestable in CI; helper gained `TS_GHCR_SECRETS_ROOT` so CI now covers production-branch selection and fail-closed behavior. Per-script integration test still covers deploy-prod only (other four call-sites are identical two-liners, verified by inspection).
  - **F5 (nit, accepted):** explicit `TS_GHCR_DOCKER_CONFIG` override wins even on the host — documented controlled override.
  - **F6 (nit, accepted):** build-identity remediation hints hardcode the host path; sole caller is deploy-prod on that host.
  - **F7 (nit, accepted):** progression LA-offset computed at `nowSec`; DST-transition edge only risks skipping an assertion. Test-only.
  - **F8 (nit, fixed):** init-env hint order (export before the compose command).
- **Additional entry points discovered:** none unprotected. Full inventory (11 scripts + workflows) confirmed: CI smoke = CI-only source-build path; `audit-merits-stocks.ts` = local `docker exec` only; workflows use `GITHUB_TOKEN`. No TornScope host cron/user-scripts exist (verified on host).
- **Remaining limitations:** host-side facts in docs (modes/scopes) verified by lead on the host, not by the reviewer; ShellCheck pre-existing findings remain in legacy lines (see §B); two unrelated test flakes remain possible (see §B, PR #32 follow-up).

## B. Validation

| Check | Result |
|---|---|
| Bash syntax (`bash -n`, 9 files) | PASS |
| Regression test `test-ghcr-docker-env.sh` | ALL PASS (6 cases: selection, inheritance, fail-before-docker, preseeded-overwrite ×2 branches, deploy-prod integration) — locally and in CI |
| CI verify | PASS on final head (run `49500991023`, 6m9s) incl. new GHCR step + coverage floors |
| CI audit | PASS (15s; `--prod --audit-level=high` clean) |
| CI docker | PASS (3m37s; build + smoke) |
| Secret scanning | diff grepped for token/key patterns — clean; no credential files in diff; no secrets in CI additions |
| ShellCheck | **Ran** via host Docker (`koalaman/shellcheck`, image removed afterwards): **0 findings in new/changed files** after the SC2164 cd-guard fix; 24 pre-existing findings in untouched legacy lines of older scripts (SC2015/SC2164/SC2016/SC2012/SC1091) |
| Pre-existing flakes found post-merge | Main CI attempts 1–3 failed in the *coverage rerun* only: deal-finder bucket count ±1 (scan-cache expiry + parallel seeding) and daily-summary travel null (parallel suites create/delete catalog 438). Fixed test-only in follow-up PR #32 (bucketDelta pattern; isolated Teddy fixture ID 989438; Xanax stays 206 — verified by failing/passing local runs). One ±1s economy boundary flicker seen once, not recurring; documented, not hidden |

## C. Git result

- **PR #31 merged: yes** — merge commit `2c968604f0b95e6267e0a1a16e28768d2ba67b95` (2026-12-15T08:58:34Z), normal merge strategy, no bypass/force-push.
- **Follow-up PR #32** (test-only flake isolation, required for green main CI): merged as `0906b2b8ec4a3f968bd6057258452772c12356c1`.
- **Main HEAD at report time:** `0906b2b` (+ this report commit).
- **CI after merge:** run `49502736784` initially red on the two coverage-rerun flakes above (attempts 1–3, rotating tests, identical tree to green branch CI); after PR #32, run `49507734235` on `0906b2b` = **success (audit + verify + docker all green)**. The merge-push `Publish GitHub Release` runs no-op'd correctly (no tag at merge time, per AUD-58 fix).
- **Tags:** unchanged — only `v2.16.0` / `companion-v2.16.0` → `9eee32b`. No new release/tag created by this task.
- **Version:** `package.json` on main still `2.16.0`; no Dependabot PRs merged.

## D. Host helper

- Path: `/mnt/cache/appdata/tornscope/scripts/ghcr-docker-env.sh`
- SHA-256: `a79ca2ea6d4e499ca7d5a4c945e059406aa8e6d0ed591c63d4388721fc00880c` — **byte-identical to the merged repo version** (`git show origin/main:scripts/lib/ghcr-docker-env.sh`)
- Permissions: file `644 root`, directory `755 root` (helper contains no credential material — only path selection logic; verified by checksum equality with the reviewed repo file)
- Authentication configuration selected: `/mnt/cache/appdata/.secrets/ghcr-docker` (persistent)
- The host copy was synchronized to the final reviewed helper before merge (review fix `b53fcd6` content) and verified identical after merge. No host deployment script was executed or modified beyond adding this helper file earlier.

## E. Production status (read-only, before = after)

| Container | ID | Image | Restarts | Started |
|---|---|---|---|---|
| api | `b7916b77…` | `sha256:9877e807…` (local 2.16.0 build) | 0 | 2026-12-14T22:46:50Z |
| web | `4afec26a…` | `sha256:6a002adc…` | 0 | 2026-12-14T22:48:53Z |
| worker | `b6e48a18…` | `sha256:89093593…` | 0 | 2026-12-14T22:47:28Z |
| redis | `09f0eabc…` | `sha256:bb895302…` | 0 | 2026-12-14T22:46:39Z |
| postgres | `dcf26c96…` | `sha256:1041b4d1…` | 0 | 2026-12-13T13:52:32Z |

- `/api/health`: `{"status":"ok","version":"2.16.0","gitSha":"9eee32b…"}` ✓
- `/api/ready`: database/redis/worker all `ok` ✓
- Web HTTP 302 (baseline behavior) ✓ · Worker heartbeat fresh JSON (age ~13s, `durationMs` present) ✓ · Redis PONG ✓ · PostgreSQL `SELECT 1` OK ✓
- **Production remained completely untouched:** no container restarted/recreated, no image pulled for deployment, no Compose run, no migration, no env/config/DB/Redis modification. Container IDs, image IDs, restart counts and start times are identical before and after this task.

## F. Final status

**PASS — PR #31 REVIEWED AND MERGED**
