/**
 * ONE shared dashboard ticker for the whole Overview cockpit (2.0.5/2.0.7).
 *
 * LiveNow, CommandCenter and the Heads-up layer all need a 1-second "now",
 * but each running its own setInterval duplicates work and multiplies wakeups.
 *
 * 2.0.7: the clock starts ONCE at module import (never inside a $derived
 * context — writing state during derivation is a Svelte error) and
 * `dashboardNow()` is a pure read. The value is MONOTONIC: anchored to
 * performance.now() and clamped non-decreasing, so server-clock corrections
 * via `setDashboardClockOffset` can never drag countdowns backwards.
 */

const state = $state({ nowMs: Date.now() });
let anchorPerf: number | null = null;

function reanchor(wallMs: number): void {
  if (typeof performance !== "undefined" && anchorPerf !== null) {
    const projected = state.nowMs + (performance.now() - anchorPerf);
    anchorPerf = performance.now();
    state.nowMs = Math.max(projected, wallMs);
  } else {
    anchorPerf = typeof performance !== "undefined" ? performance.now() : null;
    state.nowMs = wallMs;
  }
}

if (typeof document !== "undefined") {
  reanchor(Date.now());
  // AUD-51 (G-6): pause the shared 1s ticker while the tab is hidden — a
  // hidden tab renders nothing, so waking every second only burns battery.
  // On return the clock reanchors to wall time (still monotonic via
  // reanchor's clamp) and the ticker restarts, so countdowns resume at the
  // correct value instead of lagging by the hidden duration.
  let ticker: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    const base = anchorPerf !== null && typeof performance !== "undefined" ? state.nowMs + (performance.now() - anchorPerf) : Date.now();
    reanchor(Math.round(base));
  };
  const startTicker = () => {
    if (ticker === null) ticker = setInterval(tick, 1000);
  };
  const stopTicker = () => {
    if (ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  };
  if (!document.hidden) startTicker();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopTicker();
    } else {
      reanchor(Date.now());
      startTicker();
    }
  });
}

/** Reactive, MONOTONIC wall clock (unix ms). Pure read — no side effects. */
export function dashboardNow(): number {
  return state.nowMs;
}

/**
 * Server-clock skew correction (fetchedAt − local at fetch time). Clamped
 * non-decreasing: a delayed/older response can never move the shared clock
 * (and therefore any countdown) backwards.
 */
export function setDashboardClockOffset(offsetMs: number): void {
  if (!Number.isFinite(offsetMs)) return;
  reanchor(Date.now() + offsetMs);
}
