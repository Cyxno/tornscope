# Release notes — 2.11.0

**Type:** minor release (Phase 0 historical collection closure +
historical analytics MVP). Two EXPAND-ONLY database migrations, no new
environment variables, additive and backward-compatible API changes. The
annotated tag `v2.11.0` points to the release commit; the `web`, `api` and
`worker` images published as `2.11.0` are built from the same commit
(multi-arch `linux/amd64` + `linux/arm64`).

This release closes the historical-collection gaps that made long-range
analytics unprovable, then builds the analytics on top: seven additional
money-log categories, hourly money/education snapshots, resumable
page-capped walks, Period-over-Period compare, Personal Records, a unified
Progression Timeline and a Weekly Summary. Existing history is never
rewritten, backfilled or fabricated: the new snapshot tables start empty at
deploy and the walk-resume columns start NULL.

---

## 1. Phase 0 collection closure

- **Cursor-gap fix (P0-06).** Incomplete walks (`max_pages`,
  `cursor_stalled`, `callback_stop`) no longer advance any cursor —
  category, resource watermark, attacks or events. Affected categories stay
  hot-due and drain on later runs instead of silently skipping a history
  segment. This prevents *new* gaps; categories already gapped in
  production still need the documented one-time restart-backfill.
- **Money + education snapshots (P0-01/P0-02).** Hourly `MoneySnapshot`
  rows from `/user/money` and change-gated `EducationSnapshot` rows from
  `/user/education` (poll-window completion dating only — never fabricated).
  Both tables start empty at deploy; their history accumulates from the
  upgrade onwards.
- **Seven-category fetch widening (P0-03/P0-04/P0-05).** Money-log
  collection now also covers vault, hunting, missions, racing, bounties,
  education and ammo, with vault→money routing and an ammo expense plan.
  Existing profiles backfill the widened categories from their
  initial-window start (bridge capped at the window start, never at the
  newest watermark).
- **Resumable walks (P0-07, promoted from contingent to required during
  review).** A page-capped backward walk persists its boundary and resume
  position (`walkBoundary` / `walkResumeBefore` / `walkInitial` /
  `walkNewestSeen` on `SyncState` and `SyncCategoryState`, chain-global
  newest driving the completion cursor) and resumes segment-by-segment
  across runs instead of restarting at the newest page. Existing rows read
  NULL = no walk in flight.
- **SyncRun retention (P0-08).** `SyncRun` rows are pruned to 90 days in
  daily maintenance (per profile, batched, count-logged); audit totals are
  window-labelled.

## 2. Historical analytics MVP

- **Period-over-Period engine** (`packages/analytics`): money, networth,
  counter and battlestat adapters over the existing engines, plus
  `resolvePreviousWindow` in the shared contracts. Compare blocks are
  available on Dashboard, Economy and Progression (`?compare=prev`) with
  `CompareToggle` / `DeltaChip` UI. Truncation is split per side
  (`truncatedCurrent` / `truncatedBaseline`) and downgrades the affected
  side to a partial/coverage state instead of presenting truncated figures
  as complete.
- **Personal Records** (`GET /api/records` + Personal Records section):
  records are gathered over the full collected history, fixing the former
  92-day mislabel at the source; every record carries an explicit window
  descriptor.
- **Progression Timeline**: a unified Section-E timeline inside
  `/progression`, aligned newest-first with the bars evidence.
- **Weekly Summary**: `GET /api/weekly-summary?week=` plus a weekly view on
  `/today` (SSR-safe week parameter via `$app/state`), and a
  `weekly_summary_ready` notification producer with a Monday-local gate and
  content-week deduplication — one summary per week, never replayed.
- **Honesty contracts throughout**: unproven windows return `null` +
  coverage, never zero; education completions are poll-window dated; ammo
  semantics remain `unknown` in economy lenses (pre-existing since 2.6.0,
  unchanged by this release).

## 3. Migrations (deploy order matters)

