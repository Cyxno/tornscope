# Agent 2 — Backup & Restore report (TornScope 2.18.11 prep)

Date: 2026-12-24 (UTC). Status: **APP_VALIDATION_DONE / ROLLBACK_TESTS_DONE** — restore + app validation + rollback/full-restore functional validation complete.
Production was read-only: no production backup was created, no production
state changed, no secrets printed. See "Completion (follow-up)" at the end
for the isolated restore results and evidence.

## 1. Existing production backup — inspection (read-only)

Remote dir: `/mnt/cache/appdata/tornscope/backups/pre-20261221-040001` (mode 700)

| File | Mode | Bytes | SHA-256 |
|---|---|---|---|
| `tornscope-20261221-040001.sql.gz` | 644 | 24,657,633 | `75093cad4d746a94f7df86732ca6fed83aafc587b480a2be06725b6caecf022b` |
| `docker-compose.yml` | 644 | 7,674 | `f7b61dc50b445dc30a9f5f3c3fd00120275af65ca63736cc4fd14a01bd3866f6` |
| `.env` | 600 | 1,501 | `585ecca5d89707e3596a5b251cd32d8906e925d65ea5caf12bad6ef43f691dbd` |
| `SHA256SUMS` | 644 | 99 | `7556b18a62fa5795c20be09fe0b3d6e029d64c0f1ee997d3054e4066018f18a9` |
| `backup.meta` | 600 | 262 | `3ddc32cce08f3f74439165c8408a3d356ce47403dafdc75cba4212278c7df11d` |

- `backup.meta`: `format_version=1`, `created_at=2026-12-21T03:00:04Z`,
  `dump_name=tornscope-20261221-040001.sql.gz`, `dump_size_bytes=24657633`,
  `dump_sha256=75093cad...f022b`, `compose_file=docker-compose.yml`,
  `env_file=.env`, `postgres_db=tornscope`.
- `sha256sum -c SHA256SUMS` -> OK. `gzip -t` -> OK. `sha256sum` of all five
  files identical remote vs local.
- Backup `docker-compose.yml` is byte-identical (diff rc=0) to the running
  prod `/mnt/cache/appdata/tornscope/compose/docker-compose.yml`.
- **Format:** plain SQL `pg_dump` (gzip), dumped from/dumped by PostgreSQL
  16.16; uses `\restrict`/`\unrestrict`; restore with `psql`, not `pg_restore`.
- **Contents:** database `tornscope` only. 56 public tables, all 56 with COPY
  data (0-row tables: `RankedWarAttack`, `RankedWarMember`, `RankedWarPayout`,
  `SavedDeal`, `TradingPosition`, `TradingPriceTarget`, `TradingTransaction`);
  1 sequence, 75 indexes + 45 unique indexes, 174 `ALTER TABLE`, no
  views/functions/triggers/extensions, no `CONCURRENTLY`. All objects owned by
  `tornscope`. 244,527,638 bytes uncompressed.
- **No globals:** zero `CREATE ROLE` / `CREATE DATABASE` / `\connect`.
- **Migrations in dump:** 42 rows in `_prisma_migrations`, all finished, none
  rolled back, max `20261215130000_syncrun_partial_status`; **42/42 checksums
  match** local `packages/database/prisma/migrations/*/migration.sql`. Local
  has 47 dirs; 5 not in backup: `20261224120000_trading_intelligence_circulation`,
  `20261225120000_market_sale_observations`, `20261227120000_trading_backtest_runs`,
  `20261228120000_ai_analyst_audit`, `20261229120000_trading_intelligence_user_cascades`.
- **Row baseline:** `agent2/expected-row-counts.tsv` (56 tables). Key counts:
  User 640, UserSession 650, TornAccount 3, ApiCredential 2, AppSetting 198,
  SyncRun 232,837, TimelineEvent 70,583, FactionArmoryEvent 70,022,
  BarsSnapshot 56,328, FactionSnapshot 53,944, _prisma_migrations 42.
- **Consistency:** online logical dump (`pg_dump` while stack running; MVCC
  snapshot, ACCESS SHARE locks only) — consistent, not a physical hot backup.
  No `--single-transaction` at dump time; completeness verified by gzip test,
  `-- PostgreSQL database dump complete` + `\unrestrict` trailer, 56/56 COPY.
