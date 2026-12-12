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

- **Bounded cost:** at most one extra Torn catalog call per day
  (flag-guarded; normally zero — the first user's natural anchor
  usually produces today's snapshot before/around the first tick
  anyway, after which the check short-circuits).
- **No new writer:** reuses `syncQueue.add(SYNC_JOB_NAME, …)` with the
  shared `buildSyncJobId` helper and the runner's claim/deadline
  machinery; the snapshot write path is untouched.
- **Failure isolation:** the whole check runs in try/catch on the
  scheduler tick; a Redis/DB failure logs and retries next tick. The
  attempted-flag is set only after a successful enqueue (or when today
  is already observed), so a failed enqueue does not silently skip the
  day; a crash between enqueue and flag can duplicate one catalog
  *call* at worst, never a snapshot row.
- **No credential = no-op:** without an active `ApiCredential` nothing
  is enqueued and the flag is deliberately **not** set, so adding a key
  later the same day still captures the observation.
- **Opt-out:** `SNAPSHOT_EARLY_TRIGGER_ENABLED=false` restores the
  pre-2.14.3 anchoring behaviour exactly.

## Implementation

- `apps/worker/src/sync/snapshotTrigger.ts` — pure decision
  (`shouldEnsureDailyCatalogSnapshot`) + `maybeEnsureDailyCatalogSnapshot`
  with injectable deps (unit-tested without DB/Redis in
  `apps/worker/tests/snapshot-trigger.test.ts`).
- Flag: per-UTC-day DB setting `snapshot_ensure:YYYY-MM-DD`.
- Wired into the scheduler tick next to `maybeRunDailyMaintenance`
  (same self-throttling daily pattern).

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
