import type { FastifyInstance } from "fastify";
import type { DateRangePreset } from "@tornscope/shared";
import { registerCoreRoutes } from "./routes/core.js";
import { registerIdentityRoutes } from "./routes/identity.js";
import { registerOverviewRoutes } from "./routes/overview.js";
import { registerHistoryRoutes } from "./routes/history.js";
import { registerSyncRoutes } from "./routes/sync.js";
import { registerInsightsRoutes } from "./routes/insights.js";
import { registerGoalsRoutes } from "./routes/goals.js";
import { registerTradingRoutes } from "./routes/trading.js";
import { registerAiAnalystRoutes } from "./routes/aiAnalyst.js";
import { registerCompanionRoutes } from "./routes/companion.js";
import { registerNotificationsRoutes } from "./routes/notifications.js";
import { registerAlertsRoutes } from "./routes/alerts.js";

/**
 * Register all API routes (AUD-37/A1): the former single 1.212-line
 * `registerRoutes` god-function is split per domain under `./routes/`.
 * Composition order = the original in-file section order. Two files carry
 * a second slice from later in the original file (identity: settings/
 * profile actions; sync: system-health + sync actions; insights: the
 * command-center route) — those paths are unique static prefixes with no
 * pattern overlap, so registering them with their domain file cannot
 * shadow or be shadowed by another domain's routes. The preHandler hook
 * (core.ts) registers first, exactly as before.
 */
export function registerRoutes(app: FastifyInstance): void {
  registerCoreRoutes(app);
  registerIdentityRoutes(app);
  registerOverviewRoutes(app);
  registerHistoryRoutes(app);
  registerSyncRoutes(app);
  registerInsightsRoutes(app);
  registerGoalsRoutes(app);
  registerTradingRoutes(app);
  registerCompanionRoutes(app);
  registerNotificationsRoutes(app);
  registerAlertsRoutes(app);
  registerAiAnalystRoutes(app);
}

export type { DateRangePreset };
