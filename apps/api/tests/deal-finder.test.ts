import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient, Prisma } from "@tornscope/database";
import {
  createSavedDeal,
  deleteSavedDeal,
  clearDealFinderCaches,
  getItemAnalysis,
  getMarketOverview,
  getOpportunities,
  listSavedDeals,
  updateSavedDeal,
} from "../src/services/dealFinder.js";
import { createPriceTarget, createTransaction, createWatchlistItem, deletePriceTarget, deleteWatchlistItem } from "../src/services/trading.js";

/**
 * Deal Finder service suite (2.14.2). Real PostgreSQL when TEST_DATABASE_URL
 * is set. Reserved catalog id ranges (980xxx correctness, 984000+ perf,
 * 989xxx P1-1 buckets) — disjoint from the companion suite's 982xxx range:
 * all files share one test DB and run in parallel, so cleanup here must
 * only ever delete this file's own ranges (post-merge CI race, 2026-12-14).
 * Everything cleaned up afterwards. Gates are the point of this suite:
 * thin/stale/unpriced items must NEVER surface as opportunities.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const DAY_MS = 86_400_000;
const STRONG = 980_001;
const THIN = 980_002;
const STALE = 980_003;
const UNPRICED = 980_004;
const PERF_BASE = 984_000;
const PERF_COUNT = 1500;
let userA = "";
let userB = "";

const upsertCatalog = (itemId: number, name: string, marketPrice: bigint | null) =>
  db.tornItemCatalog.upsert({
    where: { itemId },
    create: { itemId, name, type: "Plushie", marketPrice },
    update: { name, type: "Plushie", marketPrice },
  });

async function seedSnapshots(itemId: number, series: readonly (readonly [daysAgo: number, price: bigint])[]): Promise<void> {
  const now = Date.now();
  await db.tornItemPriceSnapshot.createMany({
    data: series.map(([daysAgo, price]) => {
      const observedAt = new Date(now - daysAgo * DAY_MS);
      return {
        itemId,
        price,
        observedAt,
        observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
        source: "torn_items_market_price",
        quality: "observed",
      };
    }),
  });
}

const clearItem = async (itemId: number) => {
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId } });
};

/** Seed snapshots at explicit instants (30d-boundary / UTC-midnight cases). */
async function seedSnapshotsAt(itemId: number, instants: readonly Date[]): Promise<void> {
  await db.tornItemPriceSnapshot.createMany({
    data: instants.map((observedAt) => ({
      itemId,
      price: 1000n,
      observedAt,
      observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
      source: "torn_items_market_price",
      quality: "observed",
    })),
  });
}

const upsertCatalogTx = (tx: Prisma.TransactionClient, itemId: number, name: string, marketPrice: bigint | null) =>
  tx.tornItemCatalog.upsert({
    where: { itemId },
    create: { itemId, name, type: "Plushie", marketPrice },
    update: { name, type: "Plushie", marketPrice },
  });

async function seedSeriesTx(
  tx: Prisma.TransactionClient,
  itemId: number,
  nowMs: number,
  series: readonly (readonly [daysAgo: number, price: bigint])[],
): Promise<void> {
  await tx.tornItemPriceSnapshot.createMany({
    data: series.map(([daysAgo, price]) => {
      const observedAt = new Date(nowMs - daysAgo * DAY_MS);
      return {
        itemId,
        price,
        observedAt,
        observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
        source: "torn_items_market_price",
        quality: "observed",
      };
    }),
  });
}

async function seedInstantsTx(tx: Prisma.TransactionClient, itemId: number, instants: readonly Date[]): Promise<void> {
  await tx.tornItemPriceSnapshot.createMany({
    data: instants.map((observedAt) => ({
      itemId,
      price: 1000n,
      observedAt,
      observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
      source: "torn_items_market_price",
      quality: "observed",
    })),
  });
}

/**
 * 2.18.6: isolated coverage-bucket probe. Parallel suites seed/cleanup the
 * shared global tables; a repeatable-read transaction plus frozen whole-second
 * clock makes before/after deltas depend only on this transaction's seed, and
 * rolls the fixture back automatically (no cleanup/retry races).
 */
