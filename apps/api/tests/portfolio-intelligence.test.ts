import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches } from "../src/services/dealFinder.js";
import { getPortfolioIntelligence } from "../src/services/portfolioIntelligence.js";
import { createTransaction } from "../src/services/trading.js";

/**
 * 2.18.2 Portfolio Intelligence — DB/service/HTTP contract suite.
 * Reserved catalog ids 990xxx (disjoint from 980xxx, 982xxx, 984000..985500,
 * 986000..986501, 987xxx, 988xxx and 989xxx). All personal journal rows are
 * scoped to this file's own throwaway users.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const DAY = 86_400;
const BASE = 990_000;
const ITEM_A = BASE + 1;
const ITEM_B = BASE + 2;
let userA = "";
let userB = "";
const NOW = () => Math.floor(Date.now() / 1000);
const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

beforeAll(async () => {
  if (!dbUrl) return;
  [userA, userB] = (
    await Promise.all([
      db.user.create({ data: { displayName: `pi-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
      db.user.create({ data: { displayName: `pi-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    ])
  ).map((u) => u.id);
  for (const [itemId, name, category, price, circulation] of [
    [ITEM_A, "ZPIQ-One", "Plushie", 700n, 5000n],
    [ITEM_B, "ZPIQ-Two", "Flower", 100n, 0n],
  ] as const) {
    await db.tornItemCatalog.upsert({
      where: { itemId },
      create: { itemId, name, type: category, marketPrice: price, circulation },
      update: { name, type: category, marketPrice: price, circulation },
    });
    await db.tornItemPriceSnapshot.deleteMany({ where: { itemId } });
    const now = Date.now();
    await db.tornItemPriceSnapshot.createMany({
      data: Array.from({ length: 24 }, (_, i) => {
        const observedAt = new Date(now - i * 86_400_000);
        return { itemId, price, observedAt, observedDay: utcDay(observedAt), circulation, source: "torn_items_market_price", quality: "observed" };
      }),
    });
  }
  await db.tornItemSaleObservation.deleteMany({ where: { itemId: ITEM_A } });
  const sNow = new Date();
  await db.tornItemSaleObservation.createMany({
    data: Array.from({ length: 12 }, (_, i) => {
      const observedDay = new Date(Date.UTC(sNow.getUTCFullYear(), sNow.getUTCMonth(), sNow.getUTCDate()) - i * 86_400_000);
      return { itemId: ITEM_A, observedDay, observedAt: sNow, salePrice: 700n, circulation: 5000n, source: "market_itemhistory_daily_average", quality: "observed", createdAt: new Date(sNow.getTime() - 48 * 3600_000) };
    }),
  });
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) {
    if (!id) continue;
    await db.tradingTransaction.deleteMany({ where: { userId: id } });
    await db.tradingPosition.deleteMany({ where: { userId: id } });
    await db.user.delete({ where: { id } }).catch(() => undefined);
  }
  await db.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.$disconnect();
});

beforeEach(async () => {
  clearDealFinderCaches();
  if (!dbUrl) return;
  for (const id of [userA, userB]) {
    await db.tradingTransaction.deleteMany({ where: { userId: id } });
    await db.tradingPosition.deleteMany({ where: { userId: id } });
  }
});

suite("2.18.2 Portfolio Intelligence", () => {
  it("replays journal positions and flags an unknown-basis sale without inventing basis", async () => {
    const now = NOW();
    await createTransaction(userA, { type: "deposit", amount: 10_000, occurredAt: now - 40 * DAY });
    await createTransaction(userA, { type: "buy", itemId: ITEM_A, quantity: 2, unitPrice: 500, fee: 25, occurredAt: now - 30 * DAY });
    // Sell with unknown basis: realized P&L must be flagged incomplete.
    await createTransaction(userA, { type: "sell", itemId: ITEM_B, quantity: 1, unitPrice: 900, fee: 50, occurredAt: now - 10 * DAY });

    const res = await getPortfolioIntelligence(userA, "90d");
    expect(res.window).toBe("90d");
    expect(res.performance.investedCost).toBe(1025); // 2 × 500 + 25 fee; conversions never change cost
    // Catalog price is shared global market data across parallel suites;
    // assert exact internal consistency rather than a hard-coded live price.
    expect(res.performance.marketValue).toBeGreaterThan(0);
    expect(res.performance.unrealizedPnl).toBe(res.performance.marketValue! - 1025);
    expect(res.performance.realizedPnl).toBe(0); // unknown-basis sale excluded
    expect(res.performance.realizedPnlComplete).toBe(false);
    expect(res.performance.unknownBasisPositions).toBe(0);
    expect(res.allocation.cashBalance).toBe(10_000 - 1025 + 850); // item conversions are NOT cash
    expect(res.allocation.cashComplete).toBe(true);
    expect(res.performance.equityCurve.length).toBeGreaterThan(2);
    expect(res.investmentAnalysis.bestPerformers[0]!.itemId).toBe(ITEM_A);
    expect(res.riskFlags.some((f) => f.kind === "concentration" && f.itemId === ITEM_A)).toBe(true);
    expect(res.disclosures.join(" ")).toContain("no look-ahead");
  });

  it("keeps unknown basis unknown after an unpriced item deposit and flags thin observed liquidity", async () => {
    const now = NOW();
    await createTransaction(userA, { type: "deposit", itemId: ITEM_B, quantity: 5, occurredAt: now - 5 * DAY });
    const res = await getPortfolioIntelligence(userA, "30d");
    expect(res.performance.investedCost).toBeNull();
    expect(res.performance.unknownBasisPositions).toBe(1);
    expect(res.riskFlags.some((f) => f.kind === "unknown_basis" && f.itemId === ITEM_B)).toBe(true);
    expect(res.riskFlags.some((f) => f.kind === "low_liquidity" && f.itemId === ITEM_B)).toBe(true);
    // An item conversion never creates cash.
    expect(res.allocation.cashBalance).toBe(0);
  });

  it("isolates profiles completely", async () => {
    const now = NOW();
    await createTransaction(userA, { type: "deposit", amount: 5000, occurredAt: now - 3 * DAY });
    await createTransaction(userA, { type: "buy", itemId: ITEM_A, quantity: 2, unitPrice: 500, occurredAt: now - 2 * DAY });
    const mine = await getPortfolioIntelligence(userA, "90d");
    const other = await getPortfolioIntelligence(userB, "90d");
    expect(mine.performance.investedCost).toBe(1000);
    expect(other.performance.investedCost).toBe(0);
    expect(other.allocation.cashBalance).toBe(0);
    expect(other.riskFlags).toHaveLength(0);
  });

  it("serves window validation and disclosures over HTTP", async () => {
    const app = await buildServer();
    try {
      const boot = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": `10.9.4.${randomBytes(1)[0]! % 200 + 2}` } });
      const cookies = boot.headers["set-cookie"];
      const cookie = (Array.isArray(cookies) ? cookies[0] : (cookies as string | undefined))?.split(";")[0];
      expect(cookie).toBeDefined();
      const bad = await app.inject({ method: "GET", url: "/api/trading/portfolio/intelligence?window=bogus", headers: { cookie } });
      expect(bad.statusCode).toBe(400);
      const ok = await app.inject({ method: "GET", url: "/api/trading/portfolio/intelligence?window=30d", headers: { cookie } });
      expect(ok.statusCode).toBe(200);
      const body = ok.json<{ window: string; disclosures: string[]; performance: { equityCurve: unknown[] } }>();
      expect(body.window).toBe("30d");
      expect(body.disclosures.length).toBeGreaterThan(3);
      expect(body.performance.equityCurve.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it("rebuilds a 500-transaction journal within the analytical time budget", async () => {
    const perfUser = await db.user.create({ data: { displayName: `pi-perf-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    try {
      const now = NOW();
      await db.tradingTransaction.createMany({
        data: Array.from({ length: 500 }, (_, i) => ({
          userId: perfUser.id,
          type: i % 3 === 0 ? "sell" : "buy",
          itemId: ITEM_A,
          quantity: 1,
          unitPrice: BigInt(500 + (i % 100)),
          fee: 0n,
          totalValue: BigInt(500 + (i % 100)),
          occurredAt: new Date((now - (500 - i) * 3600) * 1000),
          source: "manual",
        })),
      });
      clearDealFinderCaches();
      const started = Date.now();
      const res = await getPortfolioIntelligence(perfUser.id, "90d");
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(3000);
      expect(res.performance.equityCurve.length).toBeGreaterThan(0);
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: perfUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: perfUser.id } });
      await db.user.delete({ where: { id: perfUser.id } });
    }
  });
});
