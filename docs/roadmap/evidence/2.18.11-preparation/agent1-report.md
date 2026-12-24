# Agent 1 — Release Engineering report (TornScope 2.18.11 preparation)

**Status: READY** — version/release hygiene committed on `prep/2.18.11-rehearsal`; a real local
linux/amd64 OCI candidate (api, worker, web, migrator) was built and smoke-tested without a Docker
daemon. **Nothing was pushed, tagged, published, merged or deployed; production was not touched.**

- Workspace: `/workspace/openchamber-chats/2026-12-24/session-1798134651302-wqhjt5iy7ah`
- Branch: `prep/2.18.11-rehearsal`, created from local `main` at `03ae3d75b49023941efa123ff0dbfec5bca14982`
- Version-bump commit (HEAD): `adc52236f596374ae50153952698f9340bfcc898` (2026-12-24T23:22:00+01:00)
- Source/build SHA baked into candidate images: `adc52236f596374ae50153952698f9340bfcc898`
- Build timestamp (image `created` / label): `2026-12-24T22:22:32Z`; archives written `22:27:28Z–22:27:35Z`
- Machine-readable manifest: `manifests/candidate.json` (sha256 `b32bf3c129a003da8d0aeae4ee1ddbbdf357e18c4d845ee14a6cbe8475f5a6e6`)

## 1. Verified Git / release facts

| Fact | Verified value | Source |
| --- | --- | --- |
| Live `main` HEAD (GitHub) | `03ae3d75b49023941efa123ff0dbfec5bca14982` — `docs(2.18.11): record PR #36 merge and main integration verification` (2026-12-24T20:44:23Z) | GitHub API `commits/main`; equals local `main` |
| PR #36 | closed, **merged**, `merged_at=2026-12-24T20:31:53Z`, base `main`, head `13f3176b2ff37201a2bffc5e46597d683605972b`, merge commit `9bc1d9775c5ae4e1c13f8a1f292814573eb74e4f` | GitHub API `pulls/36` |
| Merge tree | `4a9cb1c556a3818aa75cc999dbb3cc9591a05ded` — identical to `13f3176` tree | `git rev-parse` |
| Approved code HEAD | `cb056eb70be3561c42c9e02b0c086ee4d53e2739` is an ancestor of the merge (integrated unchanged) | `git merge-base --is-ancestor`; release notes |
| Latest app tag / release | `v2.17.0` (annotated tag object `bd3560c0…` → commit `f03b2381…`), GitHub Release published `2026-12-15T17:59:07Z` | GitHub API tags/releases; `git ls-remote` |
| Latest Companion tag / release | `companion-v2.17.0` → `f03b2381…`, published `2026-12-15T18:00:25Z` | GitHub API; `git ls-remote` |
| 2.18.x tags/releases | **None** — no `v2.18*` or `companion-v2.18*` tags; latest Release is v2.17.0 | GitHub API matching-refs + releases |
| Local mirror caveat | `origin` is a local path (`…/session-1798100008106-y0shedbybkc/tornscope`); its `main` is `7ee4ae7505f43c84a1076a14dcf560d0a47418b8` (one commit behind live GitHub `main`). `origin/main` tracking ref is therefore stale; local `main`/prep base is the live `03ae3d7`. No fetch/push performed. | `git ls-remote origin` |

Working tree: only the five pre-existing untracked roadmap docs remain (byte hashes in
`manifests/untracked-docs-sha256.txt`); no tracked modifications outside the commit.

## 2. Release workflows, build context, identity config

- **`.github/workflows/publish-images.yml`** — triggers on tag push `v*` and `workflow_dispatch`.
  Matrix `web`, `api`, `worker`; context `.`; files `docker/{web,api,worker}.Dockerfile`;
  platforms `linux/amd64,linux/arm64`; `push: true`; `provenance: false`; build-arg
  `GIT_SHA=${{ github.sha }}`. Tags: `<full-sha>` always, plus `<version>` for stable `vX.Y.Z` (or
  `<version>` for `vX.Y.Z-*` prerelease-like tags; non-semver v-tags get SHA-only). Labels injected:
  `org.opencontainers.image.{source,title,description,version,revision,licenses}`. `promote` job runs
  only for stable `vX.Y.Z`, verifies all three `<version>` tags exist, then promotes `latest`, `X.Y`,
  `X`. **No migrator image is published** (migrator is a stage of `api.Dockerfile`; compose `migrate`
  reuses `tornscope-api` with pinned `npx prisma@6.19.3`).
- **`.github/workflows/create-github-release.yml`** — on push `main` (or dispatch): reads root
  `package.json.version`, tag `v<version>`, notes `docs/RELEASE-NOTES-<version>.md`; on push with
  missing tag it exits 0 with a notice; on dispatch with missing tag it fails. Creates release via `gh`.
- **`.github/workflows/publish-companion-release.yml`** — manual dispatch only (`tag=companion-vX.Y.Z`,
  `expected_sha256`), builds only `@tornscope/shared` + `@tornscope/companion`, verifies bundle hash
  and `@version`, draft→upload→re-download byte check→publish. Independent of the app release.
- **`.github/workflows/ci.yml`** — push `main`/`develop` + PRs: `verify` (lint, typecheck, SvelteKit
  sync/check, route integrity, DB-backed tests, coverage floors, build, Companion bundle check +
  browser harness, compose configs, policy script tests), `audit` (prod deps high+), `docker`
  (source-build compose path + smoke test). No version-bump/publish step in CI.