- **Not included:** PG globals/roles, Redis AOF/RDB, container images, app
  files (api/worker/web are `read_only` with only `tmpfs:/tmp`; only postgres
  and redis are bind-mounted), host scripts/cron/GHCR config, and compose/.env
  lacks checksums in `SHA256SUMS` (recorded in `agent2/checksums.txt` now).
- **Prod cross-check (read-only SQL):** PG 16.16 x86_64-pc-linux-musl; DB
  `tornscope` 474 MB (496,606,231 bytes); 56 public tables; 42 migrations
  (0 unfinished/rolled back); role `tornscope` superuser/createdb/login;
  extensions `plpgsql`; encoding UTF8, collate/ctype en_US.utf8.
- **Space:** local `/tmp` has ~260 GB free; isolated restore should reserve
  ~1.5–2 GB (uncompressed dump 245 MB, prod DB 474 MB, plus indexes/WAL).

## 2. Safe copy (existing backup only — not a new prod backup)

Copied only `pre-20261221-040001/` via `ssh tar -cpf - | tar -xpf -` to
`/tmp/opencode/prep-2.18.11/backup-source/pre-20261221-040001/`; dir 700,
`.env` and `backup.meta` 600. Local `sha256sum -c SHA256SUMS` -> OK, `gzip -t`
-> OK; all five files byte-identical to remote (evidence:
`agent2/checksums.txt`, `agent2/copy-verification.txt`).

## 3. Restore procedure

Full design in `agent2/restore-procedure.md` (isolated restore steps, full
production recovery design not executed, validation queries, gap table).
Highlights:
- Isolated: restore into empty `tornscope` DB on PG16.16 as role `tornscope`
  with `gunzip -c ... | psql -v ON_ERROR_STOP=1 --single-transaction ...`
  (password via env var from `env.json`, never logged). If the isolated init
  used another superuser name, create role `tornscope` first or use `--no-owner`.
- Full DR: verify backup -> stop api/worker/web -> fresh postgres volume from
  bundled `.env`/compose (creates role+DB) or drop/recreate DB -> psql restore
  -> Redis starts empty/existing (self-heals via scheduler per
  `docs/runbooks/redis-loss-recovery.md`) -> `docker compose up -d` using
  bundled compose/.env (pinned digests, `API_KEY_ENCRYPTION_KEY` needed to
  decrypt the 2 `ApiCredential` rows) -> validate health/ready/SQL/credentials.
- Gaps: no globals, no Redis, no images, snapshot age (Dec 21 04:00 +0100,
  up to 3 days data loss today), pending migrations 43–47 intentionally absent.

## 4. Isolated restore execution

**NOT RUN — env not ready.** Final check of
`/tmp/opencode/prep-2.18.11/isolated/` showed only `logs/`, `pg16root/`,
`src/`; no `env.json`. No DB connection attempted, no migrations run.

## Evidence paths

- `/tmp/opencode/prep-2.18.11/agent2/report.md` (this file)
- `/tmp/opencode/prep-2.18.11/agent2/restore-procedure.md`
- `/tmp/opencode/prep-2.18.11/agent2/STATUS`
- `/tmp/opencode/prep-2.18.11/agent2/checksums.txt`
- `/tmp/opencode/prep-2.18.11/agent2/copy-verification.txt`
- `/tmp/opencode/prep-2.18.11/agent2/dump-tables.txt`
- `/tmp/opencode/prep-2.18.11/agent2/expected-row-counts.tsv`
- `/tmp/opencode/prep-2.18.11/agent2/dump-migration-names.txt`
- `/tmp/opencode/prep-2.18.11/agent2/local-migration-dirs.txt`
- `/tmp/opencode/prep-2.18.11/agent2/prisma_migrations.tsv`
- Backup copy: `/tmp/opencode/prep-2.18.11/backup-source/pre-20261221-040001/`

## Failures / anomalies

- Initial read-only prod SQL attempt as OS user `postgres`/role `postgres`
  failed (`role "postgres" does not exist`); retried using container env vars
  inside `tornscope-postgres-1` — read-only SELECTs succeeded, no changes.
- No other failures. No secrets or `.env` values printed.

---

## Completion (follow-up): isolated restore executed — RESTORE_DONE

Follow-up received after Agent 4 published
`/tmp/opencode/prep-2.18.11/isolated/env.json` (`ENV_READY`). Restore was
executed **only** against the isolated PG16.16 instance on
`127.0.0.1:55432`, database/role `tornscope_rehearsal`, via
`/tmp/opencode/prep-2.18.11/isolated/bin/psql-rehearsal` (password read from
root-only secret file; never printed or logged). Production was not
contacted for any write; no new production backup was created.

