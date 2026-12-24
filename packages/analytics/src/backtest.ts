/**
 * Deterministic rule-based backtesting (2.18.3).
 *
 * Strict `asOf` simulation with NO look-ahead: at every decision timestamp
 * only observations with `t <= decisionT` are visible. Execution is modeled
 * at the observed Torn catalog `market_price` with an explicit, symmetric
 * flat fee assumption (Torn publishes no fee schedule and no order book).
 *
 * Results are `backtest` evidence only — never paper, actual, or personal
 * journal trades, and never recommendations.
 */
import {
  BACKTEST_DISCLOSURES,
  type BacktestMetrics,
  type BacktestStrategy,
  type BacktestTradeView,
  type BacktestWindow,
} from "@tornscope/shared";
import { marketMedian } from "./market-intelligence.js";

export interface BacktestObservationPoint {
  t: number;
  price: number;
}

/**
 * Point-in-time daily sale observation (2.18.5). `day` is the UTC observation
 * day (YYYY-MM-DD), NOT the collection timestamp; `salePrice = null` is an
 * explicit no-sale day, while an absent day in the array is missing evidence.
 */
export interface BacktestSaleObservation {
  day: string;
  salePrice: number | null;
}

export interface BacktestInput {
  strategy: BacktestStrategy;
  window: BacktestWindow;
  fromSec: number;
  toSec: number;
  asOfSec: number;
  capital: number;
  sizingPct: number;
  feeBps: number;
  maxHoldingDays: number;
  entryDipPct: number;
  exitGainPct: number;
  breakoutPct: number;
  stopLossPct: number;
  takeProfitPct: number;
  minSaleDays: number;
  pointsByItem: ReadonlyMap<number, readonly BacktestObservationPoint[]>;
  /** Point-in-time daily sale observations keyed by item (observedDay, not collection time). */
  saleObservationsByItem?: ReadonlyMap<number, readonly BacktestSaleObservation[]>;
}

const DAY = 86_400;
const FRESH_SEC = 48 * 3600;
const WINDOW_DAYS: Record<BacktestWindow, number> = { "30d": 30, "90d": 90, "180d": 180 };
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const floorFee = (gross: number, feeBps: number) => Math.floor((gross * feeBps) / 10_000);

interface OpenPosition {
  itemId: number;
  entryT: number;
  entryPrice: number;
  quantity: number;
  grossBuy: number;
  buyFee: number;
}

function dayKey(t: number): string {
  return new Date(Math.floor(t) * 1000).toISOString().slice(0, 10);
}

/** Latest observation with `obs.t <= t` and within the 48h freshness bound. */
function priceAt(points: readonly BacktestObservationPoint[] | undefined, t: number): number | null {
  if (!points || points.length === 0) return null;
  let bestT = -1;
  let bestPrice: number | null = null;
  for (const p of points) {
    if (p.t <= t && p.price > 0 && p.t > bestT) {
      bestT = p.t;
      bestPrice = p.price;
    }
  }
  return bestPrice != null && t - bestT <= FRESH_SEC ? bestPrice : null;
}

/** Trailing 30d price history strictly up to `t` (no look-ahead). */
function history30(points: readonly BacktestObservationPoint[], t: number): number[] {
  return points.filter((p) => p.t <= t && p.t >= t - 30 * DAY && p.price > 0).map((p) => p.price);
}

function history7(points: readonly BacktestObservationPoint[], t: number): number[] {
  return points.filter((p) => p.t <= t && p.t >= t - 7 * DAY && p.price > 0).map((p) => p.price);
}

/**
 * Distinct priced sale days in the trailing 30 UTC calendar days strictly
 * before `decisionDay` (2.18.6). Daily sale observations are whole-UTC-day
 * aggregates, so the decision day itself is excluded: at an intraday decision
 * timestamp a same-day aggregate could include sales that occur later in the
 * day. The window is exactly `decisionDay - 30` through `decisionDay - 1`
 * inclusive (30 calendar days), and observations dated on or after
 * `decisionDay` are never visible (no look-ahead). Returns null when there
 * are NO observations in the window (missing evidence), distinct from 0
 * explicit no-sale days.
 */
