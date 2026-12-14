/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { KpiValueSchema } from "./dashboard.js";
import { FeatureAvailabilitySchema } from "./identity.js";

/* -------------------------------------------------------------------------- */
/* Crimes & Combat                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Generic non-cash reward component (2.7.0) — one line of an activity's
 * "Other rewards": item gains, ammo, property wins, object rewards.
 * Shapes are parsed ONLY from proven raw payload semantics; value is an
 * ESTIMATE from the current item catalog and is null ("unpriced") whenever
 * the catalog cannot price the component — never zero, never mixed into
 * exact cash.
 */
export const RewardComponentSchema = z.object({
  /** item | ammo | property | other */
  kind: z.string(),
  /** Display name: catalog item name when known, human label otherwise. */
  label: z.string(),
  /** Torn item id when the component is (or resolves to) a catalog item. */
  itemId: z.number().nullable(),
  quantity: z.number(),
  /** Current-catalog estimate; null = unpriced (never 0). */
  unitValueEstimate: z.number().nullable(),
  valueEstimate: z.number().nullable(),
  valuation: z.enum(["estimated", "unpriced"]),
});
export type RewardComponent = z.infer<typeof RewardComponentSchema>;

export const CrimeEventDtoSchema = z.object({
  id: z.string(),
  occurredAt: z.number(),
  crimeName: z.string().nullable(),
  crimeCategory: z.string().nullable(),
  success: z.boolean(),
  nerveUsed: z.number().nullable(),
  moneyDelta: z.number().nullable(),
  itemsValue: z.number().nullable(),
  jailSeconds: z.number().nullable(),
  /** Non-cash reward components parsed from the raw crime log (2.7.0). */
  otherRewards: z.array(RewardComponentSchema).default([]),
});
export type CrimeEventDto = z.infer<typeof CrimeEventDtoSchema>;

/* -------------------------------------------------------------------------- */
/* Crime skill progression (2.6.0) — timeline bookkeeping productized          */
/* -------------------------------------------------------------------------- */

export const CrimeSkillStatSchema = z.object({
  crime: z.string(),
  level: z.number().nullable(),
  opening: z.number().nullable(),
  delta: z.number().nullable(),
  levelUps: z.number(),
  levelDowns: z.number(),
  lastChangeAt: z.number().nullable(),
  /** Exact current level from the latest personalstats snapshot (2.8.0) —
   *  covers crimes whose skill never produced a level-change log in the
   *  archive; null when the snapshot carries no value for this crime. */
  snapshotLevel: z.number().nullable().default(null),
});
export type CrimeSkillStat = z.infer<typeof CrimeSkillStatSchema>;

export const CrimesSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  /** Per-crime skill progression from the stored skill bookkeeping logs
   *  (2.6.0). Empty when the profile has no skill-change logs. */
  skillProgression: z.array(CrimeSkillStatSchema),
  availability: z.object({ history: FeatureAvailabilitySchema }).optional(),
  attempts: z.number(),
  successful: z.number(),
  failed: z.number(),
  successRate: z.number().nullable(),
  moneyGained: z.number(),
  moneyLost: z.number(),
  netCrimeCash: z.number(),
  estimatedItemsValue: z.number().nullable(),
  totalEstimatedValue: z.number().nullable(),
  nerveUsed: z.number().nullable(),
  valuePerNerve: z.number().nullable(),
  jailedCount: z.number(),
  totalJailSeconds: z.number(),
  crimesPerDay: z.number(),
  byCrime: z.array(
    z.object({
      crime: z.string(),
      attempts: z.number(),
      successes: z.number(),
      successRate: z.number().nullable(),
      cashGained: z.number(),
      cashLost: z.number(),
      estimatedItemsValue: z.number().nullable(),
      netValue: z.number().nullable(),
      nerveUsed: z.number().nullable(),
      valuePerNerve: z.number().nullable(),
    })
  ),
  dailySeries: z.array(z.object({ t: z.number(), attempts: z.number(), successes: z.number(), value: z.number() })),
  coverage: z.object({
    trackingSince: z.number().nullable(),
    earliestStored: z.number().nullable(),
    latestStored: z.number().nullable(),
  }),
});
export type CrimesSummaryResponse = z.infer<typeof CrimesSummaryResponseSchema>;

export const CrimesTimelineResponseSchema = z.object({
  nextCursor: z.string().nullable(),
  range: z.object({ from: z.number(), to: z.number() }),
  items: z.array(CrimeEventDtoSchema),
});
export type CrimesTimelineResponse = z.infer<typeof CrimesTimelineResponseSchema>;

export const CombatEventDtoSchema = z.object({
  id: z.string(),
  occurredAt: z.number(),
  direction: z.enum(["outgoing", "incoming"]),
  opponentName: z.string().nullable(),
  result: z.string(),
  respectDelta: z.number().nullable(),
});
export type CombatEventDto = z.infer<typeof CombatEventDtoSchema>;

export const OpponentRowSchema = z.object({
  opponentId: z.number().nullable(),
  opponent: z.string(),
  attacks: z.number(),
  wins: z.number(),
  losses: z.number(),
  winRate: z.number().nullable(),
  lastEncounter: z.number(),
});

export const CombatSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  availability: z.object({ history: FeatureAvailabilitySchema }).optional(),
  attacksMade: z.number(),
  attacksReceived: z.number(),
  wins: z.number(),
  losses: z.number(),
  winRate: z.number().nullable(),
  /** Outgoing attacks I won (attacker results: Attacked/Mugged/Hospitalized/...). */
  outgoingWins: z.number(),
  /** Outgoing attacks I lost (result "Lost"). */
  outgoingLosses: z.number(),
  /** Incoming attacks I successfully defended (result "Defended"). */
  incomingDefended: z.number(),
  /** Incoming attacks where the attacker won (I lost the encounter). */
  incomingLost: z.number(),
  mugsMade: z.number(),
  mugsReceived: z.number(),
  moneyMugged: KpiValueSchema,
  moneyLostToMugs: KpiValueSchema,
  hospitalizationsCaused: z.number(),
  hospitalizationsReceived: z.number(),
  respectGained: z.number().nullable(),
  respectLost: z.number().nullable(),
  byOpponent: z.array(OpponentRowSchema),
  dailySeries: z.array(
    z.object({
      t: z.number(),
      made: z.number(),
      received: z.number(),
      wins: z.number(),
      losses: z.number(),
      outgoingWins: z.number(),
      outgoingLosses: z.number(),
      incomingDefended: z.number(),
      incomingLost: z.number(),
    })
  ),
  coverage: z.object({
    trackingSince: z.number().nullable(),
    earliestStored: z.number().nullable(),
    latestStored: z.number().nullable(),
  }),
});
export type CombatSummaryResponse = z.infer<typeof CombatSummaryResponseSchema>;

export const CombatTimelineResponseSchema = z.object({
  nextCursor: z.string().nullable(),
  range: z.object({ from: z.number(), to: z.number() }),
  items: z.array(CombatEventDtoSchema),
});
export type CombatTimelineResponse = z.infer<typeof CombatTimelineResponseSchema>;

