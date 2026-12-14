import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import {
  createSavedDeal,
  deleteSavedDeal,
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

const bucketDelta = async (run: () => Promise<void>) => {
  const before = await getMarketOverview(userA);
  await run();
  const after = await getMarketOverview(userA);
  return {
    d7: after.coverage.itemsWith7DistinctDays - before.coverage.itemsWith7DistinctDays,
    d14: after.coverage.itemsWith14DistinctDays - before.coverage.itemsWith14DistinctDays,
    after,
  };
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
  await upsertCatalog(STRONG, "Deal Strong", 800n);
  await upsertCatalog(THIN, "Deal Thin", 500n);
  await upsertCatalog(STALE, "Deal Stale", 500n);
  await upsertCatalog(UNPRICED, "Deal Unpriced", 0n);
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
  await upsertCatalog(980_005, "Deal Dipper", 500n);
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
  await db.tornItemPriceSnapshot.deleteMany({ where: { OR: [{ itemId: { gte: 980_000, lt: 981_000 } }, { itemId: { gte: PERF_BASE, lt: PERF_BASE + PERF_COUNT } }, { itemId: { gte: 989_000, lt: 990_000 } }] } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { OR: [{ itemId: { gte: 980_000, lt: 981_000 } }, { itemId: { gte: PERF_BASE, lt: PERF_BASE + PERF_COUNT } }, { itemId: { gte: 989_000, lt: 990_000 } }] } }).catch(() => undefined);
  await db.$disconnect();
});

