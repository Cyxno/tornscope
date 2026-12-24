import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient, upsertCatalogEntries } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches, getOpportunities, getItemAnalysis } from "../src/services/dealFinder.js";
import { getIntelligenceDashboard } from "../src/services/tradingIntelligence.js";
import { createPriceTarget, createTransaction, createWatchlistItem } from "../src/services/trading.js";

/**
 * 2.18.0 Trading Intelligence — DB-backed service + HTTP contract suite.
 * Uses reserved catalog ids 987xxx (disjoint from deal-finder 980xxx,
 * companion 982xxx, perf 984000..985500, truncation 986000..986501 and
 * P1-1 989xxx ranges) because all suites share one test database in parallel.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const DAY_MS = 86_400_000;
const BASE = 987_000;
const DIP = BASE + 1;
const ZERO_CIRC = BASE + 2;
const STALE = BASE + 3;
let userA = "";
let userB = "";

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

async function seedItem(itemId: number, name: string, price: bigint, circulation: bigint | null, series: readonly (readonly [number, bigint])[]) {
  await db.tornItemCatalog.upsert({
    where: { itemId },
    create: { itemId, name, type: "Plushie", marketPrice: price, circulation },
    update: { name, type: "Plushie", marketPrice: price, circulation },
  });
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId } });
  const now = Date.now();
  await db.tornItemPriceSnapshot.createMany({
    data: series.map(([daysAgo, p]) => {
      const observedAt = new Date(now - daysAgo * DAY_MS);
      return {
        itemId,
        price: p,
        observedAt,
        observedDay: utcDay(observedAt),
        circulation,
        source: "torn_items_market_price",
        quality: "observed",
      };
    }),
  });
}

const strongSeries: readonly (readonly [number, bigint])[] = Array.from({ length: 24 }, (_, d) => [d, 1000n] as const);

beforeAll(async () => {
  if (!dbUrl) return;
  [userA, userB] = (
    await Promise.all([
      db.user.create({ data: { displayName: `ti-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
      db.user.create({ data: { displayName: `ti-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    ])
  ).map((u) => u.id);
  await seedFixtures();
});

async function seedFixtures() {
  await seedItem(DIP, "ZTIQ-Dip", 800n, 12_345n, strongSeries);
  await seedItem(ZERO_CIRC, "ZTIQ-ZeroCirculation", 700n, 0n, strongSeries);
  await seedItem(STALE, "ZTIQ-Stale", 500n, 999n, [[20, 1000n], [18, 1000n], [16, 1000n], [14, 1000n], [12, 1000n], [10, 1000n], [8, 1000n]]);
}

afterAll(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) if (id) await db.user.delete({ where: { id } }).catch(() => undefined);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.$disconnect();
});

beforeEach(async () => {
  clearDealFinderCaches();
  // No-op in normal runs (seeded once in beforeAll); re-seed only if a
  // parallel suite ever disturbs this file's reserved range.
  if (dbUrl) {
    const rows = await db.tornItemPriceSnapshot.count({ where: { itemId: { in: [DIP, ZERO_CIRC, STALE] } } });
    if (rows < 55) await seedFixtures();
  }
});

suite("2.18.0 circulation migration + opportunity intelligence", () => {
  it("persists real circulation on catalog and snapshot rows (nullable)", async () => {
    const cat = await db.tornItemCatalog.findUnique({ where: { itemId: DIP } });
    expect(cat?.circulation).toBe(12_345n);
    const snap = await db.tornItemPriceSnapshot.findFirst({ where: { itemId: DIP }, orderBy: { observedAt: "desc" } });
    expect(snap?.circulation).toBe(12_345n);
    const zero = await db.tornItemCatalog.findUnique({ where: { itemId: ZERO_CIRC } });
    expect(zero?.circulation).toBe(0n); // real zero, not unknown
  });

  it("catalog upsert writes circulation and COALESCE preserves it when a sync omits it", async () => {
    const id = BASE + 4;
    await upsertCatalogEntries(db, [{ itemId: id, name: "TI Upsert", type: "Plushie", marketPrice: 100n, circulation: 777n }]);
    expect((await db.tornItemCatalog.findUnique({ where: { itemId: id } }))?.circulation).toBe(777n);
    await upsertCatalogEntries(db, [{ itemId: id, name: "TI Upsert", type: "Plushie", marketPrice: 100n, circulation: null }]);
    expect((await db.tornItemCatalog.findUnique({ where: { itemId: id } }))?.circulation).toBe(777n);
    await db.tornItemCatalog.delete({ where: { itemId: id } });
  });

  it("enriches gated opportunities with explainable factors and observed economics", async () => {
    const { items } = await getOpportunities(userA, { q: "ZTIQ", limit: 50 });
    const dip = items.find((i) => i.itemId === DIP)!;
    expect(dip).toBeDefined();
    expect(items.find((i) => i.itemId === STALE)).toBeUndefined();
    const intel = dip.intelligence!;
    expect(intel).toBeDefined();
    expect(intel.scoreVersion).toBe("2.18.0");
    expect(intel.score).not.toBeNull();
    expect(intel.factors).toHaveLength(8);
    expect(intel.factors.reduce((s, f) => s + f.max, 0)).toBe(100);
    expect(intel.economics!.buyPrice).toBe(800);
    expect(intel.economics!.expectedSellPrice).toBe(1000);
    expect(intel.economics!.saleFee).toBe(50);
    expect(intel.economics!.netProfit).toBe(150);
    expect(intel.liquidityEvidence.circulationObserved).toBe(12_345);
    expect(intel.liquidityEvidence.circulationSource).toBe("torn_items_market_price");
    expect(intel.provenance.figures).toBe("estimated");
    expect(intel.freshness.status).toBe("fresh");

    const zero = items.find((i) => i.itemId === ZERO_CIRC)!.intelligence;
    expect(zero.liquidityEvidence.circulationObserved).toBe(0);
    expect(zero.liquidityEvidence.tier).toBe("unknown");
  });

  it("applies net-profit / ROI filters, channel & quantity assumptions and v2 sorts", async () => {
    const high = await getOpportunities(userA, { q: "ZTIQ", minNetProfit: 1000, quantity: 10, channel: "item_market", limit: 50 });
    expect(high.items.some((i) => i.itemId === DIP)).toBe(true); // 150 * 10 = 1500
    expect(high.items.every((i) => (i.intelligence!.economics!.netProfit ?? -Infinity) >= 1000)).toBe(true);

    const highRoi = await getOpportunities(userA, { q: "ZTIQ", minRoiPct: 30, limit: 50 });
    expect(highRoi.items.every((i) => (i.intelligence!.economics!.roiPct ?? -Infinity) >= 30)).toBe(true);

    const byNet = await getOpportunities(userA, { q: "ZTIQ", sort: "netProfit", quantity: 5, limit: 50 });
    const nets = byNet.items.map((i) => i.intelligence?.economics?.netProfit ?? -Infinity);
    expect(nets.some((v) => Number.isFinite(v))).toBe(true);
    expect(nets).toEqual([...nets].sort((a, b) => b - a));
    const byRoi = await getOpportunities(userA, { q: "ZTIQ", sort: "roi", limit: 50 });
    const rois = byRoi.items.map((i) => i.intelligence?.economics?.roiPct ?? -Infinity);
    expect(rois.some((v) => Number.isFinite(v))).toBe(true);
    expect(rois).toEqual([...rois].sort((a, b) => b - a));
  });

  it("enriches item analysis with the same intelligence block", async () => {
    const a = await getItemAnalysis(userA, DIP);
    expect(a.intelligence?.scoreVersion).toBe("2.18.0");
    expect(a.intelligence?.economics?.netProfit).toBe(150);
  });
});

suite("2.18.0 Intelligence Dashboard", () => {
  it("aggregates leaderboards, market activity, watchlist/targets and portfolio exposure with user isolation", async () => {
    await createWatchlistItem(userA, { itemId: DIP });
    await createPriceTarget(userA, { itemId: DIP, direction: "below", thresholdPrice: 900 });
    await createTransaction(userA, { type: "buy", itemId: DIP, quantity: 2, unitPrice: 900 });

    clearDealFinderCaches();
    const dash = await getIntelligenceDashboard(userA, { sellPriceBasis: "median_30d" });
    expect(dash.disclosures.gatedOpportunityCount).toBeGreaterThanOrEqual(2);
    expect(dash.topByScore.length).toBeGreaterThan(0);
    expect(dash.topByRoi.length).toBeGreaterThan(0);
    expect(dash.topByNetProfit.length).toBeGreaterThan(0);
    expect(dash.topByScore.every((r) => r.intelligence.score != null)).toBe(true);
    expect(dash.watchlistOpportunities.some((r) => r.itemId === DIP)).toBe(true);
    expect(dash.targetSummary.enabled).toBe(1);
    expect(dash.targetSummary.satisfiedNow).toBe(1);
    expect(dash.portfolioExposure.overlappingPositions).toBe(1);
    expect(dash.portfolioExposure.overlappingInvested).toBe(1800);
    expect(dash.portfolioExposure.overlappingMarketValue).toBe(1600);
    expect(dash.disclosures.notes.join(" ")).toContain("fees are not published in the Torn API");
    expect(dash.feeAssumptionNote).toContain("5%");

    // Other profile sees no watchlist/target/position exposure.
    const other = await getIntelligenceDashboard(userB);
    expect(other.watchlistOpportunities).toHaveLength(0);
    expect(other.targetSummary.enabled).toBe(0);
    expect(other.portfolioExposure.overlappingPositions).toBe(0);
    expect(other.portfolioExposure.totalHeldPositions).toBe(0);
  });

  it("honors channel/quantity/sell-price-basis options deterministically", async () => {
    const a = await getIntelligenceDashboard(userA, { channel: "bazaar", quantity: 3, sellPriceBasis: "median_30d" });
    const b = await getIntelligenceDashboard(userA, { channel: "bazaar", quantity: 3, sellPriceBasis: "median_30d" });
    const c = await getIntelligenceDashboard(userA, { channel: "item_market", quantity: 3, sellPriceBasis: "median_30d" });
    // Watchlist opportunities are scoped to this profile's items, so the
    // assertion is independent of other suites' concurrent catalog seeds.
    // Exclude wall-clock freshness evidence ("N seconds old"), which can
    // tick between two otherwise identical calls; economics and scores are exact.
    const stable = (rows: typeof a.watchlistOpportunities) =>
      rows.map((r) => ({
        itemId: r.itemId,
        score: r.intelligence.score,
        netProfit: r.intelligence.economics?.netProfit ?? null,
        roiPct: r.intelligence.economics?.roiPct ?? null,
      }));
    expect(stable(a.watchlistOpportunities)).toEqual(stable(b.watchlistOpportunities));
    const dipA = a.watchlistOpportunities.find((r) => r.itemId === DIP)!.intelligence.economics!;
    const dipC = c.watchlistOpportunities.find((r) => r.itemId === DIP)!.intelligence.economics!;
    expect(dipA.netProfit).toBe(600); // (1000 - 800) * 3, 0% bazaar fee
    expect(dipC.netProfit).toBe(450); // 600 - floor(3000*5%) = 600 - 150
    expect(dipA.feeAssumptionNote).toContain("0%");
  });
});

suite("2.18.0 HTTP route contract", () => {
  it("isolates a fresh guest session, rejects invalid query params and serves session dashboard", async () => {
    clearDealFinderCaches();
    const app = await buildServer();
    try {
      // Open-access instance: the preHandler auto-mints an isolated guest
      // profile, so an anonymous request is session-scoped to a new profile.
      const anon = await app.inject({ method: "GET", url: "/api/trading/intelligence/dashboard", headers: { "x-forwarded-for": `10.9.1.${randomBytes(1)[0]! % 200 + 2}` } });
      expect(anon.statusCode).toBe(200);
      const anonBody = anon.json<{ targetSummary: { enabled: number }; portfolioExposure: { overlappingPositions: number; totalHeldPositions: number } }>();
      expect(anonBody.targetSummary.enabled).toBe(0);
      expect(anonBody.portfolioExposure.overlappingPositions).toBe(0);

      const boot = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": `10.9.2.${randomBytes(1)[0]! % 200 + 2}` } });
      const cookies = boot.headers["set-cookie"];
      const first = Array.isArray(cookies) ? cookies[0] : (cookies as string | undefined);
      const cookie = first?.split(";")[0];
      expect(cookie).toBeDefined();

      const bad = await app.inject({ method: "GET", url: "/api/trading/intelligence/dashboard?channel=bogus", headers: { cookie } });
      expect(bad.statusCode).toBe(400);

      const ok = await app.inject({ method: "GET", url: "/api/trading/intelligence/dashboard?channel=bazaar&quantity=2", headers: { cookie } });
      expect(ok.statusCode).toBe(200);
      const body = ok.json<{ disclosures: { gatedOpportunityCount: number }; feeAssumptionNote: string }>();
      expect(body.disclosures.gatedOpportunityCount).toBeGreaterThanOrEqual(0);
      expect(body.feeAssumptionNote).toContain("0%");

      const opps = await app.inject({ method: "GET", url: "/api/trading/deals/opportunities?q=ZTIQ&minNetProfit=500&quantity=2&sort=netProfit", headers: { cookie } });
      expect(opps.statusCode).toBe(200);
      const o = opps.json<{ items: Array<{ intelligence?: { economics?: { netProfit: number | null } } }> }>();
      expect(o.items.length, `unexpected opportunities response: ${JSON.stringify(o)}`).toBeGreaterThan(0);
      expect(o.items.every((i) => (i.intelligence?.economics?.netProfit ?? -Infinity) >= 500)).toBe(true);
    } finally {
      await app.close();
    }
  });
});
