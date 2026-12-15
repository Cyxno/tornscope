# TornScope — Production Stabilization Report

**Mission:** Production stabilization assessment (observation and analysis only — no application changes, deployments, migrations or releases authorized or performed)
**Repository:** `Cyxno/tornscope` · **Host:** `homeserver` (Unraid, SSH alias `Homelab`, 192.168.1.2)
**Live window:** 2026-12-15 12:21:50–12:25:44 CET (11:21:50–11:25:44 UTC); log history analysed back to each container's start (§2)
**Method:** Read-only SSH/Docker inspection, log analysis for the full log-retention window, loopback HTTP health probes, read-only PostgreSQL `SELECT`s, read-only Redis `INFO`/`CONFIG GET`/key census. **No jobs were retried/deleted, nothing was restarted, migrated, pruned or written by this assessment.** One unavoidable application-behaviour side effect: the unauthenticated `GET /api/system/health` probe creates an anonymous session profile by design (2.16.0 `resolveSessionUser`); no real user data was touched.

## Final status

**PASS WITH FINDINGS — PRODUCTION OPERATIONAL**

Production is operational and healthy on every infrastructure check at the close of observation. It is not a clean PASS: an upstream Torn API rejection incident (12:01–12:22 CET) caused sync failures for both credentialed users before self-recovering, and several visibility/hygiene gaps (F-01…F-10) need follow-up. No P0/P1 condition remained open at the end of the live window.

## 1. Executive summary

