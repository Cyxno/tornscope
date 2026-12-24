# Rollback runtime strict guard — READY (Agent 4, 2026-12-24T23:10–23:17Z)

**`agent4/ROLLBACK_GUARD_STATUS` = `READY`.** No production access, no repo edits, no OCI/archive changes, no `/app` changes, no API/worker/web/migrator process started, no DB data touched.

## What was installed

Strict guard copies (root:root, dir 0755, files 0755) in **all 4** unpacked rollback rootfs:

| Rootfs | Path | sha256 |
|---|---|---|
| api/worker/web/migrator | `agent1/rollback/unpacked/<name>/rootfs/opt/rehearsal-guard/runas` | `1233613a1f98c93b335c02a7a9692cdf4d0658f0a33eefdcea5ce0464b4a9385` (strict `isolated/bin/runas`) |
| api/worker/web/migrator | `agent1/rollback/unpacked/<name>/rootfs/opt/rehearsal-guard/netguard.so` | `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11` (strict `isolated/netguard/netguard.so`) |

- Confirmed all four `rootfs/tmp` were already root:root **1777**.
- Strict `isolated/bin/runas`, `isolated/netguard/netguard.so`, `run-candidate`, `run-candidate-testdns` hashes unchanged.
- `/app` mtimes remain Agent1's (api 22:45:18Z, worker 22:45:04Z, web 22:45:22Z, migrator 22:44:11Z); `agent1/rollback/oci` mtime 22:42:40Z; manifest 22:51:14Z. Only `/opt/rehearsal-guard`, `/tmp/opencode/...` aliases and `/tmp/netguard-rollback.log` were added inside rootfs.
- Setup is reproducible via `agent4/rollback-guard/setup-rollback-guards.sh`.

## Launcher

`/tmp/opencode/prep-2.18.11/isolated/bin/run-rollback-guarded`
sha256 `bc325eea6bfb60531270f44a8e154d6b0fc8ce3495a5c3f6af8e67c513a9e70a`

```
run-rollback-guarded --rootfs DIR --cwd /inside/path \
    [--db-name NAME] [--env-file FILE]... [--set KEY=VALUE]... -- CMD [ARGS...]
```

