/**
 * Trading Intelligence pure analytics (2.18.0).
 *
 * Deterministic, explainable and evidence-bound. Every score factor exposes
 * its exact numeric inputs and formula band; every monetary figure comes from
 * the single shared `calculateDeal` money implementation. Nothing here invents
 * prices, sale volumes or liquidity — absent evidence lowers confidence and
 * score instead of being replaced with a zero or a guess.
 *
 * Called by the API service only; no I/O, no wall-clock reads (nowSec is
 * always passed in), no randomness.
 */
import {
  calculateDeal,
  dealFeePreset,
  INTELLIGENCE_SCORE_VERSION,
  type DealChannel,
  type DealLiquidityTier,
  type IntelligenceDataQuality,
  type IntelligenceFactor,
  type IntelligenceFreshnessStatus,
  type IntelligenceSellPriceBasis,
  type OpportunityEconomics,
  type OpportunityIntelligence,
} from "@tornscope/shared";
import {
  DEAL_MAX_OBSERVATION_AGE_SECONDS,
  DEAL_SCORE_CAP_PARTIAL,
  DEAL_SCORE_CAP_THIN,
  DEAL_WINDOW_30D_SECONDS,
  type DealObservationSummary,
} from "./deal-finder.js";

const clamp = (v: number, max: number): number => Math.max(0, Math.min(max, Math.round(v)));

/** Exact factor maxima — sums to 100. Exposed for UI/test verification. */
export const INTELLIGENCE_FACTOR_MAX = {
  netProfit: 20,
  roi: 20,
  priceStability: 12,
  volatilityTrend: 8,
  observationCoverage: 12,
  liquidityEvidence: 12,
  sellingActivity: 6,
  freshness: 10,
} as const;

/** A current price further than 3× / 1/3× the 30d median is flagged as a
 *  potential glitch or regime break — never silently trusted as a deal. */
export const OUTLIER_PRICE_RATIO = 3;

export function classifyPriceOutlier(currentPrice: number | null, median30d: number | null): boolean {
  if (currentPrice == null || median30d == null || currentPrice <= 0 || median30d <= 0) return false;
  return currentPrice > median30d * OUTLIER_PRICE_RATIO || currentPrice < median30d / OUTLIER_PRICE_RATIO;
}

export function classifyFreshness(ageSeconds: number | null): IntelligenceFreshnessStatus {
  if (ageSeconds == null) return "unknown";
  if (ageSeconds <= 86_400) return "fresh";
  if (ageSeconds <= DEAL_MAX_OBSERVATION_AGE_SECONDS) return "aging";
  return "stale";
}

export interface DataQualityAssessment {
  quality: IntelligenceDataQuality;
  reasons: string[];
}

/**
 * Data quality is about EVIDENCE, separate from whether a deal looks cheap.
 * Hard gates (no price, <7 distinct days, stale) always yield "insufficient".
 */
export function assessDataQuality(input: {
  summary: Pick<DealObservationSummary, "currentPrice" | "referencePrice" | "distinctDays30d" | "lastObservedAt" | "volatilityCv30d" | "gatesPassed">;
  ageSeconds: number | null;
  outlier: boolean;
}): DataQualityAssessment {
  const { summary, ageSeconds, outlier } = input;
  const reasons: string[] = [];
  if (summary.currentPrice == null) reasons.push("no_current_price");
  if (summary.referencePrice == null) reasons.push("no_reference_price");
  if (summary.distinctDays30d < 7) reasons.push(`insufficient_distinct_days:${summary.distinctDays30d}`);
  if (ageSeconds === null || ageSeconds > DEAL_MAX_OBSERVATION_AGE_SECONDS) {
    reasons.push(ageSeconds === null ? "no_observation" : `stale_observation:${ageSeconds}s`);
  }
  if (!summary.gatesPassed || reasons.length > 0) return { quality: "insufficient", reasons };

  // Up to here gates passed: evidence exists, now grade it.
  if (summary.distinctDays30d < 15) reasons.push(`partial_coverage:${summary.distinctDays30d}/30`);
  if (ageSeconds !== null && ageSeconds > 86_400) reasons.push(`older_than_24h:${ageSeconds}s`);
  if (outlier) reasons.push("current_price_outlier_vs_30d_median");
  if (reasons.length > 0) return { quality: "low", reasons };

  if (summary.distinctDays30d < 22) reasons.push(`coverage_below_22_days:${summary.distinctDays30d}/30`);
  if (summary.volatilityCv30d != null && summary.volatilityCv30d > 0.3) {
    reasons.push(`high_30d_volatility:${summary.volatilityCv30d}`);
  }
  if (reasons.length > 0) return { quality: "medium", reasons };
  reasons.push(`distinct_days:${summary.distinctDays30d}/30`, `age_seconds:${ageSeconds}`);
  return { quality: "high", reasons };
}

