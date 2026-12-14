# Runbook: DLQ — final job failures and replay (AUD-05)

## Symptom

- System page (owner profile) shows `sync.queue.finalFailedJobs > 0` and/or
  `lastFinalFailureAt` set (`queueVisible: true`; non-owner profiles see
  withheld counts).
- Worker logs contain `job failed permanently (attempts exhausted)`
  (`stage: "job_failed_final"`).

## How it works

Every sync job runs with `attempts: 2` (one retry after a fixed 60 s
backoff) via the shared queue factory in `packages/shared/src/queues.ts`
(AUD-04). BullMQ fires `failed` on every failed attempt; the worker handler
(`apps/worker/src/failed-jobs.ts`) logs retries at debug level and treats
only attempts-exhausted failures as FINAL: structured error log + cumulative
snapshot in Redis key `tornscope:worker:failed-jobs`
(`{count, lastFailedAt, lastError}`), surfaced by
`GET /api/system/health` as `finalFailedJobs` / `lastFinalFailureAt`.

The BullMQ **failed set is the dead-letter retention**
(`removeOnFail: { count: 500 }`): final-failed jobs stay there until 500
newer failures push them out. There is deliberately **no auto-replay** — a
permanently failing job must stay visible, not loop against the Torn API.

## Checks

1. Confirm the signal (owner profile): System page queue section, or
   `GET /api/system/health` → `sync.queue.finalFailedJobs`,
   `lastFinalFailureAt`.
2. Read the cause:
   `docker compose logs worker | grep job_failed_final`
   (contains `userId`, `resource`, `attemptsMade`, `error`, `jobId`).
3. Inspect the failed set size:
   `docker compose exec redis redis-cli ZCARD bull:tornscope-sync:failed`
4. Per-resource state: Sync Status page (operational state, last error kind)
   or `GET /api/sync/health`.

## Replay (in order of preference)

1. **Per-resource retry (safest):** Sync Status → "Retry now" for the
   affected resource (`POST /api/sync/retry`). Cursor-safe: retries never
   reset cursors or history; the claim lock prevents overlap; parked
   (`capability_denied`) resources refuse manual retry — fix the API key
   permission first.
2. **Requeue one failed job from the failed set** (only if the per-resource
   path does not apply, e.g. the job data itself is needed):
   ```bash
   # list failed job ids (oldest first):
   docker compose exec redis redis-cli ZRANGE bull:tornscope-sync:failed 0 -1
   # replay exactly one, after checking its data (userId/resource):
   docker compose exec worker node -e "
     const { Queue } = require('bullmq');
     (async () => {
       const q = new Queue('tornscope-sync', { connection: { url: process.env.REDIS_URL } });
       const job = await q.getJob(process.argv[1]);
       console.log(job?.data, job?.opts?.attemptsMade);
       await job?.retry();
       await q.close();
     })();
   " <jobId>
   ```
   (Worker image has no interactive shell guarantees everywhere; running the
   snippet from any host with `redis` reachable via `REDIS_URL` works too.)

## Verification

- Worker logs: the retried/replayed job completes, or fails again with a NEW
  `job_failed_final` (then the cause is still present — fix the cause, do
  not keep replaying).
- `finalFailedJobs` is cumulative-since-snapshot-creation; it does not reset
  on success. Judge recovery by `lastFinalFailureAt` stopping to advance,
  plus the resource returning to `caught_up` on Sync Status.

## Do not

- Do not bulk-retry the whole failed set: a systemic cause (bad key,
  Torn outage, schema error) would hammer the Torn API (100 req/min cap).
- Do not delete the failed set as "cleanup" before recording the error
  messages — it is the only per-job evidence (retention 500).
