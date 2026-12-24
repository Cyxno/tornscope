/**
 * Deal Finder domain (2.14.2) — profit calculator + DTO contracts.
 *
 * ONE implementation of the money math, used identically by the web
 * calculator and the API (saved-deal expectations, scanner margins) so the
 * frontend can never disagree with the server.
 *
 * Fee presets are DOCUMENTED ASSUMPTIONS, not Torn facts: Torn publishes no
 * fee schedule in its API (OpenAPI v6.24.1 has no fee fields) and changed
 * the item-market fee by announcement in 2025 (1%→5% ramp). Every preset
 * therefore carries its source + date + uncertainty here and in the UI, and
 * every calculation accepts a user fee override. No trade-window tax is
 * modelled: no official source for one was found (2026-12-12 research).
 *
 * Honesty contract (house rule): unknown money is null, never 0; a
 * theoretical margin is an assumption, never a promise of sale proceeds.
 */
import { z } from "zod";
import type { OpportunityIntelligence } from "./trading-intelligence.js";

/* -------------------------------------------------------------------------- */
/* Sale channels + fee presets (assumptions, source-dated)                     */
/* -------------------------------------------------------------------------- */

export const DEAL_CHANNELS = ["item_market", "item_market_anonymous", "bazaar", "direct_trade"] as const;
export type DealChannel = (typeof DEAL_CHANNELS)[number];

export interface DealFeePreset {
  channel: DealChannel;
  label: string;
  /** Default sale fee in basis points (10000 = 100%). */
  defaultFeeBps: number;
  /** Always-on honest provenance for this preset's figures. */
  assumptionNote: string;
}

export const DEAL_FEE_PRESETS: Record<DealChannel, DealFeePreset> = {
  item_market: {
    channel: "item_market",
    label: "Item Market",
    defaultFeeBps: 500,
    assumptionNote: "5% sale-fee assumption (Torn announcement ramp completed 2025-06-22; fees are not published in the Torn API and can change without notice).",
  },
  item_market_anonymous: {
    channel: "item_market_anonymous",
    label: "Item Market (anonymous listing)",
    defaultFeeBps: 1500,
    assumptionNote: "15% total = 5% standard + 10% anonymous surcharge. The combined total is corroborated inference from the two documented components; a 5★ special can waive the anonymous part.",
  },
  bazaar: {
    channel: "bazaar",
    label: "Own Bazaar",
    defaultFeeBps: 0,
    assumptionNote: "0% per-sale fee assumption (secondary sources; bazaar access itself costs 250 points once, and off-market sales may need price concessions — model those as your own costs).",
  },
  direct_trade: {
    channel: "direct_trade",
    label: "Direct trade",
    defaultFeeBps: 0,
    assumptionNote: "0% fee assumption (secondary sources; no official trade-tax schedule was found, so none is modelled).",
  },
};

export function dealFeePreset(channel: DealChannel): DealFeePreset {
  return DEAL_FEE_PRESETS[channel];
}

/* -------------------------------------------------------------------------- */
/* Profit calculator (pure, integer dollars)                                   */
/* -------------------------------------------------------------------------- */

export interface DealCalculationInput {
  /** Per-unit buy price, integer dollars ≥ 0. */
  buyPrice: number;
  /** Per-unit intended sale price, integer dollars ≥ 0. */
  sellPrice: number;
  /** Units, integer > 0. */
  quantity: number;
  /** Sale fee in basis points, 0..10000 (preset default unless overridden). */
  feeBps: number;
  /** Other one-off costs in whole dollars ≥ 0 (e.g. bazaar concessions). */
  otherCosts?: number;
}

export interface DealCalculation {
  grossBuy: number;
  grossSell: number;
  /** floor(grossSell × feeBps / 10000) — Torn's rounding is undocumented;
   *  floor is this calculator's stated convention. */
  feeAmount: number;
  totalCosts: number;
  /** grossSell − grossBuy − fee − otherCosts. Theoretical, never realised. */
  net: number;
  /** net / grossBuy × 100 (2dp); null when grossBuy is 0 (undefined rate). */
  netPct: number | null;
  /** Lowest integer sell price per unit with net ≥ 0. Per-unit bound only:
   *  feeding it back with a large quantity can exceed the gross safe range
   *  (the returned value itself stays a safe integer). */
  breakEvenSellPrice: number;
  /** Highest integer buy price per unit with net ≥ 0 (may be ≤ 0 when
   *  other costs alone exceed proceeds). */
  breakEvenBuyPrice: number;
}