export interface OpportunityEconomicsInput {
  buyPrice: number;
  expectedSellPrice: number;
  sellPriceBasis: IntelligenceSellPriceBasis;
  quantity: number;
  channel: DealChannel;
  feeBps?: number;
  otherCosts?: number;
}

/**
 * One deterministic economics surface for every quantity/channel/fee.
 * Uses `calculateDeal` (BigInt, exact integer dollars, floor fee convention).
 * Returns null when the magnitude exceeds safe-integer arithmetic — never a
 * rounded or fabricated figure.
 */
export function calculateOpportunityEconomics(input: OpportunityEconomicsInput): OpportunityEconomics | null {
  const feeBps = input.feeBps ?? dealFeePreset(input.channel).defaultFeeBps;
  const otherCosts = input.otherCosts ?? 0;
  const preset = dealFeePreset(input.channel);
  const feeAssumptionNote =
    input.feeBps != null && input.feeBps !== preset.defaultFeeBps
      ? `Custom sale fee override ${feeBps} bps (Torn publishes no fee schedule in its API; override is a user assumption).`
      : preset.assumptionNote;
  try {
    const calc = calculateDeal({
      buyPrice: input.buyPrice,
      sellPrice: input.expectedSellPrice,
      quantity: input.quantity,
      feeBps,
      otherCosts,
    });
    return {
      quantity: input.quantity,
      channel: input.channel,
      feeBps,
      feeAssumptionNote,
      buyPrice: input.buyPrice,
      expectedSellPrice: input.expectedSellPrice,
      sellPriceBasis: input.sellPriceBasis,
      grossBuy: calc.grossBuy,
      grossSell: calc.grossSell,
      saleFee: calc.feeAmount,
      otherCosts,
      netProfit: calc.net,
      netPct: calc.netPct,
      roiPct: calc.netPct,
      capitalRequired: calc.grossBuy,
      breakEvenSellPrice: calc.breakEvenSellPrice,
      provenance: "estimated",
    };
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

/** Pick the expected sale price from observed 30d points (no catalog guess). */
export function expectedSalePriceFromPoints(
  points: readonly { price: number }[],
  basis: IntelligenceSellPriceBasis,
  median30d: number | null,
  lastObservedPrice: number | null
): { price: number | null; basis: IntelligenceSellPriceBasis } {
  if (basis !== "conservative_quartile_30d") {
    return { price: basis === "median_30d" ? median30d : lastObservedPrice, basis };
  }
  if (points.length < 4) return { price: median30d, basis: "median_30d" };
  const sorted = [...points].map((p) => p.price).filter((p) => p > 0).sort((a, b) => a - b);
  if (sorted.length < 4) return { price: median30d, basis: "median_30d" };
  // Lower quartile (p25) of observed prices: a deliberately conservative
  // selling assumption, still an assumption — not a guaranteed fill price.
  const idx = Math.floor((sorted.length - 1) * 0.25);
  return { price: sorted[idx] ?? null, basis: "conservative_quartile_30d" };
}

/** Absolute net-profit band (integer dollars, 0..20). Explicit, test-pinned. */
export function netProfitPoints(netProfit: number | null): number {
  if (netProfit == null || netProfit <= 0) return 0;
  if (netProfit >= 1_000_000) return INTELLIGENCE_FACTOR_MAX.netProfit;
  if (netProfit >= 100_000) return 16;
  if (netProfit >= 10_000) return 12;
  if (netProfit >= 1_000) return 8;
  return 4;
}

export function netProfitBandLabel(netProfit: number | null): string {
  if (netProfit == null || netProfit <= 0) return "non-positive net profit";
  if (netProfit >= 1_000_000) return ">= $1,000,000";
  if (netProfit >= 100_000) return ">= $100,000";
  if (netProfit >= 10_000) return ">= $10,000";
  if (netProfit >= 1_000) return ">= $1,000";
  return "> $0";
}

export interface ScoreOpportunityInput {
  summary: DealObservationSummary;
  economics: OpportunityEconomics | null;
  quality: IntelligenceDataQuality;
  outlier: boolean;
  /** Observed circulation from /torn/items (null when unknown). */
  circulationObserved: number | null;
  /** 7-day coefficient of variation from observed points (null when <2 points). */
  volatility7dCv: number | null;
  /** Real sale-day count in 30d from itemhistory (null when no sale history). */
  saleDaysObserved30d: number | null;
  nowSec: number;
}

export interface ScoreOpportunityResult {
  score: number | null;
  scoreCap: number;
  factors: IntelligenceFactor[];
}

const liquidityPoints = (tier: DealLiquidityTier): number =>
  tier === "strong" ? 12 : tier === "moderate" ? 8 : tier === "limited" ? 3 : 0;

/**
 * Explainable 2.18.0 opportunity score (0..100). Returns null if hard gates
 * fail. Coverage cap is an explicit integrity rule applied AFTER the itemised
 * factors; an outlier or low-quality evidence caps at 59 with a visible
 * reason. Ranking aid only — never a probability of profit.
 */
export function scoreOpportunityIntelligence(input: ScoreOpportunityInput): ScoreOpportunityResult {
  const { summary, economics, quality, outlier, circulationObserved, volatility7dCv, saleDaysObserved30d, nowSec } = input;
  const ageSeconds = summary.lastObservedAt != null ? Math.max(0, nowSec - summary.lastObservedAt) : null;
  const cv30 = summary.volatilityCv30d;
  const stabilityPoints = cv30 == null ? 0 : cv30 <= 0.1 ? 12 : cv30 <= 0.2 ? 9 : cv30 <= 0.3 ? 6 : cv30 <= 0.5 ? 3 : 0;
  const volatilityTrendPoints =
    volatility7dCv == null || cv30 == null || cv30 <= 0
      ? 0
      : volatility7dCv <= cv30
        ? 8
        : clamp((1 - (volatility7dCv - cv30) / cv30) * 8, 8);
  const liquidityTier: DealLiquidityTier =
    circulationObserved === 0 ? "unknown" : summary.liquidityTier;
  const freshnessPoints = ageSeconds !== null && ageSeconds <= 86_400 ? 10 : ageSeconds !== null && ageSeconds <= DEAL_MAX_OBSERVATION_AGE_SECONDS ? 5 : 0;
  const netProfit = economics?.netProfit ?? null;
  const roiPct = economics?.roiPct ?? null;

  const factors: IntelligenceFactor[] = [
    {
      key: "netProfit",
      label: "Potential net profit",
      points: netProfitPoints(netProfit),
      max: INTELLIGENCE_FACTOR_MAX.netProfit,
      evidence: `theoretical net ${netProfit ?? "unknown"} dollars for ${economics?.quantity ?? 1} unit(s); band ${netProfitBandLabel(netProfit)}; fee ${economics?.feeBps ?? "unknown"} bps`,
    },
    {
      key: "roi",
      label: "Potential ROI",
      points: roiPct != null && roiPct > 0 ? clamp((roiPct / 25) * INTELLIGENCE_FACTOR_MAX.roi, INTELLIGENCE_FACTOR_MAX.roi) : 0,
      max: INTELLIGENCE_FACTOR_MAX.roi,
      evidence: `theoretical net/grossBuy = ${roiPct ?? "unknown"}%; 25% ROI scores the full ${INTELLIGENCE_FACTOR_MAX.roi} points`,
    },
    {
      key: "priceStability",
      label: "Historical price stability (30d CV)",
      points: stabilityPoints,
      max: INTELLIGENCE_FACTOR_MAX.priceStability,
      evidence: `30d coefficient of variation ${cv30 ?? "unknown"} (bands: <=0.10→12, <=0.20→9, <=0.30→6, <=0.50→3, else 0)`,
    },
    {
      key: "volatilityTrend",
      label: "Short-term volatility change",
      points: volatilityTrendPoints,
      max: INTELLIGENCE_FACTOR_MAX.volatilityTrend,
      evidence: `7d CV ${volatility7dCv ?? "unknown"} vs 30d CV ${cv30 ?? "unknown"}; 8 points when 7d is no more volatile than 30d, scaled down proportionally otherwise`,
    },
    {
      key: "observationCoverage",
      label: "Observed market coverage",
      points: clamp((summary.distinctDays30d / 30) * INTELLIGENCE_FACTOR_MAX.observationCoverage, INTELLIGENCE_FACTOR_MAX.observationCoverage),
      max: INTELLIGENCE_FACTOR_MAX.observationCoverage,
      evidence: `${summary.distinctDays30d} distinct observed UTC days in the trailing 30d window (${summary.points30d} observations)`,
    },
    {
      key: "liquidityEvidence",
      label: "Liquidity evidence",
      points: liquidityPoints(liquidityTier),
      max: INTELLIGENCE_FACTOR_MAX.liquidityEvidence,
      evidence: `observation-evidence tier ${liquidityTier}; Torn-reported circulation ${circulationObserved ?? "unknown"} (no sales-volume field in /torn/items)`,
    },
    {
      key: "sellingActivity",
      label: "Observed selling activity",
      points: saleDaysObserved30d == null ? 0 : clamp((saleDaysObserved30d / 30) * INTELLIGENCE_FACTOR_MAX.sellingActivity, INTELLIGENCE_FACTOR_MAX.sellingActivity),
      max: INTELLIGENCE_FACTOR_MAX.sellingActivity,
      evidence:
        saleDaysObserved30d == null
          ? "no /market/{id}/itemhistory sale observations collected — 0 points, never inferred"
          : `${saleDaysObserved30d} observed sale days in 30d (real itemhistory observations)`,
    },
    {
      key: "freshness",
      label: "Observation freshness",
      points: freshnessPoints,
      max: INTELLIGENCE_FACTOR_MAX.freshness,
      evidence: `latest observation ${ageSeconds ?? "unknown"} seconds old (<=24h→10, <=48h→5, else 0)`,
    },
  ];

  const coverage30 = summary.distinctDays30d / 30;
  const coverageCap = coverage30 >= 0.5 ? 100 : coverage30 >= 0.25 ? DEAL_SCORE_CAP_PARTIAL : DEAL_SCORE_CAP_THIN;
  // Integrity: outlier/low-quality evidence cannot present a strong score.
  const qualityCap = quality === "low" || outlier ? DEAL_SCORE_CAP_PARTIAL : 100;
  const scoreCap = Math.min(coverageCap, qualityCap);
  const rawTotal = factors.reduce((s, f) => s + f.points, 0);
  const score = summary.gatesPassed ? Math.min(scoreCap, rawTotal) : null;
  return { score, scoreCap, factors };
}

export interface OpportunityIntelligenceInput {
  summary: DealObservationSummary;
  economics: OpportunityEconomics | null;
  quality: IntelligenceDataQuality;
  qualityReasons: string[];
  outlier: boolean;
  circulationObserved: number | null;
  circulationSource: string | null;
  volatility7dCv: number | null;
  saleDaysObserved30d: number | null;
  nowSec: number;
  sources?: string[];
}

export function buildOpportunityIntelligence(input: OpportunityIntelligenceInput): OpportunityIntelligence {
  const { summary, quality, qualityReasons, outlier, circulationObserved, circulationSource, nowSec } = input;
  const ageSeconds = summary.lastObservedAt != null ? Math.max(0, nowSec - summary.lastObservedAt) : null;
  const scored = scoreOpportunityIntelligence(input);
  const liquidityTier: DealLiquidityTier = circulationObserved === 0 ? "unknown" : summary.liquidityTier;
  const basisParts = [
    `observation density ${summary.points30d} points / ${summary.distinctDays30d} distinct days in ${DEAL_WINDOW_30D_SECONDS / 86_400}d`,
    circulationObserved != null ? `Torn-reported circulation ${circulationObserved}` : "circulation not reported",
    input.saleDaysObserved30d == null
      ? "no sale observations"
      : `${input.saleDaysObserved30d} observed sale days in 30d`,
  ];
  return {
    scoreVersion: INTELLIGENCE_SCORE_VERSION,
    score: scored.score,
    scoreCap: scored.scoreCap,
    factors: scored.factors,
    economics: input.economics,
    dataQuality: quality,
    qualityReasons: outlier ? [...qualityReasons, "current_price_outlier_vs_30d_median"] : qualityReasons,
    liquidityEvidence: {
      tier: liquidityTier,
      circulationObserved,
      circulationSource,
      saleDaysObserved30d: input.saleDaysObserved30d ?? null,
      basis: basisParts.join("; "),
    },
    freshness: {
      lastObservedAt: summary.lastObservedAt,
      ageSeconds,
      status: classifyFreshness(ageSeconds),
    },
    provenance: {
      figures: "estimated",
      sources: input.sources ?? ["torn_items_market_price", "TornItemPriceSnapshot"],
    },
  };
}
