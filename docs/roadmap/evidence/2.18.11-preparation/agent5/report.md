# Agent 5 — Independent Security & Rollback Review (TornScope 2.18.11 rehearsal)

**Final verdict: `APPROVED`** (initial verdict 2026-12-24T23:40Z: `APPROVED WITH CONDITIONS`; all conditions verified closed in §8 re-review 2026-12-24T23:46Z)
**Initial review window:** 2026-12-24T23:31:52Z – 2026-12-24T23:40Z (sandbox host clock CET = UTC+1)
**Re-review window:** 2026-12-24T23:41Z – 2026-12-24T23:46Z
**Reviewed commit:** `a91322816c70d83d0ed8b2f32841dbedc436e1e0` (branch `prep/2.18.11-rehearsal`, nothing pushed/tagged/merged)
**Reviewed draft:** `docs/roadmap/2.18.11-PRODUCTION-PREPARATION-AND-REHEARSAL.md` (same bytes as `/tmp/opencode/prep-2.18.11/evidence/report-draft.md`)
**Own evidence root:** `/tmp/opencode/prep-2.18.11/agent5/` (secret-free selection in `agent5/evidence/`; raw env files stay in `agent5/envfiles/` root-only 0600 and must NOT be bundled)

## 0. Bottom line

All material technical claims of the rehearsal were independently reproduced from primary evidence and my own
execution: backup checksum/gzip, fresh restore into a new `agent5_repro` DB (56 tables / 595,144 rows / 42
migrations / 42 checksums), real `prisma migrate deploy` 42→47 under strict `run-candidate`, schema/index/FK/
CHECK/orphan/row-delta assertions, rolled-back cascade semantics (delete/update/orphan), v2 app probes, 2.17.0
migrator no-op on schema 47, 2.17.0 rollback stack behaviour (health/ready/changelog/catalog/404) and forward data
preservation, launcher/guard/manifest/archive hashes, test-workspace diff, and read-only production/Watchtower
state. No production mutation, no production `.env` read, no secrets printed, no canonical DB changes. The draft is
technically accurate and does not overclaim product readiness or deployment authorization. The initial verdict at
2026-12-24T23:40Z was **APPROVED WITH CONDITIONS** because the evidence bundle was missing its claimed `SHA256SUMS`
file and a few documentation/disclosure corrections were required before finalizing (H1, M1–M3; no technical re-run
of the rehearsal required). Fresh re-review at 2026-12-24T23:45–23:46Z confirmed every correction and closed those
conditions; the final verdict is **APPROVED** (see §8).

## 1. Independent reproduction results

