/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { FeatureAvailabilitySchema } from "./identity.js";
import { AccountEffectSchema } from "./progression.js";

/* -------------------------------------------------------------------------- */
/* Merits & Stocks (v0.2 feature completion)                                   */
/* -------------------------------------------------------------------------- */

export const MeritRowDtoSchema = z.object({
  id: z.number(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  /** Exact rank; null = untouched (never in upgrades). */
  level: z.number().nullable(),
  /** TornScope-maintained cap; null = not maintained (never claims maxed). */
  maxLevel: z.number().nullable(),
  remaining: z.number().nullable(),
  owned: z.boolean(),
  state: z.enum(["maxed", "partial", "owned", "untouched"]),
  /** Exact level exceeds the maintained cap — catalog needs an update. */
  catalogMismatch: z.boolean(),
});

export const MeritSummaryDtoSchema = z.object({
  used: z.number(),
  available: z.number().nullable(),
  medals: z.number().nullable(),
  honors: z.number().nullable(),
  ownedCount: z.number(),
  maxedCount: z.number(),
  partialCount: z.number(),
  untouchedCount: z.number(),
  /** Invested merits whose cap TornScope does not maintain. */
  capUnknownCount: z.number(),
  byCategory: z.array(z.object({ category: z.string(), points: z.number() })),
});

/** Actuele merit-effect (2.8.2) — één regel van het "Current effects"-blok.
 *  Alléén effecten waarvan de per-rank-formule betrouwbaar is (officiële
 *  description + anker-guard); niet-ondersteunde merits blijven alleen in de
 *  bestaande ledger. total = perLevel × level (exact). */
export const MeritEffectSchema = z.object({
  id: z.number(),
  label: z.string(),
  unit: z.enum(["percent", "flat", "special"]),
  perLevel: z.number(),
  level: z.number(),
  total: z.number(),
  direction: z.enum(["increase", "reduce"]),
  group: z.string(),
  appliesTo: z.string(),
});
export type MeritEffect = z.infer<typeof MeritEffectSchema>;

export const MeritsResponseSchema = z.object({
  summary: MeritSummaryDtoSchema,
  merits: z.array(MeritRowDtoSchema),
  availability: FeatureAvailabilitySchema,
  /** When the official catalog could not be fetched, names come back null. */
  catalogDegraded: z.boolean(),
  /** Actuele effecten van geïnvesteerde ranks (2.8.2) — alleen bewezen
   *  formules; leeg bij catalog-degradatie of onherkenbare descriptions. */
  effects: z.array(MeritEffectSchema).default([]),
  /** Gecombineerde actieve bonussen over merits + voltooide education (2.8.4). */
  accountEffects: z.array(AccountEffectSchema).default([]),
  /** Officiële education-effectteksten die niet numeriek leesbaar zijn. */
  unknownEducationEffects: z.array(z.string()).default([]),
});

export type MeritRowDto = z.infer<typeof MeritRowDtoSchema>;
export type MeritSummaryDto = z.infer<typeof MeritSummaryDtoSchema>;
export type MeritsResponse = z.infer<typeof MeritsResponseSchema>;

export const StockRewardDtoSchema = z.object({
  kind: z.enum(["fixed_cash", "item", "points", "bar_refill", "non_monetary", "unvalued"]),
  description: z.string(),
  cash: z.number().nullable(),
  quantity: z.number().nullable(),
  itemName: z.string().nullable(),
  points: z.number().nullable(),
  /** Estimated (or exact-cash) value of ONE payout; null = not valuated. */
  valuePerPayout: z.number().nullable(),
  valueIsExact: z.boolean(),
});

export const PayoutTimingDtoSchema = z.object({
  kind: z.enum(["ready", "derived", "unavailable"]),
  daysRemaining: z.number().nullable(),
  basis: z.string(),
});

export const StockRowDtoSchema = z.object({
  id: z.number(),
  name: z.string(),
  acronym: z.string(),
  owned: z.boolean(),
  shares: z.number().nullable(),
  positionValue: z.number().nullable(),
  benefitDescription: z.string().nullable(),
  benefitRequirement: z.number().nullable(),
  benefitFrequencyDays: z.number().nullable(),
  benefitPassive: z.boolean().nullable(),
  reward: StockRewardDtoSchema.nullable(),
  benefitReached: z.boolean(),
  timing: PayoutTimingDtoSchema.nullable(),
  missingShares: z.number().nullable(),
  estimatedCostToBenefit: z.number().nullable(),
  estimatedAnnualValue: z.number().nullable(),
  estimatedYieldPct: z.number().nullable(),
  estimatedPaybackDays: z.number().nullable(),
  yieldCapitalBasis: z.number().nullable(),
  priceCapturedAt: z.number().nullable(),
});

export const StockSummaryDtoSchema = z.object({
  /** Owned positions only; null without prices. Estimated at current price. */
  portfolioValue: z.number().nullable(),
  stocksOwned: z.number(),
  activeBenefits: z.number(),
  /** Sum of valued rewards' annualized value; unvalued rewards excluded and
   *  disclosed via unvaluedBenefitCount. */
  estimatedAnnualBenefit: z.number().nullable(),
  unvaluedBenefitCount: z.number(),
});

export const StocksResponseSchema = z.object({
  summary: StockSummaryDtoSchema,
  rows: z.array(StockRowDtoSchema),
  availability: FeatureAvailabilitySchema,
  priceCapturedAt: z.number().nullable(),
  /** Items whose catalog lookup failed (they render as unvalued rewards). */
  unvaluedItemNames: z.array(z.string()),
});

export type StockRowDto = z.infer<typeof StockRowDtoSchema>;
export type StocksResponse = z.infer<typeof StocksResponseSchema>;
export type StockSummaryDto = z.infer<typeof StockSummaryDtoSchema>;

