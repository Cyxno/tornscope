import { describe, expect, it } from "vitest";
import { GUEST_MINT_FAILSAFE_CAP_PER_HOUR, resolveProfileCreationLimit } from "../src/env.js";
import { systemHealthQueueVisible } from "../src/services/systemHealth.js";

/**
 * AUD-38 (F-2) + AUD-25 (E-2) pure gate logic — no DB/server needed:
 * - missing TRUST_PROXY config lowers the guest-mint cap to the fail-safe;
 * - global queue counts are visible only to a non-demo owner.
 */
describe("resolveProfileCreationLimit (AUD-38 fail-safe)", () => {
  it("fail-safe cap is stricter than the configured default", () => {
    expect(GUEST_MINT_FAILSAFE_CAP_PER_HOUR).toBeLessThan(20);
  });

  it("unset TRUST_PROXY → min(configured, fail-safe)", () => {
    expect(resolveProfileCreationLimit(undefined, 20)).toBe(GUEST_MINT_FAILSAFE_CAP_PER_HOUR);
    expect(resolveProfileCreationLimit("", 20)).toBe(GUEST_MINT_FAILSAFE_CAP_PER_HOUR);
    expect(resolveProfileCreationLimit("   ", 20)).toBe(GUEST_MINT_FAILSAFE_CAP_PER_HOUR);
  });

  it("a configured limit below the fail-safe is never raised", () => {
    expect(resolveProfileCreationLimit(undefined, 3)).toBe(3);
  });

  it("explicit TRUST_PROXY (any form) restores the configured limit", () => {
    expect(resolveProfileCreationLimit("true", 20)).toBe(20);
    expect(resolveProfileCreationLimit("false", 20)).toBe(20);
    expect(resolveProfileCreationLimit("10.0.0.0/8", 50)).toBe(50);
  });
});

describe("systemHealthQueueVisible (AUD-25 owner gate)", () => {
  it("owner (non-demo) sees global queue counts", () => {
    expect(systemHealthQueueVisible({ role: "owner", isDemo: false })).toBe(true);
  });

  it("regular users / auto-guests do not", () => {
    expect(systemHealthQueueVisible({ role: "user", isDemo: false })).toBe(false);
  });

  it("the demo identity never sees them even with the owner role", () => {
    expect(systemHealthQueueVisible({ role: "owner", isDemo: true })).toBe(false);
  });
});