| # | Check | My command / method | Measured result | Evidence (Agent5 unless noted) | Matches draft? |
|---|---|---|---|---|---|
| A1 | Backup copy integrity | `sha256sum -c SHA256SUMS`, `gzip -t`, `sha256sum` | dump 24,657,633 B, sha256 `75093cad4d746a94f7df86732ca6fed83aafc587b480a2be06725b6caecf022b`, `OK`/`GZIP_OK`; other 4 files listed | `backup-copy-check.txt` | YES (§4, row 4) |
| A2 | Fresh restore into **new** DB `agent5_repro` | `gzip -dc dump \| psql-rehearsal -X -v ON_ERROR_STOP=1 --single-transaction -d agent5_repro` | exit 0, **7.00 s** wall, stdout 436 lines / 5,099 B, stderr 0 B | `logs/restore.stdout.log`, `restore.stderr.log` | YES (Agent2 6.362 s; timing variance only) |
| A3 | Restored content | SQL counts, dump expected file, migration.sql SHA-256 | **56 tables / 595,144 rows** (56/56 equal to Agent2 restored counts), 52/52 ID-MD5 rows match, **42 finished / 0 unfinished / 0 rolled-back**, 42/42 checksums equal local 2.17.0 `migration.sql`, constraints 56 PK + 60 FK + 17 CHECK + 1 UNIQUE, 0 unvalidated, 177 indexes; DB size 399,285,271 B | `repro-tables.txt`, `repro-rowcounts.tsv`, `repro-migrations.tsv` | YES (size differs from Agent2 398,523,415 B: fresh restore, no vacuum/analyze) |
| A4 | Apply 43–47 with real v2 migrator | `run-candidate --env-file agent5/envfiles/migrator.env --cwd .../migrator/rootfs/app/packages/database -- node .../prisma/build/index.js migrate deploy` on `agent5_repro` (42) | exit 0; applied all 5 migrations; DB `_prisma_migrations` durations 5.4 / 32.2 / 7.6 / 6.9 / 6.8 ms; netguard strict 233→233 | `logs/migrate-deploy-42to47.stdout.log` (0 stderr) | YES (one deploy applying 5 pending; canonical one-by-one also matches Agent3 JSON) |
| A5 | Second deploy is no-op | same command again, Python timing | exit 0, **0.657 s**, stdout `47 migrations found ... No pending migrations to apply.`, stderr empty, netguard 233→233 | `logs/migrate-deploy-noop.{stdout.log,json}` | YES |
| A6 | Schema 42→47 assertions | snapshot diff + SQL catalog queries | public tables 56→**59** (app 58 + `_prisma_migrations`), 3 new tables exist and **0 rows**; `circulation` nullable `bigint`, default none, 0 non-null on `TornItemCatalog`(1517)/`TornItemPriceSnapshot`(9493); **7 new secondary indexes** = `TornItemSaleObservation` 3 (1 unique `itemId,observedDay,source`), `TradingBacktestRun` 2, `AiAnalystQuery` 2 (+3 PKs, total indexes 177→187); **2 validated FKs** (`TradingBacktestRun_userId_fkey`, `AiAnalystQuery_userId_fkey`) both `ON UPDATE CASCADE ON DELETE CASCADE`, FK total 60→62; CHECK 17, UNIQUE 1, 0 unvalidated; 0 orphans in both audit tables | `snap-post47.txt`, `final-state.txt` | YES (§8, row 8) |
| A7 | Row delta | snapshot diff pre42/post47 | only `_prisma_migrations` 42→47 (+5), total **595,144→595,149**; no existing table count changed; migrations 47/47 checksums equal 47 local `migration.sql` | snapshot diff output in session log | YES |
| A8 | Cascade semantics (rolled-back transaction) | `cascade-test.sql` on `agent5_repro`, single `BEGIN ... ROLLBACK` | PASS: child-only delete isolated; orphan inserts to both tables rejected **SQLSTATE 23503**; `UPDATE User.id` propagated to both child tables; `DELETE User` cascaded only deleted user's rows, other user+rows kept; residue 0/0/0 after rollback; table counts unchanged (User 640, BT 0, AI 0) | `cascade-test.sql`, `logs/cascade-test.out` | YES (§11) |
| B1 | Candidate v2 runtime on `agent5_repro` (ports 38911/38912) | `run-candidate` api/worker/web, my env files (DB `agent5_repro`, Redis DB13), probes then SIGTERM | health 200 `{"version":"2.18.11","gitSha":"a913228…","environment":"Rehearsal"}`; ready 200 database/redis/worker ok; web `/` 302, `/changelog` 200 **210,327 B** contains `2.18.11` + current; guest `/api/me` 200; catalog 200 Xanax 206/838377; `/api/trading/backtests` GET 200 `[]`; invalid compare 400 validation; web proxy `/api/me` 425 (designed 1.5 s guest grace, first attempt); processes uid/gid **1500**, `CapEff=0000000000000000`, `NoNewPrivs=1`; listeners only `127.0.0.1:38911/38912`; stopped rc=0, ports closed; worker log had 108 error/warn lines = expected fail-closed decrypt errors for the 2 restored prod-key credentials under test dummy key (see M2) | `logs/v2-probes.json`, `logs/v2-process-evidence.txt` | YES for behaviour; M2 disclosure needed |
| B2 | 2.17.0 migrator on schema-47 `agent5_repro` | `run-rollback-guarded --rootfs .../rollback/unpacked/migrator/rootfs --cwd /app/packages/database --db-name agent5_repro --env-file .../rb-migrator.env -- ./node_modules/.bin/prisma migrate deploy` | exit 0, **0.776 s**, stdout `42 migrations found ... No pending migrations to apply.`, stderr empty; 293-line snapshot before/after **identical** (47 migration rows, schema/indexes, counts kept); strict netguard 233→233 | `logs/rb-migrator*.log`, `logs/rb-migrator-run.json` | YES (Agent2 0.97 s) |
| B3 | 2.17.0 rollback stack on schema-47 `agent5_repro` (ports 38921/38922) | `run-rollback-guarded` api/worker/web, probes | health 200 `{"version":"2.17.0","gitSha":"f03b23811a9d968cd04b9dc333943b26b8e88646"}`; ready 200 (db/redis/worker ok); web `/` 302, `/changelog` 200 **203,755 B** contains `2.17.0`, **not** `2.18.11`; catalog 200 Xanax; **GET & POST `/api/trading/backtests` 404** `Route not found`; web proxy `/api/me` 200; uid/gid 1500, CapEff=0, NoNewPrivs=1; listeners only `127.0.0.1:38921/38922`; stopped rc=0, ports closed | `logs/rb-probes.json`, `logs/rb-process-evidence.txt` | YES (§13.2, row 13) |
| B4 | Data preserved across rollback | synthetic `agent5_bt_rollcheck` + `agent5_ai_rollcheck` inserted on `agent5_repro` before rollback | both rows still present after 2.17.0 migrator + stack; 47/47 migrations, schema/index snapshot unchanged, only +2 guest users/sessions; total 586,699→586,701 | `snap-prerb.txt`, `snap-postrbapps.txt`, `final-state.txt` | YES |
| B5 | Guard logs / listeners | netguard strict and rollback rootfs logs, `/proc/net/tcp` | strict log **233 lines, sha256 `cd1643d9…` unchanged throughout all Agent5 probes (0 lines added)**; rollback rootfs api baselines 4→4, worker/web 0→0; only loopback listeners for 55432/56379; no live uid-1500 processes; my probe ports closed | `baseline-hashes.txt`, `logs/final-state.txt` | YES |
| C1 | Isolation/launcher hashes | sha256sum before/after | unchanged: netguard.so `98bcf882…`, runas `1233613a…`, run-candidate `a2cb7e5c…`, run-candidate-testdns `da03c438…`, run-rollback-guarded `bc325eea…`, netguard-testdns.so `3e775f13…`; strict log 233, testdns log 2711, launcher 199 | `baseline-hashes.txt`, `logs/final-state.txt` | YES |
| C2 | Candidate v2 & rollback artifacts | sha256sum manifests + `sha256sum -c` archives | manifest `candidate-v2.json` `547264d0…`; all 4 v2 archives `OK` (api d867555f…, worker ae4c0e27…, web 6ae25440…, migrator 8ccab762…); rollback manifest `722eef33…`, 4 rollback archives `OK` (c282be47…, 0530dcaa…, 234a2a62…, 88231fa9…); bytes match report table (144,752,128 / 148,122,112 / 90,348,544 / 285,185,536; 144,521,728 / 147,922,944 / 90,226,688 / 284,756,480); v2 build window 22:56:38–23:01:16Z, rollback build 22:42:30Z; `agent1-candidate-v1-historical.json` is v1 (`adc52236` superseded), not used for final validation | `logs/oci-v2-verify.txt` | YES |
| C3 | Repo/tests state | git inspection | HEAD `a913228…`, main `03ae3d7…`, tracked worktree clean, 5 untracked roadmap docs byte-identical to Agent1 record; commits since main only version bumps + `changelog.ts`; **no test/vitest/migration file changed vs main/03ae3d7**; 5 migration files 43–47 hash-identical to `03ae3d7`; test-workspace differs from repo only in `vitest.setup.ts` (`TEST_REDIS_URL` preference); economy/golden/market tests byte-identical | `final-state.txt` | YES |
| C4 | Vitest flake evidence | raw logs | Run1 3133/3134 (economy itemId 438), Run2 **3134/3134**, Run3 3133/3134 (market-intelligence P2034 deadlock line 197); alone/pair: 20/20, 29/29, 11/11; migration-safety 23/23 | Agent2 logs | YES; wording nuance L1 |
| D1 | Production read-only | SSH only `docker ps/inspect/logs/events/image inspect`, `compose ls`, `sha256sum`, `ls`, `cat SHA256SUMS/backup.meta` | 23:35:57Z: 5 tornscope containers running+healthy, restarts **0**, same IDs/image IDs/digests (api 3ac658b9…, worker 7557f3af…, web 32dec9af…; app image labels version 2.17.0 revision f03b238…); compose sha256 `f7b61dc5…86f6` unchanged; no new backups (latest `pre-20261221-040001`, 24,657,633 B, sha 75093cad…, meta agrees); watchtower `9cb1642b…` healthy, image label **1.26.0**, cmd `--schedule 0 0 4 * * * --cleanup --notification-report --notifications-level info`, no scope/label flags, no container has watchtower.enable label, log says next run `2026-12-25 04:00:00 CET` (03:00Z); postgres label drift `/workspace/tornscope/docker-compose.unraid.yml` still present; no tornscope/watchtower lifecycle events since 22:42:09Z | `logs/prod-readonly-1.txt`, `logs/prod-readonly-2.txt` | YES (§2.1, §14). DB42 not re-queried by me (allowed-command list excludes `docker exec`); unchanged container + no events + Agent4 SQL baseline/post-test = DB42 remains |
| E1 | Report/spec | scripted inspection + reading | 19 numbered sections + mandatory 14-row status table (exactly 14 rows); status `PREPARATION COMPLETE — CONDITIONS OPEN` is an allowed option; no production-deploy authorization claimed; candidate described as local single-arch non-CI; distinctions exists/readable/contains/restored/functionally validated present; worker-key caveat documented; unknown items in §18/§19 | this report | Mostly YES; findings H1, M1–M3, L1–L5 |
| E2 | Secrets scan | values from `isolated/secrets/*` and backup `.env` (never printed) scanned against draft + bundle + Agent5 evidence | 0 secret/credential hits; only public tokens (`tornscope`, `ghcr.io/cyxno`, `https://api.torn.com`) | scan output (session) | YES |
| E3 | Agent ordering | mtimes | Agent4 FINAL_VERIFIED 23:29:34Z, draft 23:30:30Z, Agent5 started 23:31:52Z: Agent5 started after Agents 1–4 and the draft existed | `stat` output | YES |

