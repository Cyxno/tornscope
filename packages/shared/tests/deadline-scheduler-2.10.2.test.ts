import { describe, expect, it } from "vitest";
import {
  reconcileTravelDeadlines,
  parseTravelSchedule,
  boundedNextWake,
  travelDeadlineAt,
  travelLateToleranceSeconds,
  TRAVEL_THRESHOLDS,
  TRAVEL_THRESHOLD_TYPES,
  emptyTravelSchedule,
  TRAVEL_LATE_TOLERANCE_SECONDS,
  FLIGHT_IDENTITY_TOLERANCE_SECONDS,
  MIN_POLL_SECONDS,
  MAX_POLL_SECONDS,
  type TravelThreshold,
  type TravelScheduleState,
  type ScheduledDeadline,
  type DeadlineReconcileInput,
} from "../src/deadline-scheduler.js";

/**
 * 2.10.2 deadline-aware travel scheduling — pure, deterministic tests.
 *
 * No clock, no network, no Date.now(): every instant is a fixed epoch second.
 * The scheduler's honesty rules under test:
 *  - a deadline is delivered at landsAt - minutes*60 and only while useful;
 *  - a missed deadline NEVER produces a late "lands in N minutes" lie;
 *  - a failed API call (observation === null) keeps the schedule untouched;
 *  - worker restarts recover from the persisted (JSON round-tripped) schedule;
 *  - each threshold fires at most once per flight.
 *
 * `due` idempotence (2.10.2 remediation, F7 fix): a deadline that has been
 * dispatched is recorded in `resolved` and MUST NOT be re-offered on a later
 * tick. The pure reconciler now enforces "each threshold fires at most once
 * per flight" on its own, without relying on the engine's unique
 * (userId, dedupeKey) constraint to absorb a failed INSERT per tick.
 *
 * A just-due deadline is persisted as an `armedDue` marker for ONE tick
 * (F12 fix) so a worker restart / scheduler delay still forces an evaluation
 * when a flight was first observed already inside its T-N window. It is never
 * put back into `pending` (never re-armed for delivery).
 */

const NOW = 1_750_000_000;
/** A flight whose T-10 / T-5 / T-2 windows are ALL still in the future at NOW. */
const LANDS_AT = NOW + 3600;
const ALL: TravelThreshold[] = [...TRAVEL_THRESHOLDS];

function key(landsAt: number, m: TravelThreshold): string {
  return `travel:${landsAt}:T-${m}`;
}

/** Distinct eventKeys from a due list (the engine dedupes by this key). */
function dueKeys(ds: ScheduledDeadline[]): string[] {
  return [...new Set(ds.map((d) => d.eventKey))];
}

function input(over: Partial<DeadlineReconcileInput> = {}): DeadlineReconcileInput {
  return {
    observation: { travelLandsAt: LANDS_AT },
    nowSec: NOW,
    previous: emptyTravelSchedule(),
    enabledThresholds: ALL,
    landingEnabled: true,
    ...over,
  };
}

/** Schedule the current flight from an empty state (all windows future). */
function scheduledFlight(landsAt = LANDS_AT, nowSec = NOW, enabled = ALL): TravelScheduleState {
  return reconcileTravelDeadlines(input({ observation: { travelLandsAt: landsAt }, nowSec, previous: emptyTravelSchedule(), enabledThresholds: enabled })).next;
}

