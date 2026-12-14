import {
  TRADING_FUTURE_TOLERANCE_SEC,
  buildTradingMarketView,
  evaluatePriceTarget,
  priceHistoryWindowStart,
  replayItemTransactions,
  splitBestWorstPerformers,
  summarizePriceHistory,
  tradingCoverageOf,
  type TradingTxLite,
} from "@tornscope/analytics";
import { getPrismaClient, Prisma } from "@tornscope/database";
import {
  type TradingCatalogItem,
  type TradingItemIntelligence,
  type TradingItemPriceHistory,
  type TradingMover,
  type TradingOverview,
  type TradingPortfolioResponse,
  type TradingPositionView,
  type TradingPriceHistoryRange,
  type TradingPricePoint,
  type TradingPriceTargetDirection,
  type TradingPriceTargetView,
  type TradingQuantitySource,
  type TradingTransactionCreateInput,
  type TradingTransactionType,
  type TradingTransactionView,
  type TradingWatchlistCreateInput,
  type TradingWatchlistItemView,
  type TradingWatchlistUpdateInput,
  TRADING_OCCURRED_AT_FUTURE_TOLERANCE_SEC,
} from "@tornscope/shared";
import { cursorWhere, nextPageCursor } from "../cursor.js";
import { AppError, errors } from "../errors.js";

/**
 * Trading Foundation service (2.14.0). Every function is scoped to the
 * session userId; foreign ids answer 404, never data. The transaction
 * ledger is the source of truth — positions are recomputed by replay
 * (analytics) inside the same DB transaction as each ledger mutation, so
 * edits/deletes/dedupes can never drift or double-process. MoneyEvent is
 * never written: it stays derived from Torn logs. See docs/TRADING.md.
 */

type Db = ReturnType<typeof getPrismaClient>;
type TxDb = Prisma.TransactionClient;

const sec = (d: Date | null | undefined): number | null => (d ? Math.floor(d.getTime() / 1000) : null);
const num = (b: bigint | null | undefined): number | null => (b == null ? null : Number(b));
const money = (v: number): bigint => BigInt(Math.round(v));

/** AUD-15: a stored BigInt outside the safe-integer range has no exact
 *  JS-number form — surface null (unknown) instead of rounded money. */
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const safeNum = (b: bigint | null | undefined): number | null =>
  b == null || b > MAX_SAFE_BIGINT || b < -MAX_SAFE_BIGINT ? null : Number(b);

interface CatalogLite {
  name: string;
  type: string;
  marketPrice: number | null;
  priceUpdatedAt: number | null;
  /** AUD-16: latest real snapshot observation (unix s), future-cleaned;
   *  null when the item has no observation at all or freshness was not
   *  requested. The catalog updatedAt touch time is NOT a price age. */
  priceObservedAtSec: number | null;
}

async function loadCatalog(db: Db | TxDb, itemIds: readonly number[], opts?: { freshness?: boolean }): Promise<Map<number, CatalogLite>> {
  const ids = [...new Set(itemIds.filter((i) => Number.isInteger(i) && i > 0))];
  if (ids.length === 0) return new Map();
  const rows = await db.tornItemCatalog.findMany({ where: { itemId: { in: ids } } });
  const observed = new Map<number, number>();
  if (opts?.freshness) {
    const bound = new Date(Date.now() + TRADING_FUTURE_TOLERANCE_SEC * 1000);
    // One grouped max instead of a findFirst per item (review minor: the
    // portfolio cap allows 2000 items → up to 2000 parallel queries).
    const grouped = await db.tornItemPriceSnapshot.groupBy({
      by: ["itemId"],
      where: { itemId: { in: ids }, observedAt: { lte: bound } },
      _max: { observedAt: true },
    });
    for (const g of grouped) {
      if (g._max.observedAt) observed.set(g.itemId, Math.floor(g._max.observedAt.getTime() / 1000));
    }
  }
  return new Map(
    rows.map((r) => [
      r.itemId,
      {
        name: r.name,
        type: r.type,
        marketPrice: num(r.marketPrice),
        priceUpdatedAt: sec(r.updatedAt),
        priceObservedAtSec: observed.get(r.itemId) ?? null,
      },
    ])
  );
}

const freshnessOf = (cat: CatalogLite | undefined): { nowSec: number; priceObservedAtSec: number | null } => ({
  nowSec: Math.floor(Date.now() / 1000),
  priceObservedAtSec: cat?.priceObservedAtSec ?? null,
});

/** AUD-14 defense in depth: the schema refuses future occurredAt, and the
 *  service refuses it again for direct/internal callers. */
