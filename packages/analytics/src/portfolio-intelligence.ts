/**
 * Portfolio Intelligence pure analytics (2.18.2).
 *
 * Deterministic replay over the personal journal + existing authoritative
 * positions + separate catalog-price observations. No I/O, no wall-clock
 * reads (nowSec passed in), no randomness, no look-ahead.
 *
 * Accounting contract is IDENTICAL to 2.14.0/2.16.0:
 *   - replayItemTransactions is the single replay engine;
 *   - unknown basis stays unknown, never 0;
 *   - item deposits/withdrawals/adjustments are asset conversions, never
 *     cash movements or realized P&L;
 *   - market valuations are `estimated`, never executable prices.
 */
import {
  PORTFOLIO_INTELLIGENCE_DISCLOSURES,
  type PortfolioAllocationView,
  type PortfolioIntelligenceResponse,
  type PortfolioIntelligenceWindow,
  type PortfolioPerformanceView,
  type PortfolioPositionIntelligenceView,
  type PortfolioRiskFlag,
  type TradingTransactionType,
} from "@tornscope/shared";
import { replayItemTransactions, sortTradingTransactions, TRADING_PRICE_FRESHNESS_MAX_AGE_SEC, type TradingTxLite } from "./trading.js";
import { marketMedian } from "./market-intelligence.js";

export interface PortfolioIntelligenceTx extends TradingTxLite {
  type: TradingTransactionType;
  itemId: number | null;
  /** Cash amount for item-less deposit/withdrawal (journal `totalValue`). */
  amount: number | null;
}

export interface PortfolioIntelligencePosition {
  itemId: number;
  name: string;
  category: string;
  quantity: number;
  totalCostBasis: number | null;
  costBasisKnown: boolean;
  marketPrice: number | null;
  priceObservedAt: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
  realizedPnl: number;
  realizedPnlComplete: boolean;
  saleDays30d: number | null;
  circulationObserved: number | null;
}

export interface PortfolioCatalogPricePoint {
  t: number;
  price: number;
}

export interface PortfolioIntelligenceInput {
  transactions: readonly PortfolioIntelligenceTx[];
  positions: readonly PortfolioIntelligencePosition[];
  catalogPricesByItem: ReadonlyMap<number, readonly PortfolioCatalogPricePoint[]>;
  window: PortfolioIntelligenceWindow;
  nowSec: number;
  /** Optional gated opportunity ROI context (2.18.0) for explicit inference only. */
  opportunityContext?: { medianRoiPct: number | null; candidateCount: number };
  /** 2.18.7: journal was truncated; retained acquisitions may not be original. */
  journalTruncated?: boolean;
  /** 2.18.7: price snapshot history was truncated; historical replay is partial. */
  priceHistoryTruncated?: boolean;
}

const DAY = 86_400;
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const pctChange = (num: number, den: number): number | null => (den > 0 ? round2((num / den) * 100) : null);

const WINDOW_DAYS: Record<PortfolioIntelligenceWindow, number | null> = {
  "30d": 30,
  "90d": 90,
  "180d": 180,
  all: null,
};

/** UTC day key for unix seconds. */
export function portfolioDayKey(epochSec: number): string {
  return new Date(Math.floor(epochSec) * 1000).toISOString().slice(0, 10);
}

/** Bounded as-of checkpoints (≤27), weekly for longer windows, no future days. */
export function portfolioCheckpoints(window: PortfolioIntelligenceWindow, nowSec: number): number[] {
  const days = WINDOW_DAYS[window];
  const step = days == null || days > 30 ? 7 : 2;
  const span = days ?? 180;
  const todayStart = Math.floor(Date.parse(`${portfolioDayKey(nowSec)}T00:00:00.000Z`) / 1000);
  const points: number[] = [];
  for (let back = span; back >= 0; back -= step) {
    const t = todayStart - back * DAY + DAY - 1;
    if (t <= nowSec) points.push(t);
  }
  if (points.length === 0 || points[points.length - 1] !== nowSec) points.push(nowSec);
  return points;
}

/** Deterministic known cash flow up to asOf; null (incomplete) if a priced
 *  buy/sell has an unknown unitPrice (we never guess 0 cash). */
