# Agent 3 — Database Migration & Integrity Report (TornScope 2.18.11)

**STATUS: LIVE_DONE** — live rehearsal completed on the isolated PG 16.16 environment.
**Canonical isolated DB `tornscope_rehearsal`: CLEAN at 47/47**, zero synthetic rows,
zero rolled-back/unfinished migration rows, ready for Agent 2 / LEAD app validation.
Production was never contacted or modified in this follow-up. Static report:
`report-static.md`.

## 1. Environment & code state

| Item | Verified value |
|---|---|
| Isolated server | `127.0.0.1:55432`, PostgreSQL **16.16** (`server_version_num=160016`), UTC |
| Role / DB | `tornscope_rehearsal` / `tornscope_rehearsal` |
| Isolated env manifest | `/tmp/opencode/prep-2.18.11/isolated/env.json` (`ENV_READY`) |
| Repo state | branch `prep/2.18.11-rehearsal` @ `adc52236f596374ae50153952698f9340bfcc898` (migrations 43–47 byte-identical to `03ae3d7`); no repo changes made |
| Migration files | 42 baseline + migrations 43–47; baseline 42/42 checksums match; no mismatches after any run |
| Pre-state (all 4 fresh copies) | 42/42 applied, 0 rolled back/unfinished, 55 app / 56 public base tables, 595,144 rows, no target tables/columns/FKs |

Connection URLs and passwords were read from root-only isolated secret files by shell
variables only; they were never printed, logged, or written into evidence.

## 2. Canonical exact path (42 → 47) — `tornscope_rehearsal`

Applied one-by-one with genuine `prisma migrate deploy` (temp schema dirs containing
baseline + migrations through step N), each invocation wrapped with lock sampling and
`_prisma_migrations` timing capture. Second `prisma migrate deploy` reported
`No pending migrations to apply.` (idempotent). Evidence:
`results/main/migrate-main.json`, `results/main/locks-main-step*.jsonl`,
`results/main/idempotence-main.json`.

| # | Migration | Deploy wall ms | DB `_prisma_migrations` ms | Started → finished (UTC) | Lock samples / observed relevant locks |
|---:|---|---:|---:|---|---|
| 43 | `trading_intelligence_circulation` | 1519.2 | 5.0 | `22:35:16.117684` → `.122669` | 38 samples; none hit the 5 ms window |
| 44 | `market_sale_observations` | 1419.8 | 15.1 | `22:35:17.569315` → `.584412` | 37 samples; none hit the 15 ms window |
| 45 | `trading_backtest_runs` | 1253.5 | 11.7 | `22:35:18.892546` → `.904242` | 31 samples; none hit the 12 ms window |
| 46 | `ai_analyst_audit` | 1364.8 | 12.7 | `22:35:20.293920` → `.306593` | 35 samples; none hit the 13 ms window |
| 47 | `trading_intelligence_user_cascades` | 1200.7 | 5.8 | `22:35:21.554768` → `.560536` | 31 samples; observed `TradingBacktestRun`: AccessShareLock + ShareRowExclusiveLock (granted); `User`: AccessShareLock + RowShareLock + ShareRowExclusiveLock (granted); 0 ungranted/blocked |

Wall time includes ~1.2 s pnpm/Prisma CLI startup; actual DB transaction time is the
`_prisma_migrations` interval. Main-path sampler was the initial per-query (~35 ms)
implementation; 43–46 transactions (5–15 ms) were shorter than its interval so no
relevant lock rows were captured there — raw samples are retained and no lock claims are
inferred. The replay copy (below, 10 ms sampler) captured 43/44/47 locks.

**Post-checks on canonical (all PASS):**

- 47/47 applied, 0 rolled back, 0 unfinished, 0 duplicate names, 0 checksum mismatches
  (`verify-pre.json`, `verify-main.json`, `verify-final.json`, all `ok: true`).
- **58 app / 59 public base tables**; new tables `TornItemSaleObservation`,
  `TradingBacktestRun`, `AiAnalystQuery` exist and are **empty (0 rows)**.