export function assertOccurredAtNotFuture(occurredAtSec: number): void {
  if (occurredAtSec > Math.floor(Date.now() / 1000) + TRADING_OCCURRED_AT_FUTURE_TOLERANCE_SEC) {
    throw new AppError("validation_error", "occurredAt must not be in the future.", 400);
  }
}

/* -------------------------------------------------------------------------- */
/* Catalog search (item picker)                                                */
/* -------------------------------------------------------------------------- */

export async function searchTradingCatalog(userId: string, q: string, limit: number): Promise<TradingCatalogItem[]> {
  void userId; // catalog is global reference data; scoping applies to user rows
  const db = getPrismaClient();
  const term = q.trim();
  const rows = await db.tornItemCatalog.findMany({
    where: term ? { OR: [{ name: { contains: term, mode: "insensitive" as const } }] } : undefined,
    orderBy: [{ name: "asc" }],
    take: Math.min(Math.max(limit, 1), 50),
  });
  return rows.map((r) => ({
    itemId: r.itemId,
    name: r.name,
    type: r.type,
    marketPrice: num(r.marketPrice),
    priceUpdatedAt: sec(r.updatedAt),
  }));
}

/* -------------------------------------------------------------------------- */
/* DTO builders                                                                */
/* -------------------------------------------------------------------------- */

