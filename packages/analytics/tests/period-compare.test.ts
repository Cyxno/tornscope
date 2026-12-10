/**
 * A-01 period-over-period engine: delta arithmetic honesty (nulls over
 * zeros), per-adapter coverage mapping, and the previous-window resolver
 * (equal-duration trailing, calendar presets, `all` → null).
 */
import { describe, expect, it } from "vitest";
import {
  compareBattlestatWindow,
  compareCounterWindow,
  compareMoneyWindow,
  compareNetworthWindow,
  downgradeForIncompleteWindow,
  numericComparison,
  worstComparisonCoverage,
} from "../src/period-compare.js";
import type { MoneyEventLike } from "../src/money.js";
import type { NetworthSnapshotFields } from "../src/networth.js";
import { resolveDateRange, resolvePreviousWindow } from "@tornscope/shared";

const DAY = 86_400;
const NOW = Date.UTC(2026, 8, 5, 12, 0, 0) / 1000; // 2026-09-05 12:00 UTC
const dayStart = (ts: number) => Math.floor(ts / DAY) * DAY;

describe("numericComparison arithmetic", () => {
  it("computes delta and pct against |baseline|", () => {
    expect(numericComparison(150, 100, "full")).toMatchObject({ delta: 50, deltaPct: 50 });
    expect(numericComparison(80, 100, "partial")).toMatchObject({ delta: -20, deltaPct: -20, coverage: "partial" });
    expect(numericComparison(50, -100, "full")).toMatchObject({ delta: 150, deltaPct: 150 });
  });

  it("baseline zero → delta present, pct null (never Infinity)", () => {
    const r = numericComparison(10, 0, "full");
    expect(r.delta).toBe(10);
    expect(r.deltaPct).toBeNull();
  });

  it("null side or none/unavailable coverage → both nulls, values preserved for display", () => {
    expect(numericComparison(null, 100, "full")).toMatchObject({ current: null, delta: null, deltaPct: null });
    expect(numericComparison(100, null, "unavailable")).toMatchObject({ baseline: null, delta: null });
    expect(numericComparison(100, 50, "none")).toMatchObject({ delta: null, deltaPct: null, coverage: "none" });
  });

  it("worstCoverage ladder: unavailable > none > partial > full", () => {
    expect(worstComparisonCoverage("full", "partial")).toBe("partial");
    expect(worstComparisonCoverage("partial", "none")).toBe("none");
    expect(worstComparisonCoverage("none", "unavailable")).toBe("unavailable");
    expect(worstComparisonCoverage("full", "full")).toBe("full");
  });
});

function snap(daysAgo: number, total: number): NetworthSnapshotFields {
  return {
    capturedAt: NOW - daysAgo * DAY,
    total,
    pending: 0,
    wallet: total,
    vault: 0,
    bookie: 0,
    cityBank: 0,
    caymanBank: 0,
    piggyBank: 0,
    loans: 0,
    unpaidFees: 0,
    inventory: 0,
    displayCase: 0,
    bazaar: 0,
    trades: 0,
    itemMarket: 0,
    auctionHouse: 0,
    enlistedCars: 0,
    property: 0,
    stockMarket: 0,
    company: 0,
    points: 0,
  };
}

describe("compareNetworthWindow", () => {
  const current = { from: NOW - 7 * DAY, to: NOW };
  const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };

  it("closing and change comparisons across two full windows", () => {
    const snaps = [snap(20, 100), snap(10, 120), snap(0, 150)];
    const r = compareNetworthWindow(snaps, current, previous);
    // current closing 150 (change +30 from 120-anchor), previous closing 120 (change +20)
    expect(r.closing).toMatchObject({ current: 150, baseline: 120, delta: 30, coverage: "full" });
    expect(r.change).toMatchObject({ current: 30, baseline: 20, delta: 10 });
  });

  it("no baseline window → unavailable comparisons, single-period data intact", () => {
    const r = compareNetworthWindow([snap(1, 100), snap(0, 110)], current, null);
    expect(r.baseline).toBeNull();
    expect(r.closing.coverage).toBe("unavailable");
    expect(r.closing.delta).toBeNull();
    expect(r.current.current?.total).toBe(110);
  });

  it("tracking began inside previous window → closing comparable at partial; change comparison stays gated", () => {
    const r = compareNetworthWindow([snap(10, 100), snap(0, 130)], current, previous);
    // Previous window has a real closing snapshot (100) but no computable
    // change (single in-window snapshot) → closing at partial, change none.
    expect(r.closing.coverage).toBe("partial");
    expect(r.closing.delta).toBe(30);
    expect(r.change.coverage).toBe("none");
    expect(r.change.delta).toBeNull();
  });
});

