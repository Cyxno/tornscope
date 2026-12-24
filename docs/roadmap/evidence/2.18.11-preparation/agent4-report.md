# Agent 4 — Infrastructure & Isolation report (TornScope 2.18.11 preparation)

**STATUS: ENV_READY**

Date: 2026-12-24 (CET), read-only production audit 23:20–23:28 CET; isolated environment built and verified 23:23–23:37 CET.
Author: Agent 4. No production mutation, no backup creation, no HTTP probes, no production `.env` read, no Watchtower/compose change, no repo file edit. All new artifacts are under `/tmp/opencode/prep-2.18.11/isolated/` and `/tmp/opencode/prep-2.18.11/agent4/`.

## Deliverables

- Isolation manifest (readable by all agents): `/tmp/opencode/prep-2.18.11/isolated/env.json`
- Compose recommendation (not applied): `/tmp/opencode/prep-2.18.11/agent4/compose-proposal.md`
- Evidence logs: `/tmp/opencode/prep-2.18.11/agent4/logs/` (index at bottom)
- Services: PostgreSQL **16.16** on `127.0.0.1:55432`, Redis **7.4.12** on `127.0.0.1:56379`; DB/role `tornscope_rehearsal` ready for Agent2 restore; current service PIDs snapshot `pg=1419918`, `redis=1419961` (dynamic; use `status.sh`).

---

## A. Read-only production audit (evidence)

All commands were `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@192.168.1.2` with read-only `docker inspect/ps/logs/exec` and `ls/find/du/df/free`. No pulls, no compose up, no HTTP probes. `.env` was never read. Raw outputs: `agent4/logs/prod-*.txt`, `agent4/logs/prod-compose.yml`.

### A.1 Host, compose, containers

| Item | Evidence |
|---|---|
| Host | Unraid `7.4.1`, kernel `6.18.64-Unraid`, Docker Server `29.8.2`, Compose `v2.40.3`, uptime 11d |
| Active prod compose (actual file) | `/mnt/cache/appdata/tornscope/compose/docker-compose.yml`, 7674 bytes, mtime 2026-12-15 21:21; backed up at `agent4/logs/prod-compose.yml` |
| Project | `name: tornscope`; `docker compose ls` → `tornscope running(5)` with **two** config files: `/workspace/tornscope/docker-compose.unraid.yml` (nonexistent path) and `/mnt/cache/appdata/tornscope/compose/docker-compose.yml` |
| Containers | `tornscope-postgres-1` e80c67886c40 (created 2026-12-17T03:02:30Z), `tornscope-redis-1` 09f0eabc2ba3 (2026-12-14T22:46:39Z), `tornscope-api-1` 11d99207050b, `tornscope-worker-1` 76ca54a5380d, `tornscope-web-1` b41b3735c9a1 (all 2026-12-15T20:21:47Z). All running/healthy, `RestartCount=0`, policy `unless-stopped`. No migrate/one-off or stale tornscope containers. |
| Mounts | postgres bind `/mnt/cache/appdata/tornscope/postgres→/var/lib/postgresql/data` (rw, 589 MB); redis bind `/mnt/cache/appdata/tornscope/redis→/data` (rw, 36 MB). api/worker/web: no mounts. No tornscope named volumes. |
| Network | `tornscope_default` bridge: api 172.22.0.2, postgres .3, redis .4, worker .5, web .6 |
| Published ports | postgres `127.0.0.1:5432→5432`; api `127.0.0.1:3100→3000`; web `0.0.0.0:5173→5173`; redis/worker none |
| Hardening | api/worker/web: `no-new-privileges:true`, `cap_drop:[ALL]`, `read_only:true`, `tmpfs:/tmp`; postgres/redis: defaults, no `no-new-privileges`; migrate (compose definition): **no** hardening, no read_only/tmpfs/HOME/XDG |
| Disk / memory | `/mnt/cache` 466G total, 206G used, 261G avail (45%); `/mnt/user` 15T, 1.1T used (8%); RAM 63.8 GB total, 19.4 GB used, 44.5 GB available, swap 0; Docker images 74 (39.63 GB, 10.35 GB reclaimable) |
| Appdata sizes | postgres 589M, redis 36M, backups 442M, compose 168K |

### A.2 Images and digests (exact)

| Service | Compose image ref | Running image ID / config digest | RepoDigests / amd64 child | Notes |
|---|---|---|---|---|
| postgres | `postgres:16-alpine` (**floating**) | `sha256:f67ed0fd71923a18e1e67a6a1a3592056b3b85616fdff9c8dc17ef2ea0ebc729` | `postgres@sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585`, `postgres@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93`; amd64 child `sha256:a21b89cb…` | Current upstream `postgres:16-alpine` index digest = `e7642ac3…`, resolves to same child `a21b89cb…` / config `f67ed0fd…` (verified via Docker Hub registry API from sandbox) |
| redis | `redis:7-alpine` (**floating**) | `sha256:bb8953020f6597e47d5d699a9910a25d77a69608dbd58e0f722940598ed85fc0` | `redis@sha256:7b1753b4…`, `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe`; amd64 child `sha256:e4ee3e03…` | Current upstream `redis:7-alpine` index digest = `7f7d30b7…`, resolves to same child `e4ee3e03…` / config `bb895302…` (verified) |
| api | `ghcr.io/cyxno/tornscope-api@sha256:3ac658b98e5e895569ead7de3233940e106a72123da7407821da1095aea4c798` | `sha256:30f2284a…` | `3ac658b9…` | User `tornscope`, Cmd `node dist/index.js`, labels version 2.17.0, revision `f03b23811a9d968cd04b9dc333943b26b8e88646` |
| worker | `ghcr.io/cyxno/tornscope-worker@sha256:7557f3afc29da4bef35257df58e412e6dcd3134bf2dca5c173b7b8dbffa22b9c` | `sha256:cc486205…` | `7557f3af…` and `390970ba…` (same image ID) | version 2.17.0, revision `f03b238…` |
| web | `ghcr.io/cyxno/tornscope-web@sha256:32dec9af9d19a9a49189890a5139a78e5931048e8114d948f0824d195872fe1f` | `sha256:e05c786a…` | `32dec9af…` | version 2.17.0, revision `f03b238…` |
| migrate | uses api digest `3ac658b9…` | one-shot, not present | — | See A.4 |
| watchtower | `ghcr.io/nicholas-fedor/watchtower:latest` (**floating, self-update**) | `sha256:c87434a8…` | `ghcr.io/nicholas-fedor/watchtower@sha256:d7380264…` | version 1.26.0 (created 2026-12-23T07:28:56Z); self-updated 2026-12-24T03:00:26Z |

Registry note (cross-check): the repo's current `docker-compose.yml` pins postgres to `38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6`, which resolves to a **different** amd64 child `5d522d05…` (PG 16.16, built 2026-12-08) than prod's running image (`a21b89…`, built 2026-12-16). Same PG version, different base build. Repo redis pin `7f7d30b7…` matches prod. GHCR API returned 401 anonymously (private images); GHCR digests above are from prod `docker image inspect`.

### A.3 Watchtower and floating-tag exposure

- Image `ghcr.io/nicholas-fedor/watchtower:latest`, version **1.26.0**, healthy; created/started **2026-12-24T03:00:26Z** (self-update at the 04:00 CET run; this rotated old logs).
- Cmd: `--schedule "0 0 4 * * *" --cleanup --notification-report --notifications-level info`. No `--scope`, `--label-enable`, `--disable-containers`, `--monitor-only`, `--no-pull`. Daily run **04:00 CET = 03:00 UTC**; logs: `Next scheduled run: 2026-12-25 04:00:00 CET` = **2026-12-25T03:00:00Z**.
- Mounts: `/var/run/docker.sock` **rw**, `/boot/config/plugins/dockerMan/watchtower-ghcr.json`→`/config.json` ro (18 bytes, `{"auths": {}}`), `/boot/config/plugins/dockerMan/watchtower-notify.url`→`/run/secrets/notification_url` ro (99 bytes; value not read/printed). Env only TZ/HOST_*/PATH/WATCHTOWER_NOTIFICATION_URL pointing at secret file. Label `com.centurylinklabs.watchtower=true` (self-update enabled).
- None of the 5 tornscope containers has `com.centurylinklabs.watchtower.enable` or `.monitor-only` set → all are in default Watchtower scope. api/worker/web are digest-pinned so no pull change is seen; **postgres and redis are floating tags** and will be recreated when the upstream tag digest changes. `--cleanup` then removes the old image.
- Attribution note: Watchtower logs before 2026-12-24T03:00:26Z were lost in the self-update. Postgres container recreate at 2026-12-17T03:02:30Z (04:02:30 CET, right after the 04:00 schedule, image pulled 2026-12-16) is a timing-consistent **indication** Watchtower updated the floating postgres tag, not direct proof.
- Current exposure check: upstream `postgres:16-alpine` and `redis:7-alpine` currently resolve to the same amd64 images production runs (see A.2), so a Watchtower run today would be a no-op for them — but any upstream rebuild silently swaps the DB/Redis image.

