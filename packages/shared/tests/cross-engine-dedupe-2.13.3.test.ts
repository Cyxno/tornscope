import { describe, expect, it } from "vitest";
import {
  alertCanonicalCounterpart,
  ALERT_CANONICAL_WINDOW_SECONDS,
} from "../src/notifications.js";

/**
 * 2.13.3 final audit: shared cross-engine dedupe mapping.
 *
 * The canonical engine and the Proactive Alerts engine can both push the
 * same fact (each default-on). The bridge suppresses the alert push only
 * when this mapping finds a canonical counterpart AND a delivered/
 * deferred canonical ledger row exists for the fact — independent user
 * preferences are preserved because toggle-off canonical ingests never
 * create that row.
 */

describe("alertCanonicalCounterpart — same-fact families map, distinct facts do not", () => {
  it("cooldown_ready maps per-kind to the canonical cooldown type", () => {
    expect(alertCanonicalCounterpart("cooldown_ready", { cooldownKind: "drug" })?.type).toBe("drug_cooldown");
    expect(alertCanonicalCounterpart("cooldown_ready", { cooldownKind: "medical" })?.type).toBe("medical_cooldown");
    expect(alertCanonicalCounterpart("cooldown_ready", { cooldownKind: "booster" })?.type).toBe("booster_cooldown");
    // Legacy rows without a kind must never guess a counterpart.
    expect(alertCanonicalCounterpart("cooldown_ready", {})).toBeNull();
    expect(alertCanonicalCounterpart("cooldown_ready", null)).toBeNull();
    expect(alertCanonicalCounterpart("cooldown_ready", { cooldownKind: "bogus" })).toBeNull();
  });

  it("timer families map to their canonical transition types", () => {
    expect(alertCanonicalCounterpart("travel_landed", {})?.type).toBe("travel_landed");
    expect(alertCanonicalCounterpart("bank_matured", {})?.type).toBe("bank_matured");
    expect(alertCanonicalCounterpart("education_done", {})?.type).toBe("education_complete");
    for (const t of ["travel_landed", "bank_matured", "education_done"]) {
      expect(alertCanonicalCounterpart(t, {})?.windowSeconds).toBe(ALERT_CANONICAL_WINDOW_SECONDS);
    }
    expect(ALERT_CANONICAL_WINDOW_SECONDS).toBe(900);
  });

  it("sync families map to the canonical grouped sync types", () => {
    expect(alertCanonicalCounterpart("sync_failure", {})?.type).toBe("sync_degraded");
    expect(alertCanonicalCounterpart("sync_recovery", {})?.type).toBe("sync_recovered");
  });

  it("goal milestones match on the exact canonical dedupe identity", () => {
    const c = alertCanonicalCounterpart("goal_milestone", { goalId: "g1", fraction: 0.75 });
    expect(c).toMatchObject({ type: "goal_milestone", dedupeKey: "goal:milestone:g1:75" });
    expect(alertCanonicalCounterpart("goal_milestone", { goalId: "g1" })).toBeNull();
    expect(alertCanonicalCounterpart("goal_milestone", { fraction: 0.5 })).toBeNull();
  });

  it("distinct-moment triggers deliberately do NOT map (independent thresholds)", () => {
    // OC almost-ready vs OC ready, bank-soon vs matured, bar-capped
    // duration vs bar-full crossing: different facts, independently
    // configured — suppressing either would break the other's contract.
    for (const t of ["oc_ready", "oc_almost_ready", "bank_maturity_soon", "bar_capped", "net_worth_drop", "networth_drawdown", "rehab_advice", "drug_overdose_spike", "training_stagnation"]) {
      expect(alertCanonicalCounterpart(t, {}), t).toBeNull();
    }
  });
});
