# TornScope 2.16.0 — Full Quality Remediation

The 2.15.2 full-codebase quality audit (58 findings, AUD-01…AUD-58) is
closed in this release: 44 findings PASS, 14 PARTIAL with documented,
non-critical limitations (see *Known limitations* and the gate report).
No finding remains FAIL. The headline themes are trading-math truth,
bounded and disclosed reads, worker/queue operability, and supply-chain
security — with the production dependency audit clean for the first time
(16 findings → 0).

**Upgrading:** replace the application images at the `2.16.0` digests, run
the one-shot migrator (migration 41, expand-only), then start API, worker
and web. Existing data is untouched; the migration is backward-compatible
with 2.15.2 writers, so an application rollback does not need a database
restore. A production rehearsal of migration 41 (violation counts on a
copy) was completed before release: all counts 0, row counts unchanged.

## Business-logic corrections

- **Negative known cost basis (AUD-01, proven in audit):** a priced
  negative journal correction could drive total cost basis negative while
  `costBasisKnown=true` (repro: buy 10@100, correction −4@300 → basis
  −200). Priced corrections are now bounded like unpriced ones and the
  replay guarantees basis < 0 ⇒ unknown. Legacy rows from the old replay
  are masked to unknown on every surface (portfolio, item analysis).
- **Future journal dates (AUD-14):** `occurredAt` beyond now + 300s is
  rejected in the shared schema, the API service and the web form.
- **Exact replay money (AUD-15):** replay accumulates in BigInt; values
  outside the JS safe range become unknown/incomplete instead of silently
  rounded figures.
- **Journal edges (AUD-44/45):** `resetIfZero` is symmetric across
  buy/deposit/sell/adjustment/withdrawal; sell fee > gross proceeds is
  rejected (and legacy rows replay as incomplete); fee/price fields that
  a transaction type ignores are now rejected explicitly instead of
  silently dropped; ghost (zero/negative-quantity) positions no longer
  pollute coverage denominators, and best/worst lists are disjoint.
- **Valuation freshness (AUD-16):** portfolio/watchlist/target valuation
  gates on the latest real snapshot observation (≤48h, future-cleaned)
  instead of the catalog touch time. Items with a catalog price but zero
  snapshots keep the legacy path until their first observation (accepted
  PARTIAL, see below).
- **Decision signals (AUD-48):** income-drop and casino confidence use
  their own baselines; minimum-coverage constants now match the contract
  everywhere; windows are half-open (no double-counted boundary second).

## Market Intelligence

- **Movers re-gated (AUD-02):** Market Overview movers must pass the same
  gates as opportunities (gated score, priced, ≤48h fresh, ≥7 distinct
  days in the exact 30-day window, future rows excluded) — the panel
  caption finally matches the code.
- **Truncation & caps disclosed (AUD-17/46):** the 500-candidate mover
  bound is exposed as `moversTruncated`/`moverCandidateLimit` (DTO + UI
  label), and the 39/59 confidence caps travel as `scoreCap` in the DTO
  and render as a chip in web and Companion.
- **Scan cost (AUD-10):** the Deal Finder scan (catalog × 30d snapshots)
  is cached for 60s (single-flight) and reused by Market Overview instead
  of nested full scans per request; the all-history max-observation query
  is window-bounded.
- **Torn schema tolerance (AUD-18):** a non-numeric `market_price`
  (null/string/object) no longer aborts the whole catalog+snapshot sync;
  it becomes "unknown" through the existing guard.
- **Cleaning uniformity (AUD-47):** future/positive cleaning is uniform
  across summarizer, price history, watchlist movers and item analysis;
  an isolated-glitch outlier band now drops only lone spikes (both
  neighbors in-band) while genuine regime shifts — consecutive
  new-regime points, including the newest — are kept. Snapshot day-claims
  ignore future rows.

## Worker and queues

- **One queue factory (AUD-04):** API and worker producers share
  `createSyncQueueOptions`/`buildSyncJobOptions` (attempts 2, fixed 60s
  backoff, retention 500) — manual/init/backfill jobs from the API now
  retry like worker-enqueued ones. The dead API `schedulerQueue` is gone.
- **Dead-letter visibility (AUD-05):** a `failed` listener on both workers
  plus direct recording of *handled* failures (which complete in BullMQ
  by design) counts final failures into a Redis snapshot surfaced
  owner-only in system health (`finalFailedJobs`, `lastFinalFailureAt`);
  the BullMQ failed set (cap 500) remains the replayable DLQ. Verified
  against a real Worker + Redis in CI (integration test).
