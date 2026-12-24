/**
 * Market Intelligence pure analytics (2.18.1).
 *
 * Deterministic, evidence-bound computations over TWO strictly separate
 * observed series:
 *   - catalog price snapshots (Torn's reported market_price, never a sale)
 *   - itemhistory daily sale observations (nullable price: null = no sales)
 *
 * No I/O, no wall-clock reads (nowSec and generatedAt are passed in), no
 * randomness, no invented sale volume, order book, or executable price.
 * Unsupported windows are stated explicitly, never extrapolated.
 */
import {
  MARKET_INTELLIGENCE_DISCLOSURES,
  type CategoryHeatCell,
  type LiquidityItemView,
  type MarketAnomaliesResponse,
  type MarketAnomalyView,
  type MarketDataTruncation,
  type MarketHeatmapResponse,
  type MarketLiquidityResponse,
  type MarketTrendPoint,
  type MarketTrendsResponse,
  type MarketWindow,
  type SaleCoverage,
  type SaleObservationPoint,
} from "@tornscope/shared";

export const MARKET_WINDOW_DAYS: Record<MarketWindow, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "180d": 180,
};

/** Minimum distinct observed days for a window to be considered supported. */
export const MARKET_WINDOW_MIN_DAYS: Record<MarketWindow, number> = {
  "7d": 3,
  "30d": 7,
  "90d": 14,
  "180d": 21,
};

export interface MarketCatalogItem {
  itemId: number;
  name: string;
  category: string;
  marketPrice: number | null;
  circulation: number | null;
}

export interface MarketCatalogPricePoint {
  day: string;
  price: number;
}

export type SalePointsByItem = Map<number, SaleObservationPoint[]>;
export type CatalogPricesByItem = Map<number, MarketCatalogPricePoint[]>;

export interface MarketAnalyticsInputs {
  salesByItem: SalePointsByItem;
  catalogByItem: Map<number, MarketCatalogItem>;
  catalogPricesByItem: CatalogPricesByItem;
  window: MarketWindow;
  nowSec: number;
  generatedAt?: number;
  /** Explicit bounded-read metadata (2.18.5); appended to response disclosures. */
  truncation?: MarketDataTruncation;
}

/** Human-readable truncation notes derived from the exact bounded read metadata. */
export function marketTruncationDisclosures(t?: MarketDataTruncation): string[] {
  if (!t || !t.truncated) return [];
  const notes: string[] = [];
  if (t.catalog.truncated) {
    notes.push(`Catalog selection was truncated at ${t.catalog.limit} items (${t.catalog.order}); other priced items are excluded from this view.`);
  }
  if (t.sales.truncated) {
    notes.push(`Sale observations were truncated to the newest ${t.sales.limit} rows across all items (${t.sales.order}); earlier days in this window are excluded and coverage may be understated.`);
  }
  if (t.snapshots.truncated) {
    notes.push(`Catalog price snapshots were truncated to the newest ${t.snapshots.limit} rows across all items (${t.snapshots.order}); earlier history in this window is excluded.`);
  }
  return notes;
}

const DAY_MS = 86_400_000;
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

/** UTC day key (YYYY-MM-DD) for a unix-second instant. */
export function marketDayKey(epochSec: number): string {
  return new Date(Math.floor(epochSec) * 1000).toISOString().slice(0, 10);
}

/** Convert a UTC day key back to unix seconds at 00:00:00Z. */
export function marketDayStartSec(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000);
}

/** Window calendar days [fromDay .. toDay] inclusive (UTC). */
export function marketWindowDays(window: MarketWindow, nowSec: number): string[] {
  const count = MARKET_WINDOW_DAYS[window];
  const today = marketDayKey(nowSec);
  const todaySec = marketDayStartSec(today);
  const days: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) days.push(marketDayKey(todaySec - i * DAY_MS / 1000));
  return days;
}

export function marketMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

