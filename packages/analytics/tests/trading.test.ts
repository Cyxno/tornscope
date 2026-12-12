import { describe, expect, it } from "vitest";
import {
  buildTradingMarketView,
  evaluatePriceTarget,
  replayItemTransactions,
  sortTradingTransactions,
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
