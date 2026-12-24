import { describe, expect, it } from "vitest";
import { observedSaleDaysAsOf, runBacktest, type BacktestInput, type BacktestObservationPoint, type BacktestSaleObservation } from "../src/backtest.js";

const NOW = Math.floor(Date.parse("2026-06-30T12:00:00.000Z") / 1000);
const DAY = 86_400;
const ago = (d: number) => NOW - d * DAY;
const ITEM = 1;
const OTHER = 2;

function baseInput(overrides: Partial<BacktestInput> = {}): BacktestInput {
  // 30 days of stable 1000 prices, then a dip to 800 and recovery to 1100.
  const points: BacktestObservationPoint[] = Array.from({ length: 30 }, (_, i) => ({ t: ago(29 - i), price: 1000 }));
  points.push({ t: ago(1), price: 800 }, { t: ago(0), price: 1100 });
  return {
    strategy: "dip_reversion",
    window: "30d",
    fromSec: ago(29),
    toSec: NOW,
    asOfSec: NOW,
    capital: 10_000,
    sizingPct: 50,
    feeBps: 500,
    maxHoldingDays: 14,
    entryDipPct: 15,
    exitGainPct: 10,
    breakoutPct: 10,
    stopLossPct: 10,
    takeProfitPct: 20,
    minSaleDays: 3,
    pointsByItem: new Map([[ITEM, points], [OTHER, points.map((p) => ({ ...p, price: p.price + 5 }))]]),
    ...overrides,
  };
}

