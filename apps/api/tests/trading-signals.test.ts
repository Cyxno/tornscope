import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches, loadDealScan } from "../src/services/dealFinder.js";
import { compareBacktests, createBacktest, getTradingSignals, listBacktests, loadCirculationEvidence } from "../src/services/tradingSignals.js";

/**
 * 2.18.3 Trading Signals & Backtesting — DB/service/HTTP contract suite.
 * Reserved catalog ids 991xxx (disjoint from 980xxx, 982xxx, 984000..985500,
 * 986000..986501, 987xxx, 988xxx, 989xxx, 990xxx). All run rows are scoped
 * to this file's own throwaway users.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const DAY = 86_400;
const DAY_MS = DAY * 1000;
const BASE = 991_000;
const ITEM_A = BASE + 1;
const ITEM_B = BASE + 2;
let userA = "";
let userB = "";
const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

async function seedSeries(itemId: number, name: string, marketPrice: bigint) {
  await db.tornItemCatalog.upsert({
    where: { itemId },
    create: { itemId, name, type: "Plushie", marketPrice, circulation: 5000n },
    update: { name, type: "Plushie", marketPrice, circulation: 5000n },
  });
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId } });
  const now = Date.now();
  await db.tornItemPriceSnapshot.createMany({
    data: Array.from({ length: 30 }, (_, i) => {
      const observedAt = new Date(now - i * DAY_MS);
      const price = i < 5 ? 800n : i < 10 ? 950n : 1000n;
      return {
        itemId,
        price,
        observedAt,
        observedDay: utcDay(observedAt),
        circulation: 5000n,
        source: "torn_items_market_price",
        quality: "observed",
      };
    }),
  });
}

beforeAll(async () => {
  if (!dbUrl) return;
  [userA, userB] = (
    await Promise.all([
      db.user.create({ data: { displayName: `ts-a-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
      db.user.create({ data: { displayName: `ts-b-${randomBytes(6).toString("hex")}`, role: "user" }, select: { id: true } }),
    ])
  ).map((u) => u.id);
  await seedSeries(ITEM_A, "ZTSQ-One", 800n);
  await seedSeries(ITEM_B, "ZTSQ-Two", 800n);
});

afterAll(async () => {
  if (!dbUrl) return;
  for (const id of [userA, userB]) {
    if (!id) continue;
    await db.tradingBacktestRun.deleteMany({ where: { userId: id } });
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
  await db.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: BASE, lt: BASE + 1000 } } });
  await db.tradingBacktestRun.deleteMany({ where: { userId: { in: [userA, userB] } } });
});

suite("2.18.3 Trading Signals & Backtesting", () => {
  it("grades signals by evidence class and states exact evidence with sources", async () => {
    const now = new Date();
    await db.tornItemSaleObservation.createMany({
      data: Array.from({ length: 5 }, (_, i) => {
        const observedDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - i * DAY_MS);
        return {
          itemId: ITEM_A,
          observedDay,
          observedAt: now,
          salePrice: null, // explicit no-sale day, never $0
          circulation: 5000n + BigInt(i * 100),
          source: "market_itemhistory_daily_average",
          quality: "observed",
        };
      }),
    });
    const res = await getTradingSignals(userA);
    expect(res.asOfSec).toBeLessThanOrEqual(Math.floor(now.getTime() / 1000) + 2);
    expect(res.disclosures.join(" ")).toContain("never recommendations");
    const drop = res.signals.find((s) => s.itemId === ITEM_A && s.kind === "sharp_price_drop");
    expect(drop?.evidenceClass).toBe("confirmed_observation");
    expect(drop?.sources).toContain("TornItemPriceSnapshot");
    const noSale = res.signals.find((s) => s.itemId === ITEM_A && s.kind === "no_sale_streak");
    expect(noSale?.evidenceClass).toBe("confirmed_observation");
    expect(noSale?.evidence).toContain("not a $0 sale");
  });

  it("persists reproducible hashed backtest runs without storing personal trades", async () => {
    const asOfSec = Math.floor(Date.now() / 1000) - 60;
    const params = {
      strategy: "dip_reversion" as const,
      window: "30d" as const,
      asOfSec,
      capital: 10_000,
      feeBps: 500,
      maxHoldingDays: 14,
      entryDipPct: 15,
      exitGainPct: 10,
      breakoutPct: 10,
      stopLossPct: 10,
      takeProfitPct: 20,
      minSaleDays: 3,
      itemIds: [ITEM_A, ITEM_B],
    };
    const a = await createBacktest(userA, params);
    const b = await createBacktest(userA, params);
    expect(a.inputHash).toBe(b.inputHash);
    expect(a.resultHash).toBe(b.resultHash);
    expect(a.metrics).toEqual(b.metrics);
    expect(a.metrics.evidenceClass).toBe("backtest");
    expect(a.metrics.fromSec).toBe(asOfSec - 30 * DAY);
    expect(a.metrics.toSec).toBe(asOfSec);
    expect(a.metrics.limitations.join(" ")).toContain("never paper or actual trades");
    expect(a.limits.observations).toBeGreaterThan(0);
  });

  it("isolates run history and comparisons between profiles", async () => {
    const asOfSec = Math.floor(Date.now() / 1000) - 60;
    const params = {
      strategy: "dip_reversion" as const,
      window: "30d" as const,
      asOfSec,
      capital: 10_000,
      feeBps: 500,
      maxHoldingDays: 14,
      entryDipPct: 15,
      exitGainPct: 10,
      breakoutPct: 10,
      stopLossPct: 10,
      takeProfitPct: 20,
      minSaleDays: 3,
      itemIds: [ITEM_A],
    };
    const r1 = await createBacktest(userA, params);
    const r2 = await createBacktest(userA, { ...params, strategy: "momentum_breakout" });
    expect(await listBacktests(userA)).toHaveLength(2);
    expect(await listBacktests(userB)).toHaveLength(0);
    const cmp = await compareBacktests(userA, [r1.id, r2.id]);
    expect(cmp.runs).toHaveLength(2);
    await expect(compareBacktests(userB, [r1.id, r2.id])).rejects.toThrow(/Backtest run/);
  });

  it("2.18.5: counts historical observedDay windows, not shared collection timestamps", async () => {
    const now = new Date();
    // 180 historical days collected in a SINGLE request, all sharing observedAt=now.
    await db.tornItemSaleObservation.createMany({
      data: [
        ...Array.from({ length: 180 }, (_, i) => {
          const observedDay = utcDay(new Date(now.getTime() - i * DAY_MS));
          return {
            itemId: ITEM_B,
            observedDay,
            observedAt: now,
            salePrice: null,
            // Circulation rises 1000 -> 5000 inside the historical 30d window;
            // the 150 older days (outside the window) must not affect the signal.
            circulation: i < 15 ? 5000n : 1000n,
            source: "market_itemhistory_daily_average",
            quality: "observed",
          };
        }),
        // Tomorrow's observation day must not enter today's trailing windows.
        {
          itemId: ITEM_B,
          observedDay: utcDay(new Date(now.getTime() + DAY_MS)),
          observedAt: now,
          salePrice: null,
          circulation: 999_999n,
          source: "market_itemhistory_daily_average",
          quality: "observed",
        },
      ],
    });
    const res = await getTradingSignals(userA);
    const noSale = res.signals.find((s) => s.itemId === ITEM_B && s.kind === "no_sale_streak");
    expect(noSale?.observedValue).toBe(7); // exactly the trailing 7 historical days, not 180
    const circ = res.signals.find((s) => s.itemId === ITEM_B && s.kind === "circulation_change");
    expect(circ).toBeDefined();
    expect(circ?.evidence).toContain("across 30 observed day(s)");
  });

  it("2.18.5: future sale observations never affect a historical backtest", async () => {
    const now = new Date();
    const asOfSec = Math.floor(now.getTime() / 1000) - 60;
    const params = {
      strategy: "mean_reversion_sale_confirmed" as const,
      window: "30d" as const,
      asOfSec,
      capital: 10_000,
      sizingPct: 25,
      feeBps: 500,
      maxHoldingDays: 14,
      entryDipPct: 15,
      exitGainPct: 10,
      breakoutPct: 10,
      stopLossPct: 10,
      takeProfitPct: 20,
      minSaleDays: 3,
      itemIds: [ITEM_A, ITEM_B],
    };
    const pricedDays = Array.from({ length: 6 }, (_, i) => ({
      itemId: ITEM_A,
      observedDay: utcDay(new Date(now.getTime() - (6 - i) * DAY_MS)),
      observedAt: now,
      salePrice: 900n,
      circulation: 5000n,
      source: "market_itemhistory_daily_average",
      quality: "observed",
    }));
    await db.tornItemSaleObservation.createMany({ data: pricedDays });
    const baseline = await createBacktest(userA, params);
    expect(baseline.metrics.limitations.join(" ")).toContain("point-in-time per decision day");

    // Future-dated observations (after asOfSec) must not leak into the simulation.
    await db.tornItemSaleObservation.createMany({
      data: [1, 2, 3].map((d) => ({
        ...pricedDays[0]!,
        observedDay: utcDay(new Date(now.getTime() + d * DAY_MS)),
      })),
    });
    const withFuture = await createBacktest(userA, params);
    expect(withFuture.inputHash).toBe(baseline.inputHash);
    expect(withFuture.resultHash).toBe(baseline.resultHash);
    expect(withFuture.metrics).toEqual(baseline.metrics);

    // A backtest with asOfSec 5 days ago must not see sale observations dated
    // within the last 5 days (future relative to that historical as-of).
    const past = await createBacktest(userA, { ...params, asOfSec: asOfSec - 5 * DAY });
    const withoutRecentSaleRows = await db.tornItemSaleObservation.deleteMany({
      where: { itemId: ITEM_A, observedDay: { gt: utcDay(new Date((asOfSec - 5 * DAY) * 1000)) } },
    });
    const pastExpected = await createBacktest(userA, { ...params, asOfSec: asOfSec - 5 * DAY });
    expect(withoutRecentSaleRows.count).toBeGreaterThan(0);
    expect(past.inputHash).toBe(pastExpected.inputHash);
    expect(past.resultHash).toBe(pastExpected.resultHash);
    expect(past.metrics).toEqual(pastExpected.metrics);
  });

  it("2.18.6: excludes same-day sale aggregates and includes exactly day -30 in backtests", async () => {
    const latest = await db.tornItemPriceSnapshot.findFirst({
      where: { itemId: ITEM_A },
      orderBy: { observedAt: "desc" },
      select: { observedAt: true },
    });
    expect(latest).not.toBeNull();
    // Include the newest snapshot instant without truncating milliseconds.
    const asOfSec = Math.ceil(latest!.observedAt.getTime() / 1000);
    const decisionDay = utcDay(new Date(asOfSec * 1000));
    const params = {
      strategy: "mean_reversion_sale_confirmed" as const,
      window: "30d" as const,
      asOfSec,
      capital: 10_000,
      sizingPct: 25,
      feeBps: 500,
      maxHoldingDays: 14,
      entryDipPct: 15,
      exitGainPct: 10,
      breakoutPct: 10,
      stopLossPct: 10,
      takeProfitPct: 20,
      minSaleDays: 1,
      itemIds: [ITEM_A],
    };
    const observation = (observedDay: Date) => ({
      itemId: ITEM_A,
      observedDay,
      observedAt: new Date(),
      salePrice: 900n,
      circulation: 5000n,
      source: "market_itemhistory_daily_average",
      quality: "observed",
    });
    // Same-day daily aggregate may include sales after the intraday decision:
    // it must not open any sale-confirmed entry.
    await db.tornItemSaleObservation.create({ data: observation(decisionDay) });
    expect((await createBacktest(userA, params)).metrics.trades).toBe(0);

    // A strictly prior day is visible.
    await db.tornItemSaleObservation.deleteMany({ where: { itemId: ITEM_A } });
    await db.tornItemSaleObservation.create({
      data: observation(new Date(decisionDay.getTime() - DAY_MS)),
    });
    expect((await createBacktest(userA, params)).metrics.trades).toBeGreaterThan(0);

    // Exactly decisionDay - 30 is inside the 30-day strictly-prior window and
    // must not be dropped by a timestamp-based query lower bound.
    await db.tornItemSaleObservation.deleteMany({ where: { itemId: ITEM_A } });
    await db.tornItemSaleObservation.create({
      data: observation(new Date(decisionDay.getTime() - 30 * DAY_MS)),
    });
    expect((await createBacktest(userA, params)).metrics.trades).toBeGreaterThan(0);
  });

  it("2.18.6: bounds circulation evidence to newest 10,000 rows with truncation metadata and no low-id bias", async () => {
    const TRUNC_HIGH = BASE + 999; // 991999, highest reserved id in this suite
    const FILL_BASE = BASE + 200;
    const FILL_COUNT = 400;
    try {
      await seedSeries(TRUNC_HIGH, "ZTSQ-High", 800n);
      const now = Date.now();
      let batch: Array<{
        itemId: number; observedDay: Date; observedAt: Date; salePrice: bigint; circulation: bigint; source: string; quality: string;
      }> = [];
      for (let k = 0; k < FILL_COUNT; k += 1) {
        const itemId = FILL_BASE + k;
        for (let d = 0; d < 30; d += 1) {
          batch.push({
            itemId,
            observedDay: utcDay(new Date(now - d * DAY_MS)),
            observedAt: new Date(now),
            salePrice: 900n,
            circulation: 1000n,
            source: "market_itemhistory_daily_average",
            quality: "observed",
          });
        }
        if (batch.length >= 600) {
          await db.tornItemSaleObservation.createMany({ data: batch });
          batch = [];
        }
      }
      if (batch.length > 0) await db.tornItemSaleObservation.createMany({ data: batch });
      // High-id item has the newest two observation days: a low-itemId-biased
      // ascending read over the 12,000 filler rows would exclude it entirely.
      await db.tornItemSaleObservation.createMany({
        data: [
          {
            itemId: TRUNC_HIGH,
            observedDay: utcDay(new Date(now - DAY_MS)),
            observedAt: new Date(now),
            salePrice: 900n,
            circulation: 1000n,
            source: "market_itemhistory_daily_average",
            quality: "observed",
          },
          {
            itemId: TRUNC_HIGH,
            observedDay: utcDay(new Date(now)),
            observedAt: new Date(now),
            salePrice: 900n,
            circulation: 5000n,
            source: "market_itemhistory_daily_average",
            quality: "observed",
          },
        ],
      });
      clearDealFinderCaches();
      const evidence = await loadCirculationEvidence(now);
      expect(evidence.truncation).toEqual({
        limit: 10_000,
        returned: 10_000,
        truncated: true,
        order: "observedDay desc, itemId asc, id asc",
      });
      // Newest high-id rows survive the newest-10,000 selection: not biased
      // toward low item IDs. This asserts the evidence layer directly so the
      // global 100-signal output cap from parallel fixtures cannot hide it.
      expect(evidence.circByItem.get(TRUNC_HIGH)).toEqual({ first: 1000, last: 5000, count: 2 });
      const res = await getTradingSignals(userA);
      expect(res.truncation?.circulation).toEqual(evidence.truncation);
      expect(res.disclosures.join(" ")).toContain("Circulation observations were truncated to the newest 10000 rows");
      expect(res.disclosures.join(" ")).toContain("earlier circulation observations in the 30d window are excluded");
    } finally {
      await db.tornItemSaleObservation.deleteMany({ where: { itemId: { gte: FILL_BASE, lt: FILL_BASE + FILL_COUNT } } }).catch(() => undefined);
      await db.tornItemSaleObservation.deleteMany({ where: { itemId: TRUNC_HIGH } }).catch(() => undefined);
      await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: TRUNC_HIGH } }).catch(() => undefined);
      await db.tornItemCatalog.deleteMany({ where: { itemId: TRUNC_HIGH } }).catch(() => undefined);
    }
  }, 120_000);

  it("2.18.7: a historical backtest does not pollute the live 60s scan cache", async () => {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    clearDealFinderCaches();
    const today = utcDay(new Date(nowMs));
    const original = await db.tornItemPriceSnapshot.findFirst({
      where: { itemId: ITEM_A, observedDay: today },
      select: { id: true, price: true },
    });
    expect(original).not.toBeNull();
    try {
      const asOfSec = nowSec - 20 * DAY;
      await createBacktest(userA, {
        strategy: "dip_reversion",
        window: "30d",
        asOfSec,
        capital: 10_000,
        sizingPct: 25,
        feeBps: 500,
        maxHoldingDays: 14,
        entryDipPct: 15,
        exitGainPct: 10,
        breakoutPct: 10,
        stopLossPct: 10,
        takeProfitPct: 20,
        minSaleDays: 3,
        itemIds: [ITEM_A],
      });
      // Change today's live observation immediately after the historical run.
      await db.tornItemPriceSnapshot.update({ where: { id: original!.id }, data: { price: 4321n } });
      // A live scan within 60 seconds must use the current snapshot, not a
      // historical scan cached by createBacktest.
      const live = await loadDealScan(Date.now());
      const points = live.pointsByItem.get(ITEM_A) ?? [];
      expect(points.some((p) => p.price === 4321)).toBe(true);
      expect(points.at(-1)?.price).toBe(4321);
      expect(points.at(-1)?.t).toBeGreaterThan(nowSec - 120);

      const signals = await getTradingSignals(userA);
      const rise = signals.signals.find((s) => s.itemId === ITEM_A && s.kind === "sharp_price_rise");
      expect(rise).toBeDefined();
      expect(rise?.observedValue).toBe(4321);
    } finally {
      await db.tornItemPriceSnapshot.update({ where: { id: original!.id }, data: { price: original!.price } });
      clearDealFinderCaches();
    }
  });

  it("rejects future asOfSec, unknown items and invalid HTTP payloads", async () => {
    await expect(
      createBacktest(userA, {
        strategy: "dip_reversion",
        window: "30d",
        asOfSec: Math.floor(Date.now() / 1000) + 10_000,
        capital: 10_000,
        sizingPct: 25,
        feeBps: 500,
        maxHoldingDays: 14,
        entryDipPct: 15,
        exitGainPct: 10,
        breakoutPct: 10,
        stopLossPct: 10,
        takeProfitPct: 20,
        minSaleDays: 3,
      })
    ).rejects.toThrow(/Request validation failed/);

    const app = await buildServer();
    try {
      const boot = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": `10.9.5.${randomBytes(1)[0]! % 200 + 2}` } });
      const cookies = boot.headers["set-cookie"];
      const cookie = (Array.isArray(cookies) ? cookies[0] : (cookies as string | undefined))?.split(";")[0];
      expect(cookie).toBeDefined();
      const signals = await app.inject({ method: "GET", url: "/api/trading/signals", headers: { cookie } });
      expect(signals.statusCode).toBe(200);
      expect(signals.json<{ disclosures: string[] }>().disclosures.length).toBeGreaterThan(2);
      const bad = await app.inject({ method: "POST", url: "/api/trading/backtests", headers: { cookie }, payload: { strategy: "not_a_strategy" } });
      expect(bad.statusCode).toBe(400);
      const listed = await app.inject({ method: "GET", url: "/api/trading/backtests?window=30d", headers: { cookie } });
      expect(listed.statusCode).toBe(200);
      expect(Array.isArray(listed.json())).toBe(true);
      const cmp = await app.inject({ method: "GET", url: "/api/trading/backtests/compare?ids=only-one", headers: { cookie } });
      expect(cmp.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
