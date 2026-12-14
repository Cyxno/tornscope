/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* Date range                                                                 */
/* -------------------------------------------------------------------------- */

export const DATE_RANGE_PRESETS = [
  "today",
  "1d",
  "7d",
  "14d",
  "30d",
  "90d",
  "this_month",
  "prev_month",
  "this_year",
  "all",
  "custom",
] as const;

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

export const DateRangeSchema = z.object({
  preset: z.enum(DATE_RANGE_PRESETS).default("30d"),
  // ≤ 2100-01-01: absurd epochs (1e300 etc.) must be a clean 400, never an
  // Invalid Date bubbling into a 500. from>to resolves to an empty window.
  from: z.coerce.number().int().positive().max(4102444800).optional(),
  to: z.coerce.number().int().positive().max(4102444800).optional(),
});
export type DateRangeInput = z.infer<typeof DateRangeSchema>;

export interface DateRange {
  from: number; // unix seconds (inclusive)
  to: number; // unix seconds (inclusive)
}

function startOfDayUtc(tsSeconds: number): number {
  const d = new Date(tsSeconds * 1000);
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000);
}

/**
 * Resolve a date range input to concrete UTC bounds.
 * `now` is injectable for tests. All boundaries are unix seconds.
 */
export function resolveDateRange(input: DateRangeInput, now: number = Math.floor(Date.now() / 1000)): DateRange {
  const startOfToday = startOfDayUtc(now);
  const endOfToday = startOfToday + 86_399;

  switch (input.preset) {
    case "today":
    case "1d":
      return { from: startOfToday, to: endOfToday };
    case "7d":
      return { from: startOfToday - 6 * 86_400, to: endOfToday };
    case "14d":
      return { from: startOfToday - 13 * 86_400, to: endOfToday };
    case "30d":
      return { from: startOfToday - 29 * 86_400, to: endOfToday };
    case "90d":
      return { from: startOfToday - 89 * 86_400, to: endOfToday };
    case "this_month": {
      const d = new Date(now * 1000);
      return { from: Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000), to: endOfToday };
    }
    case "prev_month": {
      const d = new Date(now * 1000);
      const first = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1) / 1000);
      return { from: first, to: Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000) - 1 };
    }
    case "this_year": {
      const d = new Date(now * 1000);
      return { from: Math.floor(Date.UTC(d.getUTCFullYear(), 0, 1) / 1000), to: endOfToday };
    }
    case "all":
      return { from: 0, to: endOfToday };
    case "custom": {
      if (input.from === undefined) {
        return { from: startOfToday - 29 * 86_400, to: endOfToday };
      }
      return { from: input.from, to: Math.min(input.to ?? endOfToday, endOfToday) };
    }
  }
}

export interface PreviousWindow {
  from: number;
  to: number;
  label: string;
}

/**
 * The baseline window a selected range compares against (A-01 PoP engine).
 *
 * Trailing/custom presets compare against the equal-duration window
 * immediately before the current one. Calendar presets compare against
 * the previous equivalent calendar period (this_month → last full month,
 * this_year → last full year). `all` has no baseline by definition.
 * Returns null when no meaningful previous window exists (e.g. `all`, or
 * a custom range starting at epoch 0) — callers must render comparisons
 * as unavailable, never fabricate a baseline.
 */
