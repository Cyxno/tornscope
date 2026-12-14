/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { DataConfidenceMetaSchema, KpiAvailabilitySchema, ProvenanceSchema } from "./core.js";
import { FeatureAvailabilitySchema, MoneyCategorySchema } from "./identity.js";


export const KpiValueSchema = z.object({
  value: z.number().nullable(),
  provenance: ProvenanceSchema,
  label: z.string().optional(),
  /** Data-quality state; absent means "ok". UI renders $0 only when ok. */
  availability: KpiAvailabilitySchema.optional(),
});
export type KpiValue = z.infer<typeof KpiValueSchema>;

/**
 * Coverage of the tracked history for a networth period change — the UI maps
 * this to "Networth change" (full) / "Tracked period change" (partial) /
 * "Insufficient history" (none). Never renders a misleading 0.
 */
export const NetworthCoverageSchema = z.enum(["full", "partial", "none"]);
export type NetworthCoverage = z.infer<typeof NetworthCoverageSchema>;

export const NetworthCategoryChangeSchema = z.object({
  key: z.enum(["cash", "banks", "stocks", "items", "property", "points", "company", "other"]),
  label: z.string(),
  current: z.number(),
  baseline: z.number(),
  change: z.number(),
});
export type NetworthCategoryChangeDto = z.infer<typeof NetworthCategoryChangeSchema>;

export const NumericComparisonSchema = z.object({
  current: z.number().nullable(),
  baseline: z.number().nullable(),
  delta: z.number().nullable(),
  deltaPct: z.number().nullable(),
  coverage: z.enum(["full", "partial", "none", "unavailable"]),
  provenance: ProvenanceSchema,
});
export type NumericComparisonDto = z.infer<typeof NumericComparisonSchema>;

export const CompareWindowRefSchema = z.object({
  from: z.number(),
  to: z.number(),
  label: z.string(),
});

/** Overview period-over-period block (B-01): present only with `?compare=prev`. */
export const DashboardCompareBlockSchema = z.object({
  currentWindow: CompareWindowRefSchema,
  baselineWindow: CompareWindowRefSchema.nullable(),
  money: z.object({
    trueIncome: NumericComparisonSchema,
    trueExpense: NumericComparisonSchema,
    cashInflow: NumericComparisonSchema,
    cashOutflow: NumericComparisonSchema,
  }),
  cashFlow: z.object({
    totalIncome: NumericComparisonSchema,
    totalExpenses: NumericComparisonSchema,
    netProfit: NumericComparisonSchema,
  }),
  networth: z.object({
    closing: NumericComparisonSchema,
    change: NumericComparisonSchema,
  }),
});
export type DashboardCompareBlock = z.infer<typeof DashboardCompareBlockSchema>;

