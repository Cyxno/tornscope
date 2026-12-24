import {
  MARKET_INTELLIGENCE_DISCLOSURES,
  MARKET_SALE_SOURCE,
  type MarketDataTruncation,
  type CollectSaleHistoryInput,
  type CollectSaleHistoryResponse,
  type MarketAnomaliesResponse,
  type MarketHeatmapResponse,
  type MarketLiquidityResponse,
  type MarketTrendsResponse,
  type MarketWindow,
  type SaleObservationPoint,
} from "@tornscope/shared";
import {
  buildCategoryHeatmap,
  buildMarketAnomalies,
  buildMarketLiquidity,
  buildMarketTrends,
  MARKET_WINDOW_DAYS,
  marketDayKey,
  type CatalogPricesByItem,
  type MarketAnalyticsInputs,
  type MarketCatalogItem,
  type SalePointsByItem,
} from "@tornscope/analytics";
import { getPrismaClient, type Prisma } from "@tornscope/database";
import { getApiContext } from "../context.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";

/**
 * 2.18.1 Market Intelligence Expansion — bounded DB reads + opt-in Torn
 * `/market/{id}/itemhistory` collection. Sale observations are NEVER mixed
 * into TornItemPriceSnapshot; `salePrice = null` is a real no-sale day.
 *
 * Rate limit: 6 collection calls / 10 min / user (≤5 items per call ⇒ worst
 * case 30 requests / 10 min / user, far below Torn's ~100 req/min cap).
 * 24h per-item cache, single-flight per item, no background polling.
 */
const COLLECT_LIMIT = 6;
const COLLECT_WINDOW_MS = 10 * 60_000;
const COLLECT_CACHE_MS = 24 * 60 * 60_000;
export const MAX_OBSERVATION_ROWS = 20_000;
export const MAX_CATALOG_ITEMS = 2_000;
export const MAX_SNAPSHOT_ROWS = 40_000;

/** Read client: the shared Prisma client or an interactive transaction. */
type MarketDb = ReturnType<typeof getPrismaClient> | Prisma.TransactionClient;

/**
 * Optional read dependencies (tests use a repeatable-read transaction and a
 * fixed `nowSec` so global market tables are observed as one consistent,
 * deterministic snapshot even while other suites write to the shared DB).
 */
export interface MarketQueryDeps {
  db?: MarketDb;
  nowSec?: number;
}

/** Per-item single-flight so concurrent requests never double-fetch one item. */
const inFlight = new Map<number, Promise<void>>();

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const safeNum = (b: bigint | null | undefined): number | null =>
  b == null || b > MAX_SAFE_BIG || b < -MAX_SAFE_BIG ? null : Number(b);
const safeInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
const safeNullableInt = (v: unknown): number | null =>
  v == null ? null : safeInt(v);

/**
 * 2.18.5: deterministic, relevance-ordered bounded reads. The previous
 * `itemId asc, day asc` caps silently retained only the lowest item IDs and
 * oldest dates with no disclosure. Now:
 *   - catalog: most liquid/priced items first (circulation desc, price desc,
 *     itemId asc) — relevant to market liquidity, not an arbitrary ID prefix;
 *   - sale observations & snapshots: NEWEST rows first across all items, then
 *     reversed into chronological order for analytics.
 * Each query takes LIMIT+1 so truncation is detected exactly (no count(*), no
 * unbounded memory) and reported in `truncation` + response disclosures.
 */
