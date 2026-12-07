import { describe, expect, it } from "vitest";
import {
  pushDeliveryOptions,
  ACTIONABLE_PUSH_TTL_SECONDS,
  DEFAULT_PUSH_TTL_SECONDS,
  PUSH_DELIVERY_POLICY,
  NOTIFICATION_TYPES,
} from "../src/notifications.js";

/**
 * 2.10.2 wire-level push policy for the newly added notification types.
 *
 * Before 2.10.1 no options were passed to web-push, so every trigger
 * inherited the PROVIDER default: a 4-week TTL (2419200 s) and "normal"
 * urgency. A stale cooldown or landing warning could then be delivered days
 * later, long after the fact stopped being useful. The registry-driven
 * PUSH_DELIVERY_POLICY must give every new 2.10.2 type an actionable policy,
 * and NO type may fall back to that 4-week default.
 *
 * DB-free: runs in the normal `pnpm test` gate.
 */

/** web-push's default TTL when no options are supplied (RFC 8030). */
const PROVIDER_DEFAULT_TTL_SECONDS = 4 * 7 * 24 * 3600; // 2419200

const NEW_TYPES = [
  "travel_landing_10m",
  "travel_landing_5m",
  "travel_landing_2m",
  "travel_landed",
  "alert_cooldown_ready_drug",
  "alert_cooldown_ready_medical",
  "alert_cooldown_ready_booster",
] as const;

describe("2.10.2 new types → actionable wire policy", () => {
  it("ACTIONABLE_PUSH_TTL_SECONDS is the short, honest 3600s retention", () => {
    expect(ACTIONABLE_PUSH_TTL_SECONDS).toBe(3600);
    expect(ACTIONABLE_PUSH_TTL_SECONDS).toBeLessThan(DEFAULT_PUSH_TTL_SECONDS);
    expect(DEFAULT_PUSH_TTL_SECONDS).toBeLessThan(PROVIDER_DEFAULT_TTL_SECONDS);
  });

  it("all seven new types resolve to high urgency + 3600 TTL", () => {
    for (const id of NEW_TYPES) {
      const p = pushDeliveryOptions(id);
      expect(p.urgency, id).toBe("high");
      expect(p.ttlSeconds, id).toBe(ACTIONABLE_PUSH_TTL_SECONDS);
      expect(p.ttlSeconds, id).toBe(3600);
    }
  });

  it("each new type has a deterministic <=32 URL-safe topic", () => {
    for (const id of NEW_TYPES) {
      const p = pushDeliveryOptions(id);
      expect(typeof p.topic, id).toBe("string");
      expect(p.topic.length, id).toBeLessThanOrEqual(32);
      expect(p.topic, id).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(p.topic, id).toMatch(/^ts-/);
      // Deterministic: resolving twice yields the identical object.
      expect(pushDeliveryOptions(id)).toEqual(p);
    }
  });

  it("topics differ across the new types (no accidental coalescing of distinct kinds)", () => {
    const topics = NEW_TYPES.map((id) => pushDeliveryOptions(id).topic);
    expect(new Set(topics).size).toBe(NEW_TYPES.length);
    // The three travel warnings and the three cooldown kinds are distinguishable.
    expect(pushDeliveryOptions("travel_landing_10m").topic).not.toBe(pushDeliveryOptions("travel_landing_2m").topic);
    expect(pushDeliveryOptions("alert_cooldown_ready_drug").topic).not.toBe(pushDeliveryOptions("alert_cooldown_ready_medical").topic);
  });

  it("the per-kind cooldown push types inherit the same classification as their canonical peers", () => {
    // `alert_` is stripped during classification, so `alert_cooldown_ready_*`
    // and the canonical `*_cooldown` types must agree on urgency/TTL.
    const pairs: Array<[string, string]> = [
      ["alert_cooldown_ready_drug", "drug_cooldown"],
      ["alert_cooldown_ready_medical", "medical_cooldown"],
      ["alert_cooldown_ready_booster", "booster_cooldown"],
    ];
    for (const [alertId, canonical] of pairs) {
      expect(pushDeliveryOptions(alertId).urgency).toBe(pushDeliveryOptions(canonical).urgency);
      expect(pushDeliveryOptions(alertId).ttlSeconds).toBe(pushDeliveryOptions(canonical).ttlSeconds);
    }
  });
});

describe("no 2.10.2 type falls back to the 4-week provider default", () => {
  it("every registry type has a policy strictly shorter than the provider default", () => {
    expect(Object.keys(PUSH_DELIVERY_POLICY)).toHaveLength(NOTIFICATION_TYPES.length);
    for (const t of NOTIFICATION_TYPES) {
      const p = PUSH_DELIVERY_POLICY[t.id];
      expect(p, t.id).toBeDefined();
      expect(p!.ttlSeconds, t.id).toBeGreaterThan(0);
      expect(p!.ttlSeconds, t.id).toBeLessThan(PROVIDER_DEFAULT_TTL_SECONDS);
      expect(p!.ttlSeconds, t.id).toBeLessThanOrEqual(DEFAULT_PUSH_TTL_SECONDS);
    }
  });

  it("the 2.10.2 new types are all registered (so a policy is generated, not defaulted)", () => {
    for (const id of NEW_TYPES) {
      expect(NOTIFICATION_TYPES.some((t) => t.id === id), id).toBe(true);
      expect(PUSH_DELIVERY_POLICY[id], id).toBeDefined();
    }
  });

  it("an unknown / retired type still gets a bounded policy, never the 4-week default or undefined", () => {
    for (const id of ["some_retired_trigger", "unknown_2_10_2_type", ""]) {
      const p = pushDeliveryOptions(id);
      expect(p).toBeDefined();
      expect(p.ttlSeconds).toBeGreaterThan(0);
      expect(p.ttlSeconds).toBeLessThan(PROVIDER_DEFAULT_TTL_SECONDS);
      expect(p.urgency).not.toBeUndefined();
      expect(p.topic.length).toBeLessThanOrEqual(32);
    }
  });
});