- **Dockerfiles** (`docker/api.Dockerfile`, `docker/web.Dockerfile`, `docker/worker.Dockerfile`):
  base `node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498`
  (multi-arch index digest) + `corepack enable && corepack prepare pnpm@10.34.5 --activate`.
  Stages `deps → build → pruned` with fresh prod-only install (`pnpm install --prod
  --frozen-lockfile --filter … --ignore-scripts`), test/sourcemap/tsbuildinfo pruning; runtime runs
  as non-root `tornscope` (uid 100, gid 101) with `NODE_ENV=production`; api exposes 3000, web 5173.
  `api.Dockerfile` also has `migrator` stage (unpruned build tree, `HOME=/tmp`,
  `XDG_CACHE_HOME=/tmp/.cache`, CMD `npx prisma migrate deploy`, workdir `/app/packages/database`).
  Web build arg `API_BASE_URL=http://api:3000` (build-time only). No `LABEL` directives in Dockerfiles
  — labels come from the publish workflow. Hashes in `manifests/dockerfile-sha256.txt`.
- **Compose**: `docker-compose.yml` uses `${TORNSCOPE_REGISTRY:-ghcr.io/cyxno}/tornscope-{api,worker,web}:${TORNSCOPE_VERSION:-latest}`
  (postgres/redis digest-pinned upstream); `docker-compose.build.yml` adds source builds from the same
  Dockerfiles (`migrate` target `migrator`, tag `tornscope-migrate:local`).
- **Version identity**: `scripts/version-check.mjs` enforces root `package.json.version` == the seven
  app packages (Companion excluded, only must be plain semver), `packageManager` pnpm pin == all three
  Dockerfiles == CI `pnpm/action-setup`, lockfile v9, README production-release claim + all
  `/releases/tag/vX.Y.Z` links, `docs/README.md` latest-release-notes claim, `.env.example`
  `TORNSCOPE_VERSION` pin. `scripts/release-preflight.sh` additionally requires branch
  `develop|main`, clean tree, local == `origin/<branch>`, no existing `v<version>` tag locally/remotely,
  migration inventory vs documented baseline (`RELEASE_EXPECTED_PROD_MIGRATION_HEAD`), compose config
  via Docker, and full gates incl. DB-backed tests when not `--quick`.

## 3. Branch commit `adc52236…`

Commit message: `chore(release): bump 2.18.11 version manifests and release claims`
(13 files, +44/−23; no migration SQL or product logic changed).

- Versions → `2.18.11`: root `package.json`, `apps/api`, `apps/web`, `apps/worker`,
  `packages/shared`, `packages/analytics`, `packages/database`, `packages/torn-api`.
  **`apps/companion` intentionally left at `2.17.0`** (independent release line; version-check allows it).
- `README.md`: release badge/notes link → `v2.18.11`; production-release line → **2.18.11**;
  `TORNSCOPE_VERSION` row → 2.18.11; Changelog row now starts with `RELEASE-NOTES-2.18.11.md`,
  `…2.18.4.md`, `…2.17.0.md`.
- `docs/README.md`: `Latest release notes:` starts with `2.18.11 — AI Validation Final Remediation`.
- `.env.example`: comment example + active `TORNSCOPE_VERSION=2.18.11`.
- `docs/RELEASE-NOTES-2.18.11.md`: added release-engineering candidate paragraph
  (`READY FOR REVIEW — NOT PUBLISHED`, production stays 2.17.0/DB42, no tag/image/release/deploy);
  amended Upgrading bullet to state that upgrading from production 2.17.0 carries pending migrations
  43–47 and that migration 47 remains gated.
- `docs/DATABASE-MIGRATIONS.md`: current production baseline now **42 migrations**, head
  `20261215130000_syncrun_partial_status` (TornScope 2.17.0, deployed/verified 2026-12-15), with
  migrations 43–47 inventoried but unapplied and migration 47 gated; old 36-migration/2.11.0 text
  retained as historical baseline.
- `node scripts/version-check.mjs --json` → `ok: true`, 0 problems (`manifests/version-check.json`).
- Migration inventory check mirroring preflight logic (`RELEASE_EXPECTED_PROD_MIGRATION_HEAD=20261215130000_syncrun_partial_status`):
  baseline match PASS, 47 migration dirs, timestamps strictly increasing, every migration after
  baseline inventoried (`manifests/migration-inventory-check.txt`).

## 4. Candidate build (no Docker daemon)

**Builder blocker:** no Docker CLI/daemon/socket; `buildah` fails with
`Error during unshare(CLONE_NEWUSER): Operation not permitted` (`logs/buildah-test.log`). No kaniko
used. Chroot and OCI tooling (`skopeo` 1.25.2, `umoci`) are available as root.

**Method actually used:** `skopeo copy` of the Dockerfile-pinned base image
`node:22-alpine@sha256:2dcba0c1…` (resolved linux/amd64 manifest
`sha256:ffa7e4953a77541cb9a9fc153ef4a55087b4d2c6af82fe8395b95beff5465f91`, Node 22.24.0, pnpm 10.34.5) into
an OCI layout → `umoci unpack` → base stage `corepack enable && corepack prepare pnpm@10.34.5
--activate` → per-image `chroot` execution of the Dockerfile `deps`/`build`/`pruned` (and api
`migrator` from unpruned build) instructions on a `git archive` export of `adc52236…`
(archive sha256 `13cd93156c70a536926f111e44b46773b2d266b1d589b59bf84169321db2adda`) → `umoci repack`
into final OCI images → `umoci config` for USER/WORKDIR/ENV/CMD/EXPOSE and publish-workflow labels →
`skopeo copy` to OCI archives. Build scripts: `build/*.sh`; logs: `logs/build-*.log`, `logs/repack-*`,
`logs/config-*`, `logs/export-*`. **This is Dockerfile-equivalent chroot emulation, not a
Docker/BuildKit/CI build.**

