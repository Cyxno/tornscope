import { z } from "zod";

/** 2.18.2 Portfolio Intelligence — shared contracts. */

export const PORTFOLIO_INTELLIGENCE_WINDOWS = ["30d", "90d", "180d", "all"] as const;
export type PortfolioIntelligenceWindow = (typeof PORTFOLIO_INTELLIGENCE_WINDOWS)[number];
export const PortfolioIntelligenceWindowSchema = z.enum(PORTFOLIO_INTELLIGENCE_WINDOWS);

export interface PortfolioPerformanceView {
  investedCost: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  realizedPnl: number;
  realizedPnlComplete: boolean;
  /**
   * Current estimated unrealized P&L on open holdings + cumulative realized P&L
   * from the complete journal. Null when unrealized P&L or realized history is
   * incomplete. NOT a time-weighted or capital-weighted period return.
   */
  totalReturn: number | null;
  /** totalReturn ÷ current known investedCost of open holdings; null when either is unavailable. */
  roiPct: number | null;
  pricedPositions: number;
  unknownBasisPositions: number;
  unpricedPositions: number;
  /** Weighted by invested cost (or quantity when basis unknown), informative estimate. */
  averageHoldingDays: number | null;
  equityCurve: Array<{
    day: string;
    investedCost: number | null;
    marketValue: number | null;
    /**
     * Estimated holdings market value + known journal cash; null when market
     * value or cash is unknown. With partial price coverage, marketValue and
     * totalEquity include priced holdings only (see coveragePct).
     */
    totalEquity: number | null;
    /** Cumulative known journal cash up to this day; null if cash is incomplete. */
    cashBalance: number | null;
    /** Fraction of open quantity with both known basis and fresh (<=48h) price. */
    coveragePct: number;
  }>;
}

export interface PortfolioAllocationView {
  /** Known journal cash (deposits − withdrawals ± priced buy/sell cash flows). */
  cashBalance: number | null;
  cashComplete: boolean;
  investedCapital: number | null;
  totalCapital: number | null;
  /** Consistent basis used for shares/HHI: uniform fresh market value, uniform known cost basis, or null (incomplete). */
  valuationBasis: "market_value" | "cost_basis" | null;
  /** True only when every open holding is valued on the same basis with a positive denominator. */
  valuationComplete: boolean;
  /** Herfindahl–Hirschman concentration index over current holdings, always in [0, 1], or null when valuation is incomplete. */
  hhi: number | null;
  categories: Array<{
    category: string;
    invested: number | null;
    marketValue: number | null;
    sharePct: number | null;
    positionCount: number;
  }>;
  exposureByItem: Array<{
    itemId: number;
    name: string;
    category: string;
    invested: number | null;
    marketValue: number | null;
    sharePct: number | null;
  }>;
  /**
   * Explicit allocation checkpoints derived from as-of replays. Historical
   * category attribution is intentionally unavailable (Torn's catalog has no
   * historical category per day), so topCategory/topCategorySharePct are null.
   */
  allocationChanges: Array<{
    day: string;
    topCategory: string | null;
    topCategorySharePct: number | null;
    /** Cash ÷ (priced holdings market value + cash) when both are known; else null. */
    cashPctOfTotal: number | null;
  }>;
}

export interface PortfolioPositionIntelligenceView {
  itemId: number;
  name: string;
  category: string;
  quantity: number;
  invested: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
  realizedPnl: number;
  realizedPnlComplete: boolean;
  /** unrealizedPnl + realizedPnl; null when unrealized is unknown or realized P&L is incomplete. */
  totalReturn: number | null;
  totalRoiPct: number | null;
  holdingDays: number | null;
  sharePct: number | null;
  saleDays30d: number | null;
  circulationObserved: number | null;
  provenance: "estimated" | "unknown";
}

export interface PortfolioRiskFlag {
  kind: "concentration" | "low_liquidity" | "large_unrealized_loss" | "tied_up_capital" | "unknown_basis" | "stale_valuation";
  severity: "medium" | "high";
  itemId?: number;
  evidence: string;
}

export interface PortfolioIntelligenceTruncation {
  /** Journal rows are bounded to the newest N; truncated means earlier history is unavailable. */
  transactions: {
    limit: number;
    returned: number;
    truncated: boolean;
    order: string;
  };
  /** Price snapshots are bounded fairly per item and never include observations after asOf. */
  priceSnapshots: {
    /** Total row budget across all requested items. */
    limit: number;
    /** Water-filled base fair per-item level (limit ÷ items with enough history). */
    perItemLimit: number;
    /** Highest per-item cap after water-filling; at most perItemLimit + 1. */
    maxPerItemLimit: number;
    returned: number;
    truncated: boolean;
    order: string;
    asOfSec: number;
  };
}

export interface PortfolioIntelligenceResponse {
  window: PortfolioIntelligenceWindow;
  generatedAt: number;
  performance: PortfolioPerformanceView;
  allocation: PortfolioAllocationView;
  investmentAnalysis: {
    bestPerformers: PortfolioPositionIntelligenceView[];
    worstPerformers: PortfolioPositionIntelligenceView[];
    underperformers: PortfolioPositionIntelligenceView[];
    longHeld: PortfolioPositionIntelligenceView[];
    /** Explicitly `inferred` comparison against gated opportunity ROI; never a recommendation. */
    opportunityCost: {
      evidenceClass: "inferred";
      medianPositionRoiPct: number | null;
      medianOpportunityRoiPct: number | null;
      candidateCount: number;
      statement: string;
    };
  };
  riskFlags: PortfolioRiskFlag[];
  /** Bounded-read metadata (2.18.7) when returned by the service. */
  truncation?: PortfolioIntelligenceTruncation;
  disclosures: string[];
}

export const PORTFOLIO_INTELLIGENCE_DISCLOSURES = [
  "The personal transaction ledger is the sole source of truth; an item's position is its deterministic replay (occurredAt, createdAt, id), never a market estimate.",
  "Unknown cost basis stays unknown (null), never 0; incomplete realized P&L is flagged realizedPnlComplete=false.",
  "Market valuations use Torn's reported catalog/observed prices and are always 'estimated' — never an executable sale price, sales volume or guaranteed fill.",
  "Cash figures reconstruct only the journal's own cash deposit/withdrawal and priced buy/sell flows; item deposits, withdrawals and adjustments are asset conversions, never cash movements or losses. A cash deposit/withdrawal with an unknown amount leaves cashBalance null and cashComplete=false; it is never treated as $0.",
  "Historical equity and allocation points replay only transactions and price observations at or before each as-of day (strict no look-ahead); unpriced holdings are excluded from the priced marketValue and disclosed via coveragePct. Historical category attribution is unavailable and never backfilled with today's category labels.",
  "Allocation shares and HHI use one consistent valuation basis (uniform fresh market value or, when no holding is priced, uniform known cost basis); mixed priced/unpriced or unknown-basis holdings yield null shares and HHI rather than combining incompatible bases.",
  "totalReturn = current estimated unrealized P&L on open holdings + cumulative realized P&L from the complete journal; roiPct divides that by the current known invested cost of open holdings. It is not a time-weighted or capital-weighted period return.",
  "Holding periods are approximate days since each item's first journal acquisition (weighted across positions by known basis or quantity); opportunity-cost comparisons are informative inferences, not recommendations or realized performance guarantees.",
] as const;
