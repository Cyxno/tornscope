import { describe, expect, it } from "vitest";
import {
  buildPortfolioIntelligence,
  cashFlowAsOf,
  portfolioCheckpoints,
  replayPortfolioAsOf,
  type PortfolioCatalogPricePoint,
  type PortfolioIntelligenceInput,
  type PortfolioIntelligencePosition,
  type PortfolioIntelligenceTx,
} from "../src/portfolio-intelligence.js";

const NOW = Math.floor(Date.parse("2026-06-30T12:00:00.000Z") / 1000);
const DAY = 86_400;
const ago = (d: number) => NOW - d * DAY;
const tx = (
  id: string,
  type: PortfolioIntelligenceTx["type"],
  occurredAt: number,
  extra: Partial<PortfolioIntelligenceTx> = {}
): PortfolioIntelligenceTx => ({
  id,
  type,
  itemId: null,
  quantity: 0,
  unitPrice: null,
  fee: 0,
  amount: null,
  occurredAt,
  createdAt: occurredAt + 1,
  ...extra,
});
const pos = (itemId: number, extra: Partial<PortfolioIntelligencePosition> = {}): PortfolioIntelligencePosition => ({
  itemId,
  name: `Item ${itemId}`,
  category: "Plushie",
  quantity: 2,
  totalCostBasis: 1000,
  costBasisKnown: true,
  marketPrice: 700,
  priceObservedAt: NOW - 3600,
  marketValue: 1400,
  unrealizedPnl: 400,
  unrealizedPct: 40,
  realizedPnl: 100,
  realizedPnlComplete: true,
  saleDays30d: 12,
  circulationObserved: 5000,
  ...extra,
});

const baseInput = (): PortfolioIntelligenceInput => ({
  transactions: [
    tx("t1", "deposit", ago(60), { amount: 5000 }),
    tx("t2", "buy", ago(40), { itemId: 1, quantity: 2, unitPrice: 500, fee: 0 }),
    tx("t3", "sell", ago(20), { itemId: 2, quantity: 1, unitPrice: 900, fee: 50 }),
  ],
  positions: [pos(1)],
  catalogPricesByItem: new Map<number, PortfolioCatalogPricePoint[]>([
    [1, [{ t: ago(40), price: 500 }, { t: ago(10), price: 600 }, { t: ago(1), price: 700 }, { t: NOW + DAY, price: 999999 }]],
  ]),
  window: "90d",
  nowSec: NOW,
});

describe("no-look-ahead as-of replays (2.18.2)", () => {
  it("bounded checkpoints never exceed nowSec", () => {
    for (const w of ["30d", "90d", "180d", "all"] as const) {
      const points = portfolioCheckpoints(w, NOW);
      expect(points.length).toBeLessThanOrEqual(27);
      expect(points[points.length - 1]).toBe(NOW);
      expect(points.every((t) => t <= NOW)).toBe(true);
    }
  });

  it("ignores future transactions and future price observations", () => {
    const input = baseInput();
    const future = replayPortfolioAsOf(
      [...input.transactions, tx("future", "buy", NOW + 100, { itemId: 1, quantity: 100, unitPrice: 1 })],
      input.catalogPricesByItem,
      NOW
    );
    expect(future.quantityByItem.get(1)).toBe(2);
    expect(future.marketValue).toBe(1400); // 2 × 700, NOT 2 × 999999
    const old = replayPortfolioAsOf(input.transactions, input.catalogPricesByItem, ago(30));
    expect(old.marketValue).toBeNull(); // no fresh (<=48h) observation at that checkpoint — never $0
    expect(old.quantityByItem.get(1)).toBe(2);
  });

  it("reconstructs cash only from cash and priced buy/sell flows (never asset conversions)", () => {
    const c = cashFlowAsOf(
      [
        tx("d", "deposit", ago(50), { amount: 5000 }),
        tx("b", "buy", ago(40), { itemId: 1, quantity: 2, unitPrice: 500, fee: 25 }),
        tx("itemdep", "deposit", ago(30), { itemId: 1, quantity: 1 }),
        tx("adj", "adjustment", ago(25), { itemId: 1, quantity: -1 }),
        tx("s", "sell", ago(20), { itemId: 2, quantity: 1, unitPrice: 900, fee: 50 }),
        tx("w", "withdrawal", ago(10), { amount: 1000, fee: 10 }),
      ],
      NOW
    );
    expect(c.complete).toBe(true);
    expect(c.cash).toBe(5000 - 1025 + 850 - 1010); // 3815
    const incomplete = cashFlowAsOf([tx("b", "buy", ago(5), { itemId: 1, quantity: 1, unitPrice: null })], NOW);
    expect(incomplete.cash).toBeNull();
    expect(incomplete.complete).toBe(false);
  });
});