const bucketDeltaTx = async (
  seed: (tx: Prisma.TransactionClient, nowMs: number) => Promise<void>,
  nowMs = Math.floor(Date.now() / 1_000) * 1_000,
) => {
  clearDealFinderCaches();
  return db.$transaction(
    async (tx) => {
      const before = await getMarketOverview(userA, { db: tx, nowMs });
      await seed(tx, nowMs);
      const after = await getMarketOverview(userA, { db: tx, nowMs });
      return {
        d7: after.coverage.itemsWith7DistinctDays - before.coverage.itemsWith7DistinctDays,
        d14: after.coverage.itemsWith14DistinctDays - before.coverage.itemsWith14DistinctDays,
        before,
        after,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 30_000 },
  );
};

const cleanupItem = async (itemId: number) => {
  await clearItem(itemId);
  await db.tornItemCatalog.deleteMany({ where: { itemId } });
};

beforeAll(async () => {
  if (!dbUrl) return;
  const [a, b] = await Promise.all([
    db.user.create({ data: { displayName: `deal-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    db.user.create({ data: { displayName: `deal-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
  ]);
  userA = a.id;
  userB = b.id;
  await upsertCatalog(STRONG, "DFDeal Strong", 800n);
  await upsertCatalog(THIN, "DFDeal Thin", 500n);
  await upsertCatalog(STALE, "DFDeal Stale", 500n);
  await upsertCatalog(UNPRICED, "DFDeal Unpriced", 0n);
  await clearItem(STRONG);
  await seedSnapshots(
    STRONG,
    [
      [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
      [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
    ]
  );
  await seedSnapshots(THIN, [[2, 600n], [1, 550n], [0, 500n]]);
  await seedSnapshots(
    STALE,
    [[14, 1000n], [12, 1000n], [10, 1000n], [8, 1000n], [7, 1000n], [6, 1000n], [5, 1000n], [4, 1000n]]
  );
  await seedSnapshots(UNPRICED, [[1, 100n], [0, 100n]]);
  // Second gated item (deep dip) for sort/cursor/filter coverage.
  await upsertCatalog(980_005, "DFDeal Dipper", 500n);
  await clearItem(980_005);
  await seedSnapshots(980_005, [
    [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
    [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
  ]);
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const u of [userA, userB]) if (u) await db.user.delete({ where: { id: u } }).catch(() => undefined);
  // Own ranges only: correctness 980xxx, perf PERF_BASE…, P1-1 buckets 989xxx.
  // (The previous blanket 980000–983000 also deleted the companion suite's
  // 982xxx fixtures when files ran in parallel — post-merge CI failure.)
  await db.tornItemPriceSnapshot.deleteMany({ where: { OR: [{ itemId: { gte: 980_000, lt: 981_000 } }, { itemId: { gte: PERF_BASE, lt: PERF_BASE + PERF_COUNT } }, { itemId: { gte: 986_000, lt: 987_000 } }, { itemId: { gte: 989_000, lt: 990_000 } }] } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { OR: [{ itemId: { gte: 980_000, lt: 981_000 } }, { itemId: { gte: PERF_BASE, lt: PERF_BASE + PERF_COUNT } }, { itemId: { gte: 986_000, lt: 987_000 } }, { itemId: { gte: 989_000, lt: 990_000 } }] } }).catch(() => undefined);
  await db.$disconnect();
});

suite("deal finder service", () => {
  // AUD-10: drop the 60s scan cache before every case so seeds made inside a
  // case are always visible to its first read (bucketDelta clears mid-case).
  beforeEach(() => clearDealFinderCaches());

  it("opportunities: gates admit only the strong item; flags reflect watchlist/portfolio/targets", async () => {
    const w = await createWatchlistItem(userA, { itemId: STRONG });
    const tx = await createTransaction(userA, { type: "buy", itemId: STRONG, quantity: 2, unitPrice: 900 });
    const target = await createPriceTarget(userA, { itemId: STRONG, direction: "below", thresholdPrice: 900 });
    try {
      const { items, nextCursor } = await getOpportunities(userA, { limit: 50, q: "DFDeal" });
      const ids = items.map((i) => i.itemId);
      expect(ids).toContain(STRONG);
      expect(ids).not.toContain(THIN);
      expect(ids).not.toContain(STALE);
      expect(ids).not.toContain(UNPRICED);
      expect(nextCursor).toBeNull();

      const strong = items.find((i) => i.itemId === STRONG)!;
      expect(strong.currentPrice).toBe(800);
      expect(strong.referencePrice).toBe(1000);
      expect(strong.deviationPct).toBe(-20);
      expect(strong.theoreticalNetPerUnit).toBe(150); // sell 1000 − 5% fee 50 − buy 800
      expect(strong.gatesPassed).toBe(true);
      expect(strong.scoreCap).toBe(100); // AUD-46: 16 distinct days ≥50% coverage → uncapped
      expect(strong.opportunityScore).not.toBeNull();
      expect(strong.scoreFactors.reduce((s, f) => s + f.points, 0)).toBe(strong.opportunityScore);
      expect(strong.scoreFactors).toHaveLength(6);
      expect(strong.dataConfidence).toBe("complete");
      expect(strong.onWatchlist).toBe(true);
      expect(strong.inPortfolio).toBe(true);
      expect(strong.targetMatches).toBe(true);

      const other = await getOpportunities(userB, { limit: 50, q: "DFDeal" });
      const otherStrong = other.items.find((i) => i.itemId === STRONG)!;
      expect(otherStrong.onWatchlist).toBe(false);
      expect(otherStrong.inPortfolio).toBe(false);
      expect(otherStrong.targetMatches).toBe(false);
    } finally {
      await deletePriceTarget(userA, target.id);
      await deleteWatchlistItem(userA, w.id);
      await db.tradingTransaction.delete({ where: { id: tx.transaction.id } });
    }
  });

  it("opportunities filters: watchlistOnly, portfolioOnly, minScore, maxBuyPrice, minMarginPct, cursor", async () => {
    const none = await getOpportunities(userA, { limit: 50, watchlistOnly: true, q: "DFDeal" });
    expect(none.items.map((i) => i.itemId)).not.toContain(STRONG);

    const w = await createWatchlistItem(userA, { itemId: STRONG });
    try {
      const watched = await getOpportunities(userA, { limit: 50, watchlistOnly: true, q: "DFDeal" });
      expect(watched.items.map((i) => i.itemId)).toContain(STRONG);

      const cheapOnly = await getOpportunities(userA, { limit: 50, maxBuyPrice: 700, q: "DFDeal" });
      expect(cheapOnly.items.map((i) => i.itemId)).not.toContain(STRONG);

      const richOnly = await getOpportunities(userA, { limit: 50, minScore: 100, q: "DFDeal" });
      expect(richOnly.items.map((i) => i.itemId)).not.toContain(STRONG);

      const marginOnly = await getOpportunities(userA, { limit: 50, minMarginPct: 20, q: "DFDeal" });
      expect(marginOnly.items.map((i) => i.itemId)).not.toContain(STRONG); // theoretical ≈18.75%

      const page1 = await getOpportunities(userA, { limit: 1, q: "DFDeal" });
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull(); // STRONG + DIPPER both pass gates
      const page2 = await getOpportunities(userA, { limit: 50, cursor: page1.nextCursor!, q: "DFDeal" });
      const page2ids = new Set(page2.items.map((i) => i.itemId));
      expect(page2ids.has(page1.items[0]!.itemId)).toBe(false);
      expect(page2ids.has(STRONG) || page2ids.has(980_005)).toBe(true);

      const completeOnly = await getOpportunities(userA, { limit: 50, minConfidence: "complete", q: "DFDeal" });
      expect(completeOnly.items.map((i) => i.itemId)).toContain(STRONG);

      const tx = await createTransaction(userA, { type: "buy", itemId: STRONG, quantity: 1, unitPrice: 900 });
      try {
        const mine = await getOpportunities(userA, { limit: 50, portfolioOnly: true, q: "DFDeal" });
        expect(mine.items.map((i) => i.itemId)).toContain(STRONG);
        expect(mine.items.map((i) => i.itemId)).not.toContain(980_005);
      } finally {
        await db.tradingTransaction.delete({ where: { id: tx.transaction.id } });
      }
    } finally {
      await deleteWatchlistItem(userA, w.id);
    }
  });

  it("item analysis: gates/reasons for thin item, full picture for strong item", async () => {
    const thin = await getItemAnalysis(userA, THIN);
    expect(thin.gatesPassed).toBe(false);
    expect(thin.gateReasons).toContain("insufficient_observations");
    expect(thin.opportunityScore).toBeNull();

    const stale = await getItemAnalysis(userA, STALE);
    expect(stale.gateReasons).toContain("stale_observation");

    const unpriced = await getItemAnalysis(userA, UNPRICED);
    expect(unpriced.currentPrice).toBeNull();
    expect(unpriced.gateReasons).toContain("no_current_price");

    await createTransaction(userA, { type: "buy", itemId: STRONG, quantity: 2, unitPrice: 900 });
    try {
      const strong = await getItemAnalysis(userA, STRONG);
      expect(strong.gatesPassed).toBe(true);
      expect(strong.median30d).toBe(1000);
      expect(strong.window7d.points).toBe(4); // days 5,3,1,0
      expect(strong.position?.quantity).toBe(2);
      expect(strong.position?.averageCost).toBe(900);
      expect(strong.position?.costBasisKnown).toBe(true);
    } finally {
      await db.tradingTransaction.deleteMany({ where: { userId: userA, itemId: STRONG } });
    }
  });

  it("AUD-47/C-12: window7d excludes future rows beyond the 300s tolerance", async () => {
    const FUTURE_ITEM = 980_020;
    await upsertCatalog(FUTURE_ITEM, "Deal Future7d", 1000n);
    await clearItem(FUTURE_ITEM);
    try {
      await seedSnapshots(FUTURE_ITEM, [[5, 1000n], [3, 1100n], [1, 900n], [0, 1000n]]);
      // Far-future row (+2d) with an extreme price: must not enter window7d
      // stats (points/max/last) — future-filter ONLY, no outlier band.
      await db.tornItemPriceSnapshot.create({
        data: {
          itemId: FUTURE_ITEM,
          price: 999_999n,
          observedAt: new Date(Date.now() + 2 * DAY_MS),
          observedDay: new Date(Date.UTC(new Date(Date.now() + 2 * DAY_MS).getUTCFullYear(), new Date(Date.now() + 2 * DAY_MS).getUTCMonth(), new Date(Date.now() + 2 * DAY_MS).getUTCDate())),
          source: "torn_items_market_price",
          quality: "observed",
        },
      });
      const a = await getItemAnalysis(userA, FUTURE_ITEM);
      expect(a.window7d.points).toBe(4);
      expect(a.window7d.max).toBe(1100);
      expect(a.window7d.last).toBe(1000);
    } finally {
      await cleanupItem(FUTURE_ITEM);
    }
  });

  it("saved deals: defaults, overrides, recompute on edit, cross-user 404, delete", async () => {
    const deal = await createSavedDeal(userA, { itemId: STRONG, buyPrice: 800, sellPrice: 1000, quantity: 3 });
    expect(deal.channel).toBe("item_market");
    expect(deal.feeBps).toBe(500);
    expect(deal.expectedNet).toBe(450); // 3000 − 2400 − 150 fee
    expect(deal.expectedNetPct).toBe(18.75);
    expect(deal.status).toBe("watching");
    expect(deal.name).toBe("DFDeal Strong");

    const updated = await updateSavedDeal(userA, deal.id, { sellPrice: 1200, status: "interested" });
    expect(updated.expectedNet).toBe(1020); // 3600 − 2400 − 180 fee
    expect(updated.status).toBe("interested");

    const channelled = await updateSavedDeal(userA, deal.id, { channel: "bazaar" });
    expect(channelled.feeBps).toBe(0); // preset re-derived on channel change
    expect(channelled.expectedNet).toBe(1200);

    const overridden = await updateSavedDeal(userA, deal.id, { feeBps: 250 });
    expect(overridden.feeBps).toBe(250);

    // Resending the SAME channel (currently bazaar) without feeBps preserves the custom fee.
    const sameChannel = await updateSavedDeal(userA, deal.id, { channel: "bazaar" });
    expect(sameChannel.feeBps).toBe(250);
    expect(sameChannel.expectedNet).toBe(1200 - 90); // sell 1200×3=3600... see below

    expect((await listSavedDeals(userB, { limit: 50 })).items).toEqual([]);
    await expect(updateSavedDeal(userB, deal.id, { note: "hijack" })).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteSavedDeal(userB, deal.id)).rejects.toMatchObject({ statusCode: 404 });

    const listed = await listSavedDeals(userA, { limit: 50, status: "interested" });
    expect(listed.items.map((d) => d.id)).toContain(deal.id);

    expect(await deleteSavedDeal(userA, deal.id)).toEqual({ deleted: true });
    expect((await listSavedDeals(userA, { limit: 50 })).items.map((d) => d.id)).not.toContain(deal.id);
  });

  it("2.15.2: minConfidence partial admits partial-confidence items; margin cursor survives null theoreticals", async () => {
    const PARTIAL = 980_006;
    const OVERFLOW = 980_007;
    const OVERFLOW2 = 980_008;
    const MAX = BigInt(Number.MAX_SAFE_INTEGER);
    const flat10: readonly (readonly [number, bigint])[] = Array.from({ length: 10 }, (_, i) => [9 - i, 1000n] as const);
    const maxSeries: readonly (readonly [number, bigint])[] = [
      [29, MAX], [27, MAX], [25, MAX], [23, MAX], [21, MAX], [19, MAX], [17, MAX], [15, MAX],
      [13, MAX], [11, MAX], [9, MAX], [7, MAX], [5, MAX], [3, MAX], [1, MAX], [0, MAX],
    ] as const;
    for (const [id, name, price] of [
      [PARTIAL, "DFDeal Partial", 600n],
      [OVERFLOW, "DFDeal Overflow", MAX],
      [OVERFLOW2, "DFDeal Overflow Two", MAX],
    ] as const) {
      await clearItem(id);
      await upsertCatalog(id, name, price);
    }
    await seedSnapshots(PARTIAL, flat10);
    await seedSnapshots(OVERFLOW, maxSeries);
    await seedSnapshots(OVERFLOW2, maxSeries);

    // q:"DFDeal" scopes to this suite's fixtures (see margin-sort note below):
    // unscoped, parallel suites' gated items can push PARTIAL off page 1.
    const partialOnly = await getOpportunities(userA, { limit: 100, minConfidence: "partial", q: "DFDeal" });
    const partialItem = partialOnly.items.find((i) => i.itemId === PARTIAL);
    expect(partialItem).toBeDefined();
    expect(partialItem!.dataConfidence).toBe("partial");
    expect(partialItem!.opportunityScore).toBe(59); // coverage 10/30 → partial cap
    expect(partialItem!.scoreCap).toBe(59); // AUD-46: cap is visible in the DTO, not just implied

    const overflowAnalysis = await getItemAnalysis(userA, OVERFLOW);
    expect(overflowAnalysis.gatesPassed).toBe(true);
    expect(overflowAnalysis.theoreticalNetPct).toBeNull();
    const completeOnly = await getOpportunities(userA, { limit: 100, minConfidence: "complete", q: "DFDeal" });
    expect(completeOnly.items.map((i) => i.itemId)).not.toContain(PARTIAL);
    expect(completeOnly.items.map((i) => i.itemId)).toContain(STRONG);

    // Margin sort: DIPPER (90%) > PARTIAL (58%) > STRONG (18.75%) > overflow items (null → sentinel).
    // Page boundary lands on a null-margin item — the old -Infinity cursor
    // encoded to JSON null and page 2 would 400; the sentinel must survive.
    // q:"DFDeal" scopes the global catalog scan to this suite's own fixtures
    // (all named "DFDeal …") so parallel suites' gated items (e.g. companion
    // STRONG or alerts-engine's 975xxx cap fixtures) cannot shift the page
    // boundary — test isolation, assertions unchanged.
    const page1 = await getOpportunities(userA, { limit: 4, sort: "margin", q: "DFDeal" });
    expect(page1.items).toHaveLength(4);
    expect(page1.items[3]!.theoreticalNetPct).toBeNull();
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await getOpportunities(userA, { limit: 50, sort: "margin", q: "DFDeal", cursor: page1.nextCursor! });
    expect(page2.items.map((i) => i.itemId)).toEqual([OVERFLOW2]);
  });

  it("AUD-01 review F1: legacy negative known basis is masked in the item-analysis position DTO", async () => {
    const LEGACY = 989_300;
    await clearItem(LEGACY);
    await upsertCatalog(LEGACY, "Deal Legacy", 300n);
    await seedSnapshots(LEGACY, [[1, 300n], [0, 300n]]);
    await db.tradingPosition.create({
      data: {
        userId: userA,
        itemId: LEGACY,
        quantity: 6,
        totalCostBasis: -200n,
        costBasisKnown: true,
        realizedPnl: 0n,
        realizedPnlComplete: true,
        quantitySource: "manual",
      },
    });
    try {
      const analysis = await getItemAnalysis(userA, LEGACY);
      expect(analysis.position).not.toBeNull();
      expect(analysis.position!.costBasisKnown).toBe(false);
      expect(analysis.position!.totalCostBasis).toBeNull();
      expect(analysis.position!.averageCost).toBeNull();
    } finally {
      await db.tradingPosition.deleteMany({ where: { userId: userA, itemId: LEGACY } });
    }
  });

  it("2.15.2 market overview: coverage aggregates, catalog-wide mover, top signals", async () => {
    const MOVER = 980_010;
    await clearItem(MOVER);
    await upsertCatalog(MOVER, "Deal Mover", 820n);
    await seedSnapshots(MOVER, [
      [9, 1000n], [8, 980n], [7, 960n], [6, 940n], [5, 920n], [4, 900n], [3, 880n], [2, 860n], [1, 840n], [0, 820n],
    ]);
    const overview = await getMarketOverview(userA);
    expect(overview.coverage.catalogTotal).toBeGreaterThanOrEqual(5);
    expect(overview.coverage.catalogPriced).toBeGreaterThanOrEqual(5);
    expect(overview.coverage.itemsWith7DistinctDays).toBeGreaterThanOrEqual(1);
    expect(overview.coverage.distinctSnapshotDays).toBeGreaterThanOrEqual(10);
    expect(overview.coverage.lastObservedDay).not.toBeNull();
    const mover = overview.topMovers7d.find((m) => m.itemId === MOVER);
    expect(mover).toBeDefined();
    expect(mover!.change7dPct).toBeLessThan(0);
    expect(mover!.points7d).toBeGreaterThanOrEqual(7);
    // Global top-5 ranking can include concurrent suites' fixtures; DIPPER
    // (score 100) is still this suite's guaranteed top-ranked signal.
    expect(overview.topSignals.map((s) => s.itemId)).toContain(980_005);
    expect(overview.topSignals[0]!.opportunityScore).toBeGreaterThan(0);
    // AUD-17/AUD-46 additive DTO fields are always present on the overview.
    expect(overview.moverCandidateLimit).toBe(500);
    expect(typeof overview.moversTruncated).toBe("boolean");
    expect([39, 59, 100]).toContain(overview.topSignals[0]!.scoreCap);
    expect(overview.topSignals[0]!.scoreCap).toBeGreaterThanOrEqual(overview.topSignals[0]!.opportunityScore);
  });

  // AUD-02 (C-08): movers are re-gated per item (gatesPassed + priced +
  // ≤48h fresh + ≥7 distinct days in the EXACT summarizer window) before
  // ranking. Each bad fixture below WOULD have headlined pre-fix (≥7
  // calendar-prefilter days, 7d change present, ≥2 points in 7d).
  it("AUD-02 movers: stale, unpriced, 6-distinct-days and future-padded items are excluded; gated mover included", async () => {
    const STALE_MOVER = 989_201;
    const UNPRICED_MOVER = 989_202;
    const SIX_DAY_MOVER = 989_203;
    const FUTURE_PADDED = 989_204;
    const GOOD_MOVER = 989_205;
    const dropping10: readonly (readonly [number, bigint])[] = [
      [9, 1000n], [8, 980n], [7, 960n], [6, 940n], [5, 920n], [4, 900n], [3, 880n], [2, 860n], [1, 840n], [0, 820n],
    ];
    const dropping6: readonly (readonly [number, bigint])[] = [
      [5, 1000n], [4, 950n], [3, 900n], [2, 850n], [1, 800n], [0, 750n],
    ];
    try {
      // Stale: 8 distinct days ending 5d ago (last observation >48h old).
      await clearItem(STALE_MOVER);
      await upsertCatalog(STALE_MOVER, "Mover Stale", 900n);
      await seedSnapshots(STALE_MOVER, [
        [12, 1000n], [11, 990n], [10, 980n], [9, 970n], [8, 960n], [7, 950n], [6, 940n], [5, 930n],
      ]);
      // Unpriced: fresh + 10 distinct days, but catalog price 0 → null.
      await clearItem(UNPRICED_MOVER);
      await upsertCatalog(UNPRICED_MOVER, "Mover Unpriced", 0n);
      await seedSnapshots(UNPRICED_MOVER, dropping10);
      // Only 6 distinct days (prefilter + exact-window gate both exclude).
      await clearItem(SIX_DAY_MOVER);
      await upsertCatalog(SIX_DAY_MOVER, "Mover Six Days", 700n);
      await seedSnapshots(SIX_DAY_MOVER, dropping6);
      // 6 real distinct days + one far-future row on a new UTC day: the old
      // calendar prefilter counted 7 and headlined it; exact-window gating
      // discards the future row and counts 6.
      await clearItem(FUTURE_PADDED);
      await upsertCatalog(FUTURE_PADDED, "Mover Future Padded", 700n);
      await seedSnapshots(FUTURE_PADDED, dropping6);
      await seedSnapshotsAt(FUTURE_PADDED, [new Date(Date.now() + 2 * DAY_MS)]);
      // Control: priced, fresh today, 10 distinct days, real 7d drop.
      await clearItem(GOOD_MOVER);
      await upsertCatalog(GOOD_MOVER, "Mover Good", 800n);
      await seedSnapshots(GOOD_MOVER, dropping10);

      clearDealFinderCaches();
      const ov = await getMarketOverview(userA);
      const ids = ov.topMovers7d.map((m) => m.itemId);
      expect(ids).not.toContain(STALE_MOVER);
      expect(ids).not.toContain(UNPRICED_MOVER);
      expect(ids).not.toContain(SIX_DAY_MOVER);
      expect(ids).not.toContain(FUTURE_PADDED);
      expect(ids).toContain(GOOD_MOVER);
    } finally {
      for (const id of [STALE_MOVER, UNPRICED_MOVER, SIX_DAY_MOVER, FUTURE_PADDED, GOOD_MOVER]) await cleanupItem(id);
      clearDealFinderCaches();
    }
  });

  // AUD-17 (C-09): >500 qualifying mover candidates must surface the
  // truncatievlag instead of silently presenting the lowest 500 itemIds as
  // catalog-wide. Fixture range 986xxx is cleaned in afterAll too.
  it("AUD-17 movers: 501 qualifying candidates set moversTruncated with limit 500", async () => {
    const TRUNC_BASE = 986_000;
    const TRUNC_COUNT = 501;
    try {
      for (let start = 0; start < TRUNC_COUNT; start += 250) {
        const batch = Array.from({ length: Math.min(250, TRUNC_COUNT - start) }, (_, k) => {
          const i = start + k;
          return { itemId: TRUNC_BASE + i, name: `Trunc Item ${i}`, type: "Plushie", marketPrice: 900n };
        });
        await db.tornItemCatalog.createMany({ data: batch, skipDuplicates: true });
      }
      const rows: Parameters<typeof db.tornItemPriceSnapshot.createMany>[0]["data"] = [];
      const now = Date.now();
      for (let i = 0; i < TRUNC_COUNT; i++) {
        for (let d = 6; d >= 0; d--) {
          const observedAt = new Date(now - d * DAY_MS);
          rows.push({
            itemId: TRUNC_BASE + i,
            price: BigInt(1000 - d * 10),
            observedAt,
            observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
            source: "torn_items_market_price",
            quality: "observed",
          });
        }
      }
      await db.tornItemPriceSnapshot.createMany({ data: rows, skipDuplicates: true });
      clearDealFinderCaches();
      const ov = await getMarketOverview(userA);
      expect(ov.moversTruncated).toBe(true);
      expect(ov.moverCandidateLimit).toBe(500);
      expect(ov.topMovers7d.length).toBeLessThanOrEqual(5);
    } finally {
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: TRUNC_BASE, lt: TRUNC_BASE + TRUNC_COUNT } } });
      await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: TRUNC_BASE, lt: TRUNC_BASE + TRUNC_COUNT } } });
      clearDealFinderCaches();
    }
  }, 300_000);

  // AUD-10 (J-3): the global scan is served from a 60s single-flight cache;
  // snapshot mutations underneath it stay invisible until the TTL seam clears.
  it("AUD-10 scan cache: cached scan hides new snapshots until clearDealFinderCaches()", async () => {
    const CACHE_ITEM = 989_210;
    const strong16: readonly (readonly [number, bigint])[] = [
      [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
      [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
    ];
    await clearItem(CACHE_ITEM);
    await upsertCatalog(CACHE_ITEM, "Deal Cache Probe", 500n);
    try {
      await seedSnapshots(CACHE_ITEM, strong16);
      clearDealFinderCaches();
      const first = await getOpportunities(userA, { limit: 100, q: "Cache Probe" });
      expect(first.items.map((i) => i.itemId)).toContain(CACHE_ITEM);
      // Replace the history with a thin series WITHOUT clearing: the cached
      // scan still serves the strong history (TTL 60s >> this test).
      await clearItem(CACHE_ITEM);
      await seedSnapshots(CACHE_ITEM, [[2, 600n], [1, 550n], [0, 500n]]);
      const cached = await getOpportunities(userA, { limit: 100, q: "Cache Probe" });
      expect(cached.items.map((i) => i.itemId)).toContain(CACHE_ITEM);
      clearDealFinderCaches();
      const fresh = await getOpportunities(userA, { limit: 100, q: "Cache Probe" });
      expect(fresh.items.map((i) => i.itemId)).not.toContain(CACHE_ITEM);
    } finally {
      await cleanupItem(CACHE_ITEM);
      clearDealFinderCaches();
    }
  });

  // 2.15.2 P1-1 remediation: coverage buckets count distinct UTC days within
  // the trailing 30d window only. 2.18.6 runs every bucket probe in an
  // isolated repeatable-read transaction with a frozen clock so concurrent
  // suites can never move the global counters during the assertion.
  it("P1-1 buckets: snapshots within the last 30d count toward >=7 and >=14", async () => {
    const RECENT7 = 989_101;
    const RECENT14 = 989_102;
    const r7 = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, RECENT7, `P1 Recent ${RECENT7}`, 1000n);
      await seedSeriesTx(tx, RECENT7, nowMs, Array.from({ length: 7 }, (_, i) => [i, 1000n] as const));
    });
    expect(r7.d7).toBe(1);
    expect(r7.d14).toBe(0);
    const r14 = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, RECENT14, `P1 Recent ${RECENT14}`, 1000n);
      await seedSeriesTx(tx, RECENT14, nowMs, Array.from({ length: 14 }, (_, i) => [i, 1000n] as const));
    });
    expect(r14.d7).toBe(1);
    expect(r14.d14).toBe(1);
  });

  it("P1-1 buckets: snapshots only older than 30d never count (8 old distinct days)", async () => {
    const OLDONLY = 989_103;
    const r = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, OLDONLY, "P1 Old Only", 1000n);
      await seedSeriesTx(tx, OLDONLY, nowMs, Array.from({ length: 8 }, (_, i) => [60 + i, 1000n] as const));
    });
    expect(r.d7).toBe(0);
    expect(r.d14).toBe(0);
  });

  it("P1-1 buckets: old + recent combination counts recent window only", async () => {
    const COMBO = 989_104;
    const r = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, COMBO, "P1 Combo", 1000n);
      await seedSeriesTx(tx, COMBO, nowMs, [
        ...Array.from({ length: 8 }, (_, i) => [40 + i, 1000n] as const),
        ...Array.from({ length: 7 }, (_, i) => [i, 1000n] as const),
      ]);
    });
    // 8 old + 7 recent = 7 distinct days in-window: crosses >=7, not >=14.
    expect(r.d7).toBe(1);
    expect(r.d14).toBe(0);
  });

  it("P1-1 buckets: 8 old distinct days + 1 recent day do not cross >=7", async () => {
    const OLDPLUS1 = 989_105;
    const r = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, OLDPLUS1, "P1 Old Plus One", 1000n);
      await seedSeriesTx(tx, OLDPLUS1, nowMs, [
        ...Array.from({ length: 8 }, (_, i) => [60 + i, 1000n] as const),
        [0, 1000n] as const,
      ]);
    });
    expect(r.d7).toBe(0);
    expect(r.d14).toBe(0);
  });

  it("P1-1 buckets: exact 30d boundary — just inside counts, just outside does not", async () => {
    const INSIDE = 989_106;
    const OUTSIDE = 989_107;
    const sixRecent: readonly (readonly [number, bigint])[] = [[1, 1000n], [2, 1000n], [3, 1000n], [4, 1000n], [5, 1000n], [6, 1000n]];
    // 2.18.6: frozen whole-second clock inside a repeatable-read transaction.
    // The ±1s boundary is exact, and unrelated parallel suites cannot alter
    // the global bucket delta while the probe is running.
    const inside = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, INSIDE, `P1 Boundary ${INSIDE}`, 1000n);
      await seedSeriesTx(tx, INSIDE, nowMs, sixRecent);
      await seedInstantsTx(tx, INSIDE, [new Date(nowMs - 30 * DAY_MS + 1_000)]);
    });
    expect(inside.d7).toBe(1);
    const outside = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, OUTSIDE, `P1 Boundary ${OUTSIDE}`, 1000n);
      await seedSeriesTx(tx, OUTSIDE, nowMs, sixRecent);
      await seedInstantsTx(tx, OUTSIDE, [new Date(nowMs - 30 * DAY_MS - 1_000)]);
    });
    expect(outside.d7).toBe(0);
  });

  it("2.18.6: market overview raw window uses UTC wall time on a Europe/Amsterdam session", async () => {
    const INSIDE_AMS = 989_112;
    const OUTSIDE_AMS = 989_113;
    // Whole-second frozen clock so the ±1s boundary is deterministic.
    const frozenNow = Math.floor(Date.now() / 1_000) * 1_000;
    const dayMs = DAY_MS;
    await db.$transaction(
      async (tx) => {
        // Force the database session through a non-UTC timezone whose offset
        // is +1h; Prisma still stores timestamp columns as UTC wall time.
        await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Europe/Amsterdam'");
        const before = await getMarketOverview(userA, { db: tx, nowMs: frozenNow });
        await tx.tornItemCatalog.createMany({
          data: [
            // A large 7d move makes the inside item rank in the top movers
            // despite unrelated fixtures in the shared database.
            { itemId: INSIDE_AMS, name: "P1 Amsterdam Inside", type: "Plushie", marketPrice: 10_000n },
            { itemId: OUTSIDE_AMS, name: "P1 Amsterdam Outside", type: "Plushie", marketPrice: 1000n },
          ],
        });
        const recent: Array<{ itemId: number; price: bigint; observedAt: Date; observedDay: Date; source: string; quality: string }> = [];
        for (const itemId of [INSIDE_AMS, OUTSIDE_AMS]) {
          for (const daysAgo of [1, 2, 3, 4, 5, 6]) {
            const observedAt = new Date(frozenNow - daysAgo * dayMs);
            // Inside item rises 10x over the 7d window (1000 -> 10000) so
            // its mover delta is large; outside remains flat.
            const price = itemId === INSIDE_AMS && daysAgo <= 2 ? 10_000n : 1000n;
            recent.push({
              itemId,
              price,
              observedAt,
              observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
              source: "torn_items_market_price",
              quality: "observed",
            });
          }
        }
        await tx.tornItemPriceSnapshot.createMany({ data: recent });
        const boundary = (itemId: number, at: Date) => ({
          itemId,
          price: 1000n,
          observedAt: at,
          observedDay: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())),
          source: "torn_items_market_price",
          quality: "observed",
        });
        await tx.tornItemPriceSnapshot.createMany({
          data: [
            boundary(INSIDE_AMS, new Date(frozenNow - 30 * dayMs + 1_000)),
            boundary(OUTSIDE_AMS, new Date(frozenNow - 30 * dayMs - 1_000)),
          ],
        });
        clearDealFinderCaches();
        const after = await getMarketOverview(userA, { db: tx, nowMs: frozenNow });
        // Only the just-inside item gains a 7th in-window UTC day; the
        // just-outside item stays at 6. Under the old raw Date binding on a
        // +1h session, the inside snapshot shifted outside the window.
        expect(after.coverage.itemsWith7DistinctDays - before.coverage.itemsWith7DistinctDays).toBe(1);
        expect(after.topMovers7d.some((m) => m.itemId === INSIDE_AMS)).toBe(true);
        expect(after.topMovers7d.some((m) => m.itemId === OUTSIDE_AMS)).toBe(false);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 30_000 },
    );
  });

  it("P1-1 buckets: UTC midnight straddle counts two distinct UTC days", async () => {
    const UTCPAIR = 989_108;
    const r = await bucketDeltaTx(async (tx, nowMs) => {
      await upsertCatalogTx(tx, UTCPAIR, "P1 Utc Pair", 1000n);
      const now = new Date(nowMs);
      const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      await seedSeriesTx(tx, UTCPAIR, nowMs, [[7, 1000n], [6, 1000n], [5, 1000n], [4, 1000n], [3, 1000n]]);
      await seedInstantsTx(tx, UTCPAIR, [new Date(utcMidnight - 60_000), new Date(utcMidnight + 60_000)]);
    });
    // 5 distinct days + the two UTC days straddling midnight = 7 distinct days.
    expect(r.d7).toBe(1);
  });

  it("P1-1 buckets: multiple snapshots on the same UTC day cannot inflate distinct days", async () => {
    const SAMEDAY = 989_109;
    await cleanupItem(SAMEDAY);
    await upsertCatalog(SAMEDAY, "P1 Same Day", 1000n);
    // DB invariant @@unique([itemId, observedDay]) makes a second snapshot on
    // the same UTC day impossible; distinct-day counting therefore rests on
    // that invariant plus COUNT(DISTINCT observedDay) in the bucket SQL.
    try {
      await seedSnapshots(SAMEDAY, [[6, 1000n], [5, 1000n], [4, 1000n], [3, 1000n], [2, 1000n], [1, 1000n]]);
      const sameDayRow = await db.tornItemPriceSnapshot.findFirst({ where: { itemId: SAMEDAY } });
      expect(sameDayRow).not.toBeNull();
      await expect(
        db.tornItemPriceSnapshot.create({
          data: {
            itemId: SAMEDAY,
            price: 1000n,
            observedAt: new Date(sameDayRow!.observedAt.getTime() + 3_600_000),
            observedDay: sameDayRow!.observedDay,
            source: "torn_items_market_price",
            quality: "observed",
          },
        })
      ).rejects.toThrow();
      // Exactly 6 distinct days currently committed. Add today's 7th day in an
      // isolated transaction to prove the bucket crosses only on a new day.
      const probe = await bucketDeltaTx(async (tx, nowMs) => {
        await seedInstantsTx(tx, SAMEDAY, [new Date(nowMs)]);
      });
      expect(probe.d7).toBe(1);
    } finally {
      await cleanupItem(SAMEDAY);
    }
  });

  it("P1-1 buckets: empty snapshot history for an item counts nowhere", async () => {
    const EMPTY = 989_110;
    const r = await bucketDeltaTx(async (tx) => {
      await upsertCatalogTx(tx, EMPTY, "P1 Empty", 1000n);
    });
    expect(r.d7).toBe(0);
    expect(r.d14).toBe(0);
    expect(r.after.topMovers7d.map((m) => m.itemId)).not.toContain(EMPTY);
    expect(r.after.topSignals.map((s) => s.itemId)).not.toContain(EMPTY);
  });

  it("opportunities: q filter, deviation sort order, and cursor paging over two strong items", async () => {
    const DIP2 = 980_005;
    const strongSeries: readonly (readonly [number, bigint])[] = [
      [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
      [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
    ];
    await clearItem(DIP2);
    await upsertCatalog(DIP2, "DFDeal Dipper", 500n);
    await seedSnapshots(DIP2, strongSeries);
    try {
      const byDeviation = await getOpportunities(userA, { limit: 50, sort: "deviation", q: "DFDeal" });
      const idxDip = byDeviation.items.findIndex((i) => i.itemId === DIP2);
      const idxStrong = byDeviation.items.findIndex((i) => i.itemId === STRONG);
      expect(idxDip).toBeGreaterThanOrEqual(0);
      expect(idxStrong).toBeGreaterThanOrEqual(0);
      expect(idxDip).toBeLessThan(idxStrong); // −50% deviation sorts before −20%

      const searched = await getOpportunities(userA, { limit: 50, q: "DFDeal Dipper" });
      expect(searched.items.map((i) => i.itemId)).toEqual([DIP2]);

      const page1 = await getOpportunities(userA, { limit: 1, sort: "deviation", q: "DFDeal" });
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await getOpportunities(userA, { limit: 50, sort: "deviation", cursor: page1.nextCursor!, q: "DFDeal" });
      expect(page2.items.map((i) => i.itemId)).not.toContain(page1.items[0]!.itemId);
      expect(page2.items.map((i) => i.itemId)).toContain(STRONG);
    } finally {
      // DIPPER is seeded in beforeAll and owned by the suite (afterAll range
      // cleanup) — later sort tests still need it present.
    }
  });

  it("saved deals paging: millisecond cursor covers same-second rows without skips", async () => {
    const d1 = await createSavedDeal(userA, { itemId: STRONG, buyPrice: 800, sellPrice: 1000, quantity: 1, note: "page-1" });
    const d2 = await createSavedDeal(userA, { itemId: STRONG, buyPrice: 810, sellPrice: 1010, quantity: 1, note: "page-2" });
    try {
      const page1 = await listSavedDeals(userA, { limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]!.id).toBe(d2.id); // newest first
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await listSavedDeals(userA, { limit: 50, cursor: page1.nextCursor! });
      expect(page2.items.map((d) => d.id)).toContain(d1.id);
      expect(page2.items.map((d) => d.id)).not.toContain(d2.id);
    } finally {
      await deleteSavedDeal(userA, d1.id).catch(() => undefined);
      await deleteSavedDeal(userA, d2.id).catch(() => undefined);
    }
  });

  it("opportunities sorts: margin desc and freshness desc order the two gated items correctly", async () => {
    const byMargin = await getOpportunities(userA, { limit: 50, sort: "margin", q: "DFDeal" });
    const marginItems = byMargin.items.filter((i) => i.itemId === STRONG || i.itemId === 980_005);
    expect(marginItems).toHaveLength(2);
    expect(marginItems[0]!.itemId).toBe(980_005); // theoretical ≈ +90% vs STRONG ≈ +18.75%
    expect(marginItems[0]!.theoreticalNetPct!).toBeGreaterThan(marginItems[1]!.theoreticalNetPct!);

    const byFreshness = await getOpportunities(userA, { limit: 50, sort: "freshness", q: "DFDeal" });
    const freshItems = byFreshness.items.filter((i) => i.itemId === STRONG || i.itemId === 980_005);
    expect(freshItems).toHaveLength(2);
    expect(new Set(freshItems.map((i) => i.itemId))).toEqual(new Set([STRONG, 980_005]));
    // Descending freshness (ties broken by itemId — both seeds can share a
    // second, so assert the ordering property, not a fragile identity).
    expect(freshItems[0]!.lastObservedAt!).toBeGreaterThanOrEqual(freshItems[1]!.lastObservedAt!);
  });

  it("2.18.11 CI regression: q-scoped opportunities ignore unrelated parallel-suite catalog fixtures", async () => {
    // A parallel worker can temporarily seed >50 gated catalog items (for
    // example alerts-engine's 975xxx 200-item cap fixture). Unscoped limit-50
    // assertions were displaced by those rows in GitHub CI; q:"DFDeal" must
    // keep this suite's top-50 window deterministic under that interference.
    const FOREIGN_BASE = 983_000;
    const FOREIGN_COUNT = 60;
    const strongSeries: readonly (readonly [number, bigint])[] = [
      [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
      [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
    ];
    const now = Date.now();
    const foreignRows = Array.from({ length: FOREIGN_COUNT }, (_, i) => ({
      itemId: FOREIGN_BASE + i,
      name: `Unrelated Cap Item ${i}`,
      type: "Plushie",
      marketPrice: 800n,
    }));
    const foreignSnapshots = foreignRows.flatMap((row) =>
      strongSeries.map(([daysAgo, price]) => {
        const observedAt = new Date(now - daysAgo * DAY_MS);
        return {
          itemId: row.itemId,
          price,
          observedAt,
          observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
          source: "torn_items_market_price",
          quality: "observed",
        };
      })
    );
    await db.tornItemCatalog.createMany({ data: foreignRows, skipDuplicates: true });
    await db.tornItemPriceSnapshot.createMany({ data: foreignSnapshots, skipDuplicates: true });
    try {
      const scoped = await getOpportunities(userA, { limit: 50, q: "DFDeal" });
      const ids = scoped.items.map((i) => i.itemId);
      expect(ids).toContain(STRONG);
      expect(ids.every((id) => [STRONG, 980_005, 980_006, 980_007, 980_008].includes(id))).toBe(true);
      expect(scoped.nextCursor).toBeNull();
    } finally {
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: FOREIGN_BASE, lt: FOREIGN_BASE + FOREIGN_COUNT } } }).catch(() => undefined);
      await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: FOREIGN_BASE, lt: FOREIGN_BASE + FOREIGN_COUNT } } }).catch(() => undefined);
    }
  });

  it("perf: 1500 items × 90d snapshots aggregate + paginate within budget", async () => {
    const now = Date.now();
    const chunk = 1000;
    try {
      for (let start = 0; start < PERF_COUNT; start += 250) {
        const batch = Array.from({ length: Math.min(250, PERF_COUNT - start) }, (_, k) => {
          const i = start + k;
          return { itemId: PERF_BASE + i, name: `Perf Item ${i}`, type: "Plushie", marketPrice: BigInt(900 + (i % 400)) };
        });
        await db.tornItemCatalog.createMany({ data: batch, skipDuplicates: true });
      }
      const rows: Parameters<typeof db.tornItemPriceSnapshot.createMany>[0]["data"] = [];
      const flush = async () => {
        if (rows.length) await db.tornItemPriceSnapshot.createMany({ data: rows.splice(0, rows.length) });
      };
      for (let i = 0; i < PERF_COUNT; i++) {
        for (let d = 89; d >= 0; d--) {
          const observedAt = new Date(now - d * DAY_MS);
          rows.push({
            itemId: PERF_BASE + i,
            price: BigInt(1000 + ((i + d) % 50)),
            observedAt,
            observedDay: new Date(Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth(), observedAt.getUTCDate())),
            source: "torn_items_market_price",
            quality: "observed",
          });
          if (rows.length >= chunk) await flush();
        }
      }
      await flush();

      const started = Date.now();
      const page1 = await getOpportunities(userA, { limit: 25, sort: "score" });
      const elapsedMs = Date.now() - started;
      console.log(`[deal-perf] opportunities over ${PERF_COUNT} items × 90d: ${elapsedMs}ms, page=${page1.items.length}`);
      expect(page1.items.length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(15_000);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await getOpportunities(userA, { limit: 25, sort: "score", cursor: page1.nextCursor! });
      const ids1 = new Set(page1.items.map((i) => i.itemId));
      expect(page2.items.some((i) => ids1.has(i.itemId))).toBe(false);
      expect(page2.items[0]!.opportunityScore!).toBeLessThanOrEqual(100);
    } finally {
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: PERF_BASE, lt: PERF_BASE + PERF_COUNT } } });
      await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: PERF_BASE, lt: PERF_BASE + PERF_COUNT } } });
    }
  }, 300_000);
});
