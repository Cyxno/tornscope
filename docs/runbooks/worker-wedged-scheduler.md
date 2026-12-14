# Runbook: Worker heartbeat alive but scheduler wedged (AUD-06)

## Symptom

Any of: Sync Status resources stuck `delayed`/`stale_running`; `/api/ready`
worker check failing or flapping; System page worker `heartbeatAgeSeconds`
climbing; worker logs show scheduler-tick failures.

## How the signals work now (post-AUD-06 — read this first)

- The scheduler tick chain (enqueue due syncs → maintenance → daily
  snapshot → demo top-up → notifications → alerts) runs under a **hard
  240 s deadline** (`SCHEDULER_TICK_DEADLINE_MS`, floor 60 s;
  `apps/worker/src/scheduler-tick.ts`). A wedged step fails the tick job
  (`SyncDeadlineError … while in phase "scheduler_tick:<step>"`) instead
  of blocking forever.
- The Redis heartbeat (`tornscope:worker:heartbeat`, JSON
  `{"at": <epoch ms>, "durationMs": <n>}`, TTL 180 s) is written **only
  after a completed tick**. There is no timer-written heartbeat anymore —
  so a *fresh* heartbeat proves ticks complete, and a wedged tick makes
  the heartbeat age out within ~3 min. If you see a fresh heartbeat yet
  nothing progresses, the tick completes but a step inside it is silently
  no-oping (check step logs below).
- `lastTickDurationMs` in system health = duration of the last completed
  tick; a rising trend toward 240 s means a step is degrading.

Historic note: pre-AUD-06 a 60 s `setInterval` wrote the heartbeat
regardless, masking an 18 h wedge (2026-09-24 incident, see
`apps/worker/src/sync/deadline.ts` header).

## Checks (in order)

1. Heartbeat payload + age:
   `docker compose exec redis redis-cli GET tornscope:worker:heartbeat`
   and `TTL tornscope:worker:heartbeat`.
2. Tick failures: `docker compose logs worker | grep -i "scheduler_tick\|deadline"`.
   The phase in the error names the wedged step
   (`enqueue_due_syncs`, `daily_maintenance`, `daily_catalog_snapshot`,
   `demo_topup`, `notifications`, `alerts`).
3. Scheduler queue: failed/waiting counts
   (`ZCARD bull:tornscope-scheduler:failed`), and whether `tick` repeatable
   jobs are being produced at all (missing repeatable = Redis loss, see
   [redis-loss-recovery.md](redis-loss-recovery.md)).
4. Sync queue backlog: `GET /api/system/health` (owner) →
   `sync.queue.waiting/active/delayed`. A growing `waiting` with healthy
   ticks points at the sync worker (concurrency 1 + 15 min job deadline),
   not the scheduler.

## Actions

- **Tick deadline exceeded in one step:** the tick already failed safely;
  BullMQ retry policy for the scheduler queue applies. Fix the step's
  cause (most often DB/Redis reachability or a Torn-side slowness inside
  `enqueueDueSyncs`), then restart the worker if the step holds a wedged
  in-flight await: `docker compose restart worker`. The deadline aborts
  cooperative checkpoints; a single hung Prisma await can still outlive
  its tick — a restart is the deterministic release.
- **Heartbeat fresh but resources delayed:** ticks complete; inspect the
  enqueue step (logs around `enqueue_due_syncs`) and SyncState `nextRunAt`
  values. Resources are only enqueued when due — check frequencies/grace
  in [SYNC-RELIABILITY.md](../SYNC-RELIABILITY.md) before forcing retries.
- **Heartbeat missing entirely:** worker process down or Redis unreachable
  from the worker (`docker compose logs worker`, `redis-cli ping` from the
  worker network). `/api/ready` worker check keys off this heartbeat.

## Verification

- New heartbeat payloads every tick (≤ 60 s cadence) with stable
  `durationMs` well below 240 s; `heartbeatAgeSeconds` small on the System
  page; resources leave `delayed`/`stale_running` (orphan recovery writes
  `recovered` incidents); no new deadline errors in logs.
