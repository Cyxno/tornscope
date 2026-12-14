/**
 * goals routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser } from "./helpers.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import { createGoal, deleteGoal, listGoals, updateGoal } from "../services/goals.js";
import { GoalCreateInputSchema, GoalUpdateInputSchema } from "@tornscope/shared";
import { z } from "zod";

export function registerGoalsRoutes(app: FastifyInstance): void {
  // Personal goals: list (with current values + projections), create,
  // update, delete. Mutations are rate-limited modestly (goal writes are
  // rare) and always scoped to the session profile.
  app.get("/api/goals", async (req) => {
    const query = z.object({ lookbackDays: z.coerce.number().int().refine((v) => [7, 30, 90].includes(v)).optional() }).safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return listGoals(currentUser(req).id, { lookbackDays: query.data.lookbackDays });
  });

  app.post("/api/goals", async (req, reply) => {
    const limit = checkRateLimit("goal-write", currentUser(req).id, 30, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many goal changes — try again later.", limit.retryAfterSeconds);
    const body = GoalCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    // AUD-43: creations answer 201 (clients proven 2xx-tolerant: web
    // response.ok, companion 200<=status<300, proxy passthrough).
    return reply.code(201).send(await createGoal(currentUser(req).id, body.data));
  });

  app.patch("/api/goals/:id", async (req) => {
    const limit = checkRateLimit("goal-write", currentUser(req).id, 30, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many goal changes — try again later.", limit.retryAfterSeconds);
    const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const body = GoalUpdateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updateGoal(currentUser(req).id, params.data.id, body.data);
  });

  app.delete("/api/goals/:id", async (req) => {
    const limit = checkRateLimit("goal-write", currentUser(req).id, 30, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many goal changes — try again later.", limit.retryAfterSeconds);
    const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return deleteGoal(currentUser(req).id, params.data.id);
  });

}