| Migration | Classification | Effect |
|---|---|---|
| `20261210090000_p0_money_education_snapshots` | SAFE EXPAND (new tables only) | Creates `MoneySnapshot` + `EducationSnapshot` with `(userId, capturedAt)` indexes and FK cascades. Empty at deploy. |
| `20261210120000_p0_walk_resume_columns` | SAFE EXPAND (nullable adds) | Adds nullable walk-resume columns to `SyncState` + `SyncCategoryState`. Existing rows read NULL. |

No existing table, column or row is altered, backfilled or dropped. The
one-shot `migrate` service runs `prisma migrate deploy` before api/worker
start in every Compose variant: apply the 2.11.0 images **migrate-first**,
never start 2.11.0 api/worker against an un-migrated (2.10.3) database, and
never hand-edit `_prisma_migrations`. Production-copy rehearsal
(2026-12-10, genuine `pg_dump` of the live 2.10.3 database restored into an
isolated PostgreSQL 16): both migrations applied cleanly, every
pre-existing row count identical before/after (47 tables; only
`_prisma_migrations` 34 → 36 and the two new empty tables differ), walk
columns NULL on all existing rows, second `migrate deploy` a no-op, and the
2.11.0 api/worker booted against the migrated copy reaching
`/api/ready = ready`.

## 4. Scope and compatibility

- Additive API surface only (`/api/records`, `/api/weekly-summary`,
  `?compare=prev`); no endpoint removals or contract breaks.
- No new environment variables; no Compose topology change (the production
  Unraid Compose and its `TORNSCOPE_VERSION` selector are unchanged except
  for the version value and, in the worktree pins, the digest-pinned
  web/worker image references — see §10.3).
- All nine workspace manifests, `.env.example`, the `docker-compose.yml`
  pin comment, `packages/shared` branding (`publicVersion`, stale at
  v2.10.2 since 2.10.3 — corrected here), README and
  `docs/ENVIRONMENTS.md` report `2.11.0`; `scripts/version-check.mjs`
  proves manifest coherence.
- The 2.11.0 in-app changelog entry supersedes 2.10.3 as `current`; the
  2.10.3 entry (travel pre-landing fix) remains in history below it.

## 5. Validation performed

Executed for this release candidate (2026-12-10):

- Full DB-backed test suite against PostgreSQL (UTC, CI-equivalent):
  2,399 passed / 2 failed on the integrated tree — the two failures being
  the pre-existing changelog pair (`package.json` 2.10.3 vs changelog top
  2.10.2), fixed by this release's changelog entry. Re-run on the final
  2.11.0 tree: **2,401 passed / 0 failed** (191 files). One intermittent
  parallel-scheduling failure observed in `multi-user-isolation`
  (owner row deleted by a concurrent suite sharing the test DB; passes
  isolated 11/11 and on full re-run) — test-harness property, not product
  behaviour. `privacy-rehab-regressions` (14/14) passes under UTC
  PostgreSQL as in CI/production; it fails only when the database session
  timezone is non-UTC (naive-timestamp columns + SQL `now()`), an
  environment precondition documented in the readiness report.
- Lint 0 errors, typecheck clean, svelte-check 0/0, route integrity PASS,
  `pnpm build` PASS (re-run on the final 2.11.0 tree).
- `docker compose config --quiet` for `docker-compose.yml`,
  `docker-compose.dev.yml`, `docker-compose.unraid.yml`, base+build, and
  the active production Compose file — all valid on the Docker host.
- Image builds for web/api/worker + migrator from the release tree, and
  the CI Docker smoke test green end-to-end (`/api/ready` ready, web 200,
  build identity == baked GIT_SHA, 35 external production containers
  verified unchanged) — executed on both the integrated tree and the final
  2.11.0 release tree.
- Production-copy migration rehearsal as described in §3.
- Not executed without a push (by design): hosted GitHub Actions CI and
  GHCR publication — both run on the tag push; local replication of every
  CI step above is the pre-push evidence.

