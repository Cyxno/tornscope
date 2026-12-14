/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { CompareWindowRefSchema, NumericComparisonSchema } from "./dashboard.js";

/* -------------------------------------------------------------------------- */
/* Progression & Energy Intelligence (roadmap item)                            */
/* -------------------------------------------------------------------------- */

export const ProgressionStatKeySchema = z.enum(["strength", "defense", "speed", "dexterity"]);
export type ProgressionStatKey = z.infer<typeof ProgressionStatKeySchema>;

/** How strongly stored evidence supports an inferred classification. */
export const InferenceStrengthSchema = z.enum(["likely", "possible"]);
export type InferenceStrength = z.infer<typeof InferenceStrengthSchema>;

export const TrainingSessionSchema = z.object({
  startedAt: z.number(),
  endedAt: z.number(),
  /** Bounded energy inference for the burst; null when bars are uncovered.
   *  Cap-aware (Xanax energy above the cap is excluded) and net of nothing —
   *  regeneration during the burst is not separable, so UI must show "~". */
  energySpent: z.number().nullable(),
  energyKnown: z.boolean(),
  /** Observed battlestat gain bracketing the session; null when shared. */
  gains: z.record(ProgressionStatKeySchema, z.number()).nullable(),
  /** Bracket delta net of exact job/company stat gains — the gym share. */
  gymGain: z.number().nullable(),
  totalGain: z.number().nullable(),
  /** Exact job/company stat points inside the bracket (non-gym). */
  nonGymJobGain: z.number(),
  /** Stat trains received inside the bracket (count only). */
  friendTrains: z.number(),
  gainPerEnergy: z.number().nullable(),
  primaryStat: z.string().nullable(),
  inference: InferenceStrengthSchema,
  evidence: z.array(z.string()),
  bracketShared: z.boolean(),
});
export type TrainingSessionDto = z.infer<typeof TrainingSessionSchema>;

export const HappyJumpSchema = z.object({
  preparedFrom: z.number(),
  trainedFrom: z.number(),
  trainedTo: z.number(),
  xanaxCount: z.number(),
  ecstasyCount: z.number(),
  /** null = no refill evidence either way (never a fabricated false). */
  refillUsed: z.boolean().nullable(),
  energySpent: z.number().nullable(),
  totalGain: z.number().nullable(),
  primaryStat: z.string().nullable(),
  gainPerEnergy: z.number().nullable(),
  peakHappyObserved: z.number().nullable(),
  confidence: InferenceStrengthSchema,
  signals: z.array(z.string()),
  evidence: z.array(z.string()),
  missing: z.array(z.string()),
});
export type HappyJumpDto = z.infer<typeof HappyJumpSchema>;

export const StatMilestoneSchema = z.object({
  kind: z.string(),
  label: z.string(),
  threshold: z.number(),
  crossedBetween: z.tuple([z.number(), z.number()]),
});
export type StatMilestoneDto = z.infer<typeof StatMilestoneSchema>;

/**
 * Progression & Energy Intelligence. Every figure carries its semantic class
 * via provenance/inference fields: exact (Torn verbatim), derived
 * (deterministic from exact), estimated (documented convention — Xanax
 * energy), inferred (pattern classification: sessions/jumps). Energy history
 * exists only from BarsSnapshot collection start; battlestat history comes
 * from hourly personalstat snapshots (battle_stats).
 */
/* -------------------------------------------------------------------------- */
/* Training Intelligence 2.0 (progression extension)                           */
/* -------------------------------------------------------------------------- */


/* -------------------------------------------------------------------------- */
/* Account progression counters (2.6.0) — PersonalStatSnapshot history         */
/* -------------------------------------------------------------------------- */

export const AccountCounterSchema = z.object({
  key: z.string(),
  label: z.string(),
  group: z.string(),
  opening: z.number().nullable(),
  closing: z.number().nullable(),
  delta: z.number().nullable(),
  ratePerDay: z.number().nullable(),
  trackingSince: z.number().nullable(),
  points: z.number(),
  resetDetected: z.boolean(),
  decreases: z.number(),
  preResetClosing: z.number().nullable(),
  current: z.number().nullable(),
});
export type AccountCounter = z.infer<typeof AccountCounterSchema>;

