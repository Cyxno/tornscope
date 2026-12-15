/**
 * Shared bounded-concurrency pool (AUD-21, 2.17.0).
 *
 * Extracted mechanically from scheduler.ts so the scheduler tick, the
 * proactive-alerts engine and the notifications engine all process
 * per-user work with the same pool semantics: at most `limit`
 * invocations in flight, results in input order, Promise.allSettled
 * isolation (one item's failure never aborts the others). Scheduler.ts
 * re-exports `mapWithConcurrency`/`Settled` for compatibility with its
 * existing importers and tests.
 *
 * Per-user work in every consumer touches only that user's rows (plus
 * in-memory throttle maps whose set/get segments are synchronous), so
 * cross-user parallelism is safe; per-user try/catch isolation is
 * preserved by the consumers themselves.
 */

export type Settled<T> = { status: "fulfilled"; value: T } | { status: "rejected"; reason: unknown };

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<Array<Settled<R>>> {
  const results: Array<Settled<R>> = new Array(items.length);
  const laneCount = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = { status: "fulfilled", value: await fn(items[index]!, index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: laneCount }, () => lane()));
  return results;
}

/**
 * Env clamp following the scheduler pattern: default 8, clamped to
 * 1..32, rounded. Missing/invalid values degrade to the default.
 * Consumers pass their own env var first and fall back to
 * SCHEDULER_USER_CONCURRENCY, e.g.
 * `resolveBoundedConcurrency(process.env.ALERTS_USER_CONCURRENCY ?? process.env.SCHEDULER_USER_CONCURRENCY)`.
 */
export function resolveBoundedConcurrency(raw: string | undefined): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && raw !== undefined && raw !== "" ? Math.min(32, Math.max(1, Math.round(parsed))) : 8;
}