- **2 nullable `bigint` `circulation` columns** (`TornItemCatalog`,
  `TornItemPriceSnapshot`), no default; all existing rows NULL.
- **7 secondary indexes** (3/2/2; `TornItemSaleObservation` 1 unique + 2 non-unique,
  `TradingBacktestRun` 2, `AiAnalystQuery` 2), no invalid indexes.
- **2 validated FKs** `TradingBacktestRun_userId_fkey`, `AiAnalystQuery_userId_fkey`,
  both `ON DELETE CASCADE ON UPDATE CASCADE` (`confdeltype=c`, `confupdtype=c`).
- 17 CHECK constraints all present/validated; partial unique index
  `TornAccount_tornId_real_key` intact; zero orphans (0/0).
- Row-count diff pre→post: only `_prisma_migrations` 42→47 (+5); total 595,144→595,149;
  no existing table changed, no removed tables (`diff-main.json`).
- Cleanliness (`canonical-cleanliness.json`): `User`=640, synthetic `agent3-*` users=0,
  backtest rows=0, AI audit rows=0, sale observations=0, `_prisma_migrations` rows=47.

**Cascade semantics test** (`cascade/cascade-test.json`, rolled-back transaction):
PASS — deleting one audit row leaves user/other table intact; deleting user A cascades
to both audit tables; user B and rows retained; direct orphan inserts rejected by FK;
`UPDATE "User" SET id` propagates via ON UPDATE CASCADE; 0 residual rows after rollback.

## 3. Extra replay copy — `agent3_replay` (lock evidence at 10 ms)

Fresh restore from same existing backup, exact 43→47 one-by-one with upgraded persistent
`\watch 0.01` sampler. All 5 applied; idempotent; diff identical (55→58 tables, +5
migration rows, 0 changed data); verify PASS. Per-migration:

| # | Deploy wall ms | DB ms | Key observed locks (all granted) |
|---:|---:|---:|---|
| 43 | 1244.6 | 24.4 | `TornItemCatalog` AccessExclusiveLock; `TornItemPriceSnapshot` AccessExclusiveLock |
| 44 | 1253.8 | 21.5 | `TornItemSaleObservation` AccessExclusiveLock + ShareLock |
| 45 | 1217.3 | 7.4 | no sample hit 7 ms transaction |
| 46 | 1208.1 | 13.7 | no sample hit 14 ms transaction |
| 47 | 1240.6 | 17.7 | `TradingBacktestRun` ShareRowExclusiveLock; `User` ShareRowExclusiveLock; 0 ungranted/blocked |

Evidence: `results/replay/migrate-replay.json`, `locks-replay-step*.jsonl`. (Replay copy
is left at 47/47; not the canonical DB.)

## 4. Scenario results summary

| Scenario | Database (isolated) | Outcome | Key measured evidence |
|---|---|---|---|
| Exact 42→47 | `tornscope_rehearsal` | **PASS** | 47/47; 58/59 tables; 0 data drift; canonical clean |
| Replay lock capture | `agent3_replay` | **PASS** | 43/44/47 lock modes captured; 47/47 |
| Stress 47 on filled tables | `agent3_stress` | **PASS** | 400k synthetic rows; 47 DB **87.0 ms** / wall 1414.5 ms; writers 0 errors; locks blocked writes; verify PASS |
| Negative orphan | `agent3_negative` | **PASS (expected fail)** | P3018 / SQLSTATE **23503**; orphans retained; 0 FKs; recovered to 47/47 |
| Lock timeout | `agent3_locktest` | **PASS (expected fail)** | P3018 / SQLSTATE **55P03**; 500 ms wait on `User`; rolled back; reset; recovered to 47/47 |
| Cascade/FK semantics | canonical | **PASS** | `AGENT3_CASCADE_TEST_OK`, rolled back, 0 residue |
| App-query perf | canonical + stress | **PASS** | Index plans for all new query shapes; stress q5–q8 ≤12.3 ms |

### 4.1 Stress — `agent3_stress` (separate copy, at 46 then 47)