### A.4 Old 2.17.0 migrate bootstrap

From prod compose (lines in `prod-compose.yml`):
```yaml
migrate:
  image: ghcr.io/cyxno/tornscope-api@sha256:3ac658b9…4c798
  working_dir: /app/packages/database
  entrypoint: ["npx", "--yes", "prisma@6.19.3", "migrate", "deploy"]
  environment:
    DATABASE_URL: postgresql://${POSTGRES_USER:-tornscope}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB:-tornscope}?schema=public
  depends_on:
    postgres: {condition: service_healthy}
```
- Runs as image user `tornscope` (API image `User=tornscope`), working dir `/app/packages/database`.
- No `restart`, no healthcheck, no `security_opt`/`cap_drop`/`read_only`/`tmpfs`/`HOME`/`XDG_CACHE_HOME` (repo 2.18.11 compose adds those; commit `6784499` pinned `prisma@6.19.3` after unpinned npx fetched Prisma 8).
- **Still fetches Prisma CLI from npm at container start** (`npx --yes prisma@6.19.3`) — runtime network supply-chain dependency; both prod 2.17.0 and repo 2.18.11 compose have this pattern (repo pins the version, prod compose also pins 6.19.3 but lacks the hardening). Recommend baking the CLI into the migrator image (see compose proposal §3.5).
- Latest prod migration recorded: `20261215130000_syncrun_partial_status` finished; prod DB has only `plpgsql` extension; role `tornscope` is LOGIN SUPERUSER CREATEDB CREATEROLE; DB `tornscope` owner `tornscope`, collation/ctype `en_US.utf8`, provider `c`, size 474 MB.

### A.5 PostgreSQL / Redis runtime facts (prod, read-only)

- PG: `PostgreSQL 16.16 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit`; `server_version=16.16`; `max_connections=100`, `shared_buffers=128MB`, `work_mem=4MB`, `maintenance_work_mem=64MB`, `effective_cache_size=4GB`, `max_locks_per_transaction=64`, `max_wal_size=1GB`, `wal_level=replica`, `timezone=UTC`, `password_encryption=scram-sha-256`, `listen_addresses=*` (container), 43 connections at sampling, 474 MB DB.
- Redis: `Redis server v=7.4.12 ... malloc=jemalloc-5.3.0 bits=64`; `appendonly yes` (`appendfsync everysec`), `save ""` (RDB off), `maxmemory 0`, `maxmemory-policy noeviction`, `databases 16`, `requirepass` empty (no auth), `protected-mode no`, `bind * -::*`, keys 524–526. Appdata redis dir contains only `appendonlydir` (mtime 2026-12-22 20:43, owner 999:1000).

### A.6 Label drift and changes since prior audit

- **Label drift**: `tornscope-postgres-1` labels: `project.config_files=/workspace/tornscope/docker-compose.unraid.yml`, `working_dir=/workspace/tornscope`, `config-hash=5da9f091…`; `/workspace/tornscope` **does not exist** on the host. The other four containers point to `/mnt/cache/appdata/tornscope/compose/docker-compose.yml`. Cause: postgres was never recreated when the compose file moved; Watchtower's in-place recreate (2026-12-17) preserved its old compose labels. Effect: `docker compose ls` lists both config files; the next compose `up` from the active file will recreate `tornscope-postgres-1` to reconcile config hash/labels (expected; plan for it).
- **Old repo leftovers**: `/mnt/cache/appdata/tornscope/scripts/backup-prod.sh` (Dec 15) and `scripts/lib/ghcr-docker-env.sh`; backups directory has many historical dumps (442 MB), latest `pre-20261221-040001`.
- **Latest backup**: `/mnt/cache/appdata/tornscope/backups/pre-20261221-040001/` (mode 700): `.env` (1501 B), `docker-compose.yml` (7674 B, same size as active), `tornscope-20261221-040001.sql.gz` (24,657,633 B plain SQL gzip), `SHA256SUMS`, `backup.meta`. Not copied/read by Agent4 (Agent2 handles).
- **Changes since prior audit** (`docs/roadmap/2.18.11-PRODUCTION-DEPLOYMENT-AUDIT.md`, written 22:10 CET): container IDs, creation timestamps, images, restarts, ports, mounts, Watchtower state (self-updated today 03:00:26Z), backup latest dir, and compose file mtimes all match the prior audit; no tornscope container was recreated or restarted between 22:10 and 23:28 CET. Watchtower's next run (2026-12-25T03:00Z) is the only imminent scheduled mutation risk.

---

## B. Reproducible isolated rehearsal environment

Root: `/tmp/opencode/prep-2.18.11/isolated/` (~403 MB). `env.json` is the machine-readable manifest.

### B.1 PostgreSQL 16.16 (exact prod version)

- Source: Alpine **v3.21** main packages installed into a private root with `apk --root`, so host PG19/PG19-client and alternatives are untouched:
  `postgresql16=16.16-r0`, `postgresql16-client=16.16-r0`, `postgresql16-contrib=16.16-r0`, `icu-data-full=74.2-r1`, `tzdata=2026f-r0`, `busybox=1.37.0-r15` (+ libs). `postgres --version` → `postgres (PostgreSQL) 16.16`; `SHOW server_version` → `16.16`; `server_version_num=160016`.
- Root prefix: `isolated/pg16root` (binaries in `usr/libexec/postgresql16`, libs in `usr/lib`, ICU data in `usr/share/icu/74.2`). Binaries are run via `LD_LIBRARY_PATH=$ROOT/usr/lib:$ROOT/lib ICU_DATA=$ROOT/usr/share/icu/74.2/` (ICU data is mandatory; without `ICU_DATA` initdb fails with `could not open collator for locale "und"`). `postgres` sha256 `d4c5a83b…`, `psql` sha256 `bf7dbd48…` (full in `logs/binary-sha256.txt`).
- Listener: `listen_addresses=127.0.0.1`, port **55432**, unix socket dir `isolated/pgrun` (0700), TCP loopback only (`/proc/net/tcp` local address `0100007F:D888`). `pg_hba.conf`: local + 127.0.0.1/32 + ::1/128 all `scram-sha-256`.
- Data dir `isolated/pgdata` (0700, owner `rehearsal-pg`), initialized by `initdb -U postgres --encoding=UTF8 --locale=en_US.utf8 --locale-provider=libc --auth-local=scram-sha-256 --auth-host=scram-sha-256 --pwfile=…`. Result: `datcollate=en_US.utf8`, `datctype=en_US.utf8`, provider `c` — matches prod catalog metadata.
- Config `isolated/config/postgresql.conf` mirrors prod settings: `max_connections=100`, `shared_buffers=128MB`, `work_mem=4MB`, `maintenance_work_mem=64MB`, `effective_cache_size=4GB`, `max_locks_per_transaction=64`, `max_wal_size=1GB`, `wal_level=replica`, `timezone=UTC`, `password_encryption=scram-sha-256`, `dynamic_shared_memory_type=posix`, fsync/full_page_writes on, logging stderr → `isolated/logs/pg/postgres.log`. Remaining settings are PG16 defaults (same as prod container defaults).
- Roles/DB:
  - `postgres` — superuser admin, separate random local password, `secrets/pg_admin_password` (root 0600).
  - `tornscope_rehearsal` — `LOGIN SUPERUSER CREATEDB CREATEROLE` with random local password (`secrets/db_password`, root 0600); mirrors prod role `tornscope` privilege shape. Owner of DB `tornscope_rehearsal` (UTF8, en_US.utf8, template0, only extension `plpgsql`, 0 public tables — ready for Agent2 restore).
  - `tornscope` — **NOLOGIN**, non-superuser, no password: ownership placeholder so plain-SQL prod dumps containing `OWNER TO tornscope` restore cleanly; document if Agent2/3 expect only `tornscope_rehearsal`.