/** Minimal stored position row shape (Prisma model fields). */
interface PositionRow {
  id: string;
  userId: string;
  itemId: number;
  quantity: number;
  totalCostBasis: bigint;
  costBasisKnown: boolean;
  realizedPnl: bigint;
  realizedPnlComplete: boolean;
  quantitySource: string;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function positionToView(row: PositionRow, catalog: Map<number, CatalogLite>): TradingPositionView {
  const cat = catalog.get(row.itemId);
  const marketPrice = cat?.marketPrice ?? null;
  // AUD-15: legacy rows stored outside the safe range (or negative known
  // basis from the pre-AUD-01 replay) must present as unknown, not rounded.
  const basisSafe = safeNum(row.totalCostBasis);
  const knownEffective = row.costBasisKnown && basisSafe != null && basisSafe >= 0;
  const realizedSafe = safeNum(row.realizedPnl);
  const market = buildTradingMarketView(
    {
      quantity: row.quantity,
      totalCostBasis: basisSafe ?? 0,
      costBasisKnown: knownEffective,
      realizedPnl: realizedSafe ?? 0,
      realizedPnlComplete: row.realizedPnlComplete && realizedSafe != null,
    },
    marketPrice,
    freshnessOf(cat)
  );
  return {
    itemId: row.itemId,
    name: cat?.name ?? null,
    type: cat?.type ?? null,
    quantity: row.quantity,
    averageCost: market.averageCost,
    totalCostBasis: knownEffective ? basisSafe : null,
    costBasisKnown: knownEffective,
    marketPrice,
    priceUpdatedAt: cat?.priceUpdatedAt ?? null,
    marketValue: market.marketValue,
    unrealizedPnl: market.unrealizedPnl,
    unrealizedPct: market.unrealizedPct,
    realizedPnl: realizedSafe ?? 0,
    realizedPnlComplete: row.realizedPnlComplete && realizedSafe != null,
    quantitySource: row.quantitySource as TradingQuantitySource,
    provenance: "estimated",
    note: row.note,
    updatedAt: Math.floor(row.updatedAt.getTime() / 1000),
  };
}

interface TargetRow {
  id: string;
  itemId: number;
  direction: string;
  thresholdPrice: bigint;
  note: string | null;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function targetToView(row: TargetRow, catalog: Map<number, CatalogLite>): TradingPriceTargetView {
  const cat = catalog.get(row.itemId);
  const currentPrice = cat?.marketPrice ?? null;
  return {
    id: row.id,
    itemId: row.itemId,
    direction: row.direction as TradingPriceTargetDirection,
    thresholdPrice: Number(row.thresholdPrice),
    note: row.note,
    enabled: row.enabled,
    currentPrice,
    priceUpdatedAt: cat?.priceUpdatedAt ?? null,
    satisfiedNow: evaluatePriceTarget(row.direction as TradingPriceTargetDirection, Number(row.thresholdPrice), currentPrice, freshnessOf(cat)),
    createdAt: Math.floor(row.createdAt.getTime() / 1000),
    updatedAt: Math.floor(row.updatedAt.getTime() / 1000),
  };
}

interface TxRow {
  id: string;
  itemId: number | null;
  type: string;
  quantity: number;
  unitPrice: bigint | null;
  fee: bigint;
  totalValue: bigint | null;
  occurredAt: Date;
  source: string;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function txToView(row: TxRow, catalog: Map<number, CatalogLite>): TradingTransactionView {
  return {
    id: row.id,
    itemId: row.itemId,
    itemName: row.itemId != null ? (catalog.get(row.itemId)?.name ?? null) : null,
    type: row.type as TradingTransactionType,
    quantity: row.quantity,
    unitPrice: num(row.unitPrice),
    fee: Number(row.fee),
    totalValue: safeNum(row.totalValue),
    occurredAt: Math.floor(row.occurredAt.getTime() / 1000),
    source: row.source as TradingTransactionView["source"],
    note: row.note,
    createdAt: Math.floor(row.createdAt.getTime() / 1000),
    updatedAt: Math.floor(row.updatedAt.getTime() / 1000),
  };
}

/* -------------------------------------------------------------------------- */
/* Position recompute (replay)                                                 */
/* -------------------------------------------------------------------------- */

function quantitySourceOf(sources: string[]): TradingQuantitySource {
  const manual = sources.includes("manual");
  const other = sources.some((s) => s !== "manual");
  if (manual && other) return "mixed";
  if (other) return "imported";
  return "manual";
}

async function recomputePosition(db: TxDb, userId: string, itemId: number): Promise<void> {
  const rows = await db.tradingTransaction.findMany({
    where: { userId, itemId },
    orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const lite: TradingTxLite[] = rows.map((r) => ({
    id: r.id,
    type: r.type as TradingTransactionType,
    quantity: r.quantity,
    unitPrice: num(r.unitPrice),
    fee: Number(r.fee),
    occurredAt: Math.floor(r.occurredAt.getTime() / 1000),
    createdAt: Math.floor(r.createdAt.getTime() / 1000),
  }));
  const replay = replayItemTransactions(lite);
  const data = {
    quantity: replay.quantity,
    totalCostBasis: money(replay.totalCostBasis),
    costBasisKnown: replay.costBasisKnown,
    realizedPnl: money(replay.realizedPnl),
    realizedPnlComplete: replay.realizedPnlComplete,
    quantitySource: quantitySourceOf(rows.map((r) => r.source)),
  };
  await db.tradingPosition.upsert({
    where: { userId_itemId: { userId, itemId } },
    create: { userId, itemId, ...data },
    update: data,
  });
}

/** Server-computed totalValue: never client-supplied. Priced item trades use
 *  quantity × unitPrice; item-less cash movements carry their cash amount. */
function computeTotalValue(input: {
  itemId: number | null;
  quantity: number;
  unitPrice?: number | null;
  amount?: number;
}): bigint | null {
  if (input.itemId == null) return input.amount != null ? money(input.amount) : null;
  if (input.unitPrice == null) return null;
  // AUD-15: exact BigInt product — quantity×unitPrice can exceed 2^53 and
  // must never be rounded through a float before storage.
  return BigInt(input.quantity) * BigInt(input.unitPrice);
}

/* -------------------------------------------------------------------------- */
/* Transactions                                                                */
/* -------------------------------------------------------------------------- */

export interface CreateTransactionResult {
  transaction: TradingTransactionView;
  deduplicated: boolean;
}

function toTxData(input: TradingTransactionCreateInput, now: Date) {
  const quantity = input.quantity ?? 0;
  const itemId = input.itemId ?? null;
  return {
    itemId,
    type: input.type,
    quantity,
    unitPrice: input.unitPrice != null ? money(input.unitPrice) : null,
    fee: input.fee != null ? money(input.fee) : money(0),
    totalValue: computeTotalValue({ itemId, quantity, unitPrice: input.unitPrice, amount: input.amount }),
    occurredAt: input.occurredAt != null ? new Date(input.occurredAt * 1000) : now,
    note: input.note ?? null,
  };
}

export async function createTransaction(userId: string, input: TradingTransactionCreateInput): Promise<CreateTransactionResult> {
  assertOccurredAtNotFuture(input.occurredAt ?? Math.floor(Date.now() / 1000));
  const db = getPrismaClient();
  if (input.externalRef) {
    const existing = await db.tradingTransaction.findFirst({ where: { userId, externalRef: input.externalRef } });
    if (existing) {
      const catalog = await loadCatalog(db, existing.itemId != null ? [existing.itemId] : []);
      return { transaction: txToView(existing, catalog), deduplicated: true };
    }
  }
  const data = toTxData(input, new Date());
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.tradingTransaction.create({
        data: { userId, source: "manual", externalRef: input.externalRef ?? null, ...data },
      });
      if (created.itemId != null) await recomputePosition(tx, userId, created.itemId);
      return created;
    });
    const catalog = await loadCatalog(db, row.itemId != null ? [row.itemId] : []);
    return { transaction: txToView(row, catalog), deduplicated: false };
  } catch (err) {
    if ((err as { code?: string }).code === "P2002" && input.externalRef) {
      const existing = await db.tradingTransaction.findFirst({ where: { userId, externalRef: input.externalRef } });
      if (existing) {
        const catalog = await loadCatalog(db, existing.itemId != null ? [existing.itemId] : []);
        return { transaction: txToView(existing, catalog), deduplicated: true };
      }
    }
    throw err;
  }
}

export async function updateTransaction(
  userId: string,
  txId: string,
  input: TradingTransactionCreateInput
): Promise<TradingTransactionView> {
  const db = getPrismaClient();
  const existing = await db.tradingTransaction.findFirst({ where: { id: txId, userId } });
  if (!existing) throw new AppError("not_found", "Transaction not found.", 404);
  assertOccurredAtNotFuture(input.occurredAt ?? Math.floor(existing.occurredAt.getTime() / 1000));
  const data = toTxData(input, existing.occurredAt);
  const row = await db.$transaction(async (tx) => {
    const updated = await tx.tradingTransaction.update({ where: { id: txId }, data });
    if (existing.itemId != null && existing.itemId !== updated.itemId) await recomputePosition(tx, userId, existing.itemId);
    if (updated.itemId != null) await recomputePosition(tx, userId, updated.itemId);
    return updated;
  });
  const catalog = await loadCatalog(db, row.itemId != null ? [row.itemId] : []);
  return txToView(row, catalog);
}

export async function deleteTransaction(userId: string, txId: string): Promise<{ deleted: true }> {
  const db = getPrismaClient();
  const existing = await db.tradingTransaction.findFirst({ where: { id: txId, userId }, select: { id: true, itemId: true } });
  if (!existing) throw new AppError("not_found", "Transaction not found.", 404);
  await db.$transaction(async (tx) => {
    await tx.tradingTransaction.delete({ where: { id: txId } });
    if (existing.itemId != null) await recomputePosition(tx, userId, existing.itemId);
  });
  return { deleted: true };
}

export interface ListTransactionsOpts {
  itemId?: number;
  type?: TradingTransactionType;
  from?: number;
  to?: number;
  limit: number;
  cursor?: string;
}

export async function listTransactions(
  userId: string,
  opts: ListTransactionsOpts
): Promise<{ items: TradingTransactionView[]; nextCursor: string | null }> {
  const db = getPrismaClient();
  const where: Record<string, unknown> = { userId };
  if (opts.itemId != null) where.itemId = opts.itemId;
  if (opts.type) where.type = opts.type;
  if (opts.from != null || opts.to != null) {
    where.occurredAt = {
      ...(opts.from != null ? { gte: new Date(opts.from * 1000) } : {}),
      ...(opts.to != null ? { lte: new Date(opts.to * 1000) } : {}),
    };
  }
  if (opts.cursor) {
    const cw = cursorWhere(opts.cursor);
    if (cw && Array.isArray(cw.OR)) where.AND = [{ OR: cw.OR }];
  }
  const rows = await db.tradingTransaction.findMany({
    where,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  const catalog = await loadCatalog(db, page.flatMap((r) => (r.itemId != null ? [r.itemId] : [])));
  // AUD-43: pass the limit+1 probe rows (not the sliced page) so an exact
  // final page yields nextCursor null instead of a trailing empty page.
  return { items: page.map((r) => txToView(r, catalog)), nextCursor: nextPageCursor(rows, opts.limit) };
}

/* -------------------------------------------------------------------------- */
/* Watchlist                                                                   */
/* -------------------------------------------------------------------------- */

export async function listWatchlist(userId: string): Promise<TradingWatchlistItemView[]> {
  const db = getPrismaClient();
  // AUD-43: pathological-size bounds. The contract is a BARE ARRAY (web +
  // companion consume it directly), so it cannot carry a `truncated` flag
  // without breaking clients — 1000 is ~5-10x any realistic personal
  // watchlist/target set, and the bound exists to cap a runaway table,
  // not to paginate. (Goals/portfolio DO carry flags; see listGoals.)
  const [rows, targets] = await Promise.all([
    db.tradingWatchlistItem.findMany({ where: { userId }, orderBy: [{ active: "desc" }, { createdAt: "asc" }], take: 1000 }),
    db.tradingPriceTarget.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }], take: 1000 }),
  ]);
  const catalog = await loadCatalog(db, [...rows.map((r) => r.itemId), ...targets.map((t) => t.itemId)], { freshness: true });
  const byItem = new Map<number, TradingPriceTargetView[]>();
  for (const t of targets) {
    const list = byItem.get(t.itemId) ?? [];
    list.push(targetToView(t, catalog));
    byItem.set(t.itemId, list);
  }
  return rows.map((r) => {
    const cat = catalog.get(r.itemId);
    return {
      id: r.id,
      itemId: r.itemId,
      name: cat?.name ?? null,
      type: cat?.type ?? null,
      marketPrice: cat?.marketPrice ?? null,
      priceUpdatedAt: cat?.priceUpdatedAt ?? null,
      note: r.note,
      desiredBuyPrice: num(r.desiredBuyPrice),
      desiredSellPrice: num(r.desiredSellPrice),
      minPrice: num(r.minPrice),
      maxPrice: num(r.maxPrice),
      active: r.active,
      targets: byItem.get(r.itemId) ?? [],
      createdAt: Math.floor(r.createdAt.getTime() / 1000),
      updatedAt: Math.floor(r.updatedAt.getTime() / 1000),
    };
  });
}

