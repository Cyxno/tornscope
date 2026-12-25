import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient, Prisma } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches, getOpportunities } from "../src/services/dealFinder.js";
import {
  MAX_OBSERVATION_ROWS,
  MAX_SNAPSHOT_ROWS,
  collectSaleHistory,
  getMarketAnomalies,
  getMarketExpansion,
  getMarketHeatmap,
  getMarketLiquidity,
  getMarketTrends,
  loadMarketInputs,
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
    const nowSec = Math.floor(Date.now() / 1000);
    // Sale observations are global and other parallel suites seed rows in
    // their own reserved item ranges. Observe only this suite's block through
    // a scoped read wrapper inside ONE repeatable-read transaction: no global
    // deleteMany (which locked and deadlocked against parallel writers) and
    // no mutation of another suite's rows.
    await db.$transaction(async (tx) => {
      const inBlock = { itemId: { gte: BASE, lt: BASE + 1000 } };
      const scopedDb = {
        tornItemCatalog: {
          findMany: (args: Prisma.TornItemCatalogFindManyArgs = {}) =>
            tx.tornItemCatalog.findMany({ ...args, where: { AND: [args.where ?? {}, inBlock] } }),
        },
        tornItemSaleObservation: {
          findMany: (args: Prisma.TornItemSaleObservationFindManyArgs = {}) =>
            tx.tornItemSaleObservation.findMany({ ...args, where: { AND: [args.where ?? {}, inBlock] } }),
        },
        tornItemPriceSnapshot: {
          findMany: (args: Prisma.TornItemPriceSnapshotFindManyArgs = {}) =>
            tx.tornItemPriceSnapshot.findMany({ ...args, where: { AND: [args.where ?? {}, inBlock] } }),
        },
      } as unknown as Prisma.TransactionClient;
      const deps = { db: scopedDb, nowSec };
      const h = await getMarketHeatmap("30d", deps);
      expect(h.coverage.supported).toBe(true);
      expect(h.coverage.fromDay).toBe(dayKey(new Date(nowSec * 1000 - 29 * DAY_MS)));
      expect(h.coverage.toDay).toBe(dayKey(new Date(nowSec * 1000)));
      expect(h.coverage.noSaleDays).toBeGreaterThanOrEqual(12);
      expect(h.coverage.provenance).toBe("observed");
      const h180 = await getMarketHeatmap("180d", deps);
      expect(h180.coverage.supported).toBe(false);
      expect(h180.coverage.unsupportedReason).toContain("history_does_not_reach_window_start");
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 30_000,
      maxWait: 15_000,
    });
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

suite("2.18.5 deterministic, disclosed market truncation", () => {
  // Reserved disjoint blocks: 960000..961999 (low-circulation catalog fillers),
  // 988100..988115 (low item IDs, low circulation, OLD days),
  // 988200..988413 (high item IDs, high circulation, RECENT full window).
  const FILLER_BASE = 960_000;
  const FILLER_COUNT = 2001;
  const LOW_START = BASE + 100;
  const LOW_COUNT = 16;
  const HIGH_START = BASE + 200;
  const HIGH_COUNT = 214;
  const DAYS = 181;

  const batchCreate = async <T>(rows: T[], insert: (chunk: T[]) => Promise<unknown>) => {
    for (let i = 0; i < rows.length; i += 5000) await insert(rows.slice(i, i + 5000));
  };

  it("exceeds all three caps with relevance-ordered selection, no low-ID bias, determinism and disclosures", async () => {
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    const utcDays = Array.from({ length: DAYS }, (_, i) => utcDay(new Date(now - i * DAY_MS)));
    const lowIds = Array.from({ length: LOW_COUNT }, (_, i) => LOW_START + i);
    const highIds = Array.from({ length: HIGH_COUNT }, (_, i) => HIGH_START + i);
    const allIds = [...lowIds, ...highIds];
    const saleRows: Array<{ itemId: number; observedDay: Date; observedAt: Date; salePrice: bigint; circulation: bigint; source: string; quality: string }> = [];
    const snapRows: Array<{ itemId: number; observedDay: Date; observedAt: Date; price: bigint; circulation: bigint; source: string; quality: string }> = [];
    for (const itemId of allIds) {
      const isLow = lowIds.includes(itemId);
      for (let d = 0; d < (isLow ? 81 : DAYS); d += 1) {
        // LOW items have only the oldest 81 distinct days; HIGH items cover the
        // whole window. Distinct intra-day timestamps remove tie ambiguity.
        const dayIdx = isLow ? 100 + d : d;
        const observedDay = utcDays[dayIdx]!;
        const observedAt = new Date(observedDay.getTime() + 12 * 3600_000 + itemId * 60_000);
        const circ = isLow ? 1n : 5000n;
        saleRows.push({ itemId, observedDay, observedAt, salePrice: 1000n, circulation: circ, source: "market_itemhistory_daily_average", quality: "observed" });
        snapRows.push({ itemId, observedDay, observedAt, price: 1000n, circulation: circ, source: "torn_items_market_price", quality: "observed" });
      }
    }
    expect(saleRows.length).toBe(LOW_COUNT * 81 + HIGH_COUNT * DAYS); // 40,030
    expect(saleRows.length).toBeGreaterThan(MAX_OBSERVATION_ROWS);
    expect(snapRows.length).toBeGreaterThan(MAX_SNAPSHOT_ROWS);
    const fillerCatalog = Array.from({ length: FILLER_COUNT }, (_, i) => ({
      itemId: FILLER_BASE + i,
      name: `ZMIQ-Filler-${i}`,
      type: "Plushie",
      marketPrice: 1n,
      circulation: 1n,
    }));

    // Market tables are global (not profile-scoped), so other parallel suites
    // may insert unrelated catalog/sale/snapshot rows at any moment. Run the
    // heavy fixtures, reads and cleanup inside ONE repeatable-read transaction:
    // our rows are invisible to other sessions until commit, the transaction
    // sees a single stable snapshot for both calls, and cleanup leaves no trace.
    await db.$transaction(async (tx) => {
      await batchCreate(
        [...fillerCatalog, ...allIds.map((itemId) => ({
          itemId,
          name: `ZMIQ-Cap-${itemId}`,
          type: "Plushie",
          marketPrice: lowIds.includes(itemId) ? 1n : 1000n,
          circulation: lowIds.includes(itemId) ? 1n : 5000n,
        }))],
        (chunk) => tx.tornItemCatalog.createMany({ data: chunk, skipDuplicates: true })
      );
      await batchCreate(saleRows, (chunk) => tx.tornItemSaleObservation.createMany({ data: chunk, skipDuplicates: true }));
      await batchCreate(snapRows, (chunk) => tx.tornItemPriceSnapshot.createMany({ data: chunk, skipDuplicates: true }));

      const a = await loadMarketInputs("180d", nowSec, tx);
      const b = await loadMarketInputs("180d", nowSec, tx);
      expect(a.truncation).toEqual(b.truncation);
      expect(a.truncation?.truncated).toBe(true);
      expect(a.truncation?.catalog).toMatchObject({ limit: 2000, returned: 2000, truncated: true });
      expect(a.truncation?.sales).toMatchObject({ limit: MAX_OBSERVATION_ROWS, returned: MAX_OBSERVATION_ROWS, truncated: true });
      expect(a.truncation?.snapshots).toMatchObject({ limit: MAX_SNAPSHOT_ROWS, returned: MAX_SNAPSHOT_ROWS, truncated: true });
      // Deterministic across repeated calls and multiple item IDs retained.
      expect([...a.salesByItem.entries()]).toEqual([...b.salesByItem.entries()]);
      expect([...a.catalogPricesByItem.entries()]).toEqual([...b.catalogPricesByItem.entries()]);
      expect(a.salesByItem.size).toBeGreaterThan(100);
      // Catalog relevance (circulation desc) beats low item IDs: high-ID
      // liquid items survive even with 2001 lower-ID filler rows present.
      expect(a.catalogByItem.has(HIGH_START)).toBe(true);
      expect(a.catalogByItem.has(LOW_START)).toBe(false);
      // Newest sale observations beat old low-ID rows.
      expect(a.salesByItem.has(HIGH_START)).toBe(true);
      expect(a.salesByItem.has(HIGH_START + 100)).toBe(true);
      expect(a.salesByItem.has(LOW_START)).toBe(false);
      expect(a.catalogPricesByItem.has(HIGH_START)).toBe(true);

      const [heatmap, trends, liquidity, anomalies] = await Promise.all([
        getMarketHeatmap("180d", { db: tx, nowSec }),
        getMarketTrends("180d", { db: tx, nowSec }),
        getMarketLiquidity("180d", 50, { db: tx, nowSec }),
        getMarketAnomalies("180d", { db: tx, nowSec }),
      ]);
      for (const res of [heatmap, trends, liquidity, anomalies]) {
        const notes = res.disclosures.join(" ");
        expect(notes).toContain("Catalog selection was truncated at 2000 items");
        expect(notes).toContain(`newest ${MAX_OBSERVATION_ROWS} rows`);
        expect(notes).toContain(`newest ${MAX_SNAPSHOT_ROWS} rows`);
        expect(notes).toContain("newest observedDay first");
      }
      const heatmap2 = await getMarketHeatmap("180d", { db: tx, nowSec });
      expect(heatmap2.disclosures).toEqual(heatmap.disclosures);
      expect(heatmap2.coverage).toEqual(heatmap.coverage);

      // Net-zero inside the transaction: other suites never observe these rows.
      await tx.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: LOW_START, lt: LOW_START + LOW_COUNT } } });
      await tx.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: LOW_START, lt: LOW_START + LOW_COUNT } } });
      await tx.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: HIGH_START, lt: HIGH_START + HIGH_COUNT } } });
      await tx.tornItemPriceSnapshot.deleteMany({ where: { itemId: { gte: HIGH_START, lt: HIGH_START + HIGH_COUNT } } });
      await tx.tornItemCatalog.deleteMany({ where: { itemId: { gte: FILLER_BASE, lt: FILLER_BASE + FILLER_COUNT } } });
      await tx.tornItemCatalog.deleteMany({ where: { itemId: { gte: LOW_START, lt: LOW_START + LOW_COUNT } } });
      await tx.tornItemCatalog.deleteMany({ where: { itemId: { gte: HIGH_START, lt: HIGH_START + HIGH_COUNT } } });
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 80_000,
      maxWait: 15_000,
    });
  }, 90_000);
});

