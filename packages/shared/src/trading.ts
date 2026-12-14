/**
 * Trading Foundation domain (2.14.0) + Market Intelligence (2.14.1).
 *
 * A user-entered trade ledger (buy/sell/adjustment/deposit/withdrawal), a
 * derived per-item position projection, watchlists with planning prices and
 * alert-ready price targets. Market Intelligence adds forward-only daily
 * observations of Torn's reported item market prices (global reference
 * data, never user trades). See docs/TRADING.md for the full model and the
 * financial rules this module encodes.
 *
 * Honesty contract (house rule, finance.ts): a buy is a conversion, never an
 * expense; sell proceeds are never income — only proceeds minus cost basis
 * is realized P&L; unrealized P&L is a valuation at the CURRENT catalog
 * price and is labelled estimated. Unknown money values are `null`, never 0.
 */
import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* Registries                                                                  */
/* -------------------------------------------------------------------------- */

export const TRADING_TRANSACTION_TYPES = ["buy", "sell", "adjustment", "deposit", "withdrawal"] as const;
export type TradingTransactionType = (typeof TRADING_TRANSACTION_TYPES)[number];

export const TRADING_TRANSACTION_SOURCES = ["manual", "imported", "system"] as const;
export type TradingTransactionSource = (typeof TRADING_TRANSACTION_SOURCES)[number];

/** Position quantity provenance: how the recorded quantity came to exist. */
export const TRADING_QUANTITY_SOURCES = ["manual", "imported", "mixed"] as const;
export type TradingQuantitySource = (typeof TRADING_QUANTITY_SOURCES)[number];

export const TRADING_PRICE_TARGET_DIRECTIONS = ["below", "above"] as const;
export type TradingPriceTargetDirection = (typeof TRADING_PRICE_TARGET_DIRECTIONS)[number];

export const TradingTransactionTypeSchema = z.enum(TRADING_TRANSACTION_TYPES);
export const TradingPriceTargetDirectionSchema = z.enum(TRADING_PRICE_TARGET_DIRECTIONS);

/**
 * Market Intelligence (2.14.1) history windows. `all` = every observation
 * collected so far; the rest are trailing windows ending "now". Snapshot
 * cadence is at most one observation per item per UTC day (see
 * docs/TRADING.md §7), so short windows honestly report thin coverage.
 */
export const TRADING_PRICE_HISTORY_RANGES = ["24h", "7d", "30d", "90d", "all"] as const;
export type TradingPriceHistoryRange = (typeof TRADING_PRICE_HISTORY_RANGES)[number];
export const TradingPriceHistoryRangeSchema = z.enum(TRADING_PRICE_HISTORY_RANGES);
export const DEFAULT_TRADING_PRICE_HISTORY_RANGE: TradingPriceHistoryRange = "30d";

/** AUD-14 (2.16.0): journal occurredAt may be at most this far in the
 *  future (clock-skew tolerance, unix seconds). Beyond it the entry is
 *  refused in schema, service, and web validation alike. */
export const TRADING_OCCURRED_AT_FUTURE_TOLERANCE_SEC = 300;

const moneyInput = z.number().int().nonnegative().max(1_000_000_000_000_000);
const itemIdInput = z.number().int().positive().max(2_147_483_647);
const noteInput = z.string().max(280);

/* -------------------------------------------------------------------------- */
/* Inputs (strict: unknown fields are rejected — no mass assignment)          */
/* -------------------------------------------------------------------------- */

