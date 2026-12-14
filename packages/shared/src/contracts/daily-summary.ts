/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { DataConfidenceMetaSchema } from "./core.js";
import { KpiValueSchema, NetworthCoverageSchema } from "./dashboard.js";
import { EconomyCompareBlockSchema } from "./period-compare.js";

/* -------------------------------------------------------------------------- */
/* Daily Summary (v0.2 item #2)                                                */
/* -------------------------------------------------------------------------- */

/** A canonical-labeled category contribution (compact, top-N only). */
export const SummaryCategoryRowSchema = z.object({
  category: z.string(),
  /** Canonical human label from the shared label maps (never raw slugs). */
  label: z.string(),
  total: z.number(),
});
export type SummaryCategoryRow = z.infer<typeof SummaryCategoryRowSchema>;

/**
 * Deterministic highlight kinds. The UI maps kind + canonical label to
 * localized sentences; the server never ships long prose, and hedged causal
 * wording ("contributed", "recorded movement") lives ONLY on the frontend.
 */
export const DailyHighlightKindSchema = z.enum([
  "large_cash_in",
  "large_cash_out",
  "asset_conversion",
  "networth_move",
  "travel_profit",
  "drug_use",
  "rehab",
  "bank_transfer",
  "combat",
  "crime",
  "account_event",
  "quiet_day",
]);
export type DailyHighlightKind = z.infer<typeof DailyHighlightKindSchema>;

export const DailyHighlightSchema = z.object({
  kind: DailyHighlightKindSchema,
  /** Short canonical noun phrase (e.g. "Bazaar", "City Bank", "Rehab"). */
  label: z.string(),
  /** Signed magnitude when known; null never renders as 0. */
  amount: z.number().nullable(),
  occurredAt: z.number().nullable(),
  tone: z.enum(["neutral", "positive", "negative", "accent"]),
});
export type DailyHighlight = z.infer<typeof DailyHighlightSchema>;

/**
 * "Why did net worth move?" — the EXACT category reconciliation. Category
 * deltas partition the snapshot change precisely, so the list sums to the
 * day's delta; the frontend must present it as a reconciliation, not a
 * causal story. `residual` with certainty "unexplained" appears only when a
 * structural gap is detected (expected: never).
 */
export const NetworthDriverSchema = z.object({
  kind: z.enum(["cash_flow", "inventory_move", "bank_move", "consumption", "travel_profit", "residual"]),
  label: z.string(),
  /** Signed estimated contribution where derivable; null when unknown. */
  magnitude: z.number().nullable(),
  certainty: z.enum(["recorded", "estimated", "unexplained"]),
});
export type NetworthDriver = z.infer<typeof NetworthDriverSchema>;

/**
 * One day's account summary, in the user's timezone. Every section carries
 * its own DataConfidenceMeta from the central derivation; overallConfidence
 * is the worst of the critical sections (money_logs, networth, drugs, travel),
 * capped at partial while the day is still ongoing.
 */