### Pre-restore target state
- Server: PostgreSQL 16.16 (x86_64-alpine-linux-musl), `server_version_num=160016`.
- `tornscope_rehearsal` DB owned by role `tornscope_rehearsal` (LOGIN
  SUPERUSER CREATEDB CREATEROLE), 7,765,015 bytes, 0 public tables,
  extensions `plpgsql`, encoding UTF8 / collate+ctype en_US.utf8.
- Roles present: `postgres` (superuser admin), `tornscope` (NOLOGIN,
  non-superuser placeholder owned by Agent 4 for plain-SQL dump owners),
  `tornscope_rehearsal` (superuser login). Dump owner targets are 56 tables
  + 1 sequence + 3 enum types all `OWNER TO tornscope`; placeholder role
  existed, so **no owner/role errors occurred and no fallback was needed**.

### Restore command and result
```
gzip -dc /tmp/opencode/prep-2.18.11/backup-source/pre-20261221-040001/tornscope-20261221-040001.sql.gz \
  | /tmp/opencode/prep-2.18.11/isolated/bin/psql-rehearsal -X -v ON_ERROR_STOP=1 --single-transaction
```
- Client: psql 16.16 (isolated pg-tool); dump SHA-256 re-verified earlier
  (`75093cad…f022b`), `gzip -t` OK.
- Start (UTC): `2026-12-24T22:31:56.765Z`; end: `2026-12-24T22:32:03.127Z`;
  **elapsed 6.362 s** (measured from redirect-file creation and stdout final
  write timestamps; busybox `date +%N` is unsupported, so start/end derive
  from captured file mtimes over the exact restore window). Exit code **0**.
- stdout: 436 lines / 5,099 B (`restore.stdout.log`): 56 CREATE TABLE,
  56 COPY totaling **595,144 rows**, 3 CREATE TYPE, 1 CREATE SEQUENCE,
  120 CREATE INDEX, 174 ALTER TABLE. stderr: **0 bytes**
  (`restore.stderr.log`). Excerpt log: `restore-run.txt`.

### Post-restore validation (all objective checks PASS)

| Check | Result |
|---|---|
| Server version | PostgreSQL 16.16 (`160016`) on x86_64-alpine-linux-musl |
| Public tables | **56** (55 app + `_prisma_migrations`); exact set identical to dump (`diff` clean) |
| Views / matviews | **0** public, 0 non-system, 0 materialized |
| Sequences | 1 (`TimelineEvent_seq_seq`, owner `tornscope`, last_value 8,284,311 >= max seq 8,281,094) |
| Indexes | **177** = 75 CREATE INDEX + 45 CREATE UNIQUE INDEX + 56 PK + 1 UNIQUE-constraint indexes (matches dump) |
| Constraints | **134**: 56 PK, 60 FK, 17 CHECK, 1 UNIQUE; 0 unvalidated; 0 tables without PK (matches dump: 17 CHECK in CREATE TABLE) |
| Enum types / extensions | 3 enum types; `plpgsql` only |
| Encoding / locale | UTF8 / en_US.utf8 / en_US.utf8 |
| Database size | **398,523,415 bytes (380 MB)** |
| Owners | 56 tables + 1 sequence owned by placeholder `tornscope` (as in dump); restored without error |
| Row counts | **56/56 tables match dump expected counts; 0 mismatches**; total **595,144 = 595,144** (`expected-row-counts.tsv` vs `restored-row-counts.tsv`) |
| ID-set checksums | 45 non-empty tables with `id` match dump sorted-ID MD5; 7 zero-row tables empty on both sides (`restored-id-md5.tsv`, `dump-id-md5.tsv`) |
| `_prisma_migrations` | **42 rows**, 42 finished, 0 unfinished, 0 rolled back, applied_steps_count all 1; **42/42 checksums match** local `migration.sql` files; max `20261215130000_syncrun_partial_status`; **5 pending migrations NOT applied** (`20261224120000_trading_intelligence_circulation`, `20261225120000_market_sale_observations`, `20261227120000_trading_backtest_runs`, `20261228120000_ai_analyst_audit`, `20261229120000_trading_intelligence_user_cascades`) |
| Key row counts | User **640** (1 demo / 639 non-demo), UserSession **650** (639 distinct users, 0 revoked), TornAccount **3** (3 distinct users/tornIds), ApiCredential **2** (both with ciphertext/iv/authTag, 2 validated, 0 revoked), AppSetting **198**, TornItemCatalog **1,517**, SyncRun **232,837** (success 232,651 / failed 179 / recovered 7 / open 0), TimelineEvent **70,583**, FactionArmoryEvent **70,022**, Faction 2, FactionMembership 39, AlertRule 23, AlertChannel 1, PushSubscription 4 |
| FK / orphan integrity | all 60 FKs convalidated; UserSession/TornAccount/ApiCredential/TimelineEvent/SyncRun -> User orphans **0**; 3 users with TornAccount; 2 users with ApiCredential |
| AppSetting.userId note | 0 NULL, 12 empty-string, **39 non-empty dangling** — FK was intentionally dropped by migration `20260905000000_appsetting_drop_user_fk`; same 39 dangling rows exist in the source dump (verified by independent dump parse) and same 198 IDs/values — **not a restore defect** |
| Temporal sanity | User.createdAt 2026-09-05T09:16:46.37 → 2026-12-21T00:22:33.094; TimelineEvent.occurredAt 2020-01-10T14:04:45 → 2026-12-21T20:56:59 |
| Migrations 43–47 | **NOT run** (as required; left for Agent 3) |
| Restore errors | none (exit 0, empty stderr, single transaction committed) |

