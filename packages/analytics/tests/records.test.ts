/**
 * C-01 records consolidation: definitions preserved verbatim (characterised
 * against the incumbent detectors on identical inputs), honest window
 * descriptors, period slicing, defensive Torn-counter extraction, and
 * empty-history nulls (never fabricated records).
 */
import { describe, expect, it } from "vitest";
import { buildPersonalRecords, extractTornHighWaters } from "../src/records.js";
import { buildFinancialRecords } from "../src/economy-intelligence.js";
import { buildDrugStreak } from "../src/drugs.js";
import { buildTrainingIntelligence } from "../src/training-intelligence.js";
import type { NetworthSnapshotFields } from "../src/networth.js";
import type { MoneyEventLike } from "../src/money.js";
import type { TrainingSession } from "../src/progression.js";

const DAY = 86_400;
const T0 = Date.UTC(2026, 0, 5, 12) / 1000; // a Monday

function snap(daysAgo: number, total: number, wallet = total): NetworthSnapshotFields {
  const base: NetworthSnapshotFields = {
    capturedAt: T0 - daysAgo * DAY,
    total,
    pending: 0,
    wallet,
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
  return base;
}

function money(daysAgo: number, category: string, amount: number, direction: MoneyEventLike["direction"]): MoneyEventLike {
  return { id: `${daysAgo}-${category}-${amount}`, occurredAt: T0 - daysAgo * DAY + 3600, category, direction, amount };
}

function session(startedAt: number, gymGain: number | null, gainPerEnergy: number | null): TrainingSession {
  return {
    startedAt,
    endedAt: startedAt + 1800,
    energySpent: 100,
    energyKnown: true,
    gains: null,
    gymGain,
    totalGain: gymGain,
    nonGymJobGain: 0,
    friendTrains: 0,
    gainPerEnergy,
    primaryStat: "strength",
    inference: "likely",
    evidence: [],
    bracketShared: false,
  };
}

const baseInput = {
  networthSnapshots: [snap(30, 100), snap(10, 250), snap(0, 180)],
  moneyEvents: [
    money(20, "salary", 1000, "income"),
    money(2, "salary", 5000, "income"),
    money(1, "gym", -300, "expense"),
    money(0, "bazaar", 999999, "income"), // conversion — must NOT become best income day
  ],
  travelTrips: [],
  drugEvents: [
    { occurredAt: T0 - 9 * DAY, outcome: "success" },
    { occurredAt: T0 - 8 * DAY, outcome: "success" },
    { occurredAt: T0 - 7 * DAY, outcome: "overdose" },
    { occurredAt: T0 - 2 * DAY, outcome: "success" },
  ],
  sessions: [
    session(T0 - 40 * DAY, 100, 2),
    session(T0 - 40 * DAY + 3600, 120, 4),
    session(T0 - 1 * DAY, 50, 1),
  ] as TrainingSession[],
  counters: { killstreakBest: 42, largestMug: 123456, at: T0 },
};

describe("buildPersonalRecords — definitions preserved", () => {
  it("financial records are byte-identical to buildFinancialRecords on the same inputs", () => {
    const r = buildPersonalRecords(baseInput);
    const direct = buildFinancialRecords({
      networthSnapshots: baseInput.networthSnapshots,
      moneyEvents: baseInput.moneyEvents,
      travelTrips: baseInput.travelTrips,
    });
    expect(r.financial).toEqual(direct);
    expect(r.financial.highestNetWorth).toEqual({ value: 250, at: T0 - 10 * DAY, provenance: "exact" });
    expect(r.financial.bestIncomeDay?.value).toBe(5000); // salary, not the bazaar conversion
    expect(r.financial.largestExpenseDay?.value).toBe(300);
    expect(r.financial.highestDailyWealthGrowth?.value).toBe(150); // 100 → 250 consecutive jump
  });

  it("training records match buildTrainingIntelligence records over the same sessions", () => {
    const r = buildPersonalRecords(baseInput);
    const direct = buildTrainingIntelligence({
      now: T0,
      sessions: baseInput.sessions,
      energyCappedHours: [],
    });
    expect(r.training.bestGainPerEnergyDay).toEqual(direct.records.bestGainPerEnergyDay);
    expect(r.training.bestStatGainDay).toEqual(direct.records.bestStatGainDay);
    expect(r.training.bestWeek).toEqual(direct.records.bestWeek);
    expect(r.training.provenance).toBe("inferred");
  });

  it("streak matches buildDrugStreak (overdose resets; longest spans the reset)", () => {
    const r = buildPersonalRecords(baseInput);
    expect(r.streaks.overall).toEqual(buildDrugStreak(baseInput.drugEvents));
    expect(r.streaks.overall.longest).toBe(2);
    expect(r.streaks.overall.current).toBe(1);
  });

  it("window descriptors are honest: financial all-time span, training coverage span", () => {
    const r = buildPersonalRecords(baseInput);
    expect(r.financialWindow.kind).toBe("all_time");
    expect(r.financialWindow.from).toBe(T0 - 30 * DAY);
    expect(r.training.window.kind).toBe("coverage");
    expect(r.training.window.from).toBe(T0 - 40 * DAY);
  });
});

describe("buildPersonalRecords — period slice", () => {
  it("period records reuse definitions over in-period rows only", () => {
    const r = buildPersonalRecords({
      ...baseInput,
      period: { from: T0 - 3 * DAY, to: T0, label: "Last 3 days" },
    });
    expect(r.periodFinancial).not.toBeNull();
    expect(r.periodFinancial!.window).toMatchObject({ kind: "period", label: "Last 3 days" });
    expect(r.periodFinancial!.records.highestNetWorth?.value).toBe(180); // only snap(0) in period
    expect(r.periodFinancial!.records.bestIncomeDay?.value).toBe(5000);
    // All-time remains untouched by the slice.
    expect(r.financial.highestNetWorth?.value).toBe(250);
  });

  it("without a period, periodFinancial is null", () => {
    expect(buildPersonalRecords(baseInput).periodFinancial).toBeNull();
  });
});

describe("buildPersonalRecords — empty history", () => {
  it("every record nulls out; streaks are the zero streak with no last use", () => {
    const r = buildPersonalRecords({
      networthSnapshots: [],
      moneyEvents: [],
      travelTrips: [],
      drugEvents: [],
      sessions: [],
      counters: { killstreakBest: null, largestMug: null, at: null },
    });
    expect(r.financial.highestNetWorth).toBeNull();
    expect(r.financial.bestIncomeDay).toBeNull();
    expect(r.training.bestWeek).toBeNull();
    expect(r.streaks.overall.lastUseAt).toBeNull();
    expect(r.tornHighWaters.killstreakBest).toBeNull();
    expect(r.financialWindow.from).toBeNull();
  });
});

describe("extractTornHighWaters", () => {
  it("reads the ACCOUNT_COUNTERS paths defensively", () => {
    const hw = extractTornHighWaters(
      { attacking: { killstreak: { best: 17 }, networth: { largest_mug: 999 } } },
      T0,
    );
    expect(hw.killstreakBest).toEqual({ value: 17, at: T0, provenance: "exact", source: "torn_counter" });
    expect(hw.largestMug?.value).toBe(999);
  });

  it("missing/garbage shapes yield nulls, never zeros", () => {
    expect(extractTornHighWaters(null, T0).killstreakBest).toBeNull();
    expect(extractTornHighWaters({ attacking: { killstreak: { best: "x" } } }, T0).killstreakBest).toBeNull();
    expect(extractTornHighWaters("nope", null).largestMug).toBeNull();
  });
});
