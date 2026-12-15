# Runbook: DLQ — final job failures and replay (AUD-05, semantics F-02)

## Symptom

- System page (owner profile) shows `sync.queue.finalFailedJobs > 0` and/or
  `lastFinalFailureAt` set (`queueVisible: true`; non-owner profiles see
  withheld counts). When the worker snapshot carries the split,
  `finalFailedHandledJobs` / `finalFailedTechnicalJobs` break the total
  down by failure class (see below).
- Worker logs contain a `job_failed_final` error line with a
  `failureClass` field (`handled` or `technical`).

## How it works — two failure classes (F-02)

Every sync job runs with `attempts: 2` (one retry after a fixed 60 s
backoff) via the shared queue factory in `packages/shared/src/queues.ts`
(AUD-04). Final failures come in two classes that must not be conflated:

1. **Handled business failures** (`failureClass: "handled"`): the
   processor (`apps/worker/src/index.ts`) records the sync outcome
   (`ok:false`) in `sync_state`/`sync_run` and RETURNS it — the BullMQ
   job **completes** (no retry, by design: the next attempt is
   schedule-driven via `nextRunAt`). The processor calls the
   failed-jobs handler directly so the failure is counted. These jobs
   are **not** in the BullMQ failed set; their evidence lives in
   `sync_state`/`sync_run` and the retained completed-job record
   (`removeOnComplete: { count: 500 }`).
2. **Technical BullMQ failures** (`failureClass: "technical"`): the
   processor **threw** (hard-deadline path) and BullMQ exhausted its
   attempts, so the job lands in the BullMQ **failed set**
   (`removeOnFail: { count: 500 }`) and the worker's `failed` event
   routes it to the same handler.

The handler (`apps/worker/src/failed-jobs.ts`) logs retries at debug
level and treats only attempts-exhausted failures as FINAL: structured
error log + cumulative snapshot in Redis key
`tornscope:worker:failed-jobs` (`{count, lastFailedAt, lastError,
handledCount, technicalCount}`; buckets are null on pre-F-02 legacy
snapshots), surfaced by `GET /api/system/health` as `finalFailedJobs` /
`lastFinalFailureAt` (+ split fields when present). There is
deliberately **no auto-replay** — a repeatedly failing sync must stay
visible, not loop against the Torn API.

## Checks

1. Confirm the signal (owner profile): System page queue section, or
   `GET /api/system/health` → `sync.queue.finalFailedJobs`,
   `lastFinalFailureAt`, `finalFailedHandledJobs`,
   `finalFailedTechnicalJobs`.
2. Read the cause:
   `docker compose logs worker | grep job_failed_final`
   (contains `userId`, `resource`, `attemptsMade`, `failureClass`,
   `error`, `jobId`).
3. Inspect the **technical** failed set size (handled failures are not
   here — an empty/zero set with `finalFailedJobs > 0` usually means the
   failures were handled business failures):
   `docker compose exec redis redis-cli ZCARD bull:tornscope-sync:failed`
4. Per-resource state: Sync Status page (operational state, last error kind)
   or `GET /api/sync/health`.

## Replay (in order of preference)

1. **Per-resource retry (safest; the only path for handled failures):**
   Sync Status → "Retry now" for the affected resource
   (`POST /api/sync/retry`). Cursor-safe: retries never reset cursors or
   history; the claim lock prevents overlap; parked
   (`capability_denied`) resources refuse manual retry — fix the API key
   permission first.
2. **Requeue one technical failed job from the BullMQ failed set** (only
   if the per-resource path does not apply, e.g. the job data itself is
   needed; never for handled failures — they have no failed-set entry):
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
  messages — it is the per-job evidence for technical failures
  (retention 500). Handled failures' evidence is in `sync_run`.
