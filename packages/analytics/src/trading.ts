/**
 * Trading Foundation calculations (2.14.0) — pure functions, no I/O.
 *
 * The transaction ledger is the source of truth; a position is its replay.
 * Rules (docs/TRADING.md §3), all integer dollars:
 * - buy: basis += qty×price + fee (acquisition cost); price unknown ⇒ basis
 *   becomes unknown.
 * - sell: realized += netProceeds − costOfSoldUnits; proceeds alone are
 *   never income. Unknown-basis or oversold units contribute nothing and
 *   flag `realizedPnlComplete = false`.
 * - weighted average: costOfSold = round(basis × soldQty / qtyBefore);
 *   selling everything drains the basis exactly.
 * - adjustment/deposit(item)/withdrawal(item) move quantity and basis as
 *   documented per branch; none of them ever realize P&L.
 * - unknown basis stays unknown until quantity returns to exactly 0, where
 *   a fresh, known (zero) basis starts.
 */
import type {
  TradingAvailability,
  TradingPriceHistoryRange,
  TradingPricePoint,
  TradingPriceTargetDirection,
  TradingTransactionType,
} from "@tornscope/shared";

export interface TradingTxLite {
  id: string;
  type: TradingTransactionType;
  quantity: number;
  unitPrice: number | null;
  fee: number;
  occurredAt: number;
  createdAt: number;
}

export interface TradingReplay {
  quantity: number;
  /** Meaningful only when costBasisKnown is true. */
  totalCostBasis: number;
  costBasisKnown: boolean;
  realizedPnl: number;
  realizedPnlComplete: boolean;
}

