import type { FailedJobsSnapshot } from "@tornscope/shared";
import { EMPTY_FAILED_JOBS_SNAPSHOT } from "@tornscope/shared";
import { logger } from "./env.js";

/**
 * Final-failure handling for BullMQ jobs (AUD-05/I-2).
 *
 * Before this module, NOTHING listened to job failures: a job that exhausted
 * its attempts landed in the BullMQ failed set (retention cap 500) with no
 * log emphasis, no counter and no operator signal — the only recovery path
 * was noticing a failed resource in the UI and retrying per-resource.
 *
 * Design (smallest safe): attach ONE handler to each worker's `failed`
 * event. BullMQ fires `failed` on EVERY failed attempt, so the handler
 * distinguishes retries (`attemptsMade < attempts` → debug log only) from
 * FINAL failures (attempts exhausted → structured error log + cumulative
 * counter persisted to Redis, where the API system-health service surfaces
 * `sync.queue.finalFailedJobs`/`lastFinalFailureAt`).
 *
 * The failed set itself (removeOnFail count 500 in the shared factory
 * defaults) remains the dead-letter retention; replay is the documented
 * operator procedure (WS9 runbook AUD-56): per-resource retry from Sync
 * Status, or requeue from the failed set. This module deliberately does not
 * auto-replay — a permanently failing job must stay visible, not loop.
 */

export interface FailedJobLike {
  id?: string;
  queueName?: string;
  attemptsMade: number;
  opts?: { attempts?: number };
  data?: { userId?: string; resource?: string };
}

/** A failure is FINAL once BullMQ will not retry it (attempts exhausted). */
export function isFinalFailure(job: FailedJobLike): boolean {
  const attempts = job.opts?.attempts ?? 1;
  return job.attemptsMade >= attempts;
}

export interface FailedJobHandlerDeps {
  /** Persist the snapshot (Redis in production); failures here never throw. */
  persist: (snapshot: FailedJobsSnapshot) => Promise<void>;
  now?: () => number;
}

export interface FailedJobHandler {
  (job: FailedJobLike, err: unknown): Promise<FailedJobsSnapshot>;
  snapshot(): FailedJobsSnapshot;
  /** Adopt a previously persisted snapshot at boot (review F7: without
   *  this the counter resets to 0 on every restart and the first new
   *  failure overwrites the historical count with 1). Monotonic: never
   *  lowers the current count. */
  hydrate(snapshot: FailedJobsSnapshot): void;
}

export function createFailedJobHandler(deps: FailedJobHandlerDeps): FailedJobHandler {
  const now = deps.now ?? Date.now;
  let current: FailedJobsSnapshot = { ...EMPTY_FAILED_JOBS_SNAPSHOT };
  // Review F7: serialize persists so rapidly successive failures cannot
  // complete out of order and let an older snapshot win in Redis.
  let persistChain: Promise<void> = Promise.resolve();

  const handler = (async (job: FailedJobLike, err: unknown): Promise<FailedJobsSnapshot> => {
    const message = err instanceof Error ? err.message : String(err ?? "unknown error");
    if (!isFinalFailure(job)) {
      // BullMQ retries this job after backoff — visible in logs, not a DLQ event.
      logger.debug(
        { jobId: job.id, queue: job.queueName, userId: job.data?.userId, resource: job.data?.resource, attemptsMade: job.attemptsMade, attempts: job.opts?.attempts ?? 1, error: message, stage: "job_failed_retrying" },
        "job failed; BullMQ will retry"
      );
      return current;
    }

    current = {
      count: current.count + 1,
      lastFailedAt: Math.floor(now() / 1000),
      lastError: message.slice(0, 300),
    };
    // Structured operator-visible DLQ signal. The job data identifiers are
    // already logged throughout the sync pipeline; the Redis snapshot and
    // health DTO stay aggregate-only (no userIds).
    logger.error(
      {
        jobId: job.id,
        queue: job.queueName,
        userId: job.data?.userId,
        resource: job.data?.resource,
        attemptsMade: job.attemptsMade,
        finalFailedCount: current.count,
        error: current.lastError,
        stage: "job_failed_final",
      },
      "job failed permanently (attempts exhausted); retained in BullMQ failed set for replay"
    );
    const snapshotToPersist = { ...current };
    persistChain = persistChain
      .then(() => deps.persist(snapshotToPersist))
      .catch((persistErr) => {
        // The counter is best-effort telemetry: a Redis hiccup must never
        // break the worker's event path (BullMQ would log this as unhandled).
        logger.warn({ err: persistErr instanceof Error ? persistErr.message : String(persistErr) }, "failed-jobs snapshot persist failed");
      });
    await persistChain;
    return current;
  }) as FailedJobHandler;

  handler.snapshot = (): FailedJobsSnapshot => ({ ...current });
  handler.hydrate = (snapshot: FailedJobsSnapshot): void => {
    if (snapshot.count > current.count) current = { ...snapshot };
  };
  return handler;
}
