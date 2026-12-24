/**
 * Deal Finder service (2.14.2; 2.16.0 AUD-10 scan cache). Scanner + item
 * analysis compute ON READ from TornItemPriceSnapshot observations (no
 * persisted evaluations — the result set is bounded by the priced catalog
 * and aggregation is one batched query; see perf test). The expensive
 * user-independent part of the scan (priced catalog + 30d points +
 * last-observed) is single-flight cached for 60s (loadDealScan below);
 * summaries are recomputed per request at request time. SavedDeal plans are
 * the only persisted Deal Finder data and are strictly user-scoped: foreign
 * ids answer 404. A saved deal never creates a TradingTransaction or moves
 * a position.
 */
import {
  assessDataQuality,
  buildOpportunityIntelligence,
  buildTradingMarketView,
  calculateOpportunityEconomics,
  classifyPriceOutlier,
  DEAL_FUTURE_TOLERANCE_SECONDS,
  DEAL_MAX_OBSERVATION_AGE_SECONDS,
  DEAL_MIN_DISTINCT_DAYS_30D,
  DEAL_WINDOW_30D_SECONDS,
  DEAL_WINDOW_7D_SECONDS,
  evaluatePriceTarget,
  expectedSalePriceFromPoints,
  summarizeDealObservations,
  type DealObservationSummary,
} from "@tornscope/analytics";
import { getPrismaClient, Prisma } from "@tornscope/database";
import {
  calculateDeal,
  dealFeePreset,
  type DealChannel,
  type DealEvaluationView,
  type IntelligenceSellPriceBasis,
  type MarketOverviewResponse,
  type OpportunityIntelligence,
  type DealItemAnalysis,
  type SavedDealCreateInput,
  type SavedDealUpdateInput,
  type SavedDealView,
  type TradingOpportunitiesResponse,
  type TradingPricePoint,
} from "@tornscope/shared";
import { errors } from "../errors.js";

type Db = ReturnType<typeof getPrismaClient>;

const sec = (d: Date | null | undefined): number | null => (d ? Math.floor(d.getTime() / 1000) : null);
const num = (b: bigint | null | undefined): number | null => (b == null ? null : Number(b));
/**
 * 2.18.6: Prisma stores `timestamp without time zone` columns as UTC wall
 * time, but a raw-query JS Date parameter is bound as session-local wall time.
 * Format an explicit UTC timestamp literal for raw SQL comparisons so they
 * match the stored value on non-UTC PostgreSQL sessions too.
 */
const utcWallTimestamp = (d: Date): string => d.toISOString().replace("T", " ").replace("Z", "");

export interface CatalogRow {
  itemId: number;
  name: string;
  type: string;
  marketPrice: bigint | null;
  /** 2.18.0: real circulation from /torn/items (null = unknown). */
  circulation?: bigint | null;
}

async function loadCatalogByIds(db: Db | Prisma.TransactionClient, ids: readonly number[]): Promise<Map<number, CatalogRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db.tornItemCatalog.findMany({
    where: { itemId: { in: unique } },
    select: { itemId: true, name: true, type: true, marketPrice: true },
  });
  return new Map(rows.map((r) => [r.itemId, r]));
}

function toEvaluationView(
  itemId: number,
  catalog: CatalogRow | undefined,
  summary: DealObservationSummary,
  flags: { onWatchlist: boolean; inPortfolio: boolean; targetMatches: boolean },
  intelligence?: OpportunityIntelligence
): DealEvaluationView {
  return {
    itemId,
    name: catalog?.name ?? null,
    type: catalog?.type ?? null,
    currentPrice: summary.currentPrice,
    referencePrice: summary.referencePrice,
    deviationPct: summary.deviationPct,
    theoreticalNetPerUnit: summary.theoreticalNetPerUnit,
    theoreticalNetPct: summary.theoreticalNetPct,
    capitalRequiredPerUnit: summary.capitalRequiredPerUnit,
    gatesPassed: summary.gatesPassed,
    gateReasons: summary.gateReasons,
    opportunityScore: summary.opportunityScore,
    scoreCap: summary.scoreCap,
    scoreFactors: summary.scoreFactors,
    dataConfidence: summary.dataConfidence,
    confidenceReasons: summary.confidenceReasons,
    liquidityTier: summary.liquidityTier,
    signals: summary.signals,
    points30d: summary.points30d,
    lastObservedAt: summary.lastObservedAt,
    median30d: summary.median30d,
    average30d: summary.average30d,
    min30d: summary.min30d,
    max30d: summary.max30d,
    volatilityCv30d: summary.volatilityCv30d,
    onWatchlist: flags.onWatchlist,
    inPortfolio: flags.inPortfolio,
    targetMatches: flags.targetMatches,
    ...(intelligence ? { intelligence } : {}),
  };
}

/**
 * 2.18.0 Trading Intelligence enrichment — deterministic, evidence-bound.
 * Uses only observed points + real catalog circulation; sale-day counts come
 * from the optional 2.18.1 map and stay null (0 score points) when absent.
 */
export interface IntelligenceOptions {
  channel?: DealChannel;
  quantity?: number;
  feeBps?: number;
  sellPriceBasis?: IntelligenceSellPriceBasis;
  saleDaysByItem?: ReadonlyMap<number, number>;
}