Notes:
- Objects are owned by NOLOGIN placeholder role `tornscope` while the
  database is owned by `tornscope_rehearsal` (SUPERUSER); connections and
  future DDL/migrations by `tornscope_rehearsal` work via superuser rights.
- One observational anomaly during validation was investigated and cleared:
  a naive "orphan AppSetting" count of 51 included 12 empty-string
  `userId` rows; source-dump parsing confirms 39 dangling + 12 empty + 0 NULL
  in both dump and restored DB (FK intentionally absent).
- No app/server start performed in this step; awaiting LEAD follow-up for
  functional validation. Isolated PG16.16 and Redis remain up per Agent 4.

### Follow-up evidence files (all under `/tmp/opencode/prep-2.18.11/agent2/`)
- `restore.stdout.log` (436 lines), `restore.stderr.log` (0 bytes), `restore-run.txt` (start/end/elapsed/exit)
- `validation-basic.out` / `.err` (version, tables, views, indexes, constraints, size, owners, encoding)
- `validation-relations.out` / `.err` (FK/orphan/key-record aggregates)
- `restored-tables.txt` vs `dump-tables.txt` (identical 56)
- `restored-row-counts.tsv` vs `expected-row-counts.tsv` (56/56 match, 595,144 rows)
- `restored-migrations.tsv` vs local migration files (42/42 checksum match)
- `dump-id-md5.tsv` vs `restored-id-md5.tsv` (ID-set checksums), `dump-columns.tsv`, `dump-object-counts.txt`
- `validation-summary.txt` (condensed results)

---

## App validation (follow-up) — v1 → v2 candidate, isolated apps/tests

Status: **APP_VALIDATION_DONE** (with full-suite parallel-flake caveat documented below). Rollback runtime tests were not run; held for LEAD follow-up.

Scope/constraints honored: production strictly read-only (no prod DB/Redis/HTTP/SSH access or mutation, no prod backup, no secrets printed); candidate apps launched only via strict `/tmp/opencode/prep-2.18.11/isolated/bin/run-candidate` as uid/gid 1500, `CapEff=0`, loopback-only under strict `netguard.so`; Vitest only via `run-candidate-testdns --test-only` (v2 fixed `.so`); disposable runtime DB `agent2_app`; test DB `tornscope_rehearsal_test`; isolated Redis DB14 (apps) / DB15 (tests); no test/source changes, skips, or weakened assertions; v1 failed artifacts preserved; rollback tests untouched.