## 6. Images and build identity

Published tags (on pushing the annotated `v2.11.0` tag):
`ghcr.io/cyxno/tornscope-{web,api,worker}:2.11.0` plus matching full-SHA
tags; the floating `latest` / `2.11` / `2` tags promote only after all
three exact images published. Every image carries
`org.opencontainers.image.revision=<release commit>` and
`org.opencontainers.image.version=2.11.0`; the API stamps the same SHA in
`x-tornscope-build`. The GitHub Release is published by
`create-github-release.yml` from these notes. Tags are never re-pointed;
a broken release ships as a new patch version.

## 7. Known limitations carried (documented, non-blocking)

Extreme-history evidence-cap asymmetry (250k bars vs 20k/family caps,
LOW) · caller-less records cache invalidation (TTL-bounded, LOW) ·
custom-range boundary-day asymmetry (LOW) · progression counters not yet on
the engine adapter (LOW) · snapshot-select duplication ×4 (drift accepted
short-term) · pre-existing `LOG_CATEGORY_ROUTES` dead code · ammo
`unknown` semantics (since 2.6.0). Assumed Torn `to=`-parameter semantics in
resume walks are unverified live; failure mode degrades to gated re-walk
(no data loss), detectable via `max_pages` telemetry. A live catalog-title
audit for the widened money keywords remains an operator follow-up.

## 10. Operator upgrade runbook (Unraid production)

> Procedure only — execute under a separate, explicit release authorization.

### 10.0 Verified topology

Active Compose: `/mnt/cache/appdata/tornscope/compose/docker-compose.yml`
with `.env` alongside it. The host uses **GHCR prebuilt images**; the
`migrate` service reuses the API image with
`entrypoint: ["npx","prisma","migrate","deploy"]`. `TORNSCOPE_VERSION` in
`.env` is the version selector. PostgreSQL data stays on the direct pool
path `/mnt/cache/appdata/tornscope/postgres`; Redis has no published port.
`scripts/deploy-prod.sh` and `docker-compose.unraid.yml` describe the
retired local-build topology and MUST NOT be used on this host. Note that
the production Compose currently pins `web` and `worker` by digest to
2.10.3 corrective images (`2.10.3-web-601b530@sha256:…` and
`2.10.3@sha256:…`): §10.3 updates those pins to the verified 2.11.0
digests from the publish run — bumping `TORNSCOPE_VERSION` alone does not
move the pinned services.

### 10.1 Pre-upgrade checks (read-only)

From the active Compose directory: `grep '^TORNSCOPE_VERSION=' .env`,
`sha256sum docker-compose.yml .env`, `docker compose -f docker-compose.yml
config --quiet`, `docker compose -f docker-compose.yml ps`, `docker ps`,
`curl -s http://127.0.0.1:3100/api/ready`, web HTTP 200, current
`x-tornscope-build` (expect `a43e17ea…` on api; web serves the 601b530
corrective build), and a row-count baseline (`_prisma_migrations` head =
`20261207120000_notification_event_lifecycle`, 34 migrations). Verify GHCR
`2.11.0` publication and that each image's revision equals the `v2.11.0`
release commit before changing anything. Confirm PostgreSQL timezone is
UTC (`SHOW timezone;`) — the schema's naive timestamps assume it.

### 10.2 Backup verification (mandatory)

Take a fresh `pg_dump -Fc` of the production database into
`/mnt/user/appdata/tornscope/backups/` (timestamped, preserved — never
overwrite the 2026-11-01 dump), copy `.env` and `docker-compose.yml` to
timestamped `.bak-pre-2.11.0-…` siblings, and record the running image
references/digests (current rollback set: api `2.10.3`, worker
`2.10.3@sha256:42e66a91…`, web `2.10.3-web-601b530@sha256:f5360dcf…` — all
still present locally and on GHCR). Verify the dump restores cleanly in an
isolated rehearsal container (`scripts/rehearse-prod-upgrade.sh <dump>`
with this release's tree is the established path and was executed for this
release); never restore it into production as part of a routine upgrade.