export function observedSaleDaysAsOf(
  observations: readonly BacktestSaleObservation[] | undefined,
  decisionT: number
): number | null {
  if (!observations || observations.length === 0) return null;
  const decisionDay = dayKey(decisionT);
  const fromDay = dayKey(decisionT - 30 * DAY);
  const pricedDays = new Set<string>();
  let observedDays = 0;
  for (const obs of observations) {
    if (obs.day < fromDay || obs.day >= decisionDay) continue;
    observedDays += 1;
    if (obs.salePrice != null) pricedDays.add(obs.day);
  }
  return observedDays > 0 ? pricedDays.size : null;
}

function shouldEnter(
  input: BacktestInput,
  points: readonly BacktestObservationPoint[],
  itemId: number,
  t: number,
  price: number
): boolean {
  const h30 = history30(points, t);
  if (h30.length < 7) return false;
  const distinctDays = new Set(
    points.filter((p) => p.t <= t && p.t >= t - 30 * DAY && p.price > 0).map((p) => Math.floor(p.t / DAY))
  ).size;
  if (distinctDays < 7) return false;

  if (input.strategy === "momentum_breakout") {
    const h7 = history7(points, t);
    if (h7.length < 2) return false;
    const high7 = Math.max(...h7);
    const change = ((price - h7[0]!) / h7[0]!) * 100;
    return price >= high7 && change >= input.breakoutPct;
  }

  const median30 = marketMedian(h30);
  if (median30 == null || median30 <= 0) return false;
  if (price > median30 * (1 - input.entryDipPct / 100)) return false;
  if (input.strategy === "mean_reversion_sale_confirmed") {
    const saleDays = observedSaleDaysAsOf(input.saleObservationsByItem?.get(itemId), t);
    return saleDays != null && saleDays >= input.minSaleDays;
  }
  return true;
}

function shouldExit(input: BacktestInput, pos: OpenPosition, t: number, price: number): string | null {
  if ((t - pos.entryT) / DAY >= input.maxHoldingDays) return "max_holding_days";
  if (input.strategy === "momentum_breakout") {
    if (price <= pos.entryPrice * (1 - input.stopLossPct / 100)) return "stop_loss";
    if (price >= pos.entryPrice * (1 + input.takeProfitPct / 100)) return "take_profit";
    return null;
  }
  if (price >= pos.entryPrice * (1 + input.exitGainPct / 100)) return "exit_gain";
  return null;
}

/** Equal-weight buy-and-hold benchmark on the same candidate items and window. */
function benchmarkReturn(input: BacktestInput, itemIds: readonly number[]): number | null {
  if (itemIds.length === 0) return null;
  const perItem = Math.floor(input.capital / itemIds.length);
  if (perItem <= 0) return null;
  let invested = 0;
  let finalValue = 0;
  let priced = 0;
  for (const itemId of itemIds) {
    // 2.18.7: normalize/filter/sort chronologically internally so the
    // benchmark is independent of the caller's array order.
    const points = (input.pointsByItem.get(itemId) ?? [])
      .filter(
        (p) =>
          Number.isFinite(p.t) &&
          Number.isFinite(p.price) &&
          p.price > 0 &&
          p.t >= input.fromSec &&
          p.t <= input.toSec
      )
      .sort((a, b) => a.t - b.t || a.price - b.price);
    const entry = points[0];
    const exit = priceAt(points, input.toSec);
    if (!entry || exit == null) continue;
    const qty = Math.floor(perItem / (entry.price + floorFee(entry.price, input.feeBps)));
    if (qty <= 0) continue;
    const grossBuy = qty * entry.price;
    const buyFee = floorFee(grossBuy, input.feeBps);
    const grossSell = qty * exit;
    const sellFee = floorFee(grossSell, input.feeBps);
    invested += grossBuy + buyFee;
    finalValue += grossSell - sellFee;
    priced += 1;
  }
  if (invested <= 0 || priced === 0) return null;
  return round2(((finalValue - invested) / invested) * 100);
}