export const DashboardResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number(), interval: z.string() }),
  netWorth: KpiValueSchema,
  cash: KpiValueSchema,
  /**
   * Wealth Torn does NOT count in its official net worth figure. Currently
   * one component: the withdrawable faction member balance. Always rendered
   * separately — never silently merged into netWorth.
   */
  extendedWealth: z.object({
    /** official net worth + all extended components (null without netWorth). */
    value: z.number().nullable(),
    /** Withdrawable faction member balance (the owner's own row). */
    factionBalance: z.number().nullable(),
    factionBalanceCapturedAt: z.number().nullable(),
  }),
  /** Cash flow over the SELECTED range — labels are built from the range. */
  income: KpiValueSchema,
  expenses: KpiValueSchema,
  netCashFlow: KpiValueSchema,
  /** Networth snapshot change over the SELECTED range. */
  networthChange: KpiValueSchema,
  networthChangePct: z.number().nullable(),
  networthCoverage: NetworthCoverageSchema,
  /** Earliest real networth snapshot — charts/labels must not predate it. */
  networthTrackingSince: z.number().nullable(),
  /** Crimes summary over the selected range (null when no data at all). */
  crimes: z
    .object({
      attempts: z.number(),
      successRate: z.number().nullable(),
      totalValue: z.number().nullable(),
    })
    .nullable(),
  /** Combat summary over the selected range (null when no data at all). */
  combat: z
    .object({
      attacksMade: z.number(),
      /** Wins across BOTH directions (outgoing wins + successful defenses). */
      wins: z.number(),
      outgoingWins: z.number(),
      /** Incoming attacks the player successfully defended. */
      incomingDefended: z.number(),
    })
    .nullable(),
  /** Faction summary: latest ranked war + personal payouts in range. */
  faction: z
    .object({
      name: z.string().nullable(),
      lastWar: z
        .object({
          opponentName: z.string().nullable(),
          result: z.enum(["win", "loss", "ongoing", "draw"]),
          endedAt: z.number().nullable(),
        })
        .nullable(),
      myPayouts: z.number(),
    })
    .nullable(),
  consumedValue: KpiValueSchema,
  travelProfit: KpiValueSchema,
  drugsUsed: KpiValueSchema,
  rehabSpend: KpiValueSchema,
  /**
   * Economic semantics over the selected range. Cash inflow/outflow include
   * asset conversions; earned vs asset splits make it impossible to read
   * bazaar sales as profit.
   */
  financial: z.object({
    /** All cash that entered the wallet (earned + asset sales). */
    cashInflow: KpiValueSchema,
    /** All cash that left the wallet (true expenses + asset purchases). */
    cashOutflow: KpiValueSchema,
    /** Earned/received money — raises total economic value directly. */
    trueIncome: z.number(),
    /** Spent/lost money — lowers total economic value directly. */
    trueExpense: z.number(),
    /** Cash received from selling assets (items, points, stocks). */
    assetSales: z.number(),
    /** Cash spent acquiring assets (still owned in another form). */
    assetPurchases: z.number(),
    /** Unclassified cash magnitude (never silently zero). */
    unknownValue: z.number(),
    /** Internal movements between owned accounts (bank invest/withdraw). */
    bankTransfers: z.number(),
    /**
     * Receiving-side breakdown: earned income vs asset sales vs other, with
     * explicit labels ("Item Market sales", never a bare "Items"). Rows
     * reconcile EXACTLY to cashInflow.value; no event is counted twice.
     */
    cashReceived: z
      .object({
        total: z.number(),
        earned: z.object({
          total: z.number(),
          /** OC payouts — earned, but credited to the faction member balance. */
          ocPayouts: z.number(),
          rows: z.array(z.object({ key: z.string(), label: z.string(), amount: z.number() })),
        }),
        assetSales: z.object({
          total: z.number(),
          rows: z.array(z.object({ key: z.string(), label: z.string(), amount: z.number() })),
        }),
        other: z.object({
          total: z.number(),
          rows: z.array(z.object({ key: z.string(), label: z.string(), amount: z.number() })),
        }),
        unclassified: z.object({ total: z.number(), count: z.number() }),
      })
      .nullable(),
    /**
     * Net worth snapshot delta over the range. This is a SNAPSHOT DELTA —
     * it includes item/stock/property price moves, cash and asset movement —
     * and is never labeled profit or economic gain.
     */
    economicGain: KpiValueSchema,
    /** Snapshot timestamps the delta is measured between (unix seconds, null = n/a). */
    netWorthMeasuredFrom: z.number().nullable(),
    netWorthMeasuredTo: z.number().nullable(),
  }),
  /**
   * Wallet cash reconciliation: where actual wallet cash came from and went
   * during the range. Wallet semantics (cash movement) are distinct from
   * economic semantics (value change): a bank investment empties the wallet
   * without being an expense.
   */
  wallet: z.object({
    startingCash: z.number().nullable(),
    actualEndingCash: z.number().nullable(),
    expectedEndingCash: z.number().nullable(),
    /** All cash that entered the wallet (income rows + withdrawals). */
    walletInflow: z.number(),
    /** All cash that left the wallet (spending + bank investments). */
    walletOutflow: z.number(),
    bankDeposits: z.number(),
    bankWithdrawals: z.number(),
    /**
     * Value paid into the FACTION MEMBER BALANCE in this range (OC payouts).
     * Never wallet cash — excluded from inflow/outflow above; the money is
     * still owned and shows up in Extended Wealth via the faction balance.
     */
    factionBalanceCredits: z.number(),
    unreconciled: z.number().nullable(),
    coverage: z.enum(["full", "partial", "unavailable"]),
    startingSnapshotAt: z.number().nullable(),
    endingSnapshotAt: z.number().nullable(),
  }),
  /**
   * One concise Progression glimpse (training gain + energy trained over the
   * selected range). Null figures when the backing history does not exist —
   * never zero-filled. The full analysis lives on /progression.
   */
  progression: z.object({
    battlestatGain: KpiValueSchema,
    energyTrained: KpiValueSchema,
  }),
  networthSeries: z.array(z.object({ t: z.number(), total: z.number() })),
  incomeByCategory: z.array(z.object({ category: MoneyCategorySchema, total: z.number() })),
  expensesByCategory: z.array(z.object({ category: MoneyCategorySchema, total: z.number() })),
  travelProfitSeries: z.array(z.object({ t: z.number(), profit: z.number() })),
  drugUseSeries: z.array(z.object({ t: z.number(), good: z.number(), bad: z.number() })),
  recentTimeline: z.array(
    z.object({
      id: z.string(),
      occurredAt: z.number(),
      type: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      amount: z.number().nullable(),
    })
  ),
  lastSyncAt: z.number().nullable(),
  /**
   * Dataset-level confidence for the Overview cards where unavailable-vs-zero
   * matters (v0.2). Derived centrally; the UI renders badges/tooltips from it.
   */
  confidence: z.object({
    cashFlow: DataConfidenceMetaSchema,
    drugs: DataConfidenceMetaSchema,
    travelProfit: DataConfidenceMetaSchema,
    rehab: DataConfidenceMetaSchema,
    networth: DataConfidenceMetaSchema,
  }),
  /** Period-over-period comparison (B-01): present only with `?compare=prev`. */
  compare: DashboardCompareBlockSchema.optional(),
  /**
   * AUD-08 (J-1): true when a bounded newest-first read cap truncated the
   * requested range (aggregates then cover only the newest retained rows;
   * affected KPIs also carry incomplete availability). Additive; absent in
   * pre-2.16 payloads.
   */
  analysisTruncated: z.boolean().optional(),
});
export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;