export function coefficientOfVariation(values: readonly number[]): number | null {
  const positive = values.filter((v) => v > 0);
  if (positive.length < 2) return null;
  const mean = positive.reduce((a, b) => a + b, 0) / positive.length;
  if (mean <= 0) return null;
  const variance = positive.reduce((a, b) => a + (b - mean) ** 2, 0) / positive.length;
  return Math.sqrt(variance) / mean;
}

function clampPct(num: number, den: number): number | null {
  if (den <= 0) return null;
  return round2((num / den) * 100);
}

/** Normalize input points to one deterministic record per UTC day within the window. */
function windowedSalePoints(points: readonly SaleObservationPoint[] | undefined, days: readonly string[]): SaleObservationPoint[] {
  if (points == null || points.length === 0) return [];
  const allowed = new Set(days);
  const byDay = new Map<string, SaleObservationPoint>();
  for (const p of points) {
    if (!allowed.has(p.day) || byDay.has(p.day)) continue;
    byDay.set(p.day, { day: p.day, salePrice: p.salePrice, circulation: p.circulation });
  }
  return days.filter((d) => byDay.has(d)).map((d) => byDay.get(d)!);
}

function windowedCatalogPrices(points: readonly MarketCatalogPricePoint[] | undefined, days: readonly string[]): MarketCatalogPricePoint[] {
  if (points == null || points.length === 0) return [];
  const allowed = new Set(days);
  const byDay = new Map<string, number>();
  for (const p of points) if (allowed.has(p.day) && p.price > 0 && !byDay.has(p.day)) byDay.set(p.day, p.price);
  return days.filter((d) => byDay.has(d)).map((d) => ({ day: d, price: byDay.get(d)! }));
}

/**
 * Coverage of the sale-observation series across ALL items in the window.
 * `supported` requires observations reaching back to the window start (≤2d
 * slack) AND at least MARKET_WINDOW_MIN_DAYS[window] distinct observed UTC
 * days. Otherwise the window is disclosed as unsupported (never filled in).
 */
export function assessSaleCoverage(salesByItem: SalePointsByItem, window: MarketWindow, nowSec: number): SaleCoverage {
  const days = marketWindowDays(window, nowSec);
  const fromDay = days[0]!;
  const toDay = days[days.length - 1]!;
  const observedDays = new Set<string>();
  let saleDays = 0;
  let noSaleDays = 0;
  for (const points of salesByItem.values()) {
    for (const p of windowedSalePoints(points, days)) {
      observedDays.add(p.day);
      if (p.salePrice == null) noSaleDays += 1;
      else saleDays += 1;
    }
  }
  const sorted = [...observedDays].sort();
  const firstDay = sorted[0] ?? null;
  const latestDay = sorted[sorted.length - 1] ?? null;
  const minDays = MARKET_WINDOW_MIN_DAYS[window];
  const startsAtWindow = firstDay != null && marketDayStartSec(firstDay) <= marketDayStartSec(fromDay) + 2 * DAY_MS / 1000;
  let unsupportedReason: string | null = null;
  if (firstDay == null) unsupportedReason = "no_sale_observations";
  else if (sorted.length < minDays) unsupportedReason = `insufficient_distinct_days:${sorted.length}/${minDays}`;
  else if (!startsAtWindow) unsupportedReason = `history_does_not_reach_window_start:${firstDay}>${fromDay}`;
  const ageHours = latestDay != null ? round1((nowSec - marketDayStartSec(latestDay)) / 3600) : null;
  const freshness = ageHours == null ? "unknown" : ageHours <= 24 ? "fresh" : ageHours <= 48 ? "aging" : "stale";
  return {
    window,
    fromDay,
    toDay,
    distinctDays: sorted.length,
    saleDays,
    noSaleDays,
    firstDay,
    latestDay,
    coveragePct: round1((sorted.length / days.length) * 100),
    supported: unsupportedReason === null,
    unsupportedReason,
    freshness,
    ageHours,
    provenance: "observed",
  };
}