/** Run one deterministic simulation; identical inputs ⇒ identical metrics. */
export function runBacktest(input: BacktestInput): BacktestMetrics {
  const sortedItems = [...input.pointsByItem.keys()].sort((a, b) => a - b);
  const cleanPoints = new Map<number, BacktestObservationPoint[]>();
  const decisionTimes = new Set<number>();
  let totalObservations = 0;
  const observedDays = new Set<string>();
  for (const itemId of sortedItems) {
    const pts = (input.pointsByItem.get(itemId) ?? [])
      .filter((p) => p.t >= input.fromSec && p.t <= input.toSec && p.price > 0)
      .sort((a, b) => a.t - b.t || a.price - b.price);
    cleanPoints.set(itemId, pts);
    totalObservations += pts.length;
    for (const p of pts) {
      decisionTimes.add(p.t);
      observedDays.add(dayKey(p.t));
    }
  }
  const times = [...decisionTimes].sort((a, b) => a - b);
  const windowDays = Math.max(1, WINDOW_DAYS[input.window]);
  // Inclusive [fromSec, toSec] over a 30d window can span 31 UTC calendar
  // dates (mid-day endpoints). Count the full inclusive day span as the
  // denominator so completenessPct can never exceed 100%.
  const inclusiveDays = Math.floor(input.toSec / DAY) - Math.floor(input.fromSec / DAY) + 1;
  const expectedDays = Math.max(windowDays, inclusiveDays);
  const completenessPct = round1((observedDays.size / expectedDays) * 100);

  let cash = input.capital;
  const positions = new Map<number, OpenPosition>();
  const tradeLog: BacktestTradeView[] = [];
  const equityCurve: Array<{ day: string; equity: number; drawdownPct: number }> = [];
  let peakEquity = input.capital;
  let maxDrawdownPct = 0;
  let capitalUsed = 0;

  const closePosition = (pos: OpenPosition, t: number, price: number, reason: string) => {
    const grossSell = pos.quantity * price;
    const sellFee = floorFee(grossSell, input.feeBps);
    const pnl = grossSell - sellFee - pos.grossBuy - pos.buyFee;
    cash += grossSell - sellFee;
    positions.delete(pos.itemId);
    tradeLog.push({
      itemId: pos.itemId,
      entryT: pos.entryT,
      entryPrice: pos.entryPrice,
      exitT: t,
      exitPrice: price,
      quantity: pos.quantity,
      grossBuy: pos.grossBuy,
      buyFee: pos.buyFee,
      grossSell,
      sellFee,
      pnl,
      holdingDays: Math.round((t - pos.entryT) / DAY),
      exitReason: reason,
    });
  };

  for (const t of times) {
    const prices = new Map<number, number>();
    for (const itemId of sortedItems) {
      const p = priceAt(cleanPoints.get(itemId), t);
      if (p != null) prices.set(itemId, p);
    }

    // 1. Exits first (same-timestamp prices are visible, never future ones).
    for (const itemId of [...positions.keys()].sort((a, b) => a - b)) {
      const pos = positions.get(itemId)!;
      const price = prices.get(itemId);
      if (price == null || t <= pos.entryT) continue;
      const reason = shouldExit(input, pos, t, price);
      if (reason) closePosition(pos, t, price, reason);
    }

    // 2. Entries with current equity sizing.
    let holdingsValue = 0;
    for (const [itemId, pos] of positions) holdingsValue += pos.quantity * (prices.get(itemId) ?? pos.entryPrice);
    const equity = cash + holdingsValue;
    const budget = Math.floor((equity * input.sizingPct) / 100);
    for (const itemId of sortedItems) {
      if (positions.has(itemId)) continue;
      const price = prices.get(itemId);
      if (price == null) continue;
      if (!shouldEnter(input, cleanPoints.get(itemId) ?? [], itemId, t, price)) continue;
      const maxQty = Math.floor(budget / (price + floorFee(price, input.feeBps)));
      if (maxQty <= 0) continue;
      const quantity = Math.min(maxQty, Math.floor(cash / (price + floorFee(price, input.feeBps))));
      if (quantity <= 0) continue;
      const grossBuy = quantity * price;
      const buyFee = floorFee(grossBuy, input.feeBps);
      if (grossBuy + buyFee > cash) continue;
      cash -= grossBuy + buyFee;
      capitalUsed = Math.max(capitalUsed, grossBuy + buyFee);
      positions.set(itemId, { itemId, entryT: t, entryPrice: price, quantity, grossBuy, buyFee });
    }

    const marked = [...positions].reduce((s, [itemId, pos]) => s + pos.quantity * (prices.get(itemId) ?? pos.entryPrice), 0);
    const markEquity = cash + marked;
    peakEquity = Math.max(peakEquity, markEquity);
    const drawdownPct = peakEquity > 0 ? round2(((markEquity - peakEquity) / peakEquity) * 100) : 0;
    maxDrawdownPct = Math.min(maxDrawdownPct, drawdownPct);
    equityCurve.push({ day: dayKey(t), equity: markEquity, drawdownPct });
  }

  // Force-close any remaining open positions at the last fresh observation
  // (explicit as-of mark-to-market exit, NOT an actual sale).
  for (const itemId of [...positions.keys()].sort((a, b) => a - b)) {
    const pos = positions.get(itemId)!;
    const price = priceAt(cleanPoints.get(itemId), input.toSec);
    if (price != null) closePosition(pos, input.toSec, price, "as_of_close");
  }

  const realizedPnl = cash - input.capital;
  const wins = tradeLog.filter((tr) => tr.pnl > 0).length;
  const limitations = [
    ...BACKTEST_DISCLOSURES,
    `Simulated ${totalObservations} observed price point(s) across ${sortedItems.length} item(s); ${observedDays.size}/${windowDays} calendar days with observations (${completenessPct}% completeness).`,
    `Flat ${input.feeBps} bps fee on both sides; max holding ${input.maxHoldingDays}d; position sizing ${input.sizingPct}% of equity.`,
    ...(input.strategy === "mean_reversion_sale_confirmed"
      ? [
          `Real sale-day evidence (${input.minSaleDays}+ priced sale days in trailing 30d) is evaluated point-in-time per decision day from strictly prior UTC days (observedDay < decisionDay); same-day daily aggregates and future-dated sale observations never influence an earlier intraday decision.`,
          "Equity curve and drawdown use a bounded 48h stale catalog-price fill (last observed price at or before each decision timestamp), an estimated mark-to-market value rather than an executable fill price.",
        ]
      : [
          "Equity curve and drawdown use a bounded 48h stale catalog-price fill (last observed price at or before each decision timestamp), an estimated mark-to-market value rather than an executable fill price.",
        ]),
    ...(tradeLog.some((tr) => tr.exitReason === "as_of_close")
      ? ["One or more positions were closed at the as-of observation for accounting completeness; no real exit occurred."]
      : []),
  ];

  return {
    strategy: input.strategy,
    window: input.window,
    fromSec: input.fromSec,
    toSec: input.toSec,
    asOfSec: input.asOfSec,
    initialCapital: input.capital,
    finalEquity: cash,
    realizedPnl,
    totalReturnPct: round2((realizedPnl / input.capital) * 100),
    maxDrawdownPct,
    trades: tradeLog.length,
    wins,
    winRatePct: tradeLog.length > 0 ? round1((wins / tradeLog.length) * 100) : null,
    avgPnl: tradeLog.length > 0 ? Math.round(realizedPnl / tradeLog.length) : null,
    capitalUsed,
    completenessPct,
    benchmark: {
      strategy: "equal_weight_buy_and_hold",
      totalReturnPct: benchmarkReturn(input, sortedItems),
      note: "Equal-weight buy-and-hold on the same candidate items, initial capital, window and fee assumption; descriptive only.",
    },
    equityCurve,
    tradeLog,
    limitations,
    evidenceClass: "backtest",
  };
}