describe("reconcileTravelDeadlines — scheduling T-10 / T-5 / T-2", () => {
  // 2.13.3: the observed destination is persisted ON each deadline so
  // warning copy names the landing place across restarts/fetch failures.
  it("persists travelDestination on scheduled deadlines (and round-trips it)", () => {
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: LANDS_AT, travelDestination: "UAE" } }));
    expect(r.next.pending).toHaveLength(3);
    expect(r.next.pending.every((d) => d.destination === "UAE")).toBe(true);
    const roundTripped = parseTravelSchedule(JSON.parse(JSON.stringify(r.next)));
    expect(roundTripped.pending.map((d) => d.destination)).toEqual(["UAE", "UAE", "UAE"]);
    // Returning home reports "Torn" — no hardcoded country handling.
    const home = reconcileTravelDeadlines(input({ observation: { travelLandsAt: LANDS_AT, travelDestination: "Torn" } }));
    expect(home.next.pending.every((d) => d.destination === "Torn")).toBe(true);
    // Unknown destination stays null → generic copy at composition time.
    const unknown = reconcileTravelDeadlines(input());
    expect(unknown.next.pending.every((d) => d.destination === null)).toBe(true);
  });

  it("refreshes a missing destination on pending deadlines of the same flight", () => {
    const first = reconcileTravelDeadlines(input()); // no destination observed yet
    const second = reconcileTravelDeadlines(input({
      observation: { travelLandsAt: LANDS_AT, travelDestination: "Canada" },
      previous: first.next,
      nowSec: NOW + 10,
    }));
    expect(second.next.pending.every((d) => d.destination === "Canada")).toBe(true);
  });

  it("schedules each threshold with the correct desiredDeliveryAt = landsAt - minutes*60", () => {
    for (const m of TRAVEL_THRESHOLDS) {
      const r = reconcileTravelDeadlines(input({ enabledThresholds: [m] }));
      expect(r.next.pending).toHaveLength(1);
      const d = r.next.pending[0]!;
      expect(d.desiredDeliveryAt).toBe(travelDeadlineAt(LANDS_AT, m));
      expect(d.desiredDeliveryAt).toBe(LANDS_AT - m * 60);
      expect(d.sourceAt).toBe(LANDS_AT);
      expect(d.flightId).toBe(LANDS_AT);
      expect(d.type).toBe(TRAVEL_THRESHOLD_TYPES[m]);
      expect(d.thresholdMinutes).toBe(m);
      // travelDeadlineAt is the single source of truth for the formula.
      expect(d.desiredDeliveryAt).toBe(travelDeadlineAt(LANDS_AT, m));
    }
  });

  it("uses a stable eventKey (flightId + threshold) that survives re-evaluation", () => {
    const first = reconcileTravelDeadlines(input({ enabledThresholds: [2] }));
    const again = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: first.next, nowSec: NOW + 1 }));
    expect(first.next.pending[0]!.eventKey).toBe(key(LANDS_AT, 2));
    expect(again.next.pending[0]!.eventKey).toBe(key(LANDS_AT, 2));
    // A different flight / different minute yields different keys.
    expect(key(LANDS_AT + 1, 2)).not.toBe(key(LANDS_AT, 2));
    expect(key(LANDS_AT, 5)).not.toBe(key(LANDS_AT, 2));
  });

  it("schedules all three (and only three) deadlines when all thresholds are enabled", () => {
    const r = reconcileTravelDeadlines(input());
    expect(r.next.pending).toHaveLength(3);
    expect(new Set(r.next.pending.map((d) => d.eventKey)).size).toBe(3);
    expect(r.next.pending.map((d) => d.eventKey).sort()).toEqual(
      [key(LANDS_AT, 10), key(LANDS_AT, 5), key(LANDS_AT, 2)].sort()
    );
    expect(r.due).toHaveLength(0); // nothing is due yet at NOW
    // The soonest future instant drives bounded polling.
    expect(r.nextWakeAtSec).toBe(travelDeadlineAt(LANDS_AT, 10));
  });
});

describe("reconcileTravelDeadlines — exact deadline boundary", () => {
  it("nowSec === desiredAt → the deadline is due", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, [2]);
    const exact = travelDeadlineAt(LANDS_AT, 2);
    const r = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: exact }));
    expect(dueKeys(r.due)).toContain(key(LANDS_AT, 2));
    expect(dueKeys(r.due)).toHaveLength(1);
    for (const d of r.due) {
      expect(d.desiredDeliveryAt).toBe(exact);
      expect(d.type).toBe("travel_landing_2m");
    }
  });

  it("nowSec === desiredAt - 1 → NOT due (still pending)", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, [2]);
    const justBefore = travelDeadlineAt(LANDS_AT, 2) - 1;
    const r = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: justBefore }));
    expect(r.due).toHaveLength(0); // no wrong-time notification
    expect(r.next.pending.map((d) => d.eventKey)).toEqual([key(LANDS_AT, 2)]);
  });

  it("every due deadline's desiredDeliveryAt is <= nowSec (never early)", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, [2]);
    const exact = travelDeadlineAt(LANDS_AT, 2);
    const r = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: exact }));
    for (const d of r.due) expect(d.desiredDeliveryAt).toBeLessThanOrEqual(exact);
  });
});

