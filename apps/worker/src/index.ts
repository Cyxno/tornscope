import { enqueueDueSyncs } from "./scheduler.js";
import { maybeRunDailyMaintenance } from "./maintenance.js";
import { maybeEnsureDailyCatalogSnapshot } from "./sync/snapshotTrigger.js";
import { maybeTopUpDemoData, assertNotificationLifecycleSchema, getPrismaClient } from "@tornscope/database";
import { evaluateNotifications } from "./notifications/engine.js";
import { evaluateAlerts } from "./alerts/engine.js";
import { runResourceSync } from "./sync/runner.js";
import { PROCESSOR_DEADLINE_GRACE_MS, SYNC_JOB_DEADLINE_MS, SyncDeadlineError, createPhaseTracker, withDeadline } from "./sync/deadline.js";
import { HEARTBEAT_TTL_SECONDS, WORKER_HEARTBEAT_KEY, runSchedulerTick } from "./scheduler-tick.js";
import { createFailedJobHandler } from "./failed-jobs.js";
import { FAILED_JOBS_KEY, parseFailedJobsSnapshot } from "@tornscope/shared";
import { env, logger } from "./env.js";
import { queueRedis } from "./redis.js";
import {
  createSchedulerQueue,
  createSchedulerWorker,
  createSyncQueue,
  createSyncWorker,
  registerSchedulerTick,
  type SyncJobData,
} from "./queues.js";

/**
 * Worker entry point.
 * - processes sync jobs (one at a time, politeness-limited)
 * - processes scheduler ticks that enqueue due resources per user
 * - writes a Redis heartbeat so the API can report worker health
 */

/** AUD-05: failed-jobs snapshot retention (refreshed on every final failure). */
const FAILED_JOBS_SNAPSHOT_TTL_SECONDS = 30 * 24 * 3600;

