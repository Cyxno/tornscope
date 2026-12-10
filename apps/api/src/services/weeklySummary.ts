import {
  resolvePreviousWindow,
  resolveUtcWeekRange,
  type PeriodSummaryResponse,
  type SyncResource,
} from "@tornscope/shared";
import { compareMoneyWindow, compareNetworthWindow, downgradeForIncompleteWindow } from "@tornscope/analytics";
import { bigintToNumber, getPrismaClient } from "@tornscope/database";
import { AppError } from "../errors.js";
import { buildSummaryForRange } from "./dailySummary.js";
import { loadAvailabilityContext } from "./availability.js";
import { resourceConfidence } from "./confidence.js";
import { fetchCompareSnapshots, toComparisonCoverage } from "./economy.js";

/**
 * Weekly Summary (E-02): the Daily Summary core over a completed (or
 * ongoing, capped-partial) Torn-UTC Monday week — Decision 1 frames.
 * The current week can be viewed but never claims completeness
 * (`week_in_progress`), mirroring the daily `day_in_progress` cap.
 * `compare` carries money-lens and networth deltas vs the previous
 * equal week, computed with the A-01 engine over one widened fetch.
 */
export async function getWeeklySummary(
  user: { id: string; timezone: string; isDemo: boolean },
  weekInput: string | undefined,
): Promise<PeriodSummaryResponse> {
  let week: ReturnType<typeof resolveUtcWeekRange>;
  try {
    week = resolveUtcWeekRange(weekInput);
  } catch (err) {
    throw new AppError("invalid_week", (err as Error).message, 400);
  }
  const range = { from: week.from, to: week.to };
  const core = await buildSummaryForRange(user, range, {
    ongoing: week.ongoing,
    ongoingReason: "week_in_progress",
    quietLabel: "Quiet week",
    accountEventCap: 20,
  });

  const db = getPrismaClient();
  const prevWeek = resolvePreviousWindow(range, "custom");
  const fetchFrom = prevWeek ? prevWeek.from : range.from;
  const moneyRows = await db.moneyEvent.findMany({
    where: { userId: user.id, occurredAt: { gte: new Date(fetchFrom * 1000), lte: new Date(range.to * 1000) } },
    orderBy: { occurredAt: "asc" },
    select: { id: true, occurredAt: true, category: true, subcategory: true, direction: true, amount: true, description: true },
  });
  const cmpSnapshots = await fetchCompareSnapshots(db, user.id, fetchFrom, range.to);
  const moneyEvents = moneyRows.map((r) => ({
    id: r.id,
    occurredAt: Math.floor(r.occurredAt.getTime() / 1000),
    category: r.category,
    subcategory: r.subcategory,
    direction: r.direction as "income" | "expense" | "neutral" | "unknown",
    amount: bigintToNumber(r.amount) ?? 0,
    description: r.description,
  }));
  const availCtx = await loadAvailabilityContext(user.id);
  const currentConf = resourceConfidence(availCtx, "money_logs" as SyncResource, { range });
  const prevConf = prevWeek
    ? resourceConfidence(availCtx, "money_logs" as SyncResource, { range: { from: prevWeek.from, to: prevWeek.to } })
    : null;
  const nowSec = Math.floor(Date.now() / 1000);
  const unknownIn = (w: { from: number; to: number }) =>
    moneyEvents.filter((e) => e.direction === "unknown" && e.occurredAt >= w.from && e.occurredAt <= w.to).length;
  const moneyCmp = compareMoneyWindow(
    moneyEvents,
    range,
    prevWeek,
    {
      current: downgradeForIncompleteWindow(toComparisonCoverage(currentConf), range, nowSec),
      baseline: downgradeForIncompleteWindow(prevConf ? toComparisonCoverage(prevConf) : "unavailable", prevWeek ?? range, nowSec),
    },
    { current: unknownIn(range), baseline: prevWeek ? unknownIn(prevWeek) : 0 },
  );
  const nwCmp = compareNetworthWindow(cmpSnapshots, range, prevWeek);

  const monday = new Date(week.from * 1000);
  const mondayLabel = monday.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

  return {
    ...core,
    periodKind: "week",
    periodKey: week.weekKey,
    label: `Week of ${mondayLabel} (Torn time)`,
    ongoingWeek: week.ongoing,
    compare: {
      currentWindow: { from: range.from, to: range.to, label: "This week" },
      baselineWindow: prevWeek ? { from: prevWeek.from, to: prevWeek.to, label: "Previous week" } : null,
      money: moneyCmp.comparisons,
      networth: { closing: nwCmp.closing, change: nwCmp.change },
    },
  };
}