export async function loadMarketInputs(
  window: MarketWindow,
  nowSec: number,
  db: MarketDb = getPrismaClient()
): Promise<MarketAnalyticsInputs> {
  const since = new Date((nowSec - MARKET_WINDOW_DAYS[window] * 86_400 - 86_400) * 1000);
  const [catalogRows, saleRowsDesc, snapRowsDesc] = await Promise.all([
    db.tornItemCatalog.findMany({
      where: { marketPrice: { not: null, gt: 0 } },
      orderBy: [
        { circulation: { sort: "desc", nulls: "last" } },
        { marketPrice: { sort: "desc", nulls: "last" } },
        { itemId: "asc" },
      ],
      take: MAX_CATALOG_ITEMS + 1,
      select: { itemId: true, name: true, type: true, marketPrice: true, circulation: true },
    }),
    db.tornItemSaleObservation.findMany({
      where: { observedDay: { gte: since }, source: MARKET_SALE_SOURCE },
      orderBy: [{ observedDay: "desc" }, { itemId: "asc" }],
      take: MAX_OBSERVATION_ROWS + 1,
      select: { itemId: true, observedDay: true, salePrice: true, circulation: true },
    }),
    db.tornItemPriceSnapshot.findMany({
      where: { observedAt: { gte: since }, price: { gt: 0 } },
      orderBy: [{ observedAt: "desc" }, { itemId: "asc" }],
      take: MAX_SNAPSHOT_ROWS + 1,
      select: { itemId: true, observedAt: true, price: true },
    }),
  ]);
  const catalogTruncated = catalogRows.length > MAX_CATALOG_ITEMS;
  const salesTruncated = saleRowsDesc.length > MAX_OBSERVATION_ROWS;
  const snapshotsTruncated = snapRowsDesc.length > MAX_SNAPSHOT_ROWS;
  const catalogRowsKept = catalogRows.slice(0, MAX_CATALOG_ITEMS);
  // Reverse DESC selections into deterministic ascending chronological order.
  const saleRows = saleRowsDesc.slice(0, MAX_OBSERVATION_ROWS).reverse();
  const snapRows = snapRowsDesc.slice(0, MAX_SNAPSHOT_ROWS).reverse();
  const truncation: MarketDataTruncation = {
    truncated: catalogTruncated || salesTruncated || snapshotsTruncated,
    catalog: {
      limit: MAX_CATALOG_ITEMS,
      returned: catalogRowsKept.length,
      truncated: catalogTruncated,
      order: "circulation desc, marketPrice desc, itemId asc",
    },
    sales: {
      limit: MAX_OBSERVATION_ROWS,
      returned: saleRows.length,
      truncated: salesTruncated,
      order: "newest observedDay first",
    },
    snapshots: {
      limit: MAX_SNAPSHOT_ROWS,
      returned: snapRows.length,
      truncated: snapshotsTruncated,
      order: "newest observedAt first",
    },
  };
  const catalogByItem = new Map<number, MarketCatalogItem>();
  for (const r of catalogRowsKept) {
    catalogByItem.set(r.itemId, {
      itemId: r.itemId,
      name: r.name,
      category: r.type,
      marketPrice: safeNum(r.marketPrice),
      circulation: safeNum(r.circulation),
    });
  }
  const salesByItem: SalePointsByItem = new Map();
  for (const r of saleRows) {
    if (!catalogByItem.has(r.itemId)) continue;
    const day = r.observedDay.toISOString().slice(0, 10);
    const list = salesByItem.get(r.itemId) ?? [];
    if (list.some((p) => p.day === day)) continue;
    list.push({ day, salePrice: safeNum(r.salePrice), circulation: safeNum(r.circulation) });
    salesByItem.set(r.itemId, list);
  }
  const catalogPricesByItem: CatalogPricesByItem = new Map();
  for (const r of snapRows) {
    if (!catalogByItem.has(r.itemId)) continue;
    const day = marketDayKey(Math.floor(r.observedAt.getTime() / 1000));
    const list = catalogPricesByItem.get(r.itemId) ?? [];
    if (list.some((p) => p.day === day)) continue;
    const price = safeNum(r.price);
    if (price != null) {
      list.push({ day, price });
      catalogPricesByItem.set(r.itemId, list);
    }
  }
  return { salesByItem, catalogByItem, catalogPricesByItem, window, nowSec, generatedAt: nowSec * 1000, truncation };
}

export async function getMarketHeatmap(window: MarketWindow, deps: MarketQueryDeps = {}): Promise<MarketHeatmapResponse> {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  return buildCategoryHeatmap(await loadMarketInputs(window, nowSec, deps.db));
}

