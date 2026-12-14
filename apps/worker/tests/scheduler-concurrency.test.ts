import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../src/scheduler.js";

/**
 * AUD-21 (J-5): the scheduler tick processes users with BOUNDED concurrency
 * (was a fully sequential users×resources DB walk). The pool helper must
 * (a) never exceed the limit in flight, (b) actually run more than one
 * user at a time, (c) preserve input order and isolate a failing item —
 * settled outcomes, Promise.allSettled semantics with a concurrency cap.
 */
describe("scheduler bounded concurrency (AUD-21)", () => {
  it("caps in-flight work, parallelizes, preserves order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 24 }, (_, i) => i);
    const results = await mapWithConcurrency(items, 4, async (i) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return i * 2;
    });
    expect(results.map((r) => (r.status === "fulfilled" ? r.value : null))).toEqual(items.map((i) => i * 2));
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it("one failing item does not abort the others", async () => {
    const results = await mapWithConcurrency([1, 2, 3], 2, async (i) => {
      if (i === 2) throw new Error("boom");
      return i;
    });
    expect(results).toHaveLength(3);
    expect(results[0]).toEqual({ status: "fulfilled", value: 1 });
    expect(results[2]).toEqual({ status: "fulfilled", value: 3 });
    expect(results[1]?.status).toBe("rejected");
  });

  it("limit 1 stays sequential; empty input resolves empty", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    await mapWithConcurrency([1, 2, 3], 1, async (i) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      return i;
    });
    expect(maxInFlight).toBe(1);
    await expect(mapWithConcurrency([], 4, async (i: number) => i)).resolves.toEqual([]);
  });
});
