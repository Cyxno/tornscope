/**
 * Trading Intelligence contracts (2.18.0) — additive to Deal Finder (2.14.2).
 *
 * Every score is explainable: factors carry their exact numeric evidence and
 * formula band. Every opportunity carries provenance, data-quality and
 * freshness disclosures. No volume, sale price or liquidity is invented:
 * when Torn did not report a figure, it is null/unknown.
 *
 * v1 Deal Finder fields (DealEvaluationView) are preserved unchanged so
 * existing clients and alerts keep working; the `intelligence` block is
 * strictly additive.
 */
import { z } from "zod";
import type { DealChannel, DealLiquidityTier } from "./deal.js";

export const INTELLIGENCE_SCORE_VERSION = "2.18.0" as const;

export type IntelligenceDataQuality = "high" | "medium" | "low" | "insufficient";
export type IntelligenceFreshnessStatus = "fresh" | "aging" | "stale" | "unknown";
export type IntelligenceSellPriceBasis = "median_30d" | "conservative_quartile_30d" | "latest_observed";
export type IntelligenceProvenance = "observed" | "calculated" | "estimated" | "inferred" | "unavailable";

export interface IntelligenceFactor {
  key: string;
  label: string;
  points: number;
  max: number;
  /** Human-readable exact inputs/formula band that produced `points`. */
  evidence: string;
}

export interface OpportunityEconomics {
  quantity: number;
  channel: DealChannel;
  feeBps: number;
  /** Source-dated fee assumption note from DEAL_FEE_PRESETS or override text. */
  feeAssumptionNote: string;
  /** Per-unit buy price (current Torn-reported catalog price). */
  buyPrice: number;
  /** Per-unit expected sale price (user-visible assumption). */
  expectedSellPrice: number;
  sellPriceBasis: IntelligenceSellPriceBasis;
  grossBuy: number;
  grossSell: number;
  saleFee: number;
  otherCosts: number;
  /** Theoretical net profit in integer dollars; null if out of safe range. */
  netProfit: number | null;
  /** netProfit / grossBuy × 100 (2dp); null when grossBuy is 0. */
  netPct: number | null;
  /** Alias of netPct expressed as return on capital (2dp). */
  roiPct: number | null;
  capitalRequired: number;
  /** Break-even sell price per unit under the same fee rule. */
  breakEvenSellPrice: number | null;
  /** Market-derived figures are always estimates, never promises. */
  provenance: "estimated";
}

export interface OpportunityIntelligence {
  scoreVersion: typeof INTELLIGENCE_SCORE_VERSION;
  /** 0..100, or null when hard gates fail. Ranking aid, not a probability. */
  score: number | null;
  /** Coverage/quality cap applied to `score` (39 / 59 / 100). */
  scoreCap: number;
  /** Itemised, evidence-backed factors summing to the uncapped score. */
  factors: IntelligenceFactor[];
  economics: OpportunityEconomics | null;
  dataQuality: IntelligenceDataQuality;
  /** Machine-readable reasons for the quality classification. */
  qualityReasons: string[];
  liquidityEvidence: {
    tier: DealLiquidityTier;
    /** Real Torn circulation count when reported; null when unknown. */
    circulationObserved: number | null;
    circulationSource: string | null;
    /** Real observed sale days in 30d from 2.18.1 itemhistory (null until collected). */
    saleDaysObserved30d: number | null;
    /** Exact basis of the tier — observation evidence, never sales volume. */
    basis: string;
  };
  freshness: {
    lastObservedAt: number | null;
    ageSeconds: number | null;
    status: IntelligenceFreshnessStatus;
  };
  provenance: {
    /** How computed figures should be read. */
    figures: "estimated";
    /** Actual data sources behind this row. */
    sources: string[];
  };
}

export interface OpportunityIntelligenceView {
  itemId: number;
  name: string | null;
  type: string | null;
  currentPrice: number | null;
  referencePrice: number | null;
  deviationPct: number | null;
  onWatchlist: boolean;
  inPortfolio: boolean;
  targetMatches: boolean;
  intelligence: OpportunityIntelligence;
}

export interface IntelligenceDashboard {
  generatedAt: number;
  /** Exact trailing window on which all opportunity figures are computed. */
  window: { fromSec: number; toSec: number };
  /** Fee assumption used for the economics shown on this dashboard. */
  feeAssumptionNote: string;
  topByScore: OpportunityIntelligenceView[];
  topByRoi: OpportunityIntelligenceView[];
  topByNetProfit: OpportunityIntelligenceView[];
  /** Observed market activity across gated opportunities (never invented). */
  marketActivity: {
    gatedItemCount: number;
    itemsWithSharpDrop7d: number;
    itemsWithSharpRise7d: number;
    medianChange7dPct: number | null;
    freshObservationCount: number;
  };
  /** Active watchlist items that pass gates, ranked by intelligence score. */
  watchlistOpportunities: OpportunityIntelligenceView[];
  /** Enabled target summary from existing data, with freshness gating. */
  targetSummary: {
    enabled: number;
    satisfiedNow: number;
  };
  /** User's existing portfolio exposure to the surfaced opportunities. */
  portfolioExposure: {
    /** Current long positions also appearing in gated opportunities. */
    overlappingPositions: number;
    /** Known total cost basis of those overlapping positions; null when unknown. */
    overlappingInvested: number | null;
    /** Estimated market value of those positions; null when unpriced. */
    overlappingMarketValue: number | null;
    /** Positions with a known basis and an estimated value (coverage). */
    valuedOverlappingPositions: number;
    totalHeldPositions: number;
  };
  /** Coverage, quality and limitation disclosures visible in API and UI. */
  disclosures: {
    catalogPricedCount: number;
    gatedOpportunityCount: number;
    byDataQuality: Record<IntelligenceDataQuality, number>;
    staleOrThinExcluded: boolean;
    notes: string[];
  };
}

/* -------------------------------------------------------------------------- */
/* Input schemas (strict, bounded)                                             */
/* -------------------------------------------------------------------------- */

export const IntelligenceChannelsSchema = z.enum(["item_market", "item_market_anonymous", "bazaar", "direct_trade"]);
export const IntelligenceSellPriceBasisSchema = z.enum(["median_30d", "conservative_quartile_30d", "latest_observed"]);

export const IntelligenceOpportunityFiltersSchema = z
  .object({
    minNetProfit: z.number().int().min(-1_000_000_000_000_000).max(1_000_000_000_000_000).optional(),
    minRoiPct: z.number().min(-100).max(10_000).optional(),
    channel: IntelligenceChannelsSchema.optional(),
    quantity: z.number().int().min(1).max(10_000).optional(),
    feeBps: z.number().int().min(0).max(10_000).optional(),
    sellPriceBasis: IntelligenceSellPriceBasisSchema.optional(),
  })
  .strict();