| Image | Full immutable local tag | Manifest digest | Config digest | Compressed size | OCI archive sha256 / bytes |
| --- | --- | --- | --- | ---: | --- |
| api | `2.18.11-adc52236f596374ae50153952698f9340bfcc898-amd64-api` | `sha256:bd6739cd316b6884a07ba432a36dfb1a31f586522a50f428ac443a86f7e45099` | `sha256:ed6bf241554977c8a44466965b1140a109a7431b8d0ae8993463d4836b68e164` | 144,731,763 | `1c202c2eeb597c2ff1f9c4ac1ef1942e47da02536b365febe4bcd799f7b094a3` / 144,751,104 |
| worker | `2.18.11-adc52236f596374ae50153952698f9340bfcc898-amd64-worker` | `sha256:1fb4c179e9e53222d1f8e3db6094c11d729c340fe4041846d18ab8f246a49a00` | `sha256:dd7d611253606b3f7c44890432fd5175fa67b79c7296e53037cd52eb1265c782` | 148,102,179 | `47b34344a37bcbfa282ab9ba773858fc64dae7825230affae85dd2fbd2c47b62` / 148,121,600 |
| web | `2.18.11-adc52236f596374ae50153952698f9340bfcc898-amd64-web` | `sha256:e71df33eb2b0fb7a0084af510dbdedff0a3e058f489aff834f43a7a45541efc5` | `sha256:e61676a5c1193aff89c0748a5178aaa6cc6236ec4b1932663e3a0cae55a7e759` | 90,327,229 | `74c88228407d766c3c74edca017ca765e0828b484df156df10c92964dc48546d` / 90,346,496 |
| migrator (stage helper) | `2.18.11-adc52236f596374ae50153952698f9340bfcc898-amd64-migrator` | `sha256:9e54f54842e11899cbfe963c36d2ff84c4a5680966a22d6b81e6430f2eefe565` | `sha256:eb4246a0f604c2316758a9b686678a8457bf4cf72b80e9f16b8ed54e8af5ffff` | 285,170,167 | `db6f01f1763b13ba74d01d5e1a8583631269e39b42dd21f10b7eb8e8ea3cc33b` / 285,189,632 |

- Short-SHA aliases (`2.18.11-adc52236-amd64-<name>`) point to the same manifests; helper
  `base-stage` manifest `sha256:592c1c15467eb0ac5dccf189e55d4dd8295b2b2331c94798bd7dcf0a4580386b`.
- OCI layout: `oci/candidate/`; portable archives: `oci/tarballs/tornscope-<name>-2.18.11-adc52236-amd64.oci.tar`
  (hashes in `manifests/oci-archives.sha256`). All four archives were re-copied/verified and their
  configs inspected (`logs/archive-config-validation.log`).
- Config matches Dockerfiles + workflow labels: user `tornscope`, entrypoint
  `docker-entrypoint.sh`; api `Cmd ["node","dist/index.js"]`, workdir `/app/apps/api`, expose
  `3000/tcp`; worker same Cmd/workdir `/app/apps/worker`; web `Cmd ["node","build/index.js"]`,
  workdir `/app/apps/web`, expose `5173/tcp`, `PORT=5173`; migrator workdir
  `/app/packages/database`, `Cmd ["npx","prisma","migrate","deploy"]`, `HOME=/tmp`,
  `XDG_CACHE_HOME=/tmp/.cache`, no `GIT_SHA` env (as Dockerfile). api/worker/web carry
  `GIT_SHA=adc52236…`, `NODE_ENV=production`; labels `version=2.18.11`, `revision=adc52236…`,
  `title=tornscope-{api,worker,web}` (+ migrator title `tornscope-api-migrator`, marked local
  helper only), `source=https://github.com/Cyxno/tornscope`, `licenses=AGPL-3.0-only`, `created=2026-12-24T22:22:32Z`.
- **Single-arch linux/amd64 only**; `linux/arm64` was not built or tested. No attestations/signing.

## 5. Gates and candidate runtime validation

