# §9 proposal + implementation — early daily snapshot trigger (2.14.3)

## Problem (from the 2.14.2 post-release audit)

Price snapshots are recorded inside the per-user daily `torn_catalog`
sync, anchored to each user's last successful run (86.400s frequency).
After a release, the first batch that can contain observations waited
~15–24h (next anchor), so day-1 evidence started almost a day late —
material against Deal Finder's 7-observation gate.

## Proposal

On the worker scheduler tick (60s), once per UTC day: if **no**
snapshot row exists with `observedAt` today, enqueue one
`torn_catalog` sync (`manual: true`) for the oldest credentialed user.
The existing engine does the rest, and its day-level idempotence (DB
unique `(itemId, observedDay)` + `skipDuplicates` + already-observed
pre-read) guarantees no duplicate daily snapshots even if the natural
anchor fires minutes later.

## Safety analysis (why this fits the existing architecture)

- **Bounded cost:** the trigger fires on the first tick of a UTC day
  that has no snapshot yet — in practice shortly after 00:00 UTC on an
  unobserved day, i.e. it advances that day's catalog sync to just
  after midnight rather than adding a second one: the enqueued sync's
  success resets the user's anchor by +24h (runner), and once any
  snapshot exists the check short-circuits for the rest of the day.
  Net effect ≤1 catalog call/day for the chosen user (the flag also
  bounds the enqueue itself to once/day). If that sync *fails*, the
  day's attempt is consumed, but BullMQ's built-in retry (2 attempts,
  60s backoff) rescues most transient failures without another trigger.
- **No new writer:** reuses `syncQueue.add(SYNC_JOB_NAME, …)` with the
  shared `buildSyncJobId` helper and the runner's claim/deadline
  machinery; the snapshot write path is untouched.
- **Concurrency (atomic daily claim):** before doing anything, a tick
  must *claim* the UTC day: a single `AppSetting` row
  (`snapshot_ensure:YYYY-MM-DD`) inserted with
  `INSERT … ON CONFLICT DO NOTHING` against the table's unique
  `(userId, key)` — atomic across processes, workers and restarts, no
  schema change (an earlier read-flag-then-mark version could enqueue
  once per concurrent caller; proven by a 5-way burst test, now fixed).
  The claim carries an `attemptId`; only its owner may finalize
  (`state=done`, same attemptId) or release (delete own row) it:
  - enqueue failure → claim released, next tick retries the same day;
  - crash after claim → the row goes stale after 10 minutes and a
    later tick *steals* it via a conditional UPDATE rechecking
    attemptId + `state='claimed'` + staleness, so exactly one stealer
    wins and a just-finalized day can never be stolen;
  - crash after enqueue but before finalize → the stale claim is
    stolen and one extra catalog *call* may fire (snapshots stay
    unique per item-day; the runner claim prevents concurrent
    execution). A holder stalled beyond the TTL before enqueue has
    the same bounded effect — inherent lease semantics, documented.
- **Failure isolation:** the whole check runs in try/catch on the
  scheduler tick; a Redis/DB failure logs and retries next tick.
- **No credential = no-op:** without an active `ApiCredential` nothing
  is enqueued and the claim is **released** (not finalized), so adding
  a key later the same day still captures the observation.
- **Opt-out:** `SNAPSHOT_EARLY_TRIGGER_ENABLED=false` restores the
  pre-2.14.3 anchoring behaviour exactly.

## Implementation

- `apps/worker/src/sync/snapshotTrigger.ts` —
  `maybeEnsureDailyCatalogSnapshot` with injectable deps; the real deps
  implement the atomic claim in raw SQL against `AppSetting`.
- Claim row: per-UTC-day `snapshot_ensure:YYYY-MM-DD` in `AppSetting`
  (global scope), value `{state: claimed|done, attemptId}`; lease TTL
  10 minutes (`SNAPSHOT_CLAIM_TTL_MS`).
- Wired into the scheduler tick next to `maybeRunDailyMaintenance`.
- Tests: hermetic unit suite with an in-memory atomic claim store
  (`apps/worker/tests/snapshot-trigger.test.ts`) and a real-PostgreSQL
  suite (`snapshot-trigger-db.test.ts`) proving same-process bursts,
  a 3-process race (exactly one enqueue), stale-claim steal,
  held-claim respect, steal-after-finalize rejection, and legacy-flag
  handling.

## Alternatives considered

- *Trigger on worker boot:* workers restart for many reasons (deploys,
  OOM, host maintenance); boot-triggering would need the same daily
  flag anyway and couples snapshot policy to process lifecycle. The
  tick-based check subsumes boot (first tick ≤60s after start).
- *Reset all `nextRunAt` anchors at deploy:* broader blast radius
  (every resource's cadence shifts; multi-user API bursts), for no
  benefit over the targeted catalog-only trigger.
- *Separate snapshot-only job:* would duplicate the catalog fetch
  (extra Torn calls) or require a new queue/handler — against the
  "same payload, zero marginal calls" design of Market Intelligence.