export function resolvePreviousWindow(
  resolved: DateRange,
  preset: DateRangePreset,
  now: number = Math.floor(Date.now() / 1000),
): PreviousWindow | null {
  const d = new Date(now * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  switch (preset) {
    case "all":
      return null;
    case "this_month":
      return {
        from: Math.floor(Date.UTC(y, m - 1, 1) / 1000),
        to: Math.floor(Date.UTC(y, m, 1) / 1000) - 1,
        label: "Last Month",
      };
    case "prev_month":
      return {
        from: Math.floor(Date.UTC(y, m - 2, 1) / 1000),
        to: Math.floor(Date.UTC(y, m - 1, 1) / 1000) - 1,
        label: "Month Before Last",
      };
    case "this_year":
      return {
        from: Math.floor(Date.UTC(y - 1, 0, 1) / 1000),
        to: Math.floor(Date.UTC(y, 0, 1) / 1000) - 1,
        label: "Last Year",
      };
    case "today":
    case "1d": {
      const startOfToday = startOfDayUtc(now);
      return { from: startOfToday - 86_400, to: startOfToday - 1, label: "Yesterday" };
    }
    default: {
      const len = resolved.to - resolved.from;
      if (len < 0 || resolved.from <= 0) return null;
      const from = resolved.from - len - 1;
      if (from < 0) return null;
      return { from, to: resolved.from - 1, label: "Previous period" };
    }
  }
}

/**
 * Short human label for a range preset, used to prefix KPI labels so they
 * always match the selected period ("7D income", "This Year networth change").
 */
export function periodLabel(preset: DateRangePreset): string {
  switch (preset) {
    case "today":
      return "Today";
    case "1d":
      return "1D";
    case "7d":
      return "7D";
    case "14d":
      return "14D";
    case "30d":
      return "30D";
    case "90d":
      return "90D";
    case "this_month":
      return "This Month";
    case "prev_month":
      return "Last Month";
    case "this_year":
      return "This Year";
    case "all":
      return "All";
    case "custom":
      return "Custom";
  }
}

/**
 * Pick a chart bucketing interval appropriate for the range span.
 * Automatic sensible interval selection (hour/day/week/month).
 */
export function autoInterval(range: DateRange): "hour" | "day" | "week" | "month" {
  const spanDays = Math.max(0, (range.to - range.from) / 86_400);
  if (spanDays <= 2) return "hour";
  if (spanDays <= 92) return "day";
  if (spanDays <= 366) return "week";
  return "month";
}

/* -------------------------------------------------------------------------- */
/* Pagination                                                                 */
/* -------------------------------------------------------------------------- */

export const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(256).optional(),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

/* -------------------------------------------------------------------------- */
/* Provenance-aware values                                                    */
/* -------------------------------------------------------------------------- */

export const ProvenanceSchema = z.enum(["exact", "derived", "estimated"]);

/**
 * Data-quality state for a displayed figure. The UI must never show a
 * misleading $0:
 * - ok           confirmed value ($0 really is zero)
 * - unavailable  not computable from collected data ("—")
 * - importing    the historical backfill is still running
 * - incomplete   parser coverage insufficient; value may change on re-import
 */
export const KpiAvailabilitySchema = z.enum(["ok", "unavailable", "importing", "incomplete"]);
export type KpiAvailability = z.infer<typeof KpiAvailabilitySchema>;

/* -------------------------------------------------------------------------- */
/* Data confidence (v0.2) — dataset-level trustworthiness                      */
/* -------------------------------------------------------------------------- */

export const DataConfidenceSchema = z.enum(["complete", "partial", "stale_permission", "unavailable"]);
export type DataConfidenceDto = z.infer<typeof DataConfidenceSchema>;

export const ConfidenceReasonSchema = z.enum([
  "missing_permission",
  "historical_permission_lost",
  "never_synced",
  "backfill_in_progress",
  "sync_incomplete",
  "sync_error",
  "range_before_coverage",
  "source_unavailable",
  "day_in_progress",
  "week_in_progress",
      "analysis_truncated",
]);
export type ConfidenceReasonDto = z.infer<typeof ConfidenceReasonSchema>;

/**
 * Known coverage window (unix seconds). Boundaries are exposed only when the
 * system truly knows them; hasKnownGaps is true only for provable gaps.
 */
export const ConfidenceCoverageSchema = z.object({
  from: z.number().nullable(),
  to: z.number().nullable(),
  hasKnownGaps: z.boolean(),
});
export type ConfidenceCoverageDto = z.infer<typeof ConfidenceCoverageSchema>;

/**
 * Dataset-level confidence metadata, derived centrally from real system
 * state (capabilities + sync state + coverage). Compact by design: one block
 * per dataset, never per numeric field. See docs/DATA-CONFIDENCE.md.
 */
export const DataConfidenceMetaSchema = z.object({
  confidence: DataConfidenceSchema,
  /** Machine-readable why-code; the UI maps it to localized copy. */
  reason: ConfidenceReasonSchema.nullable(),
  /** Backing resource's last successful refresh (unix seconds). */
  lastRefreshedAt: z.number().nullable(),
  coverage: ConfidenceCoverageSchema,
});
export type DataConfidenceMetaDto = z.infer<typeof DataConfidenceMetaSchema>;

