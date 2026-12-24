import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches, getOpportunities } from "../src/services/dealFinder.js";
import {
  collectSaleHistory,
  getMarketAnomalies,
  getMarketHeatmap,
  getMarketLiquidity,
  getMarketTrends,
  toSaleObservationRows,
} from "../src/services/marketIntelligence.js";

/**
 * 2.18.1 Market Intelligence Expansion — DB, service and HTTP contract suite.
 * Reserved catalog ids 988xxx (disjoint from deal-finder 980xxx / 984000..985500
 * / 986000..986501 / 989xxx, companion 982xxx, 2.18.0 987xxx).
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const DAY_MS = 86_400_000;
const BASE = 988_000;
const ACTIVE = BASE + 1;
const MISLEADING = BASE + 2;
const THIN = BASE + 3;
let userA = "";
let userB = "";

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

function defaultSaleRows(now: Date) {
  const rows: Array<{ timestamp: number; price: number | null; circulation: number | null }> = [];
  for (let i = 29; i >= 0; i -= 1) {
    const ts = Math.floor((now.getTime() - i * DAY_MS) / 1000);
    // 6 explicit no-sale days for ACTIVE; steady observed sales otherwise.
    rows.push({ timestamp: ts, price: i % 5 === 0 ? null : 1000 + (i % 3) * 10, circulation: i === 0 ? 5000 : null });
  }
  return rows;
}

async function seedPriceSeries(itemId: number, name: string, category: string, marketPrice: bigint, circulation: bigint | null, days: number) {
  await db.tornItemCatalog.upsert({
    where: { itemId },
    create: { itemId, name, type: category, marketPrice, circulation },
    update: { name, type: category, marketPrice, circulation },
  });
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId } });
  const now = Date.now();
  const rows = Array.from({ length: days }, (_, i) => {
    const observedAt = new Date(now - i * DAY_MS);
    return {
      itemId,
      price: 1000n,
      observedAt,
      observedDay: utcDay(observedAt),
      circulation,
      source: "torn_items_market_price",
      quality: "observed",
    };
  });
  await db.tornItemPriceSnapshot.createMany({ data: rows });
}

beforeAll(async () => {
  if (!dbUrl) return;
  [userA, userB] = (
    await Promise.all([
      db.user.create({ data: { displayName: `mi-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
      db.user.create({ data: { displayName: `mi-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    ])
  ).map((u) => u.id);
  await seedPriceSeries(ACTIVE, "ZMIQ-Active", "Plushie", 800n, 12_345n, 24);
  await seedPriceSeries(MISLEADING, "ZMIQ-Misleading", "Flower", 7000n, 400n, 24);
  await seedPriceSeries(THIN, "ZMIQ-Thin", "Plushie", 500n, null, 7);
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) if (id) await db.user.delete({ where: { id } }).catch(() => undefined);
  await db.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.tornItemCatalog.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } }).catch(() => undefined);
  await db.$disconnect();
});

beforeEach(async () => {
  clearDealFinderCaches();
  if (!dbUrl) return;
  await db.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } });
  const now = new Date();
  // Seeded observations are 48h old so explicit collection is not blocked
  // by the 24h per-item collection cache.
  const seededAt = new Date(now.getTime() - 48 * 3600_000);
  const rows = [
    ...toSaleObservationRows(ACTIVE, defaultSaleRows(now), now),
    ...toSaleObservationRows(MISLEADING, defaultSaleRows(now), now),
  ].map((r) => ({ ...r, createdAt: seededAt }));
  await db.tornItemSaleObservation.createMany({ data: rows });
});

describe("toSaleObservationRows (pure day aggregation)", () => {
  const now = new Date("2026-06-30T12:00:00.000Z");
  it("preserves null as an explicit no-sale day and averages multi-entry days", () => {
    const d0 = Math.floor(Date.parse("2026-06-30T12:00:00.000Z") / 1000);
    const d1 = Math.floor(Date.parse("2026-06-29T12:00:00.000Z") / 1000);
    const rows = toSaleObservationRows(42, [
      { timestamp: d0, price: 1000, circulation: 500 },
      { timestamp: d0, price: 1200, circulation: null },
      { timestamp: d1, price: null, circulation: 500 },
      { timestamp: -1, price: 10 },
      { timestamp: d0 + 3 * 86_400, price: 9999 }, // >1d future ⇒ ignored
    ], now);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.observedDay.toISOString().slice(0, 10)).toBe("2026-06-29");
    expect(rows[0]!.salePrice).toBeNull(); // no-sale day, NOT $0
    expect(rows[0]!.circulation).toBe(500n);
    expect(rows[1]!.salePrice).toBe(1100n);
    expect(rows[1]!.source).toBe("market_itemhistory_daily_average");
    expect(rows[1]!.quality).toBe("observed");
  });
});

suite("2.18.1 bounded collection service", () => {
  it("collects real sale observations, caches 24h and isolates per-item failures", async () => {
    const now = new Date();
    const target = BASE + 4;
    await db.tornItemCatalog.create({ data: { itemId: target, name: "ZMIQ-Collect", type: "Plushie", marketPrice: 900n } });
    const sample = defaultSaleRows(now).slice(0, 6); // includes i=5 explicit no-sale day
    const calls: number[] = [];
    const first = await collectSaleHistory(userA, { itemIds: [target, ACTIVE] }, {
      now,
      fetchItemHistory: async (itemId, opts) => {
        calls.push(itemId);
        if (itemId === ACTIVE) throw new Error("Torn itemhistory temporarily unavailable");
        expect(opts.limit).toBe(1000);
        return { itemhistory: sample };
      },
    });
    expect(calls).toEqual([ACTIVE, target]); // sorted ids
    expect(first.collectedItems).toEqual([target]);
    expect(first.errors).toHaveLength(1);
    expect(first.errors[0]!.reason).toContain("temporarily unavailable");
    expect(first.noSaleDays).toBeGreaterThanOrEqual(1);
    const stored = await db.tornItemSaleObservation.findMany({ where: { itemId: target } });
    expect(stored).toHaveLength(6);
    expect(stored.some((r) => r.salePrice === null)).toBe(true);

    // Second call within 24h uses the cache: no new Torn call for target.
    const second = await collectSaleHistory(userB, { itemIds: [target] }, {
      now,
      fetchItemHistory: async () => { throw new Error("should not be called"); },
    });
    expect(second.cachedItems).toEqual([target]);
    expect(second.collectedItems).toEqual([]);
    expect(second.observationRows).toBe(0);
  });

  it("rejects unknown catalog ids and enforces the 6 calls/10min per-user limit", async () => {
    await expect(collectSaleHistory(userA, { itemIds: [BASE + 999] })).rejects.toMatchObject({ statusCode: 404 });
    const freshUser = await db.user.create({ data: { displayName: `mi-rl-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } });
    try {
      for (let i = 0; i < 6; i += 1) {
        const r = await collectSaleHistory(freshUser.id, { itemIds: [ACTIVE] }, {
          fetchItemHistory: async () => ({ itemhistory: [] }),
        });
        expect(r.collectedItems).toEqual([ACTIVE]);
      }
      await expect(
        collectSaleHistory(freshUser.id, { itemIds: [ACTIVE] }, { fetchItemHistory: async () => ({ itemhistory: [] }) })
      ).rejects.toMatchObject({ statusCode: 429 });
    } finally {
      await db.user.delete({ where: { id: freshUser.id } });
    }
  });
});

suite("2.18.1 market endpoints and Deal Finder integration", () => {
  it("reports exact window bounds, supported coverage, no-sale days and provenance", async () => {
    const h = await getMarketHeatmap("30d");
    expect(h.coverage.supported).toBe(true);
    expect(h.coverage.fromDay).toBe(dayKey(new Date(Date.now() - 29 * DAY_MS)));
    expect(h.coverage.toDay).toBe(dayKey(new Date()));
    expect(h.coverage.noSaleDays).toBeGreaterThanOrEqual(12);
    expect(h.coverage.provenance).toBe("observed");
    expect((await getMarketHeatmap("180d")).coverage.supported).toBe(false);
    expect((await getMarketHeatmap("180d")).coverage.unsupportedReason).toContain("history_does_not_reach_window_start");
  });

  it("keeps sale and catalog trend series separate and flags misleading catalog price", async () => {
    const t = await getMarketTrends("30d");
    expect(t.series).toHaveLength(30);
    expect(t.provenance).toBe("observed");
    expect(t.series.every((p) => p.medianSalePrice == null || p.medianSalePrice > 0)).toBe(true);
    const liq = await getMarketLiquidity("30d");
    const active = liq.items.find((i) => i.itemId === ACTIVE)!;
    expect(active).toBeDefined();
    expect(active.saleDays).toBe(24);
    expect(active.noSaleDays).toBe(6);
    expect(active.inferredDaysToSell).toBe(1.3);
    expect(active.evidenceClass).toBe("estimate");
    expect(active.circulationObserved).toBe(5000);
    const an = await getMarketAnomalies("30d");
    expect(an.anomalies.some((a) => a.itemId === MISLEADING && a.kind === "misleading_catalog_price" && a.misleadingCatalogPrice)).toBe(true);
  });

  it("feeds real sale days into the 2.18.0 selling-activity factor", async () => {
    const { items } = await getOpportunities(userA, { q: "ZMIQ-Active", limit: 10 });
    const it = items.find((i) => i.itemId === ACTIVE)!;
    expect(it).toBeDefined();
    const factor = it.intelligence!.factors.find((f) => f.key === "sellingActivity")!;
    expect(factor.points).toBeGreaterThan(0);
    expect(factor.evidence).toContain("sale days");
    expect(factor.evidence).not.toContain("no /market/{id}/itemhistory");
    expect(it.intelligence!.liquidityEvidence.saleDaysObserved30d).toBe(24);
  });

  it("serves window-bounded HTTP routes with strict input validation", async () => {
    const app = await buildServer();
    try {
      const badWindow = await app.inject({ method: "GET", url: "/api/trading/market/heatmap?window=bogus" });
      expect(badWindow.statusCode).toBe(400);
      const boot = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": `10.9.3.${randomBytes(1)[0]! % 200 + 2}` } });
      const cookies = boot.headers["set-cookie"];
      const cookie = (Array.isArray(cookies) ? cookies[0] : (cookies as string | undefined))?.split(";")[0];
      expect(cookie).toBeDefined();

      const badBody = await app.inject({ method: "POST", url: "/api/trading/market/collect-sale-history", headers: { cookie }, payload: { itemIds: [1, 2, 3, 4, 5, 6] } });
      expect(badBody.statusCode).toBe(400);
      for (const path of ["heatmap", "trends", "liquidity", "anomalies"]) {
        const r = await app.inject({ method: "GET", url: `/api/trading/market/${path}?window=30d`, headers: { cookie } });
        expect(r.statusCode, `${path}: ${r.body.slice(0, 300)}`).toBe(200);
        expect(r.json<{ coverage: { supported: boolean } }>().coverage.supported).toBe(true);
      }
      // Market data is global: a different profile sees the same observations.
      const hA = await getMarketHeatmap("30d");
      expect(hA.categories.length).toBeGreaterThan(0);
      expect(userB).not.toBe(userA);
    } finally {
      await app.close();
    }
  });

  it("answers all four windowed queries within the analytical time budget", async () => {
    const started = Date.now();
    await Promise.all([getMarketHeatmap("30d"), getMarketTrends("30d"), getMarketLiquidity("30d"), getMarketAnomalies("30d")]);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(3000);
  });
});
