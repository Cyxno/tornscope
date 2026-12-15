# TornScope Deploy Scripts — GHCR Authentication Hardening Report

## A. Root cause

Docker selects credentials from `$DOCKER_CONFIG/config.json`, defaulting
to `~/.docker/config.json`. On homeserver that default file holds a
separate restricted PAT (`gist, read:org, repo, workflow` — no packages
scope): GHCR issues a token for it, but every manifest request is denied
with **403** (proven for both 2.15.2 and 2.16.0). The working credential
with package access lives persistently at
`/mnt/cache/appdata/.secrets/ghcr-docker/config.json` (600; directories
700). Deployment scripts that never set `DOCKER_CONFIG` silently used
the restricted credential. No credential was broken; the *selection* was.

## B. Files changed

Branch `fix/deploy-ghcr-docker-config` (base `origin/main` `4210ecc`):

| File | Change |
|---|---|
| `scripts/lib/ghcr-docker-env.sh` (new) | Shared `ts_select_ghcr_docker_config`: selects the persistent secrets-backed config; explicit `TS_GHCR_DOCKER_CONFIG` override for tests; fails closed on the production host when missing/unreadable (no fallback to `~/.docker`); no-op off-host (dev/CI keep their own auth). Never reads or prints credential contents. |
| `scripts/deploy-prod.sh` | Sources helper + selects config before first Docker operation |
| `scripts/deploy-dev.sh` | Same |
| `scripts/rehearse-prod-upgrade.sh` | Same |
| `scripts/release-preflight.sh` | Same |
| `scripts/preflight-postgres-path.sh` | Same |
| `scripts/init-env.sh` | Hint text now shows the `DOCKER_CONFIG` export for homeserver |
| `scripts/lib/build-identity.sh` | Remediation hint commands prefixed with the correct `DOCKER_CONFIG` |
| `scripts/tests/test-ghcr-docker-env.sh` (new) | Regression test: selection, child inheritance, fail-before-docker (mock docker) |
| `.github/workflows/ci.yml` | One added test step (`test-ghcr-docker-env.sh`); **no host credential injected** — CI keeps `GITHUB_TOKEN` package auth |
| `docs/operations/GHCR-AUTHENTICATION.md` (new) | Operational doc: root cause, authoritative path, script selection, permissions, safe validation, 401/403 troubleshooting, manual PAT refresh, cron notes |
| `docs/HOSTED-DEPLOYMENT.md` | Pointer note to the GHCR authentication doc |
| `apps/api/tests/progression.test.ts` | Separate pre-existing time-window flake fix (see §D) — test-only, no app code |

Host-side (not in git): identical helper installed at
`/mnt/cache/appdata/tornscope/scripts/ghcr-docker-env.sh` (644) for
manual compose work in the production compose directory.

## C. Script inventory

| Script/workflow | Purpose | Docker ops | GHCR config selection |
|---|---|---|---|
| `scripts/deploy-prod.sh` | Production deployment | compose build/up | **explicit via helper** ✓ |
| `scripts/deploy-dev.sh` | Dev/staging deployment | compose build/up | **explicit via helper** ✓ |
| `scripts/rehearse-prod-upgrade.sh` | Migration rehearsal on prod copy | run/exec postgres, network | **explicit via helper** ✓ |
| `scripts/release-preflight.sh` | Release gate checks | compose config | **explicit via helper** ✓ |
| `scripts/preflight-postgres-path.sh` | Storage preflight | compose config/inspect/run alpine | **explicit via helper** ✓ |
| `scripts/init-env.sh` | Env scaffolding | none (prints hint) | hint shows export ✓ |
| `scripts/lib/build-identity.sh` | Build-identity guard (sourced by deploy-prod) | none (prints remediation) | hints prefixed ✓ |
| `scripts/release-tag.sh` | Git tagging | none | n/a |
| `scripts/ci/docker-smoke-test.sh` | CI smoke (isolated project) | compose build/up | CI-only, unchanged (runner-local builds + `GITHUB_TOKEN`) |
| GitHub workflows (`publish-images`, companion, release) | Publication | GHCR push | CI-only, unchanged (`GITHUB_TOKEN`, works) |
| Host: `/mnt/cache/appdata/tornscope/compose/` | Actual prod compose dir | manual compose commands | no scripts exist there; host helper installed for manual use (documented) |
| Host cron / user-scripts | — | none for TornScope (none found) | n/a — nothing to patch; helper documented for future jobs |

