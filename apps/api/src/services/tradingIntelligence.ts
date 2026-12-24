/**
 * Trading Intelligence Dashboard service (2.18.0).
 *
 * One shared scan (60s cached, see loadDealScan) feeds:
 *  - explainable opportunity scoring/economics (buildIntelligenceForItem)
 *  - market activity, watchlist opportunities, price targets and portfolio
 *    exposure — one coherent overview, no duplicate scans, no extra Torn calls.
 *
 * Every figure carries provenance and coverage. Only gated observations appear
 * as opportunities; thin/stale items are excluded and counted in disclosures.
 */
import {
  DEAL_FUTURE_TOLERANCE_SECONDS,
  DEAL_WINDOW_30D_SECONDS,
  evaluatePriceTarget,
  summarizeDealObservations,
} from "@tornscope/analytics";
import { getPrismaClient } from "@tornscope/database";
import {
  dealFeePreset,
  type DealChannel,
  type IntelligenceSellPriceBasis,
  type OpportunityIntelligenceView,
  type TradingPriceTargetDirection,
  type IntelligenceDataQuality,
  type IntelligenceDashboard,
} from "@tornscope/shared";
import {
  buildIntelligenceForItem,
  loadDealScan,
  type IntelligenceOptions,
} from "./dealFinder.js";

const sec = (d: Date | null | undefined): number | null => (d ? Math.floor(d.getTime() / 1000) : null);
const num = (b: bigint | null | undefined): number | null => (b == null ? null : Number(b));
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const safeNum = (b: bigint | null | undefined): number | null =>
  b == null || b > MAX_SAFE_BIG || b < -MAX_SAFE_BIG ? null : Number(b);

/** Bounded top-N per leaderboard (the dashboard is an overview, not a scroller). */
const LEADERBOARD_SIZE = 5;

export interface DashboardOptions extends IntelligenceOptions {
  /** Optional real sale-day counts in 30d from 2.18.1 itemhistory collection. */
  saleDaysByItem?: ReadonlyMap<number, number>;
}

function toView(
  itemId: number,
  name: string | null,
  type: string | null,
  summary: ReturnType<typeof summarizeDealObservations>,
  flags: { onWatchlist: boolean; inPortfolio: boolean; targetMatches: boolean },
  intelligence: OpportunityIntelligenceView["intelligence"]
): OpportunityIntelligenceView {
  return {
    itemId,
    name,
    type,
    currentPrice: summary.currentPrice,
    referencePrice: summary.referencePrice,
    deviationPct: summary.deviationPct,
    onWatchlist: flags.onWatchlist,
    inPortfolio: flags.inPortfolio,
    targetMatches: flags.targetMatches,
    intelligence,
  };
}

function sortViews(views: OpportunityIntelligenceView[], key: "score" | "roi" | "netProfit"): OpportunityIntelligenceView[] {
  return [...views]
    .sort((a, b) => {
      const av =
        key === "score"
          ? a.intelligence.score
          : key === "roi"
            ? a.intelligence.economics?.roiPct
            : a.intelligence.economics?.netProfit;
      const bv =
        key === "score"
          ? b.intelligence.score
          : key === "roi"
            ? b.intelligence.economics?.roiPct
            : b.intelligence.economics?.netProfit;
      if (av == null && bv == null) return a.itemId - b.itemId;
      if (av == null) return 1;
      if (bv == null) return -1;
      return bv - av || a.itemId - b.itemId;
    })
    .slice(0, LEADERBOARD_SIZE);
}

function medianOrNull(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2) : (sorted[mid] ?? null);
}

/**
 * Coherent Trading Intelligence overview. All window bounds are computed from
 * one `nowSec`, matching the scanner's exact trailing windows.
 */