describe("reconcileTravelDeadlines — slightly late scheduler stays honest", () => {
  it("nowSec = desiredAt + 30s (within tolerance) → still due", () => {
    expect(travelLateToleranceSeconds(2)).toBeGreaterThan(30);
    expect(TRAVEL_LATE_TOLERANCE_SECONDS).toBeGreaterThan(30);
    const prev = scheduledFlight(LANDS_AT, NOW, [2]);
    const late = travelDeadlineAt(LANDS_AT, 2) + 30;
    const r = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: late }));
    expect(late).toBeLessThan(LANDS_AT); // flight has NOT landed yet
    expect(dueKeys(r.due)).toEqual([key(LANDS_AT, 2)]);
  });

  it("NEVER produces a late misleading warning after the flight has landed", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    // Reconcile exactly at (and after) the observed landing instant.
    for (const nowSec of [LANDS_AT, LANDS_AT + 1, LANDS_AT + 120]) {
      const r = reconcileTravelDeadlines(input({ previous: prev, nowSec }));
      expect(r.due, `no due at ${nowSec}`).toHaveLength(0);
      // Every stale pending deadline is cancelled as expired, never delivered.
      expect(r.cancelled.every((c) => c.reason === "expired")).toBe(true);
      expect(r.next.pending).toHaveLength(0);
    }
  });

  it("a persisted pending deadline whose expiresAt < nowSec is cancelled as expired, not due", () => {
    const expired: ScheduledDeadline = {
      eventKey: "travel:stale:T-2",
      type: "travel_landing_2m",
      sourceAt: LANDS_AT,
      desiredDeliveryAt: NOW - 500,
      expiresAt: NOW - 400, // already expired
      flightId: LANDS_AT,
      thresholdMinutes: 2,
    };
    const prev: TravelScheduleState = { version: 2, flightId: LANDS_AT, pending: [expired], armedDue: [], resolved: [] };
    const r = reconcileTravelDeadlines(input({ previous: prev }));
    expect(r.due).toHaveLength(0);
    expect(r.cancelled).toContainEqual({ eventKey: expired.eventKey, reason: "expired" });
    expect(r.stats.expired).toBe(1);
  });
});

/**
 * A persisted schedule whose THREE pending deadlines are all slightly late
 * (desiredAt a few seconds in the past) but still within their honesty window
 * (expiresAt in the future). This is the honest "multiple thresholds crossed
 * in ONE evaluation window" case: a scheduler that was a little late for all
 * of them. Constructed manually (not re-observed) so the deadlines genuinely
 * exist as persisted state that must all be delivered.
 */
function slightlyLateSchedule(nowSec: number, landsAt = LANDS_AT): TravelScheduleState {
  const mk = (m: TravelThreshold, desiredAt: number): ScheduledDeadline => ({
    eventKey: key(landsAt, m),
    type: TRAVEL_THRESHOLD_TYPES[m],
    sourceAt: landsAt,
    desiredDeliveryAt: desiredAt,
    expiresAt: nowSec + 60, // still within the honesty window
    flightId: landsAt,
    thresholdMinutes: m,
  });
  return {
    version: 2,
    flightId: landsAt,
    pending: [
      mk(10, nowSec - 30),
      mk(5, nowSec - 20),
      mk(2, nowSec - 10),
    ],
    armedDue: [],
    resolved: [],
  };
}

