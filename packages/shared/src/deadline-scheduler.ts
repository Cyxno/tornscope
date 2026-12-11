/**
 * TornScope deadline-aware scheduling (2.10.2).
 *
 * Pure, deterministic reconciliation of a FRESH Torn observation against the
 * persisted deadline schedule. No clock, no network, no database: the worker
 * owns persistence, this module owns correctness.
 *
 * WHY THIS EXISTS
 * ---------------
 * Before 2.10.2 a travel heads-up was evaluated only when a generic 120s
 * notification tick happened to run while the flight was inside its T-N
 * window. A T-2 warning therefore had a ~2 minute window that could be
 * skipped entirely by the throttle, and no worker restart could recover a
 * missed deadline because nothing was persisted. Timer transitions were
 * computed but never delivered.
 *
 * This module schedules IMPORTANT FUTURE DEADLINES against the observed
 * landing timestamp, persists them as a plain JSON value in the existing
 * `NotificationState.systemState` column (no migration), and reconciles them
 * on every evaluation. A deadline is either DUE (deliver now), FUTURE (wake
 * at its desiredDeliveryAt), or INVALID (flight changed / cancelled / expired
 * — cancel without notifying).
 *
 * HONESTY RULES
 * -------------
 * - A missed deadline NEVER produces a late heads-up. A warning that says
 *   "lands in 2 minutes" after the flight landed is a lie; it is cancelled.
 * - An API failure is represented by `null` observation: the caller keeps the
 *   previous schedule untouched, so no landing is fabricated.
 * - 2.13.3: the Torn /user travel selection DOES carry `destination`
 *   (target country outbound, "Torn" while returning), threaded through
 *   `LiveTimerState.travelDestination` and persisted on each deadline so
 *   warning copy can name the landing place ("Landing in UAE in 2
 *   minutes") across restarts. The flight identity stays the landing
 *   timestamp: same-timestamp destination swaps remain indistinguishable
 *   by design, which prevents duplicate scheduling. A changed landing
 *   timestamp is still the flight-change signal.
 * - Worker restarts are safe: the schedule is persisted, so a due deadline is
 *   delivered on the first tick after recovery (within its usefulness window).
 */

import type { LiveTimerState } from "./notifications.js";

/* -------------------------------------------------------------------------- */
/* Travel thresholds                                                          */
/* -------------------------------------------------------------------------- */

/** Independently configurable travel warning thresholds (minutes). */
export const TRAVEL_THRESHOLDS = [10, 5, 2] as const;
export type TravelThreshold = (typeof TRAVEL_THRESHOLDS)[number];

/** Notification type id for each pre-landing threshold. */
export const TRAVEL_THRESHOLD_TYPES: Record<TravelThreshold, string> = {
  10: "travel_landing_10m",
  5: "travel_landing_5m",
  2: "travel_landing_2m",
};

/** Actual landing is a distinct event, never a pre-landing warning. */
export const TRAVEL_LANDED_TYPE = "travel_landed";

/**
 * Desired delivery instant for a threshold: `landsAt - minutes*60`.
 * Landing itself is delivered at `landsAt` (observed through the timer
 * transition path), NOT as a deadline — a scheduled "landing" push before the
 * fact is observed would be a fabrication. This constant documents that.
 */
export function travelDeadlineAt(landsAt: number, minutes: TravelThreshold): number {
  return landsAt - minutes * 60;
}

/**
 * A warning is only useful while the flight has not landed and the remaining
 * time is still close to its advertised window. Slightly-late scheduler
 * execution must be tolerated: the scheduler tick is 60 s, so a deadline can
 * be evaluated up to one tick late. We allow a floor of 90 s (one tick +
 * jitter) and at most half the advertised window, so a T-10 warning never
 * arrives at T-1 claiming "about 10 minutes". A missed deadline is cancelled,
 * never delivered as a lie.
 */
export const TRAVEL_LATE_TOLERANCE_SECONDS = 90;

