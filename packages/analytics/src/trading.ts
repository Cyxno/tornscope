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
 * - AUD-01 (2.16.0): a priced negative adjustment can never drive a KNOWN
 *   basis below zero — when the priced removal exceeds the basis (or the
 *   holding itself) the basis becomes unknown, mirroring the unpriced guard.
 * - AUD-15 (2.16.0): replay money is accumulated in BigInt internally.
 *   A basis or realized P&L outside Number.MAX_SAFE_INTEGER is reported
 *   as unknown/incomplete (placeholder 0) — never a silently rounded
 *   "known" dollar figure.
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

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/** Exact integer conversion; null for non-integer replay inputs (the API
 *  schema only admits integers, so this is a defensive replay guard). */
const intToBigInt = (n: number): bigint | null => (Number.isInteger(n) ? BigInt(n) : null);

/** Round(numer/denom) with denom > 0, half away from −∞ (Math.round parity),
 *  computed exactly in BigInt so basis×qty can never lose precision. */
function divRoundHalfUp(numer: bigint, denom: bigint): bigint {
  const q = numer / denom;
  const r = numer % denom;
  if (r === 0n) return q;
  const twiceAbsR = (r < 0n ? -r : r) * 2n;
  if (twiceAbsR > denom) return q + (numer < 0n ? -1n : 1n);
  if (twiceAbsR === denom) return numer < 0n ? q : q + 1n;
  return q;
}