describe("reconcileTravelDeadlines — multiple thresholds in ONE evaluation window", () => {
  it("a slightly-late scheduler delivers ALL THREE persisted thresholds, each once", () => {
    // EVAL is long before landing, so the flight's real T-10/T-5/T-2 instants
    // are still FUTURE: only the three constructed (slightly-late) persisted
    // deadlines are crossed in this one evaluation window.
    const EVAL = NOW;
    const prev = slightlyLateSchedule(EVAL);
    const r = reconcileTravelDeadlines(input({ previous: prev, nowSec: EVAL }));
    const keys = dueKeys(r.due);
    expect(keys.sort()).toEqual([key(LANDS_AT, 10), key(LANDS_AT, 5), key(LANDS_AT, 2)].sort());
    expect(keys).toHaveLength(3);
    expect(r.due).toHaveLength(3); // no duplicate raw entries in this scenario
    for (const d of r.due) {
      expect(d.desiredDeliveryAt).toBeLessThanOrEqual(EVAL); // never early
      expect(d.expiresAt).toBeGreaterThan(EVAL); // still useful, not a lie
    }
    expect(r.stats.due).toBe(3);
    expect(r.cancelled).toHaveLength(0); // none dropped
    // 2.10.2 correctness: a deadline that has fired is RESOLVED, never
    // re-armed for the same flight. Re-scheduling it with the same stable
    // key would produce a SECOND notification for one threshold — exactly
    // the "each threshold fires at most once per flight" guarantee.
    expect(new Set(r.due.map((d) => d.eventKey)).size).toBe(3);
    expect(r.next.pending.some((d) => keys.includes(d.eventKey))).toBe(false);
    expect(r.next.resolved.filter((x) => x.outcome === "due_dispatched_to_ingest")).toHaveLength(3);
  });

  it("each due deadline carries the correct canonical type for its threshold", () => {
    const EVAL = NOW;
    const r = reconcileTravelDeadlines(input({ previous: slightlyLateSchedule(EVAL), nowSec: EVAL }));
    const byKey = new Map(r.due.map((d) => [d.eventKey, d]));
    expect(byKey.get(key(LANDS_AT, 10))!.type).toBe("travel_landing_10m");
    expect(byKey.get(key(LANDS_AT, 5))!.type).toBe("travel_landing_5m");
    expect(byKey.get(key(LANDS_AT, 2))!.type).toBe("travel_landing_2m");
  });
});

describe("reconcileTravelDeadlines — missed deadlines are NEVER delivered late (2.10.2 refinement)", () => {
  it("at landsAt - 60s with three persisted deadlines: only T-2 is due; T-10/T-5 cancelled expired", () => {
    // The persisted T-10 (desired L-600) and T-5 (desired L-300) are already
    // past their honesty window at L-60: delivering them would claim "about
    // 10/5 minutes" when only 1 minute remains — a lie. They are cancelled.
    // T-2 (desired L-120) is 60s late but within its 90s tolerance → due.
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ previous: prev, nowSec: LANDS_AT - 60 }));
    expect(dueKeys(r.due)).toEqual([key(LANDS_AT, 2)]);
    const cancelledMap = new Map(r.cancelled.map((c) => [c.eventKey, c.reason]));
    expect(cancelledMap.get(key(LANDS_AT, 10))).toBe("expired");
    expect(cancelledMap.get(key(LANDS_AT, 5))).toBe("expired");
    expect(r.stats.expired).toBe(2);
    // No misleading late T-10/T-5 is emitted under any key.
    for (const d of r.due) {
      expect(d.eventKey).not.toBe(key(LANDS_AT, 10));
      expect(d.eventKey).not.toBe(key(LANDS_AT, 5));
      expect(d.thresholdMinutes).toBe(2);
    }
  });

  it("a T-10 deadline already 400s past its desired instant is cancelled 'expired', never delivered", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const t10Desired = prev.pending.find((d) => d.thresholdMinutes === 10)!.desiredDeliveryAt;
    const late = t10Desired + 400;
    expect(late).toBeLessThan(LANDS_AT); // flight has NOT landed yet
    const r = reconcileTravelDeadlines(input({ previous: prev, nowSec: late }));
    expect(dueKeys(r.due)).not.toContain(key(LANDS_AT, 10));
    expect(r.cancelled).toContainEqual({ eventKey: key(LANDS_AT, 10), reason: "expired" });
    expect(r.stats.expired).toBeGreaterThanOrEqual(1);
  });
});