- Synthetic data: dedicated `agent3-stress-user`, **200,000** `TradingBacktestRun` +
  **200,000** `AiAnalystQuery` rows seeded in 4,536.7 ms (total 995,149 rows).
- Migration 47: deploy wall **1,414.5 ms**, DB `_prisma_migrations` **87.0 ms**
  (`22:37:40.387757` → `.474764`), `applied_steps_count=1`. Verify PASS; row counts
  after = 200,000 each, no changes outside `_prisma_migrations` (+1); orphans 0.
- Lock observations (143 samples, 10 ms): migration held granted
  `ShareRowExclusiveLock` on `TradingBacktestRun`, `AiAnalystQuery`, `User`; also
  `AccessShareLock` on audit tables/User. **7 ungranted/blocked samples**: migration's
  `User` ShareRowExclusiveLock waited briefly behind a concurrent user writer (1 sample),
  then writers' `User` RowExclusiveLock (4 samples) and `AiAnalystQuery`
  RowExclusiveLock (2 samples) waited behind the migration. Readers saw no lock waits.
- Concurrent writers (all completed, 0 errors): user insert/update/delete txns 55 ops,
  median 34.56 ms / p95 56.86 / max **111.25 ms**; audit insert/delete txns 97 ops,
  median 18.09 / p95 26.26 / max **90.45 ms**; reader `count(*) User` 92 ops, max
  21.02 ms. Per-op psql client startup (~20–35 ms) is included; numbers above baseline
  are the blocking effect.
- Evidence: `results/stress/stress-summary.json`, `locks-stress-47-step47.jsonl`,
  `snapshot-stress-{pre,seeded,post}.json`, `verify-stress.json`,
  `results/stress/perf/perf-queries.txt`.

### 4.2 Negative orphan — `agent3_negative` (separate copy, at 46)

- Seeded one orphan per audit table (`userId=agent3-orphan-missing-user`).
- Migration 47 failed as expected: deploy wall 1,374.6 ms, Prisma **P3018**, DB error
  **23503**: `insert or update on table "TradingBacktestRun" violates foreign key
  constraint "TradingBacktestRun_userId_fkey"`. `started_at=22:38:56...`, no
  finished_at; failed row recorded in `_prisma_migrations` (+1 row).
- Post-fail assertions: 46 applied, **0 target FKs**, both orphan rows **retained**
  (1/1), no data table row-count changes; sampler observed granted ShareRowExclusiveLock
  on `TradingBacktestRun`/`User`.
- Recovery: cleaned only synthetic orphan ids, `prisma migrate resolve --rolled-back
  20261229120000_trading_intelligence_user_cascades` succeeded (failed row marked
  rolled_back), retry 47 succeeded (wall 1,447.5 ms, DB 13.7 ms). Final: 47 applied, 2
  cascade FKs validated, verify PASS (1 rolled_back history row retained in this
  disposable copy only).
- Evidence: `results/negative-orphans/negative-summary.json`,
  `migrate-negative-47-attempt.json`, `locks-negative-47-attempt-step47.jsonl`,
  `migrate-negative-recovered.json`, `snapshot-negative-*`.

### 4.3 Lock timeout — `agent3_locktest` (separate copy, at 46)

- Blocker backend (`pid 1433440`) held `LOCK TABLE "User" IN SHARE MODE`; disposable DB
  set to `lock_timeout=500ms`.
- Migration 47 failed as expected: deploy wall 3,834.1 ms (includes startup), Prisma
  **P3018**, DB error **55P03** `canceling statement due to lock timeout`. Sampler (385
  samples): `User` ShareLock granted (blocker, 385 samples); `TradingBacktestRun`
  ShareRowExclusiveLock granted (50 samples); migration `User` ShareRowExclusiveLock
  ungranted + activity wait_event_type=Lock for exactly **50 samples ≈ 500 ms**.
- Post-fail: 46 applied, **0 target FKs**, 3 new tables still present, DB
  `lock_timeout` reset to 0, failed `_prisma_migrations` row only. Recovery: resolve
  rolled-back + retry succeeded (wall 2,111.8 ms, DB 14.3 ms) → 47 applied, 2 cascade
  FKs, verify PASS.