export function cashFlowAsOf(transactions: readonly PortfolioIntelligenceTx[], asOfSec: number): { cash: number | null; complete: boolean } {
  let cash = 0;
  let complete = true;
  for (const tx of sortTradingTransactions(transactions)) {
    if (tx.occurredAt > asOfSec) break;
    const gross = tx.unitPrice != null && tx.quantity > 0 ? tx.quantity * tx.unitPrice : null;
    switch (tx.type) {
      case "deposit":
        if (tx.itemId == null) {
          // 2.18.5: an unknown cash amount stays unknown — never silently $0.
          if (tx.amount == null) complete = false;
          else cash += tx.amount - tx.fee;
        }
        break;
      case "withdrawal":
        if (tx.itemId == null) {
          if (tx.amount == null) complete = false;
          else cash -= tx.amount + tx.fee;
        }
        break;
      case "buy":
        if (gross == null) complete = false;
        else cash -= gross + tx.fee;
        break;
      case "sell":
        if (gross == null) complete = false;
        else cash += gross - tx.fee;
        break;
      case "adjustment":
        break; // asset conversion, never cash
    }
  }
  return { cash: complete ? cash : null, complete };
}

/** Last price observation at or before asOf within the 48h freshness bound. */
function priceAsOf(
  points: readonly PortfolioCatalogPricePoint[] | undefined,
  asOfSec: number
): { price: number | null; observedAt: number | null; fresh: boolean } {
  if (!points || points.length === 0) return { price: null, observedAt: null, fresh: false };
  let best: PortfolioCatalogPricePoint | null = null;
  for (const p of points) {
    if (p.t <= asOfSec && p.price > 0 && (best == null || p.t > best.t)) best = p;
  }
  if (best == null) return { price: null, observedAt: null, fresh: false };
  return {
    price: best.price,
    observedAt: best.t,
    // At historical checkpoints freshness is relative to that checkpoint.
    fresh: asOfSec - best.t <= TRADING_PRICE_FRESHNESS_MAX_AGE_SEC,
  };
}

interface AsOfSnapshot {
  t: number;
  quantityByItem: Map<number, number>;
  basisByItem: Map<number, number | null>;
  totalQuantity: number;
  knownBasisQuantity: number;
  investedCost: number | null;
  marketValue: number | null;
  pricedQuantity: number;
  cashBalance: number | null;
  cashComplete: boolean;
}

/** Strict no-look-ahead replay at one checkpoint. */
export function replayPortfolioAsOf(
  transactions: readonly PortfolioIntelligenceTx[],
  catalogPricesByItem: ReadonlyMap<number, readonly PortfolioCatalogPricePoint[]>,
  asOfSec: number
): AsOfSnapshot {
  const sorted = sortTradingTransactions(transactions);
  const byItem = new Map<number, PortfolioIntelligenceTx[]>();
  for (const tx of sorted) {
    if (tx.occurredAt > asOfSec || tx.itemId == null) continue;
    const list = byItem.get(tx.itemId) ?? [];
    list.push(tx);
    byItem.set(tx.itemId, list);
  }
  const quantityByItem = new Map<number, number>();
  const basisByItem = new Map<number, number | null>();
  let totalQuantity = 0;
  let knownBasisQuantity = 0;
  let investedCost = 0;
  let investedComplete = true;
  let marketValue = 0;
  let pricedQuantity = 0;
  for (const [itemId, txs] of byItem) {
    const r = replayItemTransactions(txs);
    if (r.quantity > 0) {
      quantityByItem.set(itemId, r.quantity);
      totalQuantity += r.quantity;
      if (r.costBasisKnown) {
        basisByItem.set(itemId, r.totalCostBasis);
        knownBasisQuantity += r.quantity;
        investedCost += r.totalCostBasis;
      } else {
        basisByItem.set(itemId, null);
        investedComplete = false;
      }
      const p = priceAsOf(catalogPricesByItem.get(itemId), asOfSec);
      if (p.price != null && p.fresh) {
        marketValue += r.quantity * p.price;
        pricedQuantity += r.quantity;
      }
    }
  }
  const cash = cashFlowAsOf(sorted, asOfSec);
  return {
    t: asOfSec,
    quantityByItem,
    basisByItem,
    totalQuantity,
    knownBasisQuantity,
    investedCost: investedComplete ? investedCost : null,
    // Null when no holding has a fresh observed price — never a fake $0.
    marketValue: pricedQuantity > 0 ? marketValue : null,
    pricedQuantity,
    cashBalance: cash.cash,
    cashComplete: cash.complete,
  };
}

