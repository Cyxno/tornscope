# Safe future Docker Compose proposal — TornScope 2.18.11 (advisory only, nothing applied)

Author: Agent 4 (Infrastructure & Isolation), 2026-12-24. **No production file was edited.** This document is a recommendation for the LEAD / release owner; every production action below requires the user's explicit authorization.

## 1. Current production facts this proposal is based on (verified read-only 2026-12-24 23:20–23:28 CET)

| Item | Observed value |
|---|---|
| Host | Unraid 7.4.1, kernel 6.18.64-Unraid, Docker Server 29.8.2, Compose v2.40.3 |
| Active prod compose | `/mnt/cache/appdata/tornscope/compose/docker-compose.yml` (7674 bytes, mtime 2026-12-15 21:21; pre-2.17.0 backup is 7488 bytes) |
| Project name | `tornscope` (`docker compose ls`: running(5), shows **two** config files, see label drift) |
| Containers | `tornscope-postgres-1` (e80c67886c40, created 2026-12-17T03:02:30Z), `tornscope-redis-1` (09f0eabc2ba3, 2026-12-14T22:46:39Z), `tornscope-api-1` (11d99207050b), `tornscope-worker-1` (76ca54a5380d), `tornscope-web-1` (b41b3735c9a1) all created 2026-12-15T20:21:47Z; no migrate/one-off containers present; all healthy, RestartCount=0 |
| Postgres | `postgres:16-alpine` **floating tag**, running PG **16.16** (`x86_64-pc-linux-musl`), image ID `sha256:f67ed0fd…`, amd64 child manifest `sha256:a21b89cb…`; current upstream `postgres:16-alpine` index digest **`sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93`** resolves to the same amd64 child/config `f67ed0…` (verified via Docker Hub registry API) |
| Redis | `redis:7-alpine` **floating tag**, running Redis **7.4.12**, image ID `sha256:bb895302…`, amd64 child `sha256:e4ee3e03…`; current upstream `redis:7-alpine` index digest **`sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe`** resolves to the same child (verified) |
| API/Web/Worker | digest-pinned `ghcr.io/cyxno/tornscope-api@sha256:3ac658b9…`, `-web@sha256:32dec9af…`, `-worker@sha256:7557f3af…` (2.17.0, revision `f03b23811a9d968cd04b9dc333943b26b8e88646`). Worker image has a second RepoDigest `sha256:390970ba…` on the same image ID (index vs manifest; compose pin `7557f3af…` works) |
| migrate (2.17.0 prod bootstrap) | `image:` api digest `3ac658b9…`; `working_dir: /app/packages/database`; `entrypoint: ["npx","--yes","prisma@6.19.3","migrate","deploy"]`; `depends_on: postgres: service_healthy`; runs as image user `tornscope` (non-root); **no** `security_opt`/`cap_drop`/`read_only`/tmpfs/HOME/XDG overrides; fetches `prisma@6.19.3` from npm registry at container start (runtime network supply-chain dependency) |
| DB | PG 16.16, role `tornscope` LOGIN SUPERUSER CREATEDB CREATEROLE; DB `tornscope` owner `tornscope`, collation en_US.utf8, only extension plpgsql; DB size 474 MB; `_prisma_migrations` latest 20261215130000_syncrun_partial_status |
| Redis runtime | no `requirepass`, protected-mode no, bind `* -::*`, not published; `--save "" --appendonly yes --appendfsync everysec`, maxmemory 0 noeviction, 526 keys, 36 MB appdata |
| Watchtower | `ghcr.io/nicholas-fedor/watchtower:latest` (self-updated to 1.26.0 at 2026-12-24T03:00:26Z, image `sha256:d7380264…`), cmd `--schedule "0 0 4 * * *" --cleanup --notification-report --notifications-level info` (daily 04:00 CET = 03:00 UTC; **next run 2026-12-25T03:00:00Z**), no `--label-enable`/`--scope`/`--disable-containers`/`--monitor-only`/`--no-pull`, `/var/run/docker.sock` mounted **rw**, self-update label present; the 5 tornscope containers have **no** watchtower enable/disable labels → all are in scope |
| Label drift | `tornscope-postgres-1` compose labels point to `com.docker.compose.project.config_files=/workspace/tornscope/docker-compose.unraid.yml`, `working_dir=/workspace/tornscope` (path no longer exists); the other 4 point to `/mnt/cache/appdata/tornscope/compose/docker-compose.yml`. `docker compose ls` therefore lists both config files for project `tornscope` |
| Storage/network | Bind mounts only: postgres `/mnt/cache/appdata/tornscope/postgres`→`/var/lib/postgresql/data` (589 MB), redis `/mnt/cache/appdata/tornscope/redis`→`/data` (36 MB); no named tornscope volumes; network `tornscope_default` bridge, containers 172.22.0.2–.6; disk `/mnt/cache` 261 GB free (45% used); host 63.8 GB RAM, 44.5 GB available |
| Latest backup | `/mnt/cache/appdata/tornscope/backups/pre-20261221-040001` (dir 700): `tornscope-20261221-040001.sql.gz` (24,657,633 B plain SQL gzip), `.env`, `docker-compose.yml` (7674 B), `SHA256SUMS`, `backup.meta` |