| Check | Result | Evidence |
| --- | --- | --- |
| `node scripts/version-check.mjs` | PASS (`ok:true`) | `manifests/version-check.json` |
| `pnpm lint` on source commit | PASS (exit 0) | `logs/source-lint.log` |
| `pnpm typecheck` (`tsc -b`) | PASS (exit 0) | `logs/source-typecheck.log` |
| `svelte-kit sync` + `svelte-check` | PASS (0 errors, 0 warnings) | `logs/source-svelte-check.log` |
| `pnpm vitest run packages/database/tests/migration-safety.test.ts` | PASS — 23 tests: 14 passed, 9 skipped (no `TEST_DATABASE_URL`; DB-backed pins skipped) | `logs/source-migration-safety-test.log` |
| chroot build of API/worker/web stages + migrator | PASS | `logs/build-api-stages.log`, `logs/build-worker-stages.log`, `logs/build-web-stages.log` |
| Candidate migrator on fresh isolated local DB | PASS — `npx prisma migrate deploy` as `tornscope`, Prisma 6.19.3, **47/47 migrations applied**, rc 0; throwaway DB dropped afterwards | `logs/migrator-fresh-db.log`, `logs/cleanup-smoke.log` |
| Candidate API boot (isolated DB + local Redis 36379) | PASS — `/api/health` 200 `{"status":"ok","version":"2.18.11","gitSha":"adc52236…","environment":"Production"}`; `/api/ready` 503 `{"database":"ok","redis":"ok","worker":"stale"}` without worker, then **200 `{"status":"ready","database":"ok","redis":"ok","worker":"ok"}`** after candidate worker tick | `logs/api-boot-smoke.log`, `logs/worker-api-ready-smoke.log`, `logs/worker-api-boot-smoke.log` |
| Candidate worker boot | PASS — `worker ready`, maintenance tick completed, heartbeat `{"at":1798151400093,"durationMs":31}` written to Redis | `logs/worker-server-long.log` |
| Candidate web boot (port 35173) | PASS — `/` 200 HTML, `/changelog` 200, `/companion/tornscope-companion.user.js` 200 JS (Companion `@version 2.17.0`, 1,113,738 bytes, sha256 `c20fb2017ae8f519914ed3ee69f756d81d1e58bf810a78c65dbec3e33d6a86dc`); `/api/health` proxy returned 500 only because no API was running for that web-only probe | `logs/image-import-smoke.log`, `logs/web-server.log` |
| OCI archive self-consistency | PASS — all four archives copy/inspect; configs match | `logs/archive-config-validation.log`, `logs/verify-archive-*.log` |

All smoke work was local/isolated: fresh DB `agent1_smoke_1798151327` on the local dev PG19
instance (created and dropped by Agent 1), local Redis on `127.0.0.1:36379` (stopped), placeholder
test values only. No production host access, no backup, no deployment, no GHCR pull/push.

## 6. Unresolved issues / caveats for LEAD

1. **Candidate is not a publishable release artifact.** It is a single-arch local OCI built via
   chroot/umoci emulation. Official images must be rebuilt by `publish-images.yml` (Docker BuildKit,
   amd64+arm64) on the actual tagged commit after CI is green. No `v2.18.11` tag, GitHub Release,
   GHCR publish or deployment exists.
2. **`scripts/release-preflight.sh` full PASS not runnable here by construction:** requires branch
   `main`/`develop`, clean tree with local==origin, and Docker for compose checks; full tests require
   `TEST_DATABASE_URL`. Its version/toolchain, docs-claims and migration-baseline checks were run
   individually and pass. Run real preflight on `main` after merge/push.
3. **In-app changelog is stale:** `apps/web/src/lib/changelog.ts` still marks `2.17.0` as `current`
   and has no 2.18.11 entry (product logic was out of scope and earlier 2.18.x releases did not update
   it). `/changelog` therefore renders 2.17.0 as current/latest. Release owner should decide whether
   to update it in a separate approved change.
4. **Companion bundle identity:** `apps/companion` source is unchanged vs `v2.17.0` and stays at
   `2.17.0`, but the web image embeds a Companion bundle built with current shared code:
   1,113,738 bytes / `c20fb201…`, whereas the 2.17.0 release report records 1,109,460 bytes /
   `0d36e6218aa50fb6a9cdf08b710ad3a1cd2a0faf907939c7707d177f6fdfea89`. Banner is `@version 2.17.0`.
   Confirm handling if a byte-identical Companion 2.17.0 asset matters (publish-companion workflow
   is independent and not part of 2.18.11 app release).
5. **Migration 47 gates remain open** (production-copy rehearsal, zero-orphan preflight, lock
   measurement, cascade-retention approval, rollback verification); production upgrade
   2.17.0→2.18.11 also carries migrations 43–47. Agent 1 only ran a fresh-DB 47-migration smoke;
   Agent 3 owns the production-copy delta rehearsal.
6. **Release notes status paragraph** in `docs/RELEASE-NOTES-2.18.11.md` is prep-phase wording
   (`READY FOR REVIEW — NOT PUBLISHED`) and should be updated at actual release/deployment. README’s
   “Current production release: 2.18.11” is the prospective release claim required by
   `version-check.mjs`; live production remains 2.17.0 until deployed.

**Next step for LEAD:** review `adc52236…` on `prep/2.18.11-rehearsal`; if approved, integrate
(cherry-pick/PR) onto the release line, run CI/preflight on `main` (and complete Agent 3/5 gates),
then release owner creates `v2.18.11` from the merged commit to trigger official build/publish.
Do not publish the local chroot candidate artifacts.

## 7. Evidence index (under `/tmp/opencode/prep-2.18.11/agent1/`)

- `manifests/candidate.json` — full machine-readable candidate manifest (source, build, images, gates, smokes, issues)
- `manifests/oci-archives.sha256`, `manifests/dockerfile-sha256.txt`, `manifests/untracked-docs-sha256.txt`,
  `manifests/version-check.json`, `manifests/migration-inventory-check.txt`, `manifests/evidence-sha256.txt`
- `oci/candidate/` (OCI layout with full + short tags), `oci/tarballs/*.oci.tar`
- `logs/`: build stages (`build-*-stages.log`, `pack-remaining.log`), archive verification
  (`verify-archive-*.log`, `archive-config-validation.log`), source gates (`source-*.log`),
  runtime smokes (`migrator-fresh-db.log`, `api-boot-smoke.log`, `worker-api-ready-smoke.log`,
  `worker-server-long.log`, `web-server.log`, `image-import-smoke.log`), blocker (`buildah-test.log`).
