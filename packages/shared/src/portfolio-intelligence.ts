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
  /** realizedPnl + unrealizedPnl; null when unrealized is unknown. */
  totalReturn: number | null;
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
  /** Herfindahl–Hirschman concentration index over current holdings (0..1). */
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
  /** Explicit category/allocation change checkpoints derived from as-of replays. */
  allocationChanges: Array<{
    day: string;
    topCategory: string | null;
    topCategorySharePct: number | null;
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
  disclosures: string[];
}

export const PORTFOLIO_INTELLIGENCE_DISCLOSURES = [
  "The personal transaction ledger is the sole source of truth; an item's position is its deterministic replay (occurredAt, createdAt, id), never a market estimate.",
  "Unknown cost basis stays unknown (null), never 0; incomplete realized P&L is flagged realizedPnlComplete=false.",
  "Market valuations use Torn's reported catalog/observed prices and are always 'estimated' — never an executable sale price, sales volume or guaranteed fill.",
  "Cash figures reconstruct only the journal's own cash deposit/withdrawal and priced buy/sell flows; item deposits, withdrawals and adjustments are asset conversions, never cash movements or losses.",
  "Historical equity and allocation points replay only transactions and price observations at or before each as-of day (strict no look-ahead); unpriced holdings are excluded from the priced marketValue and disclosed via coveragePct.",
  "Holding periods and opportunity-cost comparisons are informative estimates/inferences, not recommendations or realized performance guarantees.",
] as const;