Notes (no defect): my restore was 7.0 s vs Agent2 6.362/6.593 s; v2 no-op 0.657 s vs 0.70 s; 2.17.0 migrator 0.776 s vs 0.97 s — normal timing variance. `/proc/<pid>/environ` of uid-1500 processes was not readable even as root (no CAP_SYS_PTRACE), so my process evidence uses `/proc/<pid>/status` (uid/gid/CapEff/NoNewPrivs) plus behaviour; do not overstate env-dump evidence for future runs. Agent5 left disposable DB `agent5_repro` at 47/47 (59 tables, 586,701 rows) with two labelled synthetic rows (`agent5_bt_rollcheck`, `agent5_ai_rollcheck`) for LEAD inspection; canonical `tornscope_rehearsal` verified read-only at 59 tables / 595,149 rows / 47/47 migrations / User 640 / BT 0 / AI 0 at 23:39:00Z.

## 2. Independent check of Agent3 lock/orphan/lock-timeout primary evidence

- `migrate-main.json`: wall/DB ms 43=1519.2/5.0, 44=1419.8/15.1, 45=1253.5/11.7, 46=1364.8/12.7, 47=1200.7/5.8; step47 lock summary: `TradingBacktestRun` AccessShare+ShareRowExclusive granted, `User` AccessShare+RowShare+ShareRowExclusive granted, 31 samples, 0 ungranted. Matches draft §8/§9.
- `migrate-replay.json`: DB ms 24.4 / 21.5 / 7.4 / 13.7 / 17.7; step43 `TornItemCatalog`+`TornItemPriceSnapshot` AccessExclusiveLock granted; step44 `TornItemSaleObservation` AccessExclusiveLock+ShareLock; step45/46 no relevant locks; step47 `TradingBacktestRun`+`User` ShareRowExclusiveLock, 0 ungranted. Matches draft §9 exactly (no missing-lock claims).
- `stress-summary.json`: 200,000+200,000 seeded in 4,536.7 ms; migration 47 DB **87.0 ms** / wall 1,414.5 ms; 143 samples; 7 ungranted (1 migrator `User` SRE waiting on writer, 4 writer `User` RowExclusive, 2 writer `AiAnalystQuery` RowExclusive); 0 writer errors (55 user ops, 97 audit ops, 92 reads); verify PASS. Matches draft.
- `negative-summary.json`: P3018 + DB error 23503 on `TradingBacktestRun_userId_fkey`, 46 applied, 0 target FKs, orphans retained 1/1, only +1 failed `_prisma_migrations` row; resolve+retry → 47/47 with 1 rolled_back row remaining in disposable copy. Matches.
- `locktimeout-summary.json`: P3018 + 55P03 after 500 ms; 385 samples, blocker `User` ShareLock 385, migrator `User` ShareRowExclusive **50 ungranted + 50 blocked-activity** samples, `TradingBacktestRun` SRE 50; post-fail 46 applied / 0 FKs / lock_timeout reset; retry 47/47. Matches.
- `cascade-test.json`: notice `AGENT3_CASCADE_TEST_OK`, residue 0; my independent cascade test reproduced all semantics.
- Earlier Agent3 harness retries (`negative-orphans-run1-harness-error`, `run2-harness-rowdelta`) are preserved and disclosed in Agent3 report §5; no contradiction found in final artifacts.

