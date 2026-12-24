import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches } from "../src/services/dealFinder.js";
import { getPortfolioIntelligence } from "../src/services/portfolioIntelligence.js";
import { createTransaction } from "../src/services/trading.js";

/**
 * 2.18.2/2.18.5 Portfolio Intelligence — DB/service/HTTP contract suite.
 * Reserved catalog ids 992000..992999 (2.18.5 fix: the previous 990xxx block
 * collided with trading-service.test.ts's 990001/990002 fixtures). Disjoint
 * from 980xxx, 982xxx, 984000..985500, 986000..986501, 987xxx, 988xxx,
 * 989xxx, 990001..990002 and 991xxx. All personal journal rows are scoped to
 * this file's own throwaway users, and all catalog cleanup is bounded to
 * [BASE, BASE + 1000) so parallel suites never interfere.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const DAY = 86_400;
const BASE = 992_000;
const ITEM_A = BASE + 1;
const ITEM_B = BASE + 2;
let userA = "";
let userB = "";
const NOW = () => Math.floor(Date.now() / 1000);
const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** (Re)seed this suite's catalog, snapshot and sale-observation fixtures. */
async function seedCatalogFixtures(): Promise<void> {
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
}

beforeAll(async () => {
  if (!dbUrl) return;
  [userA, userB] = (
    await Promise.all([
      db.user.create({ data: { displayName: `pi-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
      db.user.create({ data: { displayName: `pi-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    ])
  ).map((u) => u.id);
  await seedCatalogFixtures();
});

/** Bounded cleanup: only this suite's reserved catalog block. */
async function cleanupCatalogFixtures(): Promise<void> {
  await db.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
}

afterAll(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) {
    if (!id) continue;
    await db.tradingTransaction.deleteMany({ where: { userId: id } });
    await db.tradingPosition.deleteMany({ where: { userId: id } });
    await db.user.delete({ where: { id } }).catch(() => undefined);
  }
  await cleanupCatalogFixtures();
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

  it("uses a disjoint catalog ID block and bounded cleanup that never touches other suites", async () => {
    // 2.18.5 regression guard: trading-service.test.ts owns 990001/990002 and
    // trading-signals.test.ts owns 991xxx; this suite must stay out of both.
    expect(BASE).toBeGreaterThanOrEqual(992_000);
    expect(BASE + 1000).toBeLessThanOrEqual(993_000);
    const sentinelId = BASE + 1000; // just outside this suite's cleanup block
    await db.tornItemCatalog.upsert({
      where: { itemId: sentinelId },
      create: { itemId: sentinelId, name: "Outside Block Sentinel", type: "Plushie", marketPrice: 1n },
      update: { name: "Outside Block Sentinel", type: "Plushie", marketPrice: 1n },
    });
    try {
      // Seed a temp in-block row so bounded cleanup has something to delete.
      await db.tornItemCatalog.upsert({
        where: { itemId: BASE + 900 },
        create: { itemId: BASE + 900, name: "In Block Temp", type: "Plushie", marketPrice: 1n },
        update: {},
      });
      await cleanupCatalogFixtures();
      expect(await db.tornItemCatalog.findUnique({ where: { itemId: BASE + 900 } })).toBeNull();
      expect(await db.tornItemCatalog.findUnique({ where: { itemId: sentinelId } })).not.toBeNull();
    } finally {
      await db.tornItemCatalog.deleteMany({ where: { itemId: sentinelId } });
      // cleanupCatalogFixtures intentionally wipes the block (including this
      // suite's shared ITEM_A/ITEM_B rows); restore them so later tests and
      // test order never depend on this test running last.
      await seedCatalogFixtures();
    }
  });

  it("retains the NEWEST 2000 transactions on truncation, with deterministic tie ordering", async () => {
    const bigUser = await db.user.create({ data: { displayName: `pi-big-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    try {
      const now = NOW();
      const total = 2040;
      // 2030 old item deposits (asset conversions, zero cash effect) + 10 recent
      // $1000 cash deposits. Only the newest 10 cash deposits must contribute;
      // retaining the oldest 2000 rows instead would yield cashBalance = 0.
      await db.tradingTransaction.createMany({
        data: Array.from({ length: total }, (_, i) => ({
          userId: bigUser.id,
          type: "deposit",
          itemId: i < total - 10 ? ITEM_A : null,
          quantity: i < total - 10 ? 1 : 0,
          unitPrice: null,
          fee: 0n,
          totalValue: i < total - 10 ? null : 1000n,
          occurredAt: new Date((now - (total - i) * 60) * 1000),
          createdAt: new Date((now - (total - i) * 60) * 1000),
          source: "manual",
        })),
      });
      const res = await getPortfolioIntelligence(bigUser.id, "30d");
      expect(res.allocation.cashBalance).toBe(10_000);
      expect(res.allocation.cashComplete).toBe(true);
      expect(res.disclosures.join(" ")).toContain(`newest 2000 entries`);
      expect(res.disclosures.join(" ")).toContain("historical coverage is incomplete");

      // Identical occurredAt timestamps must replay in deterministic (createdAt, id) order.
      const sameTs = new Date((now - 120) * 1000);
      await db.tradingTransaction.createMany({
        data: [
          { userId: bigUser.id, type: "deposit", itemId: null, quantity: 0, unitPrice: null, fee: 0n, totalValue: 500n, occurredAt: sameTs, createdAt: sameTs, source: "manual" },
          { userId: bigUser.id, type: "withdrawal", itemId: null, quantity: 0, unitPrice: null, fee: 0n, totalValue: 200n, occurredAt: sameTs, createdAt: sameTs, source: "manual" },
        ],
      });
      // Freeze the service clock: `generatedAt` is second-resolution, so two
      // back-to-back calls crossing a second boundary would otherwise differ.
      const frozenNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(frozenNow);
      try {
        const a = await getPortfolioIntelligence(bigUser.id, "30d");
        const b = await getPortfolioIntelligence(bigUser.id, "30d");
        expect(a).toEqual(b);
        expect(a.allocation.cashBalance).toBe(10_300);
      } finally {
        nowSpy.mockRestore();
      }
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: bigUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: bigUser.id } });
      await db.user.delete({ where: { id: bigUser.id } });
    }
  });

  it("2.18.11: saleDays30d excludes future-dated sale observation rows", async () => {
    const futureUser = await db.user.create({ data: { displayName: `pi-future-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const now = NOW();
    const todayStart = Math.floor(now / DAY) * DAY;
    const futureDay = new Date((todayStart + 3 * DAY) * 1000);
    try {
      await createTransaction(futureUser.id, { type: "deposit", amount: 5000, occurredAt: now - 40 * DAY });
      await createTransaction(futureUser.id, { type: "buy", itemId: ITEM_A, quantity: 1, unitPrice: 700, occurredAt: now - 35 * DAY });
      await db.tornItemSaleObservation.create({
        data: {
          itemId: ITEM_A,
          observedDay: futureDay,
          observedAt: new Date((todayStart + 3 * DAY + 60) * 1000),
          salePrice: 700n,
          circulation: 5000n,
          source: "market_itemhistory_daily_average",
          quality: "observed",
        },
      });
      const res = await getPortfolioIntelligence(futureUser.id, "30d");
      const analyzed = [
        ...res.investmentAnalysis.bestPerformers,
        ...res.investmentAnalysis.worstPerformers,
        ...res.investmentAnalysis.underperformers,
        ...res.investmentAnalysis.longHeld,
      ];
      const item = analyzed.find((p) => p.itemId === ITEM_A);
      expect(item?.saleDays30d).toBe(12);
    } finally {
      await db.tornItemSaleObservation.deleteMany({ where: { itemId: ITEM_A, observedDay: futureDay } });
      await db.tradingTransaction.deleteMany({ where: { userId: futureUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: futureUser.id } });
      await db.user.delete({ where: { id: futureUser.id } }).catch(() => undefined);
    }
  });

  it("treats a cash transaction with null totalValue as incomplete, never $0", async () => {
    const nullUser = await db.user.create({ data: { displayName: `pi-null-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    try {
      const now = NOW();
      await db.tradingTransaction.createMany({
        data: [
          { userId: nullUser.id, type: "deposit", itemId: null, quantity: 0, unitPrice: null, fee: 0n, totalValue: 5000n, occurredAt: new Date((now - 5 * DAY) * 1000), source: "manual" },
          { userId: nullUser.id, type: "withdrawal", itemId: null, quantity: 0, unitPrice: null, fee: 0n, totalValue: null, occurredAt: new Date((now - 2 * DAY) * 1000), source: "manual" },
        ],
      });
      const res = await getPortfolioIntelligence(nullUser.id, "30d");
      expect(res.allocation.cashBalance).toBeNull();
      expect(res.allocation.cashComplete).toBe(false);
      expect(res.disclosures.join(" ")).toContain("never $0");
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: nullUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: nullUser.id } });
      await db.user.delete({ where: { id: nullUser.id } });
    }
  });

  it("2.18.6: reports averageHoldingDays null with disclosure when newest-2000 truncation drops a position's acquisition", async () => {
    const truncUser = await db.user.create({ data: { displayName: `pi-trunc-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    try {
      const now = NOW();
      await createTransaction(truncUser.id, { type: "deposit", amount: 5000, occurredAt: now - 120 * DAY });
      await createTransaction(truncUser.id, { type: "buy", itemId: ITEM_A, quantity: 2, unitPrice: 500, occurredAt: now - 100 * DAY });
      // 2,002 journal rows total: the newest 2,000 cash deposits survive while
      // the older deposit + ITEM_A acquisition are truncated out.
      const startSec = now - 2_000 * 60;
      await db.tradingTransaction.createMany({
        data: Array.from({ length: 2_000 }, (_, i) => ({
          userId: truncUser.id,
          type: "deposit",
          itemId: null,
          quantity: 0,
          unitPrice: null,
          fee: 0n,
          totalValue: 1n,
          occurredAt: new Date((startSec + i * 60) * 1000),
          createdAt: new Date((startSec + i * 60) * 1000),
          source: "manual",
        })),
      });
      const res = await getPortfolioIntelligence(truncUser.id, "30d");
      expect(res.performance.averageHoldingDays).toBeNull();
      expect(Number.isNaN(res.performance.averageHoldingDays as unknown as number)).toBe(false);
      expect(JSON.stringify(res.performance.averageHoldingDays)).toBe("null");
      expect(res.investmentAnalysis.bestPerformers.find((p) => p.itemId === ITEM_A)?.holdingDays ?? null).toBeNull();
      expect(res.disclosures.join(" ")).toContain("newest 2000 entries");
      expect(res.disclosures.join(" ")).toContain("Average holding period is unavailable");
      expect(res.disclosures.join(" ")).toContain("no partial-history average is reported");
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: truncUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: truncUser.id } });
      await db.user.delete({ where: { id: truncUser.id } }).catch(() => undefined);
    }
  });

  it("2.18.7: truncated journal keeps a later purchase retained but never treats it as the original acquisition", async () => {
    const truncUser = await db.user.create({ data: { displayName: `pi-later-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    try {
      const now = NOW();
      // Original acquisition (oldest) will be truncated out.
      await createTransaction(truncUser.id, { type: "deposit", amount: 5000, occurredAt: now - 200 * DAY });
      await createTransaction(truncUser.id, { type: "buy", itemId: ITEM_A, quantity: 3, unitPrice: 400, occurredAt: now - 190 * DAY });
      // 1,000 mid-history rows; one of these is the oldest row dropped with the two originals.
      await db.tradingTransaction.createMany({
        data: Array.from({ length: 1_000 }, (_, i) => {
          const ts = new Date((now - 100 * DAY + i * 60) * 1000);
          return {
            userId: truncUser.id,
            type: "deposit",
            itemId: null,
            quantity: 0,
            unitPrice: null,
            fee: 0n,
            totalValue: 1n,
            occurredAt: ts,
            createdAt: ts,
            source: "manual",
          };
        }),
      });
      // Later purchase remains inside the newest-2,000 window.
      await createTransaction(truncUser.id, { type: "buy", itemId: ITEM_A, quantity: 2, unitPrice: 500, occurredAt: now - 50 * DAY });
      // 1,000 newest rows, all cash deposits after the later purchase.
      await db.tradingTransaction.createMany({
        data: Array.from({ length: 1_000 }, (_, i) => {
          const ts = new Date((now - 10 * DAY + i * 60) * 1000);
          return {
            userId: truncUser.id,
            type: "deposit",
            itemId: null,
            quantity: 0,
            unitPrice: null,
            fee: 0n,
            totalValue: 1n,
            occurredAt: ts,
            createdAt: ts,
            source: "manual",
          };
        }),
      });
      const res = await getPortfolioIntelligence(truncUser.id, "30d");
      expect(res.truncation?.transactions).toMatchObject({ limit: 2_000, returned: 2_000, truncated: true });
      // Retained later buy (-$1,000) affects cash: 1,999 retained $1 deposits - $1,000.
      expect(res.allocation.cashBalance).toBe(999);
      expect(res.performance.averageHoldingDays).toBeNull();
      expect(Number.isNaN(res.performance.averageHoldingDays as unknown as number)).toBe(false);
      expect(res.investmentAnalysis.bestPerformers.find((p) => p.itemId === ITEM_A)?.holdingDays ?? null).toBeNull();
      expect(res.disclosures.join(" ")).toContain("retained later purchase is never treated as the original acquisition");
      expect(res.disclosures.join(" ")).toContain("newest 2000 entries");
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: truncUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: truncUser.id } });
      await db.user.delete({ where: { id: truncUser.id } }).catch(() => undefined);
    }
  });

  it("2.18.7: fair per-item price snapshot selection bounds >40,000 rows, excludes future rows and discloses partial history", async () => {
    const bigUser = await db.user.create({ data: { displayName: `pi-snap-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const LARGE_BASE = 995_000;
    const ITEM_COUNT = 1_400;
    const NORMAL_COUNT = ITEM_COUNT - 1;
    const SPECIAL_ID = LARGE_BASE + ITEM_COUNT - 1;
    const DAY_MS = 86_400_000;
    const nowMs = Date.now();
    try {
      const nowSec = Math.floor(nowMs / 1000);
      const todayStartMs = Math.floor(nowMs / DAY_MS) * DAY_MS;
      await db.tradingPosition.createMany({
        data: Array.from({ length: ITEM_COUNT }, (_, i) => ({
          userId: bigUser.id,
          itemId: LARGE_BASE + i,
          quantity: 1,
          totalCostBasis: 100n,
          costBasisKnown: true,
          realizedPnl: 0n,
          realizedPnlComplete: true,
          quantitySource: "manual",
        })),
      });
      await db.tradingTransaction.createMany({
        data: Array.from({ length: ITEM_COUNT }, (_, i) => {
          const occurredAt = new Date((nowSec - 40 * 86_400) * 1000);
          return {
            userId: bigUser.id,
            type: "buy",
            itemId: LARGE_BASE + i,
            quantity: 1,
            unitPrice: 100n,
            fee: 0n,
            totalValue: 100n,
            occurredAt,
            createdAt: occurredAt,
            source: "manual",
          };
        }),
      });
      const snapshots: Array<{
        itemId: number;
        price: bigint;
        observedAt: Date;
        observedDay: Date;
        source: string;
        quality: string;
      }> = [];
      for (let i = 0; i < NORMAL_COUNT; i += 1) {
        const itemId = LARGE_BASE + i;
        for (let d = 0; d < 30; d += 1) {
          const dayStart = todayStartMs - d * DAY_MS;
          snapshots.push({
            itemId,
            price: 100n,
            observedAt: new Date(dayStart + 60_000),
            observedDay: new Date(dayStart),
            source: "torn_items_market_price",
            quality: "observed",
          });
        }
      }
      // Special highest-id item: 1 current observation plus 1 future-dated row.
      snapshots.push(
        {
          itemId: SPECIAL_ID,
          price: 100n,
          observedAt: new Date(todayStartMs + 60_000),
          observedDay: new Date(todayStartMs),
          source: "torn_items_market_price",
          quality: "observed",
        },
        {
          itemId: SPECIAL_ID,
          price: 999_999n,
          observedAt: new Date(todayStartMs + 3 * DAY_MS + 60_000),
          observedDay: new Date(todayStartMs + 3 * DAY_MS),
          source: "torn_items_market_price",
          quality: "observed",
        }
      );
      for (let i = 0; i < snapshots.length; i += 2_000) {
        await db.tornItemPriceSnapshot.createMany({ data: snapshots.slice(i, i + 2_000) });
      }
      const res = await getPortfolioIntelligence(bigUser.id, "30d");
      const expectedPerItem = Math.floor(40_000 / ITEM_COUNT); // 28
      expect(res.truncation?.priceSnapshots).toEqual({
        limit: 40_000,
        perItemLimit: expectedPerItem,
        maxPerItemLimit: expectedPerItem + 1,
        returned: 40_000,
        truncated: true,
        order: "per item newest first (observedAt desc, id desc)",
        asOfSec: expect.any(Number),
      });
      expect(res.truncation!.priceSnapshots.asOfSec).toBeGreaterThanOrEqual(nowSec);
      expect(res.disclosures.join(" ")).toContain("Market price snapshot history was truncated");
      expect(res.disclosures.join(" ")).toContain("must not be treated as complete history");
      // Fairness: 2.18.8 water-fills unused special-item capacity into 827
      // normal items (29 rows each; the rest keep 28), so the total budget is
      // fully used and the current checkpoint is fully covered.
      const latest = res.performance.equityCurve.at(-1)!;
      expect(latest.coveragePct).toBe(100);
      expect(latest.marketValue).not.toBeNull();
      // Oldest checkpoint lost older observations -> partial, explicitly null
      // equity rather than presented as complete.
      const earliest = res.performance.equityCurve[0]!;
      expect(earliest.coveragePct).toBeLessThan(100);
      expect(earliest.totalEquity).toBeNull();
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: bigUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: bigUser.id } });
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: LARGE_BASE, lt: LARGE_BASE + ITEM_COUNT } } }).catch(() => undefined);
      await db.user.delete({ where: { id: bigUser.id } }).catch(() => undefined);
    }
  }, 120_000);

  it("2.18.9: prices closed and partially sold positions in historical replay while excluding ghost/short snapshots from the budget", async () => {
    const replayUser = await db.user.create({ data: { displayName: `pi-replay-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const FULLY_SOLD = 996_001;
    const PARTIAL = 996_002;
    const OPEN = 996_003;
    const SHORT = 996_004;
    const GHOST_BASE = 996_100;
    const GHOST_COUNT = 230;
    const DAY_MS = 86_400_000;
    const now = NOW();
    const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    try {
      await createTransaction(replayUser.id, { type: "deposit", amount: 10_000, occurredAt: now - 100 * DAY });
      await createTransaction(replayUser.id, { type: "buy", itemId: FULLY_SOLD, quantity: 10, unitPrice: 100, occurredAt: now - 60 * DAY });
      await createTransaction(replayUser.id, { type: "sell", itemId: FULLY_SOLD, quantity: 10, unitPrice: 150, occurredAt: now - 10 * DAY });
      await createTransaction(replayUser.id, { type: "buy", itemId: PARTIAL, quantity: 10, unitPrice: 100, occurredAt: now - 60 * DAY });
      await createTransaction(replayUser.id, { type: "sell", itemId: PARTIAL, quantity: 4, unitPrice: 130, occurredAt: now - 10 * DAY });
      await createTransaction(replayUser.id, { type: "buy", itemId: OPEN, quantity: 1, unitPrice: 100, occurredAt: now - 60 * DAY });
      await db.tradingPosition.create({
        data: { userId: replayUser.id, itemId: SHORT, quantity: -5, totalCostBasis: 0n, costBasisKnown: true, realizedPnl: 0n, realizedPnlComplete: true, quantitySource: "manual" },
      });
      await db.tradingPosition.createMany({
        data: Array.from({ length: GHOST_COUNT }, (_, i) => ({
          userId: replayUser.id,
          itemId: GHOST_BASE + i,
          quantity: 0,
          totalCostBasis: 0n,
          costBasisKnown: true,
          realizedPnl: 0n,
          realizedPnlComplete: true,
          quantitySource: "manual",
        })),
      });

      const snapshots: Array<{
        itemId: number; price: bigint; observedAt: Date; observedDay: Date; source: string; quality: string;
      }> = [];
      const addSeries = (itemId: number, price: bigint) => {
        for (let d = 0; d < 181; d += 1) {
          const dayStart = todayStartMs - d * DAY_MS;
          const observedAt = new Date(d === 0 ? dayStart : dayStart + 60_000);
          snapshots.push({ itemId, price, observedAt, observedDay: utcDay(observedAt), source: "torn_items_market_price", quality: "observed" });
        }
      };
      addSeries(FULLY_SOLD, 150n);
      addSeries(PARTIAL, 130n);
      addSeries(OPEN, 100n);
      addSeries(SHORT, 999n);
      for (let i = 0; i < GHOST_COUNT; i += 1) addSeries(GHOST_BASE + i, 555n);
      for (let i = 0; i < snapshots.length; i += 5_000) {
        await db.tornItemPriceSnapshot.createMany({ data: snapshots.slice(i, i + 5_000) });
      }

      const res = await getPortfolioIntelligence(replayUser.id, "180d");
      // Only the three transaction-backed positions are relevant; 230 ghost
      // series above the global cap plus one short series must not dilute.
      expect(res.truncation?.priceSnapshots).toMatchObject({
        limit: 40_000,
        perItemLimit: 181,
        maxPerItemLimit: 181,
        returned: 543,
        truncated: false,
      });
      expect(res.disclosures.join(" ")).not.toContain("Market price snapshot history was truncated");
      expect(res.performance.realizedPnl).toBe(620);
      expect(res.performance.realizedPnlComplete).toBe(true);

      const saleDay = utcDay(new Date((now - 10 * DAY) * 1000)).toISOString().slice(0, 10);
      const buyDay = utcDay(new Date((now - 60 * DAY) * 1000)).toISOString().slice(0, 10);
      const preSale = res.performance.equityCurve.filter((p) => p.day >= buyDay && p.day < saleDay);
      const postSale = res.performance.equityCurve.filter((p) => p.day >= saleDay);
      expect(preSale.length).toBeGreaterThan(0);
      expect(postSale.length).toBeGreaterThan(0);
      for (const point of preSale) {
        expect(point.coveragePct).toBe(100);
        expect(point.marketValue).toBe(2900); // 10×150 + 10×130 + 1×100
        expect(point.totalEquity).toBe(10_800);
      }
      for (const point of postSale) {
        expect(point.coveragePct).toBe(100);
        expect(point.marketValue).toBe(880); // 6×130 + 1×100; sold item history retained
        expect(point.totalEquity).toBe(10_800);
      }
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: replayUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: replayUser.id } });
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: 996_000, lt: 996_400 } } }).catch(() => undefined);
      await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: 996_000, lt: 996_400 } } }).catch(() => undefined);
      await db.user.delete({ where: { id: replayUser.id } }).catch(() => undefined);
    }
  }, 120_000);

  it("2.18.9: a fully sold only position keeps pre-sale historical pricing with no current open positions", async () => {
    const soldUser = await db.user.create({ data: { displayName: `pi-sold-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const SOLD = 996_501;
    const GHOST = 996_502;
    const DAY_MS = 86_400_000;
    const now = NOW();
    const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    try {
      await createTransaction(soldUser.id, { type: "deposit", amount: 10_000, occurredAt: now - 100 * DAY });
      await createTransaction(soldUser.id, { type: "buy", itemId: SOLD, quantity: 10, unitPrice: 100, occurredAt: now - 60 * DAY });
      await createTransaction(soldUser.id, { type: "sell", itemId: SOLD, quantity: 10, unitPrice: 150, occurredAt: now - 10 * DAY });
      await db.tradingPosition.create({
        data: { userId: soldUser.id, itemId: GHOST, quantity: 0, totalCostBasis: 0n, costBasisKnown: true, realizedPnl: 0n, realizedPnlComplete: true, quantitySource: "manual" },
      });
      const snapshots: Array<{
        itemId: number; price: bigint; observedAt: Date; observedDay: Date; source: string; quality: string;
      }> = [];
      for (let d = 0; d < 85; d += 1) {
        const dayStart = todayStartMs - d * DAY_MS;
        const observedAt = new Date(d === 0 ? dayStart : dayStart + 60_000);
        for (const itemId of [SOLD, GHOST]) {
          snapshots.push({ itemId, price: itemId === SOLD ? 150n : 999n, observedAt, observedDay: utcDay(observedAt), source: "torn_items_market_price", quality: "observed" });
        }
      }
      await db.tornItemPriceSnapshot.createMany({ data: snapshots });

      const res = await getPortfolioIntelligence(soldUser.id, "90d");
      expect(res.truncation?.priceSnapshots).toMatchObject({
        limit: 40_000,
        perItemLimit: 85,
        maxPerItemLimit: 85,
        returned: 85,
        truncated: false,
      });
      const saleDay = utcDay(new Date((now - 10 * DAY) * 1000)).toISOString().slice(0, 10);
      const buyDay = utcDay(new Date((now - 60 * DAY) * 1000)).toISOString().slice(0, 10);
      const preSale = res.performance.equityCurve.filter((p) => p.day >= buyDay && p.day < saleDay);
      const postSale = res.performance.equityCurve.filter((p) => p.day >= saleDay);
      expect(preSale.length).toBeGreaterThan(0);
      expect(postSale.length).toBeGreaterThan(0);
      for (const point of preSale) {
        expect(point.coveragePct).toBe(100);
        expect(point.marketValue).toBe(1500);
        expect(point.totalEquity).toBe(10_500);
      }
      for (const point of postSale) {
        expect(point.coveragePct).toBe(100);
        expect(point.cashBalance).toBe(10_500);
      }
      expect(res.performance.realizedPnl).toBe(500);
      expect(res.performance.realizedPnlComplete).toBe(true);
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: soldUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: soldUser.id } });
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { in: [SOLD, GHOST] } } }).catch(() => undefined);
      await db.tornItemCatalog.deleteMany({ where: { itemId: { in: [SOLD, GHOST] } } }).catch(() => undefined);
      await db.user.delete({ where: { id: soldUser.id } }).catch(() => undefined);
    }
  }, 120_000);

  it("2.18.8: closed ghost positions never dilute the snapshot budget or coverage of an open position", async () => {
    const ghostUser = await db.user.create({ data: { displayName: `pi-ghost-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const OPEN_ID = 997_001;
    const GHOST_BASE = 997_100;
    const GHOST_COUNT = 300;
    const DAY_MS = 86_400_000;
    const now = NOW();
    const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    try {
      await db.tornItemCatalog.upsert({
        where: { itemId: OPEN_ID },
        create: { itemId: OPEN_ID, name: "PI-Ghost-Open", type: "Plushie", marketPrice: 100n, circulation: 1000n },
        update: { name: "PI-Ghost-Open", type: "Plushie", marketPrice: 100n, circulation: 1000n },
      });
      await createTransaction(ghostUser.id, { type: "deposit", amount: 10_000, occurredAt: now - 200 * DAY });
      await createTransaction(ghostUser.id, { type: "buy", itemId: OPEN_ID, quantity: 1, unitPrice: 100, occurredAt: now - 190 * DAY });
      const snapshots = Array.from({ length: 181 }, (_, d) => {
        const dayStart = todayStartMs - d * DAY_MS;
        const observedAt = new Date(d === 0 ? dayStart : dayStart + 60_000);
        return {
          itemId: OPEN_ID,
          price: 100n,
          observedAt,
          observedDay: utcDay(observedAt),
          source: "torn_items_market_price",
          quality: "observed",
        };
      });
      await db.tornItemPriceSnapshot.createMany({ data: snapshots });

      const before = await getPortfolioIntelligence(ghostUser.id, "180d");
      expect(before.truncation?.priceSnapshots).toMatchObject({
        limit: 40_000,
        perItemLimit: 181,
        maxPerItemLimit: 181,
        returned: 181,
        truncated: false,
      });
      expect(before.disclosures.join(" ")).not.toContain("Market price snapshot history was truncated");
      const beforeCurve = before.performance.equityCurve.map((p) => ({
        day: p.day,
        coveragePct: p.coveragePct,
        marketValue: p.marketValue,
        totalEquity: p.totalEquity,
      }));
      expect(beforeCurve.at(-1)!.coveragePct).toBe(100);
      expect(beforeCurve[0]!.coveragePct).toBe(100);

      await db.tradingPosition.createMany({
        data: Array.from({ length: GHOST_COUNT }, (_, i) => ({
          userId: ghostUser.id,
          itemId: GHOST_BASE + i,
          quantity: 0,
          totalCostBasis: 0n,
          costBasisKnown: true,
          realizedPnl: 10n,
          realizedPnlComplete: true,
          quantitySource: "manual",
        })),
      });

      const after = await getPortfolioIntelligence(ghostUser.id, "180d");
      expect(after.truncation?.priceSnapshots).toMatchObject({
        limit: 40_000,
        perItemLimit: 181,
        maxPerItemLimit: 181,
        returned: 181,
        truncated: false,
      });
      expect(after.disclosures.join(" ")).not.toContain("Market price snapshot history was truncated");
      const afterCurve = after.performance.equityCurve.map((p) => ({
        day: p.day,
        coveragePct: p.coveragePct,
        marketValue: p.marketValue,
        totalEquity: p.totalEquity,
      }));
      expect(afterCurve).toEqual(beforeCurve);
      // Closed rows remain in the full position list for realized P&L.
      expect(after.performance.realizedPnl).toBe(GHOST_COUNT * 10);
      expect(after.performance.realizedPnlComplete).toBe(true);
    } finally {
      await db.tradingPosition.deleteMany({ where: { userId: ghostUser.id } });
      await db.tradingTransaction.deleteMany({ where: { userId: ghostUser.id } });
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: OPEN_ID, lt: GHOST_BASE + GHOST_COUNT } } }).catch(() => undefined);
      await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: OPEN_ID, lt: GHOST_BASE + GHOST_COUNT } } }).catch(() => undefined);
      await db.user.delete({ where: { id: ghostUser.id } }).catch(() => undefined);
    }
  }, 60_000);

  it("2.18.8: uneven item histories below the global snapshot cap retain every observation", async () => {
    const unevenUser = await db.user.create({ data: { displayName: `pi-uneven-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const FIRST_ID = 997_401;
    const SECOND_ID = 997_402;
    const DAY_MS = 86_400_000;
    const now = NOW();
    const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    try {
      await createTransaction(unevenUser.id, { type: "deposit", amount: 10_000, occurredAt: now - 200 * DAY });
      await createTransaction(unevenUser.id, { type: "buy", itemId: FIRST_ID, quantity: 1, unitPrice: 100, occurredAt: now - 190 * DAY });
      await createTransaction(unevenUser.id, { type: "buy", itemId: SECOND_ID, quantity: 1, unitPrice: 100, occurredAt: now - 190 * DAY });
      await db.tornItemPriceSnapshot.createMany({
        data: [
          ...Array.from({ length: 181 }, (_, d) => {
            const dayStart = todayStartMs - d * DAY_MS;
            const observedAt = new Date(d === 0 ? dayStart : dayStart + 60_000);
            return { itemId: FIRST_ID, price: 100n, observedAt, observedDay: utcDay(observedAt), source: "torn_items_market_price", quality: "observed" };
          }),
          {
            itemId: SECOND_ID,
            price: 100n,
            observedAt: new Date(todayStartMs),
            observedDay: utcDay(new Date(todayStartMs)),
            source: "torn_items_market_price",
            quality: "observed",
          },
        ],
      });
      const res = await getPortfolioIntelligence(unevenUser.id, "180d");
      expect(res.truncation?.priceSnapshots).toMatchObject({
        limit: 40_000,
        perItemLimit: 181,
        maxPerItemLimit: 181,
        returned: 182,
        truncated: false,
      });
      expect(res.disclosures.join(" ")).not.toContain("Market price snapshot history was truncated");
      expect(res.performance.equityCurve.at(-1)!.coveragePct).toBe(100);
    } finally {
      await db.tradingPosition.deleteMany({ where: { userId: unevenUser.id } });
      await db.tradingTransaction.deleteMany({ where: { userId: unevenUser.id } });
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: FIRST_ID, lte: SECOND_ID } } }).catch(() => undefined);
      await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: FIRST_ID, lte: SECOND_ID } } }).catch(() => undefined);
      await db.user.delete({ where: { id: unevenUser.id } }).catch(() => undefined);
    }
  }, 60_000);

  it("2.18.8: water-fills unused snapshot budget across unequal histories above the global cap", async () => {
    const waterUser = await db.user.create({ data: { displayName: `pi-water-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const START_ID = 997_600;
    const HEAVY_ITEMS = 221;
    const LIGHT_ITEMS = 10;
    const ITEM_COUNT = HEAVY_ITEMS + LIGHT_ITEMS;
    const HEAVY_DAYS = 181;
    const LIGHT_DAYS = 10;
    const DAY_MS = 86_400_000;
    const now = NOW();
    const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    try {
      await db.tradingPosition.createMany({
        data: Array.from({ length: ITEM_COUNT }, (_, i) => ({
          userId: waterUser.id,
          itemId: START_ID + i,
          quantity: 1,
          totalCostBasis: 100n,
          costBasisKnown: true,
          realizedPnl: 0n,
          realizedPnlComplete: true,
          quantitySource: "manual",
        })),
      });
      const occurredAt = new Date((now - 190 * DAY) * 1000);
      await db.tradingTransaction.createMany({
        data: Array.from({ length: ITEM_COUNT }, (_, i) => ({
          userId: waterUser.id,
          type: "buy",
          itemId: START_ID + i,
          quantity: 1,
          unitPrice: 100n,
          fee: 0n,
          totalValue: 100n,
          occurredAt,
          createdAt: occurredAt,
          source: "manual",
        })),
      });
      const snapshots: Array<{
        itemId: number;
        price: bigint;
        observedAt: Date;
        observedDay: Date;
        source: string;
        quality: string;
      }> = [];
      for (let i = 0; i < HEAVY_ITEMS; i += 1) {
        const itemId = START_ID + i;
        for (let d = 0; d < HEAVY_DAYS; d += 1) {
          const dayStart = todayStartMs - d * DAY_MS;
          const observedAt = new Date(d === 0 ? dayStart : dayStart + 60_000);
          snapshots.push({
            itemId,
            price: 100n,
            observedAt,
            observedDay: utcDay(observedAt),
            source: "torn_items_market_price",
            quality: "observed",
          });
        }
      }
      for (let i = HEAVY_ITEMS; i < ITEM_COUNT; i += 1) {
        const itemId = START_ID + i;
        for (let d = 0; d < LIGHT_DAYS; d += 1) {
          const dayStart = todayStartMs - d * DAY_MS;
          const observedAt = new Date(d === 0 ? dayStart : dayStart + 60_000);
          snapshots.push({
            itemId,
            price: 100n,
            observedAt,
            observedDay: utcDay(observedAt),
            source: "torn_items_market_price",
            quality: "observed",
          });
        }
      }
      for (let i = 0; i < snapshots.length; i += 2_000) {
        await db.tornItemPriceSnapshot.createMany({ data: snapshots.slice(i, i + 2_000) });
      }

      const res = await getPortfolioIntelligence(waterUser.id, "180d");
      // 221 items with 181 observations + 10 items with 10 = 40,101 rows.
      // Water-filling keeps all 10 light rows, gives 180 to every heavy item
      // (39,880 used) and redistributes the remaining 120 rows to the lowest
      // 120 heavy item IDs -> 120×181 + 101×180 + 10×10 = 40,000 rows.
      expect(res.truncation?.priceSnapshots).toMatchObject({
        limit: 40_000,
        perItemLimit: 180,
        maxPerItemLimit: 181,
        returned: 40_000,
        truncated: true,
      });
      expect(res.truncation!.priceSnapshots.returned).toBeLessThanOrEqual(40_000);
      expect(res.disclosures.join(" ")).toContain("Market price snapshot history was truncated");
      expect(res.performance.equityCurve.at(-1)!.coveragePct).toBe(100);
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: waterUser.id } });
      await db.tradingPosition.deleteMany({ where: { userId: waterUser.id } });
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: START_ID, lt: START_ID + ITEM_COUNT } } }).catch(() => undefined);
      await db.user.delete({ where: { id: waterUser.id } }).catch(() => undefined);
    }
  }, 120_000);

  it("2.18.8: discloses listPortfolio position truncation in portfolio intelligence", async () => {
    const truncUser = await db.user.create({ data: { displayName: `pi-ptrunc-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    const POS_BASE = 998_000;
    const POS_COUNT = 2_001;
    try {
      await db.tradingPosition.createMany({
        data: Array.from({ length: POS_COUNT }, (_, i) => ({
          userId: truncUser.id,
          itemId: POS_BASE + i,
          quantity: 0,
          totalCostBasis: 0n,
          costBasisKnown: true,
          realizedPnl: 0n,
          realizedPnlComplete: true,
          quantitySource: "manual",
        })),
      });
      const res = await getPortfolioIntelligence(truncUser.id, "30d");
      expect(res.disclosures.join(" ")).toContain("Portfolio position list was truncated to the newest-updated 2,000 rows");
      expect(res.disclosures.join(" ")).toContain("results are incomplete");
    } finally {
      await db.tradingPosition.deleteMany({ where: { userId: truncUser.id } });
      await db.user.delete({ where: { id: truncUser.id } }).catch(() => undefined);
    }
  }, 60_000);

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