### 10.3 Upgrade

```bash
cd /mnt/cache/appdata/tornscope/compose
cp -a .env .env.bak-pre-2.11.0-$(date +%Y%m%d-%H%M%S)
cp -a docker-compose.yml docker-compose.yml.bak-pre-2.11.0-$(date +%Y%m%d-%H%M%S)
sed -i 's/^TORNSCOPE_VERSION=.*/TORNSCOPE_VERSION=2.11.0/' .env
# update the digest-pinned web/worker image lines to the verified
# 2.11.0 tags+digests recorded by the publish-images run
docker compose -f docker-compose.yml config --quiet
docker pull ghcr.io/cyxno/tornscope-api:2.11.0
docker pull ghcr.io/cyxno/tornscope-worker:2.11.0
docker pull ghcr.io/cyxno/tornscope-web:2.11.0
docker compose -f docker-compose.yml up -d migrate
#   expect: applies 20261210090000 + 20261210120000, then Exited (0);
#   _prisma_migrations head becomes 20261210120000_p0_walk_resume_columns (36)
docker compose -f docker-compose.yml up -d api worker
docker compose -f docker-compose.yml up -d web
```

Expected downtime: migrate ~seconds (additive DDL on empty/new structures);
api/worker/web recreate only — no PostgreSQL/Redis restart. Never
recreate/remove PostgreSQL or Redis volumes. Never run migrations manually
against production outside the `migrate` service.

### 10.4 Health and verification

Poll `/api/ready` for `{"status":"ready","database":"ok","redis":"ok","worker":"ok"}`,
confirm web 200 through `https://tornscope.cyxno.eu` (Caddy → `:5173`),
`x-tornscope-build == <v2.11.0 release commit>` on API responses, all
containers healthy, `migrate` exited 0 — and then verify the new behaviour,
not just liveness:

- row counts vs the §10.1 baseline: only `_prisma_migrations` (+2) and
  append-only growth; no table shrinks;
- worker logs show the widened money categories being walked for existing
  profiles without a spike of `max_pages` stalls, and no repeated
  cursor-stall loops;
- `MoneySnapshot` rows appear within the first hourly cycle (change-gated
  `EducationSnapshot` rows appear on education state changes);
- Overview / Economy / Progression compare toggle renders previous-period
  deltas with coverage labels; Records page and Progression Timeline load;
  Weekly Summary renders on Today and the Monday producer is armed (no
  duplicate weekly notifications);
- notifications/alerts still deliver (travel warnings intact — this
  release includes the 2.10.3 fix lineage);
- no new error classes in api/worker logs over the first hours.

Watchtower runs daily on this host with no scope labels: exact-version and
digest pins are unaffected, but do not deploy `TORNSCOPE_VERSION=latest`.

### 10.5 Rollback

**Preferred (application-only, schema-compatible):** restore
`TORNSCOPE_VERSION` and the web/worker digest pins from the §10.2 backups,
`docker compose up -d migrate api worker web` (migrate is a no-op on the
expanded schema), and verify `/api/ready` + `x-tornscope-build` return to
the 2.10.3 set. The expanded schema is harmless to 2.10.3 code: the new
tables stay unused, walk columns stay NULL, and snapshot rows collected
since the upgrade are preserved untouched. Do not re-point published tags.

**Last resort (database restore):** only if the migration itself corrupted
data (not observed in rehearsal). Stop the stack, restore the §10.2 dump
into the production database (this reverts `_prisma_migrations` to the
pre-2.11.0 head consistently — never edit that table by hand), then start
the 2.10.3 images. Accept the data-loss window explicitly: every row
written after the backup — post-upgrade snapshots, sync history,
notifications — is discarded. Verify row counts against the §10.1 baseline
and first-hours sync health after either rollback path.
