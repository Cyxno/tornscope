import { describe, expect, it } from "vitest";
import {
  trackTimerOccurrences,
  diffTimerTransitions,
  type LiveTimerState,
} from "../src/notifications.js";

/**
 * 2.10.2 stable timer-episode identity.
 *
 * `fetchLiveTimers` reconstructs each end as `now + remaining`, so the raw
 * end drifts by fetch latency. `trackTimerOccurrences` opens ONE stable id
 * while a timer is active and `diffTimerTransitions` (5th `occurrences` arg)
 * uses that id — not the drifting prevEnd — in the dedupe eventKey. All
 * instants below are fixed epoch seconds; no Date.now() is used.
 */

const NOW = 1_750_000_000;
const GRACE = 45;

/** A previous observation where a cooldown has JUST crossed its end. */
function endedDrug(prevEnd = NOW - 10): LiveTimerState {
  return { cooldownDrugEndsAt: prevEnd };
}

describe("trackTimerOccurrences — stable episode identity", () => {
  it("opens an id the first time a timer is observed active", () => {
    const m = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW + 1000 }, NOW);
    expect(m.cooldownDrugEndsAt).toBe(NOW + 1000);
    expect(Object.keys(m)).toEqual(["cooldownDrugEndsAt"]);
  });

  it("keeps the id STABLE while the reconstructed end drifts (1000 → 1003 → 998)", () => {
    let m = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW + 1000 }, NOW);
    expect(m.cooldownDrugEndsAt).toBe(NOW + 1000);
    m = trackTimerOccurrences(m, { cooldownDrugEndsAt: NOW + 1003 }, NOW);
    expect(m.cooldownDrugEndsAt).toBe(NOW + 1000); // not re-minted on drift up
    m = trackTimerOccurrences(m, { cooldownDrugEndsAt: NOW + 998 }, NOW);
    expect(m.cooldownDrugEndsAt).toBe(NOW + 1000); // not re-minted on drift down
  });

  it("closes the id when the timer becomes null", () => {
    const opened = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW + 1000 }, NOW);
    const closed = trackTimerOccurrences(opened, { cooldownDrugEndsAt: null }, NOW);
    expect("cooldownDrugEndsAt" in closed).toBe(false);
    expect(closed).toEqual({});
  });

  it("an id is only opened while the end is in the future (active)", () => {
    // A timer already past its end must NOT open a fresh episode.
    const past = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW - 10 }, NOW);
    expect("cooldownDrugEndsAt" in past).toBe(false);
  });

  it("tracks each of the three cooldown kinds independently", () => {
    const m = trackTimerOccurrences(null, {
      cooldownDrugEndsAt: NOW + 1000,
      cooldownMedicalEndsAt: NOW + 2000,
      cooldownBoosterEndsAt: NOW + 3000,
    }, NOW);
    expect(m).toEqual({
      cooldownDrugEndsAt: NOW + 1000,
      cooldownMedicalEndsAt: NOW + 2000,
      cooldownBoosterEndsAt: NOW + 3000,
    });
    // Closing only the drug leaves the other two open and stable.
    const partial = trackTimerOccurrences(m, {
      cooldownMedicalEndsAt: NOW + 2000,
      cooldownBoosterEndsAt: NOW + 3000,
    }, NOW);
    expect(partial.cooldownDrugEndsAt).toBeUndefined();
    expect(partial.cooldownMedicalEndsAt).toBe(NOW + 2000);
    expect(partial.cooldownBoosterEndsAt).toBe(NOW + 3000);
  });

  it("worker restart: occurrences round-trip through JSON.parse(JSON.stringify(...)) and remain stable", () => {
    const m = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW + 1000 }, NOW);
    const restored: Record<string, number> = JSON.parse(JSON.stringify(m));
    expect(restored).toEqual(m);
    // A reconstructed end drifting after the restart keeps the RESTORED id.
    const afterRestart = trackTimerOccurrences(restored, { cooldownDrugEndsAt: NOW + 1007 }, NOW);
    expect(afterRestart.cooldownDrugEndsAt).toBe(m.cooldownDrugEndsAt);
    // And the restored map drives the same stable eventKey.
    const { events } = diffTimerTransitions(endedDrug(), {}, NOW, GRACE, restored);
    expect(events[0]!.eventKey).toContain(String(m.cooldownDrugEndsAt));
  });
});

