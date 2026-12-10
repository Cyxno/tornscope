import { describe, expect, it } from "vitest";
import { aggregateStopReason, historyBoundaryTs } from "../../worker/src/sync/handlers.js";
import { assembleTripsFromTransitionRows } from "@tornscope/database";

/**
 * History-boundary semantics:
 * - initial backfill boundary = now - configured days (30/90/180/365 all valid)
 * - incremental boundary = last cursor (never re-walks the full window)
 * - the boundary-crossing page may be fetched, but the handler must not
 *   persist rows from before the requested window
 */

const DAY = 86_400;
const NOW = 1_788_633_600; // 2026-09-05 12:00:00 UTC

describe("historyBoundaryTs", () => {
  it("180-day default boundary", () => {
    expect(historyBoundaryTs(null, 180, NOW)).toBe(NOW - 180 * DAY);
  });

  it("30-day configured boundary", () => {
    expect(historyBoundaryTs(null, 30, NOW)).toBe(NOW - 30 * DAY);
  });

  it("365-day configured boundary", () => {
    expect(historyBoundaryTs(null, 365, NOW)).toBe(NOW - 365 * DAY);
  });

  it("incremental syncs use the last cursor, never the full window", () => {
    const cursor = BigInt(NOW - 2 * DAY);
    expect(historyBoundaryTs(cursor, 180, NOW)).toBe(NOW - 2 * DAY);
    expect(historyBoundaryTs(cursor, 30, NOW)).toBe(NOW - 2 * DAY);
  });

  it("incremental boundary is independent of the configured history depth", () => {
    const cursor = BigInt(NOW - 600);
    expect(historyBoundaryTs(cursor, 3650, NOW)).toBe(NOW - 600);
  });
});

describe("boundary-crossing page persistence filter", () => {
  // Mirrors the handler's insert filter: initial backfill persists only rows
  // at/after the boundary, even when Torn's boundary-crossing page carries
  // years-older rows (a low-volume category's whole history fits on one page).
  function persistFilter(logTimestamp: number, initialBackfill: boolean, boundary: number): boolean {
    return !(initialBackfill && logTimestamp < boundary);
  }

  it("keeps rows inside the requested window", () => {
    const boundary = NOW - 180 * DAY;
    expect(persistFilter(boundary, true, boundary)).toBe(true);
    expect(persistFilter(boundary + 3600, true, boundary)).toBe(true);
  });

  it("drops years-older rows carried by the crossing page", () => {
    const boundary = NOW - 180 * DAY;
    const year2020 = Date.UTC(2020, 0, 10) / 1000;
    expect(persistFilter(year2020, true, boundary)).toBe(false);
  });

  it("incremental syncs keep everything (dedup makes replay safe)", () => {
    const boundary = NOW - 2 * DAY;
    expect(persistFilter(NOW - 400 * DAY, false, boundary)).toBe(true);
  });
});

describe("permanent travel history survives source retention", () => {
  it("assembled trips persist as long as their stored transitions do — old trips are not dropped", () => {
    // A trip from March (well before Torn's ~60-day arrive-log retention)
    // that is fully stored must still assemble: raw stored history is the
    // permanent source of truth.
    const depart = Date.UTC(2026, 2, 10) / 1000; // 2026-03-10
    const arrive = depart + 3600;
    const returnHome = depart + 6 * 3600;
    const { trips } = assembleTripsFromTransitionRows([
      { id: "d", occurredAt: new Date(depart * 1000), type: "DEPARTED_TORN", country: "Switzerland", countryId: 8 },
      { id: "a", occurredAt: new Date(arrive * 1000), type: "ARRIVED_ABROAD", country: "Switzerland", countryId: 8 },
      { id: "h", occurredAt: new Date((arrive + 1800) * 1000), type: "DEPARTED_ABROAD", country: "Switzerland", countryId: 8 },
      { id: "r", occurredAt: new Date(returnHome * 1000), type: "ARRIVED_TORN", country: "Torn", countryId: 1 },
    ]);
    expect(trips).toHaveLength(1);
    expect(trips[0]!.status).toBe("completed");
    expect(trips[0]!.returnedAt).not.toBeNull();
  });

  it("unattached purchases stay unattached when no trip evidence exists — never invented into a trip", () => {
    // Item abroad buy evidence survives but depart/arrive logs are gone:
    // assembly must produce NO trip from a purchase alone.
    const purchaseTime = Date.UTC(2026, 1, 15) / 1000; // 2026-02-15
    const { trips, unmatched } = assembleTripsFromTransitionRows([
      { id: "p", occurredAt: new Date(purchaseTime * 1000), type: "ITEM_PURCHASE", country: "UAE", countryId: 11 },
    ]);
    expect(trips).toHaveLength(0);
    expect(unmatched).toBe(0); // purchases are handled by the linking pass, not the state machine
  });
});

