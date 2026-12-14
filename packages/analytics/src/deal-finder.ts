/**
 * Deal Finder observation analysis (2.14.2) — pure functions over recorded
 * price observations. No I/O, no Torn calls, no invented data: every figure
 * derives from points that were actually observed, and thin/stale history
 * produces explicit low-confidence results (never hidden behind a score).
 *
 * The three axes are reported as separate fields by contract:
 * - Opportunity Score (0–100, itemised factors): attractiveness of the
 *   theoretical candidate. It is NOT a probability of profit. Confidence,
 *   freshness and liquidity evidence enter it only as named, itemised
 *   factors — the underlying axes remain visible separately.
 * - Data Confidence: is the evidence sufficient at all? (gates)
 * - Liquidity Confidence: observation-evidence tier only — Torn exposes no
 *   per-item sales volume, so no volume claim is ever made.
 */
import {
  calculateDeal,
  dealFeePreset,
  type DealDataConfidence,
  type DealGateReason,
  type DealLiquidityTier,
  type DealScoreFactor,
  type TradingPricePoint,
} from "@tornscope/shared";
import { summarizePriceHistory, TRADING_FUTURE_TOLERANCE_SEC } from "./trading.js";

/** Hard gates (audit §2): below these, no opportunity is ever presented. */
export const DEAL_MIN_OBSERVATIONS_30D = 7;
/**
 * 2.15.2 scoring integrity: the ≥7-evidence gate counts DISTINCT UTC days,
 * not raw points, so seven same-day observations can never pass as
 * "sufficient history". (Production snapshots are ≤1/item/day by DB design;
 * this makes the pure function enforce the same invariant on any input.)
 */
export const DEAL_MIN_DISTINCT_DAYS_30D = 7;
export const DEAL_MAX_OBSERVATION_AGE_SECONDS = 48 * 3600;
/**
 * 2.15.2 scoring integrity: points further than this into the future are
 * discarded entirely (impossible data must never earn freshness/liquidity
 * credit). Within tolerance the point is treated as "now".
 * 2.16.0 (AUD-02/47): ONE numeric definition lives in trading.ts
 * (TRADING_FUTURE_TOLERANCE_SEC, the AUD-47/C-12 cleaning); this alias keeps
 * the deal-finder name for the service-layer SQL bounds that reuse it.
 */
export const DEAL_FUTURE_TOLERANCE_SECONDS = TRADING_FUTURE_TOLERANCE_SEC;
/**
 * 2.15.2 scoring integrity: absolute score caps by 30d distinct-day coverage
 * (coverage = distinctDays30 / 30). Thin evidence can never present as a
 * strong opportunity however favourable the factors look:
 *   coverage >= 0.50 → uncapped (100)
 *   0.25 <= coverage < 0.50 ("partial") → cap 59
 *   coverage < 0.25 ("thin") → cap 39
 */
export const DEAL_SCORE_CAP_PARTIAL = 59;
export const DEAL_SCORE_CAP_THIN = 39;
/**
 * 2.16.0 AUD-02: ONE trailing-window definition (exact seconds against the
 * caller's nowSec) shared by the summarizer and every service query that
 * prefilters/movers-gates on the same windows — no more calendar-day drift
 * between prefilter, buckets and summary.
 */
export const DEAL_WINDOW_30D_SECONDS = 30 * 86_400;
export const DEAL_WINDOW_7D_SECONDS = 7 * 86_400;

