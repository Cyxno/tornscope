import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TodayResponse } from "@tornscope/shared";
import { deriveLiveBoard } from "../src/lib/live-now";
import {
  flightProgressPct,
  ledgerDetail,
  ledgerTimersFor,
  readyText,
  resourceTileView,
  scopeLinkFor,
  timerLabel,
} from "../src/lib/live-today";

/**
 * Live/Today compact-dashboard contract (feat/live-today-compact-dashboard).
 * The Today page is a projection of the SAME canonical board the Overview
 * uses (deriveLiveBoard) — these tests pin the projection: resource tiles
 * keep real numbers/no invented timers, the cooldown ledger is in fixed
 * logical order with honest unavailable/none rows, and flight progress is
 * pure timestamp math. No DOM rendering here (suite convention): component
 * composition is pinned by source assertions at the bottom.
 */

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const NOW_MS = 1_750_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const displayTime = () => "12:00";

type Bar = TodayResponse["bars"][keyof TodayResponse["bars"]];
function bar(key: string, label: string, over: Partial<NonNullable<Bar>> = {}): NonNullable<Bar> {
  return {
    key: key as NonNullable<Bar>["key"], label, current: 100, max: 150, percent: 66.7,
    overCap: 0, increment: 1, intervalSeconds: 60, fullAt: null, remainingSeconds: null,
    regenPerHour: 60, regenState: "paused", provenance: "exact", ...over,
  } as NonNullable<Bar>;
}

function payload(over: Partial<TodayResponse> = {}): TodayResponse {
  return {
    fetchedAt: NOW_MS,
    serverTime: NOW_SEC,
    demo: false,
    player: { name: "P", level: 10, status: { state: "Okay", description: null, details: null, until: null } },
    bars: {
      energy: bar("energy", "Energy", { current: 112, fullAt: NOW_SEC + 2280, remainingSeconds: 2280, regenState: "regenerating" }),
      nerve: bar("nerve", "Nerve", { current: 12, max: 40, regenState: "paused" }),
      happy: bar("happy", "Happy", { current: 2500, max: 2500, regenState: "full" }),
      life: bar("life", "Life", { current: 400, max: 150, overCap: 250, regenState: "paused" }),
    },
    cooldowns: {
      drug: { kind: "drug", label: "Drug cooldown", state: "active", endsAt: NOW_SEC + 2820, remainingSeconds: 2820, provenance: "exact" },
      booster: { kind: "booster", label: "Booster cooldown", state: "ready", endsAt: null, remainingSeconds: null, provenance: "exact" },
      medical: null,
    },
    travel: { state: "home", country: null, direction: null, method: null, departedAt: null, landsAt: null, remainingSeconds: null, durationSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: null },
    bank: { state: "none", amount: null, principal: null, profit: null, returnPct: null, annualizedPct: null, durationDays: null, investedAt: null, maturesAt: null, remainingSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: null },
    education: { state: "none", courseId: null, courseName: null, categoryName: null, completesAt: null, remainingSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: null },
    hospital: null,
    jail: null,
    upcoming: [],
    access: { level: 4, type: "Full Access", note: null },
    ...over,
  } as unknown as TodayResponse;
}

const boardOf = (p: TodayResponse, ocs: Parameters<typeof deriveLiveBoard>[1] = null) =>
  deriveLiveBoard(p, ocs, NOW_MS, displayTime);

describe("resource tiles: canonical board values, compact projection", () => {
  const tiles = new Map(boardOf(payload()).bars.map((b) => [b.key, resourceTileView(b)]));

  it("regenerating bar: real current/max, derived pct, real countdown + absolute", () => {
    const t = tiles.get("energy")!;
    expect(t.valueText).toBe("112 / 150");
    expect(t.pctText).toBe("75%");
    expect(t.countdownText).toBe("38m");
    expect(t.absolute).toBe("12:00");
    expect(t.ready).toBe(false);
  });

  it("at-cap bar is Full (only when current >= max agrees)", () => {
    const t = tiles.get("happy")!;
    expect(t.valueText).toBe("2,500 / 2,500");
    expect(t.ready).toBe(true);
    expect(t.countdownText).toBe("Full");
    expect(t.pct).toBe(100);
  });

  it("stacked bar keeps real over-cap numbers and invents no countdown", () => {
    const t = tiles.get("life")!;
    expect(t.valueText).toBe("400 / 150");
    expect(t.stacked).toBe(true);
    expect(t.countdownText).toContain("+250 over cap");
    expect(t.ready).toBe(false);
  });

  it("paused/unknown regen renders an en-dash, never Full, never a timer", () => {
    const t = tiles.get("nerve")!;
    expect(t.valueText).toBe("12 / 40");
    expect(t.countdownText).toBe("—");
    expect(t.ready).toBe(false);
  });
});

