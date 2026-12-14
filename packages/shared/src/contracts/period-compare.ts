/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { DataConfidenceMetaSchema, ProvenanceSchema } from "./core.js";
import { CompareWindowRefSchema, KpiValueSchema, MovementRoleSchema, NetworthCategoryChangeSchema, NetworthCoverageSchema, NumericComparisonSchema, ReconciliationQualitySchema } from "./dashboard.js";
import { FeatureAvailabilitySchema, MoneyCategorySchema } from "./identity.js";
import { InternalTransferAccountSchema, NetworthPositionLineSchema } from "./transfers.js";

/* -------------------------------------------------------------------------- */
/* Period-over-period comparison block (A-01/A-02, additive)                   */
/* -------------------------------------------------------------------------- */


export const MoneyCompareBlockSchema = z.object({
  cashInflow: NumericComparisonSchema,
  cashOutflow: NumericComparisonSchema,
  trueIncome: NumericComparisonSchema,
  trueExpense: NumericComparisonSchema,
  assetInflow: NumericComparisonSchema,
  assetOutflow: NumericComparisonSchema,
});

/** Present only when the caller asked for `?compare=prev`. `baselineWindow`
 *  is null when the selected preset has no meaningful previous window
 *  (e.g. `all`) — comparisons then report coverage "unavailable". */
export const EconomyCompareBlockSchema = z.object({
  currentWindow: CompareWindowRefSchema,
  baselineWindow: CompareWindowRefSchema.nullable(),
  money: MoneyCompareBlockSchema,
  networth: z.object({
    closing: NumericComparisonSchema,
    change: NumericComparisonSchema,
  }),
});
export type EconomyCompareBlock = z.infer<typeof EconomyCompareBlockSchema>;

