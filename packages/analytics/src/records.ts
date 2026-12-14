/**
 * Personal Records consolidation (C-01, Decision 3).
 *
 * ONE engine over the incumbent detectors — definitions, thresholds and
 * gates are preserved verbatim by delegating to them:
 * - financial extremes: `buildFinancialRecords` (economy-intelligence)
 * - training bests: `buildTrainingIntelligence` records (its loop is
 *   now-independent: records span ALL sessions passed in)
 * - drug good-streak: `buildDrugStreak` (full-history semantics)
 * - Torn-reported high-water counters (killstreak_best / largest_mug):
 *   read from the latest personalstats snapshot, labelled as Torn's own
 *   counters, never recomputed.
 *
 * Every record family carries an explicit window descriptor. A record
 * computed over a bounded gather is captioned with the window actually
 * covered — all-time claims require all-time inputs (the gather in
 * `gatherRecordsFacts` provides them; the legacy 92d Economy gather bug
 * is fixed at its source, not papered over here).
 */
import { buildFinancialRecords, type FinancialRecords } from "./economy-intelligence.js";
import { startOfDay } from "./series.js";
import { buildTrainingIntelligence, type TrainingRecord } from "./training-intelligence.js";
import { buildDrugStreak, type DrugStreakInfo } from "./drugs.js";
import type { MoneyEventLike } from "./money.js";
import type { NetworthSnapshotFields } from "./networth.js";
import type { TravelTripLike } from "./travel.js";
import type { TrainingSession } from "./progression.js";

export interface RecordsWindow {
  kind: "all_time" | "coverage" | "period";
  /** Window start (unix seconds); null when no data exists in the window. */
  from: number | null;
  to: number | null;
  label: string;
  /** AUD-09 (M1 review): the underlying read was bounded (newest 3 years /
   *  per-family row caps), so older stored history is NOT covered even
   *  though the window kind is all_time-shaped. Consumers must not claim
   *  complete history when this is true. */
  truncated?: boolean;
}

export interface TornHighWater {
  value: number;
  /** Latest personalstats snapshot time the counter was read at. */
  at: number | null;
  provenance: "exact";
  source: "torn_counter";
}

export interface PersonalRecordsInput {
  networthSnapshots: readonly NetworthSnapshotFields[];
  moneyEvents: readonly MoneyEventLike[];
  travelTrips: readonly TravelTripLike[];
  /** All drug uses (any drug), for the overall good-streak. */
  drugEvents: readonly { occurredAt: number; outcome: string }[];
  sessions: readonly TrainingSession[];
  /** Torn-reported high-water counters from the latest stats snapshot. */
  counters: { killstreakBest: number | null; largestMug: number | null; at: number | null };
  /** Optional period slice: period records reuse the same definitions over
   *  only the rows inside [from, to]. */
  period?: { from: number; to: number; label: string };
  /** AUD-09: true when the fact gather bounded any family (row cap or the
   *  trailing-3-year window), so "all-time" records cover only the newest
   *  slice of stored history. Set by the database gather; direct callers
   *  with complete inputs leave it undefined (= not truncated). */
  truncated?: boolean;
}

export interface PersonalRecords {
  /** Window the all-time financial records were computed over. */
  financialWindow: RecordsWindow;
  financial: FinancialRecords;
  /** Period-slice financial records (same definitions, window-filtered). */
  periodFinancial: { window: RecordsWindow; records: FinancialRecords } | null;
  training: {
    window: RecordsWindow;
    provenance: "inferred";
    bestGainPerEnergyDay: TrainingRecord | null;
    bestStatGainDay: TrainingRecord | null;
    bestWeek: TrainingRecord | null;
  };
  streaks: {
    window: RecordsWindow;
    overall: DrugStreakInfo;
  };
  tornHighWaters: {
    killstreakBest: TornHighWater | null;
    largestMug: TornHighWater | null;
  };
}

function minMax(values: readonly number[]): { from: number | null; to: number | null } {
  if (values.length === 0) return { from: null, to: null };
  let from = Infinity;
  let to = -Infinity;
  for (const v of values) {
    if (v < from) from = v;
    if (v > to) to = v;
  }
  return { from, to };
}

/**
 * Extract Torn's own high-water counters from a personalstats JSON blob.
 * Defensive path walk (same paths as ACCOUNT_COUNTERS); non-numeric or
 * absent values yield null — never zero-filled.
 */