async function main(): Promise<void> {
  if (!env.databaseUrl) throw new Error("DATABASE_URL is required");
  // 2.10.2 (B4/F4): fail fast if the lifecycle migration was not applied.
  // Without this, ingest() silently swallows unknown-column errors and the
  // worker appears healthy while dropping every notification.
  await assertNotificationLifecycleSchema();
  // Never log credentials possibly embedded in the URL (redis://:pass@host).
  const sanitizedRedisUrl = (() => {
    try {
      const u = new URL(env.redisUrl);
      if (u.password) u.password = "«redacted»";
      if (u.username && u.username !== "") u.username = "«redacted»";
      return u.toString();
    } catch {
      return "«unparseable»";
    }
  })();
  logger.info({ redisUrl: sanitizedRedisUrl }, "starting tornscope worker");

  const syncQueue = createSyncQueue(env.redisUrl);
  const schedulerQueue = createSchedulerQueue(env.redisUrl);
  const redis = await queueRedis(syncQueue);

  // AUD-05 (I-2) + F-02: final-failure counter/listener for BOTH workers,
  // split by failure class. Retried attempts log at debug only; final
  // failures log as an error (stage job_failed_final, failureClass field)
  // and update the Redis snapshot the API health service surfaces.
  // Handled business failures COMPLETE in BullMQ (counted via the direct
  // processor call below, class "handled"); only technical processor
  // throws land in the BullMQ failed set (class "technical", via the
  // `failed` listeners). Replay for handled failures is the per-resource
  // retry from Sync Status (WS9 runbook AUD-56).
  const onJobFailed = createFailedJobHandler({
    persist: async (snapshot) => {
      await redis.set(FAILED_JOBS_KEY, JSON.stringify(snapshot), "EX", FAILED_JOBS_SNAPSHOT_TTL_SECONDS);
    },
  });
  // Review F7: resume the cumulative count from the persisted snapshot so
  // a worker restart does not reset the operator-visible DLQ counter.
  try {
    onJobFailed.hydrate(parseFailedJobsSnapshot(await redis.get(FAILED_JOBS_KEY)));
  } catch {
    // Best-effort boot hydration; the counter still works from zero.
  }

  const syncWorker = createSyncWorker(env.redisUrl, async (job) => {
    const data = job.data as SyncJobData;
    logger.info({ userId: data.userId, resource: data.resource, manual: data.manual === true, stage: "job_received" }, "sync job received");
    // Last-resort hard wrap: runResourceSync already enforces a deadline on
    // the handler, but this guard also covers the runner's own bookkeeping
    // (e.g. failure writes to a wedged DB) so the worker slot is ALWAYS
    // released. Rejecting here fails the job in BullMQ (attempts: 2).
    const outcome = await withDeadline(
      runResourceSync(data.userId, data.resource as never, { force: data.manual === true }),
      createPhaseTracker("runResourceSync"),
      SYNC_JOB_DEADLINE_MS + PROCESSOR_DEADLINE_GRACE_MS
    );
    if (!outcome.ok && !outcome.skipped) {
      // Job-level failure is already recorded in sync_state + sync_run.
      // A deadline hit is rethrown so BullMQ records the failure and runs
      // its single retry; other failures are not retried (API budget).
      logger.warn({ userId: data.userId, resource: data.resource, error: outcome.error, stage: "job_failed" }, "sync job failed");
      if (outcome.deadlineExceeded) throw new SyncDeadlineError("runResourceSync", SYNC_JOB_DEADLINE_MS);
      // Review F2 (AUD-05): handled failures COMPLETE in BullMQ (no retry
      // by design — outcome already recorded in sync_state/sync_run), so
      // the `failed` listener alone would never count the normal failure
      // class. Record it directly as a final failure WITHOUT throwing:
      // retry semantics stay exactly as designed above.
      void onJobFailed(
        {
          id: job.id,
          queueName: "tornscope-sync",
          attemptsMade: job.opts.attempts ?? 1,
          opts: job.opts,
          data: { userId: data.userId, resource: data.resource },
        },
        new Error(outcome.error ?? "sync job failed (handled)"),
        { failureClass: "handled" }
      );
    }
    return outcome;
  });

  syncWorker.on("stalled", (jobId) => logger.warn({ jobId }, "sync job stalled (lock lost, will be retried by BullMQ)"));
  syncWorker.on("error", (err) => logger.error({ err: (err as Error).message }, "sync worker error"));
  syncWorker.on("completed", (job) => logger.debug({ jobId: job.id }, "sync job completed"));
  syncWorker.on("failed", (job, err) => {
    if (job) void onJobFailed(job, err, { failureClass: "technical" });
  });

  // AUD-06 (I-3): the tick chain now runs under runSchedulerTick — hard
  // deadline like sync jobs, heartbeat written ONLY after a completed tick,
  // payload carries tick duration. (Step rationale as before: enqueue due
  // syncs → daily maintenance → early daily snapshot (2.14.3) → demo top-up
  // (self-throttled ≥6h) → notifications (self-throttled ≥2min) → alerts
  // (self-throttled ≥60s, same tick). Details in scheduler-tick.ts.)
  const schedulerWorker = createSchedulerWorker(env.redisUrl, async () => {
    await runSchedulerTick({
      enqueueDueSyncs: () => enqueueDueSyncs(syncQueue),
      runMaintenance: () => maybeRunDailyMaintenance(),
      ensureDailySnapshot: () => maybeEnsureDailyCatalogSnapshot(syncQueue),
      topUpDemoData: () => maybeTopUpDemoData(),
      evaluateNotifications: () => evaluateNotifications(),
      evaluateAlerts: () => evaluateAlerts(),
      writeHeartbeat: async (payload) => {
        await redis.set(WORKER_HEARTBEAT_KEY, payload, "EX", HEARTBEAT_TTL_SECONDS).catch((err: Error) =>
          logger.warn({ err: err.message }, "heartbeat write failed")
        );
      },
    });
  });
  schedulerWorker.on("error", (err) => logger.error({ err: (err as Error).message }, "scheduler worker error"));
  schedulerWorker.on("failed", (job, err) => {
    if (job) void onJobFailed(job, err, { failureClass: "technical" });
  });

  await registerSchedulerTick(schedulerQueue);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down worker");
    await Promise.allSettled([syncWorker.close(), schedulerWorker.close(), syncQueue.close(), schedulerQueue.close()]);
    // AUD-50: release the Prisma pool explicitly (see api entrypoint).
    await getPrismaClient().$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  logger.info("worker ready");
}

main().catch((err) => {
  logger.error({ err: (err as Error).stack ?? String(err) }, "worker crashed");
  process.exit(1);
});