Additional registry verification: the repo's current `docker-compose.yml` pins postgres to `postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6`, which resolves to a **different** amd64 manifest `sha256:5d522d0586817f1c679d9ae2c1952fc2989fefe65d48738982b48501c558f6ee` (also PG 16.16, built 2026-12-08) than what production runs (`e7642…`/`a21b89…`, built 2026-12-16). Both are PG 16.16; aligning on the digest production actually runs avoids an unplanned image switch.

## 2. Risks to close before/at the 2.18.11 deployment

1. **Watchtower is time-sensitive and unscoped.** It recreates any container whose tag resolves to a new digest and `--cleanup` removes old images. Postgres and Redis are protected only by the accident that upstream tags have not changed since the prod images were pulled. It also holds the Docker socket rw and is itself a floating `:latest` with self-update enabled. Next run is 2026-12-25T03:00Z.
2. **Floating tags on postgres/redis** conflict with the otherwise digest-pinned posture; a `docker compose pull`/`up` or Watchtower run can silently swap the DB/Redis image (including a future PG 16.17/Redis 7.4.13).
3. **migrate 2.17.0 service is unhardened and pulls Prisma from npm at runtime.** Even the repo 2.18.11 compose (which adds hardening + HOME/XDG) still executes `npx --yes prisma@6.19.3` at container start. A registry outage can fail the deploy; a compromised/mutated registry package is executed with DB superuser credentials.
4. **Label drift on postgres** makes `docker compose` project metadata inconsistent (two config files listed, postgres labelled with a deleted path). A compose operation will recreate postgres to reconcile it; that must be planned (backup already exists; container restart expected) rather than discovered mid-deploy.
5. **Prod DB role `tornscope` is SUPERUSER** with the app's own credentials (mirrors official-postgres-image bootstrap). Follow-up least-privilege hardening is advisable, but out of scope for 2.18.11.

## 3. Recommended compose changes (to be applied only after explicit approval)

### 3.1 Pin every image by digest

```yaml
postgres:
  image: postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93   # PG 16.16, same amd64 image prod runs (config f67ed0…)
redis:
  image: redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe      # Redis 7.4.12, same amd64 image prod runs (config bb8953…)
migrate:
  image: ghcr.io/cyxno/tornscope-api@sha256:<2.18.11 api multi-arch/index digest>   # same digest as api, resolved by release process
api:
  image: ghcr.io/cyxno/tornscope-api@sha256:<2.18.11 api digest>
worker:
  image: ghcr.io/cyxno/tornscope-worker@sha256:<2.18.11 worker digest>
web:
  image: ghcr.io/cyxno/tornscope-web@sha256:<2.18.11 web digest>
```

Rules:
- No `:latest`, no `:2.17.0`/`:2.18.11` tags alone, no `${TORNSCOPE_VERSION:-latest}` defaults in the production file. Resolve the multi-arch/index digest from the registry after the release images are pushed, record all three digests in the release notes, and use the same api digest for `migrate` and `api` so migrations and runtime are guaranteed to be the same build.
- Keep the 2.17.0 digests (`api 3ac658b9…`, `worker 7557f3af…`, `web 32dec9af…`) recorded for rollback; they are already in the 2.17.0 prod compose and in the pre-2.17.0 backups.
- If the repo's `docker-compose.yml` pin `38fc304a…` (PG 16.16, Dec 8 build) is kept instead of `e7642…`, document that it is a different base image build than production currently runs; do not mix. `7f7d30b7…` for Redis already matches production.

### 3.2 Watchtower labels and scopes

Preferred end state: **Watchtower must not auto-update TornScope containers.** Add to every TornScope service (`postgres`, `redis`, `migrate`, `api`, `worker`, `web`):

```yaml
labels:
  com.centurylinklabs.watchtower.enable: "false"
```