### Candidate v1 (historical, preserved)
- Source `adc52236…`, manifest `agent1/manifests/candidate.json`. OCI identity verified all 4 archives; apps ran cleanly on `agent2_app`; 56 probes + followups passed; strict netguard app-phase delta 0. Changelog defect found: `/changelog` led with current `2.17.0` despite package `2.18.11`, and `apps/web/tests/changelog.test.ts` failed 2 tests. Agent1 fixed at `a913228` and rebuilt v2.
- v1 full suite (strict guard, 22:50:48–22:51:46Z, 58.81 s, exit 1): **252 files: 4 failed / 248 passed; 3134 tests: 16 failed / 3118 passed**. Classification: 2 changelog (real source defect, fixed in v2), 13 notifications/push blocked by strict DNS denial of `fcm.googleapis.com` (testdns fixed later; Agent4 v1 testdns segfaulted at natural exit), 1 `economy-analytics` parallel shared catalog `itemId=438` race (alone 20/20 pass). `migration-safety` alone 23/23 exit 0. Evidence `app-validation/findings-v1.md`, `logs/pnpm-test.*`, `test-runs-summary.txt`, preserved workspace `isolated/apps-2.18.11/test-workspace`.

### Candidate v2 (final, commit a913228)
- Identity: manifest `agent1/manifests/candidate-v2.json` sha256 `547264d0e464039a4453322850c5bd6714591c7881f788d5e9c17ec206464894`, `REBUILD_STATUS=REBUILT`, source/HEAD `a91322816c70d83d0ed8b2f32841dbedc436e1e0`, labels/revision/GIT_SHA match, all 4 archives SHA-256 verified against `oci-archives-v2.sha256`:
  - api `d867555f7aac6affd1404dff1c3f0be97b5f6a916d13530e46699835b708d47f` (144,752,128 B)
  - worker `ae4c0e27395f4b59528e558d2652d003a884bb99b16370e5e17c4eb2d4646252` (148,122,112 B)
  - web `6ae2544017cdf14817929ee1e7119018ae0ee50e3fe2c51071992b56eb3748b7` (90,348,544 B)
  - migrator `8ccab76290117ab6ec0b751c829bc638fbf5f39a08991ff3b12bacbd6807a212` (285,185,536 B)
  - Unpacked into `isolated/apps-2.18.11-v2/{api,worker,web,migrator}/rootfs`; Node v22.24.0. Evidence `app-validation/v2/oci-verification.txt`.
- v2 runtime probes (strict `run-candidate` on fresh sanitized `agent2_app`, 23:03–23:06Z): all 3 apps alive, uid/gid 1500, `CapEff=0000000000000000`, `NoNewPrivs=1`; listeners only `127.0.0.1:38511` (API) / `127.0.0.1:38512` (Web); worker Torn URL closed loopback `http://127.0.0.1:38419`. API and web-proxied `/api/health` 200 `{status:ok,version:2.18.11,gitSha:a913228…,environment:Rehearsal}`; `/api/ready` 200 `{database:ok,redis:ok,worker:ok}`. Web `/changelog` 200, 210,327 B, contains `2.18.11`/current release marker/`2.17.0`/Trading Intelligence series (v1 defect fixed); companion 200, 1,113,898 B sha256 `2de234e408d60dc18a95e6acc2b1eeed9790e574888fc68a361ddf69fd25b881`.
- Probes: 56 recorded → 49×200, 4×201, 2×409 expected `no_api_key` (`/api/today`, `/api/command-center` for new guest), 1×400 expected compare validation; follow-ups 11/11 passed (new guest `/api/me` 200; 2 backtests 201; compare 2 runs 200/2 disclosures; web proxy guest 200 after designed 425 grace on attempt 2; catalog/health/ready/today 200). Api/worker/web logs: 0 error/warn lines. Disposable `agent2_app` deltas only: User 640→645, UserSession 650→655, TradingBacktestRun 0→3, AiAnalystQuery 0→1, TradingPosition 0→1, AppSetting 198→199, SyncRun 232,837→222,692 (-10,145 worker maintenance); catalog 1517 / snapshots 9493 unchanged; 47 migrations/59 tables. Stopped SIGTERM cleanly; ports closed; final check 0 live or zombie v2 candidate processes. Evidence `v2/process-evidence.txt`, `v2/probes-results.json`, `v2/followup-probes-results.json`, `v2/agent2_app-delta.txt`, `logs/v2-{api,worker,web}.log`, `v2/stop-evidence.txt`, `v2/final-state-check.txt`.
- v2 migrator idempotent deploy no-op (strict `run-candidate`, packaged Prisma 6.19.3, `agent2_app` 47-migration copy): exit 0, 0.70 s, output `47 migrations found in prisma/migrations` / `No pending migrations to apply.` Full DB snapshot (59 table counts + 47 migration rows incl. checksums/timestamps/logs = 106 lines) identical before/after; strict netguard log 233→233 lines. Evidence `logs/v2-migrator-noop.*`, `v2/migrator-agent2_app-{before,after}.txt`.