export const MoneySummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number(), interval: z.string() }),
  availability: z.object({ cashFlow: FeatureAvailabilitySchema }).optional(),
  totalIncome: KpiValueSchema,
  totalExpenses: KpiValueSchema,
  netProfit: KpiValueSchema,
  largestIncomeCategory: z.object({ category: MoneyCategorySchema.nullable(), total: z.number().nullable() }),
  largestExpenseCategory: z.object({ category: MoneyCategorySchema.nullable(), total: z.number().nullable() }),
  incomeByCategory: z.array(z.object({ category: MoneyCategorySchema, total: z.number() })),
  expensesByCategory: z.array(z.object({ category: MoneyCategorySchema, total: z.number() })),
  flowSeries: z.array(z.object({ t: z.number(), income: z.number(), expenses: z.number() })),
  cumulativeNetSeries: z.array(z.object({ t: z.number(), net: z.number() })),
  /** True when the range held more events than the analysis cap — the
   *  aggregates cover the earliest events and are explicitly partial. */
  analysisTruncated: z.boolean().optional(),
});
export type MoneySummaryResponse = z.infer<typeof MoneySummaryResponseSchema>;

/**
 * Quality of the wallet cash reconciliation (roadmap #6). Anchors missing →
 * unavailable; known money-log coverage gaps cap at partial; sub-dollar
 * residual → exact; a tiny fraction of recorded flow → small_residual;
 * anything larger → unreconciled. Never hidden, never rendered as zero.
 */
export const ReconciliationQualitySchema = z.enum(["exact", "small_residual", "partial", "unreconciled", "unavailable"]);
export type ReconciliationQuality = z.infer<typeof ReconciliationQualitySchema>;

/** Semantic role of one ledger row (the canonical economy vocabulary). */
export const MovementRoleSchema = z.enum(["income", "expense", "conversion_in", "conversion_out", "transfer"]);
export type MovementRole = z.infer<typeof MovementRoleSchema>;

/**
 * Economy view: clearly separated financial lenses.
 * - Cash Flow: ONLY real cash movements (purchases, sales, fees, payouts).
 * - Economic Effect: true income/expense — value gained or lost, conversions
 *   excluded, derived bank interest included.
 * - Conversions: cash ↔ asset exchanges (bank, stocks, items, points, vault).
 * - Consumption: value of items used up — never added to the cash P&L.
 * - Wallet: reconciliation of opening cash → recorded movements → actual.
 * - Networth: Torn snapshot totals and their change over the period.
 * - Explanation: deterministic contributors + what remains unexplained.
 * The lenses are related, NOT additive — cash net + economic net +
 * conversion net does not equal net worth change.
 * Plus the estimated travel profit, kept separate from all of the above.
 */