const isInt = (v: number): boolean => Number.isInteger(v) && Number.isSafeInteger(v);

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const BREAK_EVEN_MAX_STEPS = 1_000_000;

/**
 * Validate + calculate. All money arithmetic runs in BigInt so products
 * beyond float53 stay exact (float fee multiplication drifts by dollars at
 * ~1e16-scale grosses, and float ±1 correction loops can fail to terminate
 * once float spacing exceeds the step size). Throws RangeError on invalid
 * input (non-integer, negative, quantity ≤ 0, feeBps out of range, or any
 * amount/break-even outside the safe-integer range) — callers validate
 * UX-side first; the server re-validates via Zod schemas below.
 */
export function calculateDeal(input: DealCalculationInput): DealCalculation {
  const { buyPrice, sellPrice, quantity, feeBps } = input;
  const otherCosts = input.otherCosts ?? 0;
  if (!isInt(buyPrice) || buyPrice < 0) throw new RangeError("buyPrice must be a non-negative integer");
  if (!isInt(sellPrice) || sellPrice < 0) throw new RangeError("sellPrice must be a non-negative integer");
  if (!isInt(quantity) || quantity <= 0) throw new RangeError("quantity must be a positive integer");
  if (!isInt(feeBps) || feeBps < 0 || feeBps > 10_000) throw new RangeError("feeBps must be an integer in 0..10000");
  if (!isInt(otherCosts) || otherCosts < 0) throw new RangeError("otherCosts must be a non-negative integer");

  const qty = BigInt(quantity);
  const fee = BigInt(feeBps);
  const other = BigInt(otherCosts);
  const grossBuyBig = BigInt(buyPrice) * qty;
  const grossSellBig = BigInt(sellPrice) * qty;
  if (grossBuyBig > MAX_SAFE_BIG || grossSellBig > MAX_SAFE_BIG) throw new RangeError("amounts exceed safe integer range");

  const feeOfBig = (gross: bigint): bigint => (gross * fee) / 10_000n; // BigInt division floors for non-negative values
  const feeBig = feeOfBig(grossSellBig);
  const netBig = grossSellBig - grossBuyBig - feeBig - other;
  if (feeBig + other > MAX_SAFE_BIG || netBig > MAX_SAFE_BIG || netBig < -MAX_SAFE_BIG) {
    throw new RangeError("amounts exceed safe integer range");
  }
  const grossBuy = Number(grossBuyBig);
  const grossSell = Number(grossSellBig);
  const feeAmount = Number(feeBig);
  const totalCosts = feeAmount + otherCosts;
  const net = Number(netBig);
  const netPct = grossBuy > 0 ? Math.round((net / grossBuy) * 10_000) / 100 : null;

  const netAtBig = (buy: bigint, sell: bigint): bigint => sell * qty - buy * qty - feeOfBig(sell * qty) - other;
  const toSafeNumber = (v: bigint): number => {
    if (v > MAX_SAFE_BIG || v < -MAX_SAFE_BIG) throw new RangeError("break-even exceeds safe integer range");
    return Number(v);
  };

  // Break-even sell: exact-rational closed-form estimate, then ±1 BigInt
  // corrections (bounded: the estimate is within a few dollars of the true
  // threshold; the step cap is a hard safety net, never expected to hit).
  let breakEvenSellBig: bigint;
  if (feeBps >= 10_000) {
    // 100% fee: no sell price breaks even — surface the buy price (the
    // negative net shows why).
    breakEvenSellBig = BigInt(buyPrice);
  } else {
    const keepBps = BigInt(10_000 - feeBps);
    const numerator = (grossBuyBig + other) * 10_000n;
    const denominator = qty * keepBps;
    let est = (numerator + denominator - 1n) / denominator; // ceil for non-negative values
    let steps = 0;
    while (netAtBig(BigInt(buyPrice), est) < 0n) {
      est += 1n;
      if (++steps > BREAK_EVEN_MAX_STEPS) throw new RangeError("break-even sell price exceeds computable range");
    }
    while (est > 0n && netAtBig(BigInt(buyPrice), est - 1n) >= 0n) {
      est -= 1n;
      if (++steps > BREAK_EVEN_MAX_STEPS) throw new RangeError("break-even sell price exceeds computable range");
    }
    breakEvenSellBig = est;
  }

  // Break-even buy: floor division corrected for negative numerators
  // (BigInt division truncates toward zero), then ±1 corrections.
  const buyNumerator = grossSellBig - feeBig - other;
  let breakEvenBuyBig = buyNumerator / qty;
  if (buyNumerator % qty !== 0n && buyNumerator < 0n) breakEvenBuyBig -= 1n;
  {
    let steps = 0;
    while (netAtBig(breakEvenBuyBig + 1n, BigInt(sellPrice)) >= 0n) {
      breakEvenBuyBig += 1n;
      if (++steps > BREAK_EVEN_MAX_STEPS) throw new RangeError("break-even buy price exceeds computable range");
    }
    while (netAtBig(breakEvenBuyBig, BigInt(sellPrice)) < 0n) {
      breakEvenBuyBig -= 1n;
      if (++steps > BREAK_EVEN_MAX_STEPS) throw new RangeError("break-even buy price exceeds computable range");
    }
  }

  return {
    grossBuy,
    grossSell,
    feeAmount,
    totalCosts,
    net,
    netPct,
    breakEvenSellPrice: toSafeNumber(breakEvenSellBig),
    breakEvenBuyPrice: toSafeNumber(breakEvenBuyBig),
  };
}

