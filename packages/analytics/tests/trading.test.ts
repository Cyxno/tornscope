import { describe, expect, it } from "vitest";
import {
  buildTradingMarketView,
  evaluatePriceTarget,
  replayItemTransactions,
  sortTradingTransactions,
  splitBestWorstPerformers,
  tradingCoverageOf,
  type TradingTxLite,
} from "../src/trading.js";

let seq = 0;
function tx(partial: Partial<TradingTxLite> & { type: TradingTxLite["type"] }): TradingTxLite {
  seq += 1;
  return {
    id: `t${seq}`,
    quantity: 0,
    unitPrice: null,
    fee: 0,
    occurredAt: 1_700_000_000 + seq * 100,
    createdAt: 1_700_000_000 + seq * 100,
    ...partial,
  };
}

describe("replayItemTransactions", () => {
  it("buy builds weighted-average basis; sell realizes only proceeds minus basis", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "buy", quantity: 10, unitPrice: 200 }),
      tx({ type: "sell", quantity: 5, unitPrice: 300 }),
    ]);
    expect(r.quantity).toBe(15);
    expect(r.costBasisKnown).toBe(true);
    // basis 3000, avg 150, sold 5 → cost 750, proceeds 1500 → realized 750
    expect(r.realizedPnl).toBe(750);
    expect(r.totalCostBasis).toBe(2250);
    expect(r.realizedPnlComplete).toBe(true);
    expect(buildTradingMarketView(r, 200).averageCost).toBe(150);
  });

  it("buy fee is part of acquisition cost", () => {
    const r = replayItemTransactions([tx({ type: "buy", quantity: 2, unitPrice: 50, fee: 10 })]);
    expect(r.totalCostBasis).toBe(110);
  });

  it("sell fee reduces realized proceeds", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 4, unitPrice: 100 }),
      tx({ type: "sell", quantity: 4, unitPrice: 150, fee: 20 }),
    ]);
    // proceeds 600 − fee 20 = 580 − basis 400 = 180
    expect(r.realizedPnl).toBe(180);
    expect(r.quantity).toBe(0);
    expect(r.totalCostBasis).toBe(0);
  });

  it("unknown purchase price makes basis unknown — never 0, never market price", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: null }),
      tx({ type: "sell", quantity: 4, unitPrice: 500 }),
    ]);
    expect(r.costBasisKnown).toBe(false);
    expect(r.realizedPnl).toBe(0);
    expect(r.realizedPnlComplete).toBe(false);
    const mv = buildTradingMarketView(r, 600);
    expect(mv.averageCost).toBeNull();
    expect(mv.unrealizedPnl).toBeNull();
    expect(mv.marketValue).toBe(6 * 600);
  });

  it("oversell realizes only the known-basis portion and flags incompleteness", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 2, unitPrice: 100 }),
      tx({ type: "sell", quantity: 5, unitPrice: 300 }),
    ]);
    // known 2: proceeds portion 2×300=600 − basis 200 = 400; excess 3 excluded
    expect(r.realizedPnl).toBe(400);
    expect(r.realizedPnlComplete).toBe(false);
    expect(r.quantity).toBe(-3);
  });

  it("selling with no holdings realizes nothing and flags incompleteness", () => {
    const r = replayItemTransactions([tx({ type: "sell", quantity: 3, unitPrice: 100 })]);
    expect(r.realizedPnl).toBe(0);
    expect(r.realizedPnlComplete).toBe(false);
    expect(r.quantity).toBe(-3);
  });

  it("selling everything drains basis exactly (no rounding dust)", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 3, unitPrice: 10 }),
      tx({ type: "buy", quantity: 1, unitPrice: 11 }),
      tx({ type: "sell", quantity: 4, unitPrice: 20 }),
    ]);
    expect(r.totalCostBasis).toBe(0);
    expect(r.realizedPnl).toBe(80 - 41);
  });

  it("partial sell rounds cost of goods consistently and keeps remainder", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 3, unitPrice: 10 }),
      tx({ type: "buy", quantity: 1, unitPrice: 11 }),
      tx({ type: "sell", quantity: 1, unitPrice: 20 }),
    ]);
    // basis 41 over 4 → sell 1: round(41/4)=10, remainder 31 over 3
    expect(r.realizedPnl).toBe(20 - 10);
    expect(r.totalCostBasis).toBe(31);
  });

  it("basis becomes unknown-then-fresh again after returning to zero", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 5, unitPrice: null }),
      tx({ type: "sell", quantity: 5, unitPrice: 100 }),
      tx({ type: "buy", quantity: 2, unitPrice: 50 }),
    ]);
    expect(r.costBasisKnown).toBe(true);
    expect(r.totalCostBasis).toBe(100);
    expect(r.realizedPnlComplete).toBe(false); // first sell stayed incomplete
  });

  it("adjustment down without price reduces basis proportionally", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: -4, unitPrice: null }),
    ]);
    expect(r.quantity).toBe(6);
    expect(r.totalCostBasis).toBe(600);
    expect(r.costBasisKnown).toBe(true);
  });

  it("adjustment up without price makes basis unknown; with price it extends basis", () => {
    const unknown = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: 5, unitPrice: null }),
    ]);
    expect(unknown.costBasisKnown).toBe(false);
    const priced = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: 5, unitPrice: 120 }),
    ]);
    expect(priced.totalCostBasis).toBe(1600);
    expect(priced.costBasisKnown).toBe(true);
  });

  it("item deposit without price enters holdings with unknown basis, no P&L", () => {
    const r = replayItemTransactions([tx({ type: "deposit", quantity: 3, unitPrice: null })]);
    expect(r.quantity).toBe(3);
    expect(r.costBasisKnown).toBe(false);
    expect(r.realizedPnl).toBe(0);
    expect(r.realizedPnlComplete).toBe(true);
  });

  it("item withdrawal never realizes P&L", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "withdrawal", quantity: 4, unitPrice: null }),
    ]);
    expect(r.quantity).toBe(6);
    expect(r.totalCostBasis).toBe(600);
    expect(r.realizedPnl).toBe(0);
  });

  it("replay order is occurredAt/createdAt/id regardless of input order", () => {
    const a = tx({ type: "buy", quantity: 5, unitPrice: 100, occurredAt: 200, createdAt: 200 });
    const b = tx({ type: "sell", quantity: 5, unitPrice: 150, occurredAt: 300, createdAt: 300 });
    const shuffled = sortTradingTransactions([b, a]);
    expect(shuffled.map((t) => t.id)).toEqual([a.id, b.id]);
    expect(replayItemTransactions([b, a]).realizedPnl).toBe(250);
  });

  /* AUD-01 (C-01): priced negative adjustment must never yield basis < 0
   * with costBasisKnown=true. Proven repro: buy 10@100 + adjustment −4@300
   * used to return totalCostBasis −200, known=true. */
  it("AUD-01 priced adjustment down beyond basis ⇒ basis unknown, never negative-known", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: -4, unitPrice: 300 }),
    ]);
    expect(r.quantity).toBe(6);
    expect(r.costBasisKnown).toBe(false);
    expect(buildTradingMarketView(r, 500).averageCost).toBeNull();
    expect(buildTradingMarketView(r, 500).unrealizedPnl).toBeNull();
  });

  it("AUD-01 priced adjustment down within basis removes the priced value", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: -2, unitPrice: 300 }),
    ]);
    expect(r.quantity).toBe(8);
    expect(r.totalCostBasis).toBe(400);
    expect(r.costBasisKnown).toBe(true);
  });

  it("AUD-01 priced adjustment to exactly zero holdings drains basis exactly", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 4, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: -4, unitPrice: 100 }),
    ]);
    expect(r.quantity).toBe(0);
    expect(r.totalCostBasis).toBe(0);
    expect(r.costBasisKnown).toBe(true);
  });

  it("AUD-01 priced adjustment below zero holdings ⇒ basis unknown (mirrors unpriced guard)", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 6, unitPrice: 100 }),
      tx({ type: "adjustment", quantity: -10, unitPrice: 100 }),
    ]);
    expect(r.quantity).toBe(-4);
    expect(r.costBasisKnown).toBe(false);
  });

  /* AUD-15 (C-03): money beyond Number.MAX_SAFE_INTEGER must become
   * unknown/incomplete, never a silently rounded "known" figure. */
  it("AUD-15 basis beyond MAX_SAFE_INTEGER ⇒ costBasisKnown=false", () => {
    const r = replayItemTransactions([tx({ type: "buy", quantity: 10, unitPrice: 1_000_000_000_000_000 })]);
    expect(r.costBasisKnown).toBe(false);
  });

  it("AUD-15 basis exactly within safe range stays exact and known (boundary)", () => {
    const r = replayItemTransactions([tx({ type: "buy", quantity: 10, unitPrice: 800_000_000_000_000 })]);
    expect(r.costBasisKnown).toBe(true);
    expect(r.totalCostBasis).toBe(8_000_000_000_000_000);
  });

  it("AUD-15 proportional cost remains exact when basis×qty would overflow float", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10_000, unitPrice: 800_000_000_000 }),
      tx({ type: "sell", quantity: 7_500, unitPrice: 800_000_000_000 }),
    ]);
    // basis 8e15 (safe); sell 3/4 → costSold exactly 6e15, realized 0.
    // In float, basis×7500 ≈ 6e19 is rounded before the division.
    expect(r.realizedPnl).toBe(0);
    expect(r.totalCostBasis).toBe(2_000_000_000_000_000);
    expect(r.costBasisKnown).toBe(true);
    expect(r.realizedPnlComplete).toBe(true);
  });

  it("AUD-15 realized P&L beyond safe range ⇒ realizedPnlComplete=false", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 10, unitPrice: 0 }),
      tx({ type: "sell", quantity: 10, unitPrice: 1_000_000_000_000_000 }),
    ]);
    // realized = 1e16 − 0 > MAX_SAFE_INTEGER: inexact as a JS number, so
    // completeness must be withdrawn instead of presenting rounded money.
    expect(r.realizedPnlComplete).toBe(false);
    expect(Number.isSafeInteger(r.realizedPnl)).toBe(true);
  });

  /* AUD-44 (C-04/C-05) replay side. */
  it("AUD-44 buy returning quantity to exactly zero resets basis to fresh known", () => {
    const r = replayItemTransactions([
      tx({ type: "sell", quantity: 2, unitPrice: 100 }),
      tx({ type: "buy", quantity: 2, unitPrice: null }),
    ]);
    expect(r.quantity).toBe(0);
    expect(r.costBasisKnown).toBe(true);
    expect(r.totalCostBasis).toBe(0);
  });

  it("AUD-44 item deposit returning quantity to exactly zero resets basis", () => {
    const r = replayItemTransactions([
      tx({ type: "sell", quantity: 2, unitPrice: 100 }),
      tx({ type: "deposit", quantity: 2, unitPrice: null }),
    ]);
    expect(r.quantity).toBe(0);
    expect(r.costBasisKnown).toBe(true);
    expect(r.totalCostBasis).toBe(0);
  });

  it("AUD-44 sell fee above gross proceeds ⇒ realizedPnlComplete=false (never 'complete')", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 5, unitPrice: 100 }),
      tx({ type: "sell", quantity: 5, unitPrice: 100, fee: 600 }),
    ]);
    expect(r.realizedPnlComplete).toBe(false);
  });

  it("AUD-44 sell fee exactly equal to gross is a boundary-complete trade", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 5, unitPrice: 100 }),
      tx({ type: "sell", quantity: 5, unitPrice: 100, fee: 500 }),
    ]);
    expect(r.realizedPnl).toBe(-500);
    expect(r.realizedPnlComplete).toBe(true);
  });

  it("sell without a price cannot realize and flags incompleteness", () => {
    const r = replayItemTransactions([
      tx({ type: "buy", quantity: 2, unitPrice: 100 }),
      tx({ type: "sell", quantity: 2, unitPrice: null }),
    ]);
    expect(r.realizedPnl).toBe(0);
    expect(r.realizedPnlComplete).toBe(false);
    expect(r.quantity).toBe(0);
  });
});