function changePct(last: number | null, first: number | null): number | null {
  if (last == null || first == null || first <= 0) return null;
  return round2(((last - first) / first) * 100);
}

/** Category-level activity heatmap; activityDensityPct is observation density, NOT sales volume. */
export function buildCategoryHeatmap(input: MarketAnalyticsInputs): MarketHeatmapResponse {
  const { salesByItem, catalogByItem, catalogPricesByItem, window, nowSec } = input;
  const days = marketWindowDays(window, nowSec);
  const coverage = assessSaleCoverage(salesByItem, window, nowSec);
  const groups = new Map<string, MarketCatalogItem[]>();
  for (const item of catalogByItem.values()) {
    const list = groups.get(item.category) ?? [];
    list.push(item);
    groups.set(item.category, list);
  }
  const categories: CategoryHeatCell[] = [];
  for (const [category, items] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const allPrices: number[] = [];
    const allCatalogPrices: number[] = [];
    let saleDayCount = 0;
    let noSaleDayCount = 0;
    let observedItemCount = 0;
    for (const item of items) {
      const salePoints = windowedSalePoints(salesByItem.get(item.itemId), days);
      if (salePoints.length > 0) observedItemCount += 1;
      for (const p of salePoints) {
        if (p.salePrice == null) noSaleDayCount += 1;
        else {
          saleDayCount += 1;
          allPrices.push(p.salePrice);
        }
      }
      const prices = windowedCatalogPrices(catalogPricesByItem.get(item.itemId), days);
      if (prices.length >= 2) allCatalogPrices.push(changePct(prices[prices.length - 1]!.price, prices[0]!.price) ?? 0);
    }
    const denom = items.length * days.length;
    categories.push({
      category,
      itemCount: items.length,
      observedItemCount,
      saleDayCount,
      noSaleDayCount,
      medianSalePrice: marketMedian(allPrices),
      medianCatalogChange7dPct: marketMedian(allCatalogPrices),
      activityDensityPct: denom > 0 ? round1((saleDayCount / denom) * 100) : 0,
      evidence: `sale-day observations ${saleDayCount}, explicit no-sale days ${noSaleDayCount}, observed items ${observedItemCount}/${items.length} over ${days.length}d (density is observation rate, not sales volume)`,
    });
  }
  return {
    window,
    generatedAt: input.generatedAt ?? nowSec * 1000,
    coverage,
    categories,
    disclosures: [...MARKET_INTELLIGENCE_DISCLOSURES, ...marketTruncationDisclosures(input.truncation)],
  };
}

/** Day-by-day medians of observed sale prices AND catalog prices, kept separate. */
export function buildMarketTrends(input: MarketAnalyticsInputs): MarketTrendsResponse {
  const { salesByItem, catalogByItem, catalogPricesByItem, window, nowSec } = input;
  const days = marketWindowDays(window, nowSec);
  const coverage = assessSaleCoverage(salesByItem, window, nowSec);
  const saleByDay = new Map<string, number[]>();
  const noSaleByDay = new Map<string, number>();
  const catalogByDay = new Map<string, number[]>();
  for (const points of salesByItem.values()) {
    for (const p of windowedSalePoints(points, days)) {
      if (p.salePrice == null) noSaleByDay.set(p.day, (noSaleByDay.get(p.day) ?? 0) + 1);
      else {
        const arr = saleByDay.get(p.day) ?? [];
        arr.push(p.salePrice);
        saleByDay.set(p.day, arr);
      }
    }
  }
  for (const points of catalogPricesByItem.values()) {
    for (const p of windowedCatalogPrices(points, days)) {
      const arr = catalogByDay.get(p.day) ?? [];
      arr.push(p.price);
      catalogByDay.set(p.day, arr);
    }
  }
  const series: MarketTrendPoint[] = days.map((day) => ({
    day,
    medianSalePrice: marketMedian(saleByDay.get(day) ?? []),
    medianCatalogPrice: marketMedian(catalogByDay.get(day) ?? []),
    saleDays: (saleByDay.get(day) ?? []).length,
    noSaleDays: noSaleByDay.get(day) ?? 0,
  }));
  const last7 = series.slice(-7);
  const prev7 = series.slice(-14, -7);
  const medianLast7 = marketMedian(last7.map((p) => p.medianSalePrice).filter((v): v is number => v != null));
  const medianPrev7 = marketMedian(prev7.map((p) => p.medianSalePrice).filter((v): v is number => v != null));
  const catalogLast = [...series].reverse().find((p) => p.medianCatalogPrice != null)?.medianCatalogPrice ?? null;
  const catalogFirst = series.find((p) => p.medianCatalogPrice != null)?.medianCatalogPrice ?? null;
  void catalogByItem; // catalog item names are not needed for aggregate medians
  return {
    window,
    generatedAt: input.generatedAt ?? nowSec * 1000,
    coverage,
    series,
    change7dSalePct: changePct(medianLast7, medianPrev7),
    change7dCatalogPct: changePct(catalogLast, catalogFirst),
    provenance: "observed",
    disclosures: [...MARKET_INTELLIGENCE_DISCLOSURES, ...marketTruncationDisclosures(input.truncation)],
  };
}