/** Approximate holding days from journal history per item (weighted by current
 *  invested basis, or quantity when basis is unknown). Explicitly informative;
 *  absent when the acquisition is outside retained journal history. */
function holdingDaysByItem(
  transactions: readonly PortfolioIntelligenceTx[],
  positions: readonly PortfolioIntelligencePosition[],
  nowSec: number
): Map<number, number> {
  const sorted = sortTradingTransactions(transactions);
  const firstAcquisition = new Map<number, number>();
  for (const tx of sorted) {
    if (tx.itemId == null) continue;
    if (tx.type === "buy" || (tx.type === "deposit" && tx.itemId != null)) {
      if (!firstAcquisition.has(tx.itemId)) firstAcquisition.set(tx.itemId, tx.occurredAt);
    }
  }
  const out = new Map<number, number>();
  for (const pos of positions) {
    const first = firstAcquisition.get(pos.itemId);
    if (first != null && first <= nowSec) out.set(pos.itemId, Math.max(0, Math.round((nowSec - first) / DAY)));
  }
  return out;
}

/** Build one position intelligence view; never fills unknown basis with 0. */
export function toPositionIntelligenceView(
  pos: PortfolioIntelligencePosition,
  holdingDays: number | null,
  sharePct: number | null
): PortfolioPositionIntelligenceView {
  // 2.18.5: like the portfolio aggregate, never combine an incomplete realized
  // P&L into a per-position total return / total ROI.
  const totalReturn = pos.unrealizedPnl != null && pos.realizedPnlComplete ? pos.unrealizedPnl + pos.realizedPnl : null;
  return {
    itemId: pos.itemId,
    name: pos.name,
    category: pos.category,
    quantity: pos.quantity,
    invested: pos.costBasisKnown ? pos.totalCostBasis : null,
    marketValue: pos.marketValue,
    unrealizedPnl: pos.unrealizedPnl,
    unrealizedPct: pos.unrealizedPct,
    realizedPnl: pos.realizedPnl,
    realizedPnlComplete: pos.realizedPnlComplete,
    totalReturn,
    totalRoiPct: totalReturn != null && pos.costBasisKnown && pos.totalCostBasis != null
      ? pctChange(totalReturn, pos.totalCostBasis)
      : null,
    holdingDays,
    sharePct,
    saleDays30d: pos.saleDays30d,
    circulationObserved: pos.circulationObserved,
    provenance: pos.marketValue != null ? "estimated" : "unknown",
  };
}