export const EconomySummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number(), interval: z.string() }),
  /** Unix seconds when this payload was computed. */
  generatedAt: z.number(),
  /** Internal transfers (2.6.0): vault + bank own-pool movements — visibility
   *  only, never part of income/expense/net. Null for deploy-order tolerance. */
  transfers: z
    .object({
      deposited: z.number(),
      withdrawn: z.number(),
      moved: z.number(),
      byAccount: z.array(InternalTransferAccountSchema),
      provenance: z.literal("exact"),
    })
    .nullable(),
  availability: z
    .object({
      cashFlow: FeatureAvailabilitySchema,
      walletBridge: FeatureAvailabilitySchema,
      networth: FeatureAvailabilitySchema,
    })
    .optional(),
  cashFlow: z.object({
    income: KpiValueSchema,
    expenses: KpiValueSchema,
    netCashFlow: KpiValueSchema,
    /** Unclassified money rows in range — value may still change. */
    unclassifiedCount: z.number(),
    incomeByCategory: z.array(z.object({ category: MoneyCategorySchema, total: z.number() })),
    expensesByCategory: z.array(z.object({ category: MoneyCategorySchema, total: z.number() })),
    /** Earned money (raises total value) vs asset-sale proceeds (conversion). */
    trueIncome: z.number(),
    trueExpense: z.number(),
    assetInflow: z.number(),
    assetOutflow: z.number(),
  }),
  /**
   * True income vs expense (economic effect). Bank interest is DERIVED from
   * invest/withdraw pairs and included here; principal returns are not.
   * This is the closest figure to profit/loss — never labeled as such,
   * because acquisition cost bases remain unknown.
   */
  economicEffect: z.object({
    income: KpiValueSchema,
    expenses: KpiValueSchema,
    net: KpiValueSchema,
    /** Derived bank interest inside income. */
    interestIncome: z.number(),
    /** false when some withdrawal's principal/interest split is unattributable. */
    interestComplete: z.boolean(),
    incomeCategories: z.array(z.object({ key: z.string(), label: z.string(), total: z.number(), provenance: ProvenanceSchema })),
    expenseCategories: z.array(z.object({ key: z.string(), label: z.string(), total: z.number(), provenance: ProvenanceSchema })),
    confidence: DataConfidenceMetaSchema,
  }),
  /**
   * Cash exchanged for assets and vice versa. Conversions are NOT income or
   * expense: value changes form, it is not gained or lost.
   */
  conversions: z.object({
    cashIntoAssets: KpiValueSchema,
    assetsIntoCash: KpiValueSchema,
    /** assetsIntoCash − cashIntoAssets (cash released / absorbed by assets). */
    netCashEffect: KpiValueSchema,
    /** Bank-account subset of the conversion volume (both directions). */
    bankTransfers: z.number(),
    byPair: z.array(z.object({ pair: z.string(), label: z.string(), amount: z.number(), count: z.number() })),
    confidence: DataConfidenceMetaSchema,
  }),
  /**
   * Wallet cash reconciliation over the range: opening wallet + recorded
   * inflows − recorded outflows = expected closing, compared against the
   * actual closing wallet from networth snapshots. The residual is always
   * surfaced, never hidden and never zero-filled.
   */
  wallet: z.object({
    openingWallet: z.number().nullable(),
    closingWallet: z.number().nullable(),
    expectedClosingWallet: z.number().nullable(),
    recordedInflows: z.number(),
    recordedOutflows: z.number(),
    recordedNet: z.number(),
    /** actualClosing − expectedClosing; null without both anchors. */
    residual: z.number().nullable(),
    quality: ReconciliationQualitySchema,
    /** 0..1 share of the wallet change explained by recorded movements. */
    explainedRatio: z.number().nullable(),
    openingSnapshotAt: z.number().nullable(),
    closingSnapshotAt: z.number().nullable(),
    /** OC payouts credited to the faction balance (excluded from flows above). */
    factionBalanceCredits: z.number(),
    /** worst of money_logs + networth confidence (both anchor the bridge). */
    confidence: DataConfidenceMetaSchema,
  }),
  /**
   * Why did net worth move? Official snapshot category deltas (recorded),
   * estimated economic effects (travel, consumption) and the residual that
   * recorded activity does not explain. Related, not additive.
   */
  explanation: z.object({
    contributors: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        value: z.number().nullable(),
        provenance: ProvenanceSchema,
        certainty: z.enum(["recorded", "estimated", "unexplained"]),
        source: z.string(),
      })
    ),
    /** Wallet reconciliation residual (same figure as wallet.residual). */
    walletUnexplained: z.number().nullable(),
    /** Net worth delta not explained by recorded + estimated activity. */
    netWorthUnexplained: z.number().nullable(),
    quality: ReconciliationQualitySchema,
  }),
  /** Largest meaningful movements across all semantic roles, largest first. */
  majorMovements: z.array(
    z.object({
      id: z.string(),
      occurredAt: z.number(),
      category: z.string(),
      label: z.string(),
      description: z.string().nullable(),
      role: MovementRoleSchema,
      /** Magnitude (always positive). */
      amount: z.number(),
    })
  ),
  /** Bucketed series for the Economy charts (same range as everything else). */
  series: z.object({
    flow: z.array(z.object({ t: z.number(), income: z.number(), expenses: z.number() })),
    cumulativeNet: z.array(z.object({ t: z.number(), net: z.number() })),
  }),
  /** Item sales: cash received vs estimated market value of items removed. */
  sales: z.object({
    /** Cash received from bazaar / item market / trading / auction sales. */
    cashReceived: z.number(),
    /** Catalog market value of identified sold items (null when no item data). */
    inventoryValueRemoved: z.number().nullable(),
    /** cashReceived − inventoryValueRemoved; null when valuation unavailable. */
    economicResult: z.number().nullable(),
    provenance: z.enum(["estimated", "unavailable"]),
  }),
  /** Wealth gained without cash movement (crime/OC item rewards, est.). */
  nonCashGains: z.object({
    value: z.number().nullable(),
    provenance: z.enum(["estimated", "unavailable"]),
  }),
  consumption: z.object({
    uses: z.number(),
    /** Total Consumed Value (known values; unknown-value events counted separately). */
    totalValue: KpiValueSchema,
    valueUnknownCount: z.number(),
    drugValue: z.number().nullable(),
    byCategory: z.array(
      z.object({
        category: z.string(),
        uses: z.number(),
        totalValue: z.number().nullable(),
        valueUnknownCount: z.number(),
      })
    ),
  }),
  networth: z.object({
    current: KpiValueSchema,
    currentAt: z.number().nullable(),
    baseline: z.number().nullable(),
    change: KpiValueSchema,
    changePct: z.number().nullable(),
    coverage: NetworthCoverageSchema,
    baselineAt: z.number().nullable(),
    trackedFrom: z.number().nullable(),
    byCategory: z.array(NetworthCategoryChangeSchema),
    /** Earliest real networth snapshot ("Tracking since"). */
    trackingSince: z.number().nullable(),
    /** Balance-sheet position (2.6.0): gross assets / liabilities / net over
     *  the range — balance-sheet only, never cashflow. Null for tolerance. */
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
  }),
  travel: z.object({
    estimatedProfit: KpiValueSchema,
    profitPerHour: KpiValueSchema,
    trips: z.number(),
  }),
  /** Dataset-level confidence for the Economy cards (v0.2, see DATA-CONFIDENCE.md). */
  confidence: z.object({
    cashFlow: DataConfidenceMetaSchema,
    consumption: DataConfidenceMetaSchema,
    networth: DataConfidenceMetaSchema,
    travel: DataConfidenceMetaSchema,
  }),
  /** 2.0 economy intelligence — wealth velocity, trend projection, attribution and personal records (all derived from stored data). */
  intelligence: z.object({
    velocity: z.array(
      z.object({
        lookbackDays: z.number(),
        change: z.number().nullable(),
        velocityPerDay: z.number().nullable(),
        coverage: z.enum(["full", "partial", "none"]),
        trend: z.object({
          velocityPerDay: z.number().nullable(),
          slopePerDay: z.number().nullable(),
          fitR2: z.number().nullable(),
          confidence: z.enum(["high", "medium", "low", "insufficient"]),
          window: z.object({ from: z.number().nullable(), to: z.number().nullable(), points: z.number(), spanDays: z.number().nullable() }),
        }),
      })
    ),
    projection: z.object({
      current: z.number().nullable(),
      projectedIn30d: z.number().nullable(),
      velocityPerDay: z.number().nullable(),
      confidence: z.enum(["high", "medium", "low", "insufficient"]),
      lookbackDays: z.number(),
      horizonDays: z.number(),
      provenance: z.literal("derived"),
    }),
    attribution: z.object({
      from: z.number(),
      to: z.number(),
      earnedIncome: z.number(),
      spending: z.number(),
      assetSales: z.number(),
      assetPurchases: z.number(),
      netWorthChange: z.number().nullable(),
      unexplainedMovement: z.number().nullable(),
      netWorthCoverage: z.enum(["full", "partial", "none"]),
      unknownShare: z.number(),
      provenance: z.literal("derived"),
    }),
    records: z.object({
      highestNetWorth: z.object({ value: z.number(), at: z.number(), provenance: z.enum(["exact", "estimated"]) }).nullable(),
      highestWalletBalance: z.object({ value: z.number(), at: z.number(), provenance: z.enum(["exact", "estimated"]) }).nullable(),
      bestIncomeDay: z.object({ value: z.number(), at: z.number(), provenance: z.enum(["exact", "estimated"]) }).nullable(),
      largestExpenseDay: z.object({ value: z.number(), at: z.number(), provenance: z.enum(["exact", "estimated"]) }).nullable(),
      highestDailyWealthGrowth: z.object({ value: z.number(), at: z.number(), provenance: z.enum(["exact", "estimated"]) }).nullable(),
      mostProfitableTravelDay: z.object({ value: z.number(), at: z.number(), provenance: z.enum(["exact", "estimated"]) }).nullable(),
    }),
  }),
  /** Period-over-period comparison (A-02): present only with `?compare=prev`. */
  compare: EconomyCompareBlockSchema.optional(),
});
export type EconomySummaryResponse = z.infer<typeof EconomySummaryResponseSchema>;