- Root-only; `--rootfs` restricted to the 4 unpacked rollback rootfs; `--cwd` must be a safe normalized absolute directory inside rootfs.
- Re-verifies guard dir/file ownership/mode/hashes and rootfs `/tmp` 1777 on every launch.
- Sanitized env from scratch: `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, `HOME=/tmp`, `TMPDIR=/tmp`, `LANG=C.UTF-8`, `TZ=UTC`, `HOST=127.0.0.1`, `NODE_ENV=production`, `TORNSCOPE_REHEARSAL=1`, `DATABASE_URL`/`REDIS_URL` from root-only `isolated/secrets/{db_url,redis_url}`.
- `--db-name NAME` replaces only the DB path in `DATABASE_URL`; must match `^[a-z0-9_]+$`, otherwise rc=64. Default DB = `tornscope_rehearsal`; default Redis = `127.0.0.1:56379`.
- `--env-file`/`--set`: app vars only (e.g. `GIT_SHA`, `API_KEY_ENCRYPTION_KEY`, ports, `LOG_LEVEL`); `LD_*`, `NETGUARD_*`, `DYLD_*`, `GLIBC_*`, `DATABASE_URL`, `REDIS_URL` rejected rc=64.
- Executes `chroot <rootfs> /bin/sh -c 'cd <cwd> && exec /opt/rehearsal-guard/runas 1500 1500 /usr/bin/env LD_PRELOAD=/opt/rehearsal-guard/netguard.so NETGUARD_LOG=/tmp/netguard-rollback.log CMD...'`. Environment is passed via explicit `os.execve(env=...)` (from-scratch, equivalent to `env -i`, no caller env leaks and no secrets in argv).

### Strict-guard path handling (important)

Strict netguard.so hard-codes its host path + log path for child exec re-injection. Two safeguards keep the strict `.so` unchanged and active inside the chroot:
1. `runas` is **not** preloaded; `/usr/bin/env` injects `LD_PRELOAD=/opt/rehearsal-guard/netguard.so` + `NETGUARD_LOG=/tmp/netguard-rollback.log` after `runas` drops to uid 1500. Top-level node therefore sees the exact `/opt/rehearsal-guard/netguard.so` path.
2. Root-owned 0755 dirs + symlinks inside each rootfs `/tmp/opencode/prep-2.18.11/isolated/...` map strict netguard's internal exec paths to `/opt/rehearsal-guard/netguard.so` and `/tmp/netguard-rollback.log`. The real guard `.so` remains outside `/tmp`; the aliases are verified/created by the launcher and cannot be replaced by uid 1500 (root-owned parents under sticky `/tmp`). Child execs inherit the strict guard and log to the same rootfs `/tmp/netguard-rollback.log` (verified).

## Smoke verification (api rootfs, cwd `/app/apps/api`)

Evidence in this directory: `smoke.stdout.log`, `smoke.stderr.log`, `smoke-proc-status.txt`, `api-rootfs-netguard-rollback.log`, `node-e-smoke.log`, `dbname-envfile-smoke.log`, `multi-rootfs-node-e.log`, `guardrail-tests.txt`, `invalid-dbname.log`, `setup-rollback-guards.log`, `final-state-check.txt`, `hashes-guards.txt`.

- uid **1500**, gid **1500**; Host `/proc/<pid>/status` during run: `Uid: 1500 1500 1500 1500`, `Gid: 1500 1500 1500 1500`, `Groups:` empty, `CapEff: 0000000000000000`, `CapPrm: 0000000000000000`, `NoNewPrivs: 1`.
- `LD_PRELOAD=/opt/rehearsal-guard/netguard.so`, `NETGUARD_LOG=/tmp/netguard-rollback.log`, cwd `/app/apps/api`, node v22.24.0.
- `fetch('http://1.1.1.1/')` → blocked, cause `EACCES`; `dns.lookup('example.com')` → blocked `ENOTFOUND`.
- Loopback TCP connect **127.0.0.1:55432** (PG) and **127.0.0.1:56379** (Redis) → both connected (TCP only, no DB data touched).
- Rootfs `/tmp/netguard-rollback.log` created by uid 1500 with `DENY connect(1.1.1.1:80)` ×2 and `DENY getaddrinfo(example.com)` ×2 (parent + child).
- Child process (`execFile(node -e ...)`) remained guarded: uid 1500, DNS blocked, connect `1.1.1.1:80` → `EACCES`; netguard re-injection resolved via root-owned chroot-local alias to strict `/opt/rehearsal-guard/netguard.so`.
- Decoy caller env (`PROD_SECRET_LEAK_TEST`, `DOCKER_HOST`, `SSH_AUTH_SOCK`, `PRODUCTION_DB_PASSWORD`) did not leak; base env has no `API_KEY_ENCRYPTION_KEY`/production creds; DB path `/tornscope_rehearsal`, Redis `127.0.0.1:56379`.
- `--db-name tornscope_rehearsal_test` + env-file (`PORT=35175`, `GIT_SHA=...`, `API_KEY_ENCRYPTION_KEY=aaaa…` test value) → DB path `/tornscope_rehearsal_test`, env values applied, no password printed.
- `node -e` probe under worker (`/app/apps/worker`), web (`/app/apps/web`), migrator (`/app/packages/database`) all rc=0 with uid 1500 and `/opt/rehearsal-guard/netguard.so`.
- Guardrails: missing args, non-allowed rootfs, bad `--cwd` traversal, bad `--db-name`, env-file `LD_PRELOAD`/`NETGUARD_LOG`/`DATABASE_URL` overrides all rc=64.

## Exact usage for Agent 2

```
ISO=/tmp/opencode/prep-2.18.11/isolated
RB=/tmp/opencode/prep-2.18.11/agent1/rollback/unpacked

# API (example; put app-only vars like API_KEY_ENCRYPTION_KEY / PORT / GIT_SHA in env-file)
$ISO/bin/run-rollback-guarded \
  --rootfs $RB/api/rootfs --cwd /app/apps/api \
  --db-name tornscope_rehearsal_test --env-file /path/to/api.env \
  -- node dist/index.js

# Worker
$ISO/bin/run-rollback-guarded \
  --rootfs $RB/worker/rootfs --cwd /app/apps/worker \
  --db-name tornscope_rehearsal_test --env-file /path/to/worker.env \
  -- node dist/index.js

# Web
$ISO/bin/run-rollback-guarded \
  --rootfs $RB/web/rootfs --cwd /app/apps/web \
  --env-file /path/to/web.env \
  -- node build/index.js

# Migrator (DB-at-47 target; 2.17.0 Prisma CLI)
$ISO/bin/run-rollback-guarded \
  --rootfs $RB/migrator/rootfs --cwd /app/packages/database \
  --db-name tornscope_rehearsal_test \
  -- ./node_modules/.bin/prisma migrate deploy
```

Notes: `agent4/rollback-guard/test-app.env` is a sample env-file (dummy 64-`a` key only — never production). Services share the host network namespace inside chroot, so bind `127.0.0.1` explicitly (e.g. `API_HOST=127.0.0.1`, web `HOST=127.0.0.1`); any non-loopback egress is denied `EACCES`. Each rootfs has its own `/tmp/netguard-rollback.log` (host path: `<rootfs>/tmp/netguard-rollback.log`); stderr also shows DENY lines. If a rootfs is re-unpacked from OCI, re-run `agent4/rollback-guard/setup-rollback-guards.sh` (launcher also auto-checks/creates the /tmp aliases, but `/opt/rehearsal-guard` copies must exist).