/* -------------------------------------------------------------------------- */
/* Education progress (2.8.2)                                                  */
export const EducationRewardSchema = z.object({
  /** Working-stat rewards, exact catalog numbers per completed course. */
  manualLabor: z.number().default(0),
  intelligence: z.number().default(0),
  endurance: z.number().default(0),
  /** Free-text course effects (official catalog strings, never aggregated). */
  effects: z.array(z.string()),
  /** Honor awarded by the course, when the catalog names one. */
  honors: z.array(z.string()),
});
export type EducationReward = z.infer<typeof EducationRewardSchema>;

export const EducationCourseDtoSchema = z.object({
  id: z.number(),
  name: z.string(),
  categoryName: z.string(),
  state: z.enum(["completed", "in_progress", "remaining"]),
  /** Catalog duration in days (exact, from duration seconds). */
  durationDays: z.number().nullable(),
  /** Course cost ($, catalog prerequisite cost). */
  cost: z.number().nullable(),
  reward: EducationRewardSchema,
});
export type EducationCourseDto = z.infer<typeof EducationCourseDtoSchema>;

/* Account effects (2.8.4) — gecombineerde actieve account-bonussen over de
 * twee bewezen bronnen (meritranks + voltooide education courses). Eén rij
 * per effectfamilie; beide bronnen nooit numeriek opgeteld (verschillende
 * mechanics). provenance: "exact" = meritformule, "catalog" = waarde
 * letterlijk overgenomen uit officiële coursetekst. */
export const AccountEffectSchema = z.object({
  key: z.string(),
  label: z.string(),
  group: z.string(),
  sources: z.array(z.enum(["merits", "education"])),
  provenance: z.enum(["exact", "catalog"]),
  merit: z
    .object({
      unit: z.enum(["percent", "flat", "special"]),
      perLevel: z.number(),
      level: z.number(),
      total: z.number(),
      direction: z.enum(["increase", "reduce"]),
      appliesTo: z.string(),
    })
    .nullable(),
  education: z
    .object({
      unit: z.enum(["percent", "flat"]),
      total: z.number(),
      direction: z.enum(["increase", "reduce"]),
      courses: z.number(),
    })
    .nullable(),
});
export type AccountEffect = z.infer<typeof AccountEffectSchema>;

export const EducationProgressSchema = z.object({
  currentCourse: z.object({
    id: z.number(),
    name: z.string(),
    categoryName: z.string(),
    completesAt: z.number(),
    remainingSeconds: z.number(),
  }).nullable(),
  completed: z.number(),
  inProgress: z.number(),
  remaining: z.number(),
  total: z.number(),
  categories: z.array(z.object({
    name: z.string(),
    completed: z.number(),
    total: z.number(),
    /** Degree complete: every course in the category is completed. */
    complete: z.boolean(),
  })),
  /** Working-stat totals + effect/honor lists, EARNED (completed courses)
   *  strictly separated from FUTURE (remaining + in-progress) rewards. */
  earned: EducationRewardSchema,
  future: EducationRewardSchema,
  courses: z.array(EducationCourseDtoSchema),
  /** Gecombineerde actieve account-bonussen (2.8.4) — merits + VOLTOOIDE
   *  courses; toekomstige course-rewards tellen nooit als actief. */
  accountEffects: z.array(AccountEffectSchema).default([]),
  /** Officiële effectteksten van voltooide courses die niet numeriek
   *  leesbaar zijn — verbatim, unknown blijft unknown. */
  unknownEducationEffects: z.array(z.string()).default([]),
  coverage: z.object({
    source: z.literal("live_user_state+official_catalog"),
    /** Epoch seconds the live education state was fetched. */
    fetchedAt: z.number(),
  }),
});
export type EducationProgress = z.infer<typeof EducationProgressSchema>;

/** Progression period-over-period block (B-02): present only with `?compare=prev`
 *  on /api/progression. Battlestat gains are bracket deltas (derived);
 *  counter growth uses the same reset-aware engine as Account progression. */
export const ProgressionCompareBlockSchema = z.object({
  currentWindow: CompareWindowRefSchema,
  baselineWindow: CompareWindowRefSchema.nullable(),
  battlestats: z.object({
    gain: NumericComparisonSchema,
    closing: NumericComparisonSchema,
  }),
  counters: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      comparison: NumericComparisonSchema,
    }),
  ),
});
export type ProgressionCompareBlock = z.infer<typeof ProgressionCompareBlockSchema>;

