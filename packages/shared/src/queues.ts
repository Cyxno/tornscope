/**
 * Centralized BullMQ queue configuration — the single source of truth for
 * queue names, job names and job ids, shared by the API (producer) and the
 * worker (consumer).
 *
 * History: job ids used to embed ":" separators ("sync:<user>:<resource>"),
 * which BullMQ rejects ("Custom Id cannot contain :"), so NO sync job was ever
 * accepted and the first-run flow hung on "Initial sync queued" forever. All
 * producers must build ids through the helpers below.
 *
 * AUD-04 (I-1): retry/retention defaults also live here. The worker queue
 * used to define attempts/backoff/retention while the API producer built
 * `new Queue(SYNC_QUEUE, { connection })` with no `defaultJobOptions` and
 * every `add()` sent only `{ jobId }` — manual/init/backfill jobs silently
 * missed the retry policy. Both apps now construct their Queue through
 * `createSyncQueueOptions` below, and API producers pass
 * `buildSyncJobOptions(jobId)` to `add()` so the policy is explicit at the
 * call site as well. `@tornscope/shared` deliberately stays dependency-free
 * (no bullmq import): the factory returns plain options objects and each app
 * passes them to its own `new Queue(...)`.
 */

export const SYNC_QUEUE = "tornscope-sync";
export const SCHEDULER_QUEUE = "tornscope-scheduler";

export const SYNC_JOB_NAME = "sync-resource";
export const SCHEDULER_TICK_JOB_NAME = "tick";
export const SCHEDULER_TICK_JOB_ID = "scheduler-tick";

/**
 * The one sync-job policy every producer inherits: one retry after a fixed
 * 60s backoff (a sync must not hang forever; Torn pagination is bounded per
 * handler and the runner enforces a hard deadline — see worker deadline.ts),
 * and bounded completed/failed retention. The failed set holds only
 * TECHNICAL failures (processor threw); handled business failures complete
 * in BullMQ and are recorded in sync_state/sync_run (replay procedure:
 * WS9 runbook, AUD-56; classes distinguished since F-02).
 */
export const SYNC_DEFAULT_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: "fixed", delay: 60_000 },
  removeOnComplete: { count: 500 },
  removeOnFail: { count: 500 },
} as const;

/** Minimal connection shape both apps pass to BullMQ (`{ url }` ioredis shorthand). */
export interface SyncQueueConnection {
  url: string;
}

export interface SyncQueueFactoryOptions {
  connection: SyncQueueConnection;
  defaultJobOptions: typeof SYNC_DEFAULT_JOB_OPTIONS;
}

/**
 * AUD-04 shared queue factory: build the BullMQ Queue options for the sync
 * queue. Worker and API MUST both construct their Queue with this — never
 * hand-roll `{ connection }` again (that divergence was I-1).
 */
export function createSyncQueueOptions(connection: SyncQueueConnection): SyncQueueFactoryOptions {
  return { connection, defaultJobOptions: SYNC_DEFAULT_JOB_OPTIONS };
}

/**
 * Per-`add()` options for API producers: the shared retry/retention policy
 * plus the caller-built job id. Spreading the defaults explicitly keeps the
 * policy correct even if a queue instance is ever constructed elsewhere.
 */
export function buildSyncJobOptions(jobId: string): { jobId: string } & typeof SYNC_DEFAULT_JOB_OPTIONS {
  return { jobId, ...SYNC_DEFAULT_JOB_OPTIONS };
}

export interface SyncJobData {
  userId: string;
  resource: string;
  manual?: boolean;
}

/**
 * BullMQ custom job ids may not contain ":". Use "." separators and keep ids
 * unique per attempt (the trailing timestamp makes retries distinct).
 */
export function buildSyncJobId(userId: string, resource: string, attempt: string | number): string {
  return `sync.${userId}.${resource}.${attempt}`;
}

/** Parse a sync job id back into its parts (null when not a sync id). */
export function parseSyncJobId(jobId: string): { userId: string; resource: string; attempt: string } | null {
  const parts = jobId.split(".");
  if (parts.length !== 4 || parts[0] !== "sync") return null;
  return { userId: parts[1] ?? "", resource: parts[2] ?? "", attempt: parts[3] ?? "" };
}

/* -------------------------------------------------------------------------- */
/* AUD-05 (I-2): final-failure snapshot shared worker -> API health          */
/* -------------------------------------------------------------------------- */

/**
 * Redis key holding the worker's final-failure snapshot (JSON). The worker
 * overwrites it on every recorded final sync failure — both handled
 * business failures (processor returns an outcome; the BullMQ job
 * COMPLETES) and technical BullMQ failures (attempts exhausted via throw);
 * the API system-health service reads it through
 * `parseFailedJobsSnapshot`. No user/resource identifiers: the health
 * payload is aggregate-only. (F-02: the two failure classes are counted
 * separately so the snapshot never implies handled failures sit in the
 * BullMQ failed set.)
 */
export const FAILED_JOBS_KEY = "tornscope:worker:failed-jobs";

/** Which queue-level fate a recorded final failure had (F-02). */
export type FinalFailureClass = "handled" | "technical";

export interface FailedJobsSnapshot {
  /** Cumulative final failures recorded since the snapshot was created. */
  count: number;
  /** Epoch seconds of the most recent final failure (null when none). */
  lastFailedAt: number | null;
  /** Last final failure's error message, truncated (null when none). */
  lastError: string | null;
  /**
   * Final failures the processor handled as business outcomes (job
   * completed in BullMQ with an ok:false return value). Counts failures
   * recorded since the split was introduced; null on legacy snapshots
   * written before the split (their failures remain only in `count`).
   */
  handledCount: number | null;
  /**
   * Final failures that were technical BullMQ failures (processor threw,
   * attempts exhausted; job held in the BullMQ failed set per queue
   * policy). Same legacy semantics as `handledCount`.
   */
  technicalCount: number | null;
}

export const EMPTY_FAILED_JOBS_SNAPSHOT: FailedJobsSnapshot = {
  count: 0,
  lastFailedAt: null,
  lastError: null,
  handledCount: 0,
  technicalCount: 0,
};

function parseCountBucket(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/** Defensive parse of the Redis snapshot: any garbage degrades to the zero snapshot. */
export function parseFailedJobsSnapshot(raw: string | null | undefined): FailedJobsSnapshot {
  if (!raw) return { ...EMPTY_FAILED_JOBS_SNAPSHOT };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      count: typeof parsed.count === "number" && Number.isFinite(parsed.count) && parsed.count >= 0 ? Math.floor(parsed.count) : 0,
      lastFailedAt:
        typeof parsed.lastFailedAt === "number" && Number.isFinite(parsed.lastFailedAt) && parsed.lastFailedAt > 0
          ? Math.floor(parsed.lastFailedAt)
          : null,
      lastError: typeof parsed.lastError === "string" && parsed.lastError !== "" ? parsed.lastError.slice(0, 300) : null,
      handledCount: parseCountBucket(parsed.handledCount),
      technicalCount: parseCountBucket(parsed.technicalCount),
    };
  } catch {
    return { ...EMPTY_FAILED_JOBS_SNAPSHOT };
  }
}