function coefficientOfVariation(prices: readonly number[]): number | null {
  if (prices.length < 2) return null;
  const mean = prices.reduce((s, p) => s + p, 0) / prices.length;
  if (mean <= 0) return null;
  const variance = prices.reduce((s, p) => s + (p - mean) ** 2, 0) / prices.length;
  return Math.round((Math.sqrt(variance) / mean) * 10_000) / 10_000;
}

export function buildIntelligenceForItem(
  catalog: CatalogRow | undefined,
  summary: DealObservationSummary,
  points: readonly TradingPricePoint[],
  nowSec: number,
  opts: IntelligenceOptions
): OpportunityIntelligence {
  const ageSeconds = summary.lastObservedAt != null ? Math.max(0, nowSec - summary.lastObservedAt) : null;
  const outlier = classifyPriceOutlier(summary.currentPrice, summary.median30d);
  const quality = assessDataQuality({ summary, ageSeconds, outlier });
  const since30 = nowSec - DEAL_WINDOW_30D_SECONDS;
  const since7 = nowSec - DEAL_WINDOW_7D_SECONDS;
  const p30 = points.filter((p) => p.t >= since30 && p.price > 0);
  const p7 = points.filter((p) => p.t >= since7 && p.price > 0);
  const basis = opts.sellPriceBasis ?? "median_30d";
  const lastObservedPrice = p30.length > 0 ? p30[p30.length - 1]!.price : null;
  const sale = expectedSalePriceFromPoints(p30, basis, summary.median30d, lastObservedPrice);
  const economics =
    summary.currentPrice != null && sale.price != null
      ? calculateOpportunityEconomics({
          buyPrice: summary.currentPrice,
          expectedSellPrice: sale.price,
          sellPriceBasis: sale.basis,
          quantity: opts.quantity ?? 1,
          channel: opts.channel ?? "item_market",
          feeBps: opts.feeBps,
        })
      : null;
  const circulationObserved = catalog?.circulation != null && catalog.circulation >= 0n ? num(catalog.circulation) : null;
  const saleDaysObserved30d = opts.saleDaysByItem?.get(catalog?.itemId ?? -1) ?? null;
  return buildOpportunityIntelligence({
    summary,
    economics,
    quality: quality.quality,
    qualityReasons: quality.reasons,
    outlier,
    circulationObserved,
    circulationSource: circulationObserved != null ? "torn_items_market_price" : null,
    volatility7dCv: coefficientOfVariation(p7.map((p) => p.price)),
    saleDaysObserved30d,
    sources: saleDaysObserved30d != null
      ? ["torn_items_market_price", "TornItemPriceSnapshot", "market_itemhistory_daily_average"]
      : ["torn_items_market_price", "TornItemPriceSnapshot"],
    nowSec,
  });
}

/* -------------------------------------------------------------------------- */
/* Global scan cache (2.16.0 AUD-10 / J-3)                                     */
/* -------------------------------------------------------------------------- */

/**
 * The opportunity scan's expensive part is user-independent: priced catalog
 * rows + trailing-30d snapshot points + last-observed map. Those rows are
 * fetched ONCE per TTL window (single-flight, the decisions/stocks pattern)
 * and shared by getOpportunities (per-user flags/filters/sort/cursor apply
 * after) and Market Overview's top signals (no nested full scan for
 * limit:5). Summaries are recomputed per request against the caller's
 * nowSec, so window/freshness gates always use request time.
 *
 * Snapshot-day invalidation (explicit): snapshots are written ≤1/item/UTC-day
 * by the worker catalog sync — a separate process, so no cross-process
 * invalidation exists. The TTL is the mechanism: after UTC midnight or a
 * sync, a cached scan can miss the newest day's points (and any catalog
 * price change) for at most SCAN_CACHE_TTL_MS. That bounded row-staleness is
 * the accepted trade for killing the per-request O(catalog × 30d) refetch;
 * gate math itself is never stale (see above).
 */
const SCAN_CACHE_TTL_MS = 60_000;

/** AUD-17: mover candidates considered per overview (lowest itemIds first). */
const MOVER_CANDIDATE_LIMIT = 500;

export interface DealScanData {
  catalog: Map<number, CatalogRow>;
  pointsByItem: Map<number, TradingPricePoint[]>;
  lastByItem: Map<number, Date | null>;
  /** 2.18.1: distinct observed sale days in the exact trailing 30d per item
   *  (real /market/{id}/itemhistory observations with a non-null price). */
  saleDaysByItem: Map<number, number>;
}

let scanCache: { expiresAt: number; promise: Promise<DealScanData> } | null = null;

/** Test seam: drop the in-process scan cache (pattern: clearStocksCaches). */
export function clearDealFinderCaches(): void {
  scanCache = null;
}