suite("2.18.5 single-snapshot market expansion", () => {
  it("serves all four views from one DB snapshot and cuts DB reads from 12 to 3", async () => {
    const catalogFind = db.tornItemCatalog.findMany.bind(db.tornItemCatalog);
    const saleFind = db.tornItemSaleObservation.findMany.bind(db.tornItemSaleObservation);
    const snapFind = db.tornItemPriceSnapshot.findMany.bind(db.tornItemPriceSnapshot);
    const catalogSpy = vi.spyOn(db.tornItemCatalog, "findMany").mockImplementation((args) => catalogFind(args));
    const saleSpy = vi.spyOn(db.tornItemSaleObservation, "findMany").mockImplementation((args) => saleFind(args));
    const snapSpy = vi.spyOn(db.tornItemPriceSnapshot, "findMany").mockImplementation((args) => snapFind(args));
    const fixedNowSec = Math.floor(Date.now() / 1000);
    try {
      // 1) Query-count probe: the number of reads depends only on the code path,
      // never on global market row contents.
      await getMarketExpansion("30d", 50, { nowSec: fixedNowSec });
      const combinedReads = catalogSpy.mock.calls.length + saleSpy.mock.calls.length + snapSpy.mock.calls.length;
      expect([catalogSpy.mock.calls.length, saleSpy.mock.calls.length, snapSpy.mock.calls.length]).toEqual([1, 1, 1]);

      catalogSpy.mockClear();
      saleSpy.mockClear();
      snapSpy.mockClear();
      await Promise.all([
        getMarketHeatmap("30d", { nowSec: fixedNowSec }),
        getMarketTrends("30d", { nowSec: fixedNowSec }),
        getMarketLiquidity("30d", 50, { nowSec: fixedNowSec }),
        getMarketAnomalies("30d", { nowSec: fixedNowSec }),
      ]);
      const separateReads = catalogSpy.mock.calls.length + saleSpy.mock.calls.length + snapSpy.mock.calls.length;
      expect([catalogSpy.mock.calls.length, saleSpy.mock.calls.length, snapSpy.mock.calls.length]).toEqual([4, 4, 4]);

      expect(combinedReads).toBe(3);
      expect(separateReads).toBe(12);
      catalogSpy.mockClear();
      saleSpy.mockClear();
      snapSpy.mockClear();

      // 2) Payload parity: read both paths from ONE repeatable-read snapshot at
      // a fixed clock so unrelated parallel suites cannot change market rows or
      // cross a generatedAt second boundary between the two paths.
      await db.$transaction(async (tx) => {
        const deps = { db: tx, nowSec: fixedNowSec };
        const expansion = await getMarketExpansion("30d", 50, deps);
        const [heatmap, trends, liquidity, anomalies] = await Promise.all([
          getMarketHeatmap("30d", deps),
          getMarketTrends("30d", deps),
          getMarketLiquidity("30d", 50, deps),
          getMarketAnomalies("30d", deps),
        ]);
        expect(expansion.heatmap.generatedAt).toBe(expansion.trends.generatedAt);
        expect(expansion.heatmap.generatedAt).toBe(expansion.liquidity.generatedAt);
        expect(expansion.heatmap.generatedAt).toBe(expansion.anomalies.generatedAt);
        expect(expansion.heatmap).toEqual(heatmap);
        expect(expansion.trends).toEqual(trends);
        expect(expansion.liquidity).toEqual(liquidity);
        expect(expansion.anomalies).toEqual(anomalies);
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 30_000,
        maxWait: 15_000,
      });
    } finally {
      // Prisma's delegate proxy does not support clean spy restoration; leave
      // the pass-through spy in place (cleared) so every later test behaves
      // identically and no query counter leaks.
      catalogSpy.mockClear();
      saleSpy.mockClear();
      snapSpy.mockClear();
    }
  });

  it("exposes the combined endpoint over HTTP with strict window validation", async () => {
    const app = await buildServer();
    try {
      const boot = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": `10.9.4.${randomBytes(1)[0]! % 200 + 2}` } });
      const cookies = boot.headers["set-cookie"];
      const cookie = (Array.isArray(cookies) ? cookies[0] : (cookies as string | undefined))?.split(";")[0];
      expect(cookie).toBeDefined();
      const bad = await app.inject({ method: "GET", url: "/api/trading/market/expansion?window=bogus", headers: { cookie } });
      expect(bad.statusCode).toBe(400);
      const badItems = await app.inject({ method: "GET", url: "/api/trading/market/expansion?window=30d&items=999", headers: { cookie } });
      expect(badItems.statusCode).toBe(400);
      const ok = await app.inject({ method: "GET", url: "/api/trading/market/expansion?window=30d", headers: { cookie } });
      expect(ok.statusCode, ok.body.slice(0, 500)).toBe(200);
      const body = ok.json<{ heatmap: unknown; trends: unknown; liquidity: unknown; anomalies: unknown }>();
      expect(Object.keys(body).sort()).toEqual(["anomalies", "heatmap", "liquidity", "trends"]);
    } finally {
      await app.close();
    }
  });
});