/* -------------------------------------------------------------------------- */
/* Inputs (strict Zod: unknown fields rejected — no mass assignment)           */
/* -------------------------------------------------------------------------- */

const moneyInput = z.number().int().nonnegative().max(1_000_000_000_000_000);
const itemIdInput = z.number().int().positive().max(2_147_483_647);
const noteInput = z.string().max(280);

export const DealChannelSchema = z.enum(DEAL_CHANNELS);

export const DEAL_STATUSES = ["watching", "interested", "purchased", "sold", "rejected"] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];
export const DealStatusSchema = z.enum(DEAL_STATUSES);

export const SavedDealCreateInputSchema = z
  .object({
    itemId: itemIdInput,
    buyPrice: moneyInput,
    sellPrice: moneyInput,
    quantity: z.number().int().positive().max(2_147_483_647),
    channel: DealChannelSchema.optional(),
    /** Basis points 0..10000; defaults from the channel preset when omitted. */
    feeBps: z.number().int().min(0).max(10_000).optional(),
    otherCosts: moneyInput.optional(),
    note: noteInput.nullable().optional(),
    status: DealStatusSchema.optional(),
  })
  .strict();
export type SavedDealCreateInput = z.infer<typeof SavedDealCreateInputSchema>;

export const SavedDealUpdateInputSchema = z
  .object({
    buyPrice: moneyInput.optional(),
    sellPrice: moneyInput.optional(),
    quantity: z.number().int().positive().max(2_147_483_647).optional(),
    channel: DealChannelSchema.optional(),
    feeBps: z.number().int().min(0).max(10_000).optional(),
    otherCosts: moneyInput.optional(),
    note: noteInput.nullable().optional(),
    status: DealStatusSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "at least one field is required" });
export type SavedDealUpdateInput = z.infer<typeof SavedDealUpdateInputSchema>;

/* -------------------------------------------------------------------------- */
/* Views (API DTOs; BigInt → number, dates → unix seconds)                     */
/* -------------------------------------------------------------------------- */

export type DealDataConfidence = "complete" | "partial" | "unavailable";
export type DealLiquidityTier = "unknown" | "limited" | "moderate" | "strong";
export type DealGateReason =
  | "insufficient_observations"
  | "stale_observation"
  | "no_current_price"
  | "no_reference_price";

export interface DealScoreFactor {
  key: "deviation" | "margin" | "confidence" | "freshness" | "liquidity" | "volatility";
  label: string;
  points: number;
  max: number;
}

/**
 * One scanner/analysis evaluation. `opportunityScore` is null whenever a
 * hard gate fails — a score is never manufactured from thin data. The
 * three axes are reported as separate fields: Score (attractiveness of
 * the theoretical candidate — confidence/liquidity/freshness appear only
 * as its itemised factors), Data Confidence (is the evidence sufficient?),
 * Liquidity Confidence (observation-evidence tier — never proven sales
 * volume).
 */
