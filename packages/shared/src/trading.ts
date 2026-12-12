/**
 * Trading Foundation domain (2.14.0).
 *
 * A user-entered trade ledger (buy/sell/adjustment/deposit/withdrawal), a
 * derived per-item position projection, watchlists with planning prices and
 * alert-ready price targets. See docs/TRADING.md for the full model and the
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
    pricedPositions: number;
    totalPositions: number;
    knownBasisPositions: number;
  };
  bestPerformers: TradingPerformer[];
  worstPerformers: TradingPerformer[];
  recentTransactions: TradingTransactionView[];
}

export interface TradingItemIntelligence {
  itemId: number;
  name: string | null;
  type: string | null;
  marketPrice: number | null;
  priceUpdatedAt: number | null;
  /** 2.14.0 honesty: the catalog stores one current price, overwritten in
   *  place. Historical prices do not exist yet (planned 2.14.1). */
  priceHistoryAvailable: false;
  position: TradingPositionView | null;
  watchlist: TradingWatchlistItemView | null;
  targets: TradingPriceTargetView[];
  recentTransactions: TradingTransactionView[];
}

export interface TradingPortfolioResponse {
  positions: TradingPositionView[];
  coverage: TradingOverview["coverage"];
}