- `build/`: `lib.sh`, `build-{api,worker,web}-stages.sh`, `pack-remaining.sh`,
  `smoke-imports-fixed.sh`, `check-migration-inventory.sh` (helper scripts used; not committed to repo).
- `src/ctx/` — `git archive` export of build commit `adc52236…` used as Docker build context.

---

# Rollback runtime build (LEAD follow-up) — 2.17.0 @ `f03b238` — **ROLLBACK_BUILT**

Local rehearsal only: no production access, push, tag, GitHub Release, GHCR/registry action, backup,
deployment or production data. `prep/2.18.11-rehearsal` working tree and the 2.18.11 candidate were
not modified. Full machine-readable record: `rollback/rollback-manifest.json`
(sha256 `722eef33b0e28cda150231e3cb51f9f45c6cd39b2aff26ca2e228dd837f70a99`); facts:
`rollback/manifests/facts.txt`; status: `rollback/ROLLBACK_STATUS` (also `ROLLBACK_STATUS`).

## Verified source

- Detached worktree `/tmp/opencode/prep-2.18.11/rollback/src` at
  **`f03b23811a9d968cd04b9dc333943b26b8e88646`** (2026-12-15T18:58:56+01:00, `Merge pull request #35
  from Cyxno/release/2.17.0`; tags at commit `v2.17.0`, `companion-v2.17.0`); clean, not on a branch.
- Versions all `2.17.0`: root, `apps/{api,web,worker,companion}`, `packages/{shared,analytics,database,torn-api}`;
  root `packageManager=pnpm@10.34.5`.
- Migrations: **42 dirs**, head `20261215130000_syncrun_partial_status`; all 42 common dirs (42 files)
  byte-identical (git blob SHA) to prep `adc52236`; 0 diffs. Migrations 43–47 exist only in prep
  (`20261224120000_trading_intelligence_circulation`, `20261225120000_market_sale_observations`,
  `20261227120000_trading_backtest_runs`, `20261228120000_ai_analyst_audit`,
  `20261229120000_trading_intelligence_user_cascades`).
- Build inputs vs prep: `docker/{api,web,worker}.Dockerfile` byte-identical; `docker-compose.yml`
  differs only in prep's pinned migrate entrypoint (`npx --yes prisma@6.19.3` vs 2.17.0 unpinned
  `npx prisma`); no effect on built runtime. Source export archive SHA-256
  `ae2b04d729b695a7f4d68b6bee1206bec566cba42163c68f3dc44063249dc933`.

## Local artifacts (same pinned base `node:22-alpine@sha256:2dcba0c1…`, same chroot+umoci method)

Build timestamp **`2026-12-24T22:42:30Z`**; archives written `22:46:52Z–22:47:02Z`; OCI layout
`rollback/oci/rollback`; portable archives `rollback/oci/tarballs/`; pre-unpacked rootfs
`rollback/unpacked/{api,worker,web,migrator}/rootfs`. Intermediates `rollback/work` (10.9 GB) removed
after packing/unpacking. No Docker daemon used; same chroot/umoci emulation as the candidate.

| Image | Local tag (short + full `2.17.0-f03b23811a9d…-local-amd64-<name>`) | Manifest digest | Config digest | Archive SHA-256 / bytes |
| --- | --- | --- | --- | --- |
| api | `2.17.0-f03b238-local-amd64-api` | `sha256:52956b69f90767c4355cca5ca8e62e54f6ac411c79cd7c70c26b8ae3e3cde341` | `sha256:bf0a92fea50b8ba0d2a0402f15852cae9799798d2825c3b1e5e8b246f3c12abd` | `c282be47b5d4d73d4692b24625e4948d5d9cf2a046e683816f053bfe44920bf4` / 144,521,728 |
| worker | `2.17.0-f03b238-local-amd64-worker` | `sha256:5300d221cbfa9664e76fe5ac9f995af0437c48b7a8fa78000a2254867d4398be` | `sha256:8e064edc7e0e57f854c0c0609dee59b25d14e37880ec9fd70b7f977d4b5830ef` | `0530dcaa6a8ef38428c3f4723fdae60dd7fc3ee83d7756f02d9de20f3a913231` / 147,922,944 |
| web | `2.17.0-f03b238-local-amd64-web` | `sha256:f86a8db0cbb6d448e5ccae6352fba92226e9f82e8a0d146b663ddca04fcebb1e` | `sha256:806443c34c0006b43b227769e30ae8621d9d9202ccbb75dce77b37e38675f90f` | `234a2a62cd39f6f7c720ebbbd2c7a4baaaa3cb72def399a51be149a74d421c8b` / 90,226,688 |
| migrator (stage helper) | `2.17.0-f03b238-local-amd64-migrator` | `sha256:5ca2938b509c6f110f76dc76cc37b6924510cc938bfdfff8f87651edd6d01606` | `sha256:25bdbda051f2f03542b9344b25c5f3487801bf40553a2c538fc4d769fb6bb0db` | `88231fa9fb671510c4f6dfb446bd37f90ead341dadb4068da29ddb9e25e2650b` / 284,756,480 |