export async function createWatchlistItem(userId: string, input: TradingWatchlistCreateInput): Promise<TradingWatchlistItemView> {
  const db = getPrismaClient();
  try {
    await db.tradingWatchlistItem.create({
      data: {
        userId,
        itemId: input.itemId,
        note: input.note ?? null,
        desiredBuyPrice: input.desiredBuyPrice != null ? money(input.desiredBuyPrice) : null,
        desiredSellPrice: input.desiredSellPrice != null ? money(input.desiredSellPrice) : null,
        minPrice: input.minPrice != null ? money(input.minPrice) : null,
        maxPrice: input.maxPrice != null ? money(input.maxPrice) : null,
        active: input.active ?? true,
      },
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") throw errors.conflict("This item is already on your watchlist.");
    throw err;
  }
  const list = await listWatchlist(userId);
  const created = list.find((w) => w.itemId === input.itemId);
  if (!created) throw errors.internal("Watchlist item vanished after creation.");
  return created;
}

export async function updateWatchlistItem(
  userId: string,
  watchId: string,
  patch: TradingWatchlistUpdateInput
): Promise<TradingWatchlistItemView> {
  const db = getPrismaClient();
  const existing = await db.tradingWatchlistItem.findFirst({ where: { id: watchId, userId } });
  if (!existing) throw new AppError("not_found", "Watchlist item not found.", 404);
  const data: Record<string, unknown> = {};
  if (patch.note !== undefined) data.note = patch.note;
  if (patch.desiredBuyPrice !== undefined) data.desiredBuyPrice = patch.desiredBuyPrice != null ? money(patch.desiredBuyPrice) : null;
  if (patch.desiredSellPrice !== undefined) data.desiredSellPrice = patch.desiredSellPrice != null ? money(patch.desiredSellPrice) : null;
  if (patch.minPrice !== undefined) data.minPrice = patch.minPrice != null ? money(patch.minPrice) : null;
  if (patch.maxPrice !== undefined) data.maxPrice = patch.maxPrice != null ? money(patch.maxPrice) : null;
  if (patch.active !== undefined) data.active = patch.active;
  await db.tradingWatchlistItem.update({ where: { id: watchId }, data });
  const list = await listWatchlist(userId);
  const updated = list.find((w) => w.id === watchId);
  if (!updated) throw errors.internal("Watchlist item vanished after update.");
  return updated;
}

export async function deleteWatchlistItem(userId: string, watchId: string): Promise<{ deleted: true }> {
  const db = getPrismaClient();
  const existing = await db.tradingWatchlistItem.findFirst({ where: { id: watchId, userId }, select: { id: true } });
  if (!existing) throw new AppError("not_found", "Watchlist item not found.", 404);
  await db.tradingWatchlistItem.delete({ where: { id: watchId } });
  return { deleted: true };
}

/* -------------------------------------------------------------------------- */
/* Price targets                                                               */
/* -------------------------------------------------------------------------- */

export async function listPriceTargets(userId: string, itemId?: number): Promise<TradingPriceTargetView[]> {
  const db = getPrismaClient();
  const rows = await db.tradingPriceTarget.findMany({
    where: { userId, ...(itemId != null ? { itemId } : {}) },
    orderBy: [{ createdAt: "asc" }],
  });
  const catalog = await loadCatalog(db, rows.map((r) => r.itemId), { freshness: true });
  return rows.map((r) => targetToView(r, catalog));
}

export async function createPriceTarget(
  userId: string,
  input: { itemId: number; direction: TradingPriceTargetDirection; thresholdPrice: number; note?: string | null; enabled?: boolean }
): Promise<TradingPriceTargetView> {
  const db = getPrismaClient();
  const row = await db.tradingPriceTarget.create({
    data: {
      userId,
      itemId: input.itemId,
      direction: input.direction,
      thresholdPrice: money(input.thresholdPrice),
      note: input.note ?? null,
      enabled: input.enabled ?? true,
    },
  });
  const catalog = await loadCatalog(db, [row.itemId], { freshness: true });
  return targetToView(row, catalog);
}

export async function updatePriceTarget(
  userId: string,
  targetId: string,
  patch: { direction?: TradingPriceTargetDirection; thresholdPrice?: number; note?: string | null; enabled?: boolean }
): Promise<TradingPriceTargetView> {
  const db = getPrismaClient();
  const existing = await db.tradingPriceTarget.findFirst({ where: { id: targetId, userId } });
  if (!existing) throw new AppError("not_found", "Price target not found.", 404);
  const data: Record<string, unknown> = {};
  if (patch.direction !== undefined) data.direction = patch.direction;
  if (patch.thresholdPrice !== undefined) data.thresholdPrice = money(patch.thresholdPrice);
  if (patch.note !== undefined) data.note = patch.note;
  if (patch.enabled !== undefined) data.enabled = patch.enabled;
  const row = await db.tradingPriceTarget.update({ where: { id: targetId }, data });
  const catalog = await loadCatalog(db, [row.itemId], { freshness: true });
  return targetToView(row, catalog);
}

export async function deletePriceTarget(userId: string, targetId: string): Promise<{ deleted: true }> {
  const db = getPrismaClient();
  const existing = await db.tradingPriceTarget.findFirst({ where: { id: targetId, userId }, select: { id: true } });
  if (!existing) throw new AppError("not_found", "Price target not found.", 404);
  await db.tradingPriceTarget.delete({ where: { id: targetId } });
  return { deleted: true };
}

/* -------------------------------------------------------------------------- */
/* Portfolio + overview + item intelligence                                    */
/* -------------------------------------------------------------------------- */

export async function listPortfolio(userId: string): Promise<TradingPortfolioResponse> {
  const db = getPrismaClient();
  // AUD-43: bounded per-user read (cap+1 probe, newest-updated first). The
  // Torn catalog has ~1.5k items total, so 2000 is a pathological bound,
  // not a pagination page; `truncated` flags it honestly if ever hit.
  // Coverage below is computed over the RETURNED positions (as before).
  const PORTFOLIO_CAP = 2000;
  const fetched = await db.tradingPosition.findMany({ where: { userId }, orderBy: [{ updatedAt: "desc" }], take: PORTFOLIO_CAP + 1 });
  const truncated = fetched.length > PORTFOLIO_CAP;
  const rows = fetched.slice(0, PORTFOLIO_CAP);
  const catalog = await loadCatalog(db, rows.map((r) => r.itemId), { freshness: true });
  const positions = rows.map((r) => positionToView(r, catalog));
  return {
    positions,
    // AUD-45: coverage denominators describe current long holdings only.
    coverage: tradingCoverageOf(positions),
    ...(truncated ? { truncated: true } : {}),
  };
}

export async function updatePositionNote(userId: string, itemId: number, note: string | null): Promise<TradingPositionView> {
  const db = getPrismaClient();
  const existing = await db.tradingPosition.findFirst({ where: { userId, itemId } });
  if (!existing) throw new AppError("not_found", "No position for this item yet — record a transaction first.", 404);
  const row = await db.tradingPosition.update({ where: { id: existing.id }, data: { note } });
  const catalog = await loadCatalog(db, [itemId], { freshness: true });
  return positionToView(row, catalog);
}

export async function getTradingOverview(userId: string): Promise<TradingOverview> {
  const db = getPrismaClient();
  const [positionsRes, targets, recent, watchRows] = await Promise.all([
    listPortfolio(userId),
    db.tradingPriceTarget.findMany({ where: { userId, enabled: true }, select: { itemId: true, direction: true, thresholdPrice: true } }),
    db.tradingTransaction.findMany({ where: { userId }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 10 }),
    db.tradingWatchlistItem.findMany({ where: { userId, active: true }, select: { itemId: true } }),
  ]);
  const watchCount = watchRows.length;
  const positions = positionsRes.positions;
  const held = positions.filter((p) => p.quantity !== 0);

  const figure = (value: number | null, total: number, known: number): TradingOverview["portfolioValue"] => {
    if (total === 0) return { value: 0, availability: "ok" };
    if (known === 0) return { value: null, availability: "unavailable" };
    return { value, availability: known === total ? "ok" : "incomplete" };
  };

  // AUD-45: every availability denominator is the same set — current long
  // holdings (quantity > 0). Ghost (0) and short (<0) rows are excluded
  // from priced/invested/unrealized figures and fractions alike.
  const heldLong = positions.filter((p) => p.quantity > 0);
  const pricedHeld = heldLong.filter((p) => p.marketValue != null);
  const portfolioValue = figure(
    pricedHeld.reduce((s, p) => s + (p.marketValue ?? 0), 0),
    heldLong.length,
    pricedHeld.length
  );

  const knownBasisHeld = heldLong.filter((p) => p.costBasisKnown);
  const investedValue = figure(
    knownBasisHeld.reduce((s, p) => s + (p.totalCostBasis ?? 0), 0),
    heldLong.length,
    knownBasisHeld.length
  );

  const realizedPnl: TradingOverview["realizedPnl"] = {
    value: positions.reduce((s, p) => s + p.realizedPnl, 0),
    availability: positions.every((p) => p.realizedPnlComplete) ? "ok" : "incomplete",
  };

  const unrealizedKnown = heldLong.filter((p) => p.unrealizedPnl != null);
  const unrealizedPnl = figure(
    unrealizedKnown.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0),
    heldLong.length,
    unrealizedKnown.length
  );

  const catalog = await loadCatalog(db, targets.map((t) => t.itemId), { freshness: true });
  const targetsSatisfiedNow = targets.filter(
    (t) =>
      evaluatePriceTarget(t.direction as TradingPriceTargetDirection, Number(t.thresholdPrice), catalog.get(t.itemId)?.marketPrice ?? null, freshnessOf(catalog.get(t.itemId))) === true
  ).length;

  const withUnrealized = heldLong
    .filter((p) => p.unrealizedPnl != null)
    .map((p) => ({ itemId: p.itemId, name: p.name, unrealizedPnl: p.unrealizedPnl as number, unrealizedPct: p.unrealizedPct }))
    .sort((a, b) => b.unrealizedPnl - a.unrealizedPnl);
  // AUD-45: best/worst are disjoint even with <6 performers.
  const { best: bestPerformers, worst: worstPerformers } = splitBestWorstPerformers(withUnrealized);

  const recentCatalog = await loadCatalog(db, recent.flatMap((r) => (r.itemId != null ? [r.itemId] : [])));
  return {
    portfolioValue,
    investedValue,
    realizedPnl,
    unrealizedPnl,
    positionCount: positions.length,
    heldPositionCount: held.length,
    activeWatchlistCount: watchCount,
    enabledTargetCount: targets.length,
    targetsSatisfiedNow,
    coverage: positionsRes.coverage,
    bestPerformers,
    worstPerformers,
    watchlistMovers: await loadWatchlistMovers(db, watchRows.map((w) => w.itemId)),
    recentTransactions: recent.map((r) => txToView(r, recentCatalog)),
  };
}

export async function getItemIntelligence(userId: string, itemId: number): Promise<TradingItemIntelligence> {
  const db = getPrismaClient();
  const [catRows, posRow, watchRow, targetRows, txRows, anySnapshot] = await Promise.all([
    loadCatalog(db, [itemId], { freshness: true }),
    db.tradingPosition.findFirst({ where: { userId, itemId } }),
    db.tradingWatchlistItem.findFirst({ where: { userId, itemId } }),
    db.tradingPriceTarget.findMany({ where: { userId, itemId }, orderBy: [{ createdAt: "asc" }] }),
    db.tradingTransaction.findMany({
      where: { userId, itemId },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: 10,
    }),
    // Global reference data (not user-scoped): does any collected price
    // history exist for this item at all? (2.14.1)
    db.tornItemPriceSnapshot.findFirst({
      where: { itemId, observedAt: { lte: new Date(Date.now() + TRADING_FUTURE_TOLERANCE_SEC * 1000) } },
      select: { id: true },
    }),
  ]);
  const cat = catRows.get(itemId);
  const catalog = catRows;
  const targets = targetRows.map((t) => targetToView(t, catalog));
  let watchlist: TradingWatchlistItemView | null = null;
  if (watchRow) {
    watchlist = {
      id: watchRow.id,
      itemId: watchRow.itemId,
      name: cat?.name ?? null,
      type: cat?.type ?? null,
      marketPrice: cat?.marketPrice ?? null,
      priceUpdatedAt: cat?.priceUpdatedAt ?? null,
      note: watchRow.note,
      desiredBuyPrice: num(watchRow.desiredBuyPrice),
      desiredSellPrice: num(watchRow.desiredSellPrice),
      minPrice: num(watchRow.minPrice),
      maxPrice: num(watchRow.maxPrice),
      active: watchRow.active,
      targets,
      createdAt: Math.floor(watchRow.createdAt.getTime() / 1000),
      updatedAt: Math.floor(watchRow.updatedAt.getTime() / 1000),
    };
  }
  return {
    itemId,
    name: cat?.name ?? null,
    type: cat?.type ?? null,
    marketPrice: cat?.marketPrice ?? null,
    priceUpdatedAt: cat?.priceUpdatedAt ?? null,
    priceHistoryAvailable: anySnapshot != null,
    position: posRow ? positionToView(posRow, catalog) : null,
    watchlist,
    targets,
    recentTransactions: txRows.map((r) => txToView(r, catalog)),
  };
}

/* -------------------------------------------------------------------------- */
/* Market Intelligence (2.14.1): historical price series                        */
/* -------------------------------------------------------------------------- */

/** Hard payload cap. At the engine's ≤1 observation/day/item cadence this
 *  is ~2.7 years of daily points; bounded ranges never approach it. */
const PRICE_HISTORY_POINT_CAP = 1000;

function snapshotToPoint(row: { price: bigint; observedAt: Date }): TradingPricePoint {
  return { t: Math.floor(row.observedAt.getTime() / 1000), price: Number(row.price) };
}

/**
 * Historical observations for one item in a trailing window (or all
 * collected history). Global reference data like the catalog — the userId
 * is accepted for signature consistency and future limiting, not scoping:
 * snapshots contain no user data. Unknown items and items without
 * observations return an explicit `unavailable` payload, never fabricated
 * points. Statistics come from the pure analytics summarizer over exactly
 * the points returned.
 */
export async function getItemPriceHistory(
  userId: string,
  itemId: number,
  range: TradingPriceHistoryRange
): Promise<TradingItemPriceHistory> {
  void userId;
  const db = getPrismaClient();
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = priceHistoryWindowStart(range, nowSec);
  // AUD-47/C-12: future-dated rows are impossible data — excluded at the
  // query bound (and again in the summarizer) on every history surface.
  const futureBound = new Date((nowSec + TRADING_FUTURE_TOLERANCE_SEC) * 1000);
  const [rowsDesc, lastRow] = await Promise.all([
    db.tornItemPriceSnapshot.findMany({
      where: {
        itemId,
        observedAt: { lte: futureBound, ...(startSec != null ? { gte: new Date(startSec * 1000) } : {}) },
      },
      orderBy: { observedAt: "desc" },
      // One extra row detects truncation without a separate count query.
      take: PRICE_HISTORY_POINT_CAP + 1,
      select: { price: true, observedAt: true },
    }),
    db.tornItemPriceSnapshot.findFirst({
      where: { itemId, observedAt: { lte: futureBound } },
      orderBy: { observedAt: "desc" },
      select: { observedAt: true },
    }),
  ]);
  const truncated = rowsDesc.length > PRICE_HISTORY_POINT_CAP;
  const bounded = truncated ? rowsDesc.slice(0, PRICE_HISTORY_POINT_CAP) : rowsDesc;
  // Stats, coverage AND the returned series all derive from the
  // summarizer's cleaned points — chart and statistics cannot disagree.
  const summary = summarizePriceHistory(bounded.map(snapshotToPoint).reverse(), { nowSec });
  return {
    itemId,
    range,
    availability: summary.availability,
    points: summary.points,
    coverage: summary.coverage,
    stats: summary.stats,
    lastObservedAt: sec(lastRow?.observedAt),
    truncated,
  };
}

/**
 * Active-watchlist items with the largest absolute observed price movement
 * over the trailing 7 days. One batched snapshot query for all watchlist
 * items (never per-item queries); items with <2 observations in the
 * window have no movement to report and are omitted — the list is empty
 * until the collection engine has gathered history, by design.
 */
async function loadWatchlistMovers(db: Db, itemIds: readonly number[]): Promise<TradingMover[]> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return [];
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = priceHistoryWindowStart("7d", nowSec)!;
  const rows = await db.tornItemPriceSnapshot.findMany({
    where: {
      itemId: { in: ids },
      observedAt: { gte: new Date(startSec * 1000), lte: new Date((nowSec + TRADING_FUTURE_TOLERANCE_SEC) * 1000) },
    },
    orderBy: [{ itemId: "asc" }, { observedAt: "asc" }],
    select: { itemId: true, price: true, observedAt: true },
  });
  if (rows.length === 0) return [];

  const byItem = new Map<number, TradingPricePoint[]>();
  for (const row of rows) {
    const list = byItem.get(row.itemId) ?? [];
    list.push(snapshotToPoint(row));
    byItem.set(row.itemId, list);
  }
  const catalog = await loadCatalog(db, ids);
  const movers: TradingMover[] = [];
  for (const [itemId, points] of byItem) {
    const summary = summarizePriceHistory(points, { nowSec });
    const { last, changeAbs, changePct } = summary.stats;
    if (last == null || changeAbs == null || changePct == null) continue;
    movers.push({
      itemId,
      name: catalog.get(itemId)?.name ?? null,
      lastPrice: last,
      changeAbs,
      changePct,
      points: summary.coverage.points,
    });
  }
  movers.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
  return movers.slice(0, 5);
}
