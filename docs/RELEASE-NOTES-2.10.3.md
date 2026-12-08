# Release notes — 2.10.3

**Type:** patch release (travel notification correctness). No schema
migration, no new environment variables, no API or web runtime change.
Release commit `a43e17ea51b03f7078ed49416fa4843a8f37dc61`; the annotated
tag `v2.10.3` points to that commit. The `web`, `api` and `worker` images
published as `2.10.3` are built from the same commit (multi-arch
`linux/amd64` + `linux/arm64`).

This release restores the travel pre-landing warnings that stopped firing
with the Torn API v2 live payload. Everything else in 2.10.2 — the
deadline scheduler, lifecycle ledger, push policy, alert engine and
schema — is preserved unchanged.

---

## 1. Travel pre-landing warnings restored

`fetchLiveTimers()` checked a legacy v1 `travel.traveling` boolean that the
v2 `/user` response never returns. The travel branch was therefore always
"unobserved": no flight was recorded in `previousState`, no landing instant
was available to `reconcileTravelDeadlines()`, and the T-10 / T-5 / T-2
pre-landing deadlines were never persisted or delivered.

The live reader now:

- treats a v2 travel selection with `time_left > 0` as **in flight**;
- uses `arrival_at` as the **stable landing instant** when it is a future
  timestamp, falling back to `now + time_left` when `arrival_at` is missing
  or in the past;
- observes a grounded selection (`time_left` 0) as **no flight** without
  cancelling or fabricating a schedule;
- keeps an entirely missing selection **unobserved** (F13) — no invented
  landing;
- still accepts legacy v1 payloads whose `traveling` boolean is present.

A focused regression test exercises the v2 flying/grounded/missing/legacy
payloads and the full T-10/T-5/T-2 deadline lifecycle, including duplicate
evaluation and a JSON round-trip (simulated worker restart).

## 2. Stale `nextEligibleAt` situation

A future `nextEligibleAt` left in `NotificationState` could suppress live
evaluation before the v2 detection fix, even while a travel deadline was
due. With the deadline-aware due check and bounded wake (already shipped in
2.10.2) and the corrected v2 observation, live evaluation resumes; the
affected production state was cleared to allow the next tick. This is an
operational state correction, not a new migration: no schema change and no
data rewrite beyond that single notification-state row.

## 3. Scope and compatibility

- No database migration: 2.10.3 uses the 2.10.2 schema as-is. The one-shot
  `migrate` service remains a no-op idempotency gate.
- No new environment variables; no change to API or web runtime behavior.
- No re-implementation of the travel fix: it is the existing hotfix commit
  `a43e17ea51b03f7078ed49416fa4843a8f37dc61`, integrated into `main` by
  fast-forward without rewriting commits or re-pointing published tags.
- The nine workspace manifests and the root manifest all report `2.10.3`.

## 4. Validation performed

- Focused travel regression: 5/5 passed.
- Worker + shared suites: 670 passed, 82 skipped (database-gated suites).
- `pnpm typecheck`, `pnpm lint` (0 errors), svelte-check (0 errors /
  0 warnings), `pnpm build`, `node scripts/version-check.mjs`.
- `docker compose config -q` for base, dev, unraid and build variants with
  CI-style placeholder values, plus the active production Compose file.

## 5. Images and build identity

Published tags: `ghcr.io/cyxno/tornscope-{web,api,worker}:2.10.3` and the
matching full-SHA tags. Every image carries
`org.opencontainers.image.revision=a43e17ea51b03f7078ed49416fa4843a8f37dc61`
and `org.opencontainers.image.version=2.10.3`; the API stamps the same SHA
in `x-tornscope-build`. The floating `latest` / `2` / `2.10` tags move only
after all three exact images published.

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
retired local-build topology and MUST NOT be used on this host.

### 10.1 Pre-upgrade checks (read-only)