- If the host-wide Watchtower must remain untouched (it manages other stacks too), the label alone excludes these containers even without `--label-enable` (Watchtower's default mode skips containers explicitly labelled `false`). Verify in Watchtower logs the next run reports them skipped/not updated.
- Stronger host hygiene (separate change, needs authorization): run Watchtower with `--label-enable` (opt-in only) and/or `--scope tornscope` where applicable, replace `--cleanup` with delayed cleanup or none, pin the Watchtower image by digest instead of `:latest`, and avoid self-update. At minimum, before any 04:00 CET run during the deployment window, either finish deployment outside the window or temporarily stop Watchtower (authorized change); never edit its config blindly.
- Because adding labels changes container config hashes, the first `compose up -d` will recreate containers anyway; that is the right moment to also reconcile postgres label drift.
- Watchtower mounts `/var/run/docker.sock` rw; that is root-equivalent. Restrict who can change its config and keep the notification URL secret file read-only as today.

### 3.3 Start order and dependencies

```
postgres (healthy) ─┐
redis    (healthy) ─┴─> migrate (completed successfully) ─> api (healthy) ─> web
                                                           └> worker (healthy)
```

- `migrate`: `restart: "no"`, `depends_on: postgres: condition: service_healthy`; one-shot. Do not leave a completed migrate container with a restart policy.
- `api` and `worker`: `depends_on: migrate: condition: service_completed_successfully`, `redis: condition: service_healthy` (already present in repo compose).
- `web`: change from `depends_on: [api]` to `api: condition: service_healthy` so the frontend never starts against a failing API.
- Compose `up -d` performs the order; for operator checks: `docker compose ... up -d postgres redis`, wait healthy; `docker compose ... run --rm migrate` / `up --exit-code-from migrate migrate`; then `up -d api worker web`. With the dependency graph defined, a single `up -d` is sufficient and less error-prone.
- Run compose from `/mnt/cache/appdata/tornscope/compose` using the checked-in production compose and `.env` (`--env-file .env`), not from the removed `/workspace/tornscope`. First do a read-only `docker compose ... config -q` review; `up -d` recreates containers whose config hash differs (including `tornscope-postgres-1` due to label drift) and removes one-off `tornscope-migrate-1` leftovers only with `--remove-orphans` if present (currently none).

### 3.4 Healthchecks

| Service | Current | Recommendation |
|---|---|---|
| postgres | `pg_isready -U $POSTGRES_USER -d $POSTGRES_DB`, 10s/5s/10 | keep; add `start_period: 20s` |
| redis | `redis-cli ping`, 10s/5s/10 | keep if no auth; if `requirepass` is ever added, use `REDISCLI_AUTH` from env in the check; add `start_period: 10s` |
| migrate | none (one-shot) | none; rely on exit code |
| api | `node -e fetch('http://localhost:3000/api/health')`, 15s/5s/5 | keep; add `start_period: 30s` |
| worker | Node ioredis heartbeat age < 180000 ms, 30s/10s/3, start_period 30s | keep |
| web | `node -e fetch('http://localhost:5173/')`, 30s/5s/5 | keep; add `start_period: 15s` |

### 3.5 migrate bootstrap (2.18.11 behavior and target)

- 2.17.0 production bootstrap: `entrypoint: ["npx","--yes","prisma@6.19.3","migrate","deploy"]`, `working_dir: /app/packages/database`, api image digest, defaults for hardening/HOME. The repo 2.18.11 compose already pins Prisma CLI `6.19.3` (commit `6784499`) and adds `no-new-privileges`, `cap_drop: ALL`, `read_only: true`, `tmpfs: /tmp`, `HOME=/tmp`, `XDG_CACHE_HOME=/tmp/.cache`.
- Remaining gap in both: **Prisma CLI is still fetched from npm when the container starts** (`npx --yes prisma@6.19.3`). Target: bake the Prisma CLI into the API image's migrator stage at build time (already present for the repo's `migrator` build stage) and make the production image entrypoint use the image-local CLI, e.g. `entrypoint: ["npx","--no-install","prisma","migrate","deploy"]` with `prisma` resolved from the image's own `node_modules`, or a dedicated `migrator` image digest; then `migrate` needs **no outbound network** except Postgres. Verify the image contains `packages/database/prisma` schema + migrations at the same revision as `api`.
- Keep `DATABASE_URL` pointing at `postgres:5432` inside the compose network; migration credentials must match the app role (prod: `tornscope`). Never run `migrate` from the host against the isolated rehearsal DB vs prod mix-up: rehearsal uses `127.0.0.1:55432` with throwaway URL; prod uses compose DNS `postgres:5432`.
- Deployment gate: take/verify an existing backup before migration (already have `pre-20261221-040001`, but a fresh pre-deploy backup is a user/Agent2 decision; none was created here). Migrate 43–47 must be rehearsed on the isolated PG16.16 restore first (Agent2/Agent3).