## D. Validation

- **Bash syntax:** `bash -n` clean on all 9 modified/new shell files.
- **ShellCheck:** not available in this environment (static binary fetch
  failed — no xz toolchain); NOT TESTED via shellcheck. Covered instead
  by `bash -n`, the functional test below (local + CI), and on-host runs.
- **Automated tests:** `scripts/tests/test-ghcr-docker-env.sh` — ALL PASS
  (valid override selects config + child inherits via mock docker;
  unavailable override fails before any docker invocation with no
  fallback; `deploy-prod.sh` integration aborts early, docker untouched).
  Existing `test-preflight-postgres-path.sh` unchanged in behavior
  (requires a Docker binary; runs in CI).
- **Config selection (host, real path):** sourcing the installed host
  helper sets `DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker`.
- **Real GHCR checks (host, via helper):** `docker manifest inspect` OK
  for api/worker/web `:2.16.0`. Digests match the previously published
  artifacts: api `sha256:a85966a2…`, worker `sha256:d54319c7…`,
  web `sha256:95704f95…` (full values in the recovery report).
- **Negative test (host):** `TS_GHCR_DOCKER_CONFIG=/nonexistent` →
  clear error, exit 1, docker never invoked.
- **Secret scanning:** diff grepped for token/key/password patterns —
  clean; no `config.json`/`.env` files in the diff; no credential
  material in logs or test output (tests use dummy configs + mock docker).
- **CI:** PR #31 run `49482254577` — verify PASS (incl. new
  `test-ghcr-docker-env.sh` step and coverage floors), audit PASS,
  docker PASS. Two earlier attempts failed on a **pre-existing
  time-window flake** in `progression.test.ts` (hardcoded <7h UTC guard
  vs PST offset; also one ±1s economy boundary flicker) — unrelated to
  this diff (no app code changed); the progression guard is fixed
  dynamically in this branch and verified locally inside the failing
  window (06:47 UTC). Economy flake did not recur.
- **Pre-existing test limitation:** `test-preflight-postgres-path.sh`
  cannot run in this container (no Docker binary) — CI is its proving
  environment; the helper is a no-op there by design.

## E. Git

- Branch: `fix/deploy-ghcr-docker-config` (from `origin/main` `4210ecc`)
- Commits: `d759b46` fix(deploy) + `97548cf` test(progression) flake fix (+ this report)
- PR: https://github.com/Cyxno/tornscope/pull/31 — **not merged** (per mission), CI green on `97548cf`
- No tags touched, no release created.

## F. Production safety

Explicitly confirmed at start and end of the mission:

- Production version remains **2.16.0**, SHA remains **9eee32b** (`/api/health` verified).
- Container IDs unchanged: api `b7916b77…`, web `4afec26a…`, worker `b6e48a18…`; restart counts 0; start times unchanged.
- Image IDs unchanged (api `9877e807…`, web `6a002adc…`, worker `89093593…`).
- **No production deployment executed, no Compose configuration changed, no database/Redis changes, no credential rotation, no Docker prune.** The only host write was adding the helper file under `/mnt/cache/appdata/tornscope/scripts/` (additive; prod compose dir untouched).
- Both credential files untouched (`/root/.docker/config.json` and the secrets config: 600 root, sizes/permissions unchanged).

## G. Final status

**PASS — ALL TORN SCOPE DEPLOY SCRIPTS USE THE CORRECT GHCR CONFIG**