describe("travel source exhaustion reporting", () => {
  it("all-categories exhausted reports source_exhausted (honest stop)", () => {
    expect(aggregateStopReason(["source_exhausted", "source_exhausted"])).toBe("source_exhausted");
  });

  it("a category that reached the boundary reports boundary reached", () => {
    expect(aggregateStopReason(["history_boundary_reached"])).toBe("history_boundary_reached");
  });

  it("any incomplete category keeps the resource visibly incomplete", () => {
    expect(aggregateStopReason(["history_boundary_reached", "max_pages"])).toBe("max_pages");
  });
});

/* ------------------------------------------------------------------------ */
/* Per-category cursors                                                      */
/* ------------------------------------------------------------------------ */

import {
  CURSOR_OVERLAP_SECONDS,
  advanceCursor,
  bridgeSeedTimestamp,
  categoryPageAllowance,
  gatedAdvanceCursor,
  nextWalkResume,
  planCategoryWalk,
  resolveWalkPlan,
  walkReachedBoundary,
  chainNewestSeen,
  EMPTY_WALK_RESUME,
  type WalkResumeFields,
} from "../../worker/src/sync/handlers.js";

describe("planCategoryWalk (per-category cursors)", () => {
  it("independent categories get independent plans", () => {
    const bank = planCategoryWalk(BigInt(NOW - 3 * DAY), 180, NOW);
    const bazaar = planCategoryWalk(BigInt(NOW - 30), 180, NOW);
    expect(bank.boundaryTs).toBe(NOW - 3 * DAY - CURSOR_OVERLAP_SECONDS);
    expect(bazaar.boundaryTs).toBe(NOW - 30 - CURSOR_OVERLAP_SECONDS);
    // Bank never walks based on Bazaar's cursor.
    expect(bank.boundaryTs).not.toBe(bazaar.boundaryTs);
  });

  it("a low-volume category with an old cursor still plans from its OWN cursor", () => {
    // Bank's last log is 3 days ago; the resource cursor of another category
    // (30s ago) must not influence this plan.
    const plan = planCategoryWalk(BigInt(NOW - 3 * DAY), 180, NOW);
    expect(plan.initial).toBe(false);
    expect(plan.persistFromTs).toBe(0);
  });

  it("a category seen for the first time gets a full-window initial backfill", () => {
    const plan = planCategoryWalk(null, 180, NOW);
    expect(plan.initial).toBe(true);
    expect(plan.boundaryTs).toBe(NOW - 180 * DAY);
    expect(plan.persistFromTs).toBe(NOW - 180 * DAY);
  });

  it("a new category under a 30-day config gets the 30-day window; 365 gets a year", () => {
    expect(planCategoryWalk(null, 30, NOW).boundaryTs).toBe(NOW - 30 * DAY);
    expect(planCategoryWalk(null, 365, NOW).boundaryTs).toBe(NOW - 365 * DAY);
  });
});

