/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { FeatureAvailabilitySchema } from "./identity.js";

/* -------------------------------------------------------------------------- */
/* 2.1.0 — Deep Analytics                                                      */
/* -------------------------------------------------------------------------- */

/** Value provenance incl. bounded inference (same ladder as insights). */
export const EnergyProvenanceSchema = z.enum(["exact", "derived", "estimated", "inferred"]);
export type EnergyProvenance = z.infer<typeof EnergyProvenanceSchema>;

const EnergyBreakdownRowSchema = z.object({
  category: z.string(),
  label: z.string(),
  amount: z.number(),
  events: z.number(),
  provenance: EnergyProvenanceSchema,
  share: z.number().nullable(),
  /** Exact points cost (refill rows only). */
  pointsUsed: z.number().nullable().optional(),
});

export const EnergySummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  generatedAt: z.number(),
  availability: z
    .object({
      bars: FeatureAvailabilitySchema,
      logs: FeatureAvailabilitySchema,
    })
    .optional(),
  balance: z.object({
    generated: z.object({ value: z.number().nullable(), provenance: EnergyProvenanceSchema }),
    gainedExternally: z.object({ value: z.number(), provenance: EnergyProvenanceSchema }),
    spent: z.object({ value: z.number().nullable(), provenance: EnergyProvenanceSchema }),
    lost: z.object({ value: z.number(), provenance: EnergyProvenanceSchema }),
    net: z.object({ value: z.number().nullable(), provenance: EnergyProvenanceSchema }),
  }),
  sources: z.array(EnergyBreakdownRowSchema),
  uses: z.array(EnergyBreakdownRowSchema),
  losses: z.array(EnergyBreakdownRowSchema),
  daily: z.array(z.object({ t: z.number(), gained: z.number(), spent: z.number(), lost: z.number() })),
  chartInterval: z.enum(["day", "week", "month"]),
  coverage: z.object({
    accountedShare: z.number().nullable(),
    coveredFrom: z.number().nullable(),
    coveredTo: z.number().nullable(),
    truncated: z.boolean(),
    quality: z.enum(["full", "partial", "unavailable"]),
  }),
  intelligence: z.object({
    averageEnergyPerDay: z.object({ value: z.number().nullable(), provenance: EnergyProvenanceSchema }),
    gymShareOfSpent: z.number().nullable(),
    attackShareOfSpent: z.number().nullable(),
    xanaxPerDay: z.object({ value: z.number().nullable(), provenance: EnergyProvenanceSchema }),
    refillCount: z.number(),
    refillEnergy: z.number(),
    refillPointsSpent: z.number().nullable(),
    potentialRegenWhileCapped: z.object({ value: z.number().nullable(), provenance: EnergyProvenanceSchema }),
    cappedHoursObserved: z.number(),
  }),
});
export type EnergySummaryResponse = z.infer<typeof EnergySummaryResponseSchema>;

export const LogEventDtoSchema = z.object({
  id: z.string(),
  occurredAt: z.number(),
  category: z.string().nullable(),
  title: z.string(),
  /** Human summary (description or formatted payload digest). */
  summary: z.string().nullable(),
  /** Generic numeric value when the payload carries one. */
  value: z.number().nullable(),
  /** Money delta when the payload carries one (exact from the log). */
  money: z.number().nullable(),
  /** Energy delta (±) when the payload carries one (exact from the log). */
  energy: z.number().nullable(),
  /** Small structured digest of the raw payload for the details view. */
  details: z.array(z.object({ key: z.string(), value: z.string() })),
  provenance: EnergyProvenanceSchema,
});
export type LogEventDto = z.infer<typeof LogEventDtoSchema>;

export const LogsResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  items: z.array(LogEventDtoSchema),
  nextCursor: z.string().nullable(),
  /** Total rows matching the filters within the range (bounded count). */
  total: z.number().nullable().optional(),
});
export type LogsResponse = z.infer<typeof LogsResponseSchema>;

/** Filter options derived from the user's OWN stored archive. */
export const LogsMetaResponseSchema = z.object({
  categories: z.array(z.object({ category: z.string(), count: z.number() })),
  titles: z.array(z.object({ title: z.string(), count: z.number() })),
  totalLogs: z.number(),
  oldestAt: z.number().nullable(),
});
export type LogsMetaResponse = z.infer<typeof LogsMetaResponseSchema>;

export const LogExportFormatSchema = z.enum(["csv", "json"]);
export type LogExportFormat = z.infer<typeof LogExportFormatSchema>;

