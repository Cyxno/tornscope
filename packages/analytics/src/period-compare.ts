/**
 * Period-over-period comparison engine (A-01).
 *
 * One reusable primitive: a current window vs an explicit baseline window,
 * per metric — absolute delta always, percentage only where mathematically
 * meaningful (non-zero baseline, proven coverage on both sides), and the
 * coverage/provenance contracts inherited from the rest of the analytics
 * package. Missing data is `null` + coverage, NEVER a fabricated zero:
 * a comparison over a window that predates collection reports
 * partial/none/unavailable exactly like the single-period primitives do.
 *
 * Adapters reuse the existing single-period engines verbatim
 * (`aggregateMoneySemantics`, `calculateNetworthPeriodChange`,
 * `computeCounterDelta`, `battlestatProgression`) — this module adds only
 * the two-window composition and the shared delta/coverage arithmetic, so
 * a compared figure can never disagree with the figure on its own page.
 * Pure functions, unix seconds, UTC windows (callers resolve windows via
 * `resolveDateRange`/`resolvePreviousWindow` in @tornscope/shared).
 */
import type { Provenance } from "@tornscope/shared";
import {
  aggregateMoneySemantics,
  type MoneyEventLike,
  type MoneySemanticsAggregate,
} from "./money.js";
import {
  calculateNetworthPeriodChange,
  type NetworthPeriodChange,
  type NetworthSnapshotFields,
} from "./networth.js";
import { computeCounterDelta, type CounterDelta, type CounterPoint } from "./counter-series.js";
import { battlestatProgression, type BattlestatPoint, type BattlestatProgression } from "./progression.js";

export interface CompareWindow {
  from: number;
  to: number;
}

/**
 * Comparison coverage: the honesty ladder shared by every adapter.
 * `full` — both windows provably covered; `partial` — at least one window
 * is a tracked-portion span; `none` — a window has data but no usable
 * delta; `unavailable` — a window has no data at all (or no baseline
 * window was requested). Deltas render only for full/partial.
 */
export type ComparisonCoverage = "full" | "partial" | "none" | "unavailable";

const COVERAGE_RANK: Record<ComparisonCoverage, number> = {
  full: 0,
  partial: 1,
  none: 2,
  unavailable: 3,
};

/** The worse (less trustworthy) of two coverages. */
export function worstComparisonCoverage(a: ComparisonCoverage, b: ComparisonCoverage): ComparisonCoverage {
  return COVERAGE_RANK[a] >= COVERAGE_RANK[b] ? a : b;
}

/**
 * M2: a window that includes the future (today/this_month/this_year/the
 * current week — resolved `to` is end-of-day) is necessarily incomplete:
 * elapsed-vs-full comparisons must never claim `full` coverage.
 */
export function downgradeForIncompleteWindow(
  coverage: ComparisonCoverage,
  window: CompareWindow,
  nowSec: number,
): ComparisonCoverage {
  return window.to > nowSec && coverage === "full" ? "partial" : coverage;
}

export interface NumericComparison {
  current: number | null;
  baseline: number | null;
  /** current − baseline; null whenever either side or coverage can't support it. */
  delta: number | null;
  /** Percentage change vs |baseline|; null at baseline 0 or without a delta. */
  deltaPct: number | null;
  coverage: ComparisonCoverage;
  provenance: Provenance;
}

/**
 * The shared delta arithmetic. Percentage uses |baseline| (networth
 * precedent, `networth.ts` changePct) so negative-baseline metrics stay
 * meaningful; baseline exactly 0 → pct null (never Infinity/NaN).
 */
export function numericComparison(
  current: number | null,
  baseline: number | null,
  coverage: ComparisonCoverage,
  provenance: Provenance = "derived",
): NumericComparison {
  if (current === null || baseline === null || coverage === "none" || coverage === "unavailable") {
    return { current, baseline, delta: null, deltaPct: null, coverage, provenance };
  }
  const delta = current - baseline;
  return {
    current,
    baseline,
    delta,
    deltaPct: baseline !== 0 ? (delta / Math.abs(baseline)) * 100 : null,
    coverage,
    provenance,
  };
}

/* ------------------------------------------------------------------------ */
/* Money semantics lens comparison                                           */
/* ------------------------------------------------------------------------ */

export interface MoneyWindowComparison {
  current: MoneySemanticsAggregate;
  baseline: MoneySemanticsAggregate | null;
  comparisons: {
    cashInflow: NumericComparison;
    cashOutflow: NumericComparison;
    trueIncome: NumericComparison;
    trueExpense: NumericComparison;
    assetInflow: NumericComparison;
    assetOutflow: NumericComparison;
  };
}

/**
 * Compare the four never-merged money lenses between two windows.
 * Coverage is supplied by the caller (derived from resource confidence
 * over each window) — the engine itself cannot prove gather completeness
 * from the events it was handed. Without a baseline window every
 * comparison is `unavailable` with null deltas.
 */