export async function getMarketTrends(window: MarketWindow, deps: MarketQueryDeps = {}): Promise<MarketTrendsResponse> {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  return buildMarketTrends(await loadMarketInputs(window, nowSec, deps.db));
}

export async function getMarketLiquidity(window: MarketWindow, items = 50, deps: MarketQueryDeps = {}): Promise<MarketLiquidityResponse> {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  return buildMarketLiquidity(await loadMarketInputs(window, nowSec, deps.db), items);
}

export async function getMarketAnomalies(window: MarketWindow, deps: MarketQueryDeps = {}): Promise<MarketAnomaliesResponse> {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  return buildMarketAnomalies(await loadMarketInputs(window, nowSec, deps.db));
}

export interface MarketExpansionResponse {
  heatmap: MarketHeatmapResponse;
  trends: MarketTrendsResponse;
  liquidity: MarketLiquidityResponse;
  anomalies: MarketAnomaliesResponse;
}

/**
 * 2.18.5: one bounded DB snapshot feeds all four Market Expansion panels.
 * Previously the UI fired 4 parallel HTTP requests, each independently calling
 * loadMarketInputs (12 identical DB reads per window change). One call here
 * costs 3 DB reads, preserves the exact individual endpoint payloads and keeps
 * generatedAt consistent across all four views.
 */
export async function getMarketExpansion(window: MarketWindow, items = 50, deps: MarketQueryDeps = {}): Promise<MarketExpansionResponse> {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  const inputs = await loadMarketInputs(window, nowSec, deps.db);
  return {
    heatmap: buildCategoryHeatmap(inputs),
    trends: buildMarketTrends(inputs),
    liquidity: buildMarketLiquidity(inputs, items),
    anomalies: buildMarketAnomalies(inputs),
  };
}

/**
 * Convert one Torn itemhistory payload into day-level sale observations.
 * Multiple same-day entries average the positive prices; an all-null day is
 * preserved as `salePrice = null` (explicit no-sale observation).
 */
export function toSaleObservationRows(
  itemId: number,
  entries: readonly { timestamp: number; price?: unknown; circulation?: unknown }[],
  now: Date
): Array<{
  itemId: number;
  observedDay: Date;
  observedAt: Date;
  salePrice: bigint | null;
  circulation: bigint | null;
  source: string;
  quality: string;
}> {
  const byDay = new Map<string, { prices: number[]; noSale: boolean; circulation: number | null }>();
  for (const e of entries) {
    const ts = safeInt(e.timestamp);
    if (ts == null) continue;
    // Reject implausible timestamps (before 2010 or >1 day in the future).
    if (ts < 1_264_684_800 || ts > Math.floor(now.getTime() / 1000) + 86_400) continue;
    const day = marketDayKey(ts);
    const rec = byDay.get(day) ?? { prices: [], noSale: false, circulation: null };
    const price = safeInt(e.price);
    if (price != null) rec.prices.push(price);
    else rec.noSale = true;
    const circ = safeNullableInt(e.circulation);
    if (circ != null) rec.circulation = circ;
    byDay.set(day, rec);
  }
  return [...byDay]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, rec]) => ({
      itemId,
      observedDay: new Date(`${day}T00:00:00.000Z`),
      observedAt: now,
      // null = real no-sale day, never a $0 price; never mix into price snapshots.
      salePrice: rec.prices.length > 0
        ? BigInt(Math.floor(rec.prices.reduce((a, b) => a + b, 0) / rec.prices.length))
        : null,
      circulation: rec.circulation != null ? BigInt(rec.circulation) : null,
      source: MARKET_SALE_SOURCE,
      quality: "observed",
    }));
}

/**
 * Test seam for pure endpoint injection (production callers never pass deps;
 * credentials are always read server-side from the user's stored key).
 */
export interface SaleHistoryDeps {
  fetchItemHistory?: (
    itemId: number,
    opts: { limit?: number; from?: number; to?: number }
  ) => Promise<{ itemhistory?: readonly { timestamp: number; price?: unknown; circulation?: unknown }[] }>;
  now?: Date;
}