/** Deterministic replay order: occurredAt, then createdAt, then id. */
export function sortTradingTransactions<T extends Pick<TradingTxLite, "id" | "occurredAt" | "createdAt">>(txs: readonly T[]): T[] {
  return [...txs].sort((a, b) => a.occurredAt - b.occurredAt || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function replayItemTransactions(txs: readonly TradingTxLite[]): TradingReplay {
  let qty = 0;
  let basis = 0;
  let basisKnown = true;
  let realized = 0;
  let realizedComplete = true;

  const resetIfZero = () => {
    if (qty === 0) {
      basis = 0;
      basisKnown = true;
    }
  };

  for (const tx of sortTradingTransactions(txs)) {
    const q = tx.quantity;
    const u = tx.unitPrice;
    switch (tx.type) {
      case "buy": {
        if (basisKnown && u != null) basis += q * u + tx.fee;
        else basisKnown = false;
        qty += q;
        break;
      }
      case "sell": {
        const qtyBefore = qty;
        const knownQty = basisKnown && qtyBefore > 0 ? Math.min(q, qtyBefore) : 0;
        if (knownQty > 0) {
          const costSold = knownQty === qtyBefore ? basis : Math.round((basis * knownQty) / qtyBefore);
          basis -= costSold;
          if (u != null) {
            const netProceeds = q * u - tx.fee;
            realized += Math.round((netProceeds * knownQty) / q) - costSold;
          } else {
            realizedComplete = false;
          }
        } else {
          realizedComplete = false;
        }
        if (knownQty < q) realizedComplete = false;
        qty -= q;
        resetIfZero();
        break;
      }
      case "adjustment": {
        if (u != null) {
          if (basisKnown) basis += q * u;
        } else if (q > 0) {
          basisKnown = false;
        } else if (basisKnown && qty > 0) {
          //shrink proportionally; going below zero makes basis unknowable
          if (qty + q >= 0) basis = Math.round((basis * (qty + q)) / qty);
          else basisKnown = false;
        }
        qty += q;
        resetIfZero();
        break;
      }
      case "deposit": {
        // Item deposit (gift/transfer-in). Cash deposits never reach replay.
        if (u != null) {
          if (basisKnown) basis += q * u;
        } else {
          basisKnown = false;
        }
        qty += q;
        break;
      }
      case "withdrawal": {
        // Item withdrawal (gift/transfer-out): proportional basis reduction,
        // never realized P&L.
        if (basisKnown && qty > 0) {
          const removed = Math.min(q, qty);
          basis -= removed === qty ? basis : Math.round((basis * removed) / qty);
          if (q > qty) basisKnown = false;
        } else if (q > 0) {
          basisKnown = false;
        }
        qty -= q;
        resetIfZero();
        break;
      }
    }
  }

  return { quantity: qty, totalCostBasis: basis, costBasisKnown: basisKnown, realizedPnl: realized, realizedPnlComplete: realizedComplete };
}

export interface TradingMarketView {
  averageCost: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
}

/**
 * Valuation of a replayed position at the CURRENT catalog price. Every
 * figure is null unless its inputs genuinely exist: unpriced (null or
 * non-positive catalog price) ⇒ no market value; unknown basis ⇒ no
 * average cost and no unrealized P&L. Unrealized is a valuation, never
 * merged into realized profit.
 */
export function buildTradingMarketView(replay: TradingReplay, marketPrice: number | null): TradingMarketView {
  const priced = marketPrice != null && marketPrice > 0;
  const marketValue = priced ? replay.quantity * marketPrice : null;
  const averageCost = replay.costBasisKnown && replay.quantity > 0 ? replay.totalCostBasis / replay.quantity : null;
  const unrealizedPnl =
    priced && replay.costBasisKnown && marketValue != null ? marketValue - replay.totalCostBasis : null;
  const unrealizedPct =
    unrealizedPnl != null && replay.totalCostBasis > 0 ? unrealizedPnl / replay.totalCostBasis : null;
  return { averageCost, marketValue, unrealizedPnl, unrealizedPct };
}

/** Whether the current price satisfies a target; null when unpriced. */
export function evaluatePriceTarget(
  direction: TradingPriceTargetDirection,
  thresholdPrice: number,
  currentPrice: number | null
): boolean | null {
  if (currentPrice == null || currentPrice <= 0) return null;
  return direction === "below" ? currentPrice <= thresholdPrice : currentPrice >= thresholdPrice;
}

/* -------------------------------------------------------------------------- */
/* Market Intelligence (2.14.1): historical observation statistics            */
/* Pure functions over observed points. Nothing here invents data: windows   */
/* and changes are computed only from points that were actually recorded.    */
/* -------------------------------------------------------------------------- */

/** Trailing window length per range (seconds); `all` has no lower bound. */
export const PRICE_HISTORY_WINDOW_SECONDS: Record<TradingPriceHistoryRange, number | null> = {
  "24h": 86_400,
  "7d": 7 * 86_400,
  "30d": 30 * 86_400,
  "90d": 90 * 86_400,
  all: null,
};

/** Inclusive window start (unix s) for a range ending at `nowSec`; null = unbounded. */
export function priceHistoryWindowStart(range: TradingPriceHistoryRange, nowSec: number): number | null {
  const windowSeconds = PRICE_HISTORY_WINDOW_SECONDS[range];
  return windowSeconds == null ? null : nowSec - windowSeconds;
}

export interface TradingPriceHistorySummary {
  availability: TradingAvailability;
  /** The cleaned observations statistics were computed over (ascending,
   *  positive prices only, duplicate timestamps resolved) — the exact
   *  series callers should return/plot, so chart and stats can never
   *  disagree about what counts as a point. */
  points: TradingPricePoint[];
  coverage: { points: number; from: number | null; to: number | null };
  stats: {
    first: number | null;
    last: number | null;
    min: number | null;
    max: number | null;
    average: number | null;
    changeAbs: number | null;
    changePct: number | null;
  };
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Summarize recorded observations (any input order). Non-positive or
 * non-finite prices are not observations and are dropped, never plotted as
 * zero. Duplicate timestamps keep the last value. With <2 points there is
 * no change to report: changeAbs/changePct stay null and availability
 * says "incomplete" (1 point) or "unavailable" (0 points).
 */
export function summarizePriceHistory(points: readonly TradingPricePoint[]): TradingPriceHistorySummary {
  const byTime = new Map<number, number>();
  for (const p of points) {
    if (!Number.isFinite(p.t) || !Number.isFinite(p.price) || p.price <= 0) continue;
    byTime.set(p.t, p.price);
  }
  const sorted = [...byTime.entries()].sort((a, b) => a[0] - b[0]);
  const cleaned: TradingPricePoint[] = sorted.map(([t, price]) => ({ t, price }));
  const prices = sorted.map(([, price]) => price);
  const n = prices.length;
  if (n === 0) {
    return {
      availability: "unavailable",
      points: [],
      coverage: { points: 0, from: null, to: null },
      stats: { first: null, last: null, min: null, max: null, average: null, changeAbs: null, changePct: null },
    };
  }
  const first = prices[0]!;
  const last = prices[n - 1]!;
  const average = Math.round(prices.reduce((sum, p) => sum + p, 0) / n);
  const hasChange = n >= 2;
  return {
    availability: hasChange ? "ok" : "incomplete",
    points: cleaned,
    coverage: { points: n, from: sorted[0]![0], to: sorted[n - 1]![0] },
    stats: {
      first,
      last,
      min: Math.min(...prices),
      max: Math.max(...prices),
      average,
      changeAbs: hasChange ? last - first : null,
      changePct: hasChange && first > 0 ? round2(((last - first) / first) * 100) : null,
    },
  };
}
