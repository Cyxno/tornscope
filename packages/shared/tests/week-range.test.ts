/**
 * Torn-UTC week resolution (E-02/E-03, Decision 1): Monday weeks, future
 * rejection, ongoing flag, and the producer's completed-week rule across
 * timezone-offset delivery instants (UTC+14 / UTC−12 edges).
 */
import { describe, expect, it } from "vitest";
import {
  completedUtcWeekBefore,
  mondayWeekKeyUtc,
  resolveUtcWeekRange,
  startOfUtcWeek,
} from "../src/day.js";

const DAY = 86_400;
// Wednesday 2026-12-09 12:00 UTC; its Monday is 2026-12-07.
const WED = Date.UTC(2026, 11, 9, 12) / 1000;
const MON = Date.UTC(2026, 11, 7) / 1000;

describe("startOfUtcWeek / mondayWeekKeyUtc", () => {
  it("Monday start for mid-week, Sunday, and Monday-midnight instants", () => {
    expect(startOfUtcWeek(WED)).toBe(MON);
    expect(startOfUtcWeek(MON)).toBe(MON);
    expect(startOfUtcWeek(MON - 1)).toBe(MON - 7 * DAY); // Sunday 23:59:59 belongs to the previous week
    expect(mondayWeekKeyUtc(WED)).toBe("2026-12-07");
  });
});

describe("resolveUtcWeekRange", () => {
  it("empty key → current week, ongoing", () => {
    const r = resolveUtcWeekRange(undefined, WED);
    expect(r).toEqual({ weekKey: "2026-12-07", from: MON, to: MON + 7 * DAY - 1, ongoing: true });
  });

  it("any valid day key normalizes to its Monday", () => {
    const r = resolveUtcWeekRange("2026-12-09", WED);
    expect(r.weekKey).toBe("2026-12-07");
    expect(r.ongoing).toBe(true);
  });

  it("previous week is complete (not ongoing)", () => {
    const r = resolveUtcWeekRange("2026-11-30", WED);
    expect(r.from).toBe(MON - 7 * DAY);
    expect(r.to).toBe(MON - 1);
    expect(r.ongoing).toBe(false);
  });

  it("future weeks and invalid keys throw", () => {
    expect(() => resolveUtcWeekRange("2026-12-14", WED)).toThrow(/future/);
    expect(() => resolveUtcWeekRange("2026-02-30", WED)).toThrow(/invalid/);
    expect(() => resolveUtcWeekRange("garbage", WED)).toThrow(/invalid/);
  });

  it("year-spanning weeks resolve across the boundary", () => {
    const thu = Date.UTC(2026, 11, 31, 12) / 1000; // Thu 2026-12-31
    const r = resolveUtcWeekRange(undefined, thu);
    expect(r.weekKey).toBe("2026-12-28");
    expect(r.to).toBe(Date.UTC(2027, 0, 4) / 1000 - 1);
  });
});

describe("completedUtcWeekBefore (producer rule)", () => {
  it("during a week, content is the week before last-completed boundary", () => {
    const r = completedUtcWeekBefore(WED);
    expect(r).toEqual({ weekKey: "2026-11-30", from: MON - 7 * DAY, to: MON - 1, ongoing: false });
  });

  it("at Monday 00:00 UTC sharp, the just-ended week is complete", () => {
    const r = completedUtcWeekBefore(MON);
    expect(r.weekKey).toBe("2026-11-30");
    expect(r.to).toBe(MON - 1);
  });

  it("one second before Monday midnight still reports the earlier week", () => {
    const r = completedUtcWeekBefore(MON - 1);
    expect(r.weekKey).toBe("2026-11-23");
  });
});