- Secrets/connections: `secrets/db_url` = `postgresql://tornscope_rehearsal:<throwaway>@127.0.0.1:55432/tornscope_rehearsal?schema=public`, `secrets/redis_url` = `redis://:<throwaway>@127.0.0.1:56379/0`. Values never printed or logged; `secrets/` is 0700 root, files 0600.
- Helper commands: `isolated/bin/psql-rehearsal [psql args]` (uses throwaway role), `isolated/bin/pg-tool <psql|pg_dump|pg_dumpall|pg_restore|pg_isready|createdb|…>` (matching libs; caller supplies `-h 127.0.0.1 -p 55432 -U … -d …` and `PGPASSWORD`). Restore hint: `gzip -dc backup.sql.gz | isolated/bin/psql-rehearsal -v ON_ERROR_STOP=1 --single-transaction`.

### B.2 Redis 7.4.12 (exact prod version, built from pinned source)

- Source `https://download.redis.io/releases/redis-7.4.12.tar.gz`, sha256 `56588ee1648539556f2b6cf4e873e3734afbbe40fa952fec2fcd6b6d7dae2924` (matches redis-hashes), extracted `isolated/src/redis-7.4.12`, built `make -j16 BUILD_TLS=no MALLOC=jemalloc` with Alpine gcc 15.2.0.
- Binaries `isolated/bin/redis/redis-server` sha256 `1dcd2f522a87023bfe7b9db998cf304f940772a37478834665d79932cd89ad35` (`v=7.4.12 ... malloc=jemalloc-5.3.0`), `redis-cli` sha256 `c6c8d3660cb03917b3c222e680963dde4d5d5c561911e06bd1173dea0bf5b261`.
- Config `isolated/config/redis.conf` (root:rehearsal-redis 0640): `bind 127.0.0.1`, `protected-mode yes`, port **56379**, `daemonize yes`, `pidfile isolated/redisrun/redis.pid`, `dir isolated/redisdata` (0700, owner `rehearsal-redis`), `save ""`, `appendonly yes`, `appendfsync everysec` (mirrors prod AOF), `requirepass <throwaway>` (differs from prod, which has no auth — extra local protection; `REDISCLI_AUTH` used, never `-a`), `maxmemory 0`, `maxmemory-policy noeviction`, `databases 16`, log `isolated/logs/redis/redis.log`.
- Verified `redis_version=7.4.12`, `PING → PONG` with auth, AOF files in `redisdata/appendonlydir` rewritten on clean shutdown; `save ""` confirmed. Listener loopback only (`0100007F:DC3B`).

### B.3 OS users, paths and process isolation

| User | UID/GID | Shell | Purpose |
|---|---|---|---|
| `rehearsal` | 1500/1500 | `/bin/sh` | candidate application processes only; groups only `rehearsal`; password locked |
| `rehearsal-pg` | 1501/1501 | `/sbin/nologin` | PostgreSQL server |
| `rehearsal-redis` | 1502/1502 | `/sbin/nologin` | Redis server |

- `isolated/bin/runas` (compiled from `isolated/tools/runas.c`) started as root, does `setgroups(0)`, `setgid`, `setuid`, `prctl(PR_SET_NO_NEW_PRIVS)`, verifies uid/gid, then execs. Verified target: `uid=1500 gid=1500 groups=1500`, `CapEff=0`, `CapPrm=0`, `NoNewPrivs=1`.
- No Docker daemon/socket in the sandbox (verified `/var/run/docker.sock` absent); no `ssh` client binary installed; `rehearsal` cannot read `secrets/*`, `pgdata/*`, `redisdata`, `/root/.ssh` (all verified with `run-candidate`, rc=1). No group membership in `wheel`, `root`, or `docker`.
- Candidate launch wrapper: `isolated/bin/run-candidate [--env-file F]... [--set K=V]... [--cwd DIR] -- CMD [ARGS...]` (Python, root-only, execs `runas 1500 1500 CMD`). Environment is rebuilt from scratch: baseline `PATH/HOME/TMPDIR/LANG/TZ/HOST=127.0.0.1/NODE_ENV=production/TORNSCOPE_REHEARSAL=1/LD_PRELOAD=netguard.so/NETGUARD_LOG=…` plus `DATABASE_URL` and `REDIS_URL` read at launch from the root-only secret files. No caller environment (no production env/SSH/Docker variables) leaks. `LD_*`, `NETGUARD_*`, `DYLD_*`, `GLIBC_*` keys are rejected from `--env-file`/`--set` (exit 64 verified). `--cwd` restricted to inside `isolated/`. Default cwd `isolated/app` (owned by rehearsal); `HOME=isolated/home/rehearsal`, `TMPDIR=isolated/tmp/rehearsal` (both 0700, owner 1500).
- Server bind requirement: candidates must bind `127.0.0.1` explicitly; wildcard binds are denied by netguard (see B.4).

### B.4 Outbound-network allowlist (`netguard.so`)

- Source `isolated/netguard/netguard.c`, built `gcc -O2 -Wall -Wextra -shared -fPIC -o netguard.so netguard.c -ldl`, root-owned 0755 under `isolated/netguard/`, sha256 `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11`. Logs denials to stderr and `isolated/logs/netguard/netguard.log` (append, owner rehearsal).
- Policy (hard-coded, no runtime bypass env):
  - `connect()`: allow `AF_UNIX`/`AF_LOCAL`, IPv4 `127.0.0.0/8`, IPv6 `::1`, IPv4-mapped `127/8`; deny everything else with `EACCES`.
  - `bind()`: allow `AF_UNIX` and loopback only; deny `0.0.0.0`, `::`, LAN addresses with `EACCES`.
  - `sendto()`/`sendmsg()`/`sendmmsg()` with explicit non-loopback destination: deny `EACCES` (unconnected UDP/DNS).
  - `getaddrinfo`/`gethostbyname`/`gethostbyname2`: allow only NULL, `localhost`, numeric `127.x`/`::1`; all other names (incl. `postgres`, `redis`, `api.torn.com`, `example.com`, and numeric non-loopback strings like `1.1.1.1`) refused with `EAI_NONAME` / NULL+`HOST_NOT_FOUND`.
  - `socket()`: `AF_PACKET` and `SOCK_RAW` refused with `EACCES`. `AF_NETLINK` allowed (local interface enumeration).
  - Exec persistence: `execve/execv/execvp/execvpe/posix_spawn/posix_spawnp/system/popen` rebuild/inject `LD_PRELOAD=netguard.so` + `NETGUARD_LOG`; `unsetenv/clearenv/putenv` of guard vars are blocked/re-added. This stops the trivial `env -u LD_PRELOAD node …` bypass (verified).
- Test harness `isolated/netguard/netguard_test.c` (22 assertions) + `isolated/bin/selftest.sh`; latest result log `agent4/logs/selftest-20261224T222659Z.log`:
  - **C harness: 22/22 PASS, failures=0** (loopback connect allowed; 1.1.1.1, 192.168.1.2, 8.8.8.8, Cloudflare IPv6 blocked EACCES; `::1` allowed by guard; DNS for example.com/api.torn.com blocked; localhost/numeric loopback allowed; UDP external blocked, local allowed; wildcard binds blocked, loopback bind allowed; AF_UNIX allowed; raw socket blocked).
  - **Node (via `run-candidate`)**: `127.0.0.1:56379` CONNECT_OK; local HTTP server on 127.0.0.1 → HTTP 200; `postgres:5432` → ENOTFOUND; `1.1.1.1:443` → EACCES; `192.168.1.2:443` → EACCES; `fetch https://example.com` and `https://api.torn.com/v2` → ENOTFOUND; wildcard bind (`listen(0)`) → EACCES.
  - **Bypass attempts (via `run-candidate`)**: `env -u LD_PRELOAD node …` → EACCES; `env -i node …` → EACCES; `unset LD_PRELOAD; exec node …` → EACCES; Python `os.environ.pop("LD_PRELOAD")` + subprocess → PermissionError and denial logged.
  - **Python via `netguard-run`**: direct external socket connect → PermissionError; external DNS → gaierror; local redis connect → CONNECTED. `redis-cli` via guard: local `PING` → PONG; external host refused at DNS.
  - **Permissions**: `rehearsal` cannot read secret files or DB/Redis data dirs, `/root/.ssh`; no ssh binary; no docker socket.
  - **Stop/start cycle**: `stop.sh` → both DOWN, ports not listening (rc=1 on status); `start.sh` → both UP, data persisted, role/DB intact.