describe("buildTradingMarketView", () => {
  const base = { quantity: 10, totalCostBasis: 1000, costBasisKnown: true, realizedPnl: 0, realizedPnlComplete: true };

  it("unpriced (null or non-positive) ⇒ null market figures, never 0", () => {
    expect(buildTradingMarketView(base, null).marketValue).toBeNull();
    expect(buildTradingMarketView(base, 0).marketValue).toBeNull();
    expect(buildTradingMarketView(base, null).unrealizedPnl).toBeNull();
  });

  it("unrealized is a valuation against basis", () => {
    const mv = buildTradingMarketView(base, 150);
    expect(mv.marketValue).toBe(1500);
    expect(mv.unrealizedPnl).toBe(500);
    expect(mv.unrealizedPct).toBeCloseTo(0.5);
    expect(mv.averageCost).toBe(100);
  });

  it("zero-basis holdings have no percentage (no divide-by-zero)", () => {
    const mv = buildTradingMarketView({ ...base, totalCostBasis: 0 }, 150);
    expect(mv.unrealizedPnl).toBe(1500);
    expect(mv.unrealizedPct).toBeNull();
  });

  /* AUD-45 (C-06): ghost (0-qty) and negative-qty rows never produce a
   * market valuation — no negative marketValue, no ghost figures. */
  it("AUD-45 zero-quantity ghost position has null market figures", () => {
    const mv = buildTradingMarketView({ ...base, quantity: 0, totalCostBasis: 0 }, 150);
    expect(mv.marketValue).toBeNull();
    expect(mv.unrealizedPnl).toBeNull();
    expect(mv.averageCost).toBeNull();
  });

  it("AUD-45 negative-quantity position has null (never negative) market value", () => {
    const mv = buildTradingMarketView({ ...base, quantity: -3 }, 150);
    expect(mv.marketValue).toBeNull();
    expect(mv.unrealizedPnl).toBeNull();
  });

  /* AUD-16 (C-07): stale catalog price (real last-observation age > 48h)
   * must not value the position. */
  it("AUD-16 stale observed price (>48h) gates market value but keeps basis figures", () => {
    const nowSec = 1_800_000_000;
    const mv = buildTradingMarketView(base, 150, { nowSec, priceObservedAtSec: nowSec - 49 * 3600 });
    expect(mv.marketValue).toBeNull();
    expect(mv.unrealizedPnl).toBeNull();
    expect(mv.averageCost).toBe(100);
  });

  it("AUD-16 fresh observed price (≤48h, boundary inclusive) values normally", () => {
    const nowSec = 1_800_000_000;
    expect(buildTradingMarketView(base, 150, { nowSec, priceObservedAtSec: nowSec - 48 * 3600 }).marketValue).toBe(1500);
    expect(buildTradingMarketView(base, 150, { nowSec, priceObservedAtSec: nowSec - 3600 }).marketValue).toBe(1500);
  });

  it("AUD-16 (2.17.0) future-dated observation does not value; EXPLICIT null observation is NOT fresh, omitted freshness stays legacy", () => {
    // 2.17.0 strict zero-snapshot gating: a freshness object that was
    // actually supplied (catalog-based callers always supply one) with
    // priceObservedAtSec === null means "this item has ZERO observations"
    // — the catalog price is unobserved and must not value anything.
    // This REPLACES the pre-2.17.0 expectation (null ⇒ valued at 1500);
    // it is stricter, not weaker. Legacy callers that supply NO freshness
    // argument at all keep the old ungated behaviour (cannot judge age).
    const nowSec = 1_800_000_000;
    expect(buildTradingMarketView(base, 150, { nowSec, priceObservedAtSec: nowSec + 3600 }).marketValue).toBeNull();
    expect(buildTradingMarketView(base, 150, { nowSec, priceObservedAtSec: null }).marketValue).toBeNull();
    expect(buildTradingMarketView(base, 150, { nowSec, priceObservedAtSec: null }).unrealizedPnl).toBeNull();
    expect(buildTradingMarketView(base, 150).marketValue).toBe(1500); // legacy: freshness undefined
    expect(evaluatePriceTarget("below", 100, 90, { nowSec, priceObservedAtSec: null })).toBeNull();
    expect(evaluatePriceTarget("below", 100, 90)).toBe(true); // legacy: freshness undefined
    expect(evaluatePriceTarget("below", 100, 90, { nowSec, priceObservedAtSec: nowSec - 72 * 3600 })).toBeNull();
    expect(evaluatePriceTarget("below", 100, 90, { nowSec, priceObservedAtSec: nowSec - 3600 })).toBe(true);
  });

  it("AUD-15 market value beyond safe range becomes null, never rounded", () => {
    const mv = buildTradingMarketView({ ...base, quantity: 2_147_483_647 }, 1_000_000_000_000_000);
    expect(mv.marketValue).toBeNull();
  });
});

