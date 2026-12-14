/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { ProvenanceSchema } from "./core.js";
import { KpiValueSchema, NetworthCategoryChangeSchema, NetworthCoverageSchema } from "./dashboard.js";
import { FeatureAvailabilitySchema, MoneyCategorySchema, MoneyDirectionSchema } from "./identity.js";
import { NetworthPositionLineSchema } from "./transfers.js";


export const NetworthResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number(), interval: z.string() }),
  series: z.array(
    z.object({
      t: z.number(),
      total: z.number(),
      breakdown: z.object({
        cash: z.number(),
        banks: z.number(),
        points: z.number(),
        property: z.number(),
        stocks: z.number(),
        company: z.number(),
      }),
    })
  ),
  /** Legacy fixed-window changes (7d/30d/YTD/all) for the chart tooltips. */
  changes: z.object({
    current: z.number().nullable(),
    change7d: z.number().nullable(),
    change30d: z.number().nullable(),
    changeYtd: z.number().nullable(),
    changeAllTime: z.number().nullable(),
    firstTrackedAt: z.number().nullable(),
  }),
  /** Change over the SELECTED range with baseline + category breakdown. */
  period: z.object({
    currentAt: z.number().nullable(),
    current: z.number().nullable(),
    baselineAt: z.number().nullable(),
    baseline: z.number().nullable(),
    change: z.number().nullable(),
    changePct: z.number().nullable(),
    coverage: NetworthCoverageSchema,
    trackedFrom: z.number().nullable(),
    byCategory: z.array(NetworthCategoryChangeSchema),
  }),
  /** Earliest real snapshot across ALL history (independent of the range). */
  trackingSince: z.number().nullable(),
  /** Balance-sheet position over the selected range (2.6.0). Liabilities are
   *  positive figures (how much is owed); net = grossAssets - liabilities.
   *  Balance-sheet only — never cashflow. */
  position: z
    .object({
      net: NetworthPositionLineSchema,
      grossAssets: NetworthPositionLineSchema,
      liabilities: NetworthPositionLineSchema,
      loans: NetworthPositionLineSchema,
      unpaidFees: NetworthPositionLineSchema,
      coverage: NetworthCoverageSchema,
      trackedFrom: z.number().nullable(),
      provenance: ProvenanceSchema,
    })
    .nullable(),
});
export type NetworthResponse = z.infer<typeof NetworthResponseSchema>;

export const MoneyEventDtoSchema = z.object({
  id: z.string(),
  occurredAt: z.number(),
  category: MoneyCategorySchema,
  subcategory: z.string().nullable(),
  direction: MoneyDirectionSchema,
  amount: z.number(),
  description: z.string().nullable(),
  source: z.string(),
  provenance: ProvenanceSchema,
});
export type MoneyEventDto = z.infer<typeof MoneyEventDtoSchema>;