- **Known limitations** (documented in `env.json`): LD_PRELOAD is user-space; statically linked binaries and direct raw syscalls bypass it. The sandbox lacks `CAP_SYS_ADMIN`/userns/`CAP_NET_ADMIN`, so kernel netns/eBPF/nft uid-owner egress rules cannot be used (`unshare` denied, no Docker). A candidate that re-execs a static binary it supplies would escape the guard; candidate artifacts must be dynamically linked (Node/Prisma engines are) and launched only via `run-candidate`. Loopback is allowed to all ports, so the pre-existing 5432/6379 test services are reachable over loopback (different credentials; untouched). Candidate processes run on the host kernel with OS-default resource limits (no cgroup/CPU/memory cap available).

### B.5 Services, scripts, current state

| Item | Value |
|---|---|
| PG current PID / Redis current PID | 1419918 / 1419961 (snapshot; from `pgdata/postmaster.pid`, `redisrun/redis.pid`) |
| `start.sh` | `/tmp/opencode/prep-2.18.11/isolated/bin/start.sh` (root; idempotent; checks pg_isready/redis ping) |
| `stop.sh` | `/tmp/opencode/prep-2.18.11/isolated/bin/stop.sh` (root; fast PG stop, Redis `SHUTDOWN` via `REDISCLI_AUTH`, waits for PID exit) |
| `status.sh` | `/tmp/opencode/prep-2.18.11/isolated/bin/status.sh` (read-only; queries versions, checks LISTEN sockets on 55432/56379, artifacts/users) |
| `selftest.sh` | `/tmp/opencode/prep-2.18.11/isolated/bin/selftest.sh` (root; full verification, writes new `agent4/logs/selftest-*.log`) |
| Current status | `postgres UP 127.0.0.1:55432 server_version=16.16`; `redis UP 127.0.0.1:56379 redis_version=7.4.12 ping=PONG`; listeners only `0100007F:D888` and `0100007F:DC3B` (127.0.0.1); `status_rc=0` |
| Pre-existing local services | PostgreSQL 19 on `127.0.0.1:5432` (`/tmp/opencode/pgdata`) and Redis 8.8.1 on 6379 (`redis-server *:6379`) still running untouched; host `redis-cli -p 6379 PING` → PONG |

### B.6 Reproduction commands (from scratch, sandbox root)

```sh
ISO=/tmp/opencode/prep-2.18.11/isolated
# 0) build tooling
apk add --no-cache build-base linux-headers

# 1) PostgreSQL 16.16 exact, private root (host untouched)
mkdir -p "$ISO/pg16root/etc/apk/keys"; cp /etc/apk/keys/*.pub "$ISO/pg16root/etc/apk/keys/"
apk --root "$ISO/pg16root" --initdb --arch x86_64 --keys-dir /etc/apk/keys --repositories-file /dev/null \
  --repository https://dl-cdn.alpinelinux.org/alpine/v3.21/main \
  add postgresql16=16.16-r0 postgresql16-client=16.16-r0 postgresql16-contrib=16.16-r0 busybox tzdata icu-data-full
# (users rehearsal/rehearsal-pg/rehearsal-redis created with addgroup/adduser uids 1500/1501/1502; dirs per env.json)
# initdb (see logs/pg/initdb.log) then copy config/postgresql.conf + config/pg_hba.conf into pgdata;
# start via bin/start.sh; create role/db:
"$ISO/bin/start.sh"
"$ISO/bin/psql-rehearsal" -v ON_ERROR_STOP=1 -c "CREATE ROLE tornscope NOLOGIN"   # placeholder (already created)
# (tornscope_rehearsal role + DB were created once by SQL from secrets/db_password; see ../agent4/logs/pg/setup-role.log)

# 2) Redis 7.4.12 from pinned source
cd "$ISO/src" && wget -qO redis-7.4.12.tar.gz https://download.redis.io/releases/redis-7.4.12.tar.gz
echo "56588ee1648539556f2b6cf4e873e3734afbbe40fa952fec2fcd6b6d7dae2924  redis-7.4.12.tar.gz" | sha256sum -c -
tar -xzf redis-7.4.12.tar.gz && cd redis-7.4.12 && make -j"$(nproc)" BUILD_TLS=no MALLOC=jemalloc
mkdir -p "$ISO/bin/redis" && cp src/redis-server src/redis-cli "$ISO/bin/redis/"   # config already at config/redis.conf
"$ISO/bin/start.sh"

# 3) netguard + runas
gcc -O2 -Wall -Wextra -o "$ISO/bin/runas" "$ISO/tools/runas.c"
gcc -O2 -Wall -Wextra -shared -fPIC -o "$ISO/netguard/netguard.so" "$ISO/netguard/netguard.c" -ldl
gcc -O2 -Wall -Wextra -o "$ISO/netguard/netguard_test" "$ISO/netguard/netguard_test.c"
"$ISO/bin/selftest.sh"

# 4) run a candidate process (as unprivileged rehearsal with netguard)
"$ISO/bin/run-candidate" -- node /path/to/candidate.js
"$ISO/bin/run-candidate" --env-file /path/to/rehearsal.env -- node /path/to/candidate.js
```

Truthful note: `pgdata` was initialized with a one-off `initdb` using a temporary `--pwfile` copied from `secrets/pg_admin_password` (removed after use), and `tornscope_rehearsal` role/DB were created once with a temporary SQL file (removed); the exact outputs are in `logs/pg/initdb.log` and `logs/pg/setup-role.log`. `start.sh`/`stop.sh`/`status.sh`/`selftest.sh` reproduce the running state.

---

## C. Compose recommendation summary

Full advisory (not applied) in `/tmp/opencode/prep-2.18.11/agent4/compose-proposal.md`. Key points:

1. **Pin every image by digest**, including postgres/redis: use `postgres:16-alpine@sha256:e7642ac3…` (PG 16.16, same image prod runs; repo currently pins `38fc304a…`, an older Dec 8 build of 16.16), `redis:7-alpine@sha256:7f7d30b7…` (matches prod), and the resolved 2.18.11 api/worker/web digests (same api digest for `migrate`). Remove floating `:latest`/`2.17.0` tag reliance.
2. **Exclude TornScope from Watchtower**: add `com.centurylinklabs.watchtower.enable: "false"` to all six services; consider `--label-enable`/scope/cleanup removal and digest-pinning Watchtower itself; handle the next run **2026-12-25T03:00:00Z** deliberately (finish before it or get authorization to pause Watchtower). Keep 2.17.0 rollback images safe from `--cleanup`.
3. **Migrate bootstrap**: keep repo 2.18.11 hardening (`no-new-privileges`, `cap_drop: ALL`, `read_only`, tmpfs `/tmp`, HOME/XDG) and go further by baking Prisma CLI 6.19.3 into the migrator image so `npx` no longer fetches from npm at container start; `restart: "no"`; same image digest as api.
4. **Order/health**: postgres+redis healthy → migrate completed → api+worker healthy → web; change `web.depends_on.api` to `condition: service_healthy`; add `start_period` to healthchecks. Expect `tornscope-postgres-1` recreation on first `up -d` due to label drift; verify `docker compose ls` then lists one config file.
5. **Volumes/network/hardening**: keep direct-pool bind mounts, no shared writable volumes for app containers, loopback-only API/PG publishing, redis unpublished, compose-default network. Optional: test `no-new-privileges` for postgres/redis (do not blindly `cap_drop: ALL`), add Redis auth only with coordinated `REDIS_URL`/healthcheck change, future least-privilege DB role. Full pre-deploy/rollback checklist in proposal §4.

---

## D. Gaps / open items

- No production change was made; deployment, Watchtower pause/label change, fresh pre-deploy backup, and release image build/push remain with the LEAD/user (Agent1 builds the candidate image; Agent4 did not create any candidate image).
- Isolated DB is empty (only `tornscope_rehearsal` DB/roles); data restore and migrations 43–47 were intentionally left to Agent2/Agent3.
- `tornscope` local placeholder role is NOLOGIN/non-superuser; if Agent2's plain-SQL restore includes ownership statements for `tornscope`, they will succeed; if it includes `CREATE ROLE tornscope`, that statement would conflict and should be skipped (Agent2's procedure expects pre-existing role).
- Redis isolated uses a throwaway `requirepass` while production has none; app configs using `REDIS_URL` with password work unchanged. Local Redis AOF is enabled to mirror prod durability behavior.
- Isolation is user-space (LD_PRELOAD) + UID separation; sandbox lacks kernel netns/nft/BF capabilities and Docker, so static-binary/raw-syscall egress and host-kernel resource isolation are not enforceable here. Candidate must be dynamically linked and launched only via `run-candidate`.
- PG is executed outside a chroot with private libs via `LD_LIBRARY_PATH` + `ICU_DATA` (host musl loader); data/binaries/libs/config are all under `isolated/pg16root`. `en_US.utf8` collation is accepted by musl but collation semantics may differ from glibc for edge-case Unicode sorting; metadata matches prod.
- No HTTP probes of production were made; production compose/migrate behavior was evaluated from the read-only file and image metadata only.