export const TradingTransactionCreateInputSchema = z
  .object({
    type: TradingTransactionTypeSchema,
    itemId: itemIdInput.nullable().optional(),
    /** Signed for adjustments; positive for buy/sell/item deposit|withdrawal;
     *  0 (or omitted) for item-less cash deposit/withdrawal. */
    quantity: z.number().int().min(-2_147_483_647).max(2_147_483_647).optional(),
    /** Per-unit price in integer dollars. Omit when genuinely unknown —
     *  the server records unknown basis, never a guessed 0. */
    unitPrice: moneyInput.nullable().optional(),
    /** Total fee/cost in integer dollars (default 0). */
    fee: moneyInput.optional(),
    /** Cash amount for item-less deposit/withdrawal only. */
    amount: moneyInput.optional(),
    /** Unix seconds; defaults to now server-side. */
    occurredAt: z.number().int().positive().optional(),
    note: noteInput.nullable().optional(),
    /** Client idempotency key: a retry with the same externalRef returns the
     *  already-recorded transaction instead of double-processing. */
    externalRef: z.string().min(1).max(128).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const qty = v.quantity ?? 0;
    const fail = (msg: string) => ctx.addIssue({ code: "custom", message: msg });
    switch (v.type) {
      case "buy":
      case "sell":
        if (v.itemId == null) fail(`${v.type} requires itemId`);
        if (qty <= 0) fail(`${v.type} requires quantity > 0`);
        if (v.amount != null) fail(`amount is only for cash deposit/withdrawal`);
        break;
      case "adjustment":
        if (v.itemId == null) fail(`adjustment requires itemId`);
        if (qty === 0) fail(`adjustment requires a non-zero signed quantity`);
        if (v.amount != null) fail(`amount is only for cash deposit/withdrawal`);
        break;
      case "deposit":
      case "withdrawal":
        if (v.itemId != null) {
          if (qty <= 0) fail(`${v.type} of an item requires quantity > 0`);
          if (v.amount != null) fail(`amount is only for cash ${v.type}`);
        } else {
          if (qty !== 0) fail(`cash ${v.type} must not carry an item quantity`);
          if (v.unitPrice != null) fail(`cash ${v.type} must not carry unitPrice`);
          if (v.amount == null || v.amount <= 0) fail(`cash ${v.type} requires amount > 0`);
        }
        break;
    }
    if ((v.type === "deposit" || v.type === "withdrawal") && v.fee != null && v.fee !== 0 && v.itemId == null && v.amount != null && v.fee > v.amount) {
      fail(`fee must not exceed the cash amount`);
    }
    // AUD-14: refuse future-dated journal entries beyond clock tolerance.
    if (v.occurredAt != null && v.occurredAt > Math.floor(Date.now() / 1000) + TRADING_OCCURRED_AT_FUTURE_TOLERANCE_SEC) {
      fail(`occurredAt must not be in the future`);
    }
    // AUD-44: a sell fee above gross proceeds cannot complete honestly.
    if (v.type === "sell" && v.unitPrice != null && v.fee != null && qty > 0) {
      if (BigInt(v.fee) > BigInt(qty) * BigInt(v.unitPrice)) fail(`fee must not exceed the gross sale proceeds (quantity × unitPrice)`);
    }
    // AUD-44: fields replay never uses are rejected explicitly instead of
    // being silently ignored (adjustment/deposit fees; withdrawal fee and
    // unitPrice — withdrawal reduces basis proportionally).
    if (v.fee != null && v.fee !== 0 && v.itemId != null && (v.type === "adjustment" || v.type === "deposit" || v.type === "withdrawal")) {
      fail(`fee is not used for ${v.type} entries — record buy/sell fees on buy/sell transactions`);
    }
    if (v.type === "withdrawal" && v.itemId != null && v.unitPrice != null) {
      fail(`unitPrice is not used for item withdrawals — basis is reduced proportionally`);
    }
  });
export type TradingTransactionCreateInput = z.infer<typeof TradingTransactionCreateInputSchema>;

/** Full-replacement edit: the create shape with occurredAt required by the
 *  service defaulting rules being already satisfied (still strict). */
export const TradingTransactionUpdateInputSchema = TradingTransactionCreateInputSchema;
export type TradingTransactionUpdateInput = z.infer<typeof TradingTransactionUpdateInputSchema>;