describe("advanceCursor (same-second safety)", () => {
  it("advances to newest-seen minus the overlap window", () => {
    expect(advanceCursor(NOW, BigInt(NOW - DAY))).toBe(BigInt(NOW - CURSOR_OVERLAP_SECONDS));
  });

  it("never moves a cursor backwards", () => {
    const recent = BigInt(NOW - 10);
    expect(advanceCursor(NOW - DAY, recent)).toBe(recent);
  });

  it("keeps the previous cursor when nothing was seen", () => {
    expect(advanceCursor(null, BigInt(123))).toBe(BigInt(123));
    expect(advanceCursor(0, BigInt(123))).toBe(BigInt(123));
  });

  it("the overlap re-fetches same-second rows straddling the cursor", () => {
    // Multiple Torn logs can share one second. The next walk's boundary sits
    // BELOW the stored cursor by the overlap, so any row sharing the cursor
    // second is re-fetched and re-persisted (dedup is idempotent).
    const cursor = BigInt(NOW - CURSOR_OVERLAP_SECONDS);
    const nextPlan = planCategoryWalk(cursor, 180, NOW);
    expect(nextPlan.boundaryTs).toBe(Number(cursor) - CURSOR_OVERLAP_SECONDS);
    // A row at the exact cursor second is strictly above the next boundary.
    expect(Number(cursor) > nextPlan.boundaryTs).toBe(true);
  });
});

/* ------------------------------------------------------------------------ */
/* P0-06: incomplete walks must not advance past the un-walked segment      */
/* ------------------------------------------------------------------------ */

describe("walkReachedBoundary (P0-06 completeness gate)", () => {
  it("only boundary-reached and source-exhausted prove completeness", () => {
    expect(walkReachedBoundary("history_boundary_reached")).toBe(true);
    expect(walkReachedBoundary("source_exhausted")).toBe(true);
    expect(walkReachedBoundary("max_pages")).toBe(false);
    expect(walkReachedBoundary("cursor_stalled")).toBe(false);
    expect(walkReachedBoundary("callback_stop")).toBe(false);
  });
});

describe("gatedAdvanceCursor (P0-06 cursor-gap fix)", () => {
  it("advances exactly like advanceCursor on completed walks", () => {
    expect(gatedAdvanceCursor(NOW, BigInt(NOW - DAY), "history_boundary_reached")).toBe(
      BigInt(NOW - CURSOR_OVERLAP_SECONDS),
    );
    expect(gatedAdvanceCursor(NOW, BigInt(NOW - DAY), "source_exhausted")).toBe(
      BigInt(NOW - CURSOR_OVERLAP_SECONDS),
    );
  });

  it("keeps the previous cursor on a max_pages walk (segment below stays reachable)", () => {
    const previous = BigInt(NOW - 3 * DAY);
    const gated = gatedAdvanceCursor(NOW, previous, "max_pages");
    expect(gated).toBe(previous);
    // The next plan still walks down to the OLD cursor, covering the
    // segment the capped walk never reached.
    const nextPlan = planCategoryWalk(gated, 180, NOW);
    expect(nextPlan.initial).toBe(false);
    expect(nextPlan.boundaryTs).toBe(NOW - 3 * DAY - CURSOR_OVERLAP_SECONDS);
  });

  it("an initial backfill stopped by max_pages stays initial (null kept)", () => {
    expect(gatedAdvanceCursor(NOW, null, "max_pages")).toBeNull();
    expect(gatedAdvanceCursor(NOW, null, "cursor_stalled")).toBeNull();
    // …so the next run re-enters initial mode and replays safely (dedup).
    expect(planCategoryWalk(gatedAdvanceCursor(NOW, null, "max_pages"), 180, NOW).initial).toBe(true);
  });

  it("never advances for callback_stop either (conservative superset)", () => {
    const previous = BigInt(NOW - DAY);
    expect(gatedAdvanceCursor(NOW, previous, "callback_stop")).toBe(previous);
  });
});

/* ------------------------------------------------------------------------ */
/* C1: bridge seeding must not skip the initial window                       */
/* ------------------------------------------------------------------------ */

describe("bridgeSeedTimestamp (C1)", () => {
  it("caps a recent watermark at the initial-window start (existing user, new category)", () => {
    const watermark = BigInt(NOW - 600); // money_logs ran 10 min ago
    const seed = bridgeSeedTimestamp(watermark, 180, NOW);
    expect(seed).toBe(BigInt(NOW - 180 * DAY));
    // The seeded plan walks the FULL initial window — not just the newest page.
    const plan = planCategoryWalk(seed, 180, NOW);
    expect(plan.boundaryTs).toBe(NOW - 180 * DAY - CURSOR_OVERLAP_SECONDS);
  });

  it("an older watermark seeds deeper than the window (never shallower)", () => {
    const watermark = BigInt(NOW - 400 * DAY);
    expect(bridgeSeedTimestamp(watermark, 180, NOW)).toBe(watermark);
  });
});