async function fetchDealScan(nowMs: number): Promise<DealScanData> {
  const db = getPrismaClient();
  const since30 = new Date(nowMs - DEAL_WINDOW_30D_SECONDS * 1000);
  const untilFuture = new Date(nowMs + DEAL_FUTURE_TOLERANCE_SECONDS * 1000);
  const catalogRows = await db.tornItemCatalog.findMany({
    where: { marketPrice: { not: null, gt: 0 } },
    select: { itemId: true, name: true, type: true, marketPrice: true, circulation: true },
  });
  const catalog = new Map(catalogRows.map((r) => [r.itemId, r]));
  if (catalogRows.length === 0) return { catalog, pointsByItem: new Map(), lastByItem: new Map(), saleDaysByItem: new Map() };
  const candidateIds = catalogRows.map((r) => r.itemId);
  const [snapRows, lastGroups, saleDayGroups] = await Promise.all([
    db.tornItemPriceSnapshot.findMany({
      where: { itemId: { in: candidateIds }, observedAt: { gte: since30, lte: untilFuture } },
      orderBy: [{ itemId: "asc" }, { observedAt: "asc" }],
      select: { itemId: true, price: true, observedAt: true },
    }),
    // AUD-10: bounded groupBy (was all-history, degrading with total
    // snapshot history). A newest observation older than the fetch window
    // is >48h stale either way — the summarizer gates it out with
    // lastObservedAt=null just as with its true age — and >tolerance
    // future rows are excluded here too, so they can never poison the
    // caller-supplied freshness timestamp.
    db.tornItemPriceSnapshot.groupBy({
      by: ["itemId"],
      where: { itemId: { in: candidateIds }, observedAt: { gte: since30, lte: untilFuture } },
      _max: { observedAt: true },
    }),
    // 2.18.1: real sale-day observations (never mixed with price snapshots).
    // One row per (itemId, observedDay, source), so counting rows with a
    // non-null price is exactly the distinct observed sale-day count.
    db.tornItemSaleObservation.groupBy({
      by: ["itemId"],
      where: {
        itemId: { in: candidateIds },
        observedDay: { gte: new Date(since30), lte: new Date(untilFuture) },
        salePrice: { not: null },
      },
      _count: { _all: true },
    }),
  ]);
  const lastByItem = new Map(lastGroups.map((g) => [g.itemId, g._max.observedAt]));
  const saleDaysByItem = new Map(saleDayGroups.map((g) => [g.itemId, g._count._all]));
  const pointsByItem = new Map<number, TradingPricePoint[]>();
  for (const row of snapRows) {
    const list = pointsByItem.get(row.itemId) ?? [];
    list.push({ t: Math.floor(row.observedAt.getTime() / 1000), price: Number(row.price) });
    pointsByItem.set(row.itemId, list);
  }
  return { catalog, pointsByItem, lastByItem, saleDaysByItem };
}

/**
 * 2.18.7: historical backtests must never read or write the shared 60s live
 * scan cache. They use this isolated uncached loader for their exact as-of
 * window, while live scans keep the cached loader above untouched.
 */
export async function loadDealScanUncached(nowMs: number): Promise<DealScanData> {
  return fetchDealScan(nowMs);
}

export async function loadDealScan(nowMs: number): Promise<DealScanData> {
  const now = Date.now();
  if (scanCache && scanCache.expiresAt > now) return scanCache.promise;
  const promise = fetchDealScan(nowMs);
  // Evict on failure so the next caller retries instead of caching a rejection.
  promise.catch(() => {
    if (scanCache?.promise === promise) scanCache = null;
  });
  scanCache = { expiresAt: now + SCAN_CACHE_TTL_MS, promise };
  return promise;
}

/* -------------------------------------------------------------------------- */
/* Opportunity scanner                                                          */
/* -------------------------------------------------------------------------- */

export type OpportunitySort = "score" | "margin" | "deviation" | "freshness" | "roi" | "netProfit";

export interface OpportunityFilters extends IntelligenceOptions {
  q?: string;
  minMarginPct?: number;
  minScore?: number;
  maxBuyPrice?: number;
  minConfidence?: "complete" | "partial";
  watchlistOnly?: boolean;
  portfolioOnly?: boolean;
  /** 2.18.0: deterministic net-profit / ROI floors (applied using the same
   *  channel/fee/quantity/sellPriceBasis assumptions shown on the row). */
  minNetProfit?: number;
  minRoiPct?: number;
  sort?: OpportunitySort;
  limit: number;
  cursor?: string;
}

/**
 * Sort keys must survive JSON cursor encoding: ±Infinity serializes to
 * null, which the decoder rejects (2.15.2 cursor fix). Use finite
 * sentinels beyond any real value (margin/deviation pcts are bounded by
 * the theoretical range; scores by 0–100) so keyset paging never ends
 * in a 400 on the page after an unscored/overflow item.
 */
const SORT_SENTINEL_LOW = -1e15;
const SORT_SENTINEL_HIGH = 1e15;

function sortValue(item: DealEvaluationView, sort: OpportunitySort): number {
  switch (sort) {
    case "margin":
      return item.theoreticalNetPct ?? SORT_SENTINEL_LOW;
    case "deviation":
      return item.deviationPct ?? SORT_SENTINEL_HIGH;
    case "freshness":
      return item.lastObservedAt ?? 0;
    case "roi":
      return item.intelligence?.economics?.roiPct ?? SORT_SENTINEL_LOW;
    case "netProfit":
      return item.intelligence?.economics?.netProfit ?? SORT_SENTINEL_LOW;
    default:
      return item.opportunityScore ?? SORT_SENTINEL_LOW;
  }
}

function encodeOpportunityCursor(value: number, itemId: number): string {
  return Buffer.from(JSON.stringify({ v: value, id: itemId }), "utf8").toString("base64url");
}

function decodeOpportunityCursor(cursor: string | undefined): { v: number; id: number } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { v?: unknown; id?: unknown };
    if (typeof parsed.v !== "number" || !Number.isFinite(parsed.v) || typeof parsed.id !== "number") return null;
    return { v: parsed.v, id: parsed.id };
  } catch {
    return null;
  }
}

