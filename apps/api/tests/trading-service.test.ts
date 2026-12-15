import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import {
  createPriceTarget,
  createTransaction,
  createWatchlistItem,
  deletePriceTarget,
  deleteTransaction,
  deleteWatchlistItem,
  getItemIntelligence,
  getItemPriceHistory,
  getTradingOverview,
  listPortfolio,
  listTransactions,
  listWatchlist,
  updatePriceTarget,
  updateTransaction,
  updateWatchlistItem,
} from "../src/services/trading.js";

/**
 * Trading Foundation service suite (2.14.0). Real PostgreSQL when
 * TEST_DATABASE_URL is set (hermetic otherwise). Throwaway users + catalog
 * rows with reserved high item ids; everything cleaned up afterwards.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const ITEM_A = 990_001;
const ITEM_B = 990_002;
let userA = "";
let userB = "";

beforeAll(async () => {
  if (!dbUrl) return;
  const [a, b] = await Promise.all([
    db.user.create({ data: { displayName: `trading-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    db.user.create({ data: { displayName: `trading-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
  ]);
  userA = a.id;
  userB = b.id;
  await db.tornItemCatalog.upsert({
    where: { itemId: ITEM_A },
    create: { itemId: ITEM_A, name: "Test Plushie A", type: "Plushie", marketPrice: 12_000n },
    update: { name: "Test Plushie A", type: "Plushie", marketPrice: 12_000n },
  });
  await db.tornItemCatalog.upsert({
    where: { itemId: ITEM_B },
    create: { itemId: ITEM_B, name: "Test Flower B", type: "Flower", marketPrice: null },
    update: { name: "Test Flower B", type: "Flower", marketPrice: null },
  });
  // AUD-16 (2.17.0): zero-snapshot catalog prices no longer value anything
  // (strict gating), so ITEM_A gets a FRESH snapshot — the valued-position
  // and satisfied-target assertions below are then legitimately fresh,
  // not legacy-ungated. ITEM_B stays unpriced AND unobserved.
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: ITEM_A } });
  const nowA = new Date();
  await db.tornItemPriceSnapshot.create({
    data: {
      itemId: ITEM_A,
      price: 12_000n,
      observedAt: nowA,
      observedDay: new Date(Date.UTC(nowA.getUTCFullYear(), nowA.getUTCMonth(), nowA.getUTCDate())),
      source: "torn_items_market_price",
      quality: "observed",
    },
  });
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const u of [userA, userB]) if (u) await db.user.delete({ where: { id: u } }).catch(() => undefined);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { in: [ITEM_A, ITEM_B] } } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { itemId: { in: [ITEM_A, ITEM_B] } } }).catch(() => undefined);
  await db.$disconnect();
});

suite("trading service", () => {
  it("buy/sell flow recomputes position, realized and overview", async () => {
    await createTransaction(userA, { type: "buy", itemId: ITEM_A, quantity: 10, unitPrice: 10_000, fee: 100 });
    const sell = await createTransaction(userA, { type: "sell", itemId: ITEM_A, quantity: 4, unitPrice: 15_000, fee: 60 });
    expect(sell.transaction.totalValue).toBe(60_000);

    const { positions } = await listPortfolio(userA);
    const pos = positions.find((p) => p.itemId === ITEM_A);
    expect(pos).toBeTruthy();
    expect(pos!.quantity).toBe(6);
    expect(pos!.totalCostBasis).toBe(60_060); // basis 100100, sold 4/10 → round(40040)
    expect(pos!.costBasisKnown).toBe(true);
    // net proceeds 59940 − costSold 40040 = 19900
    expect(pos!.realizedPnl).toBe(19_900);
    expect(pos!.realizedPnlComplete).toBe(true);
    expect(pos!.marketValue).toBe(6 * 12_000);
    expect(pos!.unrealizedPnl).toBe(72_000 - 60_060);
    expect(pos!.name).toBe("Test Plushie A");
    expect(pos!.provenance).toBe("estimated");

    const overview = await getTradingOverview(userA);
    expect(overview.positionCount).toBe(1);
    expect(overview.heldPositionCount).toBe(1);
    expect(overview.portfolioValue).toEqual({ value: 72_000, availability: "ok" });
    expect(overview.investedValue).toEqual({ value: 60_060, availability: "ok" });
    expect(overview.realizedPnl).toEqual({ value: 19_900, availability: "ok" });
    expect(overview.unrealizedPnl.availability).toBe("ok");
    expect(overview.bestPerformers[0]?.itemId).toBe(ITEM_A);
    expect(overview.recentTransactions).toHaveLength(2);
  });

  it("unknown purchase price ⇒ unknown basis and null unrealized, never 0", async () => {
    await createTransaction(userA, { type: "buy", itemId: ITEM_B, quantity: 5 });
    const { positions } = await listPortfolio(userA);
    const pos = positions.find((p) => p.itemId === ITEM_B);
    expect(pos!.costBasisKnown).toBe(false);
    expect(pos!.totalCostBasis).toBeNull();
    expect(pos!.averageCost).toBeNull();
    expect(pos!.marketValue).toBeNull(); // ITEM_B is unpriced in catalog
    expect(pos!.unrealizedPnl).toBeNull();

    const overview = await getTradingOverview(userA);
    expect(overview.investedValue.availability).toBe("incomplete");
    expect(overview.portfolioValue.availability).toBe("incomplete"); // B unpriced
  });

  it("editing a transaction recomputes the position; deleting restores it", async () => {
    const buy = await createTransaction(userA, { type: "buy", itemId: ITEM_B, quantity: 2, unitPrice: 100 });
    const edited = await updateTransaction(userA, buy.transaction.id, { type: "buy", itemId: ITEM_B, quantity: 2, unitPrice: 300 });
    expect(edited.unitPrice).toBe(300);
    let pos = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_B);
    // first buy (unknown basis) + 2 @300: basis still unknown until qty hits 0
    expect(pos!.quantity).toBe(7);
    expect(pos!.costBasisKnown).toBe(false);

    await deleteTransaction(userA, buy.transaction.id);
    pos = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_B);
    expect(pos!.quantity).toBe(5);
  });

  it("externalRef dedupe prevents double processing", async () => {
    const first = await createTransaction(userA, { type: "buy", itemId: ITEM_A, quantity: 1, unitPrice: 1, externalRef: "retry-key-1" });
    const second = await createTransaction(userA, { type: "buy", itemId: ITEM_A, quantity: 1, unitPrice: 1, externalRef: "retry-key-1" });
    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    const pos = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_A);
    expect(pos!.quantity).toBe(7); // 6 + exactly one retry-key buy
  });

  it("cash deposit/withdrawal never touch positions or P&L", async () => {
    const before = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_A);
    const dep = await createTransaction(userA, { type: "deposit", amount: 50_000 });
    expect(dep.transaction.totalValue).toBe(50_000);
    expect(dep.transaction.itemId).toBeNull();
    await createTransaction(userA, { type: "withdrawal", amount: 20_000 });
    const after = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_A);
    expect(after!.quantity).toBe(before!.quantity);
    expect(after!.realizedPnl).toBe(before!.realizedPnl);
    const cash = await listTransactions(userA, { limit: 50 });
    expect(cash.items.filter((t) => t.type === "deposit" || t.type === "withdrawal")).toHaveLength(2);
  });

  it("watchlist CRUD, duplicate conflict, and price targets", async () => {
    const w = await createWatchlistItem(userA, { itemId: ITEM_A, desiredBuyPrice: 9_000, note: "watching" });
    expect(w.marketPrice).toBe(12_000);
    await expect(createWatchlistItem(userA, { itemId: ITEM_A })).rejects.toMatchObject({ statusCode: 409 });

    const updated = await updateWatchlistItem(userA, w.id, { desiredBuyPrice: 8_000, active: false });
    expect(updated.desiredBuyPrice).toBe(8_000);
    expect(updated.active).toBe(false);

    const target = await createPriceTarget(userA, { itemId: ITEM_A, direction: "below", thresholdPrice: 13_000 });
    expect(target.satisfiedNow).toBe(true); // 12000 <= 13000
    const target2 = await createPriceTarget(userA, { itemId: ITEM_B, direction: "above", thresholdPrice: 100 });
    expect(target2.satisfiedNow).toBeNull(); // unpriced

    const patched = await updatePriceTarget(userA, target.id, { thresholdPrice: 10_000 });
    expect(patched.satisfiedNow).toBe(false);
    await deletePriceTarget(userA, patched.id);
    await deletePriceTarget(userA, target2.id);
    await deleteWatchlistItem(userA, w.id);
    expect(await listWatchlist(userA)).toHaveLength(0);
  });

  it("item intelligence composes price, position, watchlist, targets — history honestly absent", async () => {
    // History must be honestly absent here (2.17.0 beforeAll seeds a fresh
    // ITEM_A snapshot for the strict AUD-16 fixtures) — clear it for this
    // case and restore the fresh snapshot afterwards for later cases.
    await clearSnapshots(ITEM_A);
    const w = await createWatchlistItem(userA, { itemId: ITEM_A, note: "intel" });
    const target = await createPriceTarget(userA, { itemId: ITEM_A, direction: "below", thresholdPrice: 11_000 });
    const intel = await getItemIntelligence(userA, ITEM_A);
    expect(intel.name).toBe("Test Plushie A");
    expect(intel.marketPrice).toBe(12_000);
    expect(intel.priceHistoryAvailable).toBe(false);
    expect(intel.position?.quantity).toBeGreaterThan(0);
    expect(intel.watchlist?.id).toBe(w.id);
    expect(intel.targets.map((t) => t.id)).toEqual([target.id]);
    expect(intel.recentTransactions.length).toBeGreaterThan(0);
    await deletePriceTarget(userA, target.id);
    await deleteWatchlistItem(userA, w.id);
    await seedSnapshots(ITEM_A, [{ daysAgo: 0, price: 12_000n }]); // restore fresh AUD-16 fixture
  });

  it("users only ever see their own trading data (404 across profiles)", async () => {
    const bOverview = await getTradingOverview(userB);
    expect(bOverview.positionCount).toBe(0);
    expect(bOverview.portfolioValue).toEqual({ value: 0, availability: "ok" });
    expect(await listWatchlist(userB)).toHaveLength(0);

    const aTx = (await listTransactions(userA, { limit: 1 })).items[0]!;
    await expect(updateTransaction(userB, aTx.id, { type: "buy", itemId: ITEM_A, quantity: 1, unitPrice: 1 })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(deleteTransaction(userB, aTx.id)).rejects.toMatchObject({ statusCode: 404 });

    const aWatch = await createWatchlistItem(userA, { itemId: ITEM_B });
    const aTarget = await createPriceTarget(userA, { itemId: ITEM_B, direction: "below", thresholdPrice: 5 });
    await expect(updateWatchlistItem(userB, aWatch.id, { note: "hijack" })).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteWatchlistItem(userB, aWatch.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(updatePriceTarget(userB, aTarget.id, { enabled: false })).rejects.toMatchObject({ statusCode: 404 });
    await expect(deletePriceTarget(userB, aTarget.id)).rejects.toMatchObject({ statusCode: 404 });

    const bIntel = await getItemIntelligence(userB, ITEM_B);
    expect(bIntel.position).toBeNull();
    expect(bIntel.watchlist).toBeNull();
    expect(bIntel.targets).toHaveLength(0);
    expect(bIntel.recentTransactions).toHaveLength(0);
    // catalog facts are global reference data and remain visible
    expect(bIntel.name).toBe("Test Flower B");

    await deletePriceTarget(userA, aTarget.id);
    await deleteWatchlistItem(userA, aWatch.id);
  });

  /* Market Intelligence (2.14.1): snapshots are global reference data. */

  const dayMs = 86_400_000;
  const seedSnapshots = async (itemId: number, series: { daysAgo: number; price: bigint }[]) => {
    const now = Date.now();
    await db.tornItemPriceSnapshot.createMany({
      data: series.map((s) => {
        const observedAt = new Date(now - s.daysAgo * dayMs);
        return {
          itemId,
          price: s.price,
          observedAt,
          observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
          source: "torn_items_market_price",
          quality: "observed",
        };
      }),
    });
  };
  const clearSnapshots = async (itemId: number) => {
    await db.tornItemPriceSnapshot.deleteMany({ where: { itemId } });
  };

  it("price history: unavailable is explicit when nothing was ever observed", async () => {
    await clearSnapshots(ITEM_B);
    const history = await getItemPriceHistory(userA, ITEM_B, "30d");
    expect(history.availability).toBe("unavailable");
    expect(history.points).toEqual([]);
    expect(history.stats).toEqual({ first: null, last: null, min: null, max: null, average: null, changeAbs: null, changePct: null });
    expect(history.lastObservedAt).toBeNull();
    expect((await getItemIntelligence(userA, ITEM_B)).priceHistoryAvailable).toBe(false);
  });

  it("price history: windows, stats and single-point incompleteness", async () => {
    await clearSnapshots(ITEM_A);
    await seedSnapshots(ITEM_A, [
      { daysAgo: 10, price: 10_000n },
      { daysAgo: 3, price: 12_000n },
      { daysAgo: 2, price: 9_000n },
      { daysAgo: 0, price: 11_000n },
    ]);
    try {
      expect((await getItemIntelligence(userA, ITEM_A)).priceHistoryAvailable).toBe(true);

      const month = await getItemPriceHistory(userA, ITEM_A, "30d");
      expect(month.availability).toBe("ok");
      expect(month.points).toHaveLength(4);
      expect(month.stats).toEqual({ first: 10_000, last: 11_000, min: 9_000, max: 12_000, average: 10_500, changeAbs: 1_000, changePct: 10 });
      expect(month.lastObservedAt).not.toBeNull();

      const week = await getItemPriceHistory(userA, ITEM_A, "7d");
      expect(week.points).toHaveLength(3);
      expect(week.stats.first).toBe(12_000);
      expect(week.stats.changeAbs).toBe(-1_000);
      expect(week.stats.changePct).toBe(-8.33);

      const day = await getItemPriceHistory(userA, ITEM_A, "24h");
      expect(day.points).toHaveLength(1);
      expect(day.availability).toBe("incomplete");
      expect(day.stats.changeAbs).toBeNull();
      expect(day.stats.changePct).toBeNull();
      // staleness stays visible even though the window is thin:
      expect(day.lastObservedAt).toBe(month.lastObservedAt);

      const all = await getItemPriceHistory(userB, ITEM_A, "all");
      expect(all.points).toHaveLength(4); // global data: same series for every user
    } finally {
      await clearSnapshots(ITEM_A);
    }
  });

  it("overview watchlist movers rank by absolute 7d movement; unobserved items omitted", async () => {
    await clearSnapshots(ITEM_B);
    const w = await createWatchlistItem(userB, { itemId: ITEM_B });
    try {
      await seedSnapshots(ITEM_B, [
        { daysAgo: 6, price: 1_000n },
        { daysAgo: 1, price: 2_000n },
      ]);
      const overview = await getTradingOverview(userB);
      const mover = overview.watchlistMovers.find((m) => m.itemId === ITEM_B);
      expect(mover).toBeTruthy();
      expect(mover!.name).toBe("Test Flower B");
      expect(mover!.lastPrice).toBe(2_000);
      expect(mover!.changeAbs).toBe(1_000);
      expect(mover!.changePct).toBe(100);
      expect(mover!.points).toBe(2);
    } finally {
      await clearSnapshots(ITEM_B);
      await deleteWatchlistItem(userB, w.id);
    }
    // No snapshots ⇒ no movers, by design (never invented movement):
    expect((await getTradingOverview(userB)).watchlistMovers).toEqual([]);
  });

  /* AUD-14/16/45 service-level guards (2.16.0). */
  it("AUD-14 service refuses a future-dated journal entry (400)", async () => {
    const futureSec = Math.floor(Date.now() / 1000) + 86_400;
    await expect(createTransaction(userB, { type: "buy", itemId: ITEM_B, quantity: 1, unitPrice: 100, occurredAt: futureSec })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("AUD-16 stale latest observation gates position valuation (aged-price fixture)", async () => {
    await clearSnapshots(ITEM_A);
    try {
      await seedSnapshots(ITEM_A, [{ daysAgo: 30, price: 12_000n }]);
      const pos = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_A);
      expect(pos).toBeTruthy();
      expect(pos!.marketValue).toBeNull();
      expect(pos!.unrealizedPnl).toBeNull();
      // Basis-derived figures are unaffected by price staleness:
      expect(pos!.costBasisKnown).toBe(true);
    } finally {
      await clearSnapshots(ITEM_A);
    }
    // AUD-16 (2.17.0) strict zero-snapshot gating: NO observation at all
    // (explicit null freshness from the groupBy-max) ⇒ NOT valued.
    // This replaces the pre-2.17.0 legacy expectation (valued) and is
    // strictly stronger: a priced catalog row with zero snapshots must
    // never produce marketValue/unrealized figures.
    const posAfter = (await listPortfolio(userA)).positions.find((p) => p.itemId === ITEM_A);
    expect(posAfter!.marketValue).toBeNull();
    expect(posAfter!.unrealizedPnl).toBeNull();
    expect(posAfter!.averageCost).not.toBeNull(); // basis figures unaffected
  });

  it("AUD-45 zero-quantity ghost position is excluded from coverage denominators", async () => {
    await createTransaction(userB, { type: "buy", itemId: ITEM_B, quantity: 2, unitPrice: 100 });
    const sell = await createTransaction(userB, { type: "sell", itemId: ITEM_B, quantity: 2, unitPrice: 150 });
    expect(sell.transaction.quantity).toBe(2);
    const portfolio = await listPortfolio(userB);
    const ghost = portfolio.positions.find((p) => p.itemId === ITEM_B);
    expect(ghost?.quantity).toBe(0);
    expect(portfolio.coverage.totalPositions).toBe(0);
    expect(portfolio.coverage.pricedPositions).toBe(0);
    const overview = await getTradingOverview(userB);
    expect(overview.coverage.totalPositions).toBe(0);
    expect(overview.bestPerformers).toEqual([]);
    expect(overview.worstPerformers).toEqual([]);
  });
});
