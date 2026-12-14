/**
 * Stale-response guard for page loads driven by the shared date-range state.
 *
 * Switching range/launches a new request while the previous one may still be
 * in flight; a slower older response must never overwrite the newer view
 * (the same contract DailySummary's loadSeq already enforces).
 *
 *   const guard = createLoadGuard();
 *   async function load() {
 *     const seq = guard.begin();
 *     ...
 *     if (!guard.isCurrent(seq)) return; // superseded — discard
 *     data = res;
 *   }
 *
 * AUD-31 (G-1): `begin()` also aborts the previous load's AbortController,
 * so a superseded request is cancelled on the wire instead of merely
 * discarded on arrival. Capture the signal at load start and thread it
 * through the api client:
 *
 *     const seq = guard.begin();
 *     const res = await endpoints.dashboard(range, { signal: guard.signal(seq) });
 *
 * `begin()` returning a plain sequence number is unchanged, so existing
 * callers keep working (they just don't cancel on the wire until they
 * pass the signal).
 */
export function createLoadGuard() {
  let seq = 0;
  let controller: AbortController | null = null;
  return {
    begin: () => {
      controller?.abort();
      controller = new AbortController();
      return ++seq;
    },
    isCurrent: (n: number) => n === seq,
    /** Signal for load `n` (default: the current load). Capture it right
     *  after `begin()` — a later `begin()` aborts this exact signal. */
    signal: (n?: number): AbortSignal | undefined =>
      n === undefined || n === seq ? (controller?.signal ?? undefined) : undefined,
    currentSeq: () => seq,
    /** Abort the in-flight load (e.g. on unmount). */
    abort: () => controller?.abort(),
  };
}
