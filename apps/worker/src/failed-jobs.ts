import type { FailedJobsSnapshot, FinalFailureClass } from "@tornscope/shared";
import { EMPTY_FAILED_JOBS_SNAPSHOT } from "@tornscope/shared";
import { logger } from "./env.js";

/**
 * Final-failure handling for sync jobs (AUD-05/I-2, semantics corrected in
 * the P2 reliability release, F-02).
 *
 * Two failure classes reach this module and must never be conflated in
 * logs or metrics:
 *
 * 1. HANDLED business failures: the processor catches the sync outcome
 *    (`ok:false`) and RETURNS it — the BullMQ job COMPLETES (no retry, by
 *    design: the outcome is already recorded in sync_state/sync_run). The
 *    processor calls this handler directly with the synthetic
 *    attemptsMade==attempts shape so the failure is counted. These jobs
 *    are NOT in the BullMQ failed set; replay is the per-resource retry
 *    from Sync Status (WS9 runbook AUD-56).
 * 2. TECHNICAL BullMQ failures: the processor THREW (hard deadline path)
 *    and BullMQ exhausted its attempts — the job lands in the BullMQ
 *    failed set (retention per shared removeOnFail policy) and the
 *    worker's `failed` event routes here.
 *
 * Either way the handler distinguishes retries (`attemptsMade < attempts`
 * → debug log only) from FINAL failures (→ structured error log +
 * cumulative counters persisted to Redis, split by class, where the API
 * system-health service surfaces them). This module deliberately does not
 * auto-replay — a repeatedly failing sync must stay visible, not loop.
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

export interface FailedJobCallOpts {
  /**
   * Queue-level fate of this failure (F-02): "handled" for processor-
   * returned business failures (job completed in BullMQ), "technical" for
   * processor-thrown failures seen via the `failed` event. Defaults to
   * "technical" (the failed-event shape) when omitted.
   */
  failureClass?: FinalFailureClass;
}

export interface FailedJobHandler {
  (job: FailedJobLike, err: unknown, opts?: FailedJobCallOpts): Promise<FailedJobsSnapshot>;
  snapshot(): FailedJobsSnapshot;
  /** Adopt a previously persisted snapshot at boot (review F7: without
   *  this the counter resets to 0 on every restart and the first new
   *  failure overwrites the historical count with 1). Monotonic: never
   *  lowers the current count. */
  hydrate(snapshot: FailedJobsSnapshot): void;
}

export function createFailedJobHandler(deps: FailedJobHandlerDeps): FailedJobHandler {
  const now = deps.now ?? Date.now;
  // Buckets start UNKNOWN (null), not zero (m3): hydrating a legacy
  // pre-split snapshot must never fabricate a known-zero split. A bucket
  // becomes a number when its class is first recorded after the split.
  let current: FailedJobsSnapshot = { ...EMPTY_FAILED_JOBS_SNAPSHOT, handledCount: null, technicalCount: null };
  // Review F7: serialize persists so rapidly successive failures cannot
  // complete out of order and let an older snapshot win in Redis.
  let persistChain: Promise<void> = Promise.resolve();

  const handler = (async (job: FailedJobLike, err: unknown, callOpts?: FailedJobCallOpts): Promise<FailedJobsSnapshot> => {
    const message = err instanceof Error ? err.message : String(err ?? "unknown error");
    if (!isFinalFailure(job)) {
      // BullMQ retries this job after backoff — visible in logs, not a final failure.
      logger.debug(
        { jobId: job.id, queue: job.queueName, userId: job.data?.userId, resource: job.data?.resource, attemptsMade: job.attemptsMade, attempts: job.opts?.attempts ?? 1, error: message, stage: "job_failed_retrying" },
        "job failed; BullMQ will retry"
      );
      return current;
    }

    const failureClass: FinalFailureClass = callOpts?.failureClass ?? "technical";
    current = {
      count: current.count + 1,
      lastFailedAt: Math.floor(now() / 1000),
      lastError: message.slice(0, 300),
      // Split buckets count failures since the split landed (F-02); only
      // the recorded class's bucket moves — the other stays null (unknown)
      // until its class is first observed, so legacy totals are never
      // silently re-attributed (m3).
      handledCount: failureClass === "handled" ? (current.handledCount ?? 0) + 1 : current.handledCount,
      technicalCount: failureClass === "technical" ? (current.technicalCount ?? 0) + 1 : current.technicalCount,
    };
    // Structured operator-visible final-failure signal. The job data
    // identifiers are already logged throughout the sync pipeline; the
    // Redis snapshot and health DTO stay aggregate-only (no userIds).
    // Wording mirrors the actual BullMQ fate per class (F-02) — handled
    // failures completed in BullMQ and are NOT in the failed set.
    logger.error(
      {
        jobId: job.id,
        queue: job.queueName,
        userId: job.data?.userId,
        resource: job.data?.resource,
        attemptsMade: job.attemptsMade,
        failureClass,
        finalFailedCount: current.count,
        handledCount: current.handledCount,
        technicalCount: current.technicalCount,
        error: current.lastError,
        stage: "job_failed_final",
      },
      failureClass === "handled"
        ? "sync failure recorded as final handled failure (job completed in BullMQ; outcome in sync_state/sync_run — not held in the BullMQ failed set)"
        : "job failed finally in BullMQ (attempts exhausted); outcome in sync_state/sync_run, job held per failed-set retention policy"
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
    if (snapshot.count <= current.count) return;
    // Monotonic merge (F-02): adopt the larger total, keep per-class maxima
    // so a legacy snapshot (null buckets) never erases recorded splits.
    current = {
      ...snapshot,
      count: snapshot.count,
      handledCount:
        snapshot.handledCount === null && current.handledCount === null
          ? null
          : Math.max(snapshot.handledCount ?? 0, current.handledCount ?? 0),
      technicalCount:
        snapshot.technicalCount === null && current.technicalCount === null
          ? null
          : Math.max(snapshot.technicalCount ?? 0, current.technicalCount ?? 0),
    };
  };
  return handler;
}