describe("portfolio intelligence output (2.18.2)", () => {
  it("is deterministic, preserves unknown basis and flags incomplete realized P&L", () => {
    const input = baseInput();
    input.positions.push(
      pos(2, { name: "Unknown Basis", category: "Flower", quantity: 3, totalCostBasis: null, costBasisKnown: false, marketPrice: 100, marketValue: 300, unrealizedPnl: null, unrealizedPct: null, realizedPnlComplete: false, saleDays30d: 0, circulationObserved: 0 })
    );
    const a = buildPortfolioIntelligence(input);
    const b = buildPortfolioIntelligence(input);
    expect(a).toEqual(b);
    expect(a.performance.investedCost).toBeNull(); // unknown basis never replaced by 0
    expect(a.performance.realizedPnlComplete).toBe(false);
    expect(a.performance.unknownBasisPositions).toBe(1);
    expect(a.riskFlags.some((f) => f.kind === "unknown_basis" && f.itemId === 2)).toBe(true);
    expect(a.riskFlags.some((f) => f.kind === "low_liquidity" && f.itemId === 2)).toBe(true);
    expect(a.disclosures.join(" ")).toContain("no look-ahead");
  });

  it("reports concentration, HHI, cash, allocation, investment analysis and inferred opportunity cost", () => {
    const input = baseInput();
    input.opportunityContext = { medianRoiPct: 35, candidateCount: 4 };
    const res = buildPortfolioIntelligence(input);
    expect(res.performance.investedCost).toBe(1000);
    expect(res.performance.marketValue).toBe(1400);
    expect(res.performance.unrealizedPnl).toBe(400);
    expect(res.performance.realizedPnl).toBe(100);
    expect(res.performance.totalReturn).toBe(500);
    expect(res.performance.roiPct).toBe(50);
    expect(res.performance.equityCurve.length).toBeGreaterThan(2);
    expect(res.allocation.cashBalance).toBe(5000 - 1000 + 900 - 50); // 4850
    expect(res.allocation.hhi).toBe(1); // single position
    expect(res.allocation.categories[0]!.sharePct).toBe(100);
    expect(res.allocation.exposureByItem[0]!.itemId).toBe(1);
    expect(res.investmentAnalysis.bestPerformers[0]!.itemId).toBe(1);
    expect(res.investmentAnalysis.opportunityCost.evidenceClass).toBe("inferred");
    expect(res.investmentAnalysis.opportunityCost.statement).toContain("not a recommendation");
    expect(res.riskFlags.some((f) => f.kind === "concentration" && f.severity === "high")).toBe(true);
    expect(res.riskFlags.some((f) => f.kind === "stale_valuation")).toBe(false);
  });

  it("flags large unrealized losses and stale valuations without guessing a price", () => {
    const input = baseInput();
    input.positions = [
      pos(1, { marketPrice: null, priceObservedAt: null, marketValue: null, unrealizedPnl: null, unrealizedPct: null }),
      pos(2, { quantity: 1, totalCostBasis: 1000, marketPrice: 600, marketValue: 600, unrealizedPnl: -400, unrealizedPct: -40 }),
    ];
    const res = buildPortfolioIntelligence(input);
    expect(res.riskFlags.some((f) => f.kind === "stale_valuation" && f.itemId === 1)).toBe(true);
    expect(res.riskFlags.some((f) => f.kind === "large_unrealized_loss" && f.itemId === 2)).toBe(true);
    expect(res.performance.unpricedPositions).toBe(1);
  });
});
