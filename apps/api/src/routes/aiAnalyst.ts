import type { FastifyInstance } from "fastify";
import { AnalystAskInputSchema } from "@tornscope/shared";
import { currentUser } from "./helpers.js";
import { errors } from "../errors.js";
import { askAiAnalyst, getAiAnalystStatus } from "../services/aiAnalyst.js";

/** 2.18.4 optional, disabled-by-default AI Trading Analyst routes. */
export function registerAiAnalystRoutes(app: FastifyInstance): void {
  app.get("/api/ai-analyst/status", async () => getAiAnalystStatus());
  app.post("/api/ai-analyst/ask", async (req) => {
    const parsed = AnalystAskInputSchema.safeParse(req.body);
    if (!parsed.success) throw errors.validation(parsed.error.flatten());
    return askAiAnalyst(currentUser(req).id, parsed.data.question);
  });
}
