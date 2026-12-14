/**
 * overview routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, parseRange, parseCompare, parsePagination } from "./helpers.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import { getDailySummary } from "../services/dailySummary.js";
import { getDashboard } from "../services/dashboard.js";
import { getEconomySummary } from "../services/economy.js";
import { getEducationProgress } from "../services/education.js";
import { getEnergySummary } from "../services/energy.js";
import { exportLogs, getLogs, getLogsMeta } from "../services/logs.js";
import { getMerits } from "../services/merits.js";
import { getMoneySummary } from "../services/money.js";
import { getNetworth } from "../services/networth.js";
import { getProgression } from "../services/progression.js";
import { getStocks } from "../services/stocks.js";
import { getToday } from "../services/today.js";
import { getWeeklySummary } from "../services/weeklySummary.js";
import { buildAccountEffects } from "@tornscope/analytics";

export function registerOverviewRoutes(app: FastifyInstance): void {
  app.get("/api/dashboard", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getDashboard(user.id, range, parseCompare(req.query as Record<string, unknown>));
  });

  // Live status: absolute timestamps + client-side countdowns; short-lived
  // server cache keeps Torn API request volume low.
  app.get("/api/today", async (req) => {
    const user = currentUser(req);
    return getToday(user);
  });

  // Merits: live merits + official catalog enrichment (see services/merits.ts).
  // Account effects (2.8.4): combined active bonuses over merits + completed
  // education — read-time derivation, both sources already cached.
  app.get("/api/merits", async (req) => {
    const user = currentUser(req);
    const [merits, educationResult] = await Promise.all([getMerits(user), getEducationProgress(user)]);
    const combined = buildAccountEffects(merits.effects, educationResult.education?.earned.effects ?? null);
    return { ...merits, accountEffects: combined.effects, unknownEducationEffects: combined.unknownEducationEffects };
  });

  // Stocks: holdings, benefit blocks, valuations (see services/stocks.ts).
  app.get("/api/stocks", async (req) => {
    const user = currentUser(req);
    return getStocks(user);
  });

  // Daily Summary: one calendar day (user timezone) — GET /api/daily-summary?date=YYYY-MM-DD
  app.get("/api/daily-summary", async (req) => {
    const user = currentUser(req);
    const q = req.query as Record<string, unknown>;
    const date = typeof q.date === "string" && q.date.trim() !== "" ? q.date.trim() : undefined;
    return getDailySummary(user, date);
  });

  // Weekly Summary (E-02): one Torn-UTC Monday week — GET /api/weekly-summary?week=YYYY-MM-DD
  app.get("/api/weekly-summary", async (req) => {
    const user = currentUser(req);
    const q = req.query as Record<string, unknown>;
    const week = typeof q.week === "string" && q.week.trim() !== "" ? q.week.trim() : undefined;
    return getWeeklySummary(user, week);
  });

  app.get("/api/networth", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getNetworth(user.id, range);
  });

  app.get("/api/money/summary", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getMoneySummary(user.id, range);
  });

  // Economy view: cash flow + consumption + networth + travel, separated.
  app.get("/api/economy", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getEconomySummary(user.id, range, parseCompare(req.query as Record<string, unknown>));
  });

  // Progression & Energy Intelligence: battlestats, energy ledger, training
  // sessions, happy jumps — every figure provenance-labeled.
  app.get("/api/progression", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    // Education rides along (2.8.2): live user state + official catalog,
    // cached; null when either source is unavailable (never partial).
    // Account effects (2.8.4): combined over merits + completed courses.
    const [progression, educationResult, merits] = await Promise.all([
      getProgression(user.id, range, parseCompare(req.query as Record<string, unknown>)),
      getEducationProgress(user),
      getMerits(user),
    ]);
    const education = educationResult.education
      ? {
          ...educationResult.education,
          ...buildAccountEffects(merits.effects, educationResult.education.earned.effects),
        }
      : null;
    return { ...progression, education };
  });

  // Deep Energy Analytics (2.1.0): sources / uses / losses accounting over
  // locally ingested history — never a page-triggered Torn fetch.
  app.get("/api/energy/summary", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getEnergySummary(user.id, range);
  });

  // Log Explorer (2.1.0): filterable audit view over the raw log archive.
  app.get("/api/logs", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    const pagination = parsePagination(req.query as Record<string, unknown>);
    const q = req.query as { category?: string; type?: string; search?: string; outcome?: string; minAmount?: string; maxAmount?: string };
    for (const [key, value] of Object.entries({ category: q.category, type: q.type, search: q.search })) {
      if ((value ?? "").length > 100) throw errors.validation(`${key} must be ≤100 characters`);
    }
    const parseAmount = (raw: string | undefined): number | null | undefined => {
      if (raw === undefined || raw === "") return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n)) throw errors.validation("amount filters must be numeric");
      return n;
    };
    return getLogs(user.id, range, {
      category: q.category,
      type: q.type,
      search: q.search,
      outcome: q.outcome === "gain" || q.outcome === "loss" ? q.outcome : undefined,
      minAmount: parseAmount(q.minAmount),
      maxAmount: parseAmount(q.maxAmount),
      limit: pagination.limit,
      cursor: pagination.cursor,
    });
  });

  // Filter options derived from the user's own archive (bounded).
  app.get("/api/logs/meta", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getLogsMeta(user.id, range);
  });

  // Streaming CSV/JSON export of the FILTERED archive — server-side, capped,
  // session-scoped and free of API keys/secrets. GET is deliberate: exports
  // are read-only downloads (auth is the session cookie; same-origin guard
  // still applies via the preHandler hook).
  app.get("/api/logs/export", async (req, reply) => {
    const user = currentUser(req);
    const limit = checkRateLimit("log-export", user.id, 10, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many exports — try again later.", limit.retryAfterSeconds);
    const range = parseRange(req.query as Record<string, unknown>);
    const q = req.query as { format?: string; category?: string; type?: string; search?: string; outcome?: string; minAmount?: string; maxAmount?: string };
    const format = q.format === "csv" || q.format === "json" ? q.format : null;
    if (!format) throw errors.validation("format must be csv or json");
    for (const [key, value] of Object.entries({ category: q.category, type: q.type, search: q.search })) {
      if ((value ?? "").length > 100) throw errors.validation(`${key} must be ≤100 characters`);
    }
    const parseAmount = (raw: string | undefined): number | null | undefined => {
      if (raw === undefined || raw === "") return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n)) throw errors.validation("amount filters must be numeric");
      return n;
    };
    const exportRange = { ...range, from: range.from, to: range.to };
    return exportLogs(reply, user.id, exportRange, {
      format,
      category: q.category,
      type: q.type,
      search: q.search,
      outcome: q.outcome === "gain" || q.outcome === "loss" ? q.outcome : undefined,
      minAmount: parseAmount(q.minAmount),
      maxAmount: parseAmount(q.maxAmount),
    });
  });

}