export function travelLateToleranceSeconds(minutes: TravelThreshold): number {
  return Math.max(TRAVEL_LATE_TOLERANCE_SECONDS, Math.min(Math.floor(minutes * 60 / 2), 120));
}

/* -------------------------------------------------------------------------- */
/* Persisted schedule                                                         */
/* -------------------------------------------------------------------------- */

/** One persisted future deadline. */
export interface ScheduledDeadline {
  /** Stable identity — also the NotificationEvent dedupeKey. */
  eventKey: string;
  /** Canonical notification type id. */
  type: string;
  /** Underlying fact timestamp (epoch sec): the observed landing instant. */
  sourceAt: number;
  /** Desired delivery instant (epoch sec). */
  desiredDeliveryAt: number;
  /** Never deliver after this instant (epoch sec). */
  expiresAt: number;
  /** Which flight this deadline belongs to (the observed landsAt). */
  flightId: number;
  /** Threshold in minutes, or null for actual landing. */
  thresholdMinutes: TravelThreshold | null;
  /**
   * 2.13.3: landing destination observed for this flight ("UAE", "Torn",
   * …), persisted so warning copy survives restarts and fetch failures.
   * Optional: schedules persisted before 2.13.3 have no destination and
   * compose the honest generic wording.
   */
  destination?: string | null;
}

/** Persisted state slice stored in NotificationState.systemState. */
export interface TravelScheduleState {
  /** Schema version for forward-compatible reads. */
  version: 2;
  /** Observed landing timestamp of the tracked flight. null = no flight. */
  flightId: number | null;
  /** Deadlines not yet resolved. */
  pending: ScheduledDeadline[];
  /**
   * 2.10.2 (F12 fix): deadlines that became DUE on a tick where no future
   * deadline was persisted (e.g. a flight first observed already inside its
   * T-2 window). Kept for ONE tick so `hasDueTravelDeadline()` can force an
   * evaluation after a worker restart / scheduler delay. These are NOT
   * re-armed for delivery — `resolved` retires them on the next reconcile.
   * `parseTravelSchedule()` defaults it to `[]` for older persisted state.
   */
  armedDue: ScheduledDeadline[];
  /** Resolved/cancelled keys (bounded, for restart-safe diagnostics). */
  resolved: Array<{ eventKey: string; outcome: string; atSec: number }>;
}

export const TRAVEL_SCHEDULE_KEY = "travelDeadlines";

export function emptyTravelSchedule(): TravelScheduleState {
  return { version: 2, flightId: null, pending: [], armedDue: [], resolved: [] };
}

function validDeadline(d: unknown): d is ScheduledDeadline {
  return !!d &&
    typeof (d as ScheduledDeadline).eventKey === "string" &&
    typeof (d as ScheduledDeadline).type === "string" &&
    Number.isFinite((d as ScheduledDeadline).sourceAt) &&
    Number.isFinite((d as ScheduledDeadline).desiredDeliveryAt) &&
    Number.isFinite((d as ScheduledDeadline).expiresAt) &&
    Number.isFinite((d as ScheduledDeadline).flightId) &&
    ((d as ScheduledDeadline).thresholdMinutes === null ||
      TRAVEL_THRESHOLDS.includes((d as ScheduledDeadline).thresholdMinutes as TravelThreshold)) &&
    ((d as ScheduledDeadline).destination === undefined ||
      (d as ScheduledDeadline).destination === null ||
      typeof (d as ScheduledDeadline).destination === "string");
}

/** Tolerate missing/legacy/malformed persisted values without throwing. */
export function parseTravelSchedule(raw: unknown): TravelScheduleState {
  if (!raw || typeof raw !== "object") return emptyTravelSchedule();
  const v = raw as Partial<TravelScheduleState>;
  if (v.version !== 2) return emptyTravelSchedule();
  const pending = Array.isArray(v.pending) ? v.pending.filter(validDeadline) : [];
  const armedDue = Array.isArray(v.armedDue) ? v.armedDue.filter(validDeadline) : [];
  const resolved = Array.isArray(v.resolved)
    ? v.resolved
        .filter(
          (r): r is { eventKey: string; outcome: string; atSec: number } =>
            !!r && typeof r.eventKey === "string" && typeof r.outcome === "string" && Number.isFinite(r.atSec)
        )
        .slice(-40)
    : [];
  return {
    version: 2,
    flightId: typeof v.flightId === "number" && Number.isFinite(v.flightId) ? v.flightId : null,
    pending,
    armedDue,
    resolved,
  };
}