## Evidence index (`/tmp/opencode/prep-2.18.11/agent4/logs/`)

| File | Content |
|---|---|
| `prod-compose.yml` | exact read-only copy of prod compose (secrets are `${VAR}` references only) |
| `prod-basic.txt`, `prod-containers.txt`, `prod-inspect.txt` | host/container overview, images, mounts, networks, labels, health, restart counts |
| `prod-watchtower.txt`, `prod-watchtower2.txt` | Watchtower image/cmd/env/mounts/logs, image digests, RepoDigests |
| `prod-db-net.txt`, `prod-details2.txt`, `prod-details3.txt`, `prod-details4.txt`, `prod-details5.txt` | PG/Redis runtime facts, settings, ports, network, volumes, disk |
| `prod-files.txt`, `prod-backups-wt.txt`, `prod-container-ids.txt` | filesystem/metadata, backup file names (not contents), Watchtower labels, container IDs |
| `registry-digests.txt` | Docker Hub verification of postgres/redis index/child/config digests |
| `pg16-packages.txt`, `binary-sha256.txt`, `apk-pg16root.txt`, `apk-pg16root-icu.txt`, `redis-bin-sha256.txt` | package versions and checksums |
| `selftest-20261224T222659Z.log` | latest full isolation selftest (22/22 harness + Node/Python/bypass probes) |
| `start1.txt`, `start2.txt`, `start-final.txt`, `stop-start-cycle.txt`, `pg-settings.txt`, `pg-settings2.txt` | lifecycle and PG setting verification |

All logs, reports and `env.json` were checked for embedded secret values (none found); production `.env` contents were never read or printed. The only file containing a throwaway password is `isolated/config/redis.conf` (root:rehearsal-redis 0640, required for `requirepass`), plus the root-only `isolated/secrets/*` files.

---

## Final verification (follow-up, 2026-12-24T22:42:09Z–22:43:09Z)

**STATUS: FINAL_VERIFIED** (written to `/tmp/opencode/prep-2.18.11/agent4/STATUS`). Evidence: `agent4/logs/final-verification-summary.txt`, `final-prod-audit.txt`, `final-prod-watchtower.txt`, `final-local-state.txt`, `final-local-procs-sockets.txt`, `final-netguard-before-selftest.log`, `selftest-20261224T224249Z.log`.

### Production unchanged: **YES**

Read-only SSH commands only (`docker inspect`, `docker ps`, `docker logs`, `docker image inspect`, `docker compose ls`, `ls`, `sha256sum`, `cat SHA256SUMS`, `tail backup-cron.log`); no `docker exec`, no writes, no pulls, no HTTP, no backup creation, `.env` not read.

| Check | Initial audit (22:20–22:28Z) | Final recheck (22:42:09Z) | Same? |
|---|---|---|---|
| `tornscope-postgres-1` | e80c67886c40, created 2026-12-17T03:02:30.634Z, started 03:02:30.815Z, image f67ed0fd…, restarts 0, healthy | identical | yes |
| `tornscope-redis-1` | 09f0eabc2ba3, created 2026-12-14T22:46:39.627Z, started 22:46:39.963Z, image bb895302…, restarts 0, healthy | identical | yes |
| `tornscope-api-1` | 11d99207050b, created/started 2026-12-15T20:21:47Z/55Z, image 30f2284a… | identical | yes |
| `tornscope-worker-1` | 76ca54a5380d, created/started 2026-12-15T20:21:47Z/55Z, image cc486205… | identical | yes |
| `tornscope-web-1` | b41b3735c9a1, created/started 2026-12-15T20:21:47Z/55Z, image e05c786a… | identical | yes |
| `watchtower` | 9cb1642b8357, created/started 2026-12-24T03:00:26Z, image c87434a8… (v1.26.0), 6 log lines, next run 2026-12-25T03:00Z | identical ID/image/state; logs still exactly the same 6 lines of the 03:00:26Z self-update (no new run, no rotation in this window); next run `2026-12-25 04:00:00 CET` still in the future | yes |
| Prod compose file | 7674 B, mtime 2026-12-15 21:21 | 7674 B, mtime 2026-12-15 21:21:14.987988606 +0100, sha256 `f7b61dc50b445dc30a9f5f3c3fd00120275af65ca63736cc4fd14a01bd3866f6` | yes |
| Prod `.env` metadata | 1501 B, mtime 2026-12-15 21:21 | 1501 B, mtime 2026-12-15 21:21:14.989237470 +0100 (not read) | yes |
| Latest backup | `pre-20261221-040001`, sql.gz 24,657,633 B, backup-cron rc=0 2026-12-21 | same dir is still newest; sql.gz size 24,657,633 B, mtime 2026-12-21 04:00:04, sha256 `75093cad4d746a94f7df86732ca6fed83aafc587b480a2be06725b6caecf022b` matches `SHA256SUMS`; compose copy sha256 `f7b61dc5…` matches active compose; `backup-cron.log` last entry 2026-12-21T04:00:05+01:00 rc=0; no new backup dirs | yes |
| Label drift | postgres labels → missing `/workspace/tornscope/docker-compose.unraid.yml`; others → active compose; all wt_enable empty | identical; `docker compose ls` still lists both config files for `tornscope` | yes |

**Conclusion: no production change occurred between the audits.** The only Watchtower activity is the earlier 2026-12-24T03:00:26Z self-update (already observed in the initial audit); its logs were not rotated further and no scheduled run happened between 22:28Z and 22:43Z. Next Watchtower run remains 2026-12-25T03:00:00Z.

### Isolation still valid: **YES**

- `status.sh` rc=0: `postgres UP 127.0.0.1:55432 server_version=16.16`, `redis UP 127.0.0.1:56379 redis_version=7.4.12 ping=PONG`.
- Listeners only on loopback: `/proc/net/tcp` state `0A` `0100007F:D888` (55432) and `0100007F:DC3B` (56379); no tcp6 listeners; socket-owner scan found no other rehearsal-owned INET sockets at sampling.
- Artifacts unchanged: `netguard.so` sha256 `98bcf882…`, `redis-server` `1dcd2f52…`, `postgres` `d4c5a83b…`; users `rehearsal` 1500, `rehearsal-pg` 1501, `rehearsal-redis` 1502; perms unchanged (`secrets` 0700/0600, `pgdata` 0700, `redisdata` 0700, `pgrun`/`redisrun` 0750, `redis.conf` 0640 root:rehearsal-redis, `app`/`home`/`tmp` owner 1500). Docker socket still absent; no `.env` or backup copies under `isolated/` or `agent4/`.
- `env.json` (0644) contains no password values and no production credentials; the only matches for production/endpoint indicators are descriptive verification text and blocked-test targets (`192.168.1.2:443`, `api.torn.com`) in `env.json`, `selftest.sh`, `netguard_test.c`. No production URL/token/SSH path.
- `selftest.sh` rerun once (`selftest-20261224T224249Z.log`): `status_rc=0`, C harness `failures=0` / `netguard_test_rc=0`, target `uid=1500 gid=1500`, `CapEff=0`, `NoNewPrivs=1`, secrets/pgdata/redisdata/root `.ssh` unreadable, `--set LD_PRELOAD` rejected rc=64, Node/Python external connections and DNS blocked, wildcard binds blocked, bypass attempts (`env -u`, `env -i`, unset+exec, Python pop+subprocess) still blocked. It did not touch Agent2's app processes or ports and performs no DB writes (TCP connect to 55432/56379 without auth/commands, plus `SHOW server_version` in `status.sh`), so restored rows were not mutated.

### Netguard log / candidate activity: no real candidate egress observed yet

