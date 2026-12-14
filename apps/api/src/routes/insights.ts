/**
 * insights routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, parseRange } from "./helpers.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import { getActivitySummary } from "../services/activity.js";
import { getCasinoSummary } from "../services/casino.js";
import { getCommandCenter } from "../services/commandCenter.js";
import { DECISION_DOMAINS, getDecisionPrefs, getDecisions, updateDecisionPrefs } from "../services/decisions.js";
import { getHuntingSummary } from "../services/hunting.js";
import { getInsights } from "../services/insights.js";
import { getPersonalRecords } from "../services/records.js";
import { getRewardsSummary } from "../services/rewards.js";
import { DecisionPrefsUpdateSchema } from "@tornscope/shared";

export function registerInsightsRoutes(app: FastifyInstance): void {
  /* ------------------------------- 2.0: intelligence --------------------- */

  // Command Center: one prioritized attention feed composed from cached
  // today state, active goals, insights, stored OC state and freshness.
  app.get("/api/command-center", async (req) => {
    return getCommandCenter(currentUser(req));
  });

  // Casino Analytics (2.4.0): retrospective P/L over normalized casino
  // ActivityEvents — bounded SQL aggregation, zero Torn calls.
  app.get("/api/casino", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getCasinoSummary(user.id, range);
  });

  // Openables / Rewards Analytics (2.4.0).
  app.get("/api/rewards", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getRewardsSummary(user.id, range);
  });

  // Hunting Analytics (2.5.0): sessions, exact cash and skill progression
  // over normalized hunting ActivityEvents — bounded SQL, zero Torn calls.
  app.get("/api/hunting", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getHuntingSummary(user.id, range);
  });

  // Cross-domain value attribution (2.5.0): exact / estimated / unpriced
  // semantics per activity domain with ledger-linkage disclosure.
  app.get("/api/activity", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getActivitySummary(user.id, range);
  });

  // Deterministic personal insights (curated rule set over stored history).
  app.get("/api/insights", async (req) => {
    return getInsights(currentUser(req).id);
  });

  // Personal Records (C-02): consolidated all-time + period records over
  // stored history — zero Torn calls, brief per-preset cache.
  app.get("/api/records", async (req) => {
    const user = currentUser(req);
    const range = parseRange(req.query as Record<string, unknown>);
    return getPersonalRecords(user.id, range);
  });

  // Decision Intelligence (2.3.0): deterministic decision signals over
  // locally ingested history — zero Torn calls, one bounded gather, cached.
  app.get("/api/decisions", async (req) => {
    return getDecisions(currentUser(req).id);
  });

  app.get("/api/decisions/preferences", async (req) => {
    return getDecisionPrefs(currentUser(req).id);
  });

  app.post("/api/decisions/preferences", async (req) => {
    const limit = checkRateLimit("decision-prefs", currentUser(req).id, 30, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many preference changes — try again later.", limit.retryAfterSeconds);
    const body = DecisionPrefsUpdateSchema.strict().safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    const prefs = await updateDecisionPrefs(currentUser(req).id, body.data);
    // Domain keys must all be present for the client UI.
    return { ...prefs, domains: Object.fromEntries(DECISION_DOMAINS.map((d) => [d, prefs.domains[d]])) };
  });

}