describe("reconcileTravelDeadlines — flight identity stabilization", () => {
  it("a small reconstructed-landsAt drift (L → L+3) is the SAME flight: no cancellation, stable keys", () => {
    // fetchLiveTimers rebuilds landsAt as now + time_left; it drifts a few
    // seconds per fetch. A drift within FLIGHT_IDENTITY_TOLERANCE_SECONDS must
    // NOT be mistaken for a new flight (which would cancel + re-key + dupe).
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const drifted = LANDS_AT + 3;
    expect(Math.abs(drifted - prev.flightId!)).toBeLessThanOrEqual(FLIGHT_IDENTITY_TOLERANCE_SECONDS);
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: drifted }, previous: prev }));
    expect(r.cancelled).toHaveLength(0);
    expect(r.due).toHaveLength(0);
    // The persisted flight identity and every stable eventKey are unchanged.
    expect(r.next.flightId).toBe(prev.flightId);
    expect(r.next.pending.map((d) => d.eventKey).sort()).toEqual(prev.pending.map((d) => d.eventKey).sort());
    expect(new Set(r.next.pending.map((d) => d.eventKey)).size).toBe(3);
    // A pending T-2 specifically keeps its key (the one most at risk).
    const t2 = scheduledFlight(LANDS_AT, NOW, [2]);
    const r2 = reconcileTravelDeadlines(input({ observation: { travelLandsAt: LANDS_AT + 3 }, previous: t2, enabledThresholds: [2] }));
    expect(r2.cancelled).toHaveLength(0);
    expect(r2.next.pending.map((d) => d.eventKey)).toEqual([key(LANDS_AT, 2)]);
    expect(r2.due).toHaveLength(0);
  });

  it("a materially larger jump (L → L+600) IS a flight change: cancelled + new keys", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const big = LANDS_AT + 600;
    expect(Math.abs(big - prev.flightId!)).toBeGreaterThan(FLIGHT_IDENTITY_TOLERANCE_SECONDS);
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: big }, previous: prev }));
    expect(r.cancelled).toHaveLength(prev.pending.length);
    expect(r.cancelled.every((c) => c.reason === "flight_changed")).toBe(true);
    expect(r.next.flightId).toBe(big);
    expect(r.next.pending.map((d) => d.eventKey).sort()).toEqual(
      [key(big, 10), key(big, 5), key(big, 2)].sort()
    );
    expect(dueKeys(r.due).some((k) => k.includes(`:${LANDS_AT}:`))).toBe(false);
  });

  it("a drift at the exact tolerance boundary (L → L+90) is still the same flight", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: LANDS_AT + FLIGHT_IDENTITY_TOLERANCE_SECONDS }, previous: prev }));
    expect(r.cancelled).toHaveLength(0);
    expect(r.next.flightId).toBe(prev.flightId);
  });

  it("just beyond the tolerance (L → L+91) is treated as a change", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: LANDS_AT + FLIGHT_IDENTITY_TOLERANCE_SECONDS + 1 }, previous: prev }));
    expect(r.cancelled.every((c) => c.reason === "flight_changed")).toBe(true);
    expect(r.next.flightId).toBe(LANDS_AT + FLIGHT_IDENTITY_TOLERANCE_SECONDS + 1);
  });
});

describe("reconcileTravelDeadlines — flight change / cancellation", () => {
  it("flight time changes (L1 → L2): old deadlines cancelled as flight_changed, new ones scheduled", () => {
    const L1 = LANDS_AT;
    const L2 = LANDS_AT + 600;
    const prev = scheduledFlight(L1, NOW, ALL);
    expect(prev.flightId).toBe(L1);
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: L2 }, previous: prev }));
    expect(r.cancelled).toHaveLength(prev.pending.length);
    expect(r.cancelled.every((c) => c.reason === "flight_changed")).toBe(true);
    for (const d of prev.pending) expect(r.cancelled.map((c) => c.eventKey)).toContain(d.eventKey);
    // New flight opens a fresh identity.
    expect(r.next.flightId).toBe(L2);
    expect(r.next.pending.map((d) => d.eventKey).sort()).toEqual(
      [key(L2, 10), key(L2, 5), key(L2, 2)].sort()
    );
    // No stale warning for the old flight leaks through.
    expect(dueKeys(r.due).some((k) => k.includes(`:${L1}:`))).toBe(false);
  });

  it("flight cancellation (travelLandsAt === null): cancelled as flight_cancelled, no due", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: null }, previous: prev }));
    expect(r.cancelled).toHaveLength(prev.pending.length);
    expect(r.cancelled.every((c) => c.reason === "flight_cancelled")).toBe(true);
    expect(r.due).toHaveLength(0);
    expect(r.next.flightId).toBeNull();
    expect(r.next.pending).toHaveLength(0);
  });
});