export function replayItemTransactions(txs: readonly TradingTxLite[]): TradingReplay {
  let qty = 0;
  let basis = 0n;
  let basisKnown = true;
  let realized = 0n;
  let realizedComplete = true;

  const resetIfZero = () => {
    if (qty === 0) {
      basis = 0n;
      basisKnown = true;
    }
  };

  for (const tx of sortTradingTransactions(txs)) {
    const q = tx.quantity;
    const u = tx.unitPrice;
    const fee = intToBigInt(tx.fee);
    const price = u != null ? intToBigInt(u) : null;
    switch (tx.type) {
      case "buy": {
        if (basisKnown && price != null && fee != null) basis += intToBigInt(q)! * price + fee;
        else basisKnown = false;
        qty += q;
        resetIfZero();
        break;
      }
      case "sell": {
        const qtyBefore = qty;
        const knownQty = basisKnown && qtyBefore > 0 ? Math.min(q, qtyBefore) : 0;
        if (knownQty > 0) {
          const costSold = knownQty === qtyBefore ? basis : divRoundHalfUp(basis * BigInt(knownQty), BigInt(qtyBefore));
          basis -= costSold;
          if (price != null && fee != null) {
            const gross = intToBigInt(q)! * price;
            // AUD-44: a fee above gross proceeds is implausible data; the
            // arithmetic still runs, but completeness is withdrawn (the
            // schema now rejects fee > gross for new journal rows).
            if (fee > gross) realizedComplete = false;
            const netProceeds = gross - fee;
            realized += divRoundHalfUp(netProceeds * BigInt(knownQty), intToBigInt(q)!) - costSold;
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
          if (basisKnown && price != null) {
            if (q < 0 && qty + q < 0) {
              // Removing more than is held: priced removal cannot be
              // trusted against the basis (mirrors the unpriced guard).
              basisKnown = false;
            } else {
              const next = basis + intToBigInt(q)! * price;
              // AUD-01: never a negative KNOWN basis.
              if (next < 0n) basisKnown = false;
              else basis = next;
            }
          } else if (price == null) {
            basisKnown = false;
          }
        } else if (q > 0) {
          basisKnown = false;
        } else if (basisKnown && qty > 0) {
          //shrink proportionally; going below zero makes basis unknowable
          if (qty + q >= 0) basis = divRoundHalfUp(basis * BigInt(qty + q), BigInt(qty));
          else basisKnown = false;
        }
        qty += q;
        resetIfZero();
        break;
      }
      case "deposit": {
        // Item deposit (gift/transfer-in). Cash deposits never reach replay.
        if (price != null) {
          if (basisKnown) {
            const next = basis + intToBigInt(q)! * price;
            if (next < 0n) basisKnown = false;
            else basis = next;
          }
        } else {
          basisKnown = false;
        }
        qty += q;
        resetIfZero();
        break;
      }
      case "withdrawal": {
        // Item withdrawal (gift/transfer-out): proportional basis reduction,
        // never realized P&L.
        if (basisKnown && qty > 0) {
          const removed = Math.min(q, qty);
          basis -= removed === qty ? basis : divRoundHalfUp(basis * BigInt(removed), BigInt(qty));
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

  // AUD-15: outside the safe-integer range a JS number cannot represent
  // the exact dollars — withdraw known/completeness instead of rounding.
  const basisSafe = basis >= -MAX_SAFE_BIGINT && basis <= MAX_SAFE_BIGINT;
  const realizedSafe = realized >= -MAX_SAFE_BIGINT && realized <= MAX_SAFE_BIGINT;
  if (!basisSafe || basis < 0n) basisKnown = false;
  if (!realizedSafe) realizedComplete = false;
  return {
    quantity: qty,
    totalCostBasis: basisSafe && basis >= 0n ? Number(basis) : 0,
    costBasisKnown: basisKnown,
    realizedPnl: realizedSafe ? Number(realized) : 0,
    realizedPnlComplete: realizedComplete,
  };
}

export interface TradingMarketView {
  averageCost: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
}

/** AUD-47/C-12: observations more than this far in the future are
 *  impossible data and are discarded (same tolerance the deal finder uses). */
export const TRADING_FUTURE_TOLERANCE_SEC = 300;

/** AUD-16 (C-07): a catalog price whose last real observation is older
 *  than this is stale and must not drive a valuation (mirrors the deal
 *  finder's 48h freshness gate). The catalog row's updatedAt is NOT a
 *  price age — it bumps on every sync touch. */
export const TRADING_PRICE_FRESHNESS_MAX_AGE_SEC = 48 * 3600;

export interface TradingPriceFreshness {
  nowSec?: number;
  /** Latest real price observation (unix s). Semantics (AUD-16, 2.17.0):
   *  - freshness argument omitted entirely (undefined) = legacy caller
   *    with no observation info — freshness cannot be judged, ungated.
   *  - freshness object SUPPLIED with priceObservedAtSec === null (or
   *    omitted inside the object) = the caller LOOKED and this item has
   *    zero observations — explicitly NOT fresh (strict zero-snapshot
   *    gating). Catalog-based callers must always supply the object. */
  priceObservedAtSec?: number | null;
}

function isPriceFresh(freshness: TradingPriceFreshness | undefined): boolean {
  // Legacy path: no freshness information was supplied at all.
  if (freshness === undefined) return true;
  const observedAt = freshness.priceObservedAtSec;
  // AUD-16 (2.17.0): an explicit freshness object with no observation
  // (null/omitted priceObservedAtSec) means zero snapshots were found —
  // the catalog price is unobserved and must never drive a valuation.
  if (observedAt == null) return false;
  const nowSec = freshness.nowSec ?? Math.floor(Date.now() / 1000);
  if (observedAt > nowSec + TRADING_FUTURE_TOLERANCE_SEC) return false;
  return nowSec - observedAt <= TRADING_PRICE_FRESHNESS_MAX_AGE_SEC;
}

/**
 * Valuation of a replayed position at the CURRENT catalog price. Every
 * figure is null unless its inputs genuinely exist: unpriced (null or
 * non-positive catalog price) ⇒ no market value; unknown basis ⇒ no
 * average cost and no unrealized P&L. Unrealized is a valuation, never
 * merged into realized profit.
 *
 * AUD-45 (C-06): valuations exist only for LONG holdings (quantity > 0).
 * Zero-quantity "ghost" rows and negative-quantity (oversold) rows get
 * null market figures — no negative market values, no ghost coverage.
 * AUD-16: when a real last-observation time is supplied and it is stale
 * (>48h, or impossibly future-dated), the price does not value anything.
 * AUD-16 (2.17.0): a SUPPLIED freshness object with an explicit null
 * observation (zero snapshots) is likewise not fresh; only a wholly
 * omitted freshness argument (legacy callers) stays ungated.
 * AUD-15: products beyond the safe-integer range become null, never a
 * rounded dollar figure.
 */
export function buildTradingMarketView(
  replay: TradingReplay,
  marketPrice: number | null,
  freshness?: TradingPriceFreshness
): TradingMarketView {
  const priced = marketPrice != null && Number.isFinite(marketPrice) && marketPrice > 0;
  const long = replay.quantity > 0;
  const basisBigInt = Number.isInteger(replay.totalCostBasis) ? BigInt(replay.totalCostBasis) : null;
  const basisUsable = replay.costBasisKnown && basisBigInt != null && basisBigInt >= -MAX_SAFE_BIGINT && basisBigInt <= MAX_SAFE_BIGINT && basisBigInt >= 0n;
  let marketValue: number | null = null;
  let unrealizedPnl: number | null = null;
  if (priced && long && isPriceFresh(freshness)) {
    const priceBigInt = Number.isInteger(marketPrice) ? BigInt(marketPrice) : null;
    const qtyBigInt = Number.isInteger(replay.quantity) ? BigInt(replay.quantity) : null;
    if (priceBigInt != null && qtyBigInt != null) {
      const mv = qtyBigInt * priceBigInt;
      if (mv >= -MAX_SAFE_BIGINT && mv <= MAX_SAFE_BIGINT) {
        marketValue = Number(mv);
        if (basisUsable) {
          const up = mv - basisBigInt!;
          unrealizedPnl = up >= -MAX_SAFE_BIGINT && up <= MAX_SAFE_BIGINT ? Number(up) : null;
        }
      }
    }
  }
  const averageCost = basisUsable && long ? replay.totalCostBasis / replay.quantity : null;
  const unrealizedPct =
    unrealizedPnl != null && basisUsable && replay.totalCostBasis > 0 ? unrealizedPnl / replay.totalCostBasis : null;
  return { averageCost, marketValue, unrealizedPnl, unrealizedPct };
}

/** Whether the current price satisfies a target; null when unpriced — or
 *  when a supplied real observation time proves the price stale (AUD-16). */
export function evaluatePriceTarget(
  direction: TradingPriceTargetDirection,
  thresholdPrice: number,
  currentPrice: number | null,
  freshness?: TradingPriceFreshness
): boolean | null {
  if (currentPrice == null || currentPrice <= 0 || !isPriceFresh(freshness)) return null;
  return direction === "below" ? currentPrice <= thresholdPrice : currentPrice >= thresholdPrice;
}

/* -------------------------------------------------------------------------- */
/* Overview aggregates (AUD-45/C-06): one definition of the denominators.     */
/* -------------------------------------------------------------------------- */

export interface TradingCoverageCounts {
  pricedPositions: number;
  totalPositions: number;
  knownBasisPositions: number;
}

/**
 * Coverage over CURRENT LONG holdings only (quantity > 0): zero-quantity
 * ghost rows and negative-quantity rows are excluded from every count, so
 * priced/known fractions and portfolio denominators all describe the same
 * set. `marketValue` must already be the freshness-gated view value.
 */
export function tradingCoverageOf(
  positions: readonly { quantity: number; marketValue: number | null; costBasisKnown: boolean }[]
): TradingCoverageCounts {
  const heldLong = positions.filter((p) => p.quantity > 0);
  return {
    pricedPositions: heldLong.filter((p) => p.marketValue != null).length,
    totalPositions: heldLong.length,
    knownBasisPositions: heldLong.filter((p) => p.costBasisKnown).length,
  };
}

/**
 * Split a descending-by-unrealizedPnl list into disjoint best (top 3) and
 * worst (bottom 3) performers. With fewer than 6 entries the lists never
 * share an item — a position cannot be both "best" and "worst".
 */
export function splitBestWorstPerformers<T>(descending: readonly T[]): { best: T[]; worst: T[] } {
  const best = descending.slice(0, 3);
  const worstCount = Math.min(3, Math.max(0, descending.length - best.length));
  const worst = worstCount > 0 ? [...descending.slice(descending.length - worstCount)].reverse() : [];
  return { best, worst };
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
/** AUD-47 (C-13): sanity band around the median for read-side cleaning.
 *  With ≥5 points, observations below median/10 or above median×10 are
 *  glitch data (a $1 or ×1000 Torn glitch day) and are dropped from the
 *  cleaned series, so average/CV/movers are never driven by one bad day.
 *  Genuine moves inside the band are untouched. */
export const TRADING_OUTLIER_MEDIAN_FACTOR = 10;
export const TRADING_OUTLIER_MIN_POINTS = 5;

export function summarizePriceHistory(
  points: readonly TradingPricePoint[],
  opts?: { nowSec?: number }
): TradingPriceHistorySummary {
  const futureLimit = opts?.nowSec != null ? opts.nowSec + TRADING_FUTURE_TOLERANCE_SEC : null;
  const byTime = new Map<number, number>();
  for (const p of points) {
    if (!Number.isFinite(p.t) || !Number.isFinite(p.price) || p.price <= 0) continue;
    // AUD-47/C-12: future-dated observations are impossible data — the
    // history surfaces must not disagree about them.
    if (futureLimit != null && p.t > futureLimit) continue;
    byTime.set(p.t, p.price);
  }
  let sorted = [...byTime.entries()].sort((a, b) => a[0] - b[0]);
  if (sorted.length >= TRADING_OUTLIER_MIN_POINTS) {
    const prices = sorted.map(([, price]) => price).sort((a, b) => a - b);
    const mid = Math.floor(prices.length / 2);
    const medianPrice = prices.length % 2 === 1 ? prices[mid]! : (prices[mid - 1]! + prices[mid]!) / 2;
    if (medianPrice > 0) {
      const low = medianPrice / TRADING_OUTLIER_MEDIAN_FACTOR;
      const high = medianPrice * TRADING_OUTLIER_MEDIAN_FACTOR;
      const inBand = (price: number): boolean => price >= low && price <= high;
      // Review F4: drop only ISOLATED glitches (both neighbors in-band).
      // A genuine regime shift (consecutive out-of-band points, incl. the
      // newest point) is data, not noise — the previous band-everything
      // filter erased real >10× regime changes from every statistic.
      const kept = sorted.filter(([, price], i, arr) => {
        if (inBand(price)) return true;
        const prev = arr[i - 1];
        const prevPrev = arr[i - 2];
        const next = arr[i + 1];
        // Interior isolated glitch: both neighbors in-band → drop.
        if (prev && next && inBand(prev[1]) && inBand(next[1])) return false;
        // Trailing isolated glitch: two preceding in-band points confirm —
        // drop; a regime shift (out-of-band predecessor) is kept.
        if (!next && prev && prevPrev && inBand(prev[1]) && inBand(prevPrev[1])) return false;
        return true;
      });
      if (kept.length > 0) sorted = kept;
    }
  }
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