/** Per-item observed liquidity; days-to-sell is explicitly an ESTIMATE. */
export function buildMarketLiquidity(input: MarketAnalyticsInputs, limit = 50): MarketLiquidityResponse {
  const { salesByItem, catalogByItem, window, nowSec } = input;
  const days = marketWindowDays(window, nowSec);
  const coverage = assessSaleCoverage(salesByItem, window, nowSec);
  const items: LiquidityItemView[] = [];
  for (const [itemId, cat] of [...catalogByItem].sort(([a], [b]) => a - b)) {
    const points = windowedSalePoints(salesByItem.get(itemId), days);
    if (points.length === 0) continue;
    const priced = points.filter((p) => p.salePrice != null);
    const saleDays = priced.length;
    const noSaleDays = points.length - saleDays;
    const prices = priced.map((p) => p.salePrice!);
    const sorted = [...points].sort((a, b) => a.day.localeCompare(b.day));
    const lastPriced = sorted.filter((p) => p.salePrice != null).at(-1) ?? null;
    const circulations = sorted.map((p) => p.circulation).filter((c): c is number => c != null);
    const circulationObserved = circulations.at(-1) ?? null;
    const inferredDaysToSell = saleDays >= 3 ? round1(points.length / saleDays) : null;
    const avgSalePrice = prices.length > 0 ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : null;
    const tier = saleDays >= Math.max(3, Math.ceil(days.length * 0.3)) && noSaleDays < days.length * 0.5
      ? "strong"
      : saleDays >= 3
        ? "moderate"
        : saleDays >= 1
          ? "limited"
          : "unknown";
    items.push({
      itemId,
      name: cat.name,
      category: cat.category,
      saleDays,
      noSaleDays,
      observedDays: points.length,
      circulationObserved,
      avgSalePrice,
      lastSalePrice: lastPriced?.salePrice ?? null,
      lastSaleDay: lastPriced?.day ?? null,
      inferredDaysToSell,
      evidenceClass: inferredDaysToSell != null ? "estimate" : saleDays > 0 ? "historical_observation" : "missing_information",
      tier,
      basis: `${saleDays} observed sale day(s), ${noSaleDays} explicit no-sale day(s) in ${points.length} observed day(s); real circulation ${circulationObserved ?? "unknown"}; estimated days-to-sell = observed days ÷ sale days (not a predicted fill time)`,
    });
  }
  return {
    window,
    generatedAt: input.generatedAt ?? nowSec * 1000,
    coverage,
    items: items.slice(0, Math.max(1, Math.min(limit, 200))),
    disclosures: [...MARKET_INTELLIGENCE_DISCLOSURES, ...marketTruncationDisclosures(input.truncation)],
  };
}