- Evidence: `results/lock-timeout/locktimeout-summary.json`,
  `locks-locktimeout-47-attempt-step47.jsonl`, `migrate-locktimeout-47-attempt.json`,
  `migrate-locktimeout-recovered.json`, `snapshot-locktimeout-*`.

### 4.4 Performance checks (`EXPLAIN (ANALYZE, BUFFERS, TIMING)`)

- Canonical (empty new tables): all query shapes use indexes (catalog PK,
  sale-observation `(itemId, observedDay)` / `observedDay`, backtest `(userId, createdAt)`,
  AI `(userId, status)`/`(userId, createdAt)`), executions ≤0.1 ms; plans only, not
  performance claims (`results/main/perf/perf-queries.txt`).
- Stress copy (200k rows/table): listBacktests by user with `createdAt desc LIMIT 25`
  **0.088 ms** (Index Scan Backward + Incremental Sort), by user+strategy **0.042 ms**;
  AI audit user+status LIMIT 50 **0.060 ms** (Index Scan Backward using
  `AiAnalystQuery_userId_createdAt_idx`); AI audit count by user **12.255 ms** (Index
  Only Scan `AiAnalystQuery_userId_status_idx`, 200k rows); catalog/sale queries index
  plans ≤0.07 ms. Table sizes/stats captured; stress synthetic rows left in
  `agent3_stress` only.

## 5. Deviations / harness fixes (no product/repo changes)

1. First cascade/perf invocation exposed reserved SQL word `window` unquoted in kit SQL;
   fixed kit files (`sql/60`, `80`, `82`, `90`) and reran cascade/perf successfully.
   Migration files and repo untouched.
2. After canonical run, kit sampler was upgraded from per-query psql (~35 ms) to a
   persistent `psql \watch 0.01` (~10 ms) sampler and summary matching was fixed to strip
   `regclass` quotes around mixed-case identifiers; existing raw JSONL was reprocessed
   with the corrected summarizer (`results/main`, `results/replay`, `results/stress`).
3. Snapshot orphan presence check compared boolean text to `t` instead of `true`;
   fixed to accept both and refreshed post snapshots so `orphans` is 0/0 in JSON.
4. Negative-scenario harness initially counted the Prisma failed-migration bookkeeping
   row as a data change and had a result-key typo; fixed to exclude `_prisma_migrations`
   from data-change assertion and record it separately. Negative copy was restored fresh
   and rerun cleanly (`results/negative-orphans`); earlier harness attempts preserved in
   `results/negative-orphans-run1-harness-error` and `run2-harness-rowdelta`.
5. Lock samples are reported only as actually captured; 43/45/46 on the fast canonical
   run were shorter than sampler resolution (no claims inferred). Slow/filled/failure
   scenarios captured direct lock evidence.

## 6. Evidence index

- Canonical: `results/main/` (`preflight/preflight.txt`, `snapshot-main-{pre,post}.json`,
  `diff-main.json`, `migrate-main.json`, `locks-main-step*.jsonl`, `idempotence-main.json`,
  `verify-{pre,main,final}.json`, `cascade/`, `perf/`, `canonical-cleanliness.json`)
- Replay: `results/replay/`
- Stress: `results/stress/` (+ `results/stress/perf/`)
- Negative: `results/negative-orphans/` (earlier harness runs kept separately)
- Lock timeout: `results/lock-timeout/`
- Pre-migration verifies of fresh copies: `results/agent3_*-verify-pre.json`
- Restore logs for disposable copies: `results/restore-copies/`
- Static evidence: `evidence/static-manifest.json`, `prisma-validate.txt`,
  `migration-safety-test.txt`, `report-static.md`, `runbook.md`

**STATUS: LIVE_DONE** — canonical `tornscope_rehearsal` is at **47/47**, 58 app / 59
public tables, 2 nullable bigint circulation columns, 3 empty new tables, 7 secondary
indexes, 2 validated cascade FKs, CHECKs + partial unique index intact, 0 orphans,
0 synthetic rows, 0 rolled-back/unfinished migration rows.
