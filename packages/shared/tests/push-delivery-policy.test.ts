import { describe, expect, it } from "vitest";
import {
  ACTIONABLE_PUSH_TTL_SECONDS,
  DEFAULT_PUSH_TTL_SECONDS,
  NOTIFICATION_TYPES,
  PUSH_DELIVERY_POLICY,
  TEST_PUSH_OPTIONS,
  pushDeliveryOptions,
} from "../src/notifications.js";

/**
 * 2.10.1: wire-level push policy. DB-free — this suite runs in the normal
 * `pnpm test` gate even without TEST_DATABASE_URL, so the TTL/urgency/topic
 * contract can never silently regress.
 */
describe("PUSH_DELIVERY_POLICY", () => {
  it("covers EVERY registry type (no trigger falls back to the 4-week provider default)", () => {
    expect(Object.keys(PUSH_DELIVERY_POLICY)).toHaveLength(NOTIFICATION_TYPES.length);
    for (const t of NOTIFICATION_TYPES) {
      const policy = PUSH_DELIVERY_POLICY[t.id];
      expect(policy).toBeDefined();
      expect(policy!.ttlSeconds).toBeGreaterThan(0);
      expect(policy!.ttlSeconds).toBeLessThanOrEqual(DEFAULT_PUSH_TTL_SECONDS);
    }
  });

  it("actionable triggers are high urgency with a short TTL", () => {
    for (const id of [
      "alert_cooldown_ready", "alert_oc_ready", "alert_travel_landed", "alert_bank_matured",
      "energy_full", "drug_cooldown", "travel_arrival",
    ]) {
      const p = pushDeliveryOptions(id);
      expect(p.urgency, id).toBe("high");
      expect(p.ttlSeconds, id).toBe(ACTIONABLE_PUSH_TTL_SECONDS);
    }
  });

  it("informational triggers are normal urgency with a bounded (not 4-week) TTL", () => {
    const p = pushDeliveryOptions("alert_bar_capped");
    expect(p.urgency).toBe("normal");
    expect(p.ttlSeconds).toBe(DEFAULT_PUSH_TTL_SECONDS);
    expect(p.ttlSeconds).toBeLessThan(24 * 3600);
  });

  it("topics are deterministic, URL-safe and within the 32-char Web Push limit", () => {
    for (const [id, p] of Object.entries(PUSH_DELIVERY_POLICY)) {
      expect(p.topic.length, id).toBeLessThanOrEqual(32);
      expect(p.topic, id).toMatch(/^[A-Za-z0-9_-]+$/);
    }
    expect(pushDeliveryOptions("alert_cooldown_ready").topic).toBe("ts-cooldown_ready");
  });

  it("generated alert types inherit their canonical trigger's classification", () => {
    // `alert_` prefix is stripped during classification — the two must agree.
    const pairs: Array<[string, string]> = [
      ["alert_cooldown_ready", "cooldown_ready"],
      ["alert_oc_ready", "oc_ready"],
      ["alert_bar_capped", "bar_capped"],
    ];
    for (const [alertId, bare] of pairs) {
      const a = pushDeliveryOptions(alertId);
      const b = pushDeliveryOptions(bare);
      expect(a.urgency).toBe(b.urgency);
      expect(a.ttlSeconds).toBe(b.ttlSeconds);
    }
  });

  it("test pushes and unknown/retired types get an honest bounded policy, never undefined", () => {
    expect(pushDeliveryOptions("test")).toEqual(TEST_PUSH_OPTIONS);
    expect(pushDeliveryOptions("test").urgency).toBe("high");
    const retired = pushDeliveryOptions("some_retired_trigger");
    expect(retired.ttlSeconds).toBe(DEFAULT_PUSH_TTL_SECONDS);
    expect(retired.urgency).toBe("normal");
    expect(retired.topic).toMatch(/^ts-/);
  });
});