### 3.6 Volumes, network, hardening

- Keep bind mounts on the direct pool (`/mnt/cache/appdata/tornscope/postgres` → `/var/lib/postgresql/data`, `/mnt/cache/appdata/tornscope/redis` → `/data`); never move Postgres to `/mnt/user` (shfs). No shared writable volumes for api/worker/web (they have none today; keep `read_only: true`, `cap_drop: ALL`, `no-new-privileges:true`, `tmpfs: /tmp`).
- Keep `redis` unpublished; `api` on `127.0.0.1:3100:3000`; `postgres` on `127.0.0.1:5432:5432`; `web` on `0.0.0.0:5173:5173` unless LAN exposure is intentionally changed. Use the compose-default dedicated bridge network; no `network_mode: host`.
- Optional hardening for postgres/redis containers: add `security_opt: [no-new-privileges:true]` and test (both official entrypoints drop from root to postgres/redis via gosu/su-exec; `cap_drop: ALL` may break their entrypoint chown/drop — validate in a non-prod environment before adopting; do not copy api's `cap_drop: ALL` blindly).
- Redis has no `requirepass` today. It is not published, so this is acceptable for 2.18.11; if added later, update `REDIS_URL` for api/worker and the healthcheck in the same change.
- Postgres role least privilege (future): migrate to a non-superuser owner role plus separate migration role; requires ownership transfer and careful backup/restore testing — not part of 2.18.11 deploy.

### 3.7 Suggested label set for each service (example, not applied)

```yaml
services:
  postgres:
    image: postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
    labels:
      com.centurylinklabs.watchtower.enable: "false"
      net.unraid.docker.icon: "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/postgresql.png"
  redis:
    image: redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
    labels:
      com.centurylinklabs.watchtower.enable: "false"
      net.unraid.docker.icon: "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/redis.png"
  migrate:
    image: ghcr.io/cyxno/tornscope-api@sha256:<api-digest>
    restart: "no"
    read_only: true
    tmpfs: ["/tmp"]
    cap_drop: ["ALL"]
    security_opt: ["no-new-privileges:true"]
    labels:
      com.centurylinklabs.watchtower.enable: "false"
  api:
    image: ghcr.io/cyxno/tornscope-api@sha256:<api-digest>
    labels:
      com.centurylinklabs.watchtower.enable: "false"
  worker:
    image: ghcr.io/cyxno/tornscope-worker@sha256:<worker-digest>
    labels:
      com.centurylinklabs.watchtower.enable: "false"
  web:
    image: ghcr.io/cyxno/tornscope-web@sha256:<web-digest>
    depends_on:
      api:
        condition: service_healthy
    labels:
      com.centurylinklabs.watchtower.enable: "false"
      net.unraid.docker.webui: "http://[IP]:[PORT:5173]"
```

## 4. Pre-deploy / rollback checklist (recommendation, not executed)

1. Before 2026-12-25T03:00Z: either complete deployment before it (and verify Watchtower's next run does not change images), or get authorization to stop/pause Watchtower during the window. Check `docker logs watchtower | grep "Next scheduled run"` after any Watchtower restart.
2. Confirm release image digests (api/worker/web) exist and match `org.opencontainers.image.version=2.18.11` / `revision=<release commit>`; pin the same api digest in `migrate`.
3. Back up and verify (Agent2's existing backup is sufficient for rehearsal; pre-deploy production backup timing is the user's decision). Keep `.env` with `API_KEY_ENCRYPTION_KEY` (needed after restore) secure.
4. On prod: update compose (digests + watchtower labels + web depends_on healthy + migrate hardening), `docker compose config -q`, then `up -d`. Expect `tornscope-postgres-1` recreation (label drift/config hash) and all app containers recreated; verify `docker compose ls` shows a single config file afterwards and all healthchecks pass.
5. Do not use Redis data rollback for restore; BullMQ queues are transient and re-enqueued by the scheduler (per backup script scope). Optional Redis AOF snapshot only for same-time consistency of queued jobs.
6. Rollback: restore previous compose with 2.17.0 digests + DB restore from pre-deploy backup if migrations 43–47 are not backward compatible (verify Agent3 findings); remove/ignore the `watchtower.enable=false` labels only if desired. Keep 2.17.0 images until rollback window closes; Watchtower `--cleanup` must not delete them.
7. After deploy: confirm `docker logs watchtower` at next 04:00 run reports no tornscope updates; verify postgres/redis digests unchanged (`docker inspect --format '{{.Image}}'`, compare config digests `f67ed0…` / `bb8953…`).