### v2 full Vitest suite (test-only v2 `run-candidate-testdns`; tests untouched)
- Workspace `/tmp/opencode/prep-2.18.11/isolated/apps-2.18.11-v2/test-workspace` at `a913228`; 2,188 files match repo except `vitest.setup.ts` patch honoring `TEST_REDIS_URL` (DB15). No test modifications/skips; `git diff 03ae3d7 -- apps/api/tests/economy-analytics.test.ts apps/api/tests/golden-data.test.ts apps/api/tests/market-intelligence.test.ts` empty; HEAD `a913228`, repo clean except 5 pre-existing untracked roadmap docs. Evidence `v2/final-state-check.txt`.
- Guard hashes: strict `netguard.so` `98bcf882…` unchanged; `run-candidate` unchanged; v2 testdns `.so` `3e775f13e11a8b95a66692245cd2f64b930205c4ea625da96e678763dee0de7a`. Strict `netguard.log` stayed at 233 lines throughout all v2 test/migrator runs (+0); testdns logs separate.
- **Run 1** (23:07:48–23:08:47Z, 58.95 s, exit 1): **3133/3134 passed** (1 failed file / 251 passed; 1 failed test). `apps/api/tests/economy-analytics.test.ts` expected `['consumption','travel']`, received `['consumption']` — shared global `TornItemCatalog itemId=438` create/conditional-delete race with parallel `golden-data.test.ts`. Targeted `economy-analytics` alone 20/20 exit 0 (10.41 s); economy+golden pair 29/29 exit 0 (12.52 s). Evidence `logs/v2-full-suite-run1.*`, `logs/v2-economy-alone.*`, `logs/v2-economy-golden-pair.*`.
- **Run 2** (23:10:12–23:11:20Z, 68.33 s, **exit 0**): **252/252 files passed; 3134/3134 tests passed**. Evidence `logs/v2-full-suite-run2.*`.
- **Run 3** (23:11:20–23:12:30Z, 70.60 s, exit 1): **3133/3134 passed** (1 failed file; 1 failed test). `apps/api/tests/market-intelligence.test.ts` `reports exact window bounds…` hit Prisma `P2034` write conflict/deadlock at `tx.tornItemSaleObservation.deleteMany()` line 197 inside RepeatableRead transaction deleting observations outside its reserved block while parallel suites mutate shared sale-observation rows. Isolated `market-intelligence.test.ts` alone 11/11 exit 0 (20.99 s). Evidence `logs/v2-full-suite-run3.*`, `logs/v2-market-intelligence-alone.*`.
- **`migration-safety.test.ts` alone** on fresh reset test DB: **23/23 passed**, exit 0, 13.32 s (`logs/v2-migration-safety.*`).
- Conclusion: 3 full v2 runs = `[3133/3134 economy itemId-438 race]`, `[3134/3134 full PASS]`, `[3133/3134 market Prisma row-lock conflict]`. Both failures are pre-existing parallel shared-test-DB test-isolation flakes (tests unchanged vs `03ae3d7`), each failed file passes alone/pair; Run 2 is fully green. No test/source changes or skips; no 2.18.11 product defect observed. Summary `app-validation/test-runs-v2-summary.txt`, details `app-validation/findings-v2.md`.

### Isolation / canonical DB integrity (final)
- Canonical `tornscope_rehearsal` checked 23:12:46Z after all v2 app/migrator/test work vs Agent3 baseline `agent3/results/main/snapshot-main-post.json`: **59/59 tables match, total 595,149 = 595,149, 47 migrations finished / 0 rolled back / 0 unfinished, 47 checksums, User=640, SyncRun=232,837, TradingBacktestRun=0, AiAnalystQuery=0** (`app-validation/canonical-final.txt`).
- Test DB final 47/47 migrations, 59 tables, demo baseline reset (User=4, SyncRun=0, backtests=0, AI=0). Disposable `agent2_app` final 47 migrations, User=645, SyncRun=222,692, TradingBacktestRun=3, AiAnalystQuery=1 (probe effects only). Isolated Redis keys DB14=13, DB15=44 after stopped app/tests.
- Strict netguard log final 233 lines (`v2 app/migrator/test phase delta 0`); testdns variant log 2,711 lines separate. No live or zombie v2 candidate processes; ports 38511/38512 closed. Rollback runtime tests remain not run, awaiting LEAD.