## 3. Findings (grouped)

### Critical
None.

### High
**H1 — Evidence bundle lacks the advertised `SHA256SUMS` (deliverable integrity).**
`docs/roadmap/evidence/2.18.11-preparation/README.md` ("Integriteit: zie `SHA256SUMS` (sha256sum -c vanuit deze map)") and draft §7 line 162 claim a checksum file exists, but the bundle contains **no `SHA256SUMS`** (`sha256sum -c SHA256SUMS` → "No such file or directory"). The bundle also has empty `agent5/` and no Agent5 verdict yet (expected pre-review, but must be completed).
*Required correction:* after finalizing the report and copying the secret-free Agent5 evidence (report, STATUS, selected evidence; never env files), generate `SHA256SUMS` covering every file in `docs/roadmap/evidence/2.18.11-preparation/` (excluding `SHA256SUMS` itself), verify `sha256sum -c SHA256SUMS` returns all OK, and record the verification result/date in README and §7/§16.

### Medium
**M1 — Report header timestamp is in the wrong timezone and contradicts the review order.**
Header line 4 says "rehearsalvenster 2026-12-24 22:18 UTC – 2026-12-25 00:30 UTC; Agent 5-review aansluitend". Actual: Agents 1–4 finished and draft was written at **23:30 UTC** (= 00:30 CET, 2026-12-25 local); Agent 5 started at **23:31:52 UTC**. As written, Agent 5 (23:31Z) starts before the claimed end (00:30Z next day).
*Required correction:* change the window to e.g. "2026-12-24 22:18–23:30 UTC (00:18–00:30 CET)" and add the Agent 5 review window separately (23:31–~23:40 UTC), and use the same convention in §15/§16.