- `isolated/logs/netguard/netguard.log`: 46 lines = the 23 lines from the initial Agent4 selftest (23:26–23:27 local) + 23 lines appended by the 22:42:53Z rerun (diff saved in `final-netguard-before-selftest.log`). Every entry is from Agent4's synthetic selftest: denied `connect` to `1.1.1.1:443`, `192.168.1.2:443` (prod IP used only as a blocked test target), `8.8.8.8:53`, `[2606:4700:4700::1111]:443`; denied DNS for `example.com`, `api.torn.com`, `postgres`; denied `sendto(8.8.8.8:53)`; denied wildcard binds `0.0.0.0` / `::`; denied raw socket; `BLOCK unsetenv(LD_PRELOAD)`. Allowed: loopback TCP to `127.0.0.1:56379`/`55432` and local HTTP on `127.0.0.1:<ephemeral>`.
- `netguard-test.log` (root `netguard-run` probes): external DNS denied; local Redis CONNECTED / PONG.
- **At sampling times 22:42:19Z and 22:43:09Z no process was running as uid 1500/1501/1502 except the DB servers; `agent2/app-validation/` did not exist yet.** At the last check 22:43:52Z the directory had just appeared (22:43:33Z) containing only `oci-verification.txt` (OCI archive/manifest/config digest and metadata checks for api/worker/web/migrator, `RESULT MATCH`), with still no candidate process, no uid-1500 process, and `netguard.log` unchanged at 46 lines (mtime 22:42:53Z). Agent2's `STATUS` was `RESTORE_DONE` (last restore validation files 22:34Z, DB restored: 56 tables, 595,144 rows, 42 migrations; no app start yet). Agent1's smoke tests used its own chroot + PG19/Redis 36379, not the isolated 55432/56379 services or `run-candidate`. Therefore there is **no evidence of non-loopback or production egress from a real candidate process** — only the synthetic blocked attempts above; the LEAD should re-check `ps -eo user,pid,args` and `isolated/logs/netguard/netguard.log` after Agent2's app validation actually runs and confirm it uses `run-candidate` (uid 1500).

### Remaining Watchtower / Docker open controls (unchanged)

1. Watchtower `ghcr.io/nicholas-fedor/watchtower:latest` v1.26.0 is unscoped (no `--label-enable`/`--scope`), `--cleanup`, self-update label, docker.sock rw; next run **2026-12-25T03:00:00Z**; no tornscope container carries `watchtower.enable=false`.
2. `postgres:16-alpine` and `redis:7-alpine` remain floating tags (currently resolve to the same images prod runs); `migrate` prod service remains unhardened and uses runtime `npx --yes prisma@6.19.3`.
3. `tornscope-postgres-1` compose labels still reference the nonexistent `/workspace/tornscope/docker-compose.unraid.yml`; first compose `up` will recreate it.
4. Prod DB role `tornscope` remains SUPERUSER; repo postgres digest pin `38fc304a…` still differs from prod's running image `e7642ac3…` (both PG 16.16).
5. Candidate egress enforcement remains user-space LD_PRELOAD + UID separation (no kernel netns/nft/cgroup controls available in sandbox); dynamic binaries launched via `run-candidate` only.

---

## Test-only DNS exception for Vitest (`netguard-testdns.so`) — STATUS: READY-v2 (v1 segfault fixed 2026-12-24T23:04Z)

Follow-up 2026-12-24T22:54–23:04Z. See `agent4/testdns/summary.md`, `agent4/TESTDNS_STATUS`, and `isolated/env.json` key `testdns_variant`. No production access, no repo edits.

**Why:** the full Vitest suite run by Agent2 as uid 1500 under strict `netguard.so` had 13 notification/push failures because existing SSRF/DNS-validation tests legitimately resolve `fcm.googleapis.com` (127 strict `DENY getaddrinfo(fcm.googleapis.com)` lines); their network sends are mocked and only hostname resolution to a public IP is needed.

**What was added (strict guard untouched):**

| Artifact | Path | sha256 |
|---|---|---|
| Test-only guard variant **v2** | `isolated/netguard/netguard-testdns.so` | `3e775f13e11a8b95a66692245cd2f64b930205c4ea625da96e678763dee0de7a` |
| Variant source v2 | `isolated/netguard/netguard-testdns.c` | `c144fb806567cb8e45694f4918a3223b0ceccaed2e56337ea037c5d6f93eb9b3` |
| Prior v1 `.so` (buggy, superseded) | — | `9d925b3e172fe08c80bcbd44293f8b3c619e1ddf9b2a07d6f42b3e8a4f6bd04f` |
| Test-only launcher | `isolated/bin/run-candidate-testdns` | `da03c438bbbfeca97fb6a96068ef90a9de110f78fdcc38ffc6c2fc90beb7cda1` |
| C probe | `isolated/netguard/testdns_probe` (+ `.c`) | `a0a57b0d…` / `4a417161…` |
| **Strict guard (unchanged)** | `isolated/netguard/netguard.so` | `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11` |
| **Strict launcher (unchanged)** | `isolated/bin/run-candidate` | `a2cb7e5c25124e64b69b923860cd0c2f60b78d6542c801df224518cbd54fcd28` |

- **Single synthetic mapping:** exact host `fcm.googleapis.com` → **`142.250.185.78`** (public Google unicast IPv4; `ipaddress`: global=True, private/reserved/multicast/loopback/link-local/unspecified=False). Case-insensitive with optional single trailing root dot; no subdomains/suffix matches; hard-coded, no env/config override. `getaddrinfo`/`gethostbyname`/`gethostbyname2` return it locally with **no real DNS query or network I/O**; unknown named service → `EAI_SERVICE`, AF_INET6 hint fails, `AI_NUMERICHOST` fails, `AI_CANONNAME` honored; `NULL` service → port 0; named services https/http/http-alt/domain/smtp supported.
- **All other strict policy identical:** every non-loopback `connect`/`sendto`/`sendmsg` denied `EACCES` (including `142.250.185.78:443` and `connect('fcm.googleapis.com',443)` after synthetic resolution); all other hosts (incl. `evil.fcm.googleapis.com`, `fcm.googleapis.com.evil.com`, `google.com`, `api.torn.com`, `example.com`, numeric public IP strings) denied; loopback binds only; wildcard binds and raw sockets denied; `unsetenv/clearenv/putenv` guard blocked; `execve/execv/execvp/execvpe/posix_spawn/posix_spawnp/system/popen` re-inject `LD_PRELOAD=netguard-testdns.so` + its own log path.
- **Launcher guardrails:** root-only, drops to uid 1500/gid 1500 via `bin/runas`; mandatory `--test-only`; command must match test-runner pattern (`vitest`, `testdns`, or standalone `test`/`tests`/`test:*` token) — plain app commands (`node apps/api/dist/index.js`, `pnpm start`, `node dist/index.js`) refused rc=64; sanitized env identical to `run-candidate` except `LD_PRELOAD=netguard-testdns.so`, `NETGUARD_LOG=isolated/logs/netguard/netguard-testdns.log`, `TORNSCOPE_TESTDNS_ONLY=1`; reserved env overrides rejected; every invocation appended (command only, no env values) to `isolated/logs/netguard/netguard-testdns-launcher.log`.
- **Exact usage for Agent2:**
  ```
  /tmp/opencode/prep-2.18.11/isolated/bin/run-candidate-testdns --test-only \
    --env-file /tmp/opencode/prep-2.18.11/agent2/app-validation/envfiles/tests.env \
    --cwd /tmp/opencode/prep-2.18.11/isolated/apps-2.18.11/test-workspace \
    -- pnpm test
  ```
  Strict `run-candidate` remains the default for app server/production-like validation; `env.json` explicitly marks the variant TEST-ONLY.

