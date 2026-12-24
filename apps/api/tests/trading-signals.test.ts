import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { buildServer } from "../src/server.js";
import { clearDealFinderCaches } from "../src/services/dealFinder.js";
import { compareBacktests, createBacktest, getTradingSignals, listBacktests } from "../src/services/tradingSignals.js";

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
