# Rollback & full-restore functional validation findings (2026-12-24T23:18–23:24Z)

Scope: isolated PG16.16 / isolated Redis / guarded rollback rootfs only. Production read-only; canonical `tornscope_rehearsal` and repo files untouched; testdns not used for runtime tests. All commands/evidence under `/tmp/opencode/prep-2.18.11/agent2/rollback-tests/`.

## Inputs verified
- Rollback runtime source `f03b23811a9d968cd04b9dc333943b26b8e88646` (2.17.0), unpacked rootfs under `/tmp/opencode/prep-2.18.11/agent1/rollback/unpacked/{api,worker,web,migrator}/rootfs`, Node 22.24.0, 42 local migrations.
- Guarded launcher `/tmp/opencode/prep-2.18.11/isolated/bin/run-rollback-guarded` sha256 `bc325eea6bfb60531270f44a8e154d6b0fc8ce3495a5c3f6af8e67c513a9e70a`; rootfs guard runas `1233613a…`; strict netguard `98bcf882…`; launcher validates hashes/aliases before each run.
- Strict host netguard log stayed at **233 lines** throughout all rollback tests (sha256 `cd1643d9ace84d4f3aab3b67be441cd656bceb8f596e123d2510865c61178aa5`); rollback guard writes only to each rootfs `/tmp/netguard-rollback.log`. testdns unchanged (2,711 lines / launcher 199).
- Backup source `/tmp/opencode/prep-2.18.11/backup-source/pre-20261221-040001/tornscope-20261221-040001.sql.gz` sha256 `75093cad…`, `gzip -t` OK.
- Isolated secret URL shapes checked only (no values printed): DB `127.0.0.1:55432`, Redis `127.0.0.1:56379`. Guard fixes Redis DB0; disposable DB overrides via `--db-name`.

## A. Application rollback on schema 47 with 2.18.11-written rows

### A1. Disposable copy `agent2_rollback47`
- Created 2026-12-24T23:18:44Z from `agent2_app` (0 connections, canonical untouched): `CREATE DATABASE agent2_rollback47 TEMPLATE agent2_app OWNER tornscope_rehearsal;`.
- Snapshot `snapshots/a1-rollback47-before-migrator.txt`: 59 tables, 47/47 migrations, User=645, TradingBacktestRun=3, AiAnalystQuery=1 (new 2.18.11 rows present). `agent2_app` source snapshot identical.

### A2. 2.17.0 migrator `migrate deploy` on `agent2_rollback47` (guarded launcher)
- Command: `run-rollback-guarded --rootfs …/migrator/rootfs --cwd /app/packages/database --db-name agent2_rollback47 --env-file …/rb-migrator.env -- ./node_modules/.bin/prisma migrate deploy` (env: `XDG_CACHE_HOME=/tmp/.cache`, `CHECKPOINT_DISABLE=1`, `PRISMA_HIDE_UPDATE_MESSAGE=1`, chroot-local `PRISMA_QUERY_ENGINE_LIBRARY`).
- 23:18:46.232–23:18:47.205Z, **0.97 s, exit 0**; stdout exact:
  - `Prisma schema loaded from prisma/schema.prisma`
  - `Datasource "db": PostgreSQL database "agent2_rollback47", schema "public" at "127.0.0.1:55432"`
  - `42 migrations found in prisma/migrations`
  - `No pending migrations to apply.`
- stderr empty; rootfs migrator netguard log absent (no network events); host strict log 233→233.
- DB snapshot before/after identical apart from capture timestamp: 59 tables, **47/47 migrations kept**, all rows unchanged. **Observed behavior: 2.17.0 `migrate deploy` is a clean no-op even with 5 extra applied migrations (43–47) in `_prisma_migrations`; no warning/error and no alteration of history.** It does not revert schema 43–47. Operational implication: rollback migrator is safe/non-destructive on schema 47, but schema remains 47 (no down-migration capability); 2.17.0 app runtime compatibility was then tested below.