/* -------------------------------------------------------------------------- */
/* Reconciliation                                                             */
/* -------------------------------------------------------------------------- */

export interface DeadlineReconcileInput {
  /** Fresh observation, or null when the Torn API call failed. */
  observation: Pick<LiveTimerState, "travelLandsAt" | "travelDestination"> | null;
  /** Current epoch seconds. */
  nowSec: number;
  /** Persisted schedule from the previous evaluation. */
  previous: TravelScheduleState;
  /** Which thresholds the user enabled (from typeConfig / toggles). */
  enabledThresholds: ReadonlyArray<TravelThreshold>;
  /** Whether the actual-landing notification is enabled. */
  landingEnabled: boolean;
}

export interface DueDeadline {
  deadline: ScheduledDeadline;
  /** Title/body are composed centrally by notification-compose.ts. */
}

export interface DeadlineReconcileResult {
  /** Deadlines whose desired instant has arrived and are still useful. */
  due: ScheduledDeadline[];
  /** Deadlines that were cancelled (flight change, landing, cancellation,
   *  expiry, or a threshold the user disabled). */
  cancelled: Array<{ eventKey: string; reason: "flight_changed" | "flight_landed" | "flight_cancelled" | "expired" | "threshold_disabled" }>;
  /** The schedule to persist. */
  next: TravelScheduleState;
  /** Soonest future delivery instant, or null. Drives bounded polling. */
  nextWakeAtSec: number | null;
  /** Counters for diagnostics (machine-readable). */
  stats: { scheduled: number; due: number; cancelled: number; expired: number };
}

function deadlineKey(flightId: number, minutes: TravelThreshold): string {
  return `travel:${flightId}:T-${minutes}`;
}

/**
 * F17 fix (2.10.2): ONE canonical landing dedupe identity. The engine, the
 * cockpit cue (`today.ts`) and the docs all use `travel:landed:<landsAt>`;
 * the old `travel:<flightId>:landed` form here was a third, unused format.
 */
function landingKey(flightId: number): string {
  return `travel:landed:${flightId}`;
}

/**
 * Bounded usefulness window for a pre-landing warning.
 *
 * A warning that says "lands in about N minutes" is only honest while N is
 * still approximately true. We allow a small scheduler-late tolerance
 * (`TRAVEL_LATE_TOLERANCE_SECONDS`) past its desired instant and NEVER past
 * landing. A missed T-10 warning is therefore cancelled at T-9-ish instead of
 * being delivered as a lie at T-1.
 */
function warningExpiry(desiredAt: number, minutes: TravelThreshold): number {
  return desiredAt + travelLateToleranceSeconds(minutes);
}

/**
 * Reconcile the persisted schedule against a fresh observation.
 *
 * Ordering matters:
 *  1. API failure → return previous untouched (no fabrication, no cancellation).
 *  2. Flight changed/cancelled → invalidate ALL pending deadlines for the old
 *     flight, then schedule the new flight's deadlines from scratch.
 *  3. Expired/missed deadlines → cancel (never late).
 *  4. New thresholds crossed in this evaluation window → ALL become due.
 *  5. Persist the remaining future deadlines.
 */