describe("cooldown-center ledger: fixed order + honest synthesized rows", () => {
  it("orders drug → booster → medical → education → bank with a null cooldown as unavailable", () => {
    const p = payload();
    const rows = ledgerTimersFor(p, boardOf(p), "pending");
    expect(rows.map((r) => r.key)).toEqual(["cd-drug", "cd-booster", "cd-medical", "education", "bank"]);
    const medical = rows.find((r) => r.key === "cd-medical")!;
    expect(medical.ready).toBe(false);
    expect(medical.relative).toBeNull();
    expect(medical.state).toBeNull(); // component renders "Unavailable"
    expect(rows.find((r) => r.key === "bank")!.state).toBe("None active");
    expect(rows.find((r) => r.key === "education")!.state).toBe("None active");
    expect(rows.find((r) => r.key === "cd-booster")!.ready).toBe(true);
    expect(readyText(rows.find((r) => r.key === "cd-booster")!)).toBe("Ready");
  });

  it("unavailable bank/education name the required access; complete education is a Complete ready row", () => {
    const p = payload({
      bank: { state: "unavailable", amount: null, principal: null, profit: null, returnPct: null, annualizedPct: null, durationDays: null, investedAt: null, maturesAt: null, remainingSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: "Limited" },
      education: { state: "complete", courseId: 9, courseName: "BSc Computing", categoryName: "Software Engineering", completesAt: NOW_SEC - 60, remainingSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: null },
    } as Partial<TodayResponse>);
    const rows = ledgerTimersFor(p, boardOf(p), "pending");
    expect(rows.find((r) => r.key === "bank")!.state).toBe("Requires Limited");
    const edu = rows.find((r) => r.key === "education")!;
    expect(edu.ready).toBe(true);
    expect(readyText(edu)).toBe("Complete");
  });

  it("failed OC fetch synthesizes one Unavailable OC row; participating OC joins after medical", () => {
    const p = payload();
    const failed = ledgerTimersFor(p, boardOf(p), "failed");
    const ocFail = failed.find((r) => r.key === "oc")!;
    expect(ocFail).toBeDefined();
    expect(ocFail.relative).toBeNull();
    expect(failed.map((r) => r.key)).toEqual(["cd-drug", "cd-booster", "cd-medical", "oc", "education", "bank"]);

    const mine = [{ name: "Museum Exhibit Heist", tier: 5, status: "Planning", readyAt: NOW_SEC + 3900, myParticipation: true }];
    const withOc = ledgerTimersFor(p, boardOf(p, mine), "loaded");
    const oc = withOc.find((r) => r.key === "oc")!;
    expect(oc.label).toContain("Museum Exhibit Heist");
    expect(ledgerDetail(oc, p.bank, p.education)).toBe("Planning");
    expect(scopeLinkFor(oc)?.href).toBe("/faction");
  });

  it("mature bank is the collect action: warning-ready copy + payout/profit detail line", () => {
    const p = payload({
      bank: { state: "mature", amount: 12_480_000, principal: 12_170_000, profit: 310_000, returnPct: 2.55, annualizedPct: 31.1, durationDays: 30, investedAt: NOW_SEC - 86400, maturesAt: null, remainingSeconds: null, provenance: "exact", unavailableReason: null, requiredAccess: null },
    } as Partial<TodayResponse>);
    const rows = ledgerTimersFor(p, boardOf(p), "loaded");
    const bank = rows.find((r) => r.key === "bank")!;
    expect(bank.ready).toBe(true);
    expect(readyText(bank)).toBe("Ready to collect");
    const detail = ledgerDetail(bank, p.bank, p.education)!;
    expect(detail).toContain("Payout");
    expect(detail).toContain("profit");
    expect(scopeLinkFor(bank)?.href).toBe("/money");
  });

  it("education detail names the course; cooldown rows carry no detail", () => {
    const p = payload({
      education: { state: "active", courseId: 9, courseName: "BSc Computing", categoryName: "Software Engineering", completesAt: NOW_SEC + 86400, remainingSeconds: 86400, provenance: "exact", unavailableReason: null, requiredAccess: null },
    } as Partial<TodayResponse>);
    const rows = ledgerTimersFor(p, boardOf(p), "loaded");
    expect(ledgerDetail(rows.find((r) => r.key === "education")!, p.bank, p.education)).toBe("BSc Computing · Software Engineering");
    expect(ledgerDetail(rows.find((r) => r.key === "cd-drug")!, p.bank, p.education)).toBeNull();
    expect(scopeLinkFor(rows.find((r) => r.key === "education")!)?.href).toBe("/education");
  });

  it("timer labels drop the redundant suffix", () => {
    expect(timerLabel("Drug cooldown")).toBe("Drug");
    expect(timerLabel("Bank")).toBe("Bank");
  });
});