export async function getOpportunities(
  userId: string,
  filters: OpportunityFilters
): Promise<TradingOpportunitiesResponse> {
  const db = getPrismaClient();
  const nowSec = Math.floor(Date.now() / 1000);
  const sort: OpportunitySort = filters.sort ?? "score";
  const ascending = sort === "deviation"; // most negative deviation first

  const term = filters.q?.trim();
  // AUD-10: priced catalog + 30d points come from the shared 60s scan cache;
  // the q/watchlist/portfolio pruning below happens in memory (identical
  // result to the old DB-side pruning, without a per-request rescan).
  const scan = await loadDealScan(Date.now());
  const catalog = scan.catalog;

  const [watchRows, positionRows, targetRows] = await Promise.all([
    db.tradingWatchlistItem.findMany({ where: { userId, active: true }, select: { itemId: true } }),
    db.tradingPosition.findMany({ where: { userId, quantity: { not: 0 } }, select: { itemId: true } }),
    db.tradingPriceTarget.findMany({
      where: { userId, enabled: true },
      select: { itemId: true, direction: true, thresholdPrice: true },
    }),
  ]);
  const watchlistIds = new Set(watchRows.map((r) => r.itemId));
  const portfolioIds = new Set(positionRows.map((r) => r.itemId));
  const targetsByItem = new Map<number, Array<{ direction: string; thresholdPrice: bigint }>>();
  for (const t of targetRows) {
    const list = targetsByItem.get(t.itemId) ?? [];
    list.push(t);
    targetsByItem.set(t.itemId, list);
  }

  let candidateIds = [...catalog.keys()];
  if (term) {
    const needle = term.toLowerCase();
    candidateIds = candidateIds.filter((id) => catalog.get(id)!.name.toLowerCase().includes(needle));
  }
  if (filters.watchlistOnly) candidateIds = candidateIds.filter((id) => watchlistIds.has(id));
  if (filters.portfolioOnly) candidateIds = candidateIds.filter((id) => portfolioIds.has(id));
  if (candidateIds.length === 0) return { items: [], nextCursor: null };

  const pointsByItem = scan.pointsByItem;
  const lastByItem = scan.lastByItem;

  const items: DealEvaluationView[] = [];
  for (const itemId of candidateIds) {
    const cat = catalog.get(itemId)!;
    const currentPrice = num(cat.marketPrice);
    const summary = summarizeDealObservations({
      points: pointsByItem.get(itemId) ?? [],
      currentPrice,
      nowSec,
      lastObservedAt: sec(lastByItem.get(itemId) ?? null),
    });
    // Hard gates first: non-passing items NEVER become opportunities.
    if (!summary.gatesPassed || summary.opportunityScore == null) continue;
    if (filters.minScore != null && summary.opportunityScore < filters.minScore) continue;
    if (filters.minMarginPct != null && (summary.theoreticalNetPct == null || summary.theoreticalNetPct < filters.minMarginPct)) continue;
    if (filters.maxBuyPrice != null && (summary.currentPrice == null || summary.currentPrice > filters.maxBuyPrice)) continue;
    // 2.15.2: "partial" is a real floor (partial or complete), not a no-op;
    // gated items already exclude "unavailable" above, so this keeps
    // exactly the items whose evidence is at least partial.
    if (filters.minConfidence === "complete" && summary.dataConfidence !== "complete") continue;
    if (filters.minConfidence === "partial" && summary.dataConfidence === "unavailable") continue;
    const intelligence = buildIntelligenceForItem(
      cat,
      summary,
      pointsByItem.get(itemId) ?? [],
      nowSec,
      { ...filters, saleDaysByItem: scan.saleDaysByItem }
    );
    if (filters.minNetProfit != null && (intelligence.economics?.netProfit == null || intelligence.economics.netProfit < filters.minNetProfit)) continue;
    if (filters.minRoiPct != null && (intelligence.economics?.roiPct == null || intelligence.economics.roiPct < filters.minRoiPct)) continue;
    const targets = targetsByItem.get(itemId) ?? [];
    // AUD-16 (2.17.0): catalog-based caller — always supply the explicit
    // last-observation freshness (null = zero snapshots ⇒ not fresh),
    // never the legacy ungated path. Gated items are fresh by the
    // summarizer's gates, so this changes nothing for listed items; it
    // makes the zero-snapshot case strict by construction.
    const targetMatches = targets.some(
      (t) =>
        evaluatePriceTarget(t.direction as "below" | "above", Number(t.thresholdPrice), currentPrice, {
          nowSec,
          priceObservedAtSec: sec(lastByItem.get(itemId) ?? null),
        }) === true
    );
    items.push(
      toEvaluationView(
        itemId,
        cat,
        summary,
        {
          onWatchlist: watchlistIds.has(itemId),
          inPortfolio: portfolioIds.has(itemId),
          targetMatches,
        },
        intelligence
      )
    );
  }

  items.sort((a, b) => {
    const av = sortValue(a, sort);
    const bv = sortValue(b, sort);
    if (av !== bv) return ascending ? av - bv : bv - av;
    return a.itemId - b.itemId;
  });

  const cursor = decodeOpportunityCursor(filters.cursor);
  if (filters.cursor && !cursor) throw errors.validation({ cursor: ["invalid cursor"] });
  const afterCursor = cursor
    ? items.filter((item) => {
        const v = sortValue(item, sort);
        if (v !== cursor.v) return ascending ? v > cursor.v : v < cursor.v;
        return item.itemId > cursor.id;
      })
    : items;
  const page = afterCursor.slice(0, filters.limit);
  const nextCursor =
    afterCursor.length > filters.limit && page.length > 0
      ? encodeOpportunityCursor(sortValue(page[page.length - 1]!, sort), page[page.length - 1]!.itemId)
      : null;
  return { items: page, nextCursor };
}