### A3. 2.17.0 api + worker + web on `agent2_rollback47` (guarded launcher, ports 38611/38612)
- Phase 23:19–23:21:12Z. Rootfs processes uid/gid `1500`, `CapEff=0000000000000000`, `NoNewPrivs=1`, loopback listeners only `127.0.0.1:38611` / `127.0.0.1:38612` (`run-a/process-evidence.txt`). API waits for worker heartbeat; `/api/ready` 503 during startup then 200 `{database:ok,redis:ok,worker:ok}`.
- Health: API & web-proxied `/api/health` 200 `{status:ok,version:2.17.0,gitSha:f03b238…,environment:Rehearsal}`; `/api/ready` 200.
- Web: raw `GET /` **302 Location `/today`** (bytes 0); `GET /today` with session **200** (10,324 B); `/changelog` **200**, 203,755 B, contains `2.17.0`, does **not** contain `2.18.11`.
- Companion asset: rootfs bundle `/app/apps/web/companion-dist/tornscope-companion.user.js` is **1,109,460 B, sha256 `0d36e6218aa50fb6a9cdf08b710ad3a1cd2a0faf907939c7707d177f6fdfea89`, `// @version 2.17.0`** (exact required identity). HTTP response `/companion/tornscope-companion.user.js` is **1,109,620 B** and differs by +160 B because runtime appends two dynamic header lines (`@updateURL`/`@downloadURL` for `127.0.0.1:38612`); version regex still `2.17.0`. Evidence `responses/a-companion-served.user.js`, `responses/companion-validation.json`.
- API probes: `/api/me` new guest **200** (Guest 5244b5); `/api/trading/catalog?q=xanax&limit=3` **200** (Xanax itemId 206 price 838377); `/api/trading/overview` 200; `/api/trading/portfolio` 200; `/api/dashboard` 200; `/api/trading/backtests` GET and POST **404 `{error:{code:not_found,message:"Route not found"}}`** (2.18.1 endpoint absent expected); `/api/trading/intelligence/dashboard` 404 expected. Web proxy `/api/me` guest 200 (Guest a0807d), catalog 200, health/ready 200. Evidence `responses/a-probes.json`.
- App logs: api 137 info lines (HTTP 200:41, 503 startup:24, 404:3), worker 2 info lines, web 1 line; **0 error/warn lines**.
- DB before/after old-app run: TradingBacktestRun 3→3, AiAnalystQuery 1→1, SyncRun 222,692→222,692, AppSetting 199→199, TradingPosition 1→1, TornItemCatalog 1517→1517, TornItemSaleObservation 0→0, migrations 47→47; only User 645→647 (+2 guests) and UserSession 655→657 (+2). No loss of 2.18.11-written rows.
- Rootfs guard logs: api stayed at pre-existing baseline 4 lines (`DENY connect(1.1.1.1:80)`/example.com from Agent4 smoke), no new lines; worker/web/migrator absent. Host strict netguard 233→233.
- Stopped SIGTERM; graceful; ports 38611/38612 closed. Saved PID states are defunct `Z` entries only (see C).

### A4. Forward recovery: 2.18.11 v2 on same `agent2_rollback47` (`run-candidate`, ports 38711/38712)
- 23:22:01–23:22:13Z, strict `run-candidate` with v2 rootfs/env copies pointing DB to `agent2_rollback47`; uid/gid 1500, `CapEff=0`, loopback only. API/web health 200 `{version:2.18.11,gitSha:a913228…}`, ready 200.
- Probes (`responses/a4-probes.json`): `/api/me` guest 200; `/api/trading/backtests` GET **200 `[]`** for new guest (route recovered); compare invalid IDs **400 validation_error**; catalog 200; web `/changelog` 200 contains `2.18.11`; web proxy health/ready 200. App logs 0 error/warn.
- DB before/after v2 recovery: all preserved — TradingBacktestRun 3→3, AiAnalystQuery 1→1, SyncRun 222,692, AppSetting 199, TradingPosition 1, catalog 1517, migrations 47; only new guest User 647→648 and UserSession 657→658. Stopped cleanly; ports 38711/38712 closed.

## B. Full-restore functional validation

### B1. Fresh restore of 21 Dec backup dump into `agent2_restore_validation`
- Created fresh DB (`OWNER tornscope_rehearsal`) 23:22:28Z; restore command:
  `gzip -dc /tmp/opencode/prep-2.18.11/backup-source/pre-20261221-040001/tornscope-20261221-040001.sql.gz | pg-tool psql -h 127.0.0.1 -p 55432 -U tornscope_rehearsal -d agent2_restore_validation -X -v ON_ERROR_STOP=1 --single-transaction`
- 23:22:28.851–23:22:35.443Z, **6.593 s, exit 0**; stdout 5,099 B, **stderr 0 B** (`logs/b1-restore.*`).
- Verified baseline: **56 tables, 595,144 rows, 42/42 migrations finished/0 rolled back**, User=640, UserSession=650, SyncRun=232,837, AppSetting=198, TornItemCatalog=1517. `snapshots/b1-restore-before-apps.txt`.

