import { describe, expect, it } from "vitest";
import { mapWithConcurrency, resolveBoundedConcurrency } from "../src/concurrency.js";

/**
 * AUD-21 (2.17.0): the bounded-concurrency pool extracted from
 * scheduler.ts into concurrency.ts (scheduler re-exports it, so the
 * pre-existing scheduler-concurrency suite keeps passing unchanged).
 * Engines (alerts/notifications) share this helper + the env clamp
 * pattern (default 8, clamped 1..32) instead of their own copies.
 */
describe("concurrency.ts bounded pool (AUD-21 extraction)", () => {
  it("caps in-flight work and preserves order/results with settled semantics", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 20 }, (_, i) => i);
    const results = await mapWithConcurrency(items, 3, async (i) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
      if (i === 7) throw new Error("isolated failure");
      return i * 10;
    });
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(results).toHaveLength(20);
    for (const [i, r] of results.entries()) {
      if (i === 7) expect(r.status).toBe("rejected");
      else expect(r).toEqual({ status: "fulfilled", value: i * 10 });
    }
  });
});

describe("resolveBoundedConcurrency env clamp (scheduler pattern)", () => {
  it("defaults to 8 for missing/invalid values", () => {
    expect(resolveBoundedConcurrency(undefined)).toBe(8);
    expect(resolveBoundedConcurrency("")).toBe(8);
    expect(resolveBoundedConcurrency("abc")).toBe(8);
    expect(resolveBoundedConcurrency("NaN")).toBe(8);
  });

  it("clamps to 1..32 and rounds like the scheduler", () => {
    expect(resolveBoundedConcurrency("0")).toBe(1);
    expect(resolveBoundedConcurrency("-5")).toBe(1);
    expect(resolveBoundedConcurrency("1")).toBe(1);
    expect(resolveBoundedConcurrency("12")).toBe(12);
    expect(resolveBoundedConcurrency("3.6")).toBe(4);
    expect(resolveBoundedConcurrency("100")).toBe(32);
  });
});