**Verification (evidence in `agent4/testdns/`):**
- C probe `testdns-probe.log` / `v2-testdns-probe.log`: **35/35 PASS, failures=0** — synthesized getaddrinfo (443/NULL/named/canonname), gethostbyname/gethostbyname2, IPv6/NUMERICHOST/EAI_SERVICE edges, all other hosts still denied, connect/sendto to 142.250.185.78 EACCES, loopback connect OK, bind/raw blocked, `unsetenv` blocked, and `system`/`execve(minimal envp)`/`clearenv+execvp` children re-injected with testdns guard and EACCES on the synthesized IP.
- Node probe `testdns-node-probe.log` / `v2-testdns-node-probe.log`: **16/16 PASS, failures=0**, uid 1500 — `dns.lookup(fcm)` → `142.250.185.78` (default, family 4, all), other hosts ENOTFOUND, connect/fetch to fcm IP/name EACCES, loopback CONNECT_OK, wildcard bind EACCES.
- Python probe `testdns-python-probe.log` / `v2-testdns-python-probe.log`: **12/12 PASS, failures=0** — getaddrinfo/gethostbyname synth; other hosts gaierror; connect to synth IP PermissionError; loopback OK.
- `testdns-env-i-child.log`: `env -i node …` child kept `LD_PRELOAD=netguard-testdns.so`, resolved fcm to 142.250.185.78, connect to it EACCES → PASS.
- `testdns-guardrails-and-strict-selftest.txt`: launcher refusals rc=64 as expected; strict `selftest.sh` rerun (`selftest-20261224T225535Z.log`) `failures=0`, all strict probes pass, strict hashes unchanged.
- **v1 crash found by Agent2 & root-caused/fixed in v2:** Agent2's minimal Node 22.24.0 repro under v1 `dns.lookup('fcm.googleapis.com',{all:true},cb)` printed the successful callback but then **segfaulted (rc=139) at natural process exit**; Vitest fork workers died with `ERR_IPC_CHANNEL_CLOSED`. Cause: v1 returned two separate `calloc`s (48-byte `struct addrinfo` + separate `sockaddr_in`), while musl 1.2.6 `freeaddrinfo` expects its internal `struct aibuf` layout (88-byte stride; `sa` at 0x30, `lock` at 0x4c, `slot` at 0x50, `ref` at 0x52; optional canonname inline after the block) and read/wrote past the 48-byte block. v1 probes hid it by ending in `process.exit()`. **v2 fix:** single `calloc` in exact musl 1.2.6 `aibuf` layout (`slot=0`, `ref=1`, `ai_addr=&sa`, canonname inline, compile-time `_Static_assert`s on size/offsets); native unmodified `freeaddrinfo()` now frees synthetic results safely, no `freeaddrinfo` override needed. Policy/mapping unchanged; strict `netguard.so` untouched (`98bcf882…`).
- **v2 verification (evidence `agent4/testdns/`, notes `AGENT2-V2-NOTES.md`):**
  - Natural-exit Node tests WITHOUT `process.exit` on lookup paths: `testdns-v2-natural-exit-results.txt` — callback `dns.lookup` all/simple/family4/timeout **10/10 each rc=0**, `dns.promises.lookup` **10/10**, 200 concurrent promises **5/5**, real `localhost` path 5/5, `child_process.fork` IPC child natural exit **5/5 rc=0**, `execFile` child natural exit + connect `142.250.185.78:443` EACCES **5/5 rc=0**; all return `142.250.185.78`, uid 1500, testdns env.
  - Sequential `getaddrinfo`+`freeaddrinfo` loop: **200,000** and **2,000** iterations rc=0 (`LOOP_OK`).
  - `v2-testdns-probe.log` C probe 35/35 PASS; `v2-testdns-python-probe.log` 12/12 PASS; `v2-testdns-node-probe.log` 16/16 PASS; guardrails rc=64 as expected (`v2-guardrails.txt`); strict `selftest.sh` rerun `selftest-20261224T230241Z.log` `failures=0`; strict `netguard.so` hash `98bcf882…` unchanged and strict `run-candidate` `a2cb7e5c…` unchanged.
  - **Vitest re-run under v2 by Agent4 (rehearsal DB only):** `notifications-security.test.ts` alone → **1 file passed, 7/7 tests, rc=0** (`v2-vitest-notifications-security.stdout.log`); `notifications-security.test.ts` + `notifications-engine.test.ts` → **2 files passed, 49/49 tests, rc=0** (`v2-vitest-notifications-combined.stdout.log`), 74 synthetic fcm resolutions in stderr, 0 connect attempts to `142.250.185.78`, no Channel closed. Agent2 can rerun the notification subset and full suite with the unchanged launcher command.



---

## Rollback runtime strict guard (2.17.0) — STATUS: READY

Follow-up 2026-12-24T23:10–23:17Z. Never touched production, repo, OCI layout/archives or `/app`; no app process started, no DB data touched. See `agent4/rollback-guard/summary.md`, `agent4/ROLLBACK_GUARD_STATUS`, `isolated/env.json` key `rollback_guard`, evidence under `agent4/rollback-guard/`.

**Installed in all 4 unpacked rollback rootfs** (`agent1/rollback/unpacked/{api,worker,web,migrator}/rootfs`):
- `/opt/rehearsal-guard/runas` (root:root 0755) sha256 `1233613a1f98c93b335c02a7a9692cdf4d0658f0a33eefdcea5ce0464b4a9385` — exact strict `isolated/bin/runas`.
- `/opt/rehearsal-guard/netguard.so` (root:root 0755) sha256 `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11` — exact strict `isolated/netguard/netguard.so` (strict hashes unchanged).
- Confirmed all four rootfs `/tmp` were already root:root **1777**. `/app` mtimes and `agent1/rollback/oci` / manifest untouched (setup only wrote `/opt/rehearsal-guard`, `/tmp/opencode/...` aliases and `/tmp/netguard-rollback.log`).
- Setup script: `agent4/rollback-guard/setup-rollback-guards.sh`.