function moneyEvent(daysAgo: number, category: string, amount: number, direction: MoneyEventLike["direction"]): MoneyEventLike {
  return { id: `${daysAgo}-${category}-${amount}`, occurredAt: NOW - daysAgo * DAY, category, direction, amount };
}

describe("compareMoneyWindow", () => {
  it("compares lenses across windows over one widened event set", () => {
    const events = [
      moneyEvent(2, "salary", 1000, "income"),
      moneyEvent(9, "salary", 500, "income"),
      moneyEvent(3, "gym", -200, "expense"),
    ];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const r = compareMoneyWindow(events, current, previous, { current: "full", baseline: "full" });
    expect(r.comparisons.trueIncome.current).toBe(1000);
    expect(r.comparisons.trueIncome.baseline).toBe(500);
    expect(r.comparisons.trueIncome.delta).toBe(500);
    expect(r.comparisons.trueIncome.deltaPct).toBe(100);
    expect(r.comparisons.trueExpense.current).toBe(200);
    expect(r.comparisons.trueExpense.baseline).toBe(0);
    expect(r.comparisons.trueExpense.deltaPct).toBeNull(); // baseline zero
  });

  it("partial baseline coverage propagates to every comparison", () => {
    const r = compareMoneyWindow([], { from: NOW - 7 * DAY, to: NOW }, { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 }, {
      current: "full",
      baseline: "partial",
    });
    expect(r.comparisons.trueIncome.coverage).toBe("partial");
    expect(r.comparisons.trueIncome.delta).toBe(0); // both proven-empty windows: 0-0 is a real delta under full/partial coverage
  });

  it("unavailable baseline → null deltas (never zeros)", () => {
    const r = compareMoneyWindow([], { from: NOW - 7 * DAY, to: NOW }, null, { current: "full", baseline: "unavailable" });
    expect(r.comparisons.trueIncome.coverage).toBe("unavailable");
    expect(r.comparisons.trueIncome.delta).toBeNull();
  });
});

describe("compareCounterWindow", () => {
  it("compares per-window growth; reset inside one window stays contained", () => {
    const points = [
      { t: NOW - 20 * DAY, value: 100 },
      { t: NOW - 10 * DAY, value: 160 },
      { t: NOW - 8 * DAY, value: 10 }, // reset (>=50% drop, stable after)
      { t: NOW - 1 * DAY, value: 40 },
      { t: NOW, value: 55 },
    ];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const r = compareCounterWindow(points, current, previous);
    // computeCounterDelta is in-range regime semantics: current window sees
    // (40 at -1d → 55) = +15; the reset at -8d belongs to the previous
    // window, whose post-reset regime is flat (10 → 10, delta 0).
    expect(r.current.delta).toBe(15);
    expect(r.baseline?.resetDetected).toBe(true);
    expect(r.baseline?.delta).toBe(0);
    expect(r.comparison.current).toBe(15);
    expect(r.comparison.baseline).toBe(0);
    expect(r.comparison.deltaPct).toBeNull(); // baseline growth zero
  });

  it("empty windows → unavailable, delta null", () => {
    const r = compareCounterWindow([], { from: NOW - DAY, to: NOW }, { from: NOW - 2 * DAY, to: NOW - DAY - 1 });
    expect(r.comparison.coverage).toBe("unavailable");
    expect(r.comparison.delta).toBeNull();
  });
});

describe("compareBattlestatWindow", () => {
  it("compares total gains; tracked-since baseline downgrades to partial", () => {
    const series = [
      { t: NOW - 20 * DAY, strength: 100, defense: 100, speed: 100, dexterity: 100, total: 400 },
      { t: NOW - 10 * DAY, strength: 120, defense: 110, speed: 110, dexterity: 110, total: 450 },
      { t: NOW, strength: 150, defense: 130, speed: 130, dexterity: 130, total: 540 },
    ];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const r = compareBattlestatWindow(series, current, previous);
    // current: baseline anchor -10d (450) → 540 = +90, at_range_start
    expect(r.current.deltaTotal).toBe(90);
    // previous: anchor -20d (400) → closing at-or-before prev end = 450 → +50
    expect(r.baseline?.deltaTotal).toBe(50);
    expect(r.gain.delta).toBe(40);
    expect(r.closing.current).toBe(540);
  });
});