export interface DealEvaluationView {
  itemId: number;
  name: string | null;
  type: string | null;
  /** Current catalog price (integer dollars); null ≡ unpriced (never 0). */
  currentPrice: number | null;
  /** 30-day median of observations — the reference price. */
  referencePrice: number | null;
  /** (current − reference) / reference × 100, 2dp; null without both. */
  deviationPct: number | null;
  /** Theoretical per-unit net at sell = reference, Item Market preset fee,
   *  quantity 1 — an assumption-labelled what-if, not a sale forecast. */
  theoreticalNetPerUnit: number | null;
  theoreticalNetPct: number | null;
  capitalRequiredPerUnit: number | null;
  gatesPassed: boolean;
  gateReasons: DealGateReason[];
  opportunityScore: number | null;
  /** 2.16.0 AUD-46 (additive): coverage cap applied to opportunityScore
   *  (39 thin / 59 partial / 100 uncapped). The Deal Finder service always
   *  sends it; optional only so older companion payloads/literals stay valid.
   *  Clients render it verbatim — never recompute it from scoreFactors. */
  scoreCap?: number;
  scoreFactors: DealScoreFactor[];
  dataConfidence: DealDataConfidence;
  confidenceReasons: string[];
  liquidityTier: DealLiquidityTier;
  signals: string[];
  points30d: number;
  lastObservedAt: number | null;
  median30d: number | null;
  average30d: number | null;
  min30d: number | null;
  max30d: number | null;
  volatilityCv30d: number | null;
  onWatchlist: boolean;
  inPortfolio: boolean;
  targetMatches: boolean;
  /** 2.18.0 Trading Intelligence (additive): explainable v2 economics, score,
   *  data quality, liquidity evidence and provenance. Older payloads omit it. */
  intelligence?: OpportunityIntelligence;
}

export interface TradingOpportunitiesResponse {
  items: DealEvaluationView[];
  /** Opaque keyset cursor for the next page (null = exhausted). */
  nextCursor: string | null;
}

/** 2.15.2 Market Overview mover row (7d change over observed snapshots). */
export interface MarketMoverView {
  itemId: number;
  name: string | null;
  currentPrice: number | null;
  change7dPct: number;
  points7d: number;
}

/** 2.15.2 Market Overview strongest-signal row (subset of the evaluation view). */
export interface MarketTopSignalView {
  itemId: number;
  name: string | null;
  currentPrice: number | null;
  referencePrice: number | null;
  deviationPct: number | null;
  opportunityScore: number;
  /** 2.16.0 AUD-46 (additive): coverage cap applied to opportunityScore. */
  scoreCap: number;
  dataConfidence: DealDataConfidence;
  liquidityTier: DealLiquidityTier;
}

/**
 * 2.15.2 Market Overview: global coverage/health + catalog-wide movers +
 * the viewer's top gated opportunities. All figures derive from stored
 * snapshots/catalog only — no listings, volumes or invented values.
 */
export interface MarketOverviewResponse {
  generatedAt: number;
  coverage: {
    catalogTotal: number;
    catalogPriced: number;
    itemsWithSnapshots: number;
    distinctSnapshotDays: number;
    /** Items with ≥7 distinct UTC snapshot days within the trailing 30d window. */
    itemsWith7DistinctDays: number;
    /** Items with ≥14 distinct UTC snapshot days within the trailing 30d window. */
    itemsWith14DistinctDays: number;
    firstObservedDay: string | null;
    lastObservedDay: string | null;
  };
  topMovers7d: MarketMoverView[];
  /** 2.16.0 AUD-17 (additive): true when more than moverCandidateLimit items
   *  qualified as mover candidates in the exact 30d window and only the
   *  lowest-itemId subset was considered — the mover list may then miss
   *  larger movers beyond the cap. False = the scan covered every candidate. */
  moversTruncated: boolean;
  /** 2.16.0 AUD-17 (additive): mover-candidate cap applied server-side. */
  moverCandidateLimit: number;
  topSignals: MarketTopSignalView[];
}

export interface DealItemAnalysis extends DealEvaluationView {
  /** 7-day window statistics over observations (nulls when empty). */
  window7d: {
    points: number;
    first: number | null;
    last: number | null;
    min: number | null;
    max: number | null;
    average: number | null;
    changeAbs: number | null;
    changePct: number | null;
  };
  position: {
    quantity: number;
    averageCost: number | null;
    totalCostBasis: number | null;
    costBasisKnown: boolean;
  } | null;
  targets: Array<{
    id: string;
    direction: "below" | "above";
    thresholdPrice: number;
    enabled: boolean;
    satisfiedNow: boolean | null;
  }>;
}

export interface SavedDealView {
  id: string;
  itemId: number;
  name: string | null;
  buyPrice: number;
  sellPrice: number;
  quantity: number;
  channel: DealChannel;
  feeBps: number;
  otherCosts: number;
  /** Computed at save/last price edit with the shared calculator — a
   *  stored plan figure, never a realised result. */
  expectedNet: number;
  expectedNetPct: number | null;
  note: string | null;
  status: DealStatus;
  createdAt: number;
  updatedAt: number;
}