/* -------------------------------------------------------------------------- */
/* Item analysis                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 2.15.2 Market Overview (+ 2.16.0 AUD-02/10/17): global coverage/health
 * aggregates + catalog-wide 7d movers + top gated signals. Every mover is
 * re-gated per item with the summarizer's exact trailing-30d window
 * (priced, ≤48h fresh, ≥7 distinct days inside the window, ≥2 points in
 * 7d) before ranking — the panel caption states exactly that gate. The
 * mover candidate prefilter is capped (moversTruncated/moverCandidateLimit
 * in the DTO); top signals reuse the shared scan cache instead of a nested
 * getOpportunities(limit:5) rescan. Read-only over catalog/snapshots.
 */
export interface MarketOverviewDeps {
  /** Test seam for transaction-isolated/timezone-controlled reads; production uses the singleton. */
  db?: Db | Prisma.TransactionClient;
  /** Test seam for a frozen clock; production uses Date.now(). */
  nowMs?: number;
}

export async function getMarketOverview(userId: string, deps: MarketOverviewDeps = {}): Promise<MarketOverviewResponse> {
  const db = deps.db ?? getPrismaClient();
  const nowMs = deps.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  // AUD-02: ONE exact window (summarizer constants) bounds bucket SQL, the
  // mover prefilter and the points fetch alike — future rows beyond the
  // tolerance never count toward distinct days anywhere below.
  const since30 = new Date(nowMs - DEAL_WINDOW_30D_SECONDS * 1000);
  const untilFuture = new Date(nowMs + DEAL_FUTURE_TOLERANCE_SECONDS * 1000);
  // 2.18.6: raw bucket/prefilter SQL compares timestamp-without-time-zone
  // columns, so bind explicit UTC wall-time literals for the same window.
  // The ORM queries below keep JS Dates (Prisma converts those to UTC wall
  // time correctly for the column type).
  const since30Utc = utcWallTimestamp(since30);
  const untilFutureUtc = utcWallTimestamp(untilFuture);
  void userId; // top signals are user-independent (no per-user flags in the DTO)

  const [catalogTotal, catalogPriced] = await Promise.all([
    db.tornItemCatalog.count(),
    db.tornItemCatalog.count({ where: { marketPrice: { gt: 0n } } }),
  ]);

  const aggRows = await db.$queryRaw<Array<{ items: bigint; days: bigint; first_day: Date | null; last_day: Date | null }>>`
    SELECT count(DISTINCT "itemId") AS items, count(DISTINCT "observedDay") AS days,
           min("observedDay") AS first_day, max("observedDay") AS last_day
    FROM "TornItemPriceSnapshot"`;
  // 2.15.2 P1 remediation: the ≥7/≥14 buckets count distinct UTC days inside
  // the trailing 30d window (same exact observedAt window the summarizer and
  // the frontend "(30d)" labels use) — never all-time history.
  const bucketRows = await db.$queryRaw<Array<{ cand7: bigint; cand14: bigint }>>`
    SELECT
      count(*) FILTER (WHERE d >= 7) AS cand7,
      count(*) FILTER (WHERE d >= 14) AS cand14
    FROM (SELECT count(DISTINCT "observedDay") AS d FROM "TornItemPriceSnapshot"
          WHERE "observedAt" >= ${since30Utc}::timestamp AND "observedAt" <= ${untilFutureUtc}::timestamp GROUP BY "itemId") per_item`;
  const agg = aggRows[0];
  const buckets = bucketRows[0];

  // AUD-17: fetch one past the cap so truncation is detected (and labelled),
  // not silent. The prefilter window is the summarizer's exact 30d window
  // (observedAt bounds, future rows excluded) — distinct observedDay of
  // in-window points matches the summarizer's distinct-UTC-day count.
  const candidateRows = await db.$queryRaw<Array<{ itemId: number }>>`
    SELECT "itemId" FROM "TornItemPriceSnapshot"
    WHERE "observedAt" >= ${since30Utc}::timestamp AND "observedAt" <= ${untilFutureUtc}::timestamp
    GROUP BY "itemId" HAVING count(DISTINCT "observedDay") >= ${DEAL_MIN_DISTINCT_DAYS_30D}
    ORDER BY "itemId"
    LIMIT ${MOVER_CANDIDATE_LIMIT + 1}`;
  const moversTruncated = candidateRows.length > MOVER_CANDIDATE_LIMIT;
  const candidateIds = candidateRows.slice(0, MOVER_CANDIDATE_LIMIT).map((r) => r.itemId);

  const [catalogById, pointsRows] =
    candidateIds.length === 0
      ? [new Map<number, CatalogRow>(), [] as Array<{ itemId: number; price: bigint; observedAt: Date }>]
      : await Promise.all([
          loadCatalogByIds(db, candidateIds),
          db.tornItemPriceSnapshot.findMany({
            where: { itemId: { in: candidateIds }, observedAt: { gte: since30, lte: untilFuture } },
            select: { itemId: true, price: true, observedAt: true },
            orderBy: { observedAt: "asc" },
          }),
        ]);
  const pointsByItem = new Map<number, TradingPricePoint[]>();
  for (const row of pointsRows) {
    const arr = pointsByItem.get(row.itemId) ?? [];
    arr.push({ t: sec(row.observedAt)!, price: Number(row.price) });
    pointsByItem.set(row.itemId, arr);
  }

  const movers: MarketOverviewResponse["topMovers7d"] = [];
  for (const itemId of candidateIds) {
    const summary = summarizeDealObservations({
      points: pointsByItem.get(itemId) ?? [],
      currentPrice: num(catalogById.get(itemId)?.marketPrice),
      nowSec,
    });
    // AUD-02: re-gate every mover candidate on the summarizer's exact
    // trailing-30d window before ranking — priced, ≤48h fresh, ≥7 distinct
    // days in-window. gatesPassed already encodes these; the explicit
    // checks keep the mover contract (and the panel caption) true even if
    // summarizer gates ever change.
    if (!summary.gatesPassed) continue;
    if (summary.currentPrice == null) continue;
    if (summary.distinctDays30d < DEAL_MIN_DISTINCT_DAYS_30D) continue;
    if (
      summary.lastObservedAt == null ||
      summary.lastObservedAt > nowSec + DEAL_FUTURE_TOLERANCE_SECONDS ||
      nowSec - summary.lastObservedAt > DEAL_MAX_OBSERVATION_AGE_SECONDS
    ) {
      continue;
    }
    if (summary.change7dPct == null) continue;
    const points7d = (pointsByItem.get(itemId) ?? []).filter(
      (p) => p.t >= nowSec - DEAL_WINDOW_7D_SECONDS && p.t <= nowSec + DEAL_FUTURE_TOLERANCE_SECONDS
    ).length;
    if (points7d < 2) continue;
    movers.push({
      itemId,
      name: catalogById.get(itemId)?.name ?? null,
      currentPrice: summary.currentPrice,
      change7dPct: summary.change7dPct,
      points7d,
    });
  }
  movers.sort((a, b) => Math.abs(b.change7dPct) - Math.abs(a.change7dPct) || a.itemId - b.itemId);

  // AUD-10: reuse the shared scan for the top signals instead of a nested
  // getOpportunities(limit: 5) full rescan. MarketTopSignalView carries no
  // per-user flags, so this derivation is user-independent and identical to
  // the scanner's default score ordering (score desc, itemId asc tie-break).
  const scan = await loadDealScan(nowMs);
  const scored: Array<{ itemId: number; name: string | null; summary: DealObservationSummary }> = [];
  for (const [itemId, cat] of scan.catalog) {
    const summary = summarizeDealObservations({
      points: scan.pointsByItem.get(itemId) ?? [],
      currentPrice: num(cat.marketPrice),
      nowSec,
      lastObservedAt: sec(scan.lastByItem.get(itemId) ?? null),
    });
    if (!summary.gatesPassed || summary.opportunityScore == null) continue;
    scored.push({ itemId, name: cat.name, summary });
  }
  scored.sort((a, b) => b.summary.opportunityScore! - a.summary.opportunityScore! || a.itemId - b.itemId);
  const topSignals: MarketOverviewResponse["topSignals"] = scored.slice(0, 5).map(({ itemId, name, summary }) => ({
    itemId,
    name,
    currentPrice: summary.currentPrice,
    referencePrice: summary.referencePrice,
    deviationPct: summary.deviationPct,
    opportunityScore: summary.opportunityScore!,
    scoreCap: summary.scoreCap,
    dataConfidence: summary.dataConfidence,
    liquidityTier: summary.liquidityTier,
  }));
  const dayStr = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);

  return {
    generatedAt: nowSec,
    coverage: {
      catalogTotal,
      catalogPriced,
      itemsWithSnapshots: Number(agg?.items ?? 0),
      distinctSnapshotDays: Number(agg?.days ?? 0),
      itemsWith7DistinctDays: Number(buckets?.cand7 ?? 0),
      itemsWith14DistinctDays: Number(buckets?.cand14 ?? 0),
      firstObservedDay: dayStr(agg?.first_day),
      lastObservedDay: dayStr(agg?.last_day),
    },
    topMovers7d: movers.slice(0, 5),
    moversTruncated,
    moverCandidateLimit: MOVER_CANDIDATE_LIMIT,
    topSignals,
  };
}