export function reconcileTravelDeadlines(input: DeadlineReconcileInput): DeadlineReconcileResult {
  const { observation, nowSec, previous, enabledThresholds, landingEnabled } = input;
  const cancelled: DeadlineReconcileResult["cancelled"] = [];
  const resolved = [...previous.resolved];
  const record = (eventKey: string, outcome: string): void => {
    resolved.push({ eventKey, outcome, atSec: nowSec });
    if (resolved.length > 40) resolved.splice(0, resolved.length - 40);
  };
  /**
   * F7 fix (2.10.2): a deadline that was already DISPATCHED (or retired as
   * missed/expired) must never be offered again by a later tick. The pure
   * reconciler used to rely solely on the DB unique (userId, dedupeKey)
   * constraint, which produced a failed INSERT per threshold per tick.
   * `resolved` is bounded to the last 40 entries, and keys embed `landsAt`,
   * so a dropped entry can never collide with a different flight.
   */
  const terminalOutcomes = new Set([
    "due_dispatched_to_ingest",
    "cancelled_expired_missed_deadline",
    "cancelled_flight_landed",
    "cancelled_flight_cancelled",
  ]);
  const alreadyResolved = new Set(
    previous.resolved.filter((r) => terminalOutcomes.has(r.outcome)).map((r) => r.eventKey)
  );

  if (observation === null) {
    // API failure: keep the schedule. A future tick will re-reconcile. No
    // landing is inferred, no deadline is cancelled, no warning is fabricated.
    // 2.13.3 fix: a deadline that is DUE and still useful (inside its
    // tolerance window, before landing) still fires from the persisted
    // schedule. Before this fix a transient fetch failure exactly at the
    // due instant silently dropped the default-on T-2 warning — the next
    // good observation found it expired and cancelled it as missed.
    const stillValid = (d: ScheduledDeadline): boolean =>
      nowSec >= d.desiredDeliveryAt && nowSec <= d.expiresAt && nowSec < d.sourceAt && !alreadyResolved.has(d.eventKey);
    const due = [...previous.pending, ...previous.armedDue].filter(stillValid);
    // Dedupe by eventKey (armedDue mirrors just-due pending entries).
    const seen = new Set<string>();
    const uniqueDue = due.filter((d) => (seen.has(d.eventKey) ? false : (seen.add(d.eventKey), true)));
    for (const d of uniqueDue) record(d.eventKey, "due_dispatched_to_ingest");
    const dueKeys = new Set(uniqueDue.map((d) => d.eventKey));
    const stillPending = previous.pending.filter((d) => !dueKeys.has(d.eventKey));
    const future = stillPending
      .filter((d) => d.desiredDeliveryAt > nowSec)
      .map((d) => d.desiredDeliveryAt);
    return {
      due: uniqueDue,
      cancelled,
      next: {
        ...previous,
        pending: stillPending,
        armedDue: uniqueDue,
        resolved,
      },
      nextWakeAtSec: future.length > 0 ? Math.min(...future) : null,
      stats: { scheduled: stillPending.length, due: uniqueDue.length, cancelled: 0, expired: 0 },
    };
  }

  const observedLandsAt = observation.travelLandsAt ?? null;
  const prevFlight = previous.flightId;
  // `fetchLiveTimers` reconstructs landsAt as `now + time_left`, so it drifts
  // by a few seconds between fetches. Without tolerance every observation
  // would look like a NEW flight: deadlines would be cancelled and re-keyed,
  // producing duplicate warnings. A drift within FLIGHT_IDENTITY_TOLERANCE_SECONDS
  // is the SAME flight — keep the original identity and its stable keys.
  // A materially different landing time (a real flight change / new flight)
  // invalidates everything; a null observation cancels.
  const sameFlight = typeof observedLandsAt === "number" && prevFlight !== null &&
    Math.abs(observedLandsAt - prevFlight) <= FLIGHT_IDENTITY_TOLERANCE_SECONDS;
  const landsAt = sameFlight ? prevFlight : observedLandsAt;
  const flightChanged = prevFlight !== null && landsAt !== null && landsAt !== prevFlight;
  // A observation with no active flight while a flight WAS tracked means the
  // trip ended. If its deadline has already passed, that is a normal LANDING
  // (obsolete warnings are retired, the actual landing event is emitted by the
  // timer-transition path). If the deadline was still well in the future, the
  // flight was CANCELLED/aborted — either way no misleading warning is sent.
  const flightEnded = prevFlight !== null && landsAt === null;
  const flightCancelled = flightEnded && typeof prevFlight === "number" && prevFlight > nowSec + FLIGHT_IDENTITY_TOLERANCE_SECONDS;
  const outcome = flightCancelled ? "cancelled_flight_cancelled" : flightEnded ? "cancelled_flight_landed" : "cancelled_flight_changed";

  if (flightChanged || flightEnded) {
    for (const d of previous.pending) {
      cancelled.push({
        eventKey: d.eventKey,
        reason: flightCancelled ? "flight_cancelled" : flightEnded ? "flight_landed" : "flight_changed",
      });
      record(d.eventKey, outcome);
    }
  }

  // Deadlines disabled by the user since scheduling are dropped, not fired.
  const kept: ScheduledDeadline[] = [];
  for (const d of previous.pending) {
    if (cancelled.some((c) => c.eventKey === d.eventKey)) continue;
    if (d.thresholdMinutes !== null && !enabledThresholds.includes(d.thresholdMinutes)) {
      cancelled.push({ eventKey: d.eventKey, reason: "threshold_disabled" });
      record(d.eventKey, "cancelled_threshold_disabled");
      continue;
    }
    if (d.thresholdMinutes === null && !landingEnabled) {
      cancelled.push({ eventKey: d.eventKey, reason: "threshold_disabled" });
      record(d.eventKey, "cancelled_landing_disabled");
      continue;
    }
    kept.push(d);
  }

  // 2.13.3: refresh the destination on still-pending deadlines of the SAME
  // flight when a fresh observation provides one (e.g. a schedule persisted
  // by an older build, or a flight first observed without the selection).
  if (typeof observation.travelDestination === "string" && observation.travelDestination.trim() !== "") {
    for (const d of kept) {
      if (!d.destination) d.destination = observation.travelDestination;
    }
  }

  const due: ScheduledDeadline[] = [];
  const stillPending: ScheduledDeadline[] = [];
  const armedDue: ScheduledDeadline[] = [];
  let expiredCount = 0;
  for (const d of kept) {
    // F7: skip a deadline whose stable key was already dispatched/retired on
    // a previous tick instead of re-offering it (and provoking a P2002).
    if (alreadyResolved.has(d.eventKey)) continue;
    if (nowSec > d.expiresAt || (d.thresholdMinutes !== null && nowSec >= d.sourceAt)) {
      // Missed deadline: never emit a misleading late heads-up.
      cancelled.push({ eventKey: d.eventKey, reason: "expired" });
      record(d.eventKey, "cancelled_expired_missed_deadline");
      expiredCount += 1;
      continue;
    }
    if (nowSec >= d.desiredDeliveryAt) {
      due.push(d);
      // F12 fix (2.10.2): keep the just-due deadline as an ARMED marker for
      // one tick so `hasDueTravelDeadline()` can force a tick even when the
      // fact was first observed already inside its T-N window. It is NOT put
      // back into `pending` (never re-armed for delivery) and `alreadyResolved`
      // retires it on the next reconcile, so no second delivery is possible.
      armedDue.push(d);
      record(d.eventKey, "due_dispatched_to_ingest");
    } else {
      stillPending.push(d);
    }
  }

  // Schedule the CURRENT flight. A fresh observation with a new/changed
  // landing timestamp opens a new flight identity. Thresholds already passed
  // in this same evaluation window become due immediately (multiple
  // thresholds crossed at once are all handled, not just the earliest).
  let scheduledCount = 0;
  if (typeof landsAt === "number" && landsAt > nowSec) {
    // Keys already resolved as DUE in this reconcile must NOT be re-scheduled
    // (that would emit the same stable identity twice in one window). The
    // engine's unique (userId, dedupeKey) constraint would collapse it, but
    // the reconciler should be correct on its own.
    const known = new Set([
      ...stillPending.map((d) => d.eventKey),
      ...due.map((d) => d.eventKey),
      ...alreadyResolved,
    ]);
    for (const minutes of TRAVEL_THRESHOLDS) {
      if (!enabledThresholds.includes(minutes)) continue;
      const key = deadlineKey(landsAt, minutes);
      if (known.has(key)) continue;
      const desiredAt = travelDeadlineAt(landsAt, minutes);
      const expiresAt = Math.min(warningExpiry(desiredAt, minutes), landsAt);
      const d: ScheduledDeadline = {
        eventKey: key,
        type: TRAVEL_THRESHOLD_TYPES[minutes],
        sourceAt: landsAt,
        desiredDeliveryAt: desiredAt,
        expiresAt,
        flightId: landsAt,
        thresholdMinutes: minutes,
        // 2.13.3: persist the observed landing destination with the
        // deadline so warning copy names it even after a restart or a
        // failed fetch at the due instant. Sanitized at composition time.
        destination: observation.travelDestination ?? null,
      };
      scheduledCount += 1;
      if (nowSec > expiresAt || nowSec >= landsAt) {
        record(key, "skipped_already_expired");
        continue;
      }
      if (nowSec >= desiredAt) {
        due.push(d);
        // F12: a flight first observed already inside its T-N window has no
        // earlier tick to persist a future deadline. Arm it for one tick so
        // the throttle bypass and worker-restart recovery still see it.
        armedDue.push(d);
        record(key, "due_dispatched_to_ingest");
      } else stillPending.push(d);
    }
  }

  // The ACTUAL LANDING event is not scheduled as a future push: it is emitted
  // by the timer-transition detector once the /user observation shows the
  // flight has landed. Its stable identity is documented here so the two
  // paths can never collide.
  void landingKey;
  void TRAVEL_LANDED_TYPE;

  const future = stillPending.map((d) => d.desiredDeliveryAt).filter((t) => t > nowSec);
  return {
    due,
    cancelled,
    next: {
      version: 2,
      flightId: typeof landsAt === "number" ? landsAt : null,
      pending: stillPending,
      armedDue,
      resolved,
    },
    nextWakeAtSec: future.length > 0 ? Math.min(...future) : null,
    stats: {
      scheduled: stillPending.length + scheduledCount,
      due: due.length,
      cancelled: cancelled.length,
      expired: expiredCount,
    },
  };
}