suite("deal finder service", () => {
  it("opportunities: gates admit only the strong item; flags reflect watchlist/portfolio/targets", async () => {
    const w = await createWatchlistItem(userA, { itemId: STRONG });
    const tx = await createTransaction(userA, { type: "buy", itemId: STRONG, quantity: 2, unitPrice: 900 });
    const target = await createPriceTarget(userA, { itemId: STRONG, direction: "below", thresholdPrice: 900 });
    try {
      const { items, nextCursor } = await getOpportunities(userA, { limit: 50 });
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
      expect(strong.opportunityScore).not.toBeNull();
      expect(strong.scoreFactors.reduce((s, f) => s + f.points, 0)).toBe(strong.opportunityScore);
      expect(strong.scoreFactors).toHaveLength(6);
      expect(strong.dataConfidence).toBe("complete");
      expect(strong.onWatchlist).toBe(true);
      expect(strong.inPortfolio).toBe(true);
      expect(strong.targetMatches).toBe(true);

      const other = await getOpportunities(userB, { limit: 50 });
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
    const none = await getOpportunities(userA, { limit: 50, watchlistOnly: true });
    expect(none.items.map((i) => i.itemId)).not.toContain(STRONG);

    const w = await createWatchlistItem(userA, { itemId: STRONG });
    try {
      const watched = await getOpportunities(userA, { limit: 50, watchlistOnly: true });
      expect(watched.items.map((i) => i.itemId)).toContain(STRONG);

      const cheapOnly = await getOpportunities(userA, { limit: 50, maxBuyPrice: 700 });
      expect(cheapOnly.items.map((i) => i.itemId)).not.toContain(STRONG);

      const richOnly = await getOpportunities(userA, { limit: 50, minScore: 100 });
      expect(richOnly.items.map((i) => i.itemId)).not.toContain(STRONG);

      const marginOnly = await getOpportunities(userA, { limit: 50, minMarginPct: 20 });
      expect(marginOnly.items.map((i) => i.itemId)).not.toContain(STRONG); // theoretical ≈18.75%

      const page1 = await getOpportunities(userA, { limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull(); // STRONG + DIPPER both pass gates
      const page2 = await getOpportunities(userA, { limit: 50, cursor: page1.nextCursor! });
      const page2ids = new Set(page2.items.map((i) => i.itemId));
      expect(page2ids.has(page1.items[0]!.itemId)).toBe(false);
      expect(page2ids.has(STRONG) || page2ids.has(980_005)).toBe(true);

      const completeOnly = await getOpportunities(userA, { limit: 50, minConfidence: "complete" });
      expect(completeOnly.items.map((i) => i.itemId)).toContain(STRONG);

      const tx = await createTransaction(userA, { type: "buy", itemId: STRONG, quantity: 1, unitPrice: 900 });
      try {
        const mine = await getOpportunities(userA, { limit: 50, portfolioOnly: true });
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

  it("saved deals: defaults, overrides, recompute on edit, cross-user 404, delete", async () => {
    const deal = await createSavedDeal(userA, { itemId: STRONG, buyPrice: 800, sellPrice: 1000, quantity: 3 });
    expect(deal.channel).toBe("item_market");
    expect(deal.feeBps).toBe(500);
    expect(deal.expectedNet).toBe(450); // 3000 − 2400 − 150 fee
    expect(deal.expectedNetPct).toBe(18.75);
    expect(deal.status).toBe("watching");
    expect(deal.name).toBe("Deal Strong");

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
      [PARTIAL, "Deal Partial", 600n],
      [OVERFLOW, "Deal Overflow", MAX],
      [OVERFLOW2, "Deal Overflow Two", MAX],
    ] as const) {
      await clearItem(id);
      await upsertCatalog(id, name, price);
    }
    await seedSnapshots(PARTIAL, flat10);
    await seedSnapshots(OVERFLOW, maxSeries);
    await seedSnapshots(OVERFLOW2, maxSeries);

    const partialOnly = await getOpportunities(userA, { limit: 100, minConfidence: "partial" });
    const partialItem = partialOnly.items.find((i) => i.itemId === PARTIAL);
    expect(partialItem).toBeDefined();
    expect(partialItem!.dataConfidence).toBe("partial");
    expect(partialItem!.opportunityScore).toBe(59); // coverage 10/30 → partial cap

    const overflowAnalysis = await getItemAnalysis(userA, OVERFLOW);
    expect(overflowAnalysis.gatesPassed).toBe(true);
    expect(overflowAnalysis.theoreticalNetPct).toBeNull();
    const completeOnly = await getOpportunities(userA, { limit: 100, minConfidence: "complete" });
    expect(completeOnly.items.map((i) => i.itemId)).not.toContain(PARTIAL);
    expect(completeOnly.items.map((i) => i.itemId)).toContain(STRONG);

    // Margin sort: DIPPER (90%) > PARTIAL (58%) > STRONG (18.75%) > overflow items (null → sentinel).
    // Page boundary lands on a null-margin item — the old -Infinity cursor
    // encoded to JSON null and page 2 would 400; the sentinel must survive.
    // q:"Deal" scopes the global catalog scan to this suite's own fixtures
    // (all named "Deal …") so parallel suites' gated items (e.g. companion
    // STRONG) cannot shift the page boundary — test isolation, assertions
    // unchanged.
    const page1 = await getOpportunities(userA, { limit: 4, sort: "margin", q: "Deal" });
    expect(page1.items).toHaveLength(4);
    expect(page1.items[3]!.theoreticalNetPct).toBeNull();
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await getOpportunities(userA, { limit: 50, sort: "margin", q: "Deal", cursor: page1.nextCursor! });
    expect(page2.items.map((i) => i.itemId)).toEqual([OVERFLOW2]);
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
    expect(overview.topSignals.map((s) => s.itemId)).toContain(STRONG);
    expect(overview.topSignals[0]!.opportunityScore).toBeGreaterThan(0);
  });

  // 2.15.2 P1-1 remediation: coverage buckets count distinct UTC days within
  // the trailing 30d window only (never all-time). Delta assertions keep each
  // case independent of items seeded by earlier tests in this suite.
  it("P1-1 buckets: snapshots within the last 30d count toward >=7 and >=14", async () => {
    const RECENT7 = 989_101;
    const RECENT14 = 989_102;
    for (const id of [RECENT7, RECENT14]) { await clearItem(id); await upsertCatalog(id, `P1 Recent ${id}`, 1000n); }
    const r7 = await bucketDelta(async () => {
      await seedSnapshots(RECENT7, Array.from({ length: 7 }, (_, i) => [i, 1000n] as const));
    });
    expect(r7.d7).toBe(1);
    expect(r7.d14).toBe(0);
    const r14 = await bucketDelta(async () => {
      await seedSnapshots(RECENT14, Array.from({ length: 14 }, (_, i) => [i, 1000n] as const));
    });
    expect(r14.d7).toBe(1);
    expect(r14.d14).toBe(1);
    await cleanupItem(RECENT7);
    await cleanupItem(RECENT14);
  });

  it("P1-1 buckets: snapshots only older than 30d never count (8 old distinct days)", async () => {
    const OLDONLY = 989_103;
    await clearItem(OLDONLY);
    await upsertCatalog(OLDONLY, "P1 Old Only", 1000n);
    const r = await bucketDelta(async () => {
      await seedSnapshots(OLDONLY, Array.from({ length: 8 }, (_, i) => [60 + i, 1000n] as const));
    });
    expect(r.d7).toBe(0);
    expect(r.d14).toBe(0);
    await cleanupItem(OLDONLY);
  });

  it("P1-1 buckets: old + recent combination counts recent window only", async () => {
    const COMBO = 989_104;
    await clearItem(COMBO);
    await upsertCatalog(COMBO, "P1 Combo", 1000n);
    const r = await bucketDelta(async () => {
      await seedSnapshots(COMBO, [
        ...Array.from({ length: 8 }, (_, i) => [40 + i, 1000n] as const),
        ...Array.from({ length: 7 }, (_, i) => [i, 1000n] as const),
      ]);
    });
    // 8 old + 7 recent = 7 distinct days in-window: crosses >=7, not >=14.
    expect(r.d7).toBe(1);
    expect(r.d14).toBe(0);
    await cleanupItem(COMBO);
  });

  it("P1-1 buckets: 8 old distinct days + 1 recent day do not cross >=7", async () => {
    const OLDPLUS1 = 989_105;
    await clearItem(OLDPLUS1);
    await upsertCatalog(OLDPLUS1, "P1 Old Plus One", 1000n);
    const r = await bucketDelta(async () => {
      await seedSnapshots(OLDPLUS1, [
        ...Array.from({ length: 8 }, (_, i) => [60 + i, 1000n] as const),
        [0, 1000n] as const,
      ]);
    });
    expect(r.d7).toBe(0);
    expect(r.d14).toBe(0);
    await cleanupItem(OLDPLUS1);
  });

  it("P1-1 buckets: exact 30d boundary — just inside counts, just outside does not", async () => {
    const INSIDE = 989_106;
    const OUTSIDE = 989_107;
    for (const id of [INSIDE, OUTSIDE]) { await clearItem(id); await upsertCatalog(id, `P1 Boundary ${id}`, 1000n); }
    const sixRecent: readonly (readonly [number, bigint])[] = [[1, 1000n], [2, 1000n], [3, 1000n], [4, 1000n], [5, 1000n], [6, 1000n]];
    const inside = await bucketDelta(async () => {
      await seedSnapshots(INSIDE, sixRecent);
      // 5s inside the trailing-30d boundary (service computes its own nowSec
      // moments later; the 5s margin keeps the assertion deterministic).
      await seedSnapshotsAt(INSIDE, [new Date(Date.now() - 30 * DAY_MS + 5_000)]);
    });
    expect(inside.d7).toBe(1);
    const outside = await bucketDelta(async () => {
      await seedSnapshots(OUTSIDE, sixRecent);
      await seedSnapshotsAt(OUTSIDE, [new Date(Date.now() - 30 * DAY_MS - 5_000)]);
    });
    expect(outside.d7).toBe(0);
    await cleanupItem(INSIDE);
    await cleanupItem(OUTSIDE);
  });

  it("P1-1 buckets: UTC midnight straddle counts two distinct UTC days", async () => {
    const UTCPAIR = 989_108;
    await clearItem(UTCPAIR);
    await upsertCatalog(UTCPAIR, "P1 Utc Pair", 1000n);
    const now = new Date();
    const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const r = await bucketDelta(async () => {
      await seedSnapshots(UTCPAIR, [[7, 1000n], [6, 1000n], [5, 1000n], [4, 1000n], [3, 1000n]]);
      await seedSnapshotsAt(UTCPAIR, [new Date(utcMidnight - 60_000), new Date(utcMidnight + 60_000)]);
    });
    // 5 distinct days + the two UTC days straddling midnight = 7 distinct days.
    expect(r.d7).toBe(1);
    await cleanupItem(UTCPAIR);
  });

  it("P1-1 buckets: multiple snapshots on the same UTC day cannot inflate distinct days", async () => {
    const SAMEDAY = 989_109;
    await clearItem(SAMEDAY);
    await upsertCatalog(SAMEDAY, "P1 Same Day", 1000n);
    // DB invariant @@unique([itemId, observedDay]) makes a second snapshot on
    // the same UTC day impossible; distinct-day counting therefore rests on
    // that invariant plus COUNT(DISTINCT observedDay) in the bucket SQL.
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
    const ov = await getMarketOverview(userA);
    // Still exactly 6 distinct days from this item: it must not cross >=7.
    const probe = await bucketDelta(async () => {
      await seedSnapshots(SAMEDAY, [[0, 1000n]]);
    });
    expect(probe.d7).toBe(1); // the 7th DISTINCT day (today) crosses the bucket
    expect(ov.coverage.itemsWith7DistinctDays).toBeGreaterThanOrEqual(0);
    await cleanupItem(SAMEDAY);
  });

  it("P1-1 buckets: empty snapshot history for an item counts nowhere", async () => {
    const EMPTY = 989_110;
    await clearItem(EMPTY);
    await upsertCatalog(EMPTY, "P1 Empty", 1000n);
    const before = await getMarketOverview(userA);
    const after = await getMarketOverview(userA);
    expect(after.coverage.itemsWith7DistinctDays).toBe(before.coverage.itemsWith7DistinctDays);
    expect(after.coverage.itemsWith14DistinctDays).toBe(before.coverage.itemsWith14DistinctDays);
    expect(after.topMovers7d.map((m) => m.itemId)).not.toContain(EMPTY);
    expect(after.topSignals.map((s) => s.itemId)).not.toContain(EMPTY);
    await cleanupItem(EMPTY);
  });

  it("opportunities: q filter, deviation sort order, and cursor paging over two strong items", async () => {
    const DIP2 = 980_005;
    const strongSeries: readonly (readonly [number, bigint])[] = [
      [29, 1000n], [27, 1020n], [25, 990n], [23, 1010n], [21, 1005n], [19, 995n], [17, 1000n], [15, 1015n],
      [13, 985n], [11, 1000n], [9, 1010n], [8, 990n], [5, 1000n], [3, 1005n], [1, 995n], [0, 1000n],
    ];
    await clearItem(DIP2);
    await upsertCatalog(DIP2, "Deal Dipper", 500n);
    await seedSnapshots(DIP2, strongSeries);
    try {
      const byDeviation = await getOpportunities(userA, { limit: 50, sort: "deviation" });
      const idxDip = byDeviation.items.findIndex((i) => i.itemId === DIP2);
      const idxStrong = byDeviation.items.findIndex((i) => i.itemId === STRONG);
      expect(idxDip).toBeGreaterThanOrEqual(0);
      expect(idxStrong).toBeGreaterThanOrEqual(0);
      expect(idxDip).toBeLessThan(idxStrong); // −50% deviation sorts before −20%

      const searched = await getOpportunities(userA, { limit: 50, q: "Dipper" });
      expect(searched.items.map((i) => i.itemId)).toEqual([DIP2]);

      const page1 = await getOpportunities(userA, { limit: 1, sort: "deviation" });
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await getOpportunities(userA, { limit: 50, sort: "deviation", cursor: page1.nextCursor! });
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
    const byMargin = await getOpportunities(userA, { limit: 50, sort: "margin" });
    const marginItems = byMargin.items.filter((i) => i.itemId === STRONG || i.itemId === 980_005);
    expect(marginItems).toHaveLength(2);
    expect(marginItems[0]!.itemId).toBe(980_005); // theoretical ≈ +90% vs STRONG ≈ +18.75%
    expect(marginItems[0]!.theoreticalNetPct!).toBeGreaterThan(marginItems[1]!.theoreticalNetPct!);

    const byFreshness = await getOpportunities(userA, { limit: 50, sort: "freshness" });
    const freshItems = byFreshness.items.filter((i) => i.itemId === STRONG || i.itemId === 980_005);
    expect(freshItems).toHaveLength(2);
    expect(new Set(freshItems.map((i) => i.itemId))).toEqual(new Set([STRONG, 980_005]));
    // Descending freshness (ties broken by itemId — both seeds can share a
    // second, so assert the ordering property, not a fragile identity).
    expect(freshItems[0]!.lastObservedAt!).toBeGreaterThanOrEqual(freshItems[1]!.lastObservedAt!);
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
