/**
 * history routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, parseRange, parsePagination, cursorPrisma, encodeLast } from "./helpers.js";
import { errors } from "../errors.js";
import { getCombatSummary, getCombatTimeline, getCrimesSummary, getCrimesTimeline } from "../services/crimesCombat.js";
import { getDrugsSummary } from "../services/drugs.js";
import { getFactionChains, getFactionLedger, getFactionMembers, getFactionOcs, getFactionOverview, getFactionRankedWars } from "../services/faction.js";
import { getMoneyEvents } from "../services/money.js";
import { getTimeline } from "../services/timeline.js";
import { getTravelHistory, getTravelSummary } from "../services/travel.js";
import { getPrismaClient } from "@tornscope/database";
import { resolveDateRange } from "@tornscope/shared";

export function registerHistoryRoutes(app: FastifyInstance): void {
  app.get("/api/money/events", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const q = req.query as { category?: string; direction?: string; search?: string };
    if (q.direction && !["income", "expense"].includes(q.direction)) throw errors.validation("direction must be income or expense");
    if ((q.category ?? "").length > 100 || (q.search ?? "").length > 100) throw errors.validation("category/search must be ≤100 characters");
    return getMoneyEvents(user.id, range, {
      category: q.category,
      direction: q.direction as "income" | "expense" | undefined,
      search: q.search,
      limit: pagination.limit,
      cursor: pagination.cursor,
    });
  });

  app.get("/api/drugs/summary", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const q = req.query as { drugs?: string };
    if ((q.drugs ?? "").length > 200) throw errors.validation("drugs filter must be ≤200 characters");
    const drugFilter = q.drugs ? q.drugs.split(",").map((d) => d.trim()).filter(Boolean) : null;
    return getDrugsSummary(user.id, range, drugFilter);
  });

  app.get("/api/drugs/history", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const q = req.query as { drugs?: string };
    const drugFilter = q.drugs ? q.drugs.split(",").map((d) => d.trim()).filter(Boolean) : null;
    const summary = await getDrugsSummary(user.id, range, drugFilter);
    return {
      range: summary.range,
      dailySeries: summary.dailySeries,
      byDrug: summary.byDrug,
    };
  });

  app.get("/api/crimes/summary", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getCrimesSummary(user.id, range);
  });

  app.get("/api/crimes/timeline", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    return getCrimesTimeline(user.id, range, pagination.limit, pagination.cursor);
  });

  app.get("/api/combat/summary", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getCombatSummary(user.id, range);
  });

  app.get("/api/combat/timeline", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    return getCombatTimeline(user.id, range, pagination.limit, pagination.cursor);
  });

  app.get("/api/faction/overview", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getFactionOverview(user.id, range);
  });

  app.get("/api/faction/ranked-wars", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getFactionRankedWars(user.id, range);
  });

  app.get("/api/faction/members", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getFactionMembers(user.id, range);
  });

  app.get("/api/faction/chains", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getFactionChains(user.id, range);
  });

  app.get("/api/faction/organized-crimes", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    // "My" identity comes ONLY from this profile's linked Torn account —
    // never from a query parameter (ownership is never client-supplied).
    return getFactionOcs(user.id, range);
  });

  app.get("/api/faction/ledger", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getFactionLedger(user.id, range);
  });

  app.get("/api/rehab", async (req) => {
    const user = currentUser(req);
    const rangeInput = parseRange(req.query as Record<string, unknown>);
    const resolved = resolveDateRange(rangeInput);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const db = getPrismaClient();
    const cursorCondition = pagination.cursor ? cursorPrisma(pagination.cursor) : undefined;
    const rows = await db.rehabEvent.findMany({
      where: {
        userId: user.id,
        occurredAt: { gte: new Date(resolved.from * 1000), lte: new Date(resolved.to * 1000) },
        ...(cursorCondition ? { AND: [cursorCondition] } : {}),
      },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      // AUD-43: limit+1 probe for exact-end (no trailing empty page).
      take: pagination.limit + 1,
    });
    const pageRows = rows.slice(0, pagination.limit);
    return {
      range: { from: resolved.from, to: resolved.to },
      items: pageRows.map((r) => ({
        id: r.id,
        occurredAt: Math.floor(r.occurredAt.getTime() / 1000),
        rehabPercent: r.rehabPercent,
        cost: r.cost === null ? null : Number(r.cost),
        addictionPointsRemoved: r.addictionPointsRemoved,
      })),
      nextCursor: rows.length > pagination.limit ? encodeLast(pageRows) : null,
    };
  });

  app.get("/api/travel/summary", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getTravelSummary(user.id, range);
  });

  app.get("/api/travel/history", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    return getTravelHistory(user.id, range, pagination.limit, pagination.cursor);
  });

  app.get("/api/timeline", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const q = req.query as { type?: string; category?: string; search?: string };
    return getTimeline(user.id, range, {
      type: q.type,
      category: q.category,
      search: q.search,
      limit: pagination.limit,
      cursor: pagination.cursor,
    });
  });

}