All linux/amd64, 6 layers; labels version `2.17.0`, revision/GIT_SHA `f03b238…`, created
`2026-12-24T22:42:30Z`, source `https://github.com/Cyxno/tornscope`, licenses `AGPL-3.0-only`;
runtime config mirrors Dockerfiles (user `tornscope` uid100/gid101; api `/app/apps/api`
`node dist/index.js` expose 3000; worker `/app/apps/worker` expose none; web `/app/apps/web`
`node build/index.js` expose 5173 `PORT=5173`; migrator `/app/packages/database`
`npx prisma migrate deploy`, `HOME=/tmp`, `XDG_CACHE_HOME=/tmp/.cache`). All four archives were
re-copied/inspected successfully (`rollback/logs/archive-config-validation.log`).

## Verification performed (mostly structural/import; no DB)

- Archive integrity/config: PASS for all four. Import identity as `tornscope`: root/api/worker/web/
  companion all `2.17.0`, `GIT_SHA=f03b238…`; `@tornscope/database` exports 127 including
  `getPrismaClient`; Prisma CLI correctly absent from pruned API runtime; BullMQ import ok.
- API `buildServer` Fastify inject `/api/health` (no DB/Redis connection): **200**
  `{"status":"ok","version":"2.17.0","gitSha":"f03b238…","environment":"Production"}`.
- Web booted on `127.0.0.1:35174` as `tornscope`: `GET /` 200 HTML, `/changelog` 200 HTML,
  `/companion/tornscope-companion.user.js` 200 JS. Companion bundle **1,109,460 bytes, SHA-256
  `0d36e6218aa50fb6a9cdf08b710ad3a1cd2a0faf907939c7707d177f6fdfea89`, `@version 2.17.0`** —
  byte-identical to the published 2.17.0 Companion asset hash recorded in the 2.17.0 release run.
- Migrator Prisma CLI as `tornscope`: `./node_modules/.bin/prisma --version` and
  `npx --no-install prisma --version` both **6.19.3**, linux-musl-openssl-3.0.x, Node 22.24.0;
  42 migrations present (head `20261215130000_syncrun_partial_status`).
- **Not performed:** no DB-backed `migrate deploy` against DB-at-47, no DB-backed API/worker boot,
  no `/api/ready`, no proxied web→API request. Agent 2 owns DB-backed rollback testing.

## Launch for Agent 2 (exact commands in manifest)

`unpacked/<name>/rootfs` was unpacked from the final OCI images; only convenience `/dev/{null,zero,
random,urandom}` nodes, `/etc/resolv.conf` and `/tmp` 1777 were added for direct chroot. OCI layout
and archives are pristine. Run as root hosts-side with chroot+`su` to `tornscope`; chroot shares host
network (127.0.0.1). Manifest has copy-paste commands for migrator, api, worker, web plus an
oci-archive import recipe. Key env: `DATABASE_URL`, `REDIS_URL`; API `API_HOST=127.0.0.1`
`API_PORT=39093` `APP_BASE_URL`; worker `DATABASE_URL/REDIS_URL`; web `PORT=35175` `HOST=127.0.0.1`
`ORIGIN/APP_BASE_URL=http://127.0.0.1:35175` `API_BASE_URL=http://127.0.0.1:39093`. `API_KEY_ENCRYPTION_KEY`
must be 64 hex chars (use a disposable/test key, e.g. 64 `a`s — never production). Health: API
`/api/health` → version/GIT_SHA; `/api/ready` after worker heartbeat; worker heartbeat Redis key
`tornscope:worker:heartbeat`; web `/`, `/changelog`, `/companion/tornscope-companion.user.js`.

## Limits / notes

- Local chroot+umoci **linux/amd64 only** emulation — not Docker/CI-built, not an official release
  artifact; do not publish or deploy. No arm64 built.
- Migrator CMD is 2.17.0's unpinned `npx prisma migrate deploy`; local CLI 6.19.3 verified, so use
  `./node_modules/.bin/prisma migrate deploy` (as in manifest) or pin `npx --yes prisma@6.19.3` to
  avoid a Prisma 8 registry fetch. Whether 2.17.0 `migrate deploy` treats DB-at-47's 5 extra applied
  migrations as no-op or error is untested — Agent 2's observation.
- `rollback/src` remains a detached worktree; main workspace still `prep/2.18.11-rehearsal` @
  `adc52236` with only the 5 preserved untracked docs. Candidate `manifests/candidate.json`
  (`b32bf3c1…`) and 2.18.11 archives re-verified OK after this build.

---

# Candidate v2 correction — release-hygiene failure fixed and candidate rebuilt — **REBUILT**

Status file: `REBUILD_STATUS` (`REBUILT`); manifest:
`manifests/candidate-v2.json` (sha256 `547264d0e464039a4453322850c5bd6714591c7881f788d5e9c17ec206464894`);
facts: `manifests/facts-v2.txt`; evidence checksums: `manifests/evidence-v2.sha256`.
Local test/build only — no push/tag/publication/merge/deploy, no production access or production images.

## What failed (history preserved)

Agent 2's full run found `apps/web/tests/changelog.test.ts` failing 2 tests on the previous
candidate commit `adc52236f596374ae50153952698f9340bfcc898`: `versions[0]` and `current.version`
expected root package version **2.18.11** but `apps/web/src/lib/changelog.ts` still led with
`version: "2.17.0", current: true`. Agent 1 reproduced the same failure (2 failed / 6 passed).
Genuine version-bump omission, not a test defect; tests were not changed or weakened.

## Fix commit

