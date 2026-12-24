import { z } from "zod";

/**
 * 2.18.1 Market Intelligence Expansion — shared contracts.
 *
 * Sale observations (Torn `/market/{id}/itemhistory`) live in their own
 * source/table and are NEVER mixed with catalog-price snapshots. Null
 * `salePrice` is a real "no sales that day" observation, never a $0 sale.
 */

export const MARKET_WINDOWS = ["7d", "30d", "90d", "180d"] as const;
export type MarketWindow = (typeof MARKET_WINDOWS)[number];
export const MarketWindowSchema = z.enum(MARKET_WINDOWS);

export const MARKET_SALE_SOURCE = "market_itemhistory_daily_average" as const;

export const CollectSaleHistoryInputSchema = z.object({
  /** 1..5 catalog item ids, per explicit user action (never background polled). */
  itemIds: z.array(z.number().int().positive().max(10_000_000)).min(1).max(5),
  /** Optional inclusive unix-second lower bound (<=180d, never future). */
  from: z.number().int().positive().optional(),
  /** Optional inclusive unix-second upper bound (never future). */
  to: z.number().int().positive().optional(),
});
export type CollectSaleHistoryInput = z.infer<typeof CollectSaleHistoryInputSchema>;

export interface SaleObservationPoint {
  /** UTC day key YYYY-MM-DD (the observation's day, not the collection day). */
  day: string;
  /** Daily average sale price; null = Torn reported NO SALES that day. */
  salePrice: number | null;
  circulation: number | null;
}

export interface SaleCoverage {
  window: MarketWindow;
  fromDay: string;
  toDay: string;
  distinctDays: number;
  saleDays: number;
  noSaleDays: number;
  firstDay: string | null;
  latestDay: string | null;
  /** Percent of the window's calendar days with at least one observation. */
  coveragePct: number;
  /** True only when the window is evidenced from its start and meets the min day gate. */
  supported: boolean;
  unsupportedReason: string | null;
  freshness: "fresh" | "aging" | "stale" | "unknown";
  ageHours: number | null;
  provenance: "observed";
}

export interface CategoryHeatCell {
  category: string;
  itemCount: number;
  observedItemCount: number;
  saleDayCount: number;
  noSaleDayCount: number;
  medianSalePrice: number | null;
  medianCatalogChange7dPct: number | null;
  /** Observed sale days / (items × window days) × 100, 1dp — activity density, NOT volume. */
  activityDensityPct: number;
  evidence: string;
}

export interface MarketHeatmapResponse {
  window: MarketWindow;
  generatedAt: number;
  coverage: SaleCoverage;
  categories: CategoryHeatCell[];
  disclosures: string[];
}

export interface MarketTrendPoint {
  day: string;
  medianSalePrice: number | null;
  medianCatalogPrice: number | null;
  saleDays: number;
  noSaleDays: number;
}

export interface MarketTrendsResponse {
  window: MarketWindow;
  generatedAt: number;
  coverage: SaleCoverage;
  series: MarketTrendPoint[];
  /** Observed sale-price median change over the last 7d vs previous 7d, separate from catalog price. */
  change7dSalePct: number | null;
  change7dCatalogPct: number | null;
  provenance: "observed";
  disclosures: string[];
}

export interface LiquidityItemView {
  itemId: number;
  name: string;
  category: string;
  saleDays: number;
  noSaleDays: number;
  observedDays: number;
  /** Real Torn-reported circulation (latest observed), null when unknown. */
  circulationObserved: number | null;
  avgSalePrice: number | null;
  lastSalePrice: number | null;
  lastSaleDay: string | null;
  /** observedDays / saleDays: historical observation ratio, explicitly an ESTIMATE. */
  inferredDaysToSell: number | null;
  evidenceClass: "historical_observation" | "estimate" | "missing_information";
  tier: "strong" | "moderate" | "limited" | "unknown";
  basis: string;
}

export interface MarketLiquidityResponse {
  window: MarketWindow;
  generatedAt: number;
  coverage: SaleCoverage;
  items: LiquidityItemView[];
  disclosures: string[];
}

export interface MarketAnomalyView {
  itemId: number;
  name: string;
  category: string;
  kind: "misleading_catalog_price" | "sale_price_spike" | "sale_price_drop" | "circulation_change";
  severity: "medium" | "high";
  observedValue: number;
  referenceValue: number;
  changePct: number;
  daysObserved: number;
  evidence: string;
  /** True when Torn's catalog price diverges >3x from observed sale median. */
  misleadingCatalogPrice: boolean;
}

export interface MarketAnomaliesResponse {
  window: MarketWindow;
  generatedAt: number;
  coverage: SaleCoverage;
  anomalies: MarketAnomalyView[];
  disclosures: string[];
}

export interface CollectSaleHistoryResponse {
  generatedAt: number;
  source: typeof MARKET_SALE_SOURCE;
  /** Items freshly collected from Torn this call. */
  collectedItems: number[];
  /** Items skipped because their last collection is <24h old. */
  cachedItems: number[];
  observationRows: number;
  noSaleDays: number;
  /** Per-item errors (Unstable endpoint): failures never overwrite stored data. */
  errors: Array<{ itemId: number; reason: string }>;
  /** Explicit note that this endpoint is Unstable and opt-in only. */
  disclosures: string[];
}

/** Explicit bounded-read metadata for market analytics inputs (2.18.5). */
export interface MarketDataTruncation {
  truncated: boolean;
  catalog: { limit: number; returned: number; truncated: boolean; order: string };
  sales: { limit: number; returned: number; truncated: boolean; order: string };
  snapshots: { limit: number; returned: number; truncated: boolean; order: string };
}

/** Shared disclosure strings — reused verbatim by API and UI. */
export const MARKET_INTELLIGENCE_DISCLOSURES = [
  "Sale observations come from Torn's public /market/{id}/itemhistory (Unstable), collected only by explicit user action, at most 5 items per call and cached 24h per item.",
  "itemhistory.price = null is a real 'no sales that day' observation — never a $0 sale and never missing data. No sales volume or executable order book is published by Torn.",
  "Catalog market_price snapshots and itemhistory sale averages are separate series and are never combined into one statistic.",
  "A window is marked supported only when its observations reach back to the window start and meet the minimum distinct-day coverage gate; unsupported windows stay unavailable rather than extrapolated.",
  "Estimated days-to-sell is a historical observation ratio (observed days ÷ sale days), not a guarantee or a predicted fill time.",
] as const;