From the active Compose directory: `grep '^TORNSCOPE_VERSION=' .env`,
`sha256sum docker-compose.yml .env`, `docker compose -f docker-compose.yml
config --quiet`, `docker compose -f docker-compose.yml ps`, `docker ps`,
`curl -s http://127.0.0.1:3100/api/ready`, web HTTP 200 and the current
`x-tornscope-build`. Verify GHCR `2.10.3` publication and that each image's
revision equals the release commit before changing anything.

### 10.2 Backup verification (mandatory)

Take a fresh `pg_dump -Fc` of the production database, copy `.env` and
`docker-compose.yml`, and record the running image references/digests.
Verify the dump is restorable in an isolated rehearsal container; never
restore it into production as part of a routine upgrade.

### 10.3 Upgrade

```bash
cd /mnt/cache/appdata/tornscope/compose
cp -a .env .env.bak-pre-2.10.3-$(date +%Y%m%d-%H%M%S)
sed -i 's/^TORNSCOPE_VERSION=.*/TORNSCOPE_VERSION=2.10.3/' .env
docker compose -f docker-compose.yml config --quiet
docker pull ghcr.io/cyxno/tornscope-api:2.10.3
docker pull ghcr.io/cyxno/tornscope-worker:2.10.3
docker pull ghcr.io/cyxno/tornscope-web:2.10.3
docker compose -f docker-compose.yml up -d migrate   # expect Exited (0), no pending migrations
docker compose -f docker-compose.yml up -d api worker
docker compose -f docker-compose.yml up -d web
```

Never recreate/remove PostgreSQL or Redis volumes. Never run migrations
manually against production. The worker already running the verified
`2.10.3` hotfix image must not be rolled back to an older tag.

### 10.4 Health and verification

Poll `/api/ready` for `{"status":"ready","database":"ok","redis":"ok"}`,
confirm web 200, `x-tornscope-build == a43e17ea…` on API responses, all
expected containers healthy, `migrate` exited 0, and no duplicate travel
warning keys or replayed history. Compare row counts with the §10.1
baseline; no schema change means no expected data delta from migration.

### 10.5 Rollback

If health, build identity or data integrity fails, stop the rollout and
restore `TORNSCOPE_VERSION` from the `.env` backup, keeping the database
and volumes untouched. Do not re-point the published tag or rebuild an
older image for the worker: a rollback would undo the travel fix and is
only acceptable when explicitly authorized. GHCR `2.10.2` tags remain
available for a separately authorized application rollback of API/web.

---

## 11. Web-only changelog correction (post-release)

The tagged release commit `a43e17ea51b03f7078ed49416fa4843a8f37dc61`
predates the in-app changelog update in commit
`d17bc3df25005022bfb2878e4bf89fb114d8eccb`. The published
`tornscope-web:2.10.3` image therefore still renders `2.10.2` as the current
release, even though the API/worker version and build identity are correct.

This correction is deliberately **web-only**:

- `v2.10.3`, its annotated tag object, the GitHub Release, the existing
  `web`/`api`/`worker:2.10.3` tags, the release commit, API, worker,
  PostgreSQL and Redis are all left untouched.
- A corrective commit on `main` carries this note and a dedicated workflow
  that rebuilds **only** the web application from that commit with
  `GIT_SHA` set to the corrective commit.
- The new image is published under a new, non-colliding tag
  `2.10.3-web-<short-sha>` with
  `org.opencontainers.image.version=2.10.3` and
  `org.opencontainers.image.revision=<corrective commit>`. It is never
  pushed to the existing `2.10.3`, `2.10` or `latest` tags.
- Production pins only the `web` service to the new digest-bearing tag;
  the one-shot `TORNSCOPE_VERSION` selector and all other services are
  unchanged. Rollback is a restore of the pre-correction Compose backup.

No new version number, no new migration, no patch release: changing all
nine manifests to `2.10.4` would rewrite the release identity and require
API/worker rebuilds that this correction explicitly excludes.