---

## Rollback & full-restore functional validation (follow-up)

Status: **ROLLBACK_TESTS_DONE** (PASS with caveats below). Evidence root `/tmp/opencode/prep-2.18.11/agent2/rollback-tests/`; details in `findings.md`, `final-db-summary.txt`, `final-state-check.txt`. Production strictly read-only; canonical `tornscope_rehearsal` and repo untouched; testdns not used for runtime tests. Guard launcher `/tmp/opencode/prep-2.18.11/isolated/bin/run-rollback-guarded` sha256 `bc325eea…` (strict netguard `98bcf882…`); rollback rootfs source `f03b23811a9d968cd04b9dc333943b26b8e88646` 2.17.0.

### A. Application rollback on schema 47 with 2.18.11-written rows
1. **Copy `agent2_rollback47`** created 23:18:44Z from `agent2_app` (0 connections): 59 tables, 47/47 migrations, User=645, TradingBacktestRun=3, AiAnalystQuery=1; snapshot `snapshots/a1-rollback47-before-migrator.txt`.
2. **2.17.0 migrator deploy** via guarded launcher (cwd `/app/packages/database`, `./node_modules/.bin/prisma migrate deploy`, DB `agent2_rollback47`): 23:18:46.232–23:18:47.205Z, **exit 0, 0.97 s**, stdout `42 migrations found in prisma/migrations` / `No pending migrations to apply.`, stderr empty; rootfs migrator netguard absent; host strict 233. Before/after DB snapshot identical (59 tables, 47/47 migrations, all rows unchanged). **Observed:** despite 5 extra applied migrations 43–47 in `_prisma_migrations`, 2.17.0 `migrate deploy` is a silent no-op (no warning/error) and does not revert schema/history. Operational implication: rollback migrator is non-destructive on schema 47, schema remains 47; no down-migration; 2.17.0 runtime compatibility tested next.
3. **2.17.0 api + worker + web** on `agent2_rollback47` ports 38611/38612, uid/gid 1500 `CapEff=0` `NoNewPrivs=1`, loopback only: `/api/health` 200 `{version:2.17.0,gitSha:f03b238…,environment:Rehearsal}`, ready 200 (after worker heartbeat). Web raw `/` 302→`/today`, `/today` 200 (10,324 B); `/changelog` 200 203,755 B contains `2.17.0` not `2.18.11`. Companion rootfs bundle **1,109,460 B sha256 `0d36e6218aa50fb6a9cdf08b710ad3a1cd2a0faf907939c7707d177f6fdfea89` `@version 2.17.0`** matches required identity; HTTP response is 1,109,620 B because runtime appends +160 B dynamic `@updateURL`/`@downloadURL` lines (same behavior seen in v1/v2). API `/api/me` guest 200, catalog 200 (Xanax itemId 206 price 838377), overview/portfolio/dashboard 200; `/api/trading/backtests` GET/POST 404 expected (2.18.1 route absent); web proxy me/catalog/health/ready 200. Logs 0 error/warn. DB after old app: TradingBacktestRun 3→3, AiAnalystQuery 1→1, SyncRun 222,692→222,692, AppSetting 199, TradingPosition 1, catalog 1517, migrations 47→47; only guests User 645→647/UserSession 655→657. Rootfs netguard log api stayed 4 baseline lines (no new), worker/web/migrator absent; host strict 233. Stopped SIGTERM; ports closed.
4. **Forward recovery 2.18.11 v2** on same `agent2_rollback47` via strict `run-candidate` ports 38711/38712: health 200 `{version:2.18.11,gitSha:a913228…}`, ready 200; `/api/trading/backtests` GET 200 `[]` for new guest (route recovered), compare invalid 400 validation; catalog 200; web `/changelog` contains `2.18.11`; web proxy health/ready 200; 0 error logs. DB preserved: TradingBacktestRun 3→3, AiAnalystQuery 1→1, SyncRun 222,692, AppSetting 199, catalog 1517, migrations 47; only new guest User 647→648/UserSession 657→658. Stopped; ports closed.