describe("AUD-45 overview aggregates", () => {
  it("coverage counts only current long holdings — ghosts/shorts excluded everywhere", () => {
    const coverage = tradingCoverageOf([
      { quantity: 5, marketValue: 500, costBasisKnown: true },
      { quantity: 3, marketValue: null, costBasisKnown: false },
      { quantity: 0, marketValue: null, costBasisKnown: true }, // ghost
      { quantity: -2, marketValue: null, costBasisKnown: true }, // short
    ]);
    expect(coverage).toEqual({ pricedPositions: 1, totalPositions: 2, knownBasisPositions: 1 });
  });

  it("best/worst lists are disjoint for small sets (<6 performers)", () => {
    const items = [50, 30, 10, -20].map((v, i) => ({ itemId: i + 1, unrealizedPnl: v }));
    const { best, worst } = splitBestWorstPerformers(items);
    expect(best.map((p) => p.itemId)).toEqual([1, 2, 3]);
    expect(worst.map((p) => p.itemId)).toEqual([4]);
    const bestIds = new Set(best.map((p) => p.itemId));
    expect(worst.every((p) => !bestIds.has(p.itemId))).toBe(true);
    const two = splitBestWorstPerformers(items.slice(0, 2));
    expect(two.best).toHaveLength(2);
    expect(two.worst).toEqual([]);
  });
});

describe("evaluatePriceTarget", () => {
  it("below/above semantics and unpriced null", () => {
    expect(evaluatePriceTarget("below", 100, 90)).toBe(true);
    expect(evaluatePriceTarget("below", 100, 100)).toBe(true);
    expect(evaluatePriceTarget("below", 100, 110)).toBe(false);
    expect(evaluatePriceTarget("above", 100, 110)).toBe(true);
    expect(evaluatePriceTarget("above", 100, 90)).toBe(false);
    expect(evaluatePriceTarget("below", 100, null)).toBeNull();
    expect(evaluatePriceTarget("below", 100, 0)).toBeNull();
  });
});