**M2 — `agent2_app` was "sanitized" (0 `ApiCredential` rows) and this is not disclosed in the draft; v2 "0 error/warn" log claim needs scoping.**
Restored/canonical DB has **2 `ApiCredential` rows** (prod-key ciphertext, verified in my restore and canonical count), but `agent2_app` has **0**. Agent2's own report calls it "fresh sanitized `agent2_app`", yet the draft §12.1 says "Datacreatie alleen op agent2_app" (no mention of credential removal) and reports "Applogs: 0 error/warn". On my fresh restored copy (`agent5_repro`, credentials intact), v2 api/web were clean but **v2 worker emitted 108 level-40/50 lines** `failed to decrypt api key: Unsupported state or unable to authenticate data` for those 2 users under the dummy test key (health/ready/probes unaffected; fail-closed; same caveat as §13.3 for 2.17.0). This does not invalidate the product behaviour, but the validation environment for v2 probes did not exercise credential decryption at all.
*Required correction:* state explicitly in §12.1/§13 how/when `agent2_app` was sanitized (the 2 encrypted `ApiCredential` rows removed on the disposable copy only), scope the "0 error/warn" claim to that sanitized copy, and add that Agent 5 independently reproduced the fail-closed decrypt log behaviour for **v2** on an unsanitized restore copy (or run the same probe and cite it). Update "Datacreatie alleen op agent2_app" accordingly.

**M3 — Mandatory 14-row status table does not use the mandated 14 row topics from `evidence/outline.md`.**
The draft has exactly 14 rows, but `outline.md`'s required status table lists (among others) `Independent review — APPROVED/CONDITIONAL/NOT APPROVED` and `Production deployment — NOT AUTHORIZED`, which are **not rows** in the draft's 14-row table (they appear only in §16/§17 prose); the draft instead adds "Repository, branch en werkboom" and "Lokaal kandidaatartefact" as rows.
*Required correction:* remap to the 14 mandated topics from `outline.md` (fold repo/branch hygiene into `Releasecandidate`) so the table contains both missing statuses, keeping exactly 14 rows; then update §17/§15/§16 with the final Agent 5 verdict. (If LEAD has a later written instruction that supersedes `outline.md` for the table topics, record that instruction in the report instead.)

### Low
**L1 — Flake conclusion slightly stronger than evidence.**
"bestaande gedeelde-testdatabase-flake, geen productdefect" (row 12, §12.2, executive summary) is an inference. Tests are unchanged vs main and one green full run (3134/3134) exists, and the economy `itemId=438` race also occurred in v1 (adc52236); however, the market-intelligence P2034 deadlock appeared only in v2 run 3, and no baseline full-suite run on `main`/2.17.0 was performed. Suite reliability is weak (2/3 runs failed, each differently). *Required correction:* phrase as "waarschijnlijk bestaande gedeelde-testDB-race; niet als baseline op main/2.17.0 gereproduceerd; suite kan flakken (2/3 runs faalden)", keep suite-stability gate OPEN, and avoid "geen productdefect" as a proven fact.

**L2 — Unresolved conditional in §19.6.** "vastgelegd dat de oude migrator niet op DB47 moet worden gebruikt als dat in §13 riskant blijkt" leaves a condition that is now resolved: my independent run confirms the 2.17.0 migrator on schema 47 is a clean no-op (exit 0, 0.776 s, DB snapshot identical), but does not revert 43–47. *Required correction:* replace with a definitive statement ("2.17.0 `migrate deploy` op schema 47 is een bewezen veilige no-op; hij draait 43–47 niet terug; geen down-migratie").

**L3 — Markdown formatting defects.** Status table rows 6 and 13 use `****PASS (2.17.0-runtime)****` / `****PASS MET CAVEATS****` and §17 review row uses `****OPEN (review loopt)****` (four asterisks). Normalize to `**…**` when filling in the final review verdict.

**L4 — Bundle README issues.** Line 8 typo "de produk tiebeperkingen" → "de productiebeperkingen"; README line for Agent 5 ("zodra de review is afgerond") and §15/§16/§17 placeholders (IN REVIEW/CONCEPT/OPEN review loopt) must be replaced with the final verdict, evidence path `agent5/report.md`, and `STATUS`. Also README's filename mapping (`env.json` ← `isolated/env.json`) is fine but note `agent5/` is currently empty and must be populated before `SHA256SUMS` (H1).

**L5 — Follow-up probe count wording (§12.1).** Raw `followup-probes-results.json` has 11 entries: 7×200, 2×201, 2×409 (expected `no_api_key` for new guest on `/api/today` and `/api/command-center`), while the draft lists 11 "passed" follow-up outcomes without mentioning the two 409 entries. Clarify "11 follow-ups: 9 happy-path outcomes + 2 expected 409s" (56-probe distribution 49×200/4×201/2×409/1×400 was verified exact).

