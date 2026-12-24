import type {
  PortfolioIntelligenceResponse,
  PortfolioIntelligenceWindow,
  TradingTransactionType,
} from "@tornscope/shared";
import {
  buildPortfolioIntelligence,
  marketMedian,
  portfolioCheckpoints,
  replayItemTransactions,
  type PortfolioCatalogPricePoint,
  type PortfolioIntelligencePosition,
  type PortfolioIntelligenceTx,
} from "@tornscope/analytics";
import { getPrismaClient, Prisma } from "@tornscope/database";
import { getOpportunities } from "./dealFinder.js";
import { listPortfolio } from "./trading.js";

/**
 * 2.18.2 Portfolio Intelligence — bounded service over the authoritative
 * personal journal + positions + separate observed price/sale series.
 * Never mutates accounting; no user data leaves the profile scope.
 */
const TX_CAP = 2_000;
const PRICE_ROW_CAP = 40_000;
const TX_ORDER = "occurredAt desc, createdAt desc, id desc";
const PRICE_ORDER = "per item newest first (observedAt desc, id desc)";
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const safeNum = (b: bigint | null | undefined): number | null =>
  b == null || b > MAX_SAFE_BIG || b < -MAX_SAFE_BIG ? null : Number(b);
/**
 * 2.18.7: Prisma stores timestamp-without-time-zone columns as UTC wall time,
 * while raw-query Date parameters bind as session-local wall time. Use an
 * explicit UTC wall-time literal for raw SQL bounds (see dealFinder).
 */
const utcWallTimestamp = (d: Date): string => d.toISOString().replace("T", " ").replace("Z", "");

/**
 * 2.18.8: max-min fair (water-filling) allocation of the total snapshot row
 * budget across items that actually have qualifying observations. Items with
 * less history keep all their rows; unused capacity is redistributed to items
 * with more history. Any remainder below one full level goes deterministically
 * to the lowest item IDs (at most +1 row per item), so caps differ by at most
 * one and the global row limit is respected.
 */
function allocatePriceSnapshotCaps(availableByItem: ReadonlyMap<number, number>): {
  caps: Map<number, number>;
  perItemLimit: number;
  maxPerItemLimit: number;
} {
  const caps = new Map<number, number>();
  const items = [...availableByItem.entries()].filter(([, count]) => count > 0).sort(([a], [b]) => a - b);
  if (items.length === 0) return { caps, perItemLimit: 0, maxPerItemLimit: 0 };
  const totalAvailable = items.reduce((sum, [, count]) => sum + count, 0);
  if (totalAvailable <= PRICE_ROW_CAP) {
    let maxCount = 0;
    for (const [itemId, count] of items) {
      caps.set(itemId, count);
      if (count > maxCount) maxCount = count;
    }
    return { caps, perItemLimit: maxCount, maxPerItemLimit: maxCount };
  }
  let low = 0;
  let high = Math.max(...items.map(([, count]) => count));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    let used = 0;
    for (const [, count] of items) used += Math.min(count, mid);
    if (used <= PRICE_ROW_CAP) low = mid;
    else high = mid - 1;
  }
  const base = low;
  let used = 0;
  for (const [itemId, count] of items) {
    const cap = Math.min(count, base);
    caps.set(itemId, cap);
    used += cap;
  }
  let remaining = PRICE_ROW_CAP - used;
  for (const [itemId, count] of items) {
    if (remaining <= 0) break;
    const cap = caps.get(itemId)!;
    if (count > cap) {
      caps.set(itemId, cap + 1);
      remaining -= 1;
    }
  }
  let maxPerItemLimit = 0;
  for (const cap of caps.values()) if (cap > maxPerItemLimit) maxPerItemLimit = cap;
  return { caps, perItemLimit: base, maxPerItemLimit };
}

