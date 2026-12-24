import { z } from "zod";

/**
 * 2.18.3 Trading Signals & Backtesting — shared contracts.
 * Signals are rule-based and evidence-classified; backtests are strictly
 * separated from `paper` and `actual` records.
 */

export const SIGNAL_EVIDENCE_CLASSES = ["confirmed_observation", "statistical_indicator", "inferred_opportunity"] as const;
export type SignalEvidenceClass = (typeof SIGNAL_EVIDENCE_CLASSES)[number];

export const SIGNAL_KINDS = [
  "sharp_price_drop",
  "sharp_price_rise",
  "no_sale_streak",
  "circulation_change",
  "volatility_expansion",
  "price_outlier_vs_30d_median",
  "potential_roi_opportunity",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export interface TradingSignalView {
  id: string;
  kind: SignalKind;
  evidenceClass: SignalEvidenceClass;
  severity: "medium" | "high";
  itemId: number;
  name: string;
  category: string;
  asOfSec: number;
  window: "7d" | "30d";
  observedValue: number;
  referenceValue: number | null;
  changePct: number | null;
  evidence: string;
  /** Data sources behind this signal (never mixed into one statistic). */
  sources: string[];
}

/** Bounded-read metadata for trading-signal inputs (2.18.6/2.18.7). */
export interface TradingSignalsTruncation {
  circulation?: {
    limit: number;
    returned: number;
    truncated: boolean;
    order: string;
  };
  /** Present when more than 100 qualifying signals were produced. */
  signals?: {
    limit: number;
    produced: number;
    returned: number;
    truncated: boolean;
    order: string;
  };
}

export interface TradingSignalsResponse {
  generatedAt: number;
  asOfSec: number;
  evidenceCounts: Record<SignalEvidenceClass, number>;
  signals: TradingSignalView[];
  /** Bounded-read metadata when supplied by the service (2.18.6). */
  truncation?: TradingSignalsTruncation;
  disclosures: string[];
}

export const BACKTEST_STRATEGIES = ["dip_reversion", "momentum_breakout", "mean_reversion_sale_confirmed"] as const;
export type BacktestStrategy = (typeof BACKTEST_STRATEGIES)[number];
export const BacktestStrategySchema = z.enum(BACKTEST_STRATEGIES);

export const BACKTEST_WINDOWS = ["30d", "90d", "180d"] as const;
export type BacktestWindow = (typeof BACKTEST_WINDOWS)[number];
export const BacktestWindowSchema = z.enum(BACKTEST_WINDOWS);

export const BacktestCreateInputSchema = z
  .object({
    strategy: BacktestStrategySchema,
    window: BacktestWindowSchema.default("90d"),
    /** Optional explicit as-of unix seconds (never in the future); defaults to now. */
    asOfSec: z.number().int().positive().optional(),
    /** Initial simulated capital in integer dollars (1..100,000,000). */
    capital: z.number().int().min(1_000).max(100_000_000).default(100_000),
    /** Percent of current equity risked per entry (1..100). */
    sizingPct: z.number().int().min(1).max(100).default(25),
    /** Round-trip fee assumption in basis points (0..1000; Torn publishes none). */
    feeBps: z.number().int().min(0).max(1_000).default(500),
    /** Maximum holding period in days before forced exit (1..90). */
    maxHoldingDays: z.number().int().min(1).max(90).default(14),
    /** Entry dip threshold % for reversion strategies (1..80). */
    entryDipPct: z.number().min(1).max(80).default(15),
    /** Exit recovery % for reversion strategies (1..200). */
    exitGainPct: z.number().min(1).max(200).default(10),
    /** Momentum 7d breakout threshold % (1..200). */
    breakoutPct: z.number().min(1).max(200).default(10),
    /** Stop-loss % for momentum (1..90). */
    stopLossPct: z.number().min(1).max(90).default(10),
    /** Take-profit % for momentum (1..200). */
    takeProfitPct: z.number().min(1).max(200).default(20),
    /** Minimum real observed sale days in trailing 30d for confirmed strategy (0..30). */
    minSaleDays: z.number().int().min(0).max(30).default(3),
    /** Candidate item ids (1..10); omitted = top priced items with ≥7 distinct days. */
    itemIds: z.array(z.number().int().positive().max(10_000_000)).min(1).max(10).optional(),
  })
  .strict();

export type BacktestCreateInput = z.infer<typeof BacktestCreateInputSchema>;
/** Client/caller shape: fields with schema defaults may be omitted. */
export type BacktestCreatePayload = z.input<typeof BacktestCreateInputSchema>;

export interface BacktestTradeView {
  itemId: number;
  entryT: number;
  entryPrice: number;
  exitT: number;
  exitPrice: number;
  quantity: number;
  grossBuy: number;
  buyFee: number;
  grossSell: number;
  sellFee: number;
  pnl: number;
  holdingDays: number;
  exitReason: string;
}

export interface BacktestMetrics {
  strategy: BacktestStrategy;
  window: BacktestWindow;
  fromSec: number;
  toSec: number;
  asOfSec: number;
  initialCapital: number;
  finalEquity: number;
  realizedPnl: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  trades: number;
  wins: number;
  winRatePct: number | null;
  avgPnl: number | null;
  capitalUsed: number;
  /** Fraction of window days with at least one observed price point. */
  completenessPct: number;
  benchmark: {
    /** Equal-weight buy-and-hold across the same candidate item set. */
    strategy: "equal_weight_buy_and_hold";
    totalReturnPct: number | null;
    note: string;
  };
  equityCurve: Array<{ day: string; equity: number; drawdownPct: number }>;
  tradeLog: BacktestTradeView[];
  /** Explicit data limitations and assumption disclosures. */
  limitations: string[];
  /** Classification: NEVER personal trades or paper/actual execution. */
  evidenceClass: "backtest";
}

export interface BacktestRunView {
  id: string;
  strategy: BacktestStrategy;
  window: BacktestWindow;
  asOfSec: number;
  inputHash: string;
  resultHash: string;
  metrics: BacktestMetrics;
  limits: { observations: number; strategies: number; fromSec: number; toSec: number; disclosures: string[] };
  createdAt: number;
}

export const BACKTEST_DISCLOSURES = [
  "Simulated `backtest` only — never paper or actual trades, never personal journal entries, never an executable order or a recommendation.",
  "Entries and exits use observed Torn catalog market_price points at or before each decision timestamp (strict no look-ahead; latest observation may be up to 48h stale, so equity curves and drawdowns use a bounded stale price fill, never an executable fill price); Torn publishes no executable order book, bid/ask spread, or sales volume.",
  "Sale-day evidence for the sale-confirmed strategy is evaluated point-in-time per decision day from observations with `observedDay` on one of the 30 UTC calendar days strictly before `decisionDay` (2.18.6: `decisionDay - 30` through `decisionDay - 1`); same-day daily aggregates and future-dated observations can never influence an earlier intraday decision, and missing observations remain distinct from explicit no-sale days (salePrice = null).",
  "Fees are a user-chosen flat basis-point assumption on both sides (Torn publishes no fee schedule); a real trade may fill at a different price or not fill at all.",
  "History is forward-only from the first engine snapshot; sparse or stale coverage reduces completenessPct and can legitimately produce zero trades.",
  "The equal-weight buy-and-hold benchmark uses the same candidate item set, initial capital and observation window as a descriptive comparison, not an investable alternative.",
] as const;