export function extractTornHighWaters(
  stats: unknown,
  at: number | null,
): { killstreakBest: TornHighWater | null; largestMug: TornHighWater | null } {
  const walk = (path: readonly string[]): number | null => {
    let cur: unknown = stats;
    for (const key of path) {
      if (cur === null || typeof cur !== "object") return null;
      cur = (cur as Record<string, unknown>)[key];
    }
    return typeof cur === "number" && Number.isFinite(cur) ? cur : null;
  };
  const killstreak = walk(["attacking", "killstreak", "best"]);
  const mug = walk(["attacking", "networth", "largest_mug"]);
  const wrap = (value: number | null): TornHighWater | null =>
    value === null ? null : { value, at, provenance: "exact", source: "torn_counter" };
  return { killstreakBest: wrap(killstreak), largestMug: wrap(mug) };
}

export function buildPersonalRecords(input: PersonalRecordsInput): PersonalRecords {
  const { networthSnapshots, moneyEvents, travelTrips, drugEvents, sessions, counters } = input;

  const financial = buildFinancialRecords({ networthSnapshots, moneyEvents, travelTrips });
  const finSpan = minMax([
    ...networthSnapshots.map((s) => s.capturedAt),
    ...moneyEvents.map((e) => e.occurredAt),
  ]);
  const boundedLabel = "Newest 3 years (bounded read — older history excluded)";
  const financialWindow: RecordsWindow = {
    kind: "all_time",
    from: finSpan.from,
    to: finSpan.to,
    label: input.truncated ? boundedLabel : "All stored history",
    ...(input.truncated ? { truncated: true } : {}),
  };

  let periodFinancial: PersonalRecords["periodFinancial"] = null;
  if (input.period) {
    const { from, to, label } = input.period;
    // M6: day-aggregated records bucket by UTC day — expand the slice to
    // whole UTC days so boundary days are full days (their `at` is the day
    // start, never before the period's first day).
    const dayFrom = startOfDay(from);
    const dayTo = startOfDay(to) + 86_400 - 1;
    const inPeriodSnaps = networthSnapshots.filter((s) => s.capturedAt >= from && s.capturedAt <= to);
    const periodRecords = buildFinancialRecords({
      networthSnapshots: inPeriodSnaps,
      moneyEvents: moneyEvents.filter((e) => e.occurredAt >= dayFrom && e.occurredAt <= dayTo),
      travelTrips: travelTrips.filter((t) => t.departedAt >= dayFrom && t.departedAt <= dayTo),
    });
    // Highest-growth needs the pre-period predecessor snapshot: the jump
    // INTO the first in-period snapshot counts (same definition, honest edge).
    const sortedSnaps = [...networthSnapshots].sort((a, b) => a.capturedAt - b.capturedAt);
    const firstIn = sortedSnaps.find((s) => s.capturedAt >= from);
    const predecessor = [...sortedSnaps].reverse().find((s) => s.capturedAt < from);
    if (firstIn && predecessor) {
      const growth = firstIn.total - predecessor.total;
      if (!periodRecords.highestDailyWealthGrowth || growth > periodRecords.highestDailyWealthGrowth.value) {
        periodRecords.highestDailyWealthGrowth = { value: growth, at: firstIn.capturedAt, provenance: "exact" };
      }
    }
    periodFinancial = {
      window: { kind: "period", from, to, label },
      records: periodRecords,
    };
  }

  const sessionSpan = minMax(sessions.map((s) => s.startedAt));
  const trainingNow = sessions.reduce((max, s) => Math.max(max, s.endedAt), 0);
  const training = buildTrainingIntelligence({
    now: trainingNow,
    sessions: [...sessions],
    energyCappedHours: [],
  });

  const overall = buildDrugStreak(drugEvents);
  const drugSpan = minMax(drugEvents.map((e) => e.occurredAt));

  const wrap = (value: number | null): TornHighWater | null =>
    value === null ? null : { value, at: counters.at, provenance: "exact", source: "torn_counter" as const };

  return {
    financialWindow,
    financial,
    periodFinancial,
    training: {
      window: { kind: "coverage", from: sessionSpan.from, to: sessionSpan.to, label: "Session history covered" },
      provenance: "inferred",
      bestGainPerEnergyDay: training.records.bestGainPerEnergyDay,
      bestStatGainDay: training.records.bestStatGainDay,
      bestWeek: training.records.bestWeek,
    },
    streaks: {
      window: {
        kind: "all_time",
        from: drugSpan.from,
        to: drugSpan.to,
        label: input.truncated ? boundedLabel : "All stored history",
        ...(input.truncated ? { truncated: true } : {}),
      },
      overall,
    },
    tornHighWaters: {
      killstreakBest: wrap(counters.killstreakBest),
      largestMug: wrap(counters.largestMug),
    },
  };
}