export async function getItemAnalysis(userId: string, itemId: number): Promise<DealItemAnalysis> {
  const db = getPrismaClient();
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const [catRow, snapDesc, posRow, targetRows, watchRow] = await Promise.all([
    db.tornItemCatalog.findUnique({ where: { itemId }, select: { itemId: true, name: true, type: true, marketPrice: true, circulation: true } }),
    db.tornItemPriceSnapshot.findMany({
      where: { itemId },
      orderBy: { observedAt: "desc" },
      take: 1000,
      select: { price: true, observedAt: true },
    }),
    db.tradingPosition.findFirst({ where: { userId, itemId } }),
    db.tradingPriceTarget.findMany({ where: { userId, itemId }, orderBy: [{ createdAt: "asc" }] }),
    db.tradingWatchlistItem.findFirst({ where: { userId, itemId, active: true }, select: { itemId: true } }),
  ]);

  const points: TradingPricePoint[] = snapDesc
    .map((r) => ({ t: Math.floor(r.observedAt.getTime() / 1000), price: Number(r.price) }))
    .reverse();
  const currentPrice = num(catRow?.marketPrice);
  const summary = summarizeDealObservations({
    points,
    currentPrice,
    nowSec,
    lastObservedAt: points.length ? points[points.length - 1]!.t : null,
  });

  const since7 = nowSec - 7 * 86_400;
  // AUD-47/C-12: window7d stats exclude far-future rows (>now+300s tolerance,
  // the summarizer's DEAL_FUTURE_TOLERANCE_SECONDS) — future-filter ONLY; no
  // outlier band (that semantic stays a WS1 decision).
  const p7 = points.filter((p) => p.t >= since7 && p.t <= nowSec + DEAL_FUTURE_TOLERANCE_SECONDS);

  // AUD-16 (2.17.0): explicit freshness (null = zero snapshots) shared by
  // the position valuation and the target-satisfaction views below.
  const targetFreshness = {
    nowSec,
    priceObservedAtSec: snapDesc.length ? Math.floor(snapDesc[0]!.observedAt.getTime() / 1000) : null,
  };

  const position = (() => {
    if (!posRow) return null;
    // AUD-01 review F1: legacy rows can carry negative/unsafe "known"
    // basis from the pre-fix replay — mask exactly like trading
    // positionToView (safe-range + non-negative), never Number(bigint).
    const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
    const basisSafe =
      posRow.totalCostBasis >= 0n && posRow.totalCostBasis <= MAX_SAFE_BIG ? Number(posRow.totalCostBasis) : null;
    const knownEffective = posRow.costBasisKnown && basisSafe !== null;
    const realizedSafe =
      posRow.realizedPnl >= -MAX_SAFE_BIG && posRow.realizedPnl <= MAX_SAFE_BIG ? Number(posRow.realizedPnl) : null;
    return {
      quantity: posRow.quantity,
      averageCost: buildTradingMarketView(
        {
          quantity: posRow.quantity,
          totalCostBasis: basisSafe ?? 0,
          costBasisKnown: knownEffective,
          realizedPnl: realizedSafe ?? 0,
          realizedPnlComplete: posRow.realizedPnlComplete && realizedSafe !== null,
        },
        currentPrice,
        targetFreshness
      ).averageCost,
      totalCostBasis: knownEffective ? basisSafe : null,
      costBasisKnown: knownEffective,
    };
  })();

  // AUD-16 review F9: target satisfaction on this surface honors the same
  // freshness gate as portfolio valuation (latest snapshot observation,
  // hoisted above so position valuation shares the same explicit object).
  const targets = targetRows.map((t) => ({
    id: t.id,
    direction: t.direction as "below" | "above",
    thresholdPrice: Number(t.thresholdPrice),
    enabled: t.enabled,
    satisfiedNow: evaluatePriceTarget(t.direction as "below" | "above", Number(t.thresholdPrice), currentPrice, targetFreshness),
  }));

  const window7 = summarizeWindow7(p7);
  const saleRows = await db.tornItemSaleObservation.findMany({
    where: {
      itemId,
      salePrice: { not: null },
      observedDay: { gte: new Date(nowMs - DEAL_WINDOW_30D_SECONDS * 1000), lte: new Date(nowMs + DEAL_FUTURE_TOLERANCE_SECONDS * 1000) },
    },
    select: { observedDay: true },
    take: 400,
  });
  const saleDays = new Set(saleRows.map((r) => r.observedDay.getTime())).size;
  const intelligence = buildIntelligenceForItem(catRow ?? undefined, summary, points, nowSec, {
    saleDaysByItem: new Map([[itemId, saleDays]]),
  });
  const base = toEvaluationView(
    itemId,
    catRow ?? undefined,
    summary,
    {
      onWatchlist: watchRow != null,
      inPortfolio: posRow != null && posRow.quantity !== 0,
      targetMatches: targets.some((t) => t.enabled && t.satisfiedNow === true),
    },
    intelligence
  );

  return { ...base, window7d: window7, position, targets };
}

