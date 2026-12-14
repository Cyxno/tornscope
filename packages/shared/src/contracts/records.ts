/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { DataConfidenceMetaSchema, ProvenanceSchema } from "./core.js";
import { KpiValueSchema } from "./dashboard.js";
import { FeatureAvailabilitySchema } from "./identity.js";
import { AccountCounterSchema, EducationProgressSchema, HappyJumpSchema, ProgressionCompareBlockSchema, ProgressionStatKeySchema, StatMilestoneSchema, TrainingSessionSchema } from "./progression.js";

const TrainingPeriodStatsSchema = z.object({
  from: z.number(),
  to: z.number(),
  label: z.string(),
  sessions: z.number(),
  energyTrained: z.number().nullable(),
  statGain: z.number().nullable(),
  gainPerEnergyMedian: z.number().nullable(),
  cappedHours: z.number(),
});

const TrainingRecordSchema = z.object({ value: z.number(), at: z.number(), sampleSize: z.number() });

/* -------------------------------------------------------------------------- */
/* Personal Records (C-02)                                                     */
/* -------------------------------------------------------------------------- */

export const RecordsWindowSchema = z.object({
  kind: z.enum(["all_time", "coverage", "period"]),
  from: z.number().nullable(),
  to: z.number().nullable(),
  label: z.string(),
  // AUD-09 (review M1): present+true when the read behind this window was
  // bounded (newest 3 years / row caps); older history is excluded.
  truncated: z.boolean().optional(),
});
export type RecordsWindowDto = z.infer<typeof RecordsWindowSchema>;

export const FinancialRecordDtoSchema = z.object({
  value: z.number(),
  at: z.number(),
  provenance: z.enum(["exact", "estimated"]),
});

export const RecordsFinancialSchema = z.object({
  highestNetWorth: FinancialRecordDtoSchema.nullable(),
  highestWalletBalance: FinancialRecordDtoSchema.nullable(),
  bestIncomeDay: FinancialRecordDtoSchema.nullable(),
  largestExpenseDay: FinancialRecordDtoSchema.nullable(),
  highestDailyWealthGrowth: FinancialRecordDtoSchema.nullable(),
  mostProfitableTravelDay: FinancialRecordDtoSchema.nullable(),
});

export const TrainingRecordDtoSchema = z.object({
  value: z.number(),
  at: z.number(),
  sampleSize: z.number(),
});

export const TornHighWaterDtoSchema = z.object({
  value: z.number(),
  at: z.number().nullable(),
  provenance: z.literal("exact"),
  source: z.literal("torn_counter"),
});

export const PersonalRecordsResponseSchema = z.object({
  generatedAt: z.number(),
  financialWindow: RecordsWindowSchema,
  financial: RecordsFinancialSchema,
  periodFinancial: z
    .object({
      window: RecordsWindowSchema,
      records: RecordsFinancialSchema,
    })
    .nullable(),
  training: z.object({
    window: RecordsWindowSchema,
    provenance: z.literal("inferred"),
    bestGainPerEnergyDay: TrainingRecordDtoSchema.nullable(),
    bestStatGainDay: TrainingRecordDtoSchema.nullable(),
    bestWeek: TrainingRecordDtoSchema.nullable(),
  }),
  streaks: z.object({
    window: RecordsWindowSchema,
    overall: z.object({
      current: z.number(),
      currentSince: z.number().nullable(),
      longest: z.number(),
      longestFrom: z.number().nullable(),
      longestTo: z.number().nullable(),
      lastUseAt: z.number().nullable(),
      lastOverdoseAt: z.number().nullable(),
    }),
  }),
  tornHighWaters: z.object({
    killstreakBest: TornHighWaterDtoSchema.nullable(),
    largestMug: TornHighWaterDtoSchema.nullable(),
  }),
  confidence: DataConfidenceMetaSchema,
});
export type PersonalRecordsResponse = z.infer<typeof PersonalRecordsResponseSchema>;

