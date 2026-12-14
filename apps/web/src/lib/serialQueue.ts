/**
 * Serial task queue (AUD-33 / G-3).
 *
 * Notification-preference toggles each POST a slice of the preferences
 * object built from the last known state. Fired concurrently, two quick
 * toggles both built their payload from the same stale snapshot and the
 * last finisher silently overwrote the first change server-side.
 *
 * Routing every preference mutation through this queue serializes them:
 * task N+1 only starts after task N settled (successfully or not), so it
 * reads the state task N applied. Each caller still receives its own
 * task's result/rejection; a failing task never wedges the chain.
 *
 * Kept free of runes so the root vitest suite (no Svelte plugin, node env)
 * can unit-test the ordering directly.
 */
export interface SerialQueue {
  /** Enqueue `task`; resolves/rejects with the task's own outcome. */
  run: <T>(task: () => Promise<T>) => Promise<T>;
  /** Tasks currently queued or running (includes the running one). */
  readonly pending: number;
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;
  return {
    get pending() {
      return pending;
    },
    run<T>(task: () => Promise<T>): Promise<T> {
      pending++;
      const result = tail.then(task, task);
      // The chain itself must never reject: swallow into `tail` only, the
      // caller observes the real outcome via `result`.
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      void result.then(
        () => pending--,
        () => pending--,
      );
      return result;
    },
  };
}