describe("diffTimerTransitions — occurrences map supplies the STABLE id", () => {
  it("uses the occurrences id in eventKey, NOT the drifting prevEnd", () => {
    const stableId = NOW + 1000;
    const previous = endedDrug(NOW - 10); // reconstructed, drifted end
    const withMap = diffTimerTransitions(previous, {}, NOW, GRACE, { cooldownDrugEndsAt: stableId });
    const withoutMap = diffTimerTransitions(previous, {}, NOW, GRACE, null);
    expect(withMap.events).toHaveLength(1);
    expect(withMap.events[0]!.eventKey).toBe(`cooldownDrugEndsAt:ended:${stableId}`);
    expect(withMap.events[0]!.eventKey).toContain(String(stableId));
    // Without the map the key falls back to the drifting prevEnd (legacy).
    expect(withoutMap.events[0]!.eventKey).toBe(`cooldownDrugEndsAt:ended:${NOW - 10}`);
    expect(withMap.events[0]!.eventKey).not.toBe(withoutMap.events[0]!.eventKey);
  });

  it("the same drifting prevEnd with the same occurrences id yields an identical eventKey", () => {
    const occ = { cooldownDrugEndsAt: NOW + 1000 };
    const a = diffTimerTransitions(endedDrug(NOW - 10), {}, NOW, GRACE, occ);
    const b = diffTimerTransitions(endedDrug(NOW - 12), {}, NOW, GRACE, occ);
    expect(a.events[0]!.eventKey).toBe(b.events[0]!.eventKey);
  });

  it("a non-finite / missing occurrences value falls back to prevEnd (never invents an id)", () => {
    const previous = endedDrug(NOW - 10);
    const junkMaps: Array<Record<string, number> | null> = [
      null,
      {},
      { cooldownDrugEndsAt: NaN },
      { cooldownDrugEndsAt: Infinity },
      { cooldownDrugEndsAt: "1000" as unknown as number },
    ];
    for (const map of junkMaps) {
      const { events } = diffTimerTransitions(previous, {}, NOW, GRACE, map);
      expect(events[0]!.eventKey).toBe(`cooldownDrugEndsAt:ended:${NOW - 10}`);
    }
  });
});

describe("diffTimerTransitions — simultaneous completions are distinct events", () => {
  it("two cooldowns completing together produce two events with distinct types and keys", () => {
    const previous: LiveTimerState = {
      cooldownDrugEndsAt: NOW - 1,
      cooldownMedicalEndsAt: NOW - 2,
    };
    const occ = { cooldownDrugEndsAt: NOW + 1000, cooldownMedicalEndsAt: NOW + 2000 };
    const { events } = diffTimerTransitions(previous, {}, NOW, GRACE, occ);
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.type)).size).toBe(2);
    expect(new Set(events.map((e) => e.eventKey)).size).toBe(2);
    expect(events.map((e) => e.type).sort()).toEqual(["drug_cooldown", "medical_cooldown"]);
  });

  it("all three cooldowns completing together produce THREE distinct events (restored loop)", () => {
    const previous: LiveTimerState = {
      cooldownDrugEndsAt: NOW - 1,
      cooldownMedicalEndsAt: NOW - 2,
      cooldownBoosterEndsAt: NOW - 3,
    };
    const occ = {
      cooldownDrugEndsAt: NOW + 1000,
      cooldownMedicalEndsAt: NOW + 2000,
      cooldownBoosterEndsAt: NOW + 3000,
    };
    const { events } = diffTimerTransitions(previous, {}, NOW, GRACE, occ);
    expect(events).toHaveLength(3);
    expect(new Set(events.map((e) => e.type)).size).toBe(3);
    expect(new Set(events.map((e) => e.eventKey)).size).toBe(3);
    expect(events.map((e) => e.type).sort()).toEqual(["booster_cooldown", "drug_cooldown", "medical_cooldown"]);
    // The generic "is ready." copy is gone; each has its own wording.
    for (const e of events) expect(e.body).not.toContain("is ready.");
  });

  it("no timer active → no events, no nextEligibleAt", () => {
    const { events, nextEligibleAt } = diffTimerTransitions(null, {}, NOW, GRACE, null);
    expect(events).toHaveLength(0);
    expect(nextEligibleAt).toBeNull();
  });
});