### B. Full-restore functional validation
1. **Fresh restore** into `agent2_restore_validation`: dump `tornscope-20261221-040001.sql.gz` sha `75093cad…` restored via `gzip -dc … | pg-tool psql -h 127.0.0.1 -p 55432 -U tornscope_rehearsal -d agent2_restore_validation -X -v ON_ERROR_STOP=1 --single-transaction`: 23:22:28.851–23:22:35.443Z, **6.593 s, exit 0**, stdout 5,099 B, stderr 0 B. Verified **56 tables, 595,144 rows, 42/42 migrations finished/0 rolled back**, User=640, UserSession=650, SyncRun=232,837, AppSetting=198, catalog=1517 (`snapshots/b1-restore-before-apps.txt`).
2. **2.17.0 api + worker + web** on restored DB ports 38811/38812: uid/gid 1500 `CapEff=0` `NoNewPrivs=1`, loopback only; health 200 `{version:2.17.0,gitSha:f03b238…}`, ready 200. Web `/` 302→`/today`, `/today` with session 200 (10,324 B), `/changelog` 200 contains `2.17.0`, companion response 1,109,620 B (+160 B dynamic header; rootfs bundle matches 1,109,460/`0d36…`). API `/api/me` guest 200, catalog 200, overview/portfolio/dashboard 200, `/api/trading/backtests` 404 expected; web proxy me/catalog/health/ready/today 200. Worker heartbeat advanced (1798154460043→1798154582019), worker ready/maintenance/demo-topup ran. **Caveat:** restored DB retains 2 backup `ApiCredential` rows encrypted with backup production key; using test-only dummy key `aaaa…` (no prod secrets), worker's 36 sync jobs for those 2 users failed `failed to decrypt api key: Unsupported state or unable to authenticate data` (worker 221 log lines: 112 info, 36 warn, 72 error; `logs/b2-worker-log-summary.json`). API/web logs 0 errors. Credential decryption/live Torn sync with matching backup key was not validated. DB before→after (worker/guests effects only, 17 tables changed): User 640→642, UserSession 650→652; SyncRun 232,837→222,699 (-10,138 maintenance); NotificationDelivery 656→628 (-28), NotificationEvent 770→755 (-15); demo-topup added derived rows (BarsSnapshot 56,328→57,448, NetworthSnapshot +93, PersonalStatSnapshot +93, TimelineEvent +220, MoneyEvent +192, DrugEvent +10, ConsumptionEvent +6, CrimeEvent +3, TravelEvent +2, TravelItemEvent +3, RehabEvent +2, CombatEvent +1); ApiCredential 2, AppSetting 198, catalog 1517 preserved. Stopped; ports 38811/38812 closed; rootfs guard logs no new lines; host strict 233.

### C. Final checks
- Canonical `tornscope_rehearsal` at 23:23:49Z vs Agent3 baseline: **59/59 tables match, 595,149 rows match, 47 finished / 0 rolled back / 0 unfinished, 47 checksums, User=640, SyncRun=232,837, TradingBacktestRun=0, AiAnalystQuery=0** (`rollback-tests/canonical-final.txt`).
- Disposable DBs final: `agent2_rollback47` 59 tables / 47 migrations / 586,080 rows / User=648 / TradingBacktestRun=3; `agent2_restore_validation` 56 tables / 42 migrations / 586,712 rows / User=642; `agent2_app` unchanged 59 tables / 47 migrations / 586,074 rows; all 0 connections. Isolated Redis DB0=53 (rollback/restored worker traffic), DB14=15, DB15=44.
- No live app node or guard/launcher processes; all six ports (38611/38612/38711/38712/38811/38812) closed. Nine stopped app PIDs remain as defunct `Z` zombie `/proc` entries because container PID1 does not reap (`final-state-check.txt`); no CPU/ports/open work.
- Strict host netguard log unchanged at **233 lines** (sha `cd1643…`); testdns variant 2,711/launcher 199 untouched; rollback rootfs netguard logs unchanged (api baseline 4 lines sha `13c4b4e9…`, worker/web/migrator absent). Repo HEAD `a913228…` with only 5 pre-existing untracked roadmap docs.
- **Rollback implication:** 2.17.0 migrator deploy is safe/no-op on schema 47 and does not reverse migrations 43–47; 2.17.0 apps run on schema 47, and re-forward to 2.18.11 works with data preserved. Restored worker credential decryption requires matching backup key (test dummy key only failed closed as expected); companion runtime HTTP adds +160 B dynamic header while rootfs bundle hash matches requirement.