/** Stable identity of the actual-landing event for one flight. */
export function travelLandedEventKey(landsAt: number): string {
  return landingKey(landsAt);
}

/* -------------------------------------------------------------------------- */
/* Bounded polling                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Two observations of the same flight whose reconstructed landing instants
 * differ by no more than this are treated as ONE flight. `time_left` is an
 * integer number of seconds and fetch latency shifts `now`, so small drift is
 * expected; a larger jump means the flight was changed or a new one started.
 */
export const FLIGHT_IDENTITY_TOLERANCE_SECONDS = 90;

/** Never wake more often than this, even when several deadlines are near. */
export const MIN_POLL_SECONDS = 20;
/** Never sleep longer than this while a deadline is pending. */
export const MAX_POLL_SECONDS = 600;

/**
 * Bounded next-eligible instant: clamps a desired deadline wake into the
 * scheduler's safe polling window. Respects the Torn API rate limit by never
 * returning a sub-MIN_POLL_SECONDS interval, and never lets a pending
 * deadline fall outside MAX_POLL_SECONDS of observation.
 */
export function boundedNextWake(nowSec: number, desiredAtSec: number | null): number {
  if (desiredAtSec === null) return nowSec + MAX_POLL_SECONDS;
  if (desiredAtSec <= nowSec) return nowSec + MIN_POLL_SECONDS;
  const delta = desiredAtSec - nowSec;
  if (delta < MIN_POLL_SECONDS) return nowSec + MIN_POLL_SECONDS;
  return nowSec + Math.min(delta, MAX_POLL_SECONDS);
}
