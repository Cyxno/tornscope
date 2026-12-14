# Runbook: Redis loss recovery (AUD-07)

## Background (current truth)

All Compose variants run Redis with AOF persistence on a durable volume:
`redis-server --save "" --appendonly yes --appendfsync everysec` (RDB off;
the append-only file is the durability mechanism) — `redis-data:/data` in
`docker-compose.yml`, host-directory binds under `/mnt/user/appdata/...`
(dev) and `/mnt/cache/appdata/...` (Unraid). A plain Redis/container
restart therefore no longer loses queued jobs. This runbook covers the
remaining case: the Redis **data itself is lost** (volume deleted, host
disk failure, `docker compose down -v`).

## What is lost, what survives

| Lost with Redis | Survives in PostgreSQL |
|---|---|
| Waiting/delayed/repeatable BullMQ jobs (incl. the scheduler repeatable tick) | All collected history, SyncState cursors/`nextRunAt`, incidents |
| In-flight job payloads (DB run may stay `running`) | Companion tokens, alert/notification state |
| Worker heartbeat key, failed-jobs snapshot | Rate-limit buckets (in-memory anyway) |

## Recovery procedure

1. **Restore Redis if possible first** (host backup of the Redis data
   directory/AOF). Only proceed with the rebuild below if the data is gone.
2. Start the stack: `docker compose up -d`. The worker re-registers the
   scheduler repeatable tick on boot (`registerSchedulerTick`).
3. **Scheduler rebuilds due work:** `enqueueDueSyncs` advances `nextRunAt`
   only after a successful queue add (enqueue-first), so every resource
   whose `nextRunAt` is past becomes due on the next tick(s) and is
   enqueued again — cursors are untouched, replay is idempotent (insert dedup).
4. **In-flight runs:** a DB `running` run whose job vanished has a stale
   heartbeat; after `RUNNING_STALE_AFTER_SECONDS` (15 min) it reads as
   `stale_running` and the scheduler orphan-recovery re-enqueues it,
   writing a `recovered` SyncRun (`worker_interrupted`). Wait one stale
   window; do not reset cursors by hand.
5. **Delayed work** (pending retries with future `nextRunAt`): becomes due
   at its `nextRunAt` and is picked up by step 3 — it may run earlier than
   the lost backoff intended; that is acceptable (schedule-level retry
   ladders still apply on failure).
6. **Manual urgency:** for a specific resource, Sync Status → "Retry now"
   (`POST /api/sync/retry`, 30 s cooldown, refuses running/parked) or
   "Sync now" — never reset cursors to "catch up faster"; the bounded
   pagination walks catch up safely.

## Verification

- `docker compose exec redis redis-cli INFO persistence` → `aof_enabled:1`;
  `LASTSAVE`/`aof_last_bgrewrite_status` sane after some traffic.
- Worker heartbeat key returns within one tick (≤ 60 s after worker boot):
  `docker compose exec redis redis-cli GET tornscope:worker:heartbeat`
  (JSON `{"at":…,"durationMs":…}`).
- `/api/ready` reports worker ok; Sync Status resources move to
  `running`/`caught_up` without cursor resets; no mass `stale_running`.

## Prevention

- Never `docker compose down -v` on a production stack (it deletes
  `postgres-data` too).
- Include the Redis data directory in host backups alongside PostgreSQL
  (see [BACKUP.md](../BACKUP.md)); the AOF is small next to the database.