export async function getIntelligenceDashboard(userId: string, opts: DashboardOptions = {}): Promise<IntelligenceDashboard> {
  const db = getPrismaClient();
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const channel: DealChannel = opts.channel ?? "item_market";
  const feeBps = opts.feeBps ?? dealFeePreset(channel).defaultFeeBps;
  const sellPriceBasis: IntelligenceSellPriceBasis = opts.sellPriceBasis ?? "median_30d";
  const quantity = opts.quantity ?? 1;
  const scan = await loadDealScan(nowMs);
  const { catalog, pointsByItem, lastByItem } = scan;

  const [watchRows, targetRows, positionRows] = await Promise.all([
    db.tradingWatchlistItem.findMany({ where: { userId, active: true }, select: { itemId: true } }),
    db.tradingPriceTarget.findMany({
      where: { userId, enabled: true },
      select: { itemId: true, direction: true, thresholdPrice: true },
    }),
    db.tradingPosition.findMany({
      where: { userId, quantity: { gt: 0 } },
      select: { itemId: true, quantity: true, totalCostBasis: true, costBasisKnown: true },
    }),
  ]);
  const watchlistIds = new Set(watchRows.map((r) => r.itemId));
  const positionById = new Map(positionRows.map((r) => [r.itemId, r]));

  const enriched: Array<{ view: OpportunityIntelligenceView; sharpDrop: boolean; sharpRise: boolean; change7dPct: number | null; fresh: boolean }> = [];
  const byDataQuality: Record<IntelligenceDataQuality, number> = { high: 0, medium: 0, low: 0, insufficient: 0 };
  let excludedThinOrStale = 0;

  for (const [itemId, cat] of catalog) {
    const points = pointsByItem.get(itemId) ?? [];
    const summary = summarizeDealObservations({
      points,
      currentPrice: num(cat.marketPrice),
      nowSec,
      lastObservedAt: sec(lastByItem.get(itemId) ?? null),
    });
    if (!summary.gatesPassed || summary.opportunityScore == null) {
      if (summary.currentPrice != null) excludedThinOrStale += 1;
      continue;
    }
    const intelligence = buildIntelligenceForItem(cat, summary, points, nowSec, {
      channel,
      feeBps,
      quantity,
      sellPriceBasis,
      saleDaysByItem: opts.saleDaysByItem,
    });
    byDataQuality[intelligence.dataQuality] += 1;
    const targetMatches = targetRows.some(
      (t) =>
        t.itemId === itemId &&
        evaluatePriceTarget(t.direction as TradingPriceTargetDirection, Number(t.thresholdPrice), summary.currentPrice, {
          nowSec,
          priceObservedAtSec: summary.lastObservedAt,
        }) === true
    );
    enriched.push({
      view: toView(
        itemId,
        cat.name,
        cat.type,
        summary,
        {
          onWatchlist: watchlistIds.has(itemId),
          inPortfolio: positionById.has(itemId),
          targetMatches,
        },
        intelligence
      ),
      sharpDrop: summary.signals.includes("sharp_7d_drop"),
      sharpRise: summary.signals.includes("sharp_7d_rise"),
      change7dPct: summary.change7dPct,
      fresh: summary.lastObservedAt != null && nowSec - summary.lastObservedAt <= 86_400,
    });
  }

  const views = enriched.map((e) => e.view);
  const targetsSatisfiedNow = targetRows.filter((t) => {
    const cat = catalog.get(t.itemId);
    return (
      evaluatePriceTarget(t.direction as TradingPriceTargetDirection, Number(t.thresholdPrice), num(cat?.marketPrice), {
        nowSec,
        priceObservedAtSec: sec(lastByItem.get(t.itemId) ?? null),
      }) === true
    );
  }).length;

  // Portfolio exposure: overlap with gated opportunities only; never invent
  // an investment figure for an unknown cost basis or an unpriced position.
  const gatedIds = new Set(views.map((v) => v.itemId));
  const overlapping = positionRows.filter((p) => gatedIds.has(p.itemId));
  const basisValues = overlapping
    .filter((p) => p.costBasisKnown)
    .map((p) => safeNum(p.totalCostBasis))
    .filter((v): v is number => v != null && v >= 0);
  let overlappingMarketValue: number | null = null;
  let valuedCount = 0;
  for (const p of overlapping) {
    const price = num(catalog.get(p.itemId)?.marketPrice);
    if (price != null && price > 0) {
      const value = price * p.quantity;
      if (Number.isSafeInteger(value)) {
        overlappingMarketValue = (overlappingMarketValue ?? 0) + value;
        valuedCount += 1;
      }
    }
  }
  if (overlappingMarketValue != null && !Number.isSafeInteger(overlappingMarketValue)) overlappingMarketValue = null;
  const overlappingInvested =
    basisValues.length > 0 && Number.isSafeInteger(basisValues.reduce((s, v) => s + v, 0))
      ? basisValues.reduce((s, v) => s + v, 0)
      : null;

  const notes = [
    `Expected sale price basis: ${sellPriceBasis} of observed 30d prices; selling at that price is an assumption, not a guarantee.`,
    `Sale fee ${feeBps} bps: ${feeBps === dealFeePreset(channel).defaultFeeBps ? dealFeePreset(channel).assumptionNote : "custom user override (Torn publishes no fee schedule in its API)."}`,
    "Liquidity reflects observation evidence and Torn-reported circulation only; Torn exposes no per-item sales volume on /torn/items.",
    "Opportunity scores are explainable ranking aids, never probabilities of profit.",
  ];
  if (excludedThinOrStale > 0) {
    notes.push(`${excludedThinOrStale} priced item(s) excluded by hard gates (insufficient distinct observation days or stale data).`);
  }

  return {
    generatedAt: nowSec,
    window: {
      fromSec: nowSec - DEAL_WINDOW_30D_SECONDS,
      toSec: nowSec + DEAL_FUTURE_TOLERANCE_SECONDS,
    },
    feeAssumptionNote: feeBps === dealFeePreset(channel).defaultFeeBps ? dealFeePreset(channel).assumptionNote : `Custom ${feeBps} bps sale fee assumption.`,
    topByScore: sortViews(views, "score"),
    topByRoi: sortViews(views, "roi"),
    topByNetProfit: sortViews(views, "netProfit"),
    marketActivity: {
      gatedItemCount: views.length,
      itemsWithSharpDrop7d: enriched.filter((e) => e.sharpDrop).length,
      itemsWithSharpRise7d: enriched.filter((e) => e.sharpRise).length,
      medianChange7dPct: medianOrNull(enriched.map((e) => e.change7dPct).filter((v): v is number => v != null)),
      freshObservationCount: enriched.filter((e) => e.fresh).length,
    },
    watchlistOpportunities: sortViews(
      views.filter((v) => v.onWatchlist),
      "score"
    ),
    targetSummary: { enabled: targetRows.length, satisfiedNow: targetsSatisfiedNow },
    portfolioExposure: {
      overlappingPositions: overlapping.length,
      overlappingInvested,
      overlappingMarketValue,
      valuedOverlappingPositions: valuedCount,
      totalHeldPositions: positionRows.length,
    },
    disclosures: {
      catalogPricedCount: catalog.size,
      gatedOpportunityCount: views.length,
      byDataQuality,
      staleOrThinExcluded: excludedThinOrStale > 0,
      notes,
    },
  };
}