- Branch `prep/2.18.11-rehearsal`, new HEAD
  **`a91322816c70d83d0ed8b2f32841dbedc436e1e0`** (2026-12-24T23:55:38+01:00,
  `fix(release): add 2.18.11 current changelog entry`), parent `adc52236…`; tree
  `0ab50ce163bf96471319cc0f03e67f89c465a7cc`.
- Only `apps/web/src/lib/changelog.ts` changed (+17/−1):
  - Added truthful `version: "2.18.11", current: true` leading entry with summary + changes grouped
    in canonical order **Added, Improved, Fixed, Technical** based on the real
    2.18.0–2.18.11 release notes: Trading Intelligence series (circulation/migration 43, market
    observations/44, Portfolio Intelligence, signals & backtests/45, opt-in disabled-by-default AI
    Analyst/46), AI validation/provider hardening, signal/portfolio/test-isolation fixes, and
    Technical notes (migrations 43–47 expand-only; migration 47 still gated; 2.18.11 adds no
    migration; production stays 2.17.0/DB42; no tagging/publication/deployment performed).
  - Set `2.17.0` `current: false`. No tests, migrations, migration baseline, or unrelated code
    touched.
- **`CHANGELOG.md` intentionally not modified:** it is stale after 2.18.6 (no 2.18.7–2.18.10
  sections); the 2.17.0 release commit `122b17f` updated `apps/web/src/lib/changelog.ts` and
  `docs/RELEASE-NOTES-2.17.0.md`, not `CHANGELOG.md`; and `CHANGELOG.md` is not read by the app,
  tests, `version-check.mjs` or preflight. Adding only a 2.18.11 section above 2.18.6 would leave an
  inconsistent gap. Recommend a separate docs reconciliation pass (backfill 2.18.7–2.18.10 if
  desired), out of scope for this minimal release-hygiene commit.

## Checks on new HEAD `a913228` (all exit 0; logs in `rebuild-checks/`)

| Check | Result | Evidence |
| --- | --- | --- |
| `pnpm exec vitest run apps/web/tests/changelog.test.ts` | **PASS — 8/8 tests** (previously 2 failed / 6 passed) | `rebuild-checks/changelog-test.log` |
| `node scripts/version-check.mjs` | PASS — all 8 packages 2.18.11, Companion 2.17.0, pnpm 10.34.5, docs claims 2.18.11 | `rebuild-checks/version-check.log` |
| `pnpm lint` | PASS (exit 0) | `rebuild-checks/lint.log` |
| `pnpm typecheck` | PASS (exit 0) | `rebuild-checks/typecheck.log` |
| `pnpm --filter @tornscope/web exec svelte-check --tsconfig ./tsconfig.json` | PASS — 0 errors, 0 warnings | `rebuild-checks/svelte-check.log` |

Not rerun by Agent 1 here: full DB-backed `pnpm test`, migration-safety DB pins, full preflight
(branch is not `main`, five preserved untracked docs, no Docker, no `TEST_DATABASE_URL`). Agent
2/LEAD should run the full suite against `a913228`.

## Rebuilt candidate v2 from `a913228` (fresh timestamp/GIT_SHA, same pinned base+method)

- Build timestamp **`2026-12-24T22:56:38Z`** (fresh vs old `22:22:32Z`); GIT_SHA/revision
  `a91322816c70d83d0ed8b2f32841dbedc436e1e0` throughout API/worker/web config env and all four
  labels; all four images rebuilt, none reused from `adc5223`.
- Source export `git archive a913228…` sha256
  `7466fb273fdf321675ba6272efd9e0c74d3b359b813cfb87fe957466acbd2c50`; pinned base
  `node:22-alpine@sha256:2dcba0c1…` (resolved amd64 `sha256:ffa7e495…`); new base-stage manifest
  `sha256:dea6b64e4542a15f9f903cc3a7fb74cdd0faf6845f522a21e13e85eb4fa328a9`.
- New artifacts: OCI layout **`agent1/oci-v2/candidate`** (index sha256
  `f6e9a997b15dd90f2e09bb8dcf5bc367fd6a0ebac97003dd6e4414d3739c82be`); archives
  **`agent1/oci-v2/tarballs/`**; tags `2.18.11-a913228-amd64-<name>` and
  `2.18.11-a91322816c70d83d0ed8b2f32841dbedc436e1e0-amd64-<name>`. `work-v2` intermediates removed.
- Single-arch linux/amd64 chroot+umoci output (not Docker/CI-built, not publishable). All four
  `linux/amd64`, 6 layers, created `2026-12-24T22:56:38Z`, version `2.18.11`, user `tornscope`.