### B2. 2.17.0 api + worker + web on restored DB (guarded launcher, ports 38811/38812)
- Phase ~23:22:42–23:23:04Z; uid/gid 1500, `CapEff=0`, `NoNewPrivs=1`, loopback listeners only `127.0.0.1:38811`/`38812`.
- Health API/web-proxy: 200 `{version:2.17.0,gitSha:f03b238…}`, ready 200 `{database:ok,redis:ok,worker:ok}`. Worker heartbeat updated from A's key (`at 1798154460043` → `1798154582019`), worker ready + maintenance cleanup + demo-topup ran (`logs/b2-worker-heartbeat.txt`).
- Web: `/` 302→`/today`; `/today` with session 200 (10,324 B); `/changelog` 200, 203,755 B contains `2.17.0`; companion served 1,109,620 B (same +160 B dynamic header for port 38812; rootfs bundle matches exact 1,109,460/`0d36…`). API `/api/me` guest 200, catalog 200, overview/portfolio/dashboard 200; web proxy me/catalog/health/ready 200; `/api/trading/backtests` GET/POST 404 expected (`responses/b-probes.json`).
- **Honest worker caveat (test-key limitation):** restored DB retains 2 backup `ApiCredential` rows encrypted with the backup's production key; per constraints we supplied only test dummy key `aaaa…`, not production secrets. Worker processed 36 sync jobs for those 2 users and each failed with `failed to decrypt api key: Unsupported state or unable to authenticate data` (221 log lines: level30=112, level40=36, level50=72; `logs/b2-worker-log-summary.json`). Worker also ran expected `maintenance cleanup` and demo-topup (`[demo-topup] ... rows=…` non-JSON line in `logs/b-worker.log`). API/web logs 0 errors. Credential decryption/Torn sync with matching backup `.env` key was NOT validated (no production key used).
- DB before→after restored apps run (`snapshots/b2-restore-after-apps.txt`, 17 tables changed by worker/guests): User 640→642, UserSession 650→652; SyncRun 232,837→222,699 (-10,138 maintenance); NotificationDelivery 656→628 (-28), NotificationEvent 770→755 (-15); demo-topup derived growth: BarsSnapshot 56,328→57,448 (+1,120), NetworthSnapshot +93, PersonalStatSnapshot +93, TimelineEvent +220, MoneyEvent +192, DrugEvent +10, ConsumptionEvent +6, CrimeEvent +3, TravelEvent +2, TravelItemEvent +3, RehabEvent +2, CombatEvent +1. ApiCredential 2→2, AppSetting 198→198, TornItemCatalog 1517→1517 preserved. Total rows after apps 586,712.
- Stopped SIGTERM; ports 38811/38812 closed. Rootfs guard logs no new lines (api 4 baseline; worker/web/migrator absent); host strict netguard 233→233.

## C. Final checks
- Canonical `tornscope_rehearsal` at 23:23:49Z vs Agent3 baseline `snapshot-main-post.json`: **59/59 tables match, 595,149 rows match, 47 finished / 0 rolled back / 0 unfinished migrations, 47 checksums, User=640, SyncRun=232,837, TradingBacktestRun=0, AiAnalystQuery=0, db_size=398,769,175 B** (`canonical-final.txt`).
- Disposable DBs: `agent2_rollback47` 59 tables / 47 migrations / 586,080 rows / User=648 / TradingBacktestRun=3; `agent2_restore_validation` 56 tables / 42 migrations / 586,712 rows / User=642; `agent2_app` unchanged 59 tables / 47 migrations / 586,074 rows; all 0 active connections.
- Isolated Redis DB sizes: DB0=53 (rollback app/worker traffic), DB14=15, DB15=44 (leftovers; no production Redis touched). Rollback guard fixed Redis DB0 by design.
- No live app node/guard processes; all six ports (38611/38612/38711/38712/38811/38812) closed. Nine stopped app PIDs remain as defunct `Z` zombie `/proc` entries (`saved_pid_* state=Z`) because container PID1 does not reap; they hold no ports/CPU/open work.
- Host strict netguard final 233 lines unchanged (sha `cd1643…`); testdns log 2,711 / launcher 199 untouched; rollback rootfs netguard logs unchanged (api baseline 4 lines sha `13c4b4e9…`; worker/web/migrator absent).
- Repo HEAD `a913228…` with only the 5 pre-existing untracked roadmap docs; no repo/canonical changes. Final summary `final-db-summary.txt`, `final-state-check.txt`.

## Overall conclusion / implications
- **PASS** for rollback runtime + full-restore functional validation with documented caveats.
- 2.17.0 `migrate deploy` on schema-47 DB is a clean no-op (exit 0, DB history/schema unchanged); rollback to 2.17.0 runtime on schema 47 works for health/read/probes; schema 43–47 remain (no down-migration). A4 re-forward to 2.18.11 works on same DB with rows preserved.
- Full restore reproduces exact 56 tables / 595,144 rows / 42 migrations; 2.17.0 stack boots/reads/serves web/API on restored data. Worker decryption of restored encrypted API credentials requires the matching backup key; with test dummy key only, sync fails closed as expected — do not treat those logged 50s as image defect.
- Companion hash identity is the bundled 1,109,460 B asset; HTTP responses include runtime-generated +160 B `@updateURL`/`@downloadURL` header lines.
