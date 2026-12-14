/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { ProvenanceSchema } from "./core.js";
import { FeatureAvailabilitySchema } from "./identity.js";

/* -------------------------------------------------------------------------- */
/* 2.3.0 — Decision Intelligence                                               */
/* -------------------------------------------------------------------------- */

export const DecisionCategorySchema = z.enum(["OPPORTUNITY", "RISK", "INEFFICIENCY", "TREND", "MILESTONE", "ANOMALY"]);
export const DecisionConfidenceSchema = z.enum(["high", "medium", "low"]);
export const DecisionDomainSchema = z.enum(["energy", "drugs", "travel", "money", "goals"]);
export type DecisionDomain = z.infer<typeof DecisionDomainSchema>;

export const DecisionSignalSchema = z.object({
  id: z.string(),
  domain: DecisionDomainSchema,
  category: DecisionCategorySchema,
  title: z.string(),
  summary: z.string(),
  evidence: z.array(z.string()),
  impact: z.string(),
  confidence: DecisionConfidenceSchema,
  provenance: ProvenanceSchema,
  urgency: z.number(),
  horizon: z.enum(["now", "7d", "30d", "90d"]),
  metricBefore: z.number().nullable(),
  metricAfter: z.number().nullable(),
  metricUnit: z.string(),
  reason: z.string(),
  limitations: z.array(z.string()),
  actionUrl: z.string(),
  generatedAt: z.number(),
  /** Lifecycle (reconciled against the profile's persisted signal state). */
  isNew: z.boolean(),
  firstSeenAt: z.number().nullable(),
});
export type DecisionSignalDto = z.infer<typeof DecisionSignalSchema>;

export const DecisionSignalsResponseSchema = z.object({
  generatedAt: z.number(),
  signals: z.array(DecisionSignalSchema),
  overviewSignals: z.array(z.string()),
  recentlyResolved: z.array(z.object({ id: z.string(), domain: DecisionDomainSchema, resolvedAt: z.number() })),
  suppressedInsufficientData: z.number(),
  domainsSuppressed: z.array(DecisionDomainSchema),
  coverage: z.record(
    DecisionDomainSchema,
    z.object({ coveredDays: z.number(), events: z.number(), trackingSince: z.number().nullable() })
  ),
  prefs: z.object({
    enabled: z.boolean(),
    domains: z.record(DecisionDomainSchema, z.boolean()),
    includeLowConfidence: z.boolean(),
    maxOverviewSignals: z.number(),
  }),
});
export type DecisionSignalsResponse = z.infer<typeof DecisionSignalsResponseSchema>;

export const DecisionPrefsUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    domains: z.object({ energy: z.boolean().optional(), drugs: z.boolean().optional(), travel: z.boolean().optional(), money: z.boolean().optional(), goals: z.boolean().optional() }).optional(),
    includeLowConfidence: z.boolean().optional(),
    maxOverviewSignals: z.number().int().min(1).max(5).optional(),
  })
  .strict();
export type DecisionPrefsUpdate = z.infer<typeof DecisionPrefsUpdateSchema>;

export const CasinoGameSummarySchema = z.object({
  game: z.string(),
  label: z.string(),
  plays: z.number(),
  wagered: z.number().nullable(),
  cashWon: z.number().nullable(),
  net: z.number().nullable(),
  lastPlayedAt: z.number().nullable(),
});

export const CasinoSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  activities: z.number(),
  totalWagered: z.object({ value: z.number().nullable(), provenance: z.string() }),
  cashReturned: z.object({ value: z.number().nullable(), provenance: z.string() }),
  netCash: z.object({ value: z.number().nullable(), provenance: z.string() }),
  outcomeCounts: z.record(z.string(), z.number()),
  games: z.array(CasinoGameSummarySchema),
  activeDays: z.number(),
  bestResult: z.object({ label: z.string(), net: z.number(), occurredAt: z.number() }).nullable(),
  worstResult: z.object({ label: z.string(), net: z.number(), occurredAt: z.number() }).nullable(),
  /** Bookie withdrawals: balance movements excluded from game economics. */
  withdrawn: z.number().nullable(),
  /** Stakes placed without settlement semantics yet — activity, never a loss. */
  pendingActivities: z.number(),
  coverage: z.object({ activities: z.number(), trackingSince: z.number().nullable() }),
  availability: z.object({ history: FeatureAvailabilitySchema }).optional(),
});
export type CasinoSummaryResponse = z.infer<typeof CasinoSummaryResponseSchema>;

export const RewardsItemRewardSchema = z.object({
  itemId: z.number(),
  label: z.string().nullable(),
  qty: z.number(),
  unitPriceEstimate: z.number().nullable(),
  valueEstimate: z.number().nullable(),
});

/** Aggregated non-cash reward component across activity domains (2.7.0):
 *  casino wheel item/property wins, special-reward families. Value is the
 *  current-catalog estimate summed only over PRICED components; unpriced
 *  quantity stays visible and is never zeroed. */
export const RewardsOtherComponentSchema = z.object({
  kind: z.string(),
  label: z.string(),
  itemId: z.number().nullable(),
  quantity: z.number(),
  valueEstimate: z.number().nullable(),
  valuation: z.enum(["estimated", "unpriced"]),
});