## 4. Report/spec compliance assessment

- **19 mandated sections:** present as numbered §1–§19 (plus the unnumbered mandatory status-table section and header). Topics match `outline.md`.
- **14-row status table:** exactly 14 rows (verified programmatically), but row topics deviate from `outline.md` (M3).
- **Measured vs estimated:** claims checked against primary JSON/logs match (restore, migration tables, lock samples, stress, negative, lock-timeout, cascade, probes, hashes, production). My own runs reproduce the critical ones; only timing variance observed.
- **Status honesty:** distinguishes exists/readable/contains/restored/functionally validated; states credential-decryption not validated; states candidate is local single-arch, non-CI, not publishable; states no deployment authorization; keeps cascade approval, fresh backup/off-host, Watchtower isolation/rollback archiving, official artifacts open.
- **Chosen status:** `PREPARATION COMPLETE — CONDITIONS OPEN` is one of the four allowed statuses and is **justified**: rehearsal evidence is complete and reproduced, while §17/§19 conditions (official CI/multi-arch artifacts, fresh quiesced off-host backup with globals/Redis, Watchtower isolation + 2.17.0 image archive before 03:00Z, fresh-prod-copy orphan/lock preflight, cascade-retention owner approval, suite stabilization, separate deployment authorization) genuinely remain open. `READY FOR DEPLOYMENT AUTHORIZATION` would be premature; `REHEARSAL FAILED`/`INCOMPLETE` are not supported by evidence.
- **Agent count / order:** five subagents (1–4 records + Agent 5); Agent 5 started 23:31:52Z after Agent 4 final 23:29:34Z and draft 23:30:30Z. "Exact vijf subagents" is consistent with the brief and records (cannot independently audit harness spawn count beyond this).
- **Secret hygiene:** independent scan of draft, bundle, and Agent5 evidence against isolated secret files and backup `.env` values: 0 credential hits (only public tokens `tornscope`, `ghcr.io/cyxno`, `https://api.torn.com`).

## 5. Unknown / untested compatibility (explicit)

| Unknown | Status | Evidence basis / residual risk | Covered in draft? |
|---|---|---|---|
| Official multi-arch / CI-built images | **UNVERIFIED / NOT BUILT** | Only local chroot+umoci `linux/amd64` artifacts; no Docker/BuildKit; GHCR still has no 2.18.11 image | YES §3.2, §18.4, §19.1 |
| Production-window load / lock thresholds | **UNVERIFIED** | Stress 87 ms DB on 400k audit rows is synthetic; prod lock_timeout=0; no production load measurement; no owner thresholds | YES §9, §18.6, §19.4 |
| Backup-encryption key credential decryption | **UNVERIFIED (fail-closed only)** | Dummy key causes `failed to decrypt api key` on 2 restored credentials for both 2.17.0 and (reproduced by me) v2 runtime; matching prod key never used | Mostly YES §13.3, §17; strengthen per M2 |
| Watchtower behavior (03:00Z run, upstream rebuilds) | **UNVERIFIED / time-critical** | Currently unscoped, `--cleanup`, floating PG/Redis tags, no archived 2.17.0 images; cannot predict next run | YES §14, §18.1, §19.3 |
| Cascade-retention owner approval | **OPEN / unapproved** | `ON DELETE/UPDATE CASCADE` proven technically; irreversible user-delete data loss; no written owner approval | YES §11, §17, §19.5 |
| Flaky parallel Vitest suite | **PARTIALLY VERIFIED / unstable** | 1/3 full runs green; two distinct races; each failing file passes alone; no baseline main run | YES with L1 wording fix |
| Actual fresh production copy | **UNVERIFIED** | Rehearsal used 21 Dec backup (~3.8 days old at review); prod data since then (incl. audit side-effect rows) not in rehearsal copy; orphan/lock preflight on fresh copy still required | YES §10, §18.2/18.8, §19.2/19.4 |
| LD_PRELOAD isolation boundary | **KNOWN LIMITATION** | User-space guard only; static binaries/direct syscalls can bypass; no kernel netns/cgroup; testdns is test-only | YES §6, §18.3 |

## 6. Conditions for approval (to close before final report)

1. **H1:** populate `docs/roadmap/evidence/2.18.11-preparation/agent5/` with this report, `STATUS`, and the secret-free evidence files from `/tmp/opencode/prep-2.18.11/agent5/evidence/` (do NOT copy `agent5/envfiles/`), then create and verify the bundle `SHA256SUMS`; record verification in README/§7.
2. **M1:** correct the header rehearsal window timestamps/timezone.
3. **M2:** disclose `agent2_app` sanitization (ApiCredential 2→0 on disposable copy) and scope the v2 app-log claim; cite Agent5's unsanitized-restore v2 observation (or re-run and record).
4. **M3:** align the 14-row status table with the 14 mandated row topics; fill §15/§16/§17 with final Agent 5 verdict/evidence paths.
5. **L1–L5:** soften flake wording, make §19.6 migrator statement definitive, fix markdown/typos/README and follow-up count precision.