export const DailySummaryResponseSchema = z.object({
  /** "YYYY-MM-DD" — the calendar day in the user's timezone. */
  date: z.string(),
  timezone: z.string(),
  range: z.object({ from: z.number(), to: z.number() }),
  generatedAt: z.number(),
  /** True while the requested day has not ended in the timezone. */
  ongoingDay: z.boolean(),

  netWorth: z.object({
    start: z.number().nullable(),
    startAt: z.number().nullable(),
    end: z.number().nullable(),
    endAt: z.number().nullable(),
    /** Official Torn snapshot delta — never labeled profit. */
    delta: z.number().nullable(),
    changePct: z.number().nullable(),
    coverage: NetworthCoverageSchema,
    drivers: z.array(NetworthDriverSchema).nullable(),
    /** Activity flows behind the category moves (recorded net cash flow,
     *  consumed value, travel profit). Annotations only — NOT part of the
     *  driver reconciliation, which sums to the delta exactly. */
    activity: z.array(NetworthDriverSchema).optional(),
    confidence: DataConfidenceMetaSchema,
    /**
     * Inspectable wallet equation behind the Cash driver row (real-user
     * finding: "why did cash move by this amount?"). opening + knownReceived
     * − knownSpent = expectedClosing, compared against actualClosing, with
     * the graded residual. quality: exact | small_residual | partial |
     * unreconciled | unavailable — "partial" also covers known money-log
     * coverage gaps, so a day is never presented as fully explained when the
     * history is not proven complete. Optional for deploy-order tolerance.
     */
    wallet: z
      .object({
        opening: z.number().nullable(),
        openingAt: z.number().nullable(),
        knownReceived: z.number(),
        knownSpent: z.number(),
        expectedClosing: z.number().nullable(),
        actualClosing: z.number().nullable(),
        residual: z.number().nullable(),
        coverage: z.enum(["full", "partial", "unavailable"]),
        quality: z.enum(["exact", "small_residual", "partial", "unreconciled", "unavailable"]),
      })
      .optional(),
  }),
  cashFlow: z.object({
    received: KpiValueSchema,
    spent: KpiValueSchema,
    net: KpiValueSchema,
    topInflow: z.array(SummaryCategoryRowSchema),
    topOutflow: z.array(SummaryCategoryRowSchema),
    confidence: DataConfidenceMetaSchema,
  }),
  economicEffect: z.object({
    trueIncome: KpiValueSchema,
    trueExpense: KpiValueSchema,
    net: KpiValueSchema,
    confidence: DataConfidenceMetaSchema,
  }),
  assetConversions: z.object({
    /** Assets → cash (sales). Not income. */
    convertedIn: KpiValueSchema,
    /** Cash → assets (purchases, bank deposits, point buys). Not spending. */
    convertedOut: KpiValueSchema,
    /** Internal movements between owned accounts (bank invest/withdraw). */
    bankTransfers: z.number(),
    rows: z.array(SummaryCategoryRowSchema),
    confidence: DataConfidenceMetaSchema,
  }),
  travel: z.object({
    trips: z.number(),
    estimatedProfit: KpiValueSchema,
    confidence: DataConfidenceMetaSchema,
  }),
  drugs: z.object({
    uses: z.number(),
    estimatedConsumptionValue: KpiValueSchema,
    valueUnknownCount: z.number(),
    xanax: z.object({
      consumed: z.number(),
      confirmedPersonal: z.number(),
      confirmedFaction: z.number(),
      confirmedOther: z.number(),
      openingInventoryUnknown: z.number(),
      unknown: z.number(),
      /** Catalog-estimated value of the day's Xanax (null without prices). */
      estimatedValue: z.number().nullable(),
    }),
    confidence: DataConfidenceMetaSchema,
  }),
  rehab: z.object({
    /** One raw rehab row = one visit. */
    visits: z.number(),
    /** Known cost sum; incomplete availability when any visit cost is unknown. */
    cost: KpiValueSchema,
    sessionsUnavailable: z.number(),
    confidence: DataConfidenceMetaSchema,
  }),
  highlights: z.array(DailyHighlightSchema),
  /**
   * Compact Progression glimpse (roadmap: Progression & Energy Intelligence).
   * Battlestat gain is derived from hourly stat snapshots; training energy is
   * an inference from bar history — null when that history does not exist.
   * gymGain is the gym-ATTRIBUTABLE share of that gain (exact job/company
   * stat points netted out; friend-train amounts cannot be separated and
   * keep attribution provisional) — the only figure a training surface may
   * present as a training gain. Optional for deploy-order tolerance:
   * consumers must fall back to battlestatGain (TOTAL stat change) with
   * clearly different wording.
   */
  progression: z
    .object({
      battlestatGain: KpiValueSchema,
      gymGain: KpiValueSchema.optional(),
      energyTrained: KpiValueSchema,
      sessions: z.number(),
      confidence: DataConfidenceMetaSchema,
    })
    .nullable(),
  /**
   * AUD-08 (J-1): true when a bounded newest-first read cap truncated the
   * day/week range (figures then cover only the newest retained rows).
   * Additive; absent in pre-2.16 payloads. Also inherited by the weekly
   * PeriodSummaryResponse.
   */
  analysisTruncated: z.boolean().optional(),
  overallConfidence: DataConfidenceMetaSchema,
});
export type DailySummaryResponse = z.infer<typeof DailySummaryResponseSchema>;

/** Weekly summary (E-02): the Daily Summary core over a Torn-UTC Monday
 *  week. Sections and confidence semantics are identical to the daily
 *  response; `compare` carries period-over-period deltas vs the previous
 *  completed week when the caller asks for them in the service layer. */
export const PeriodSummaryResponseSchema = DailySummaryResponseSchema.omit({ date: true, ongoingDay: true }).extend({
  periodKind: z.literal("week"),
  /** Monday "YYYY-MM-DD" (Torn UTC) identifying the week. */
  periodKey: z.string(),
  /** Human label, e.g. "Week of 7 Dec 2026 (Torn time)". */
  label: z.string(),
  ongoingWeek: z.boolean(),
  compare: EconomyCompareBlockSchema.optional(),
});
export type PeriodSummaryResponse = z.infer<typeof PeriodSummaryResponseSchema>;