export async function getPortfolioIntelligence(
  userId: string,
  window: PortfolioIntelligenceWindow = "90d"
): Promise<PortfolioIntelligenceResponse> {
  const db = getPrismaClient();
  const nowSec = Math.floor(Date.now() / 1000);
  const spanDays = window === "30d" ? 30 : window === "90d" ? 90 : 180;
  const since = new Date((nowSec - spanDays * 86_400 - 86_400) * 1000);

  const [portfolio, txRows] = await Promise.all([
    listPortfolio(userId),
    // 2.18.5: select the NEWEST bounded window, then reverse into deterministic
    // chronological replay order (occurredAt, createdAt, id). The previous
    // ascending take kept the OLDEST rows and silently dropped recent activity.
    db.tradingTransaction.findMany({
      where: { userId },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      take: TX_CAP + 1,
      select: {
        id: true,
        type: true,
        itemId: true,
        quantity: true,
        unitPrice: true,
        fee: true,
        totalValue: true,
        occurredAt: true,
        createdAt: true,
      },
    }),
  ]);
  const truncated = txRows.length > TX_CAP;
  const retained = txRows.slice(0, TX_CAP).reverse();
  const txs: PortfolioIntelligenceTx[] = retained.map((r) => {
    const type = r.type as TradingTransactionType;
    return {
      id: r.id,
      type,
      itemId: r.itemId,
      quantity: r.quantity,
      unitPrice: safeNum(r.unitPrice),
      fee: safeNum(r.fee) ?? 0,
      amount: r.itemId == null && (type === "deposit" || type === "withdrawal") ? safeNum(r.totalValue) : null,
      occurredAt: Math.floor(r.occurredAt.getTime() / 1000),
      createdAt: Math.floor(r.createdAt.getTime() / 1000),
    };
  });

  // 2.18.9: historical replay needs price history for currently open items
  // AND for currently closed items that are held at any replay checkpoint.
  // Ghost rows without activity and shorts never consume the fair snapshot
  // budget; the full position list still feeds realized P&L.
  const openItemIds = [
    ...new Set(portfolio.positions.filter((p) => p.quantity > 0).map((p) => p.itemId)),
  ].sort((a, b) => a - b);
  const checkpoints = portfolioCheckpoints(window, nowSec);
  const txsByItem = new Map<number, PortfolioIntelligenceTx[]>();
  for (const tx of txs) {
    if (tx.itemId == null) continue;
    const list = txsByItem.get(tx.itemId) ?? [];
    list.push(tx);
    txsByItem.set(tx.itemId, list);
  }
  const historicallyHeldItemIds = new Set<number>();
  for (const [itemId, itemTxs] of txsByItem) {
    for (const checkpoint of checkpoints) {
      const upToCheckpoint = itemTxs.filter((tx) => tx.occurredAt <= checkpoint);
      if (upToCheckpoint.length > 0 && replayItemTransactions(upToCheckpoint).quantity > 0) {
        historicallyHeldItemIds.add(itemId);
        break;
      }
    }
  }
  const relevantItemIds = [...new Set([...openItemIds, ...historicallyHeldItemIds])].sort(
    (a, b) => a - b
  );
  // 2.18.7/2.18.8/2.18.9: fair per-item snapshot selection under the global
  // PRICE_ROW_CAP. First count each relevant item's qualifying observations,
  // then water-fill unused budget to items with more history; selection
  // remains deterministic newest-first per item and every cap is probed with
  // +1 row. Bounds are inclusive `observedAt <= asOfSec` so future-dated rows
  // never enter or displace historical evidence.
  const asOfDate = new Date(nowSec * 1000);
  const sinceWall = utcWallTimestamp(since);
  const asOfWall = utcWallTimestamp(asOfDate);
  const snapshotCountRows =
    relevantItemIds.length > 0
      ? await db.$queryRaw<Array<{ itemId: number; count: number }>>(
          Prisma.sql`
            SELECT "itemId", COUNT(*)::int AS "count"
            FROM "TornItemPriceSnapshot"
            WHERE "itemId" IN (${Prisma.join(relevantItemIds)})
              AND "observedAt" >= ${sinceWall}::timestamp
              AND "observedAt" <= ${asOfWall}::timestamp
              AND "price" > 0
            GROUP BY "itemId"
            ORDER BY "itemId" ASC
          `
        )
      : [];
  const availableByItem = new Map<number, number>();
  for (const row of snapshotCountRows) {
    const count = Math.max(0, Math.floor(Number(row.count)));
    if (count > 0) availableByItem.set(row.itemId, count);
  }
  const {
    caps: snapshotCaps,
    perItemLimit,
    maxPerItemLimit,
  } = allocatePriceSnapshotCaps(availableByItem);
  const allocatedItems = [...snapshotCaps.entries()].sort(([a], [b]) => a - b);
  const snapshotRows =
    allocatedItems.length > 0
      ? await db.$queryRaw<Array<{ itemId: number; observedAtIso: string; price: bigint }>>(
          Prisma.sql`
            WITH caps("itemId", cap) AS (
              VALUES ${Prisma.join(
                allocatedItems.map(([itemId, cap]) => Prisma.sql`(${itemId}::int, ${cap}::int)`)
              )}
            ), ranked AS (
              SELECT s."itemId", s."observedAt", s."price",
                     ROW_NUMBER() OVER (PARTITION BY s."itemId" ORDER BY s."observedAt" DESC, s."id" DESC) AS rn
              FROM "TornItemPriceSnapshot" s
              JOIN caps c ON c."itemId" = s."itemId"
              WHERE s."observedAt" >= ${sinceWall}::timestamp
                AND s."observedAt" <= ${asOfWall}::timestamp
                AND s."price" > 0
            )
            SELECT r."itemId",
                   to_char(r."observedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "observedAtIso",
                   r."price"
            FROM ranked r
            JOIN caps c ON c."itemId" = r."itemId"
            WHERE r.rn <= c.cap + 1
            ORDER BY r."itemId" ASC, r.rn ASC
          `
        )
      : [];
  const [saleDayGroups, circRows, opps] = await Promise.all([
    relevantItemIds.length > 0
      ? db.tornItemSaleObservation.groupBy({
          by: ["itemId"],
          where: {
            itemId: { in: relevantItemIds },
            salePrice: { not: null },
            observedDay: {
              gte: new Date((nowSec - 30 * 86_400) * 1000),
              lte: new Date(nowSec * 1000),
            },
          },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    relevantItemIds.length > 0
      ? db.tornItemCatalog.findMany({ where: { itemId: { in: relevantItemIds } }, select: { itemId: true, circulation: true } })
      : Promise.resolve([]),
    getOpportunities(userId, { limit: 100 }),
  ]);

  const catalogPricesByItem = new Map<number, PortfolioCatalogPricePoint[]>();
  const perItemSeen = new Map<number, number>();
  let snapshotsTruncated = false;
  let snapshotReturned = 0;
  for (const r of snapshotRows) {
    const cap = snapshotCaps.get(r.itemId) ?? 0;
    const seen = perItemSeen.get(r.itemId) ?? 0;
    perItemSeen.set(r.itemId, seen + 1);
    if (seen >= cap) {
      snapshotsTruncated = true;
      continue;
    }
    const price = safeNum(r.price);
    if (price == null) continue;
    const observedMs = Date.parse(r.observedAtIso);
    if (!Number.isFinite(observedMs)) continue;
    const list = catalogPricesByItem.get(r.itemId) ?? [];
    list.push({ t: Math.floor(observedMs / 1000), price });
    catalogPricesByItem.set(r.itemId, list);
    snapshotReturned += 1;
  }
  for (const list of catalogPricesByItem.values()) list.sort((a, b) => a.t - b.t || a.price - b.price);
  const saleDaysByItem = new Map(saleDayGroups.map((g) => [g.itemId, g._count._all]));
  const circByItem = new Map(circRows.map((r) => [r.itemId, safeNum(r.circulation)]));

  const positions: PortfolioIntelligencePosition[] = portfolio.positions.map((p) => ({
    itemId: p.itemId,
    name: p.name ?? `#${p.itemId}`,
    category: p.type ?? "Unknown",
    quantity: p.quantity,
    totalCostBasis: p.totalCostBasis,
    costBasisKnown: p.costBasisKnown,
    marketPrice: p.marketPrice,
    priceObservedAt: p.priceUpdatedAt,
    marketValue: p.marketValue,
    unrealizedPnl: p.unrealizedPnl,
    unrealizedPct: p.unrealizedPct,
    realizedPnl: p.realizedPnl,
    realizedPnlComplete: p.realizedPnlComplete,
    saleDays30d: saleDaysByItem.get(p.itemId) ?? null,
    circulationObserved: circByItem.get(p.itemId) ?? null,
  }));

  const medianOpportunityRoiPct = marketMedian(
    opps.items
      .map((o) => o.intelligence?.economics?.roiPct)
      .filter((v): v is number => v != null)
  );
  const result = buildPortfolioIntelligence({
    transactions: txs,
    positions,
    catalogPricesByItem,
    window,
    nowSec,
    opportunityContext: { medianRoiPct: medianOpportunityRoiPct, candidateCount: opps.items.length },
    journalTruncated: truncated,
    priceHistoryTruncated: snapshotsTruncated,
  });
  result.truncation = {
    transactions: {
      limit: TX_CAP,
      returned: retained.length,
      truncated,
      order: TX_ORDER,
    },
    priceSnapshots: {
      limit: PRICE_ROW_CAP,
      perItemLimit,
      maxPerItemLimit,
      returned: snapshotReturned,
      truncated: snapshotsTruncated,
      order: PRICE_ORDER,
      asOfSec: nowSec,
    },
  };
  if (truncated && retained.length > 0) {
    const earliest = retained[0]!.occurredAt.toISOString();
    result.disclosures.push(
      `Transaction journal truncated to the newest ${TX_CAP} entries (earliest retained ${earliest}); earlier history is excluded from cash reconstruction and as-of replays, so historical coverage is incomplete.`
    );
  }
  if (portfolio.truncated) {
    result.disclosures.push(
      "Portfolio position list was truncated to the newest-updated 2,000 rows; older position rows are excluded from current allocation, valuation and realized P&L context, so results are incomplete."
    );
  }
  return result;
}