No technical retest of restore, migrations, cascade, app probes, rollback, or production state is required after these documentation/bundle corrections; if any new test is run, re-check strict netguard log hash (currently `cd1643d9…`, 233 lines) and canonical DB counts (currently 59 tables / 595,149 rows / 47/47).

## 7. Agent5 evidence inventory

- `/tmp/opencode/prep-2.18.11/agent5/report.md` (this file), `STATUS`
- `agent5/evidence/`: `baseline-hashes.txt`, `backup-copy-check.txt`, `repro-tables.txt`, `repro-rowcounts.tsv`, `repro-migrations.tsv`, `cascade-test.sql`, `snap-post47.txt`, `final-state.txt`, `logs/cascade-test.out`, `logs/restore.stdout.log`, `logs/restore.stderr.log` (0 B), `logs/migrate-deploy-42to47.{stdout,stderr}.log`, `logs/migrate-deploy-noop.{stdout.log,json}`, `logs/rb-migrator.{stdout,stderr}.log`, `logs/rb-migrator-run.json`, `logs/v2-probes.json`, `logs/v2-process-evidence.txt`, `logs/rb-probes.json`, `logs/rb-process-evidence.txt`, `logs/oci-v2-verify.txt`, `logs/prod-readonly-1.txt`, `logs/prod-readonly-2.txt`
- Raw only (not for bundle): `agent5/envfiles/*.env` (test dummy key + isolated DB URLs, root-only 0600), `agent5/logs/v2-*.log`, `agent5/logs/rb-*.log`
- Disposable DB left in isolated PG16.16: `agent5_repro` (59 tables, 47/47 migrations, 586,701 rows, synthetic rows `agent5_bt_rollcheck`/`agent5_ai_rollcheck`); Redis DB13 contains only Agent5 probe keys. Canonical `tornscope_rehearsal` untouched.

---

## 8. Re-review after corrections

**Re-review timestamp:** 2026-12-24T23:45–23:46Z (2026-12-25 00:45–00:46 CET)
**Final verdict:** **APPROVED** (all findings H1, M1–M3, L1–L5 closed; only mechanical bundle finalization by LEAD remains)
**Fresh artifacts checked:** updated draft `docs/roadmap/2.18.11-PRODUCTION-PREPARATION-AND-REHEARSAL.md` (mtime 2026-12-25 00:43:26 +0100 = 23:43:26Z, 69,394 B, sha256 `2748a473f55a764cea9aa2abba4cf490af21539e8f8a15438c706d4e27040a44`), bundle `README.md`, `SHA256SUMS` (sha256 `280ffd11a28d167f2f4e06dc315cef68223fa05bb489203ddb78a8797b2dbc4d`), all 64 non-SHA bundle files, and `/tmp/opencode/prep-2.18.11/evidence/outline.md`. Read-only; repo/production/canonical untouched. §0–§7 above preserve the initial 23:40Z review record; inline statements there that conditions remain open are superseded by this section.

### 8.1 Condition closure