export const RewardsSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  openings: z.number(),
  containerTypes: z.number(),
  cashReceived: z.number().nullable(),
  /** Opened-item value at CURRENT catalog prices — an estimate, never exact. */
  inputValueEstimate: z.object({ value: z.number().nullable(), provenance: z.string() }),
  /** Reward item value at CURRENT catalog prices — an estimate, never exact. */
  itemValueEstimate: z.object({ value: z.number().nullable(), provenance: z.string() }),
  /** cash (exact) + item rewards (est) − input value (est); null when nothing is defensibly valued. */
  estimatedNet: z.object({ value: z.number().nullable(), provenance: z.string() }),
  /** complete = everything valued; partial = valued + unpriced mixed;
   *  unpriced = rewards exist but nothing is defensibly valued. */
  valuationCoverage: z.enum(["complete", "partial", "unpriced"]),
  /** Reward components that no longer parse (payload drift) — excluded from
   *  all sums, never priced, never zeroed. */
  malformedComponents: z.number(),
  topItemRewards: z.array(RewardsItemRewardSchema),
  /** Reward/input quantities with no catalog price — kept visible, never $0. */
  unpricedItemQty: z.number(),
  types: z.array(z.object({
    activityType: z.string(),
    label: z.string(),
    openings: z.number(),
    cashReward: z.number().nullable(),
    lastOpenedAt: z.number().nullable(),
  })),
  /** Non-cash reward components from OTHER activity domains (casino wheel
   *  wins, special rewards) in range (2.7.0) — visible even where they carry
   *  no catalog price; never mixed into exact cash. */
  otherRewards: z.object({
    components: z.array(RewardsOtherComponentSchema),
    unpricedQty: z.number(),
    malformed: z.number(),
    events: z.number(),
  }).default({ components: [], unpricedQty: 0, malformed: 0, events: 0 }),
  coverage: z.object({ openings: z.number(), trackingSince: z.number().nullable() }),
  availability: z.object({ history: FeatureAvailabilitySchema }).optional(),
});
export type RewardsSummaryResponse = z.infer<typeof RewardsSummaryResponseSchema>;

export const HuntingSessionTypeSchema = z.object({
  type: z.string(),
  hunts: z.number(),
  cashEarned: z.number().nullable(),
  cashSpent: z.number().nullable(),
  net: z.number().nullable(),
});

export const HuntingSkillSchema = z.object({
  current: z.number().nullable(),
  firstSeen: z.number().nullable(),
  totalGain: z.number().nullable(),
  levelUps: z.number(),
});

export const HuntingRecentHuntSchema = z.object({
  occurredAt: z.number(),
  subtype: z.string().nullable(),
  cashSpent: z.number().nullable(),
  cashEarned: z.number().nullable(),
  net: z.number().nullable(),
  skillLevel: z.number().nullable(),
  skillGain: z.number().nullable(),
});

export const HuntingSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  hunts: z.number(),
  levelUps: z.number(),
  cashEarned: z.number().nullable(),
  cashSpent: z.number().nullable(),
  netCash: z.object({ value: z.number().nullable(), provenance: z.string() }),
  valuePerHunt: z.number().nullable(),
  activeDays: z.number(),
  bestHunt: z.object({ net: z.number(), occurredAt: z.number() }).nullable(),
  sessionTypes: z.array(HuntingSessionTypeSchema),
  skill: HuntingSkillSchema,
  recent: z.array(HuntingRecentHuntSchema),
  coverage: z.object({ hunts: z.number(), trackingSince: z.number().nullable() }),
  availability: z.object({ history: FeatureAvailabilitySchema }).optional(),
});
export type HuntingSummaryResponse = z.infer<typeof HuntingSummaryResponseSchema>;

export const ActivityBreakdownRowSchema = z.object({
  activityType: z.string(),
  subtype: z.string().nullable(),
  count: z.number(),
  cashSpent: z.number().nullable(),
  cashReceived: z.number().nullable(),
  net: z.number().nullable(),
  points: z.number().nullable(),
  tokens: z.number().nullable(),
});

export const ActivityDomainSummarySchema = z.object({
  domain: z.string(),
  label: z.string(),
  activities: z.number(),
  cashSpent: z.number().nullable(),
  cashReceived: z.number().nullable(),
  exactNetCash: z.number().nullable(),
  estimatedItemValue: z.number().nullable(),
  /** Activities whose only reward has no defensible valuation — kept visible, never zeroed. */
  unpricedActivities: z.number().nullable(),
  progressionPoints: z.number().nullable(),
  progressionTokens: z.number().nullable(),
  /** true when this domain's cash also flows through the MoneyEvent ledger. */
  ledgerLinked: z.boolean(),
  lastActivityAt: z.number().nullable(),
  breakdown: z.array(ActivityBreakdownRowSchema),
});

export const ActivityReconciliationRowSchema = z.object({
  domain: z.string(),
  activityCash: z.number().nullable(),
  ledgerCash: z.number().nullable(),
  difference: z.number().nullable(),
  semanticOnly: z.boolean(),
  note: z.string().nullable(),
});

export const ActivitySummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  activities: z.number(),
  exactNetCash: z.number().nullable(),
  estimatedItemValue: z.object({ value: z.number().nullable(), provenance: z.string() }),
  unpricedActivities: z.number(),
  domains: z.array(ActivityDomainSummarySchema),
  reconciliation: z.array(ActivityReconciliationRowSchema),
  coverage: z.object({ activities: z.number(), trackingSince: z.number().nullable() }),
  availability: z.object({ history: FeatureAvailabilitySchema }).optional(),
});
export type ActivitySummaryResponse = z.infer<typeof ActivitySummaryResponseSchema>;

