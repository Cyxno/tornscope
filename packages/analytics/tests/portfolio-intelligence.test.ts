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

  it("2.18.6: averageHoldingDays is null (never NaN) when an open position's acquisition is missing from history", () => {
    const input = baseInput();
    input.positions.push(
      pos(2, {
        totalCostBasis: 500,
        costBasisKnown: true,
        marketPrice: 300,
        priceObservedAt: NOW - 3600,
        marketValue: 600,
        unrealizedPnl: 100,
        unrealizedPct: 20,
        realizedPnl: 0,
        realizedPnlComplete: true,
      })
    );
    // pos(2) has no acquisition transaction in the retained journal.
    const res = buildPortfolioIntelligence(input);
    expect(res.performance.averageHoldingDays).toBeNull();
    expect(Number.isNaN(res.performance.averageHoldingDays as unknown as number)).toBe(false);
    expect(JSON.stringify(res.performance.averageHoldingDays)).toBe("null");
    expect(res.disclosures.join(" ")).toContain("Average holding period is unavailable");
    expect(res.investmentAnalysis.bestPerformers.find((p) => p.itemId === 2)?.holdingDays).toBeNull();

    const complete = buildPortfolioIntelligence(baseInput());
    expect(complete.performance.averageHoldingDays).toBe(40);
    expect(complete.disclosures.join(" ")).not.toContain("Average holding period is unavailable");
  });

  it("2.18.7: truncated journal never treats a retained later purchase as the original acquisition", () => {
    const input = baseInput();
    input.transactions = [
      tx("d", "deposit", ago(120), { amount: 5000 }),
      // The earlier acquisition was dropped by the newest-2000 truncation;
      // this retained buy is only a later purchase, not the first acquisition.
      tx("later-buy", "buy", ago(5), { itemId: 1, quantity: 2, unitPrice: 500, fee: 0 }),
    ];
    input.journalTruncated = true;
    const res = buildPortfolioIntelligence(input);
    expect(res.performance.averageHoldingDays).toBeNull();
    expect(res.investmentAnalysis.bestPerformers.find((p) => p.itemId === 1)?.holdingDays ?? null).toBeNull();
    expect(res.disclosures.join(" ")).toContain("retained later purchase is never treated as the original acquisition");
    // Without the truncation flag the same retained later buy would look like
    // a 5-day-old original acquisition.
    const unflagged = buildPortfolioIntelligence({ ...input, journalTruncated: false });
    expect(unflagged.performance.averageHoldingDays).toBe(5);
  });

  it("2.18.7: truncated price history discloses partial historical equity/allocation/coverage", () => {
    const res = buildPortfolioIntelligence({ ...baseInput(), priceHistoryTruncated: true });
    expect(res.disclosures.join(" ")).toContain("Market price snapshot history was truncated");
    expect(res.disclosures.join(" ")).toContain("must not be treated as complete history");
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
    // 2.18.5: mixed priced/unpriced must never produce shares or HHI.
    expect(res.allocation.valuationBasis).toBeNull();
    expect(res.allocation.valuationComplete).toBe(false);
    expect(res.allocation.hhi).toBeNull();
    expect(res.allocation.exposureByItem.every((x) => x.sharePct === null)).toBe(true);
    expect(res.riskFlags.some((f) => f.kind === "concentration")).toBe(false);
  });

  it("keeps per-position total return null while realized P&L is incomplete", () => {
    const input = baseInput();
    input.positions = [
      pos(1, { totalCostBasis: 1000, costBasisKnown: true, marketPrice: 700, priceObservedAt: NOW - 3600, marketValue: 1400, unrealizedPnl: 400, realizedPnl: 100, realizedPnlComplete: true }),
      pos(2, { totalCostBasis: 500, costBasisKnown: true, marketPrice: 300, priceObservedAt: NOW - 3600, marketValue: 600, unrealizedPnl: 100, realizedPnl: 50, realizedPnlComplete: false }),
    ];
    const res = buildPortfolioIntelligence(input);
    const complete = res.investmentAnalysis.bestPerformers.find((p) => p.itemId === 1)!;
    expect(complete.realizedPnlComplete).toBe(true);
    expect(complete.totalReturn).toBe(500);
    expect(complete.totalRoiPct).toBe(50);
    const incomplete = res.investmentAnalysis.bestPerformers.find((p) => p.itemId === 2);
    if (incomplete) {
      expect(incomplete.realizedPnlComplete).toBe(false);
      expect(incomplete.totalReturn).toBeNull();
      expect(incomplete.totalRoiPct).toBeNull();
    } else {
      // An incomplete position may be filtered out of rankings; either way it
      // must never surface a fabricated combined total.
      expect(res.investmentAnalysis.bestPerformers.some((p) => p.itemId === 2 && p.totalReturn != null)).toBe(false);
    }
    // Aggregate must also stay null while any realized P&L is incomplete.
    expect(res.performance.realizedPnlComplete).toBe(false);
    expect(res.performance.totalReturn).toBeNull();
    expect(res.performance.roiPct).toBeNull();
  });
});