| Finding | Closed? | Fresh verification evidence |
|---|---|---|
| **H1** bundle `SHA256SUMS` missing / `agent5/` empty | **YES** | `SHA256SUMS` has 64 entries = all 64 files in bundle except itself (0 missing, 0 extra, 0 hash mismatches); `sha256sum -c` → **64 OK / 0 failed**. `agent5/` holds `report.md`, `STATUS.txt`, and 25 secret-free evidence files whose names and SHA-256 contents equal my `agent5/evidence/`; no envfiles or raw app logs in bundle. README fixed and covers integrity + Agent 5. `SHA256SUMS` sha256 `280ffd11…dbc4d`. |
| **M1** header timezone/order error | **YES** | Header now reads rehearsal window `2026-12-24 22:18–23:30 UTC / 00:18–00:30 CET`, Agent 5 review `23:31–23:40 UTC`, corrections/re-review from `23:41 UTC`; no old `00:30 UTC` window text remains. §15/§16 currently carry no time values (no contradiction); LEAD should use the same UTC/CET convention in final review text. |
| **M2** undisclosed `agent2_app` sanitization; v2 0-error scope | **YES** | §12.1, §13.2, status row 9 and §18.9 disclose the 2→0 `ApiCredential` removal only on disposable `agent2_app`, scope applogs 0 error/warn to that sanitized copy, note `agent2_rollback47` derives from it (0 credentials), and cite my unsanitized `agent5_repro` v2 run (2 credentials, 108 fail-closed worker decrypt lines; health/ready/probes green). Live read-only counts re-checked at 23:45Z: canonical **2**, `agent2_app` **0**, `agent2_restore_validation` **2**, `agent5_repro` **2**; my raw v2-worker log has **108** level-40/50 lines. |
| **M3** status table topics / final review placeholders | **YES (table)**; LEAD finalization pending | 14 data rows exactly match `outline.md` topics in order (Releasecandidate … Independent review, Production deployment); repo/branch hygiene folded into Releasecandidate; row 14 `NOT AUTHORIZED`. The only remaining Agent5 placeholders are the four double-brace `AGENT5_*` tokens (table row 13 and §17 gate row) plus interim §15/§16 IN REVIEW/CONCEPT wording, for LEAD to fill after this verdict. |
| **L1** flake wording too strong | **YES** | §12.2, status row 9 and §18.5 now say “waarschijnlijk bestaande race in de gedeelde parallelle test-DB”, “niet als baseline op main/2.17.0 gereproduceerd”, “suite aantoonbaar flaky (2 van 3 runs faalden)”, and keep stability gate OPEN; no “geen productdefect” claim remains. |
| **L2** §19.6 conditional migrator wording | **YES** | §19.6 definitive: 2.17.0 `migrate deploy` on schema 47 is a proven safe no-op (exit 0, 0.97 s; independent 0.776 s, identical snapshot) but does not revert 43–47; no down-migration; full-restore runbook/key management required. |
| **L3** `****` Markdown | **YES** | No `****` occurrence remains in report. |
| **L4** README typo/placeholder text | **YES** | README line 8 now “productiebeperkingen”; Agent5 section describes report/STATUS/evidence and excluded envfiles/raw logs; no README typo found. Header/Agent5 prose placeholders remain only in §15/§16/§17 for LEAD finalization. |
| **L5** follow-up count wording | **YES** | §12.1 now states 11 follow-ups = 9 happy-path (7×200, 2×201) + 2 expected 409s, alongside exact 56-probe distribution (49×200/4×201/2×409/1×400). |

### 8.2 Bundle / integrity / secrets

- Report structure: 19 numbered sections (§1–§19) plus unnumbered mandatory 14-row status table (20 `##` headings total). Chosen status remains allowed `PREPARATION COMPLETE — CONDITIONS OPEN`.
- SHA-256 verification log: `agent5/logs/rereview-sha256sum-check.txt` (64 lines, all `OK`); independent Python walk confirmed listed set == actual set (64 non-`SHA256SUMS` files) and all hashes match.
- Secret scan repeated on updated report + all 65 bundle files against values from `isolated/secrets/*` and backup `.env`: **0 hits** (never printed). A broad URL/key regex only matched placeholders/loopback DB-URL examples and explicit test dummy `aaaa…`; no credential values. No envfiles or raw runtime logs in bundle.
- Agent5 evidence unchanged (25 files, byte-identical to bundle copies). Bundle `agent5/report.md` (sha `6628f30d…`) and `STATUS.txt` (sha `7cbf8ac4…`) are still the pre-re-review copies by design; LEAD must recopy the updated versions and regenerate `SHA256SUMS`.
- No new raw secret evidence added and no new files added under `agent5/evidence/`; verification helper log only under `agent5/logs/`.

### 8.3 Finalization required from LEAD (mechanical; no substantive review condition remains)

1. Copy updated `/tmp/opencode/prep-2.18.11/agent5/report.md` and `STATUS` over `docs/roadmap/evidence/2.18.11-preparation/agent5/report.md` and `agent5/STATUS.txt`; keep `agent5/evidence/` unchanged. Compute both hashes externally after copy (report cannot self-embed its hash).
2. Replace the four double-brace Agent5 placeholder tokens (`AGENT5_TABLE_STATUS`, `AGENT5_TABLE_EVIDENCE`, `AGENT5_GATE_ROW_STATUS`, `AGENT5_GATE_ROW_EVIDENCE`), the §15 Agent 5 `IN REVIEW (concept)` row, and §16 `CONCEPT — review loopt` with final **APPROVED** verdict, short closure summary and `agent5/report.md`/`agent5/STATUS.txt` evidence path; update §7’s “tussencontrole” paragraph to the final verification result.
3. Regenerate bundle `SHA256SUMS` over all 64 non-`SHA256SUMS` files, run `sha256sum -c SHA256SUMS` (expect 64 OK), record final SHA-256/timestamp in README/§7/§16, and confirm no double-brace Agent5 placeholders, `IN REVIEW` or `CONCEPT` remain in the main report.
4. Return for a final quick confirmation; no technical retest of restore/migrations/cascade/app/rollback/production is required. Read-only checks at 23:45Z: strict netguard log 233 lines sha `cd1643d9…78aa5`; canonical `tornscope_rehearsal` 59 tables / 47 migrations / User 640 / TradingBacktestRun 0 / AiAnalystQuery 0, untouched.

**Final verdict: APPROVED** — all review findings are resolved; `PREPARATION COMPLETE — CONDITIONS OPEN` remains justified and no production deployment authorization is implied.
