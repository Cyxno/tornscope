/**
 * Hard per-job deadline.
 *
 * The Torn API client bounds every HTTP round-trip (AbortSignal.timeout) and
 * every pagination walk is page-capped, but Prisma has NO statement timeout:
 * a half-open connection (network blip) can leave a DB await pending forever.
 * A never-settling processor promise keeps renewing its BullMQ lock (timers
 * still run), so the stalled checker never fires and one hung job blocked the
 * concurrency=1 sync queue for 18h (2026-09-24). This deadline guarantees the
 * worker always releases the slot: timeout => job fails (and retries), queue
 * continues.
 */

/** Default 15 min — the slowest legit sync ever recorded is ~3.5 min (money_logs backfill). */
export const SYNC_JOB_DEADLINE_MS = Math.max(60_000, Number(process.env.SYNC_JOB_DEADLINE_MS ?? 15 * 60_000));

/** Extra grace for the last-resort processor-level wrap (runner bookkeeping after deadline). */
export const PROCESSOR_DEADLINE_GRACE_MS = 2 * 60_000;

export class SyncDeadlineError extends Error {
  constructor(
    /** Where the run was when the deadline fired (last phase entered). */
    readonly phase: string,
    readonly elapsedMs: number
  ) {
    super(`sync job deadline exceeded after ${Math.round(elapsedMs / 1000)}s while in phase "${phase}"`);
    this.name = "SyncDeadlineError";
  }
}

/**
 * Thrown by handler checkpoints (`throwIfAborted`) once the hard deadline
 * has fired. The runner has already lost the race at that point, so this
 * error only stops the zombie handler — it is never bookkept as a result.
 */
export class SyncAbortedError extends Error {
  constructor() {
    super("sync aborted: hard deadline exceeded (zombie handler stopped at checkpoint)");
    this.name = "AbortError";
  }
}

/**
 * Cooperative zombie stop (AUD-20/I-5). Handlers call this at page/category/
 * sub-step boundaries; once the deadline's AbortController has fired, the
 * handler unwinds instead of fetching more Torn pages and writing rows next
 * to the retry attempt. In-flight single awaits cannot be cancelled (Prisma
 * has no AbortSignal; the Torn client bounds each HTTP round-trip itself),
 * so the zombie is bounded to at most one in-flight page/batch — and ingest
 * writes are idempotent, so that remainder stays safe.
 */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SyncAbortedError();
}

/** Mutable current-phase marker; safe here because the sync worker runs jobs one at a time. */
export interface PhaseTracker {
  phase: string;
}

export function createPhaseTracker(initial: string): PhaseTracker {
  return { phase: initial };
}

/**
 * Reject with SyncDeadlineError if `promise` has not settled within `ms`.
 * The losing branch keeps running in the background (nothing to cancel
 * safely); the deadline only guarantees the worker stops WAITING on it.
 *
 * AUD-20: when `opts.controller` is supplied it is aborted the moment the
 * deadline fires, so cooperative handlers can stop at their next checkpoint
 * (`throwIfAborted`) instead of running to completion as zombies. The abort
 * also happens on the timeout path only — a settled-in-time run leaves the
 * signal untouched.
 */
export function withDeadline<T>(
  promise: Promise<T>,
  tracker: PhaseTracker,
  ms: number,
  opts: { controller?: AbortController } = {}
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const startedAt = Date.now();
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      opts.controller?.abort();
      reject(new SyncDeadlineError(tracker.phase, Date.now() - startedAt));
    }, ms);
  });
  // A late SyncDeadlineError after the winner settled must never crash the
  // process: drop it on the floor.
  timeout.catch(() => undefined);
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    timeout,
  ]) as Promise<T>;
}