- Deployed version verified in-container: **2.16.0 @ `9eee32b3e798ada3591775a88c01315d674f214a`** (`GIT_SHA` env, `package.json` version, `/api/health`) — exactly as expected. `main` is at `e10b148` (2.17.0 quality follow-up, merged, **not deployed**); this report assesses the deployed 2.16.0 tree, which differs materially (e.g. AUD-47 catalog sanity, digest-pinned base images, backup script are absent in prod).
- All five TornScope containers healthy, **zero restarts, zero OOM kills** since start; one-shot `migrate` exited 0 after migration 41.
- **Incident observed live, then recovered:** from **11:01Z (12:01 CET)** every authenticated Torn API request from the worker returned **HTTP 403 with a non-JSON body** for both credentialed users until **11:22:11Z (12:22 CET)**. Recovery verified at 11:25Z (profile/bars/events succeeding, records written; one user's events/profile still `failed` pending next attempt at last check 11:25:44Z). An unauthenticated probe from the same host during the incident returned HTTP 200 JSON `{"code":2,"error":"Incorrect key"}`, so host→Torn was reachable throughout. Root cause is **undetermined from available evidence** — the Torn client discards non-JSON error bodies (F-01). 24 final failures, all accounted for in `SyncState`/`SyncRun` + Redis snapshot counter; no data loss (cursors advance only on persisted data).
- API: **0 HTTP 5xx**, 0 error-level logs in 3,145 requests over its log history; `/api/health` ≈1 ms, `/api/ready` ≈2–8 ms, `/api/system/health` ≈18 ms (loopback).
- Worker heartbeat fresh **and** consistent with real activity (1,396 jobs, 1,372 successes in-window; 0 stalled). But DLQ visibility contradicts its own log text (F-02), and category-walk degradation can present as job success (F-03).
- Redis 7.4.12: AOF on (`everysec`; RDB snapshots intentionally disabled), 4.00 MB, 0 evictions/errors/rejections; queue drained.
- PostgreSQL 16.16: 456 MB, **41/41 migrations finished, all 17 migration-41 CHECK constraints present**, 0 deadlocks, 0 ungranted locks, no long-running queries.
- Business data: trading journal + saved deals are **empty in production** (0 rows) — invariants vacuously hold but are unexercised in prod. Market data broadly consistent; one >10× price drop (item 238, pre-AUD-47 tree). 614 user rows; only 2 hold Torn credentials.
- Frontend/Companion serve correctly (302 `/today`; userscript `@version 2.16.0`; public HTTPS 200). No real-browser validation performed (§9/§15).
- Weakest area is backups (F-04): newest is the manual pre-2.16.0 dump (Dec 14 23:45 CET), no checksum file (PGDMP magic valid; SHA-256 in §11), no post-deploy backup, no scheduled TornScope backup found.

## 2. Actual observation period — honesty statement

**A minimum 24-hour continuous observation was NOT performed, and must not be claimed.** No Grafana/Prometheus/Loki/Netdata/Uptime-Kuma container exists on the host (verified by container census); the only monitoring is Docker healthchecks, `docker stats`, and Docker json-file logs. What was actually used:

| Source | Coverage |
|---|---|
| Live snapshots (stats, ready, heartbeat, queue) | 12:21:50, 12:24:48, 12:25:14, 12:25:44 CET, 2026-12-15 (4 snapshots) |
| API/worker/web/redis container logs | Since container start 2026-12-14 23:46–23:48 CET (~12.6 h at assessment start) |
| PostgreSQL container logs | Since container creation 2026-12-09 (current incarnation started Dec 13 13:52 CET) |
| DB state (SyncState/SyncRun, constraints, sizes) | Point-in-time at assessment; SyncRun history covers the incident window |

Within those limits the evidence is strong for container/API/worker-log behaviour, and thin for anything needing >13 h of metrics (e.g. slow memory leaks, weekly patterns). Unavailable coverage is listed in §15.

## 3. Production baseline (verified live, not assumed)

| Service | Container ID (short) | Image ID (short) | Started (UTC) | Restarts | Health |
|---|---|---|---|---|---|
| api | `b7916b77…` (`b7916b773b3425f8ce8306ddbea0f0ce61b70eec431f0a862e4090a99334ea5d`) | `9877e807…` | 2026-12-14T22:46:50Z | 0 | healthy |
| web | `4afec26a…` | `6a002adc…` | 2026-12-14T22:48:53Z | 0 | healthy |
| worker | `b6e48a18…` | `89093593…` | 2026-12-14T22:47:28Z | 0 | healthy |
| redis | `09f0eabc…` | `bb895302…` (`redis:7-alpine`, 7.4.12) | 2026-12-14T22:46:39Z | 0 | healthy |
| postgres | `dcf26c96…` | `1041b4d1…` (`postgres:16-alpine`, 16.16) | 2026-12-13T13:52:32Z | 0 | healthy |
| migrate (one-shot) | `f27e9f68…` | `9877e807…` (api image) | exited 0 at 2026-12-14T22:48:53Z | 0 | — (expected) |

- In-container identity (all three app containers): `GIT_SHA=9eee32b3…`, version **2.16.0**, `NODE_ENV=production`. Ports: api `127.0.0.1:3100→3000`, postgres `127.0.0.1:5432`, web `0.0.0.0:5173`, redis internal only. **Provenance caveat (F-05):** the running api/web/worker images are untagged local builds (compose project label `ts2160-build`, built Dec 14 23:44 CET, no RepoTags/RepoDigests), *not* the `ghcr.io/cyxno/tornscope-*:2.16.0` images also present on the host (built 23:31 CET, different image IDs, same `GIT_SHA`). Bits are verified 2.16.0@9eee32b, but a recreate/redeploy would silently switch to the GHCR images.
- Host: `homeserver`, up 1 d 21 h at first snapshot; load ~0.6–1.4 on 16 cores; 62 GiB RAM total, no swap.
- Resources at snapshots 1→3 (12:21:50→12:25:14 CET): api 89.9→90.3→89.8 MiB, web 50.9→51.3→52.3 MiB, worker 73.3→76.0→76.2 MiB, postgres 572→588→590 MiB, redis ~13.4 MiB. CPU ≈0% (redis ~0.3%). **No memory-growth trend, no OOM, no restarts.**

## 4. API reliability

Evidence: full API log history since start (6,276 lines, 3,145 `request completed`).

- Status codes: **200 ×3,134; 201 ×1; 403 ×2; 5xx ×0.** Error-level lines: **0.** No unhandled exceptions, no DB/Redis connection errors in logs.
- Latency (all requests, health-dominated): min 0.2 ms, p50 0.3 ms, p90 0.3 ms, p95 0.5 ms, p99 38 ms, max 2,199 ms, mean 5.4 ms. Direct probes: `/api/health` 0.95 ms, `/api/ready` 2.1–7.6 ms, `/api/system/health` 17.5 ms (loopback); public HTTPS `/api/health` 155 ms (includes proxy/TLS path).
- Slowest burst: five ~1.3–2.2 s requests clustered at 09:07Z (10:07 CET), all HTTP 200 — consistent with a dashboard page-load fan-out, but **Fastify completion logs carry no path/method**, so per-endpoint attribution (Dashboard, Market Overview/Intelligence, Deal Finder, Portfolio, Journal, Records) is impossible from current logging (F-06). No authenticated endpoint probing was done (would require using/forging a session — out of bounds for a read-only mission).
- The two 403s (≈09:13Z, ~15 s apart, ~4 ms) are the only auth-style rejections in 12.6 h; path unattributable for the same logging reason.
- Readiness never failed in-window (`/api/ready` ok at every probe; healthcheck exit 0 throughout).

**Judgement:** API reliability is good. The gap is observability, not observed errors.

## 5. Worker reliability

Evidence: full worker log history (17,293 lines since 2026-12-14 23:47 CET), Redis heartbeat/queue state, `SyncState`/`SyncRun` DB rows. No jobs were retried or deleted.

- **Heartbeat vs activity: consistent.** `tornscope:worker:heartbeat` fresh at every check (`at` within seconds, `durationMs` 23–760 ms); scheduler tick completes durably; 0 stalled events; tick itself never failed in-window. Heartbeat reflects scheduler liveness + tick completion (AUD-06 design), not Torn success — during F-01 ticks kept passing while Torn rejected, which is why `/api/ready` stayed green; Torn health is (correctly) surfaced separately via `tornApi`/sync states.
- **Throughput (in-window):** 2,792 job-received / 1,396 started / 1,372 `sync success`; 286 notification ticks; category walks 8,247 complete. Job durations: p50 785 ms, p95 41.5 s, max 48.6 s (long walks; Torn limiter spaces requests ≥700 ms so most duration is upstream politeness + latency, not worker CPU).
- **F-01 incident (detail):** 324 log lines containing `http 403`, *all* between 11:01:00Z–11:22:11Z Dec 15 (12:01–12:22 CET), zero before/after. Hourly successes fell from ~110/h (04Z–10Z) to 13 in hour 11Z, then recovered (11:25Z: bars/events/profile success). Affected: both credentialed users (`cmto6576q…`, `cmu3wmxgn…` — internal IDs as logged). `SyncState` for both: profile/bars/events `failed`/`upstream_error`, `errorCount=4`, lastSuccessAt pre-incident (~10:38–10:58Z); at last check (11:25:44Z) user 1 fully recovered, user 2 bars recovered with events/profile awaiting next attempt. 24 jobs reached final failure (Redis snapshot `{"count":24,...}`; `SyncRun` last-24h: 2,646 success / 24 failed — exact agreement).
- **Unauthenticated control probe (same host, during incident):** `GET https://api.torn.com/v2/user/profile` without key → HTTP 200 JSON `code 2 Incorrect key` in 63 ms. Host→Torn path healthy; rejects were specific to authenticated requests. Root cause undetermined (see F-01 hypotheses); the client logs only `torn api returned http 403` (non-JSON branch, `packages/torn-api/src/client.ts`) and discards Torn's body/reason.
- **F-02 DLQ mismatch (confirmed):** final-failure log says jobs are "retained in BullMQ failed set for replay", but `bull:tornscope-sync:failed` does not exist (ZCARD 0). By design (AUD-05/F2 note in `apps/worker/src/index.ts`), handled failures *complete* in BullMQ with `returnvalue {ok:false,…}` and are counted via the manually-invoked handler; the inspected failed profile job hash matches this exactly. Replay therefore happens via Sync Status/UI + `SyncState`, not the failed set, and the 500-cap completed hashes (500 present) are the de-facto retention. Counts are right; the log/runbook claim is wrong.
- **F-03 partial-success masking (confirmed):** during F-01, category walks failed 252× (`money_logs` 204, `drugs` 44, `travel` 4) yet jobs still completed as `sync success` (e.g. drugs at 11:22Z: `records:0`, status `idle`, `lastSuccessAt` advanced). Per-category state tracks this (`SyncCategoryState`: 46 active / 130 failed / 0 access_denied), so the data exists, but top-level job/sync status overstates health. Pre-incident baseline in the same logs was clean (no 403s before 11:01Z).
- Retries: 14 `torn api request retry` events in-window (pre-incident transient noise, handled). Push: 6 `BadWebPushTopic` delivery failures (Apple) — ordinary stale-subscription churn (INFO).
- Worker network: 3.41 GB in / 272 MB out over ~12.6 h — consistent with Torn polling volume, not an anomaly.

## 6. Redis reliability

Redis **7.4.12** (`redis:7-alpine`), up 45,363 s at inspection (≈ container start; **0 unexpected restarts**).

- **Persistence as intended:** compose command `redis-server --save "" --appendonly yes --appendfsync everysec` (verified in host compose file and live `CONFIG GET`: `appendonly=yes`, `appendfsync=everysec`, `save=` empty). AOF dir on host: `appendonlydir/` with base RDB + incr AOF + manifest (8.7 MB total). `aof_last_write_status=ok`, `aof_rewrites=0` this incarnation (never needed), `aof_current_size` 8.5 MB. RDB counters (`rdb_saves=0`, `rdb_changes_since_last_save=66536`) are consistent with snapshots being disabled *by design* — durability rests entirely on AOF/everysec (≤1 s loss window), which matches the mission's "Redis with AOF persistence" expectation.
- Memory: `used_memory_human=4.00M`, `maxmemory=0` (unlimited) with `noeviction`; **`evicted_keys=0`**; fragmentation ratio 4.11 on a tiny dataset (harmless here). Clients: 8 connected (api/worker pools + blocked worker waits), `rejected_connections=0`, `total_error_replies=0`, hits 53,384 / misses 33,552 (job-hash churn expected).
- Queue keys: 526 keys in db0 — 500 completed job hashes (the configured `removeOnComplete count 500` cap, i.e. retention is *full*) + meta/events/id/stalled-check + heartbeat/failed-jobs keys. Wait/active/delayed all 0 at inspection; the queue drains normally between scheduler ticks. No unbounded key growth: job-hash count is capped by design; the only uncapped growth is the AOF itself (8.7 MB and rewriting on restart/compaction policy — BGREWRITE has simply never triggered in 12.6 h at this size).

## 7. PostgreSQL reliability

PostgreSQL **16.16** (`postgres:16-alpine`), database **456 MB**, container healthy, 0 restarts since Dec 13 13:52Z start.

- **Migrations: 41 total, 41 finished, 0 rolled back.** Latest: `20261215120000_db_check_constraints` (migration 41). No unexpected migration state.
- **Migration-41 CHECK constraints: all 17 present** (verified by name against `pg_constraint`): `User_role_valid`, `SyncState_status_valid`, `SyncState_frequencySeconds_positive`, `SyncCategoryState_status_valid`, `SyncRun_status_valid`, `SavedDeal_status_valid`, `SavedDeal_channel_valid`, `SavedDeal_feeBps_range`, `NotificationEvent_status_valid`, `NotificationDelivery_status_valid`, `Goal_status_valid`, `TradingTransaction_type_valid`, `TradingTransaction_source_valid`, `TradingPosition_quantitySource_valid`, `TradingPriceTarget_direction_valid`, `AlertDelivery_status_valid`, `AlertChannelDelivery_status_valid`. Normal writes demonstrably continue (`SyncRun` rows written through the incident; counts in §8), and no constraint-violation errors attributable to CHECKs appear in logs (the dominant PG errors are dedupe unique-violations, below).
- Activity: 44 backends (1 active = the inspection query itself, 38 idle, rest system) — healthy pool idle, no saturation; **0 ungranted locks, 0 deadlocks** (`pg_stat_database.deadlocks=0`), no query active >30 s at inspection. `pg_stat_statements` is **not installed**, so slow-query history is unavailable (F-08) — only in-window log ERRORs can be assessed.
- Log ERROR census since Dec 9: 1,322 ERROR lines, of which **1,283 are expected dedupe unique-violations** (`NotificationEvent`/`AlertDelivery` dedupe keys) — the idempotency guards firing (and being handled) at volume; log-noise/overhead INFO-P3, not corruption. Historical `FATAL: role "postgres" does not exist` lines are Dec 9 container bring-up noise. (One of the Dec-15 11:24Z ERRORs is this assessment's own mistyped read-only probe; disclosed for completeness.)
- Growth: largest tables `SyncRun` 159 MB (232,652 rows; ~2,670/day — append-only job history, F-09), `TimelineEvent` 65 MB, snapshots 6–39 MB each. 76 indexes report `idx_scan=0` (stat window since Dec 13 restart; includes new/small tables — write-overhead hygiene item, F-09).

## 8. Business-data consistency

All checks read-only aggregates; no user-identifying fields beyond internal IDs already present in worker logs were needed or recorded.

**Trading & accounting — unexercised in prod (not a defect):** `TradingPosition` 0 rows, `TradingTransaction` 0 rows (negative-cost-basis / known-basis / future-dated / invalid-correction checks all vacuously 0). The journal's invariants are covered by the test baseline (§13) but have **zero production exercise**; treat prod journal behaviour as unproven until real entries exist. `MoneyEvent` future-dated (`occurredAt > now()+1h`): **0**. `SavedDeal`: 0 rows (no stale/duplicate-deal exposure in prod yet).

**Market data — broadly consistent, one anomaly:** `TornItemCatalog` 1,515 items; 534 priced ≤0 (Torn's "no market price" encoding, stored raw in this tree), 0 NULL, only 1 stale >48 h. `TornItemPriceSnapshot`: 3,787 rows, latest today 00:01Z (957 items observed today), 0 prices ≤0, 0 future-dated. Day-over-day scan (2,790 consecutive pairs): **0 rises >10×; 1 drop >10× — item 238: 34,565 → 2,986 on 2026-12-14 (11.6×)**. This is precisely the class AUD-47 (2.17, not deployed) now withholds from the catalog while preserving the raw snapshot. Catalog-vs-latest-snapshot price mismatches: 17 items — expected timing skew between the continuous catalog sync and the daily snapshot (INFO). Freshness caveat: during F-01 the catalog could not refresh (last successful catalog syncs: Dec 15 00:01Z / Dec 14 13:22Z per user) — a downstream consequence of F-01, recovered with syncs. Liquidity/deal-scoring consistency could not be assessed against live deals (no SavedDeals; Deal Finder is computed read-side and unauthenticated probing was out of bounds) — marked untested in §15.

**Users/sessions:** 614 `User` rows (2 `owner`, 612 `user`), 624 sessions, **2 `ApiCredential` rows, 0 revoked** (`validatedAt` max 2026-09-16 — validation timestamps are evidently write-once, so key age cannot be judged from them). The 612 non-credential users are anonymous first-visit session profiles (by-design behaviour) — worth operators knowing the "user count" is mostly shells. `SyncState` failed rows total 6 (the F-01 resources for 2 users × 3, at incident peak).

**Records/dashboard behaviour:** pagination/bounded-result/partial-disclosure behaviour is UI-surface behaviour requiring an authenticated session to exercise; not probed (read-only bounds). API log evidence shows successful 200 responses for the traffic that did occur; no incorrect-total evidence was observable from available sources. Marked untested (§15), not passed.

## 9. Frontend and Companion reliability

- Web container logs (24 lines total since start): clean startup; a handful of recognisable internet-scanner probes (`/litellm/*`, `/openai-proxy/config.yaml`, `/.well-known/security.txt`, `/robots.txt` → 404; `POST /` → 405 with stack trace in log). No frontend runtime errors, no API-failure storms. Web `GET /` → **302 `/today`** (2.16.0 baseline behaviour, confirmed both loopback and public HTTPS); `/api/health` + `/api/ready` via the web proxy → 200 in ~2–3 ms.
- **Companion:** userscript served at the correct path `/companion/tornscope-companion.user.js` (200, `@version 2.16.0`, `@updateURL`/`@downloadURL` = `https://tornscope.cyxno.eu/companion/tornscope-companion.user.js` — matches the deployed version; a stray `.meta.js` request 404s, cosmetic). Tokens: 2 rows — one revoked (used 2026-12-15 09:14Z), one active with expiry created today 09:15Z, not yet used; both labelled "test". Companion-token API paths produced no 401/403 storm in API logs (only the 2 generic 403s in 12.6 h). **No real-browser/Tampermonkey validation was performed** — only HTTP serving, version metadata, and log evidence. Pairing/auth behaviour beyond that is untested here (§15).

## 10. Resource and performance analysis

See §3 for the snapshot table. Analysis:

- **No leaks/trends:** all five memory figures flat across the live window (postgres +18 MiB over 3.5 min is normal cache/buffer behaviour on a 62 GiB host). No OOM events (`OOMKilled=false` on every container; no host OOM lines). Restart counts 0 everywhere (postgres/redis long-lived incarnations; app tier recreated only for the Dec 14 deploy).
- Disk: `/mnt/cache` 39% used (287 G free); TornScope appdata 951 MB; Docker images 28.7 GB total host-wide (2.28 GB reclaimable), build cache 11.8 GB (10.7 GB reclaimable) — host hygiene note only, **nothing pruned** (out of bounds). DB 456 MB growing mainly via `SyncRun` (~2,670 rows/day ≈ ~2 MB/day at current mix) — years of headroom at this rate, but no retention policy exists (F-09).
- CPU: ≈0% for all TornScope containers in snapshots; host load 0.6–1.4/16 cores. The worker's cost centre is upstream Torn latency + the 700 ms politeness spacing, not local compute.
- Temporary vs persistent: the only performance-relevant excursion in-window was F-01 (upstream rejects, self-recovered) and the 09:07Z ~2 s API burst (single page load, all 200). Neither shows in resource snapshots as degradation. Comparison with 2.16.0 remediation benchmarks is in §13.

## 11. Security and operational checks (read-only review)

- **Exposure:** API bound to **127.0.0.1 only**, PostgreSQL **127.0.0.1 only**, Redis container-network only — good. Web published on `0.0.0.0:5173` and reached via the public vhost `tornscope.cyxno.eu` (HTTPS 200, certificate verifies cleanly: `ssl_verify_result=0`, `/` → 302 `/today`, public `/api/health` serving version/SHA only). Scanner probes reaching the web tier (§9) indicate the vhost/port is internet-visible path — expected for this deployment, but worth confirming the 5173 publish is intentional vs proxy-only (F-10).
- **Auth surface:** 2× HTTP 403 and 0× 401/5xx in 3,145 API requests (12.6 h). No brute-force pattern visible. `/api/system/health` requires a session for queue/topology detail (anonymous callers get masked queue zeros — verified in code `systemHealthQueueVisible` and by probe: anonymous freshness showed `unavailable` because the probe-minted anonymous profile has no syncs, **not** a prod outage — a probe artefact, disclosed).
- **Secrets:** none printed or recorded by this assessment. Env *names* inventoried only; credential rows counted, never read (`encryptedKey`/`iv`/`authTag`/`keyPreview` untouched; Companion `tokenHash` untouched). Image-baked `GIT_SHA` is non-secret by design.
- **Backups (F-04, the weakest area):** `/mnt/cache/appdata/tornscope/backups/` holds manual pre-deploy dumps (`tornscope-pre-<ver>-<ts>.dump`, mode 600) plus per-deploy directories. Newest: `pre-2.16.0-20261214-234520/` (Dec 14 23:45 CET = pre-deploy for the current release) containing `db-pre-2.16.0.dump` (23,766,298 bytes, `PGDMP` magic verified, SHA-256 `df2135e603550adcd4be9036fa0aca1c93effe9d5714aebbdbc7b4c2619e8bb3` recorded by this assessment) + pre-deploy env/compose copies + health/images/migrations notes. Gaps: **no post-2.16.0 backup yet** (data written since Dec 14 23:45 CET is uncovered by this set), **no checksum file** in the backup dir, and **no scheduled TornScope backup** was found (root crontab carries no tornscope entry; no matching systemd timer). A `Kopia` container runs on the host (up since Jul 24) but its policy/scope was not inspected — whether it covers `/mnt/cache/appdata/tornscope/` is **unverified**, so it cannot be credited as covering this gap. The 2.17 AUD-55 `scripts/backup-prod.sh` (dry-run, SHA256SUMS, retention) exists only on `main`, not deployed. No restore was attempted (out of bounds).

## 12. Findings by severity

Severity scale: P0 active data loss/corruption/critical security · P1 serious reliability/correctness · P2 material degradation or recurring operational issue · P3 minor/hygiene · INFO no action. **No P0 or P1 findings.** (F-01 was P1-*shaped* while active; it self-recovered within the window with no data loss and is classified P2 as an observed, closed incident — if it recurs longer or without recovery, reclassify.)

| ID | Sev | Finding | Status |
|---|---|---|---|
| F-01 | P2 | Torn authenticated 403 incident 12:01–12:22 CET Dec 15, both users, self-recovered; root cause undeterminable (error body discarded) | Confirmed incident, recovered; cause hypothesis |
| F-02 | P2 | Failed jobs logged as "retained in BullMQ failed set" but handled failures complete in BullMQ (failed set empty); replay path misdocumented | Confirmed defect (visibility) |
| F-03 | P2 | Category-walk failures masked as job `sync success` (records=0 yet idle/success) | Confirmed defect (status honesty) |
| F-04 | P2 | Backups manual/pre-deploy only; no post-2.16.0 backup, no checksums, no schedule found; Kopia coverage unverified | Confirmed gap |
| F-05 | P3 | Running images are untagged local builds, not the GHCR 2.16.0 images present on host (same SHA; redeploy would switch bits silently) | Confirmed drift |
| F-06 | P3 | API logs lack path/method → per-endpoint latency/auth attribution impossible | Confirmed observability gap |
| F-07 | P3 | No metrics/log aggregation (no Grafana/Loki/Prometheus); 24 h observation impossible; PG dedupe ERROR noise ×1,283 | Confirmed gap |
| F-08 | P3 | `pg_stat_statements` not installed → no slow-query history | Confirmed gap |
| F-09 | P3 | `SyncRun` unbounded growth (232,652 rows, 159 MB, ~2,670/day); 76 zero-scan indexes | Confirmed hygiene |
| F-10 | P3 | Web port 5173 published on all interfaces; internet scanner probes reach the tier; `.meta.js` 404 | Confirmed observation |
| F-11 | INFO | Item 238 >10× price drop (pre-AUD-47 tree); 17 catalog/snapshot timing mismatches; 534 zero-priced catalog items (Torn convention) | Observed, explained |
| F-12 | INFO | Positives: 17/17 CHECKs, 41/41 migrations, 0 deadlocks/locks/5xx/restarts/OOM; AOF as intended; HTTPS valid; quiet auth surface; push `BadWebPushTopic` churn ×6 | Verified |

Per-finding evidence, impact, likely root cause, remediation and investigation flags are recorded machine-readably in `PRODUCTION-STABILIZATION-FINDINGS.json` (same IDs). Speculative elements are labelled hypotheses there and above (notably F-01 root cause); everything else listed is directly evidenced.

## 13. Comparison with the 2.17.0 quality baseline

Baseline (`docs/audits/2.17.0-quality-baseline.md` @ main `e10b148`, verified via GitHub during this assessment; identical figures to the mission brief): hermetic 2,471 passed/459 skipped; PG16+Redis **2,930/2,930**; coverage **76.53%** lines (floors enforced); lint **0/0**; prod audit clean; companion harness **98/98**; CI docker green on `e10b148`.

- **Code vs deployed delta (the important part):** production runs `9eee32b`, which *predates* PR #31/#32/#33. Known prod-vs-main gaps relevant here: lint 47 warnings (prod tree) vs 0 (main); AUD-47 catalog write-sanity absent in prod (F-11 is its live footprint); AUD-55 backup script absent (F-04); digest-pinned/pruned runtime images absent (F-05's local-build drift is a deployment-side symptom); AUD-16 freshness strictness, AUD-21 bounded concurrency, AUD-37 notifications cycle-break, AUD-49 decimal percents — all untested by prod because they are undeployed. **No regression is claimed against the baseline; the baseline simply is not what's running.**
- **Performance landmarks:** baseline landmarks (roster 820→44 ms; ingest 577→23 ms; dense walk 70.1 s→5.5 s; deal scan ~0.25–0.8 s on 1,500-item fixture) are suite measurements on the remediation tree, not prod telemetry, and were **not re-run** (expensive suites unnecessary per mission, and they would test main-tree code, not prod). Prod spot measurements are consistent with a healthy system of this size (health ~1 ms, ready ~2–8 ms, worker p50 job 785 ms dominated by the 700 ms Torn spacing). Prod-equivalent landmark verification (e.g. timed roster sync) would need a write-affecting sync trigger — out of bounds.
- **Incidents vs suites:** nothing observed in prod contradicts the suite results; F-01/F-02/F-03 are production-environment behaviours (upstream rejects, BullMQ-state semantics, status roll-up) that hermetic/DB suites structurally cannot see. That is an argument for prod-facing smoke/observability tests (roadmap F), not evidence the baseline suites are wrong.

## 14. Prioritized improvement roadmap (recommendations only — nothing implemented)

### A. Reliability
| # | Improvement | Pri | Benefit | Risk | Cx | Deps | Tests | Migration | Downtime |
|---|---|---|---|---|---|---|---|---|---|
| R-A1 | Log Torn non-JSON error body (bounded prefix + content-type + status) and map auth 403s to a distinct `access_denied`-style kind with cooldown instead of blind per-resource retries (F-01) | P2→P1-if-recurs | Next incident diagnosable from logs alone | Low (logging) | S | None | Unit: fake 403 HTML/JSON responses assert kind+log fields | No | No (deploy only) |
| R-A2 | Fix DLQ semantics/text: either retain handled final failures in a real failed set (throw after recording) or correct log/runbook to the completed-set + SyncState replay path (F-02) | P2 | Operator replay works as documented | Low–Med (retry behaviour change if throwing) | S | R-A1 kind distinction | Integration: forced permanent failure → visible in chosen set | No | No |
| R-A3 | Roll category outcomes into job status: any failed category ⇒ job degraded/failed with partial-count disclosure (F-03) | P2 | Freshness signals stop overstating health | Low | M | None | Suite: mixed-category walk fixtures | No | No |
| R-A4 | Post-deploy + scheduled backups with SHA256SUMS (adopt AUD-55 script from main on next deploy), verify Kopia scope or explicitly exclude TornScope from reliance on it (F-04) | P2 | Recovery point ≤24 h, integrity-checked | Low | S | Next deploy carries script | Script mock tests (exist on main) + restore rehearsal on scratch DB | No | No |

### B. Performance
| # | Improvement | Pri | Benefit | Risk | Cx | Deps | Tests | Migration | Downtime |
|---|---|---|---|---|---|---|---|---|---|
| R-B1 | Add route/method to API completion logs (or structured request logs) (F-06) | P3 | Per-endpoint latency/error budgets become measurable | Low | S | None | Log-shape unit test | No | No |
| R-B2 | `SyncRun` retention (e.g. 90-day prune job) + review 76 zero-scan indexes after a full stat window (F-09) | P3 | Bounds DB growth (~159 MB and climbing) | Low (prune); Med (index drops — evidence first) | S | None | Prune dry-run count tests | **Yes** (policy/index changes) | No (online) |
| R-B3 | Install `pg_stat_statements` (shared_preload) at next PG maintenance window (F-08) | P3 | Slow-query history for tuning | Low | S | PG restart window | Extension presence check | No (config only) | Brief PG restart |

### C. Data quality
| # | Improvement | Pri | Benefit | Risk | Cx | Deps | Tests | Migration | Downtime |
|---|---|---|---|---|---|---|---|---|---|
| R-C1 | Deploy main (AUD-47 catalog sanity) at next release; add recency bound on corroboration per 2.17 follow-up notes (F-11) | P3 | Glitch prices stop overwriting catalog | Low (already suite-proven on main) | S | Release process | Existing AUD-47 suites + item-238-style fixture | No | Deploy window only |
| R-C2 | Prod smoke invariants job: nightly read-only anomaly scan (future-dated rows, >10× moves, stale catalog) publishing counts to system-health (supports F-01/F-11 detection) | P3 | Data-quality regressions surface without an audit mission | Low | M | R-B1 logging | Fixture DB with planted anomalies | No | No |

### D. User experience
| # | Improvement | Pri | Benefit | Risk | Cx | Deps | Tests | Migration | Downtime |
|---|---|---|---|---|---|---|---|---|---|
| R-D1 | Sync Status surfaces final-failure snapshot + per-category failures prominently (data already stored) (F-02/F-03) | P3 | Users/operators see degraded syncs without log-diving | Low | S | R-A3 | Component tests | No | No |
| R-D2 | Add `robots.txt` (or explicit disallow) + `security.txt`; decide 5173 publish intent (proxy-only vs public) (F-10) | P3 | Cuts scanner noise; clarifies exposure | Low | S | None | Serving tests | No | No |

### E. Security
| # | Improvement | Pri | Benefit | Risk | Cx | Deps | Tests | Migration | Downtime |
|---|---|---|---|---|---|---|---|---|---|
| R-E1 | Adopt main's digest-pinned base images + deploy from GHCR digests only; delete/retag local-build drift so running≡registry (F-05) | P3 | Reproducible, auditable deploys | Low | S | Release process | CI docker boot (exists on main) | No | Deploy window only |
| R-E2 | Alert on auth-failure spikes (API 403/401 rate) — threshold on existing logs once R-B1 lands | P3 | Detection for credential-stuffing/key abuse | Low | S | R-B1 | Log-rule fixture tests | No | No |

### F. Maintainability / observability
| # | Improvement | Pri | Benefit | Risk | Cx | Deps | Tests | Migration | Downtime |
|---|---|---|---|---|---|---|---|---|---|
| R-F1 | Minimal metrics stack decision: either lightweight host metrics (e.g. cadvisor+Prometheus retention ≥30 d) or documented Unraid-native retention — enabling true 24 h+ observation (F-07) | P3 | Next assessment can do real 24 h+ analysis; leak trends visible | Low | M | Ops decision | Dashboard/query smoke | No | No |
| R-F2 | Reduce dedupe ERROR log noise (expected-guard failures at debug level) (F-07) | P3 | Real PG errors become findable | Low | S | None | Log-level unit tests | No | No |
| R-F3 | Prod-environment smoke suite (in CI/staging-shaped env): forced Torn 403 HTML, mixed-category walk, DLQ visibility assertions — the F-01/F-02/F-03 classes suites cannot see today | P3 | Prevents recurrence-blindness | Low | M | R-A1/R-A2 | The suite itself | No | No |

## 15. Unavailable or untested checks

Honestly unavailable in this mission (not passed, not failed — **untested**):

1. **24-hour continuous monitoring** — not performed; no metrics stack exists (§2). Everything >13 h is inference from cumulative counters/logs.
2. **Authenticated per-endpoint latency/error rates** (Dashboard, Market Overview/Intelligence, Deal Finder, Portfolio, Journal, Records) — needs a session; API logs lack paths (F-06). Only health/ready/system-health timings were measured directly.
3. **Pagination/bounded-result/partial-disclosure behaviour** of Records/Dashboard/Deal Finder UI surfaces — needs authenticated browser/API sessions.
4. **Real-browser frontend + Tampermonkey/Companion end-to-end validation** — only HTTP serving/version/log evidence collected (§9). Harness evidence (98/98) is from the baseline on main-tree code, not prod.
5. **Trading journal invariants under real data** — prod tables empty; accounting correctness in prod is unproven (suite-proven only).
6. **Slow-query history** — `pg_stat_statements` absent (F-08); only point-in-time activity + log ERROR census available.
7. **Backup restore** — not attempted (out of bounds); dump format/magic and size verified only. Kopia scope unverified.
8. **Torn-side root cause of F-01** — undeterminable without Torn's error body (client discards it) or key-state inspection (secrets; out of bounds). Owner action if it recurs: check key validity/scopes in Torn settings, correlate exact timestamps with Torn status channels.
9. **Host-level network path beyond the vhost probe** (e.g. external reachability of :5173, hairpin behaviour) — not tested from off-LAN.
10. **Long-window resource trends** (memory leaks, AOF growth rate, DB growth beyond SyncRun arithmetic) — 12.6 h of logs + 4 snapshots cannot establish these.

---

*Deliverables: this report (`docs/operations/PRODUCTION-STABILIZATION-REPORT.md`), machine-readable findings (`docs/operations/PRODUCTION-STABILIZATION-FINDINGS.json`, IDs F-01…F-12 + roadmap R-A1…R-F3), copies in `/home/node/` and on the host at `/mnt/cache/appdata/tornscope/`. Production was left completely unchanged by this assessment (verified: identical container IDs/images/start times/restart counts and `/api/ready` ok in the closing snapshot; the only host writes are those two deliverable copies).*