**Launcher** `/tmp/opencode/prep-2.18.11/isolated/bin/run-rollback-guarded` sha256 `bc325eea6bfb60531270f44a8e154d6b0fc8ce3495a5c3f6af8e67c513a9e70a` (root-only):
```
run-rollback-guarded --rootfs DIR --cwd /inside/path \
    [--db-name NAME] [--env-file FILE]... [--set KEY=VALUE]... -- CMD [ARGS...]
```
- `--rootfs` restricted to the 4 unpacked rollback rootfs; `--cwd` safe normalized absolute path inside rootfs; per-launch verification of guard ownership/mode/hashes and `/tmp` 1777.
- Sanitized env from scratch (no caller env leaks): `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, `HOME=/tmp`, `TMPDIR=/tmp`, `LANG=C.UTF-8`, `TZ=UTC`, `HOST=127.0.0.1`, `NODE_ENV=production`, `TORNSCOPE_REHEARSAL=1`, `DATABASE_URL`/`REDIS_URL` from root-only secrets (default DB `/tornscope_rehearsal`, Redis `127.0.0.1:56379`).
- `--db-name NAME` rewrites only the DB path in `DATABASE_URL`; regex `^[a-z0-9_]+$`, else rc=64. `--env-file`/`--set` app vars only; `LD_*`/`NETGUARD_*`/`DYLD_*`/`GLIBC_*`/`DATABASE_URL`/`REDIS_URL` rejected rc=64.
- Executes `chroot <rootfs> /bin/sh -c 'cd <cwd> && exec /opt/rehearsal-guard/runas 1500 1500 /usr/bin/env LD_PRELOAD=/opt/rehearsal-guard/netguard.so NETGUARD_LOG=/tmp/netguard-rollback.log CMD...'`; sanitized env passed via `os.execve(env=...)` (equivalent to `env -i`, secrets never in argv).
- **Path details:** strict netguard.so hard-codes its host path/log for child exec re-injection. `runas` is deliberately not preloaded; `/usr/bin/env` injects `LD_PRELOAD=/opt/rehearsal-guard/netguard.so` after uid/gid 1500 drop so top-level node sees the `/opt` path. Root-owned 0755 dirs + symlinks under each rootfs `/tmp/opencode/prep-2.18.11/isolated/...` map strict netguard's internal exec paths to `/opt/rehearsal-guard/netguard.so` and `/tmp/netguard-rollback.log`; real guard stays outside `/tmp`, aliases verified/created by launcher and not replaceable by uid 1500. Child exec guard persistence verified.

**Smoke verification (api rootfs, cwd `/app/apps/api`):**
- Host `/proc/<pid>/status` during run: `Uid: 1500 1500 1500 1500`, `Gid: 1500 1500 1500 1500`, `Groups:` empty, `CapEff: 0000000000000000`, `CapPrm: 0000000000000000`, `NoNewPrivs: 1`; node v22.24.0; `LD_PRELOAD=/opt/rehearsal-guard/netguard.so`, `NETGUARD_LOG=/tmp/netguard-rollback.log`.
- `fetch('http://1.1.1.1/')` blocked EACCES; `dns.lookup('example.com')` blocked ENOTFOUND; loopback TCP connect `127.0.0.1:55432` and `127.0.0.1:56379` succeeded (TCP only, no DB data touched).
- Rootfs `/tmp/netguard-rollback.log` created owned by rehearsal uid 1500: `DENY connect(1.1.1.1:80)` ×2 + `DENY getaddrinfo(example.com)` ×2 (parent + child); copied to `agent4/rollback-guard/api-rootfs-netguard-rollback.log`.
- Child `execFile(node -e ...)` stayed guarded: uid 1500, DNS blocked, connect `1.1.1.1:80` EACCES (strict netguard re-injection resolved via root-owned chroot alias).
- Decoy caller env (`PROD_SECRET_LEAK_TEST`, `DOCKER_HOST`, `SSH_AUTH_SOCK`, `PRODUCTION_DB_PASSWORD`) absent; base env has no production credentials; `--db-name tornscope_rehearsal_test` + env-file (`PORT`, `GIT_SHA`, dummy `API_KEY_ENCRYPTION_KEY`) verified without printing passwords.
- `node -e` probes under worker (`/app/apps/worker`), web (`/app/apps/web`), migrator (`/app/packages/database`) all rc=0 with uid 1500 and `/opt/rehearsal-guard/netguard.so`.
- Guardrails: missing args, non-allowed rootfs, cwd traversal, bad `--db-name`, env-file `LD_PRELOAD`/`NETGUARD_LOG`/`DATABASE_URL` all rc=64.
- Evidence files: `rollback-guard/{summary.md, rollback-smoke.js, smoke.stdout.log, smoke.stderr.log, smoke-proc-status.txt, api-rootfs-netguard-rollback.log, node-e-smoke.log, dbname-envfile-smoke.log, multi-rootfs-node-e.log, guardrail-tests.txt, invalid-dbname.log, setup-rollback-guards.log, hashes-guards.txt, final-state-check.txt, test-app.env}`.


---

## Post-test final verification (read-only) — 2026-12-24T23:29:34Z

**STATUS: FINAL_VERIFIED — production unchanged: YES; isolation valid: YES.**

Agent 2 app/test/rollback/restore runs had finished (last ended 23:24Z). Verification window 23:26:44–23:29:34Z via read-only SSH and local read-only commands; no production writes, pulls, HTTP probes, container execs, backups, or repo edits; production `.env` never read. Local `selftest.sh` was not rerun to preserve the strict host netguard log at 233 lines.

### 1. Production unchanged — YES
- **5/5 `tornscope-*` containers running/healthy**; IDs, creation/start timestamps, image IDs, restart counts, and health are identical to the 22:42:09Z audit (5/5 + watchtower field-by-field MATCH; 5 containers in `docker ps`).
- **Watchtower unchanged**: ID `9cb1642b8357eae361730cd702903278f381da42501578baddd312bb2234a81f`, same created/started times, image `sha256:c87434a8…`, running/healthy/restarts=0, same 6 log lines, next run still `2026-12-25 04:00:00 CET` (03:00Z, future at check).
- **Compose unchanged**: `/mnt/cache/appdata/tornscope/compose/docker-compose.yml` 7674 B, mtime 2026-12-15 21:21:14 +0100, sha256 `f7b61dc50b445dc30a9f5f3c3fd00120275af65ca63736cc4fd14a01bd3866f6`; `docker compose ls` still `tornscope running(5)` with two config files including missing `/workspace/tornscope/docker-compose.unraid.yml`; postgres label drift unchanged.
- **Latest backup unchanged**: `pre-20261221-040001` remains newest backup directory (mtime 2026-12-21 04:00:04.664 +0100); `tornscope-20261221-040001.sql.gz` 24,657,633 B, `SHA256SUMS` `75093cad4d746a94f7df86732ca6fed83aafc587b480a2be06725b6caecf022b`; backup-cron tail unchanged (last backup rc=0, Dec 21); no newer backup dirs.
- **No container lifecycle events**: `docker events` since 22:42:09Z with create/start/restart/die/stop/destroy/kill/oom/rename/pause/unpause filters returned **zero** tornscope/watchtower events. (An unfiltered scan showed only periodic Docker healthcheck `exec_create/start/die` calls; expected and non-mutating.)

Evidence: `agent4/logs/posttest-prod-audit.txt` sha256 `6fe500007842be5bbb5921d333ada067e1834caa04c3c747feb85cedb7c67197`, `posttest-prod-events.txt` sha256 `9e5c96ef8acd90f16b264b4d85f3c16e3b8511a300a288601f336ae601bf17bd`.

### 2. Isolation + canonical DB — YES
- **Services**: PG 16.16 `127.0.0.1:55432`, Redis 7.4.12 `127.0.0.1:56379` up; `status.sh` rc=0; only loopback listeners; no non-loopback rehearsal-UID sockets; docker socket absent.
- **Selftest**: latest existing log `agent4/logs/selftest-20261224T230241Z.log` (23:02:41Z) PASS: `status_rc=0`, `netguard_test_rc=0`, `failures=0`, uid=1500/gid=1500, `CapEff=0`, `NoNewPrivs=1`.
- **Strict guard unchanged**: `isolated/netguard/netguard.so` sha256 `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11`; strict `runas` `1233613a…`, `run-candidate` `a2cb7e5c…`, `run-candidate-testdns` `da03c438…`, `run-rollback-guarded` `bc325eea…` unchanged; all 4 rootfs `/opt/rehearsal-guard/` `runas` + `netguard.so` match strict hashes.
- **Netguard logs**: strict host `netguard.log` = **233 lines** sha256 `cd1643d9ace84d4f3aab3b67be441cd656bceb8f596e123d2510865c61178aa5` (mtime 23:02:44Z); testdns log separate = 2,711 lines sha256 `358766c61692ed179817c26052de0ae98ec8dd08016f78391b94aceaacb1dcc8` (mtime 23:12:49Z); testdns launcher log 199 lines; `netguard-test.log` 30 lines.
- **Rollback logs**: `unpacked/api/rootfs/tmp/netguard-rollback.log` = baseline **4 lines** sha256 `13c4b4e9f1b8092f0cad46648eff2f14b448680135b742c05569588856d9e237`; worker/web/migrator logs absent.
- **No live app/guard processes; app ports closed**: sockets on 38511/38512/38611/38612/38711/38712/38811/38812 = **0**; only non-zombie rehearsal processes are normal PG (6) + Redis (1) daemons; no live candidate/node app/runas/rollback-guard process.
- **Canonical DB untouched** (`tornscope_rehearsal`, read-only at 23:27:53Z): **59/59 public tables**, **595,149 total rows**, **47/47 migrations applied** (47 distinct names, 0 unfinished, 0 rolled back); `User`=640, synthetic agent*-users=0; `TradingBacktestRun`=0, `AiAnalystQuery`=0, `TornItemSaleObservation`=0; `_prisma_migrations`=47. Matches Agent 3 baseline.
- **Disposable DBs isolated** on the isolated PG only: `agent2_app`, `agent2_restore_validation`, `agent2_rollback47`, `agent3_locktest`, `agent3_negative`, `agent3_replay`, `agent3_stress`, `tornscope_rehearsal_test` (plus canonical and `postgres`); no production DB access.
- **Anomaly — zombies (no action, nothing killed)**: 117 rehearsal-owned defunct zombies (70 `node`, 41 `esbuild`, 3 `postgres`, 3 `redis-server`), all reparented to PID 1; host total 3,155 (root 3,036, postgres 2, rehearsal 117). This differs from the expected 9 zombies; ports are closed and no live app/guard remains. Root zombies are mostly earlier `vitest-watchdog` processes.

Evidence: `agent4/logs/posttest-local-isolation.txt` sha256 `6095e41b02fb85ae77fda5b188b1f5d490478f1158fd1d80689f48c3ed419208`, `posttest-canonical-counts.txt` sha256 `d9831dd4ac8876eb07ead0c3b236bd7b154033dc6761b257fbf4c7a847e798a5`, `posttest-status-summary.txt` sha256 `ccccec635a956d1a8e35dcce6f26ac3a0094b9e5fec7333b68b2c2a912dbc94c`.

### 3. Secret scan
Scanned 107 files under `agent4/` plus `isolated/env.json` and `isolated/bin/run-rollback-guarded` against all isolated secret values (`db_password`, `pg_admin_password`, `redis_password`, `db_url`, `redis_url`): **0 hits**. New report/log/status files contain no passwords or credential URLs. No production `.env` was read. Evidence: `agent4/logs/posttest-hashes.txt`.