/* ------------------------------------------------------------------------ */
/* C2: resumable walks (dense categories, budget segments, restart)          */
/* ------------------------------------------------------------------------ */

describe("resolveWalkPlan + nextWalkResume (C2)", () => {
  it("without resume state, identical to planCategoryWalk", () => {
    const a = resolveWalkPlan(BigInt(NOW - DAY), EMPTY_WALK_RESUME, 180, NOW);
    const b = planCategoryWalk(BigInt(NOW - DAY), 180, NOW);
    expect(a.boundaryTs).toBe(b.boundaryTs);
    expect(a.initial).toBe(b.initial);
    expect(a.resumeBefore).toBeNull();
  });

  it("dense initial walk (>40k rows): segment 1 incomplete → resume persisted; segment 2 completes → cleared", () => {
    // Segment 1: initial 180d walk capped at 300 pages (budget), oldest seen 100d ago.
    const plan1 = resolveWalkPlan(null, EMPTY_WALK_RESUME, 180, NOW);
    expect(plan1.initial).toBe(true);
    const oldest1 = NOW - 100 * DAY;
    const resume1 = nextWalkResume(plan1, "max_pages", oldest1, NOW, EMPTY_WALK_RESUME);
    expect(resume1.walkBoundary).toBe(BigInt(NOW - 180 * DAY));
    expect(resume1.walkResumeBefore).toBe(BigInt(oldest1 + CURSOR_OVERLAP_SECONDS));
    expect(resume1.walkInitial).toBe(true);
    // Cursor must NOT have advanced past the gap.
    expect(gatedAdvanceCursor(NOW, null, "max_pages")).toBeNull();

    // Simulated worker restart: only the persisted fields survive.
    const revived: WalkResumeFields = {
      walkBoundary: resume1.walkBoundary,
      walkResumeBefore: resume1.walkResumeBefore,
      walkInitial: resume1.walkInitial,
    };
    const plan2 = resolveWalkPlan(null, revived, 180, NOW);
    expect(plan2.resumeBefore).toBe(oldest1 + CURSOR_OVERLAP_SECONDS);
    expect(plan2.boundaryTs).toBe(NOW - 180 * DAY); // original boundary preserved
    expect(plan2.initial).toBe(true);
    expect(plan2.persistFromTs).toBe(NOW - 180 * DAY);

    // Segment 2 completes: resume cleared, cursor finally advances.
    const resume2 = nextWalkResume(plan2, "history_boundary_reached", NOW - 180 * DAY, NOW - 100 * DAY, revived);
    expect(resume2).toEqual(EMPTY_WALK_RESUME);
    expect(gatedAdvanceCursor(NOW, null, "history_boundary_reached")).toBe(BigInt(NOW - CURSOR_OVERLAP_SECONDS));
  });

  it("incremental resumed walk keeps persistFrom=0 semantics", () => {
    const resume: WalkResumeFields = {
      walkBoundary: BigInt(NOW - 30 * DAY),
      walkResumeBefore: BigInt(NOW - 10 * DAY),
      walkInitial: false,
    };
    const plan = resolveWalkPlan(BigInt(NOW - 40 * DAY), resume, 180, NOW);
    expect(plan.initial).toBe(false);
    expect(plan.persistFromTs).toBe(0);
    expect(plan.boundaryTs).toBe(NOW - 30 * DAY);
    expect(plan.resumeBefore).toBe(NOW - 10 * DAY);
  });

  it("incomplete walk with no rows seen keeps previous resume state (never clobbers)", () => {
    const prev: WalkResumeFields = { walkBoundary: BigInt(123), walkResumeBefore: BigInt(999), walkInitial: true };
    const plan = resolveWalkPlan(null, prev, 180, NOW);
    expect(nextWalkResume(plan, "callback_stop", null, null, prev)).toBe(prev);
  });

  it("source_exhausted also clears resume state", () => {
    const plan = resolveWalkPlan(null, EMPTY_WALK_RESUME, 180, NOW);
    expect(nextWalkResume(plan, "source_exhausted", NOW - DAY, NOW, EMPTY_WALK_RESUME)).toEqual(EMPTY_WALK_RESUME);
  });
});