describe("flight progress: pure timestamp math", () => {
  const flying = { state: "traveling" as const, departedAt: NOW_SEC - 3600, landsAt: NOW_SEC + 3600 };
  it("mid-flight is proportional, clamped at both ends", () => {
    expect(flightProgressPct(flying, NOW_SEC)).toBeCloseTo(50, 5);
    expect(flightProgressPct(flying, NOW_SEC - 7200)).toBe(0);
    expect(flightProgressPct(flying, NOW_SEC + 7200)).toBe(100);
  });
  it("no honest progress outside a well-formed flight", () => {
    expect(flightProgressPct({ state: "home", departedAt: null, landsAt: null }, NOW_SEC)).toBeNull();
    expect(flightProgressPct(null, NOW_SEC)).toBeNull();
    expect(flightProgressPct({ state: "traveling", departedAt: NOW_SEC, landsAt: NOW_SEC }, NOW_SEC)).toBeNull();
    expect(flightProgressPct({ state: "traveling", departedAt: null, landsAt: NOW_SEC + 60 }, NOW_SEC)).toBeNull();
  });
});

describe("Today page composition pins (compact dashboard, preserved semantics)", () => {
  const page = read("../src/routes/today/+page.svelte");
  const resourceBars = read("../src/lib/components/ResourceBars.svelte");
  const timerLedger = read("../src/lib/components/TimerLedger.svelte");

  it("delegates every state decision to the canonical board (single derivation)", () => {
    expect(page).toContain("deriveLiveBoard(data, ocs, serverNowMs, td.displayTime)");
    expect(page).toContain("ledgerTimersFor(data, liveBoard, ocsState)");
    // No parallel full/cooldown decision logic may creep back into the page.
    expect(page).not.toMatch(/regenState\s*===\s*"full"/);
    expect(page).not.toMatch(/cooldownDisplay\(/);
  });

  it("resources use the compact tile grid (2×2 mobile, 4-across desktop) with progressbar semantics", () => {
    expect(resourceBars).toContain("grid-cols-2");
    expect(resourceBars).toContain("lg:grid-cols-4");
    expect(resourceBars).toContain('role="progressbar"');
    expect(page).toContain("<ResourceBars bars={liveBoard.bars}");
  });

  it("cooldown center is the ledger, not oversized per-timer cards", () => {
    expect(page).toContain("<TimerLedger items={ledgerTimers}");
    expect(timerLedger).toContain('data-testid="timer-ledger"');
    expect(timerLedger).toContain("chip-positive");
    expect(page).toContain("Cooldown center");
  });

  it("live behavior is preserved: poll, stale recheck, visibility, refresh", () => {
    expect(page).toContain("POLL_MS = 45_000");
    expect(page).toContain("visibilitychange");
    expect(page).toContain("staleRecheck = setTimeout");
    expect(page).toContain("plausibleClockOffsetMs(data.fetchedAt, Date.now())");
  });
});