function summarizeWindow7(points: TradingPricePoint[]): DealItemAnalysis["window7d"] {
  if (points.length === 0) {
    return { points: 0, first: null, last: null, min: null, max: null, average: null, changeAbs: null, changePct: null };
  }
  const prices = points.map((p) => p.price);
  const first = prices[0]!;
  const last = prices[prices.length - 1]!;
  return {
    points: points.length,
    first,
    last,
    min: Math.min(...prices),
    max: Math.max(...prices),
    average: Math.round(prices.reduce((s, p) => s + p, 0) / prices.length),
    changeAbs: points.length >= 2 ? last - first : null,
    changePct: points.length >= 2 && first > 0 ? Math.round(((last - first) / first) * 10000) / 100 : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Saved deals (personal plans — never portfolio mutations)                    */
/* -------------------------------------------------------------------------- */

type SavedDealRow = Prisma.SavedDealGetPayload<object>;

function toSavedDealView(row: SavedDealRow, name: string | null): SavedDealView {
  return {
    id: row.id,
    itemId: row.itemId,
    name,
    buyPrice: Number(row.buyPrice),
    sellPrice: Number(row.sellPrice),
    quantity: row.quantity,
    channel: row.channel as DealChannel,
    feeBps: row.feeBps,
    otherCosts: Number(row.otherCosts),
    expectedNet: Number(row.expectedNet),
    expectedNetPct: row.expectedNetPct,
    note: row.note,
    status: row.status as SavedDealView["status"],
    createdAt: Math.floor(row.createdAt.getTime() / 1000),
    updatedAt: Math.floor(row.updatedAt.getTime() / 1000),
  };
}

async function loadSavedDealOr404(db: Db, userId: string, id: string): Promise<SavedDealRow> {
  const row = await db.savedDeal.findFirst({ where: { id, userId } });
  if (!row) throw errors.notFound("Saved deal");
  return row;
}

/** Calculator RangeErrors are client input problems (schema-valid fields
 *  whose products overflow safe-integer money math) → 400, never 500. */
function calcOr400(input: Parameters<typeof calculateDeal>[0]): ReturnType<typeof calculateDeal> {
  try {
    return calculateDeal(input);
  } catch (err) {
    if (err instanceof RangeError) throw errors.validation({ message: err.message });
    throw err;
  }
}

export async function createSavedDeal(userId: string, input: SavedDealCreateInput): Promise<SavedDealView> {
  const db = getPrismaClient();
  const channel = input.channel ?? "item_market";
  const feeBps = input.feeBps ?? dealFeePreset(channel).defaultFeeBps;
  const otherCosts = input.otherCosts ?? 0;
  const calc = calcOr400({ buyPrice: input.buyPrice, sellPrice: input.sellPrice, quantity: input.quantity, feeBps, otherCosts });
  const row = await db.savedDeal.create({
    data: {
      userId,
      itemId: input.itemId,
      buyPrice: BigInt(input.buyPrice),
      sellPrice: BigInt(input.sellPrice),
      quantity: input.quantity,
      channel,
      feeBps,
      otherCosts: BigInt(otherCosts),
      expectedNet: BigInt(calc.net),
      expectedNetPct: calc.netPct,
      note: input.note ?? null,
      status: input.status ?? "watching",
    },
  });
  const catalog = await loadCatalogByIds(db, [row.itemId]);
  return toSavedDealView(row, catalog.get(row.itemId)?.name ?? null);
}

export async function listSavedDeals(
  userId: string,
  opts: { status?: string; limit: number; cursor?: string }
): Promise<{ items: SavedDealView[]; nextCursor: string | null }> {
  const db = getPrismaClient();
  const where: Prisma.SavedDealWhereInput = { userId, ...(opts.status ? { status: opts.status } : {}) };
  let cursorWhere: Prisma.SavedDealWhereInput = {};
  if (opts.cursor) {
    // Cursor carries FULL millisecond precision (createdAt is TIMESTAMP(3));
    // second-truncation would skip same-second rows across pages.
    const raw = Buffer.from(opts.cursor, "base64url").toString("utf8");
    const idx = raw.indexOf(":");
    const atMs = Number(raw.slice(0, idx));
    const id = raw.slice(idx + 1);
    if (!Number.isFinite(atMs) || Math.abs(atMs) > 8_640_000_000_000_000 || !id) throw errors.validation({ cursor: ["invalid cursor"] });
    const at = new Date(atMs);
    cursorWhere = { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: id } }] };
  }
  const rows = await db.savedDeal.findMany({
    where: { ...where, ...cursorWhere },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  const catalog = await loadCatalogByIds(db, page.map((r) => r.itemId));
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > opts.limit && last
      ? Buffer.from(`${last.createdAt.getTime()}:${last.id}`, "utf8").toString("base64url")
      : null;
  return { items: page.map((r) => toSavedDealView(r, catalog.get(r.itemId)?.name ?? null)), nextCursor };
}

export async function updateSavedDeal(userId: string, id: string, input: SavedDealUpdateInput): Promise<SavedDealView> {
  const db = getPrismaClient();
  const existing = await loadSavedDealOr404(db, userId, id);
  const channel = input.channel ?? (existing.channel as DealChannel);
  // Channel CHANGE without an explicit fee re-derives the preset default;
  // resending the same channel preserves a stored custom fee, and an
  // explicit feeBps always wins and is stored as-is.
  const feeBps = input.feeBps ?? (input.channel && input.channel !== existing.channel ? dealFeePreset(channel).defaultFeeBps : existing.feeBps);
  const buyPrice = input.buyPrice ?? Number(existing.buyPrice);
  const sellPrice = input.sellPrice ?? Number(existing.sellPrice);
  const quantity = input.quantity ?? existing.quantity;
  const otherCosts = input.otherCosts ?? Number(existing.otherCosts);
  const calc = calcOr400({ buyPrice, sellPrice, quantity, feeBps, otherCosts });
  const row = await db.savedDeal.update({
    where: { id: existing.id },
    data: {
      buyPrice: BigInt(buyPrice),
      sellPrice: BigInt(sellPrice),
      quantity,
      channel,
      feeBps,
      otherCosts: BigInt(otherCosts),
      expectedNet: BigInt(calc.net),
      expectedNetPct: calc.netPct,
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    },
  });
  const catalog = await loadCatalogByIds(db, [row.itemId]);
  return toSavedDealView(row, catalog.get(row.itemId)?.name ?? null);
}

export async function deleteSavedDeal(userId: string, id: string): Promise<{ deleted: boolean }> {
  const db = getPrismaClient();
  const existing = await loadSavedDealOr404(db, userId, id);
  await db.savedDeal.delete({ where: { id: existing.id } });
  return { deleted: true };
}