describe("categoryPageAllowance (C2 budget)", () => {
  it("first category gets at most the run budget; later segments shrink to the remainder", () => {
    expect(categoryPageAllowance(0, 300)).toBe(300);
    expect(categoryPageAllowance(250, 300)).toBe(50);
    expect(categoryPageAllowance(300, 300)).toBe(1); // caller budget-gates starts; segment stays bounded
    expect(categoryPageAllowance(0, 10_000)).toBe(400); // absolute cap binds when budget is huge
  });

  it("a 450-page walk drains in bounded segments without starving siblings", () => {
    // Simulate: dense cat pages remaining 450, budget 300/run, sibling needs 3 pages.
    let walked = 0;
    let pagesThisRun = 0;
    let runs = 0;
    while (walked < 450 && runs < 10) {
      runs += 1;
      pagesThisRun = 0;
      // Dense category segment (priority rotation lets sibling in after segment 1).
      const seg = Math.min(categoryPageAllowance(pagesThisRun, 300), 450 - walked);
      walked += seg;
      pagesThisRun += seg;
      if (walked >= 450 && pagesThisRun < 300) pagesThisRun += 3; // sibling processed same run once dense drains
    }
    expect(walked).toBe(450);
    expect(runs).toBe(2); // 300 + 150: drains, does not livelock
  });
});

describe("C2 HIGH-1 fixed-point regression (chain-global newest)", () => {
  it("completion cursor advances from chain-global newest, not the final segment local max", () => {
    const plan1 = resolveWalkPlan(null, EMPTY_WALK_RESUME, 180, NOW);
    const oldest1 = NOW - 100 * DAY;
    const resume1 = nextWalkResume(plan1, "max_pages", oldest1, NOW, EMPTY_WALK_RESUME);
    expect(resume1.walkNewestSeen).toBe(BigInt(NOW));
    const revived: WalkResumeFields = { ...resume1 };
    const plan2 = resolveWalkPlan(null, revived, 180, NOW);
    // Segment 2 sees only old rows (its local max ≈ oldest1).
    const resume2 = nextWalkResume(plan2, "history_boundary_reached", NOW - 180 * DAY, oldest1, revived);
    expect(resume2).toEqual(EMPTY_WALK_RESUME);
    // Cursor lands at true newest − overlap (steady-state incremental next run),
    // NOT at segment-local max − overlap (the old fixed-point).
    expect(gatedAdvanceCursor(chainNewestSeen(revived, oldest1), null, "history_boundary_reached")).toBe(
      BigInt(NOW - CURSOR_OVERLAP_SECONDS),
    );
  });

  it("resumeBefore never regresses upward across segments (monotone clamp)", () => {
    const prev: WalkResumeFields = {
      walkBoundary: BigInt(NOW - 180 * DAY),
      walkResumeBefore: BigInt(NOW - 100 * DAY),
      walkInitial: true,
      walkNewestSeen: BigInt(NOW),
    };
    const plan = resolveWalkPlan(null, prev, 180, NOW);
    // Segment spans <120s above the previous resume point: raw would be prev+~60.
    const next = nextWalkResume(plan, "max_pages", NOW - 100 * DAY + 60, NOW - 100 * DAY + 120, prev);
    expect(next.walkResumeBefore).toBe(BigInt(NOW - 100 * DAY));
  });

  it("budget sharing: allowance splits remaining budget across still-due categories", () => {
    expect(categoryPageAllowance(0, 300, 400, 3)).toBe(100);
    expect(categoryPageAllowance(200, 300, 400, 2)).toBe(50);
    expect(categoryPageAllowance(0, 300, 400, 1)).toBe(300);
  });
});