/** Explicit, bounded, user-triggered collection of real itemhistory observations. */
export async function collectSaleHistory(
  userId: string,
  input: CollectSaleHistoryInput,
  deps: SaleHistoryDeps = {}
): Promise<CollectSaleHistoryResponse> {
  const limit = checkRateLimit("ti_sale_history_collect", userId, COLLECT_LIMIT, COLLECT_WINDOW_MS);
  if (!limit.ok) throw errors.rateLimited("Too many sale-history collection requests — try again later.", limit.retryAfterSeconds);

  const db = getPrismaClient();
  const now = deps.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const ids = [...new Set(input.itemIds)].sort((a, b) => a - b);
  const catalogRows = await db.tornItemCatalog.findMany({
    where: { itemId: { in: ids } },
    select: { itemId: true },
  });
  if (catalogRows.length !== ids.length) throw errors.notFound("Item");

  const lastCollected = await db.tornItemSaleObservation.groupBy({
    by: ["itemId"],
    where: { itemId: { in: ids }, source: MARKET_SALE_SOURCE },
    _max: { createdAt: true },
  });
  const freshCutoff = new Date(now.getTime() - COLLECT_CACHE_MS);
  const freshIds = new Set(lastCollected.filter((g) => g._max.createdAt != null && g._max.createdAt! > freshCutoff).map((g) => g.itemId));
  const cachedItems = ids.filter((id) => freshIds.has(id));
  const todo = ids.filter((id) => !freshIds.has(id));

  const collectedItems: number[] = [];
  const errorsOut: Array<{ itemId: number; reason: string }> = [];
  let observationRows = 0;
  let noSaleDays = 0;

  if (todo.length > 0) {
    let fetchItemHistory = deps.fetchItemHistory;
    if (!fetchItemHistory) {
      const credential = await db.apiCredential.findUnique({ where: { userId } });
      if (!credential || credential.revokedAt) throw errors.noApiKey();
      const ctx = getApiContext();
      const torn = ctx.torn(ctx.decryptCredential(credential));
      fetchItemHistory = (itemId, opts) => torn.itemHistory(itemId, opts);
    }
    const from = input.from ?? nowSec - 180 * 86_400;
    const to = input.to ?? nowSec;
    for (const itemId of todo) {
      const running = inFlight.get(itemId);
      if (running) {
        // Single-flight: a concurrent caller rides the existing fetch
        // instead of burning another Torn request for the same item.
        await running.catch(() => undefined);
        continue;
      }
      const task = (async () => {
        try {
          const payload = await fetchItemHistory!(itemId, { limit: 1000, from, to });
          const rows = toSaleObservationRows(itemId, payload.itemhistory ?? [], now);
          if (rows.length > 0) {
            // First observation for a day wins — never silently rewrite history.
            const result = await db.tornItemSaleObservation.createMany({ data: rows, skipDuplicates: true });
            observationRows += result.count;
            noSaleDays += rows.filter((r) => r.salePrice === null).length;
          }
          collectedItems.push(itemId);
        } catch (err) {
          // Unstable endpoint: isolate per-item failures; never overwrite data
          // and never echo credentials or raw payloads.
          const reason = ((err as Error)?.message ?? "Torn itemhistory unavailable").replace(/key=[^\s]+/gi, "key=[redacted]").slice(0, 200);
          errorsOut.push({ itemId, reason });
        }
      })();
      inFlight.set(itemId, task);
      try {
        await task;
      } finally {
        if (inFlight.get(itemId) === task) inFlight.delete(itemId);
      }
    }
  }
  collectedItems.sort((a, b) => a - b);
  return {
    generatedAt: now.getTime(),
    source: MARKET_SALE_SOURCE,
    collectedItems,
    cachedItems,
    observationRows,
    noSaleDays,
    errors: errorsOut,
    disclosures: [...MARKET_INTELLIGENCE_DISCLOSURES],
  };
}

/** Helper for tests/services needing the source constant without an import cycle. */
export function marketDisclosures(): readonly string[] {
  return MARKET_INTELLIGENCE_DISCLOSURES;
}

/** Keep unused import check honest: SaleObservationPoint is re-exported via shared. */
export type { SaleObservationPoint };