export interface DealObservationSummary {
  currentPrice: number | null;
  referencePrice: number | null;
  deviationPct: number | null;
  theoreticalNetPerUnit: number | null;
  theoreticalNetPct: number | null;
  capitalRequiredPerUnit: number | null;
  gatesPassed: boolean;
  gateReasons: DealGateReason[];
  opportunityScore: number | null;
  scoreFactors: DealScoreFactor[];
  dataConfidence: DealDataConfidence;
  confidenceReasons: string[];
  liquidityTier: DealLiquidityTier;
  signals: string[];
  points30d: number;
  /** Distinct UTC days with an observation inside the exact trailing-30d
   *  window (the ≥7 gate quantity; AUD-02 — callers re-gate movers on this
   *  exact-window count, never on a calendar-day prefilter). */
  distinctDays30d: number;
  lastObservedAt: number | null;
  median30d: number | null;
  average30d: number | null;
  min30d: number | null;
  max30d: number | null;
  volatilityCv30d: number | null;
  change7dPct: number | null;
  /** Coverage cap actually applied to opportunityScore (39 thin / 59
   *  partial / 100 uncapped; AUD-46 — exposed so UIs can label a capped
   *  score instead of showing factors that sum above it unexplained). */
  scoreCap: number;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function median(prices: readonly number[]): number | null {
  if (prices.length === 0) return null;
  const sorted = [...prices].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

/** Population coefficient of variation (stdev / mean); null below 2 points. */
function coefficientOfVariation(prices: readonly number[]): number | null {
  if (prices.length < 2) return null;
  const mean = prices.reduce((s, p) => s + p, 0) / prices.length;
  if (mean <= 0) return null;
  const variance = prices.reduce((s, p) => s + (p - mean) ** 2, 0) / prices.length;
  return Math.round((Math.sqrt(variance) / mean) * 10_000) / 10_000;
}

export function classifyLiquidity(input: {
  points30d: number;
  distinctDays30d: number;
  ageSeconds: number | null;
  volatilityCv30d: number | null;
}): DealLiquidityTier {
  const { points30d, distinctDays30d, ageSeconds, volatilityCv30d } = input;
  if (points30d < 3 || ageSeconds === null || ageSeconds > 7 * 86_400) return "unknown";
  const coverage = distinctDays30d / 30;
  if (coverage < 0.5 || ageSeconds > DEAL_MAX_OBSERVATION_AGE_SECONDS) return "limited";
  if (points30d >= 14 && coverage >= 0.8 && ageSeconds <= 86_400 && volatilityCv30d !== null && volatilityCv30d < 0.3) {
    return "strong";
  }
  return "moderate";
}

const clampRound = (v: number, max: number): number => Math.max(0, Math.min(max, Math.round(v)));

/**
 * Summarize one item's observations for Deal Finder display/scoring.
 * `points` may be any superset window; 7d/30d slices are taken against
 * `nowSec`. `currentPrice` is the catalog price (null/≤0 = unpriced).
 * `lastObservedAt` is the overall latest observation (unix s) and may be
 * passed separately when the caller only fetched a bounded window.
 */
export function summarizeDealObservations(input: {
  points: readonly TradingPricePoint[];
  currentPrice: number | null;
  nowSec: number;
  lastObservedAt?: number | null;
}): DealObservationSummary {
  const { nowSec } = input;
  const currentPrice = input.currentPrice != null && input.currentPrice > 0 ? Math.round(input.currentPrice) : null;
  // Clean once via the shared summarizer (positive prices, deduped seconds,
  // ascending) so scanner stats and chart points can never disagree.
  // 2.16.0 (AUD-47/C-12): the summarizer now owns the future-discard too —
  // passing nowSec drops impossible future points (> tolerance) before any
  // window, gate or statistic sees them (one cleaning definition).
  const cleaned = summarizePriceHistory(input.points, { nowSec }).points;
  const since30 = nowSec - DEAL_WINDOW_30D_SECONDS;
  const since7 = nowSec - DEAL_WINDOW_7D_SECONDS;
  const p30 = cleaned.filter((p) => p.t >= since30);
  const p7 = cleaned.filter((p) => p.t >= since7);
  const prices30 = p30.map((p) => p.price);
  const median30 = median(prices30);
  const average30 = prices30.length ? Math.round(prices30.reduce((s, p) => s + p, 0) / prices30.length) : null;
  const min30 = prices30.length ? Math.min(...prices30) : null;
  const max30 = prices30.length ? Math.max(...prices30) : null;
  const cv30 = coefficientOfVariation(prices30);
  const distinctDays30 = new Set(p30.map((p) => new Date(p.t * 1000).toISOString().slice(0, 10))).size;
  const newestCleanedAt = cleaned.length ? cleaned[cleaned.length - 1]!.t : null;
  const rawLastObservedAt = input.lastObservedAt ?? newestCleanedAt;
  // A caller-supplied latest-observation beyond the future tolerance is
  // impossible data: fall back to the newest CLEANED point (2.16.0 AUD-46/
  // C-11 wrinkle) instead of nulling freshness — one future-beyond-tolerance newest row
  // must not stale-gate an otherwise fresh series.
  const lastObservedAt =
    rawLastObservedAt != null && rawLastObservedAt > nowSec + DEAL_FUTURE_TOLERANCE_SECONDS ? newestCleanedAt : rawLastObservedAt;
  const ageSeconds = lastObservedAt != null ? Math.max(0, nowSec - lastObservedAt) : null;

  const gateReasons: DealGateReason[] = [];
  if (currentPrice == null) gateReasons.push("no_current_price");
  if (distinctDays30 < DEAL_MIN_DISTINCT_DAYS_30D) gateReasons.push("insufficient_observations");
  if (p30.length === 0 || median30 == null) gateReasons.push("no_reference_price");
  if (ageSeconds === null || ageSeconds > DEAL_MAX_OBSERVATION_AGE_SECONDS) gateReasons.push("stale_observation");
  const gatesPassed = gateReasons.length === 0;

  const deviationPct = currentPrice != null && median30 != null && median30 > 0 ? round2(((currentPrice - median30) / median30) * 100) : null;

  let theoreticalNetPerUnit: number | null = null;
  let theoreticalNetPct: number | null = null;
  if (currentPrice != null && median30 != null) {
    try {
      const calc = calculateDeal({
        buyPrice: currentPrice,
        sellPrice: median30,
        quantity: 1,
        feeBps: dealFeePreset("item_market").defaultFeeBps,
      });
      theoreticalNetPerUnit = calc.net;
      theoreticalNetPct = calc.netPct;
    } catch (err) {
      // Absurd catalog magnitudes (break-even beyond safe-integer range)
      // degrade to "no theoretical figure" instead of failing the whole
      // scanner/analysis/alert evaluation for every other item.
      if (!(err instanceof RangeError)) throw err;
    }
  }

  const change7d = summarizePriceHistory(p7, { nowSec }).stats.changePct;
  const signals: string[] = [];
  if (change7d !== null && change7d <= -10) signals.push("sharp_7d_drop");
  if (change7d !== null && change7d >= 10) signals.push("sharp_7d_rise");
  if (currentPrice != null && min30 != null && currentPrice < min30 && distinctDays30 >= DEAL_MIN_DISTINCT_DAYS_30D) signals.push("below_30d_range");
  if (currentPrice != null && max30 != null && currentPrice > max30 && distinctDays30 >= DEAL_MIN_DISTINCT_DAYS_30D) signals.push("above_30d_range");

  const liquidityTier = classifyLiquidity({ points30d: p30.length, distinctDays30d: distinctDays30, ageSeconds, volatilityCv30d: cv30 });

  const confidenceReasons: string[] = [];
  if (currentPrice == null) confidenceReasons.push("no_current_price");
  if (distinctDays30 < DEAL_MIN_DISTINCT_DAYS_30D) confidenceReasons.push("insufficient_observations");
  if (ageSeconds === null || ageSeconds > DEAL_MAX_OBSERVATION_AGE_SECONDS) confidenceReasons.push("stale_observation");
  if (distinctDays30 / 30 < 0.5 && p30.length > 0) confidenceReasons.push("thin_coverage");
  const dataConfidence: DealDataConfidence =
    p30.length === 0 || currentPrice == null
      ? "unavailable"
      : gatesPassed && distinctDays30 / 30 >= 0.5
        ? "complete"
        : "partial";

  const liquidityPoints = liquidityTier === "strong" ? 10 : liquidityTier === "moderate" ? 6 : liquidityTier === "limited" ? 2 : 0;
  const volatilityPoints = cv30 === null ? 0 : cv30 <= 0.1 ? 10 : cv30 <= 0.3 ? 7 : cv30 <= 0.5 ? 4 : 1;
  const scoreFactors: DealScoreFactor[] = [
    {
      key: "deviation",
      label: "Price below 30d median",
      points: deviationPct != null && deviationPct < 0 ? clampRound((Math.abs(deviationPct) / 25) * 30, 30) : 0,
      max: 30,
    },
    {
      key: "margin",
      label: "Theoretical net margin",
      points: theoreticalNetPct != null && theoreticalNetPct > 0 ? clampRound((theoreticalNetPct / 20) * 25, 25) : 0,
      max: 25,
    },
    {
      key: "confidence",
      label: "Data confidence",
      points: dataConfidence === "complete" ? 15 : dataConfidence === "partial" ? 8 : 0,
      max: 15,
    },
    {
      key: "freshness",
      label: "Observation freshness",
      points: ageSeconds !== null && ageSeconds <= 86_400 ? 10 : ageSeconds !== null && ageSeconds <= DEAL_MAX_OBSERVATION_AGE_SECONDS ? 5 : 0,
      max: 10,
    },
    { key: "liquidity", label: "Liquidity evidence", points: liquidityPoints, max: 10 },
    { key: "volatility", label: "Price stability", points: volatilityPoints, max: 10 },
  ];
  // 2.15.2: cap the total by distinct-day coverage (factors stay raw and
  // itemised — the cap is a separate, visible integrity rule, and the
  // confidence axis already exposes the coverage classification).
  const coverage30 = distinctDays30 / 30;
  const scoreCap = coverage30 >= 0.5 ? 100 : coverage30 >= 0.25 ? DEAL_SCORE_CAP_PARTIAL : DEAL_SCORE_CAP_THIN;
  const opportunityScore = gatesPassed ? Math.min(scoreCap, scoreFactors.reduce((s, f) => s + f.points, 0)) : null;

  return {
    currentPrice,
    referencePrice: median30,
    deviationPct,
    theoreticalNetPerUnit,
    theoreticalNetPct,
    capitalRequiredPerUnit: currentPrice,
    gatesPassed,
    gateReasons,
    opportunityScore,
    scoreFactors,
    dataConfidence,
    confidenceReasons,
    liquidityTier,
    signals,
    points30d: p30.length,
    distinctDays30d: distinctDays30,
    lastObservedAt,
    median30d: median30,
    average30d: average30,
    min30d: min30,
    max30d: max30,
    volatilityCv30d: cv30,
    change7dPct: change7d,
    scoreCap,
  };
}

/* -------------------------------------------------------------------------- */
/* Alert episode selection (watchlist_opportunity)                             */
/* -------------------------------------------------------------------------- */

export interface OpportunityAlertCandidate {
  itemId: number;
  score: number | null;
  /** Latest observation (unix s) behind the score — the data-stable
   *  episode identity: a crash-replay with unchanged data recomputes the
   *  same sinceSec, so the delivery unique constraint absorbs the replay
   *  instead of double-firing under a fresh wall-clock key. */
  lastObservedAt?: number | null;
}

export interface OpportunityAlertSelection {
  /** Items newly crossing the threshold this evaluation (episode start). */
  newlyTriggered: Array<{ itemId: number; score: number; sinceSec: number }>;
  /** Episode map to persist: itemId → episode start (unix s). Items that
   *  fell below the threshold (or lost their score) drop out and re-arm. */
  nextEpisodes: Record<string, number>;
}

/**
 * Per-episode dedupe for opportunity alerts: fire once when an item first
 * reaches the threshold, stay silent while it remains above, re-arm after
 * it drops below (or becomes unscoreable). Pure — the engine owns I/O.
 */
export function selectOpportunityAlerts(
  candidates: readonly OpportunityAlertCandidate[],
  minScore: number,
  previousEpisodes: Readonly<Record<string, number>>,
  nowSec: number
): OpportunityAlertSelection {
  const newlyTriggered: OpportunityAlertSelection["newlyTriggered"] = [];
  const nextEpisodes: Record<string, number> = {};
  for (const candidate of candidates) {
    if (candidate.score === null || candidate.score < minScore) continue;
    const key = String(candidate.itemId);
    const sinceSec = previousEpisodes[key];
    if (sinceSec === undefined) {
      const episodeSinceSec = candidate.lastObservedAt ?? nowSec;
      newlyTriggered.push({ itemId: candidate.itemId, score: candidate.score, sinceSec: episodeSinceSec });
      nextEpisodes[key] = episodeSinceSec;
    } else {
      nextEpisodes[key] = sinceSec;
    }
  }
  return { newlyTriggered, nextEpisodes };
}