describe("runBacktest (2.18.3)", () => {
  it("is fully deterministic with identical inputs and classifies backtest only", () => {
    const input = baseInput();
    const a = runBacktest(input);
    const b = runBacktest(input);
    expect(a).toEqual(b);
    expect(a.evidenceClass).toBe("backtest");
    expect(a.initialCapital).toBe(10_000);
    expect(a.finalEquity).toBe(a.initialCapital + a.realizedPnl);
    expect(a.equityCurve.every((p) => Number.isFinite(p.equity))).toBe(true);
    expect(a.tradeLog.every((tr) => tr.exitT > tr.entryT)).toBe(true);
    expect(a.limitations.join(" ")).toContain("never paper or actual trades");
    expect(a.benchmark.strategy).toBe("equal_weight_buy_and_hold");
  });

  it("strict no-look-ahead: a future price spike can never affect any trade", () => {
    const input = baseInput();
    const clean = runBacktest(input);
    const leaked = runBacktest({
      ...input,
      pointsByItem: new Map([
        ...input.pointsByItem,
        [ITEM, [...input.pointsByItem.get(ITEM)!, { t: NOW + DAY, price: 999_999 }]],
      ]),
    });
    expect(leaked).toEqual(clean);
    // And a decision point cannot see a price that occurs strictly later.
    for (const tr of clean.tradeLog) {
      const pts = input.pointsByItem.get(tr.itemId)!;
      const entryPoint = pts.find((p) => p.t === tr.entryT && p.price === tr.entryPrice);
      const exitPoint = pts.find((p) => p.t === tr.exitT && p.price === tr.exitPrice);
      expect(entryPoint).toBeDefined();
      expect(exitPoint).toBeDefined();
    }
  });

  it("charges symmetric floor fees and reports exact realized P&L", () => {
    const input = baseInput({ feeBps: 1000 }); // 10% each side
    const res = runBacktest(input);
    for (const tr of res.tradeLog) {
      expect(tr.buyFee).toBe(Math.floor(tr.grossBuy * 1000 / 10_000));
      expect(tr.sellFee).toBe(Math.floor(tr.grossSell * 1000 / 10_000));
      expect(tr.pnl).toBe(tr.grossSell - tr.sellFee - tr.grossBuy - tr.buyFee);
    }
    expect(res.realizedPnl).toBe(res.tradeLog.reduce((s, tr) => s + tr.pnl, 0));
    if (res.tradeLog.length > 0) expect(res.winRatePct).toBeGreaterThanOrEqual(0);
  });

  it("honors point-in-time sale-day evidence for mean_reversion_sale_confirmed", () => {
    const input = baseInput({ strategy: "mean_reversion_sale_confirmed", minSaleDays: 3 });
    const noObservations = runBacktest({ ...input, saleObservationsByItem: new Map() });
    const noSaleDays: BacktestSaleObservation[] = Array.from({ length: 10 }, (_, i) => ({ day: new Date(ago(9 - i) * 1000).toISOString().slice(0, 10), salePrice: null }));
    const explicitNoSales = runBacktest({
      ...input,
      saleObservationsByItem: new Map([[ITEM, noSaleDays], [OTHER, noSaleDays]]),
    });
    const pricedDays: BacktestSaleObservation[] = noSaleDays.map((d) => ({ ...d, salePrice: 900 }));
    const withSales = runBacktest({
      ...input,
      saleObservationsByItem: new Map([[ITEM, pricedDays], [OTHER, pricedDays]]),
    });
    expect(noObservations.trades).toBe(0);
    expect(explicitNoSales.trades).toBe(0);
    expect(withSales.trades).toBeGreaterThan(0);
    expect(withSales.limitations.join(" ")).toContain("point-in-time per decision day");
  });

  it("2.18.11: completenessPct stays within 100% for inclusive mid-day windows", () => {
    // NOW is 12:00 UTC: [NOW - 30d, NOW] spans 31 UTC calendar dates.
    const midDayNow = Math.floor(Date.parse("2026-06-30T12:00:00.000Z") / 1000);
    const points: BacktestObservationPoint[] = Array.from({ length: 31 }, (_, i) => ({
      t: midDayNow - (30 - i) * DAY,
      price: 1000,
    }));
    const full = runBacktest(baseInput({
      fromSec: midDayNow - 30 * DAY,
      toSec: midDayNow,
      asOfSec: midDayNow,
      pointsByItem: new Map([[ITEM, points]]),
    }));
    expect(full.completenessPct).toBe(100);
    const oneMissing = runBacktest(baseInput({
      fromSec: midDayNow - 30 * DAY,
      toSec: midDayNow,
      asOfSec: midDayNow,
      pointsByItem: new Map([[ITEM, points.filter((p) => p.t !== midDayNow - 15 * DAY)]]),
    }));
    expect(oneMissing.completenessPct).toBe(96.8);
    expect(oneMissing.completenessPct).toBeLessThanOrEqual(100);
  });

  it("respects maxHoldingDays and produces zero trades on insufficient history", () => {
    const short = baseInput({
      fromSec: ago(4),
      toSec: NOW,
      window: "30d",
      pointsByItem: new Map([[ITEM, Array.from({ length: 5 }, (_, i) => ({ t: ago(4 - i), price: 1000 }))]]),
    });
    const res = runBacktest(short);
    expect(res.trades).toBe(0);
    expect(res.completenessPct).toBeLessThan(50);
    expect(res.limitations.join(" ")).toContain("completeness");

    const forced = runBacktest(baseInput({ maxHoldingDays: 1, exitGainPct: 999 }));
    expect(forced.tradeLog.every((tr) => tr.holdingDays <= 2 || tr.exitReason === "as_of_close")).toBe(true);
  });

  it("2.18.7: benchmark is independent of caller point order (normalized/filtered/sorted chronologically)", () => {
    const points: BacktestObservationPoint[] = [
      { t: ago(10), price: 1000 },
      { t: ago(6), price: 500 },
      { t: ago(3), price: 900 },
      { t: ago(0), price: 1100 },
    ];
    const base = baseInput({
      pointsByItem: new Map([[ITEM, points]]),
    });
    const expected = runBacktest(base);
    const reordered = [
      [...points].reverse(),
      [points[3]!, points[0]!, points[2]!, points[1]!],
      [points[1]!, points[3]!, points[0]!, points[2]!],
    ];
    for (const order of reordered) {
      const result = runBacktest({
        ...base,
        pointsByItem: new Map([[ITEM, order]]),
      });
      expect(result.benchmark).toEqual(expected.benchmark);
      expect(result.benchmark.totalReturnPct).not.toBeNull();
      expect(result).toEqual(expected);
    }
  });

  it("momentum strategy uses 7d breakout with stop-loss / take-profit exits", () => {
    const points: BacktestObservationPoint[] = Array.from({ length: 17 }, (_, i) => ({ t: ago(19 - i), price: 1000 }));
    points.push({ t: ago(2), price: 1050 }, { t: ago(1), price: 1150 }, { t: ago(0), price: 1400 });
    const res = runBacktest(baseInput({
      strategy: "momentum_breakout",
      window: "30d",
      fromSec: ago(19),
      pointsByItem: new Map([[ITEM, points]]),
      breakoutPct: 10,
      takeProfitPct: 15,
    }));
    expect(res.trades).toBeGreaterThan(0);
    expect(res.tradeLog.every((tr) => ["take_profit", "stop_loss", "max_holding_days", "as_of_close"].includes(tr.exitReason))).toBe(true);
  });
});

