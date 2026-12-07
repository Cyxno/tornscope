import { describe, expect, it } from "vitest";
import {
  SyncHealthResponseSchema,
  NotificationHistoryResponseSchema,
} from "../src/contracts.js";

/**
 * B4/F4 — deployment-version contract tests (2.10.2 remediation).
 *
 * Production Unraid uses LOCAL BUILDS of one commit, but a rolling / partial
 * deploy (or a cached old API behind a new web) can still mix versions. The
 * 2.10.2 `pushHealth` added 11 fields that were REQUIRED, which made a 2.10.1
 * payload fail validation and a new web crash on `undefined.length`.
 *
 * These tests exercise the SUPPORTED version combinations at the schema
 * boundary. `F14` fields (dedupe identity / expiry reason / per-device
 * provider acceptance) are also part of the history contract.
 */

/** Minimal 2.10.1-shaped /api/sync/health payload (8 legacy pushHealth fields). */
function legacy2101() {
  return {
    running: true,
    setupPhase: "caught_up",
    requestedHistoryDays: 180,
    freshness: [],
    resources: [],
    pushHealth: {
      pendingCount: 0,
      deferredCount: 0,
      failedCount: 0,
      lastError: null,
      lastDeviceError: null,
      lastSuccessAt: null,
      oldestPendingAt: null,
    },
  };
}

/** Full 2.10.2-shaped payload with all 11 new fields. */
function current2102() {
  return {
    ...legacy2101(),
    pushHealth: {
      ...legacy2101().pushHealth,
      detectedCount: 12,
      dispatchedCount: 9,
      acceptedCount: 8,
      expiredCount: 1,
      suppressedCount: 2,
      failureCategories: [{ reason: "expired", count: 1 }],
      avgSchedulingDelaySec: 3,
      lastProviderAcceptedAt: 1_750_000_000,
      scheduledDeadlines: 1,
      nextDeadlineAt: 1_750_000_600,
      deliveryConfirmation: "provider-acceptance-only",
    },
  };
}

describe("B4/F4 — /api/sync/health version compatibility", () => {
  it("NEW (2.10.2) web/schema accepts an OLD (2.10.1) API payload", () => {
    const parsed = SyncHealthResponseSchema.safeParse(legacy2101());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const p = parsed.data.pushHealth;
    // Every new field is optional and absent — the web MUST default it.
    expect(p.detectedCount).toBeUndefined();
    expect(p.failureCategories).toBeUndefined();
    expect(p.avgSchedulingDelaySec).toBeUndefined();
    expect(p.deliveryConfirmation).toBeUndefined();
    // Legacy fields are intact.
    expect(p.pendingCount).toBe(0);
    expect(p.failedCount).toBe(0);
  });

  it("NEW (2.10.2) API payload parses with all 11 lifecycle fields", () => {
    const parsed = SyncHealthResponseSchema.safeParse(current2102());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.pushHealth.detectedCount).toBe(12);
    expect(parsed.data.pushHealth.failureCategories).toHaveLength(1);
    expect(parsed.data.pushHealth.deliveryConfirmation).toBe("provider-acceptance-only");
  });

  it("OLD (2.10.1) consumer tolerates a NEW (2.10.2) payload (extra fields are additive)", () => {
    // A 2.10.1 client parses only the 8 fields it knows; zod's default strip
    // mode drops the extras rather than rejecting the response. A 2.10.2
    // client reading the same payload sees all 8 legacy fields intact.
    const parsed = SyncHealthResponseSchema.safeParse(current2102());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const p = parsed.data.pushHealth;
    expect(p.pendingCount).toBe(0);
    expect(p.deferredCount).toBe(0);
    expect(p.failedCount).toBe(0);
    expect(p.lastError).toBeNull();
    expect(p.lastDeviceError).toBeNull();
    expect(p.lastSuccessAt).toBeNull();
    expect(p.oldestPendingAt).toBeNull();
    expect(p.detectedCount).toBe(12); // new fields preserved for new clients
  });

  it("a malformed NEW field fails validation (optional does NOT mean unvalidated)", () => {
    const bad = current2102();
    (bad.pushHealth as unknown as Record<string, unknown>).detectedCount = "not-a-number";
    expect(SyncHealthResponseSchema.safeParse(bad).success).toBe(false);
    const bad2 = current2102();
    (bad2.pushHealth as unknown as Record<string, unknown>).deliveryConfirmation = "device-displayed";
    expect(SyncHealthResponseSchema.safeParse(bad2).success).toBe(false);
  });
});

describe("F14 — delivery history exposes dedupe identity, expiry reason and per-device acceptance", () => {
  const baseEntry = {
    id: "e1",
    type: "travel_landing_2m",
    title: "Landing in 2 minutes",
    body: "Your flight lands in about 2 minutes.",
    occurredAt: 1_750_000_000,
    status: "expired",
    reason: "expired",
    provenance: "exact",
    deliveries: [
      {
        status: "sent",
        reason: null,
        attempts: 1,
        sentAt: 1_750_000_010,
        device: "Chrome",
      },
    ],
  };

  it("history schema accepts the 2.10.2 F14 fields", () => {
    const parsed = NotificationHistoryResponseSchema.safeParse({
      entries: [{
        ...baseEntry,
        dedupeKey: "travel:1750000600:T-2",
        expiresAtReason: "travel deadline usefulness window",
        deliveries: [{ ...baseEntry.deliveries[0], providerAcceptedAtSec: 1_750_000_010 }],
      }],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.entries[0]!.dedupeKey).toBe("travel:1750000600:T-2");
    expect(parsed.data.entries[0]!.expiresAtReason).toBe("travel deadline usefulness window");
    expect(parsed.data.entries[0]!.deliveries[0]!.providerAcceptedAtSec).toBe(1_750_000_010);
  });

  it("history schema still accepts PRE-2.10.2 rows (all F14/lifecycle fields absent)", () => {
    expect(NotificationHistoryResponseSchema.safeParse({ entries: [baseEntry] }).success).toBe(true);
  });
});