export const ProgressionResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  generatedAt: z.number(),
  availability: z
    .object({
      battlestats: FeatureAvailabilitySchema,
      energy: FeatureAvailabilitySchema,
      training: FeatureAvailabilitySchema,
      happyJumps: FeatureAvailabilitySchema,
    })
    .optional(),
  summary: z.object({
    totalBattlestats: KpiValueSchema,
    totalDelta: KpiValueSchema,
    gainPerDay: KpiValueSchema,
    /** Energy attributed to training by session inference (never exact). */
    energyTrained: KpiValueSchema,
    sessions: z.number(),
    likelyJumps: z.number(),
  }),
  battlestats: z.object({
    perStat: z.array(
      z.object({
        key: ProgressionStatKeySchema,
        label: z.string(),
        opening: z.number().nullable(),
        closing: z.number().nullable(),
        delta: z.number().nullable(),
        changePct: z.number().nullable(),
      })
    ),
    openingTotal: z.number().nullable(),
    closingTotal: z.number().nullable(),
    deltaTotal: z.number().nullable(),
    changePct: z.number().nullable(),
    gainPerDay: z.number().nullable(),
    /** "at_range_start" = true range change; "tracked_since" = baseline is
     *  the first in-range snapshot (tracking began inside the range — the
     *  change covers a shorter span than requested); null = no baseline. */
    baselineKind: z.enum(["at_range_start", "tracked_since"]).nullable().optional(),
    /** Observed baseline→closing span in days; gainPerDay needs >= 1. */
    spanDays: z.number().nullable().optional(),
    /** Exact attribution split of deltaTotal (gym vs job vs other). */
    attribution: z
      .object({
        gym: z.number().nullable(),
        job: z.number().nullable(),
        other: z.number().nullable(),
        friendTrains: z.number().nullable(),
      })
      .optional(),
    distribution: z.array(z.object({ key: ProgressionStatKeySchema, share: z.number().nullable() })),
    series: z.array(
      z.object({
        t: z.number(),
        strength: z.number().nullable(),
        defense: z.number().nullable(),
        speed: z.number().nullable(),
        dexterity: z.number().nullable(),
        total: z.number().nullable(),
      })
    ),
    milestones: z.array(StatMilestoneSchema),
    /** First observation in stored history — nothing before it exists. */
    trackedSince: z.number().nullable(),
    confidence: DataConfidenceMetaSchema,
  }),
  energy: z.object({
    /** False when no bar snapshots exist in range — everything stays null. */
    covered: z.boolean(),
    coveredFrom: z.number().nullable(),
    coveredTo: z.number().nullable(),
    sources: z.array(z.object({ category: z.string(), amount: z.number(), provenance: ProvenanceSchema })),
    uses: z.array(z.object({ category: z.string(), amount: z.number(), provenance: ProvenanceSchema })),
    derivedRegen: z.number().nullable(),
    regenPerHour: z.number().nullable(),
    /** Estimated regen while observed pinned at cap — never claimed as gained. */
    potentialRegen: z.number().nullable(),
    /** Lower-bound seconds observed at cap (snapshot-bounded). */
    cappedSeconds: z.number().nullable(),
    /** Delivered gains that cannot be placed between two snapshots (a Xanax
     *  trained away before the next poll, pinned intervals): consumed,
     *  banked above max, or wasted — not observable, never claimed lost. */
    unresolvedGains: z.number().nullable(),
    /** Same unresolved split by source category. */
    unresolvedGainsByCategory: z.array(z.object({ category: z.string(), amount: z.number() })),
    /** Xanax uses recorded in range (success outcomes) with the estimated
     *  energy delivered per use and the portion inside likely training
     *  sessions — present even when nothing was directly observed, so a day
     *  with 2 uses never reads as "0 Xanax". */
    xanax: z
      .object({
        uses: z.number(),
        estimatedDelivered: z.number(),
        attributedToTraining: z.number(),
      })
      .nullable(),
    reconciliation: z.object({
      opening: z.number().nullable(),
      closing: z.number().nullable(),
      observedDelta: z.number().nullable(),
      quality: z.enum(["full", "partial", "unavailable"]),
    }),
    confidence: DataConfidenceMetaSchema,
  }),
  training: z.object({
    sessions: z.array(TrainingSessionSchema),
    medianGainPerEnergy: z.number().nullable(),
    baselineMedianGainPerEnergy: z.number().nullable(),
    baselineSamples: z.number(),
    /** Current-period gain/E ratio vs the personal baseline (1.0 = equal). */
    efficiencyVsBaseline: z.number().nullable(),
    daysTrained: z.number(),
    avgEnergyPerTrainingDay: z.number().nullable(),
    normalVsJump: z.object({
      normalMedianGainPerEnergy: z.number().nullable(),
      jumpMedianGainPerEnergy: z.number().nullable(),
      normalSamples: z.number(),
      jumpSamples: z.number(),
    }),
    confidence: DataConfidenceMetaSchema,
  }),
  happyJumps: z.object({
    jumps: z.array(HappyJumpSchema),
    confidence: DataConfidenceMetaSchema,
  }),
  /** 2.0 Training Intelligence — trailing 7d/7d/30d windows, records and the (correlational) time-of-day observation. */
  trainingIntelligence: z.object({
    current: TrainingPeriodStatsSchema,
    previous: TrainingPeriodStatsSchema,
    baseline30d: TrainingPeriodStatsSchema,
    records: z.object({
      bestGainPerEnergyDay: TrainingRecordSchema.nullable(),
      bestStatGainDay: TrainingRecordSchema.nullable(),
      bestWeek: TrainingRecordSchema.nullable(),
    }),
    timeOfDay: z
      .object({
        buckets: z.array(
          z.object({
            hourStart: z.number(),
            label: z.string(),
            sessions: z.number(),
            gainPerEnergyMedian: z.number().nullable(),
          })
        ),
        best: z.object({ label: z.string(), sessions: z.number(), gainPerEnergyMedian: z.number(), upliftPct: z.number() }).nullable(),
        overallMedian: z.number().nullable(),
        sampleSize: z.number(),
        note: z.string(),
      })
      .nullable(),
    provenance: z.literal("inferred"),
  }),
  profile: z.object({
    level: z.number().nullable(),
    levelHistory: z.array(z.object({ t: z.number(), level: z.number() })),
    awards: z.number().nullable(),
    awardsDelta: z.number().nullable(),
  }),
  /** Long-term account counters from the stored PersonalStatSnapshot history
   *  (2.6.0). Null when the profile has no personalstats history yet. */
  accountCounters: z
    .object({
      trackingSince: z.number().nullable(),
      primary: z.array(AccountCounterSchema),
      secondary: z.array(AccountCounterSchema),
    })
    .nullable(),
  /** Education progress (2.8.2) — live user state + the official catalog,
   *  read-time derived; null when either source is unavailable. Completion
   *  HISTORY is not derivable (Torn publishes current/completed state only)
   *  and is therefore never fabricated. */
  education: EducationProgressSchema.nullable(),
  /** Period-over-period comparison (B-02): present only with `?compare=prev`. */
  compare: ProgressionCompareBlockSchema.optional(),
});
export type ProgressionResponse = z.infer<typeof ProgressionResponseSchema>;