- **Honest scheduler heartbeat (AUD-06):** the whole 60s tick chain runs
  under a 240s hard deadline (env `SCHEDULER_TICK_DEADLINE_MS`, clamped),
  and the Redis heartbeat (JSON `{at, durationMs}`) is written only after
  a *completed* tick — a wedged engine now ages out of `/api/ready`
  instead of masking forever. A tick-overlap mutex prevents a
  deadline-zombie from running parallel to the next tick.
- **Claim CAS (AUD-19):** sync-resource claiming is compare-and-swap
  (`updateMany` with status/heartbeat conditions), safe for a second
  replica.
- **Zombie containment (AUD-20):** AbortSignal checkpoints stop handlers
  at page/category boundaries after the deadline; zombie progress is
  dropped and logged instead of interleaving writes.
- **Bare catch fixed (AUD-30):** the alerts engine now swallows only
  P2002 duplicates; other DB errors are logged, counted and propagated.
- **Redis persistence (AUD-07):** production composes run Redis with
  `--appendonly yes --appendfsync everysec` on a persistent volume;
  queued/delayed/repeat jobs survive a Redis restart (verified live).

## Database

- **Migration 41 (AUD-26):** 17 CHECK constraints pinning inventoried
  status vocabularies and ranges (`User.role`, sync states,
  `SavedDeal` status/channel/`feeBps` 0–10000, notification/alert
  delivery statuses, trading type/source/quantity-source/direction,
  positive `frequencySeconds`). Expand-only: no column/table/index/row
  changes. Deliberately excluded: quantity bounds (signed quantity is
  design), `NotificationEvent.expiresAt` ordering (hard deadlines may
  legitimately be past), `CompanionToken.expiresAt` ordering (backdating
  is a legitimate elapsed-token path — proven unsafe), Torn-open
  vocabularies. Rehearsed on a production copy before release: every
  violation count 0, row counts identical, constraints validated.
  `ADD CHECK` validates under lock per table — deploy in a low-traffic
  window (see `docs/DATABASE-MIGRATIONS.md`).
- **Drift guard (AUD-12):** the SQL-only partial unique Torn-identity
  index is pinned by static + live drift tests with schema anchors.
- **Retention (AUD-22):** daily cleanup deletes price snapshots older
  than the retention window (default 730 days, env
  `SNAPSHOT_RETENTION_DAYS`, clamp 90–3650) while always keeping each
  item's newest observation; stale `snapshot_ensure:*` claims are pruned.

## Security

- **Dependency audit clean (AUD-13):** zod ≥4.6.7 and fastify ≥5.12.9
  patched directly; fast-uri patched transitively; `effect` and
  `deepmerge-ts` are overridden to patched versions with pnpm overrides
  scoped to the exact vulnerable pins forced by `@prisma/config`
  (genuine version moves, verified by migrate-deploy + audit, not
  suppressions). CI now fails on high+ production advisories.
- **Companion tokens (AUD-11):** creation defaults to a **90-day expiry**;
  only an explicit `null` opts out to never-expire. Existing tokens are
  untouched. Token/session caps are transactional (AUD-53).
- **Workflows (AUD-23/24/58):** every Action is SHA-pinned;
  `ci.yml` carries `permissions: contents: read`; Dependabot watches npm,
  Actions and Docker weekly; the release workflow no longer fails
  structurally on ordinary pushes (missing tag = notice on push, hard
  error only on manual dispatch).
- **Guest-mint fail-safe (AUD-38):** with `TRUST_PROXY` unset the
  profile-creation cap tightens automatically; compose defaults are now
  empty so the fail-safe engages unless the operator sets it explicitly.
- **Health gate (AUD-25):** `/api/system/health` global queue counts are
  owner-only (`queueVisible` flag); guests get stable withheld shapes.
- **Hardening (AUD-42/54):** migrator runs non-root with read-only FS,
  `cap_drop: ALL`, tmpfs HOME; worker push sends re-check DNS (private →
  revoke, unresolvable → transient error, never revoke on a DNS blip);
  log redaction widened (`endpoint/token/url/p256dh/auth/encryptedKey`).
  Master-key rotation is documented as a runbook.

## Performance

- **Bounded reads (AUD-08/09):** dashboard and daily/weekly summaries cap
  every table newest-first (250k money / 100k aux; 50k/20k for summaries,
  env-tunable) with `analysisTruncated` disclosure — including
  `preset:"all"`, previously an unbounded full-ledger load per request.
  Personal-records gathering caps families at 20k newest-first inside a
  trailing-3-year window and labels truncation honestly.