describe("reconcileTravelDeadlines — API failure (observation === null)", () => {
  it("returns the previous schedule UNCHANGED: no due, no cancelled, no fabricated landing", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ observation: null, previous: prev, nowSec: NOW + 100 }));
    expect(r.next).toEqual(prev); // deep-equal preserved, nothing dropped or rewritten
    expect(r.due).toHaveLength(0);
    expect(r.cancelled).toHaveLength(0);
    expect(r.stats.cancelled).toBe(0);
    expect(r.stats.due).toBe(0);
    expect(r.stats.expired).toBe(0);
    expect(r.next.flightId).toBe(LANDS_AT); // no landing inferred
    expect(r.next.pending).toHaveLength(3); // nothing dropped
    expect(r.nextWakeAtSec).toBe(travelDeadlineAt(LANDS_AT, 10)); // preserved
  });

  it("a failed fetch does not fabricate a landing even when the flight has 'just' landed", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ observation: null, previous: prev, nowSec: LANDS_AT + 10 }));
    expect(r.due).toHaveLength(0);
    expect(r.cancelled).toHaveLength(0);
    expect(r.next).toEqual(prev);
  });

  // 2.13.3 fix: a transient fetch failure exactly at the due instant must
  // not silently drop a still-useful persisted deadline (the next good
  // observation would find it expired and cancel it as missed).
  it("a DUE persisted deadline still fires on a failed fetch (within its usefulness window)", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const dueAt = travelDeadlineAt(LANDS_AT, 2) + 10; // inside T-2 tolerance, before landing
    const r = reconcileTravelDeadlines(input({ observation: null, previous: prev, nowSec: dueAt }));
    expect(r.due.map((d) => d.type)).toEqual(["travel_landing_2m"]);
    expect(r.cancelled).toHaveLength(0);
    expect(r.next.flightId).toBe(LANDS_AT);
    // The fired deadline is retired from pending and armed for one tick —
    // a later reconcile never re-offers it.
    expect(r.next.pending.map((d) => d.type).sort()).toEqual(["travel_landing_10m", "travel_landing_5m"]);
    const again = reconcileTravelDeadlines(input({ observation: null, previous: r.next, nowSec: dueAt + 5 }));
    expect(again.due).toHaveLength(0);
  });

  it("a missed persisted deadline does NOT fire late on a failed fetch", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    // Past the T-2 tolerance expiry (but before landing): never a late lie.
    const lateAt = travelDeadlineAt(LANDS_AT, 2) + 300;
    const r = reconcileTravelDeadlines(input({ observation: null, previous: prev, nowSec: lateAt }));
    expect(r.due).toHaveLength(0);
  });
});

describe("reconcileTravelDeadlines — already landed / no late warning", () => {
  it("flight already landed (landsAt <= nowSec): no new deadlines scheduled (never a late warning)", () => {
    for (const landsAt of [NOW - 10, NOW]) {
      const r = reconcileTravelDeadlines(input({ observation: { travelLandsAt: landsAt }, previous: emptyTravelSchedule() }));
      expect(r.due).toHaveLength(0);
      expect(r.next.pending).toHaveLength(0);
      expect(r.stats.scheduled).toBe(0);
    }
  });
});

describe("reconcileTravelDeadlines — threshold disabled by user", () => {
  it("drops deadlines for thresholds no longer enabled, reason threshold_disabled", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, ALL);
    const r = reconcileTravelDeadlines(input({ previous: prev, enabledThresholds: [2] }));
    const cancelledKeys = r.cancelled.map((c) => c.eventKey);
    expect(cancelledKeys).toContain(key(LANDS_AT, 10));
    expect(cancelledKeys).toContain(key(LANDS_AT, 5));
    expect(r.cancelled.every((c) => c.reason === "threshold_disabled")).toBe(true);
    // The still-enabled threshold survives; disabled ones are not fired.
    expect(r.next.pending.map((d) => d.eventKey)).toEqual([key(LANDS_AT, 2)]);
    expect(r.due).toHaveLength(0);
  });
});