export const TradingWatchlistCreateInputSchema = z
  .object({
    itemId: itemIdInput,
    note: noteInput.nullable().optional(),
    desiredBuyPrice: moneyInput.nullable().optional(),
    desiredSellPrice: moneyInput.nullable().optional(),
    minPrice: moneyInput.nullable().optional(),
    maxPrice: moneyInput.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type TradingWatchlistCreateInput = z.infer<typeof TradingWatchlistCreateInputSchema>;

export const TradingWatchlistUpdateInputSchema = z
  .object({
    note: noteInput.nullable().optional(),
    desiredBuyPrice: moneyInput.nullable().optional(),
    desiredSellPrice: moneyInput.nullable().optional(),
    minPrice: moneyInput.nullable().optional(),
    maxPrice: moneyInput.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type TradingWatchlistUpdateInput = z.infer<typeof TradingWatchlistUpdateInputSchema>;

export const TradingPriceTargetCreateInputSchema = z
  .object({
    itemId: itemIdInput,
    direction: TradingPriceTargetDirectionSchema,
    thresholdPrice: moneyInput.positive(),
    note: noteInput.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type TradingPriceTargetCreateInput = z.infer<typeof TradingPriceTargetCreateInputSchema>;

export const TradingPriceTargetUpdateInputSchema = z
  .object({
    direction: TradingPriceTargetDirectionSchema.optional(),
    thresholdPrice: moneyInput.positive().optional(),
    note: noteInput.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type TradingPriceTargetUpdateInput = z.infer<typeof TradingPriceTargetUpdateInputSchema>;

/** The only directly editable position field. Quantity/basis change only via
 *  transactions so the stored projection cannot drift from the ledger. */
export const TradingPositionUpdateInputSchema = z.object({ note: noteInput.nullable().optional() }).strict();
export type TradingPositionUpdateInput = z.infer<typeof TradingPositionUpdateInputSchema>;

/* -------------------------------------------------------------------------- */
/* Views (API DTOs; BigInt → number, dates → unix seconds)                     */
/* -------------------------------------------------------------------------- */

export type TradingAvailability = "ok" | "incomplete" | "unavailable";

export interface TradingFigure {
  /** Null when unknown — never rendered as 0 by the client contract. */
  value: number | null;
  availability: TradingAvailability;
}

export interface TradingCatalogItem {
  itemId: number;
  name: string;
  type: string;
  /** Current catalog market price; null = unpriced, never 0. */
  marketPrice: number | null;
  /** Catalog last-sync-touch (unix s). NOT a price-changed timestamp. */
  priceUpdatedAt: number | null;
}

export interface TradingPriceTargetView {
  id: string;
  itemId: number;
  direction: TradingPriceTargetDirection;
  thresholdPrice: number;
  note: string | null;
  enabled: boolean;
  /** Current catalog price for the item; null when unpriced. */
  currentPrice: number | null;
  priceUpdatedAt: number | null;
  /** Whether the current price satisfies the target right now; null when
   *  there is no price to evaluate. Evaluation only — firing alerts is a
   *  later 2.14.x step. */
  satisfiedNow: boolean | null;
  createdAt: number;
  updatedAt: number;
}

export interface TradingWatchlistItemView {
  id: string;
  itemId: number;
  name: string | null;
  type: string | null;
  marketPrice: number | null;
  priceUpdatedAt: number | null;
  note: string | null;
  desiredBuyPrice: number | null;
  desiredSellPrice: number | null;
  minPrice: number | null;
  maxPrice: number | null;
  active: boolean;
  targets: TradingPriceTargetView[];
  createdAt: number;
  updatedAt: number;
}

export interface TradingPositionView {
  itemId: number;
  name: string | null;
  type: string | null;
  quantity: number;
  /** Weighted-average acquisition cost of current holdings; null when the
   *  basis is unknown or quantity is not positive. */
  averageCost: number | null;
  /** Total basis of current holdings; null when unknown (never 0-guessed). */
  totalCostBasis: number | null;
  costBasisKnown: boolean;
  marketPrice: number | null;
  priceUpdatedAt: number | null;
  /** quantity × current catalog price; null when unpriced. */
  marketValue: number | null;
  /** Valuation difference at the current price (NOT realized profit);
   *  null unless basis and price are both known. */
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
  realizedPnl: number;
  /** False when part of the sold units had unknown basis and is excluded. */
  realizedPnlComplete: boolean;
  quantitySource: TradingQuantitySource;
  /** Market-derived figures are estimates: always "estimated" when priced. */
  provenance: "estimated";
  note: string | null;
  updatedAt: number;
}

export interface TradingTransactionView {
  id: string;
  itemId: number | null;
  itemName: string | null;
  type: TradingTransactionType;
  quantity: number;
  unitPrice: number | null;
  fee: number;
  /** Server-computed: quantity × unitPrice, or the cash amount. */
  totalValue: number | null;
  occurredAt: number;
  source: TradingTransactionSource;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TradingPerformer {
  itemId: number;
  name: string | null;
  unrealizedPnl: number;
  unrealizedPct: number | null;
}

/**
 * One watchlist item's observed price movement over the trailing 7 days
 * (2.14.1). Computed only from ≥2 daily observations; movement of Torn's
 * reported market price, never a trade the user made.
 */
export interface TradingMover {
  itemId: number;
  name: string | null;
  /** Last observed price in the window. */
  lastPrice: number;
  changeAbs: number;
  changePct: number;
  /** Observations backing the movement (≥2). */
  points: number;
}

/** One historical observation: when Torn's price was observed (unix s) and
 *  the integer-dollar price Torn reported then. Gaps are absent points,
 *  never zeros. */
export interface TradingPricePoint {
  t: number;
  price: number;
}

/**
 * Historical price series + window statistics for one item (2.14.1).
 * Statistics describe the OBSERVATIONS inside the window only: with fewer
 * than two points there is no change to report (nulls, availability says
 * so) — values are never fabricated or carried over from the catalog.
 */
export interface TradingItemPriceHistory {
  itemId: number;
  range: TradingPriceHistoryRange;
  availability: TradingAvailability;
  points: TradingPricePoint[];
  coverage: {
    /** Observations inside the window. */
    points: number;
    /** First observation in the window (unix s); null when none. */
    from: number | null;
    /** Last observation in the window (unix s); null when none. */
    to: number | null;
  };
  stats: {
    first: number | null;
    last: number | null;
    min: number | null;
    max: number | null;
    /** Mean of the window's observations, rounded to whole dollars. */
    average: number | null;
    /** last − first; null with fewer than 2 points. */
    changeAbs: number | null;
    /** (last − first) / first × 100, 2dp; null with fewer than 2 points. */
    changePct: number | null;
  };
  /** Most recent observation overall (unix s) — window-independent, so a
   *  stale series is visible even when the window itself is empty. */
  lastObservedAt: number | null;
  /** True when the series was capped (newest 1000 observations returned);
   *  statistics then describe the returned points only. Only reachable
   *  after ~2.7 years of daily collection at the current cadence. */
  truncated: boolean;
}

export interface TradingOverview {
  /** Sum of market values over priced positions; null when holdings exist
   *  but none is priced. */
  portfolioValue: TradingFigure;
  /** Sum of known cost bases of current holdings. */
  investedValue: TradingFigure;
  realizedPnl: TradingFigure;
  /** Valuation at current prices; null unless basis+price known. */
  unrealizedPnl: TradingFigure;
  positionCount: number;
  /** Positions with quantity ≠ 0. */
  heldPositionCount: number;
  activeWatchlistCount: number;
  enabledTargetCount: number;
  /** Enabled targets the current catalog price satisfies right now. */
  targetsSatisfiedNow: number;
  coverage: {
    /** Positions with quantity > 0 carrying a (freshness-gated) market value. */
    pricedPositions: number;
    /** Current long holdings (quantity > 0) — the single denominator for
     *  coverage and priced/basis availability (AUD-45: zero-quantity ghost
     *  rows and negative-quantity rows are excluded everywhere). */
    totalPositions: number;
    knownBasisPositions: number;
  };
  bestPerformers: TradingPerformer[];
  worstPerformers: TradingPerformer[];
  /** Active watchlist items with the largest absolute 7d observed price
   *  movement (2.14.1); empty until ≥2 observations exist per item. */
  watchlistMovers: TradingMover[];
  recentTransactions: TradingTransactionView[];
}

export interface TradingItemIntelligence {
  itemId: number;
  name: string | null;
  type: string | null;
  marketPrice: number | null;
  priceUpdatedAt: number | null;
  /** True once at least one historical price observation exists for the
   *  item (2.14.1 snapshots; the catalog itself still stores only the
   *  current price, overwritten in place). Sparse coverage is reported
   *  honestly by the price-history endpoint, never padded. */
  priceHistoryAvailable: boolean;
  position: TradingPositionView | null;
  watchlist: TradingWatchlistItemView | null;
  targets: TradingPriceTargetView[];
  recentTransactions: TradingTransactionView[];
}

export interface TradingPortfolioResponse {
  positions: TradingPositionView[];
  coverage: TradingOverview["coverage"];
  /**
   * AUD-43: true when the bounded per-user positions cap truncated the
   * list (server cap documented in listPortfolio). Optional for
   * older payloads; the service sets it only when truncation happened.
   */
  truncated?: boolean;
}