export const DrugsSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  availability: z
    .object({
      cooldown: FeatureAvailabilitySchema,
      history: FeatureAvailabilitySchema,
      xanaxProvenance: FeatureAvailabilitySchema,
    })
    .optional(),
  overall: z.object({
    totalUses: z.number(),
    overdoses: z.number(),
    overdoseRate: z.number(),
    estimatedSpend: KpiValueSchema,
    averageCostPerUse: KpiValueSchema,
    /** Average Xanax uses per COVERED day in the selected range. */
    xanaxPerDay: z.number().nullable(),
    /** Days actually covered by drug data inside the range (partial coverage < range length). */
    coveredDays: z.number().nullable(),
    coverage: z.enum(["full", "partial", "unavailable"]),
    /**
     * 2.1.0: good-streak accounting over the SELECTED range's events
     * (current run since the last in-range overdose + longest run).
     */
    streaks: z
      .object({
        current: z.number(),
        currentSince: z.number().nullable(),
        longest: z.number(),
        longestFrom: z.number().nullable(),
        longestTo: z.number().nullable(),
        lastUseAt: z.number().nullable(),
        lastOverdoseAt: z.number().nullable(),
      })
      .optional(),
  }),
  /**
   * Xanax funding, provenance-aware (stock-flow ledger):
   * - confirmedFaction: faction armory evidence tied to the member and time
   *   (use at the logged moment, or stock drawn from an armory withdrawal);
   * - confirmedPersonal: drawn from a recorded personal/travel purchase —
   *   ANY time, never clipped to the selected range;
   * - confirmedOther: explicit external evidence (e.g. a gift log);
   * - openingInventoryUnknown: drawn from stock that demonstrably existed
   *   before the range but whose origin is not proven by records;
   * - unknown: no ledger coverage at all (no pre-range evidence).
   *
   * The `personal`/`factionSponsored`/`unknownFunded` trio is the legacy
   * aggregate view (unknownFunded = everything not positively attributed).
   * A missing purchase inside the window NEVER implies unknown funding.
   */
  xanaxFunding: z.object({
    used: z.number(),
    /** In-range xanax overdoses — "used" counts ALL uses (an overdose also
     *  consumed a pill); successful = used - overdoses. */
    overdoses: z.number(),
    confirmedPersonal: z.number(),
    confirmedFaction: z.number(),
    confirmedOther: z.number(),
    openingInventoryUnknown: z.number(),
    unknown: z.number(),
    /** Ledger state at the range start. */
    openingStock: z.object({
      /** Recorded stock still held at the range start. */
      knownUnits: z.number(),
      fromRecordedPurchases: z.number(),
      fromFaction: z.number(),
      fromOther: z.number(),
      /** Proven-but-unrecorded stock at the range start (origin unknown). */
      unrecorded: z.number(),
    }),
    /** Earliest acquisition/use evidence feeding the ledger (unix seconds). */
    earliestEvidenceAt: z.number().nullable(),
    /** True when evidence exists strictly before the selected range. */
    hasPreRangeEvidence: z.boolean(),
    /**
     * Estimated catalog values per bucket. `consumption` values ALL Xanax
     * used at market price — it is NOT personal spend. Sponsored units cost
     * the player $0; opening-inventory value is an estimate only.
     */
    values: z.object({
      unitPrice: z.number().nullable(),
      /** Catalog market-data freshness (unix seconds of the price upsert). */
      priceUpdatedAt: z.number().nullable(),
      consumption: z.number().nullable(),
      factionSponsored: z.number().nullable(),
      confirmedPersonal: z.number().nullable(),
      openingInventory: z.number().nullable(),
    }),
    personal: z.number(),
    /** Linked to a faction armory / faction transfer record. */
    factionSponsored: z.number(),
    /** Everything not positively attributed (legacy aggregate). */
    unknownFunded: z.number(),
    armoryHistory: z.object({
      /** True when at least one armory news event is stored. */
      available: z.boolean(),
      events: z.number(),
      earliestAt: z.number().nullable(),
    }),
  }),
  byDrug: z.array(
    z.object({
      drug: z.string(),
      uses: z.number(),
      overdoses: z.number(),
      estimatedCost: z.number().nullable(),
      shareOfTotal: z.number(),
      /** 2.1.0: per-drug good-streak accounting (absent on older payloads). */
      lastUseAt: z.number().nullable().optional(),
      lastOverdoseAt: z.number().nullable().optional(),
      currentStreak: z.number().optional(),
      longestStreak: z.number().optional(),
    })
  ),
  dailySeries: z.array(z.object({ t: z.number(), good: z.number(), bad: z.number() })),
  rehab: z.object({
    totalSpend: KpiValueSchema,
    /**
     * Rehab VISITS — one Torn "Rehab" log row is one visit (Torn pre-groups
     * them); never the session count and never a time-cluster heuristic.
     */
    visits: z.number(),
    /**
     * Rehab SESSIONS actually purchased (sum of Torn's explicit
     * `rehab_times`). Null when no visit carried a session count —
     * rendered "Sessions unavailable", never inferred from row counts
     * or money.
     */
    sessions: z.number().nullable(),
    /** Visits whose session count the source payload did not carry. */
    sessionsUnavailable: z.number(),
    /** Mean sessions per visit, over visits with a known count. */
    averageSessionsPerVisit: z.number().nullable(),
    averageCostPerSession: KpiValueSchema,
    averageCostPerVisit: KpiValueSchema,
    latestAt: z.number().nullable(),
    averageSpend: KpiValueSchema,
    /** Per-visit trend, oldest first (sessions/cost are per visit). */
    visitTrend: z.array(
      z.object({
        startedAt: z.number(),
        sessions: z.number().nullable(),
        cost: z.number().nullable(),
        costPerSession: z.number().nullable(),
      })
    ),
    recent: z.array(
      z.object({
        occurredAt: z.number(),
        rehabPercent: z.number().nullable(),
        cost: z.number().nullable(),
      })
    ),
    /** 2.1.0 rehab deep metrics (absent on older payloads). */
    addictionPointsRemoved: z.number().nullable().optional(),
    addictionPointsKnownVisits: z.number().optional(),
    costPerAddictionPoint: KpiValueSchema.optional(),
    estimatedNextCost: KpiValueSchema.optional(),
    earliestAt: z.number().nullable().optional(),
  }),
});
export type DrugsSummaryResponse = z.infer<typeof DrugsSummaryResponseSchema>;

export const DrugHistoryPointSchema = z.object({
  t: z.number(),
  good: z.number(),
  bad: z.number(),
  drugs: z.record(z.string(), z.number()),
});
export type DrugHistoryPoint = z.infer<typeof DrugHistoryPointSchema>;