describe("reconcileTravelDeadlines — worker restart persistence round-trip", () => {
  it("parseTravelSchedule(JSON.parse(JSON.stringify(schedule))) then reconcile later → still due/valid", () => {
    const persisted = scheduledFlight(LANDS_AT, NOW, ALL);
    const restored = parseTravelSchedule(JSON.parse(JSON.stringify(persisted)) as unknown);
    expect(restored.flightId).toBe(LANDS_AT);
    expect(restored.pending).toHaveLength(3);
    const t2 = travelDeadlineAt(LANDS_AT, 2);
    const r = reconcileTravelDeadlines(input({ previous: restored, nowSec: t2 }));
    // A recovered worker delivers on the first tick after recovery.
    expect(dueKeys(r.due)).toContain(key(LANDS_AT, 2));
    for (const d of r.due) expect(d.desiredDeliveryAt).toBeLessThanOrEqual(t2);
  });

  it("parseTravelSchedule tolerates null / malformed / legacy shapes without throwing", () => {
    const empty = emptyTravelSchedule();
    expect(parseTravelSchedule(null)).toEqual(empty);
    expect(parseTravelSchedule(undefined)).toEqual(empty);
    expect(parseTravelSchedule(42)).toEqual(empty);
    expect(parseTravelSchedule("junk")).toEqual(empty);
    // Wrong schema version → discarded, never trusted.
    expect(parseTravelSchedule({ version: 1, pending: [{ eventKey: "x" }] })).toEqual(empty);
    // Malformed fields → filtered out, valid shape preserved.
    const mixed = parseTravelSchedule({
      version: 2,
      flightId: "not-a-number",
      pending: [
        null,
        { eventKey: 7 }, // bad key
        { eventKey: "ok", type: "travel_landing_2m", sourceAt: 1, desiredDeliveryAt: 2, expiresAt: 3, flightId: 1, thresholdMinutes: 2 },
        { eventKey: "bad-threshold", type: "x", sourceAt: 1, desiredDeliveryAt: 2, expiresAt: 3, flightId: 1, thresholdMinutes: 99 },
      ],
      resolved: [{ eventKey: 1 }, { eventKey: "r", outcome: "x", atSec: 5 }],
    });
    expect(mixed.flightId).toBeNull();
    expect(mixed.pending.map((d) => d.eventKey)).toEqual(["ok"]);
    expect(mixed.resolved).toHaveLength(1);
    expect(mixed.version).toBe(2);
  });
});

describe("reconcileTravelDeadlines — duplicate observations fire at most once", () => {
  it("the same observation reconciled twice adds no duplicate deadlines or due events", () => {
    const first = reconcileTravelDeadlines(input());
    expect(first.next.pending).toHaveLength(3);
    const second = reconcileTravelDeadlines(input({ previous: first.next, nowSec: NOW + 50 }));
    // Same flight, same keys: no new deadlines minted.
    expect(second.next.pending).toHaveLength(3);
    expect(new Set(second.next.pending.map((d) => d.eventKey)).size).toBe(3);
    expect(second.due).toHaveLength(0); // still future → nothing fires early
    expect(second.stats.scheduled).toBe(3);
  });

  it("reconciling twice with the SAME schedule yields no NEW due keys (deterministic)", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, [2]);
    const exact = travelDeadlineAt(LANDS_AT, 2);
    const fired = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: exact }));
    expect(dueKeys(fired.due)).toEqual([key(LANDS_AT, 2)]);
    // Identical input → identical output. A pure function must be idempotent.
    const sameAgain = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: exact }));
    expect(sameAgain.due.map((d) => d.eventKey)).toEqual(fired.due.map((d) => d.eventKey));
    expect(new Set(sameAgain.due.map((d) => d.eventKey))).toEqual(new Set([key(LANDS_AT, 2)]));
  });

  it("a due threshold is NEVER re-offered on a later tick (F7 fix)", () => {
    const prev = scheduledFlight(LANDS_AT, NOW, [2]);
    const exact = travelDeadlineAt(LANDS_AT, 2);
    const fired = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: prev, nowSec: exact }));
    expect(dueKeys(fired.due)).toEqual([key(LANDS_AT, 2)]);
    expect(fired.next.pending).toHaveLength(0); // resolved, no longer pending
    expect(fired.due[0]!.eventKey).toBe(key(LANDS_AT, 2)); // stable identity

    // F12: the just-due deadline is armed for ONE tick (restart/delay safety)
    // but is NOT re-armed in `pending` and NOT re-offered on the next tick.
    expect(fired.next.armedDue.map((d) => d.eventKey)).toEqual([key(LANDS_AT, 2)]);
    const secondTick = reconcileTravelDeadlines(input({ enabledThresholds: [2], previous: fired.next, nowSec: exact + 1 }));
    expect(secondTick.due).toHaveLength(0); // no second push, no failed INSERT
    expect(secondTick.next.armedDue).toHaveLength(0); // marker retired
  });

  it("a flight first observed INSIDE its T-2 window is armed for a restart (F12 fix)", () => {
    const landsAt = NOW + 90; // already inside T-2 (landsAt - 120 < NOW)
    const first = reconcileTravelDeadlines(input({
      observation: { travelLandsAt: landsAt },
      enabledThresholds: [2],
      previous: emptyTravelSchedule(),
      nowSec: NOW,
    }));
    expect(dueKeys(first.due)).toEqual([key(landsAt, 2)]);
    expect(first.next.pending).toHaveLength(0);
    // Without `armedDue`, a worker restart during this window would see no
    // persisted due deadline and the throttle bypass would never fire.
    expect(first.next.armedDue.map((d) => d.eventKey)).toEqual([key(landsAt, 2)]);
    expect(first.next.armedDue[0]!.expiresAt).toBeLessThanOrEqual(landsAt);
    // The next tick must NOT re-offer it (F7 + F12 together).
    const second = reconcileTravelDeadlines(input({
      observation: { travelLandsAt: landsAt },
      enabledThresholds: [2],
      previous: first.next,
      nowSec: NOW + 1,
    }));
    expect(second.due).toHaveLength(0);
    expect(second.next.armedDue).toHaveLength(0);
  });
});