export function compareMoneyWindow(
  events: readonly MoneyEventLike[],
  current: CompareWindow,
  previous: CompareWindow | null,
  coverage: { current: ComparisonCoverage; baseline: ComparisonCoverage },
  unknownCounts?: { current: number; baseline: number },
): MoneyWindowComparison {
  const currentAgg = aggregateMoneySemantics(events, current.from, current.to);
  const baselineAgg = previous ? aggregateMoneySemantics(events, previous.from, previous.to) : null;
  let cov = previous
    ? worstComparisonCoverage(coverage.current, coverage.baseline)
    : "unavailable";
  // M3: unclassified rows in either window are excluded from every lens —
  // their presence means the comparison is known-incomplete, never `full`.
  if (cov === "full" && unknownCounts && (unknownCounts.current > 0 || unknownCounts.baseline > 0)) {
    cov = "partial";
  }
  const prov: Provenance = currentAgg.provenance;
  const cmp = (pick: (a: MoneySemanticsAggregate) => number): NumericComparison =>
    numericComparison(currentAgg ? pick(currentAgg) : null, baselineAgg ? pick(baselineAgg) : null, cov, prov);
  return {
    current: currentAgg,
    baseline: baselineAgg,
    comparisons: {
      cashInflow: cmp((a) => a.cashInflow),
      cashOutflow: cmp((a) => a.cashOutflow),
      trueIncome: cmp((a) => a.trueIncome),
      trueExpense: cmp((a) => a.trueExpense),
      assetInflow: cmp((a) => a.assetInflow),
      assetOutflow: cmp((a) => a.assetOutflow),
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Networth comparison                                                       */
/* ------------------------------------------------------------------------ */

function networthCoverage(c: NetworthPeriodChange, hasWindow: boolean, window?: CompareWindow): ComparisonCoverage {
  if (!hasWindow) return "unavailable";
  if (c.current === null) return "unavailable";
  // M1: a closing anchor from BEFORE the window means zero in-window
  // observations — the single-period "full" must not survive into compare.
  if (window && c.current.capturedAt < window.from) return "partial";
  return c.coverage;
}

/**
 * Closing-total coverage is weaker than change coverage: a period whose
 * change is `none` (single in-window snapshot) still has a real closing
 * observation, so its closing is comparable at `partial` honesty.
 */
function networthClosingCoverage(c: NetworthPeriodChange, hasWindow: boolean, window?: CompareWindow): ComparisonCoverage {
  if (!hasWindow || c.current === null) return "unavailable";
  if (window && c.current.capturedAt < window.from) return "partial"; // M1 stale anchor
  return c.coverage === "full" ? "full" : "partial";
}

export interface NetworthWindowComparison {
  current: NetworthPeriodChange;
  baseline: NetworthPeriodChange | null;
  /** Closing total at period end vs closing total at baseline period end. */
  closing: NumericComparison;
  /** Period change vs the previous period's change (both may be null). */
  change: NumericComparison;
}

/**
 * Two-window networth comparison built from `calculateNetworthPeriodChange`
 * applied per window, so anchors/coverage semantics match the single-period
 * figures exactly (at-or-before baselines, tracked-portion partials).
 */
export function compareNetworthWindow(
  snapshots: readonly NetworthSnapshotFields[],
  current: CompareWindow,
  previous: CompareWindow | null,
  nowSec: number = Math.floor(Date.now() / 1000),
): NetworthWindowComparison {
  const currentPeriod = calculateNetworthPeriodChange(snapshots, current.from, current.to);
  const baselinePeriod = previous ? calculateNetworthPeriodChange(snapshots, previous.from, previous.to) : null;
  // N3: still-running windows (to in the future) never claim full coverage.
  const coverage = worstComparisonCoverage(
    downgradeForIncompleteWindow(networthCoverage(currentPeriod, true, current), current, nowSec),
    baselinePeriod && previous
      ? downgradeForIncompleteWindow(networthCoverage(baselinePeriod, true, previous), previous, nowSec)
      : "unavailable",
  );
  const closingCoverage = worstComparisonCoverage(
    downgradeForIncompleteWindow(networthClosingCoverage(currentPeriod, true, current), current, nowSec),
    baselinePeriod && previous
      ? downgradeForIncompleteWindow(networthClosingCoverage(baselinePeriod, true, previous), previous, nowSec)
      : "unavailable",
  );
  return {
    current: currentPeriod,
    baseline: baselinePeriod,
    closing: numericComparison(
      currentPeriod.current?.total ?? null,
      baselinePeriod?.current?.total ?? null,
      closingCoverage,
      "exact",
    ),
    change: numericComparison(currentPeriod.change, baselinePeriod?.change ?? null, coverage, "exact"),
  };
}

/* ------------------------------------------------------------------------ */
/* Cumulative-counter comparison                                             */
/* ------------------------------------------------------------------------ */

export interface CounterWindowComparison {
  current: CounterDelta;
  baseline: CounterDelta | null;
  /** Growth (window delta) this period vs growth in the baseline period. */
  comparison: NumericComparison;
}

function counterCoverage(d: CounterDelta, pointsInWindow: readonly CounterPoint[], window: CompareWindow): ComparisonCoverage {
  if (d.points === 0) return "unavailable";
  if (d.delta === null) return "none";
  // M5: a delta computed from a short retained span (truncated fetch,
  // sparse snapshots) is a shortened-span figure — partial, never full.
  const ts = pointsInWindow.filter((p) => p.value !== null && p.t >= window.from && p.t <= window.to).map((p) => p.t);
  if (ts.length >= 2) {
    const span = Math.max(...ts) - Math.min(...ts);
    if (span < 0.5 * (window.to - window.from)) return "partial";
  }
  return "full";
}

/** Compare a cumulative counter's window growth (reset-aware per window). */
export function compareCounterWindow(
  points: readonly CounterPoint[],
  current: CompareWindow,
  previous: CompareWindow | null,
): CounterWindowComparison {
  const currentDelta = computeCounterDelta([...points], { from: current.from, to: current.to });
  const baselineDelta = previous
    ? computeCounterDelta([...points], { from: previous.from, to: previous.to })
    : null;
  const coverage = worstComparisonCoverage(
    counterCoverage(currentDelta, points, current),
    baselineDelta && previous ? counterCoverage(baselineDelta, points, previous) : "unavailable",
  );
  return {
    current: currentDelta,
    baseline: baselineDelta,
    comparison: numericComparison(currentDelta.delta, baselineDelta?.delta ?? null, coverage, "derived"),
  };
}

/* ------------------------------------------------------------------------ */
/* Battlestat comparison                                                     */
/* ------------------------------------------------------------------------ */

export interface BattlestatWindowComparison {
  current: BattlestatProgression;
  baseline: BattlestatProgression | null;
  /** Total observed gain this period vs the baseline period. */
  gain: NumericComparison;
  /** Closing total battlestats vs baseline-period closing total. */
  closing: NumericComparison;
}

function battlestatCoverage(p: BattlestatProgression, window: CompareWindow, nowSec: number): ComparisonCoverage {
  if (p.closingTotal === null) return "unavailable";
  // N1: no in-window observations — baseline and closing are the same
  // pre-window snapshot (deltaTotal 0 is fabricated, not measured).
  if (p.series.length === 0) return "none";
  if (p.baselineKind === null || p.deltaTotal === null) return "none";
  // M1/M2: shortened spans and incomplete (still-running) windows are partial.
  if (p.baselineKind === "tracked_since") return "partial";
  const windowDays = (window.to - window.from) / 86_400;
  if (p.spanDays !== null && windowDays > 0 && p.spanDays > windowDays * 1.5) return "partial";
  return downgradeForIncompleteWindow("full", window, nowSec);
}

function battlestatClosingCoverage(p: BattlestatProgression, window: CompareWindow, nowSec: number): ComparisonCoverage {
  if (p.closingTotal === null) return "unavailable";
  if (p.series.length === 0) return "partial"; // N1: closing is a stale pre-window anchor
  // A real closing exists even when the gain delta doesn't (M5 symmetry
  // with the networth closing split).
  let cov: ComparisonCoverage = p.baselineKind === "at_range_start" ? "full" : "partial";
  cov = downgradeForIncompleteWindow(cov, window, nowSec);
  return cov;
}

/** Compare battlestat growth/closing between two windows (bracket deltas). */
export function compareBattlestatWindow(
  series: readonly BattlestatPoint[],
  current: CompareWindow,
  previous: CompareWindow | null,
  nowSec: number = Math.floor(Date.now() / 1000),
): BattlestatWindowComparison {
  const currentPeriod = battlestatProgression(series, current.from, current.to);
  const baselinePeriod = previous ? battlestatProgression(series, previous.from, previous.to) : null;
  const coverage = worstComparisonCoverage(
    battlestatCoverage(currentPeriod, current, nowSec),
    baselinePeriod && previous ? battlestatCoverage(baselinePeriod, previous, nowSec) : "unavailable",
  );
  const closingCoverage = worstComparisonCoverage(
    battlestatClosingCoverage(currentPeriod, current, nowSec),
    baselinePeriod && previous ? battlestatClosingCoverage(baselinePeriod, previous, nowSec) : "unavailable",
  );
  return {
    current: currentPeriod,
    baseline: baselinePeriod,
    gain: numericComparison(currentPeriod.deltaTotal, baselinePeriod?.deltaTotal ?? null, coverage, "derived"),
    closing: numericComparison(currentPeriod.closingTotal, baselinePeriod?.closingTotal ?? null, closingCoverage, "derived"),
  };
}