/** Explicit anomalies with exact evidence and misleading-catalog-price flags. */
export function buildMarketAnomalies(input: MarketAnalyticsInputs): MarketAnomaliesResponse {
  const { salesByItem, catalogByItem, catalogPricesByItem, window, nowSec } = input;
  const days = marketWindowDays(window, nowSec);
  const coverage = assessSaleCoverage(salesByItem, window, nowSec);
  const anomalies: MarketAnomalyView[] = [];
  for (const [itemId, cat] of [...catalogByItem].sort(([a], [b]) => a - b)) {
    const points = windowedSalePoints(salesByItem.get(itemId), days);
    const priced = points.filter((p) => p.salePrice != null);
    const prices = priced.map((p) => p.salePrice!);
    const saleMedian = marketMedian(prices);
    const overallMedian = marketMedian(prices);
    // 1. Catalog headline price diverges >3x from observed sale median.
    if (cat.marketPrice != null && saleMedian != null && saleMedian > 0 && priced.length >= 3) {
      const ratio = cat.marketPrice / saleMedian;
      if (ratio >= 3 || ratio <= 1 / 3) {
        anomalies.push({
          itemId,
          name: cat.name,
          category: cat.category,
          kind: "misleading_catalog_price",
          severity: ratio >= 10 || ratio <= 0.1 ? "high" : "medium",
          observedValue: cat.marketPrice,
          referenceValue: saleMedian,
          changePct: clampPct(cat.marketPrice - saleMedian, saleMedian) ?? 0,
          daysObserved: priced.length,
          evidence: `catalog market_price $${cat.marketPrice} is ${round2(ratio)}x the median of ${priced.length} observed sale day(s) ($${saleMedian}); treat the catalog price as potentially misleading for this item`,
          misleadingCatalogPrice: true,
        });
      }
    }
    // 2. Sale-price spike/drop relative to the window's own sale median.
    for (const p of priced) {
      if (priced.length < 4 || overallMedian == null || overallMedian <= 0) break;
      const ratio = p.salePrice! / overallMedian;
      if (ratio >= 2 || ratio <= 0.5) {
        anomalies.push({
          itemId,
          name: cat.name,
          category: cat.category,
          kind: ratio >= 2 ? "sale_price_spike" : "sale_price_drop",
          severity: ratio >= 4 || ratio <= 0.25 ? "high" : "medium",
          observedValue: p.salePrice!,
          referenceValue: overallMedian,
          changePct: clampPct(p.salePrice! - overallMedian, overallMedian) ?? 0,
          daysObserved: priced.length,
          evidence: `observed sale average $${p.salePrice!} on ${p.day} is ${round2(ratio)}x the ${priced.length}-day observed sale median $${overallMedian}`,
          misleadingCatalogPrice: false,
        });
      }
    }
    // 3. Large real circulation change (first vs last reported in window).
    const circ = points.map((p) => p.circulation).filter((c): c is number => c != null);
    if (circ.length >= 2) {
      const first = circ[0]!;
      const last = circ[circ.length - 1]!;
      if (first > 0 && (last >= first * 1.5 || last <= first * 0.5)) {
        anomalies.push({
          itemId,
          name: cat.name,
          category: cat.category,
          kind: "circulation_change",
          severity: last >= first * 3 || last <= first / 3 ? "high" : "medium",
          observedValue: last,
          referenceValue: first,
          changePct: clampPct(last - first, first) ?? 0,
          daysObserved: circ.length,
          evidence: `Torn-reported circulation changed from ${first} to ${last} across ${circ.length} observed day(s) (not a sales volume)`,
          misleadingCatalogPrice: false,
        });
      }
    }
    void catalogPricesByItem;
  }
  return {
    window,
    generatedAt: input.generatedAt ?? nowSec * 1000,
    coverage,
    anomalies: anomalies.slice(0, 200),
    disclosures: [...MARKET_INTELLIGENCE_DISCLOSURES, ...marketTruncationDisclosures(input.truncation)],
  };
}