- **Ingest batching (AUD-21/52):** per-page `createMany` fan-out replaces
  per-log inserts (dense 45k-row category walk: 70.1s → 6.7s in tests);
  roster sync is bulk upsert + one retire update (300 members:
  ~820ms → ~44ms). Scheduler users and maintenance candidates run with
  bounded parallelism under the tick deadline.
- Measured coverage (v8, full PG+Redis suite): **76.6% lines** with
  regression floors enforced in CI.

## API / frontend

- **Contract polish (AUD-43):** creations return 201; `Retry-After` is
  uniform on rate-limit responses; invalid notification `endpoint` query
  is a 400 (not silent null); per-user lists are capped with truncated
  flags; cursors are exact-end (no trailing empty page except the
  documented scan-based logs edge); missing rate-limit buckets added.
  All changes are additive/backward-compatible for web and Companion
  clients (verified against their status handling).
- **Web (AUD-31/32/33/51):** 30s fetch timeouts everywhere and abort
  wiring on 17 guard pages; APG-combobox item picker (full keyboard);
  serialized notification toggles; skip-link, main landmark id, chart
  labels, `role="alert"` errors, aria-linked field errors with
  focus-to-first-invalid, busy-guards, polling pause-on-hidden.
- **Structure (AUD-37):** `contracts.ts` (3.4k lines) split into 18
  domain files and `routes.ts` (1.4k lines) into 11 — export set
  (248) and route set (119) verified identical. The notifications
  import cycle remains as a documented follow-up.

## Companion

- **Cross-tab pairing (AUD-03):** the synchronous settings save is
  serialized with re-read-before-write and adopts fields changed by other
  tabs; persist failures surface in the settings UI instead of being
  swallowed. The earlier Settings-Timer fix is preserved and still
  covered (harness S14–S19, 98 checks).
- **Lifecycle (AUD-34):** the page observer re-targets when Torn replaces
  `<body>`, so market dispatch survives the destructive innerHTML-swap
  variant.
- Companion version is **2.16.0** in lockstep with this release; the
  bundle carries no development URLs. Live Tampermonkey/Torn validation
  remains a manual procedure (see `docs/COMPANION-LIVE-TEST.md`) and is
  not claimed by this release.

## Known limitations (accepted PARTIALs — none affects the shipped paths' correctness, security, data integrity or recovery)

- **AUD-16:** catalog-priced items with zero snapshots keep the legacy
  (ungated) valuation until their first observation.
- **AUD-21:** alerts/notifications engines still iterate users
  sequentially (bounded by throttles and the tick deadline).
- **AUD-23:** base images stay on floating tags; digest pinning for app
  images is a documented operator flow (AUD-27), and image digests of
  this release are recorded in the gate report.
- **AUD-36:** web DOM component tests await a jsdom harness; coverage CI
  step is now in place.
- **AUD-37:** notifications import cycle (engine ↔ producers/goals)
  documented, runtime-safe, follow-up planned.
- **AUD-40/57:** 47 lint warnings remain (0 errors); web
  `noUncheckedIndexedAccess` measured (14 errors) but not yet enabled.
- **AUD-41:** `StoredCredential` type duplication and a per-call Torn
  limiter in worker notifications remain.
- **AUD-42:** runtime images still carry the full build tree (migrator
  is hardened/non-root; slimming is a follow-up).
- **AUD-47:** write-side outlier rejection deliberately not implemented
  (would permanently lose snapshot days on regime jumps); read-side
  isolated-glitch cleaning is the defense.
- **AUD-49:** web/Companion percent formatting differs cosmetically on
  exact halves (server-side rounding is decimal-exact).
- **AUD-55:** backup automation remains a documented manual procedure;
  restore is rehearsed per release.

## Upgrade considerations

- Rollback to 2.15.2 images is safe without touching the database:
  migration 41 is expand-only and every CHECK admits exactly the values
  2.15.2 writers produce (verified against the writer inventory).
- Redis gains an AOF volume on upgrade (`redis-data`); first boot starts
  from an empty queue either way — the scheduler re-enqueues due work.
- New optional environment knobs (all with safe defaults):
  `DASHBOARD_MAX_MONEY_ROWS`, `DASHBOARD_MAX_AUX_ROWS`,
  `DAILY_SUMMARY_MAX_*_ROWS`, `SCHEDULER_TICK_DEADLINE_MS`,
  `SCHEDULER_USER_CONCURRENCY`, `SNAPSHOT_RETENTION_DAYS`,
  `SNAPSHOT_CLAIM_RETENTION_DAYS`.
- Companion tokens created from this release expire after 90 days by
  default; the Settings UI says so at creation time.
