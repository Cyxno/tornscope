import { describe, expect, it } from "vitest";
import { runBacktest, type BacktestInput, type BacktestObservationPoint } from "../src/backtest.js";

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

  it("honors real sale-day evidence gate for mean_reversion_sale_confirmed", () => {
    const input = baseInput({ strategy: "mean_reversion_sale_confirmed", minSaleDays: 3 });
    const noSales = runBacktest({ ...input, saleDaysByItem: new Map() });
    const withSales = runBacktest({ ...input, saleDaysByItem: new Map([[ITEM, 10], [OTHER, 10]]) });
    expect(noSales.trades).toBe(0);
    expect(withSales.trades).toBeGreaterThan(0);
    expect(withSales.limitations.join(" ")).toContain("fixed as-of-run gate");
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
