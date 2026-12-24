import type {
  PortfolioIntelligenceResponse,
  PortfolioIntelligenceWindow,
  TradingTransactionType,
} from "@tornscope/shared";
import {
  buildPortfolioIntelligence,
  marketMedian,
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

  const itemIds = [...new Set(portfolio.positions.map((p) => p.itemId))].sort((a, b) => a - b);
  // 2.18.7: fair per-item snapshot selection (total budget PRICE_ROW_CAP) so
  // low item IDs can no longer consume the whole cap. Every item is ranked
  // independently newest-first; LIMIT+1 per item detects truncation. Bounds
  // are inclusive `observedAt <= asOfSec` so future-dated rows never enter
  // or displace historical evidence.
  const perItemLimit = itemIds.length > 0 ? Math.max(1, Math.floor(PRICE_ROW_CAP / itemIds.length)) : 0;
  const asOfDate = new Date(nowSec * 1000);
  const snapshotRows =
    itemIds.length > 0
      ? await db.$queryRaw<Array<{ itemId: number; observedAtIso: string; price: bigint }>>(
          Prisma.sql`
            WITH ranked AS (
              SELECT "itemId", "observedAt", "price",
                     ROW_NUMBER() OVER (PARTITION BY "itemId" ORDER BY "observedAt" DESC, "id" DESC) AS rn
              FROM "TornItemPriceSnapshot"
              WHERE "itemId" IN (${Prisma.join(itemIds)})
                AND "observedAt" >= ${utcWallTimestamp(since)}::timestamp
                AND "observedAt" <= ${utcWallTimestamp(asOfDate)}::timestamp
                AND "price" > 0
            )
            SELECT "itemId",
                   to_char("observedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "observedAtIso",
                   "price"
            FROM ranked
            WHERE rn <= ${perItemLimit + 1}
            ORDER BY "itemId" ASC, rn ASC
          `
        )
      : [];
  const [saleDayGroups, circRows, opps] = await Promise.all([
    itemIds.length > 0
      ? db.tornItemSaleObservation.groupBy({
          by: ["itemId"],
          where: {
            itemId: { in: itemIds },
            salePrice: { not: null },
            observedDay: { gte: new Date((nowSec - 30 * 86_400) * 1000) },
          },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    itemIds.length > 0
      ? db.tornItemCatalog.findMany({ where: { itemId: { in: itemIds } }, select: { itemId: true, circulation: true } })
      : Promise.resolve([]),
    getOpportunities(userId, { limit: 100 }),
  ]);

  const catalogPricesByItem = new Map<number, PortfolioCatalogPricePoint[]>();
  const perItemSeen = new Map<number, number>();
  let snapshotsTruncated = false;
  let snapshotReturned = 0;
  for (const r of snapshotRows) {
    const seen = perItemSeen.get(r.itemId) ?? 0;
    perItemSeen.set(r.itemId, seen + 1);
    if (seen >= perItemLimit) {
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
  return result;
}