describe("2.18.5 allocation valuation invariants", () => {
  const emptyInput = (positions: PortfolioIntelligencePosition[]): PortfolioIntelligenceInput => ({
    transactions: [],
    positions,
    catalogPricesByItem: new Map(),
    window: "90d",
    nowSec: NOW,
  });
  const priced = (itemId: number, marketValue: number, totalCostBasis: number, category = "Plushie") =>
    pos(itemId, {
      category,
      quantity: 1,
      totalCostBasis,
      marketPrice: marketValue,
      priceObservedAt: NOW - 3600,
      marketValue,
      unrealizedPnl: marketValue - totalCostBasis,
      unrealizedPct: totalCostBasis > 0 ? Math.round(((marketValue - totalCostBasis) / totalCostBasis) * 100) : null,
      realizedPnl: 0,
      saleDays30d: 10,
    });
  const unpriced = (itemId: number, totalCostBasis: number | null, category = "Flower") =>
    pos(itemId, {
      category,
      quantity: 1,
      totalCostBasis,
      costBasisKnown: totalCostBasis != null,
      marketPrice: null,
      priceObservedAt: null,
      marketValue: null,
      unrealizedPnl: null,
      unrealizedPct: null,
      realizedPnl: 0,
      saleDays30d: 10,
    });

  it("all positions priced: shares reconcile to 100% and 0 <= HHI <= 1 with unequal values", () => {
    const res = buildPortfolioIntelligence(emptyInput([priced(1, 100, 80), priced(2, 300, 200), priced(3, 600, 400)]));
    expect(res.allocation.valuationBasis).toBe("market_value");
    expect(res.allocation.valuationComplete).toBe(true);
    const sum = res.allocation.exposureByItem.reduce((s, x) => s + (x.sharePct ?? 0), 0);
    expect(sum).toBeCloseTo(100, 1);
    expect(res.allocation.hhi).toBe(0.46); // 0.1^2 + 0.3^2 + 0.6^2
    expect(res.allocation.hhi!).toBeGreaterThanOrEqual(0);
    expect(res.allocation.hhi!).toBeLessThanOrEqual(1);
    expect(res.allocation.categories.reduce((s, c) => s + (c.sharePct ?? 0), 0)).toBeCloseTo(100, 1);
  });

  it("single priced position yields HHI 1 and 100% share; all unpriced with known basis uses cost-basis basis", () => {
    const single = buildPortfolioIntelligence(emptyInput([priced(1, 500, 400)]));
    expect(single.allocation.hhi).toBe(1);
    expect(single.allocation.exposureByItem[0]!.sharePct).toBe(100);

    const unpricedKnown = buildPortfolioIntelligence(emptyInput([unpriced(1, 100), unpriced(2, 300)]));
    expect(unpricedKnown.allocation.valuationBasis).toBe("cost_basis");
    expect(unpricedKnown.allocation.valuationComplete).toBe(true);
    expect(unpricedKnown.allocation.hhi).toBe(0.63); // round2(0.25^2 + 0.75^2 = 0.625)
    expect(unpricedKnown.allocation.exposureByItem.reduce((s, x) => s + (x.sharePct ?? 0), 0)).toBeCloseTo(100, 1);
    expect(unpricedKnown.allocation.exposureByItem.every((x) => x.marketValue === null)).toBe(true);
  });

  it("mixed priced/unpriced or unknown basis never mix denominators (no HHI = 2)", () => {
    const mixed = buildPortfolioIntelligence(emptyInput([priced(1, 100, 100), unpriced(2, 100)]));
    expect(mixed.allocation.valuationBasis).toBeNull();
    expect(mixed.allocation.valuationComplete).toBe(false);
    expect(mixed.allocation.hhi).toBeNull();
    expect(mixed.allocation.exposureByItem).toEqual([]); // no consistent ranking basis
    expect(mixed.allocation.categories.every((c) => c.sharePct === null)).toBe(true);
    expect(mixed.riskFlags.some((f) => f.kind === "concentration")).toBe(false);
    expect(mixed.disclosures.join(" ")).toContain("no incompatible valuation bases are combined");

    const unknownBasis = buildPortfolioIntelligence(emptyInput([priced(1, 100, 100), unpriced(2, null)]));
    expect(unknownBasis.allocation.hhi).toBeNull();
    expect(unknownBasis.allocation.valuationComplete).toBe(false);

    const allUnknown = buildPortfolioIntelligence(emptyInput([unpriced(1, null), unpriced(2, null)]));
    expect(allUnknown.allocation.valuationBasis).toBeNull();
    expect(allUnknown.allocation.hhi).toBeNull();
  });

  it("zero-value positions produce null shares and HHI rather than NaN or division by zero", () => {
    const zero = buildPortfolioIntelligence(emptyInput([priced(1, 0, 0), priced(2, 0, 0)]));
    expect(zero.allocation.valuationBasis).toBe("market_value");
    expect(zero.allocation.valuationComplete).toBe(false);
    expect(zero.allocation.hhi).toBeNull();
    expect(zero.allocation.exposureByItem.every((x) => x.sharePct === null)).toBe(true);

    const empty = buildPortfolioIntelligence(emptyInput([]));
    expect(empty.allocation.hhi).toBeNull();
    expect(empty.allocation.valuationComplete).toBe(false);
  });

  it("no historical category attribution is fabricated from current labels", () => {
    const res = buildPortfolioIntelligence(emptyInput([priced(1, 100, 100, "Plushie")]));
    expect(res.allocation.allocationChanges.every((c) => c.topCategory === null && c.topCategorySharePct === null)).toBe(true);
    expect(res.disclosures.join(" ")).toContain("Historical category attribution is unavailable");
  });
});