export function buildPortfolioIntelligence(input: PortfolioIntelligenceInput): PortfolioIntelligenceResponse {
  const { transactions, positions, catalogPricesByItem, window, nowSec } = input;
  const checkpoints = portfolioCheckpoints(window, nowSec);
  const snapshots = checkpoints.map((t) => replayPortfolioAsOf(transactions, catalogPricesByItem, t));

  // Closed positions (quantity <= 0) carry realized P&L only — they never
  // contribute cost basis, valuation or allocation of current holdings.
  const open = positions.filter((p) => p.quantity > 0);
  let investedCost = 0;
  let investedComplete = true;
  let marketValue = 0;
  let pricedPositions = 0;
  let unknownBasisPositions = 0;
  let unpricedPositions = 0;
  let realizedPnl = 0;
  let realizedPnlComplete = true;
  for (const pos of open) {
    if (!pos.costBasisKnown || pos.totalCostBasis == null) {
      unknownBasisPositions += 1;
      investedComplete = false;
    } else investedCost += pos.totalCostBasis;
    if (pos.marketValue == null || pos.marketPrice == null) unpricedPositions += 1;
    else {
      marketValue += pos.marketValue;
      pricedPositions += 1;
    }
  }
  for (const pos of positions) {
    realizedPnl += pos.realizedPnl;
    if (!pos.realizedPnlComplete) realizedPnlComplete = false;
  }
  const unrealizedPnl = investedComplete && pricedPositions === open.length && open.length > 0
    ? marketValue - investedCost
    : null;
  // 2.18.5: never combine an incomplete realized P&L into totalReturn or ROI.
  const totalReturn = unrealizedPnl != null && realizedPnlComplete ? unrealizedPnl + realizedPnl : null;
  const roiPct = totalReturn != null && investedCost > 0 ? pctChange(totalReturn, investedCost) : null;
  const held = open;
  const journalTruncated = input.journalTruncated === true;
  // 2.18.7: when the journal is truncated, a retained later buy/deposit may
  // stand in front of an earlier acquisition that was outside the bounded
  // window. Never treat that later row as the original acquisition.
  const holdingByItem = journalTruncated ? new Map<number, number>() : holdingDaysByItem(transactions, open, nowSec);
  // 2.18.6: a truncated/missing acquisition history leaves a position's
  // holding period unknown. Never average only the known subset or let an
  // undefined map lookup poison the metric to NaN/JSON null silently.
  const holdingIncomplete = held.length > 0 && (journalTruncated || held.some((p) => !holdingByItem.has(p.itemId)));
  let holdingNumerator = 0;
  let holdingDenominator = 0;
  for (const p of held) {
    const days = holdingByItem.get(p.itemId);
    if (days == null) continue;
    const weight = p.costBasisKnown && p.totalCostBasis != null ? p.totalCostBasis : Math.max(1, p.quantity);
    holdingNumerator += days * weight;
    holdingDenominator += weight;
  }
  const averageHoldingDays = !holdingIncomplete && held.length > 0 && holdingDenominator > 0
    ? round1(holdingNumerator / holdingDenominator)
    : null;

  const equityCurve: PortfolioPerformanceView["equityCurve"] = snapshots.map((s) => ({
    day: portfolioDayKey(s.t),
    investedCost: s.investedCost,
    marketValue: s.marketValue,
    // Estimated holdings market value + known journal cash; null when either is unknown.
    totalEquity: s.marketValue != null && s.cashBalance != null ? s.marketValue + s.cashBalance : null,
    cashBalance: s.cashBalance,
    coveragePct: s.totalQuantity > 0
      ? round1((Math.min(s.knownBasisQuantity, s.pricedQuantity) / s.totalQuantity) * 100)
      : 100,
  }));

  const finalCash = cashFlowAsOf(sortTradingTransactions(transactions), nowSec);
  const investedCapital = investedComplete ? investedCost : null;
  const totalCapital = investedCapital != null && finalCash.cash != null ? investedCapital + finalCash.cash : null;

  // 2.18.5: ONE consistent valuation basis for all shares and HHI. Mixing
  // market values of priced positions with historical cost bases of unpriced
  // positions in the same numerator/denominator produced impossible HHI > 1
  // and shares that did not reconcile to 100%.
  const allPriced = open.length > 0 && pricedPositions === open.length;
  const allCostBasisKnown = open.length > 0 && investedComplete;
  const valuationBasis: PortfolioAllocationView["valuationBasis"] = allPriced
    ? "market_value"
    : pricedPositions === 0 && allCostBasisKnown
      ? "cost_basis"
      : null;
  const basisValue = (p: PortfolioIntelligencePosition): number | null => {
    if (valuationBasis === "market_value") return p.marketValue;
    if (valuationBasis === "cost_basis") return p.costBasisKnown ? p.totalCostBasis : null;
    return null;
  };
  const denom = valuationBasis === "market_value"
    ? marketValue
    : valuationBasis === "cost_basis"
      ? investedCost
      : 0;
  const valuationComplete = valuationBasis != null && denom > 0;
  const shares = open.map((p) => {
    const value = basisValue(p);
    return { pos: p, value, sharePct: valuationComplete && value != null ? round2((value / denom) * 100) : null };
  });
  const rawHhi = valuationComplete
    ? shares.reduce((s, x) => s + ((x.value! / denom) ** 2), 0)
    : null;
  // Mathematical invariant: 0 <= HHI <= 1 for non-negative shares summing to 1.
  const hhi = rawHhi == null ? null : Math.min(1, Math.max(0, round2(rawHhi)));

  const categoryMap = new Map<string, { invested: number; investedComplete: boolean; marketValue: number; priced: boolean; basisValue: number; count: number }>();
  for (const { pos, value } of shares) {
    const c = categoryMap.get(pos.category) ?? { invested: 0, investedComplete: true, marketValue: 0, priced: true, basisValue: 0, count: 0 };
    c.count += 1;
    if (pos.costBasisKnown && pos.totalCostBasis != null) c.invested += pos.totalCostBasis;
    else c.investedComplete = false;
    if (pos.marketValue != null) c.marketValue += pos.marketValue;
    else c.priced = false;
    if (value != null) c.basisValue += value;
    categoryMap.set(pos.category, c);
  }
  const categories: PortfolioAllocationView["categories"] = [...categoryMap]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, c]) => ({
      category,
      invested: c.investedComplete ? c.invested : null,
      marketValue: c.priced ? c.marketValue : null,
      sharePct: valuationComplete ? round2((c.basisValue / denom) * 100) : null,
      positionCount: c.count,
    }));

  const positionViews = shares
    .map(({ pos, sharePct }) => toPositionIntelligenceView(pos, holdingByItem.get(pos.itemId) ?? null, sharePct))
    .sort((a, b) => a.itemId - b.itemId);
  const rankedByReturn = [...positionViews]
    .filter((p) => p.unrealizedPct != null)
    .sort((a, b) => (b.unrealizedPct ?? -Infinity) - (a.unrealizedPct ?? -Infinity) || a.itemId - b.itemId);
  const exposureByItem = [...shares]
    .filter((s) => s.value != null)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.pos.itemId - b.pos.itemId)
    .slice(0, 10)
    .map(({ pos, sharePct }) => ({
      itemId: pos.itemId,
      name: pos.name,
      category: pos.category,
      invested: pos.costBasisKnown ? pos.totalCostBasis : null,
      marketValue: pos.marketValue,
      sharePct,
    }));

  // 2.18.5: Torn's catalog has no historical category per day. Never apply
  // today's category labels to past checkpoints as if they were historically
  // known; report cash share only when priced holdings are fully observed.
  const allocationChanges = snapshots.map((s) => {
    let pricedTotal = 0;
    let allPricedAtCheckpoint = s.totalQuantity > 0 && s.pricedQuantity === s.totalQuantity;
    for (const [itemId, qty] of s.quantityByItem) {
      const p = priceAsOf(catalogPricesByItem.get(itemId), s.t);
      if (p.price == null || !p.fresh) {
        allPricedAtCheckpoint = false;
        continue;
      }
      pricedTotal += qty * p.price;
    }
    const cashTotal = allPricedAtCheckpoint && s.cashBalance != null ? pricedTotal + s.cashBalance : null;
    return {
      day: portfolioDayKey(s.t),
      topCategory: null,
      topCategorySharePct: null,
      cashPctOfTotal: cashTotal != null && cashTotal > 0 ? round2((s.cashBalance! / cashTotal) * 100) : null,
    };
  });

  const riskFlags: PortfolioRiskFlag[] = [];
  for (const { pos, sharePct, value } of shares) {
    if (sharePct != null && sharePct >= 25) {
      riskFlags.push({
        kind: "concentration",
        severity: sharePct >= 50 ? "high" : "medium",
        itemId: pos.itemId,
        evidence: `${pos.name} represents ${sharePct}% of current ${valuationBasis === "cost_basis" ? "known cost basis" : "estimated market value"}`,
      });
    }
    if (pos.quantity > 0 && (pos.saleDays30d == null || pos.saleDays30d < 3)) {
      riskFlags.push({
        kind: "low_liquidity",
        severity: pos.saleDays30d === 0 ? "high" : "medium",
        itemId: pos.itemId,
        evidence: `${pos.name}: only ${pos.saleDays30d ?? "no"} observed sale day(s) in 30d; circulation ${pos.circulationObserved ?? "unknown"} is not sales volume`,
      });
    }
    if (pos.unrealizedPct != null && pos.unrealizedPct <= -30) {
      riskFlags.push({
        kind: "large_unrealized_loss",
        severity: pos.unrealizedPct <= -50 ? "high" : "medium",
        itemId: pos.itemId,
        evidence: `${pos.name}: estimated unrealized ${pos.unrealizedPct}% vs known basis $${pos.totalCostBasis}`,
      });
    }
    if (!pos.costBasisKnown && pos.quantity > 0) {
      riskFlags.push({
        kind: "unknown_basis",
        severity: "medium",
        itemId: pos.itemId,
        evidence: `${pos.name}: ${pos.quantity} unit(s) with unknown cost basis — never replaced with current price`,
      });
    }
    if (pos.quantity > 0 && (pos.marketPrice == null || pos.priceObservedAt == null || nowSec - pos.priceObservedAt > TRADING_PRICE_FRESHNESS_MAX_AGE_SEC)) {
      riskFlags.push({
        kind: "stale_valuation",
        severity: "medium",
        itemId: pos.itemId,
        evidence: `${pos.name}: no fresh (<=48h) price observation; valuation stays unavailable rather than guessed`,
      });
    }
    if (value != null && pos.quantity > 0 && (pos.saleDays30d == null || pos.saleDays30d < 3)) {
      // Tied-up capital is informational: combine size + thin observed sale activity.
      riskFlags.push({
        kind: "tied_up_capital",
        severity: "medium",
        itemId: pos.itemId,
        evidence: `$${value} tied in ${pos.name} with <3 observed sale days in 30d (estimated, not guaranteed illiquid)`,
      });
    }
  }
  if (hhi != null && hhi >= 0.25) {
    riskFlags.push({
      kind: "concentration",
      severity: hhi >= 0.5 ? "high" : "medium",
      evidence: `Portfolio HHI ${hhi} (>=0.25) indicates concentrated holdings across categories`,
    });
  }

  const medianPositionRoi = marketMedian(positionViews.map((p) => p.totalRoiPct).filter((v): v is number => v != null));
  const opp = input.opportunityContext ?? { medianRoiPct: null, candidateCount: 0 };
  const opportunityCost = {
    evidenceClass: "inferred" as const,
    medianPositionRoiPct: medianPositionRoi,
    medianOpportunityRoiPct: opp.medianRoiPct,
    candidateCount: opp.candidateCount,
    statement:
      medianPositionRoi != null && opp.medianRoiPct != null
        ? `Inferred comparison only: median total ROI of ${medianPositionRoi}% across ${positionViews.length} position(s) vs ${opp.medianRoiPct}% estimated ROI across ${opp.candidateCount} gated opportunities (different holding periods, fees and risks — not a recommendation).`
        : "Opportunity-cost comparison unavailable: requires both known personal ROI and gated opportunity context. No inference is made.",
  };

  const disclosures: string[] = [...PORTFOLIO_INTELLIGENCE_DISCLOSURES];
  if (!finalCash.complete) {
    disclosures.push("Journal cash reconstruction is incomplete because a cash deposit or withdrawal has an unknown amount; cashBalance and totalCapital stay null, never $0.");
  }
  if (!valuationComplete) {
    disclosures.push(
      open.length === 0
        ? "No open positions; allocation shares and HHI are unavailable."
        : "Allocation shares and HHI are unavailable because holdings have mixed priced/unpriced valuations, unknown cost basis or zero total value; no incompatible valuation bases are combined."
    );
  }
  if (holdingIncomplete) {
    disclosures.push(
      journalTruncated
        ? "Average holding period is unavailable because the transaction journal was truncated, so acquisition history is incomplete; a retained later purchase is never treated as the original acquisition, per-position holdingDays stays null, and no partial-history average is reported."
        : "Average holding period is unavailable because acquisition history for one or more open positions is missing or incomplete (for example, truncated journal history); per-position holdingDays stays null and no partial-history average is reported."
    );
  }
  if (input.priceHistoryTruncated === true) {
    disclosures.push(
      "Market price snapshot history was truncated to a bounded fair per-item selection; historical equity, allocation checkpoints and coverage are partial and must not be treated as complete history."
    );
  }

  return {
    window,
    generatedAt: nowSec * 1000,
    performance: {
      investedCost: investedComplete ? investedCost : null,
      marketValue: pricedPositions > 0 ? marketValue : null,
      unrealizedPnl,
      realizedPnl,
      realizedPnlComplete,
      totalReturn,
      roiPct,
      pricedPositions,
      unknownBasisPositions,
      unpricedPositions,
      averageHoldingDays,
      equityCurve,
    },
    allocation: {
      cashBalance: finalCash.cash,
      cashComplete: finalCash.complete,
      investedCapital,
      totalCapital,
      valuationBasis,
      valuationComplete,
      hhi,
      categories,
      exposureByItem,
      allocationChanges,
    },
    investmentAnalysis: {
      bestPerformers: rankedByReturn.slice(0, 5),
      worstPerformers: [...rankedByReturn].reverse().slice(0, 5),
      underperformers: rankedByReturn.filter((p) => (p.unrealizedPct ?? 0) < 0).slice(0, 10),
      longHeld: [...positionViews].filter((p) => p.holdingDays != null).sort((a, b) => (b.holdingDays ?? 0) - (a.holdingDays ?? 0) || a.itemId - b.itemId).slice(0, 5),
      opportunityCost,
    },
    riskFlags,
    disclosures,
  };
}