describe("diffTimerTransitions — episode close mints a NEW eventKey", () => {
  it("a new cooldown after an earlier completed one produces a genuinely NEW key", () => {
    // Episode 1: active at +1000, then completes. Its stable id is +1000.
    const occ1 = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW + 1000 }, NOW);
    const first = diffTimerTransitions(endedDrug(NOW - 1), {}, NOW, GRACE, occ1);
    const firstKey = first.events[0]!.eventKey;
    expect(firstKey).toContain(String(NOW + 1000));

    // Episode close: the timer becomes null → id removed.
    const closed = trackTimerOccurrences(occ1, { cooldownDrugEndsAt: null }, NOW);
    expect("cooldownDrugEndsAt" in closed).toBe(false);

    // Episode 2: a NEW cooldown opens a fresh id at +5000.
    const occ2 = trackTimerOccurrences(closed, { cooldownDrugEndsAt: NOW + 5000 }, NOW);
    expect(occ2.cooldownDrugEndsAt).toBe(NOW + 5000);
    const second = diffTimerTransitions(endedDrug(NOW - 1), {}, NOW, GRACE, occ2);
    const secondKey = second.events[0]!.eventKey;
    expect(secondKey).toContain(String(NOW + 5000));
    expect(secondKey).not.toBe(firstKey); // distinct episode → distinct event
  });
});

describe("API observation failure — no events fabricated (pure-level contract)", () => {
  it("a real previous-active → current-null transition DOES emit (so the loop must run)", () => {
    // The pure detector emits for a genuine observation where the cooldown
    // crossed its end. This is the transition the 2.0.5 regression discarded.
    const { events } = diffTimerTransitions(endedDrug(NOW - 1), {}, NOW, GRACE, null);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("drug_cooldown");
  });

  it("the ENGINE does NOT call the detector on a failed fetch — documented cross-reference", () => {
    // A null observation (Torn API failure) must never be passed as `current`
    // to diffTimerTransitions; the engine guards `if (current !== null)`.
    // At the pure level there is no "null observation" parameter to pass —
    // `current` is always a LiveTimerState. The ENGINE's responsibility is
    // asserted by the DB-gated deadline-engine suite (fetcher returns null →
    // zero NotificationEvents) and by the scheduler suite (observation ===
    // null → schedule unchanged, no due/cancelled). Here we document that
    // no event can be fabricated from an empty current state on its own.
    const { events } = diffTimerTransitions(null, {}, NOW, GRACE, null);
    expect(events).toHaveLength(0);
    // A non-ended active timer must not emit either (no fabricated landing).
    const active: LiveTimerState = { cooldownDrugEndsAt: NOW + 1000 };
    expect(diffTimerTransitions(active, {}, NOW, GRACE, null).events).toHaveLength(0);
  });
});

describe("trackTimerOccurrences — unobserved selections keep their episode id (2.13.3 final audit)", () => {
  it("a partial response (selection unobserved, end null) does not close the episode", () => {
    const opened = trackTimerOccurrences(null, { cooldownDrugEndsAt: NOW + 1000, travelLandsAt: NOW + 2000 }, NOW);
    expect(opened.cooldownDrugEndsAt).toBe(NOW + 1000);
    const partial: LiveTimerState = { cooldownDrugEndsAt: null, cooldownsObserved: false, travelLandsAt: null, travelObserved: false };
    const after = trackTimerOccurrences(opened, partial, NOW + 60);
    expect(after.cooldownDrugEndsAt).toBe(NOW + 1000); // kept, not deleted
    expect(after.travelLandsAt).toBe(NOW + 2000);
    // When the selection returns mid-episode the SAME id continues…
    const resumed = trackTimerOccurrences(after, { cooldownDrugEndsAt: NOW + 900 }, NOW + 120);
    expect(resumed.cooldownDrugEndsAt).toBe(NOW + 1000);
    // …and a genuine observed finish (observed=true, end null) still closes it.
    const closed = trackTimerOccurrences(resumed, { cooldownDrugEndsAt: null, cooldownsObserved: true }, NOW + 1100);
    expect("cooldownDrugEndsAt" in closed).toBe(false);
  });
});