describe("2.18.5 cash amount completeness", () => {
  const cashTx = (id: string, type: "deposit" | "withdrawal", amount: number | null, occurredAt = ago(10)): PortfolioIntelligenceTx => ({
    id,
    type,
    itemId: null,
    quantity: 0,
    unitPrice: null,
    fee: 0,
    amount,
    occurredAt,
    createdAt: occurredAt + 1,
  });

  it("known deposits and withdrawals reconstruct exact cash", () => {
    expect(cashFlowAsOf([cashTx("d", "deposit", 5000), cashTx("w", "withdrawal", 1200)], NOW)).toEqual({ cash: 3800, complete: true });
    // As-of reconstruction excludes later transactions.
    expect(cashFlowAsOf([cashTx("d", "deposit", 5000, ago(20)), cashTx("w", "withdrawal", 1200, ago(2))], ago(10))).toEqual({ cash: 5000, complete: true });
  });

  it("missing deposit or withdrawal amount leaves cash unknown, never 0", () => {
    for (const tx of [cashTx("d", "deposit", null), cashTx("w", "withdrawal", null)]) {
      expect(cashFlowAsOf([tx], NOW)).toEqual({ cash: null, complete: false });
    }
    expect(cashFlowAsOf([cashTx("d", "deposit", 5000), cashTx("d2", "deposit", null)], NOW)).toEqual({ cash: null, complete: false });
    expect(cashFlowAsOf([cashTx("d", "deposit", 5000), cashTx("w", "withdrawal", null, ago(2))], ago(10))).toEqual({ cash: 5000, complete: true });
    expect(cashFlowAsOf([cashTx("d", "deposit", 5000), cashTx("w", "withdrawal", null, ago(2))], NOW)).toEqual({ cash: null, complete: false });
  });

  it("incomplete cash propagates into portfolio disclosure and totalCapital", () => {
    const res = buildPortfolioIntelligence({
      transactions: [cashTx("d", "deposit", 5000), cashTx("w", "withdrawal", null)],
      positions: [],
      catalogPricesByItem: new Map(),
      window: "90d",
      nowSec: NOW,
    });
    expect(res.allocation.cashBalance).toBeNull();
    expect(res.allocation.cashComplete).toBe(false);
    expect(res.allocation.totalCapital).toBeNull();
    expect(res.disclosures.join(" ")).toContain("never $0");
  });
});