describe("2.18.5 point-in-time sale-day evidence (no look-ahead)", () => {
  const dayKey = (epochSec: number) => new Date(epochSec * 1000).toISOString().slice(0, 10);

  it("counts only observedDay strictly before decisionDay and distinguishes missing from explicit no-sale days", () => {
    const decision = ago(10);
    const priced: BacktestSaleObservation[] = [
      { day: dayKey(ago(40)), salePrice: 900 },
      { day: dayKey(ago(30)), salePrice: 900 },
      { day: dayKey(ago(12)), salePrice: 900 },
      { day: dayKey(ago(9)), salePrice: 900 },   // strictly AFTER decision
      { day: dayKey(NOW + DAY), salePrice: 900 }, // future
    ];
    expect(observedSaleDaysAsOf(priced, decision)).toBe(3);
    expect(observedSaleDaysAsOf(undefined, decision)).toBeNull();
    expect(observedSaleDaysAsOf([{ day: dayKey(ago(9)), salePrice: null }], decision)).toBeNull();
    expect(observedSaleDaysAsOf([{ day: dayKey(ago(12)), salePrice: null }], decision)).toBe(0);
  });

  it("2.18.6: excludes same-day aggregates and counts exactly 30 prior calendar days", () => {
    const decision = Date.UTC(2026, 5, 30, 12, 0, 0) / 1000; // 2026-06-30T12:00Z
    const key = (sec: number) => dayKey(sec);
    // Today's daily sale aggregate is a whole-day value and may include sales
    // later than the intraday decision timestamp: never visible today.
    expect(observedSaleDaysAsOf([{ day: "2026-06-30", salePrice: 900 }], decision)).toBeNull();
    expect(
      observedSaleDaysAsOf(
        [
          { day: "2026-06-30", salePrice: 900 }, // same day: excluded
          { day: "2026-06-29", salePrice: 900 },
          { day: "2026-05-31", salePrice: 900 }, // decisionDay - 30: included
        ],
        decision
      )
    ).toBe(2);
    // 31 consecutive calendar days from decision backwards (decision day plus
    // 30 prior days) must count exactly 30 prior days, never 31.
    const all: BacktestSaleObservation[] = Array.from({ length: 31 }, (_, i) => ({
      day: key(decision - i * DAY),
      salePrice: 900,
    }));
    expect(observedSaleDaysAsOf(all, decision)).toBe(30);
    expect(observedSaleDaysAsOf([{ day: "2026-05-30", salePrice: 900 }], decision)).toBeNull();
  });

  it("2.18.6: same-day sale observations cannot open a sale-confirmed intraday entry; prior-day observations can", () => {
    const input = baseInput({ strategy: "mean_reversion_sale_confirmed", minSaleDays: 1, window: "30d" });
    const sameDay = [{ day: dayKey(ago(1)), salePrice: 900 }];
    const withSameDay = runBacktest({
      ...input,
      saleObservationsByItem: new Map([[ITEM, sameDay], [OTHER, sameDay]]),
    });
    expect(withSameDay.trades).toBe(0);
    const priorDay = [{ day: dayKey(ago(2)), salePrice: 900 }];
    const withPriorDay = runBacktest({
      ...input,
      saleObservationsByItem: new Map([[ITEM, priorDay], [OTHER, priorDay]]),
    });
    expect(withPriorDay.trades).toBeGreaterThan(0);
  });

  it("future sale observations never change historical trades; in-window observations do", () => {
    const input = baseInput({ strategy: "mean_reversion_sale_confirmed", minSaleDays: 3, window: "30d" });
    const pastPriced: BacktestSaleObservation[] = Array.from({ length: 5 }, (_, i) => ({ day: dayKey(ago(25 - i)), salePrice: 900 }));
    const baseline = runBacktest({ ...input, saleObservationsByItem: new Map([[ITEM, pastPriced], [OTHER, pastPriced]]) });
    expect(baseline.trades).toBeGreaterThan(0);

    // Add strictly future-dated sale observations (after every decision day).
    const withFuture = runBacktest({
      ...input,
      saleObservationsByItem: new Map([
        [ITEM, [...pastPriced, { day: dayKey(NOW + DAY), salePrice: 900 }, { day: dayKey(NOW + 2 * DAY), salePrice: 900 }]],
        [OTHER, [...pastPriced, { day: dayKey(NOW + DAY), salePrice: 900 }, { day: dayKey(NOW + 2 * DAY), salePrice: 900 }]],
      ]),
    });
    expect(withFuture).toEqual(baseline);

    // In-window priced sale observations drive the gate.
    const noSales = runBacktest({
      ...input,
      saleObservationsByItem: new Map([
        [ITEM, pastPriced.map((d) => ({ ...d, salePrice: null }))],
        [OTHER, pastPriced.map((d) => ({ ...d, salePrice: null }))],
      ]),
    });
    expect(noSales.trades).toBe(0);
  });
});