describe("boundedNextWake — clamps polling into the safe window", () => {
  it("clamps a sub-MIN_POLL_SECONDS interval up to MIN_POLL_SECONDS", () => {
    for (const delta of [-100, 0, 1, MIN_POLL_SECONDS - 1]) {
      expect(boundedNextWake(NOW, NOW + delta)).toBe(NOW + MIN_POLL_SECONDS);
    }
  });

  it("clamps an over-MAX_POLL_SECONDS interval down to MAX_POLL_SECONDS", () => {
    expect(boundedNextWake(NOW, NOW + MAX_POLL_SECONDS + 1)).toBe(NOW + MAX_POLL_SECONDS);
    expect(boundedNextWake(NOW, NOW + 100_000)).toBe(NOW + MAX_POLL_SECONDS);
  });

  it("keeps a deadline inside the window at its exact instant", () => {
    const delta = 300;
    expect(boundedNextWake(NOW, NOW + delta)).toBe(NOW + delta);
  });

  it("null → nowSec + MAX_POLL_SECONDS", () => {
    expect(boundedNextWake(NOW, null)).toBe(NOW + MAX_POLL_SECONDS);
  });

  it("never returns an instant at or before nowSec", () => {
    for (const desired of [null, NOW - 1, NOW, NOW + 1, NOW + 5000]) {
      expect(boundedNextWake(NOW, desired as number | null)).toBeGreaterThan(NOW);
    }
  });
});

describe("constants — honest, bounded policy", () => {
  it("thresholds, types, tolerance and poll bounds are the documented values", () => {
    expect([...TRAVEL_THRESHOLDS]).toEqual([10, 5, 2]);
    expect(TRAVEL_THRESHOLD_TYPES[10]).toBe("travel_landing_10m");
    expect(TRAVEL_THRESHOLD_TYPES[5]).toBe("travel_landing_5m");
    expect(TRAVEL_THRESHOLD_TYPES[2]).toBe("travel_landing_2m");
    // 2.10.2 refinement: one 60s scheduler tick + jitter is tolerated.
    expect(TRAVEL_LATE_TOLERANCE_SECONDS).toBe(90);
    expect(FLIGHT_IDENTITY_TOLERANCE_SECONDS).toBe(90);
    expect(MIN_POLL_SECONDS).toBeGreaterThan(0);
    expect(MAX_POLL_SECONDS).toBeGreaterThan(MIN_POLL_SECONDS);
    expect(emptyTravelSchedule()).toEqual({ version: 2, flightId: null, pending: [], armedDue: [], resolved: [] });
  });

  it("travelLateToleranceSeconds: floor 90, capped at 120 (never half a long window)", () => {
    // max(90, min(minutes*30, 120)): T-2 → 90, T-5 → 120, T-10 → 120.
    expect(travelLateToleranceSeconds(2)).toBe(90);
    expect(travelLateToleranceSeconds(5)).toBe(120);
    expect(travelLateToleranceSeconds(10)).toBe(120);
    // A missed T-10 must NOT be deliverable at T-1: its honesty window is at
    // most 120s past its desired instant, not 300s.
    expect(travelLateToleranceSeconds(10)).toBeLessThan(10 * 60);
    for (const m of TRAVEL_THRESHOLDS) {
      const t = travelLateToleranceSeconds(m);
      expect(t).toBeGreaterThanOrEqual(TRAVEL_LATE_TOLERANCE_SECONDS);
      expect(t).toBeLessThanOrEqual(120);
      expect(t).toBeLessThanOrEqual(m * 60); // never exceeds the advertised window
    }
  });
});