describe("resolvePreviousWindow", () => {
  it("trailing presets → equal-duration preceding window", () => {
    const r = resolveDateRange({ preset: "7d" }, NOW);
    const prev = resolvePreviousWindow(r, "7d", NOW);
    expect(prev).not.toBeNull();
    expect(prev!.to).toBe(r.from - 1);
    expect(prev!.to - prev!.from).toBe(r.to - r.from);
    expect(prev!.label).toBe("Previous period");
  });

  it("today → yesterday", () => {
    const r = resolveDateRange({ preset: "today" }, NOW);
    const prev = resolvePreviousWindow(r, "today", NOW);
    expect(prev).toEqual({ from: dayStart(NOW) - DAY, to: dayStart(NOW) - 1, label: "Yesterday" });
  });

  it("this_month → full previous calendar month; prev_month → month before last", () => {
    const nowSep = Date.UTC(2026, 8, 5, 12) / 1000;
    const r1 = resolveDateRange({ preset: "this_month" }, nowSep);
    const p1 = resolvePreviousWindow(r1, "this_month", nowSep);
    expect(p1!.from).toBe(Date.UTC(2026, 7, 1) / 1000);
    expect(p1!.to).toBe(Date.UTC(2026, 8, 1) / 1000 - 1);
    const r2 = resolveDateRange({ preset: "prev_month" }, nowSep);
    const p2 = resolvePreviousWindow(r2, "prev_month", nowSep);
    expect(p2!.from).toBe(Date.UTC(2026, 6, 1) / 1000);
    expect(p2!.to).toBe(Date.UTC(2026, 7, 1) / 1000 - 1);
  });

  it("this_year → previous full year; all → null; custom at epoch → null", () => {
    const nowSep = Date.UTC(2026, 8, 5, 12) / 1000;
    const ry = resolveDateRange({ preset: "this_year" }, nowSep);
    const py = resolvePreviousWindow(ry, "this_year", nowSep);
    expect(py!.from).toBe(Date.UTC(2025, 0, 1) / 1000);
    expect(py!.to).toBe(Date.UTC(2026, 0, 1) / 1000 - 1);
    expect(resolvePreviousWindow(resolveDateRange({ preset: "all" }, NOW), "all", NOW)).toBeNull();
    expect(resolvePreviousWindow({ from: 0, to: NOW }, "custom", NOW)).toBeNull();
  });
});

describe("review corrections M1/M2/M3/M5", () => {
  it("M1: stale networth anchor (no in-window snapshot) downgrades coverage to partial", () => {
    const snaps = [snap(60, 100), snap(8, 200)];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const r = compareNetworthWindow(snaps, current, previous);
    // Current window has NO snapshot inside it (closing anchor is 8d ago).
    expect(r.closing.coverage).toBe("partial");
    expect(r.change.coverage).toBe("partial");
  });

  it("M2: downgradeForIncompleteWindow forces partial while the window is still running", () => {
    expect(downgradeForIncompleteWindow("full", { from: NOW - DAY, to: NOW + 3600 }, NOW)).toBe("partial");
    expect(downgradeForIncompleteWindow("full", { from: NOW - 7 * DAY, to: NOW }, NOW)).toBe("full");
    expect(downgradeForIncompleteWindow("partial", { from: NOW - DAY, to: NOW + 3600 }, NOW)).toBe("partial");
  });

  it("M3: unknown-direction rows downgrade money comparison coverage", () => {
    const events = [moneyEvent(9, "other", 1_000_000, "unknown")];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const withUnknown = compareMoneyWindow(events, current, previous, { current: "full", baseline: "full" }, { current: 0, baseline: 3 });
    expect(withUnknown.comparisons.trueIncome.coverage).toBe("partial");
    const clean = compareMoneyWindow(events, current, previous, { current: "full", baseline: "full" }, { current: 0, baseline: 0 });
    expect(clean.comparisons.trueIncome.coverage).toBe("full");
  });

  it("M5: counter delta from a short retained span is partial, not full", () => {
    const points = [
      { t: NOW - 6 * DAY, value: 100 },
      { t: NOW - 5 * DAY, value: 110 },
      { t: NOW - 13 * DAY, value: 50 },
      { t: NOW - 12 * DAY, value: 60 },
    ];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const r = compareCounterWindow(points, current, previous);
    // Current span is 1 day inside a 7-day window → partial.
    expect(r.comparison.coverage).toBe("partial");
    expect(r.comparison.delta).not.toBeNull();
  });
});

describe("review N1: battlestat stale anchor", () => {
  it("no in-window points → gain none (no fabricated 0), closing partial", () => {
    const series = [
      { t: NOW - 20 * DAY, strength: 100, defense: 100, speed: 100, dexterity: 100, total: 400 },
      { t: NOW - 10 * DAY, strength: 120, defense: 110, speed: 110, dexterity: 110, total: 450 },
    ];
    const current = { from: NOW - 7 * DAY, to: NOW };
    const previous = { from: NOW - 14 * DAY, to: NOW - 7 * DAY - 1 };
    const r = compareBattlestatWindow(series, current, previous, NOW);
    // Current window has ZERO observations; closing anchor (−10d) predates it.
    expect(r.gain.coverage).toBe("none");
    expect(r.gain.delta).toBeNull(); // never a fabricated 0 gain at full
    expect(r.closing.coverage).toBe("partial");
    expect(r.closing.current).toBe(450);
  });
});