| Image | New manifest digest | New config digest | New archive sha256 / bytes | Old manifest (adc52236) | Old archive sha256 |
| --- | --- | --- | --- | --- | --- |
| api | `sha256:9073c55fe14a3f76358e0cb22002f230da23cbd11f3348223f02f2d27bc27ec8` | `sha256:dc9a2e80292212b7eafea058c5b36645261d10e94511e4f0a6413b63214617a1` | `d867555f7aac6affd1404dff1c3f0be97b5f6a916d13530e46699835b708d47f` / 144,752,128 | `sha256:bd6739cd316b6884a07ba432a36dfb1a31f586522a50f428ac443a86f7e45099` | `1c202c2eeb597c2ff1f9c4ac1ef1942e47da02536b365febe4bcd799f7b094a3` |
| worker | `sha256:3aa569601e06ffc64887e54596baf7b923a56083e38e13517f741b16120ba4fc` | `sha256:5d58960b4f0b56169c62ee60edb416bde5588db11f8d7d005cca8f53b26fae` | `ae4c0e27395f4b59528e558d2652d003a884bb99b16370e5e17c4eb2d4646252` / 148,122,112 | `sha256:1fb4c179e9e53222d1f8e3db6094c11d729c340fe4041846d18ab8f246a49a00` | `47b34344a37bcbfa282ab9ba773858fc64dae7825230affae85dd2fbd2c47b62` |
| web | `sha256:444fc2709ff395e0dbfd18d0e032954eb2d2db36fee401a1569eaefe71ecacdb` | `sha256:5180617f4a8d3b0fb8aa4eac128d7e755c18e0102c3091bedacea0448bb40c8c` | `6ae2544017cdf14817929ee1e7119018ae0ee50e3fe2c51071992b56eb3748b7` / 90,348,544 | `sha256:e71df33eb2b0fb7a0084af510dbdedff0a3e058f489aff834f43a7a45541efc5` | `74c88228407d766c3c74edca017ca765e0828b484df156df10c92964dc48546d` |
| migrator | `sha256:e41684979a0b8ba1f305ce9bbc38467b430c2024377f481a270630814022b6d5` | `sha256:3ff422cd7137e29e77bf1ca4d97781e73a07f72d6d8aeb3b24a2443619004806` | `8ccab76290117ab6ec0b751c829bc638fbf5f39a08991ff3b12bacbd6807a212` / 285,185,536 | `sha256:9e54f54842e11899cbfe963c36d2ff84c4a5680966a22d6b81e6430f2eefe565` | `db6f01f1763b13ba74d01d5e1a8583631269e39b42dd21f10b7eb8e8ea3cc33b` |

New archives: `agent1/oci-v2/tarballs/tornscope-{api,worker,web,migrator}-2.18.11-a913228-amd64.oci.tar`;
checksums `manifests/oci-archives-v2.sha256` (all verified). Old paths `agent1/oci/candidate`,
`agent1/oci/tarballs`, `agent1/manifests/candidate.json` (sha256 `b32bf3c1…`), old
`agent1/oci/candidate/index.json` (`81fbc0ba…`) remain byte-unchanged as historical
failed-hygiene evidence.

## V2 verification (archive configs + lightweight identity/import smokes)

- Archive copy/verify + config inspection all 4 rc=0 (`oci-v2/logs/archive-config-validation-v2.log`):
  all created `2026-12-24T22:56:38Z`, version `2.18.11`, revision `a913228…`, source/licenses
  correct; API `GIT_SHA=a913228…`, workdir `/app/apps/api`, cmd `node dist/index.js`, expose
  3000/tcp; worker `GIT_SHA`, `/app/apps/worker`, no exposed ports; web `GIT_SHA`, `PORT=5173`,
  `/app/apps/web`, expose 5173/tcp; migrator labels revision `a913228…`, workdir
  `/app/packages/database`, cmd `npx prisma migrate deploy`, `HOME=/tmp`, no GIT_SHA env (matches
  Dockerfile).
- API identity as `tornscope`: root/api `2.18.11`, `gitSha=a913228…`, `@tornscope/database`
  exports 127 incl `getPrismaClient`; Prisma CLI absent in pruned API runtime (expected); Fastify
  inject `/api/health` **200** `{"status":"ok","version":"2.18.11","gitSha":"a91322816c70d83d0ed8b2f32841dbedc436e1e0","environment":"Production"}`.
- Worker identity: root/worker `2.18.11`, `gitSha=a913228…`, BullMQ import ok.
- Web identity + HTTP (as `tornscope`, `127.0.0.1:35175`): root/web `2.18.11`, Companion `2.17.0`,
  handler function; Companion bundle 1,113,738 bytes sha256
  `c20fb2017ae8f519914ed3ee69f756d81d1e58bf810a78c65dbec3e33d6a86dc`, `@version 2.17.0` (same as
  v1; rollback 2.17.0 build still reproduced published `0d36e621…`). `GET /` 200 HTML;
  `GET /changelog` **200** HTML (210,299 bytes saved at
  `oci-v2/logs/web-changelog-response-v2.html`) containing `2.18.11`, "Trading Intelligence
  series" and `Current release` context with the 2.18.11 summary; `/companion/…user.js` 200 JS.
- Migrator identity: root/database `2.18.11`, **47 migration dirs**, head
  `20261229120000_trading_intelligence_user_cascades`; local Prisma CLI **6.19.3**
  (`linux-musl-openssl-3.0.x`, Node 22.24.0).
- Not performed for v2: DB-backed migrate deploy/API/worker boot (source/data unchanged from v1
  apart from `changelog.ts`; v1 fresh-isolated-DB 47/47 smoke evidence remains in this report).
  Full test-suite rerun belongs to Agent 2/LEAD on `a913228`.

## Preserved state / remaining caveats

- Main workspace on `prep/2.18.11-rehearsal` @ `a913228…`; tracked tree clean; five untracked
  roadmap docs byte-identical (`sha256sum -c manifests/untracked-docs-sha256.txt`).
- No production access, push, tag, GitHub Release, GHCR action or deployment. No leftover listener.
- Candidate v2 remains a local single-arch linux/amd64 chroot/umoci emulation, not a publishable
  release artifact; official images must come from CI `publish-images.yml` on the actual tagged
  merged commit after CI/preflight and migration 47 gates. `docs/RELEASE-NOTES-2.18.11.md` prep
  status wording still needs updating at actual publication.
