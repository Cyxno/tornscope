/**
 * sync routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser } from "./helpers.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import { getSyncHealth, getSyncStatus, requestManualSync, restartBackfill, retryFailedSyncs, retrySyncNow } from "../services/syncStatus.js";
import { getSystemHealth } from "../services/systemHealth.js";
import { z } from "zod";

export function registerSyncRoutes(app: FastifyInstance): void {
  app.get("/api/sync/status", async (req) => {
    const user = currentUser(req);
    return getSyncStatus(user.id);
  });

  // Full sync health for the Sync Status page: the caller's own resource
  // rows only — infrastructure topology lives in server logs/Docker, never
  // in user-facing API payloads.
  app.get("/api/sync/health", async (req) => {
    const user = currentUser(req);
    return getSyncHealth(user.id);
  });

  // System health: services, queue state and per-domain data freshness.
  // Read-only, no secrets; safe to poll at page cadence.
  app.get("/api/system/health", async (req) => {
    return getSystemHealth(currentUser(req));
  });


  app.post("/api/sync/run", async (req) => {
    const runLimit = checkRateLimit("sync-action", currentUser(req).id, 20, 10 * 60_000);
    if (!runLimit.ok) throw errors.rateLimited("Too many sync actions — try again later.", runLimit.retryAfterSeconds);
    const user = currentUser(req);
    const body = z.object({ resource: z.string().min(1).max(64), force: z.boolean().optional() }).safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    const result = await requestManualSync(user.id, body.data.resource, { force: body.data.force });
    if (!result.queued && result.retryAfterSeconds && result.retryAfterSeconds > 0) {
      throw errors.cooldown(`Sync for ${body.data.resource} was requested recently. Try again in ${result.retryAfterSeconds}s.`, result.retryAfterSeconds);
    }
    return { queued: result.queued };
  });

  app.post("/api/sync/retry-failed", async (req) => {
    const runLimit = checkRateLimit("sync-action", currentUser(req).id, 20, 10 * 60_000);
    if (!runLimit.ok) throw errors.rateLimited("Too many sync actions — try again later.", runLimit.retryAfterSeconds);
    const user = currentUser(req);
    return retryFailedSyncs(user.id);
  });

  // Safe "Retry now" for a single resource (Sync Status action). Returns a
  // machine-refusal reason instead of a generic error so the UI can disable
  // the button state-appropriately next time.
  app.post("/api/sync/retry", async (req) => {
    const runLimit = checkRateLimit("sync-action", currentUser(req).id, 20, 10 * 60_000);
    if (!runLimit.ok) throw errors.rateLimited("Too many sync actions — try again later.", runLimit.retryAfterSeconds);
    const user = currentUser(req);
    const body = z.object({ resource: z.string().min(1).max(64) }).safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    const result = await retrySyncNow(user.id, body.data.resource);
    if (!result.queued && result.refused === "cooldown" && (result.retryAfterSeconds ?? 0) > 0) {
      throw errors.cooldown(`A retry was requested recently. Try again in ${result.retryAfterSeconds}s.`, result.retryAfterSeconds);
    }
    return result;
  });

  app.post("/api/sync/backfill", async (req) => {
    const runLimit = checkRateLimit("sync-action", currentUser(req).id, 20, 10 * 60_000);
    if (!runLimit.ok) throw errors.rateLimited("Too many sync actions — try again later.", runLimit.retryAfterSeconds);
    const user = currentUser(req);
    const result = await restartBackfill(user.id);
    if (result.retryAfterSeconds && result.retryAfterSeconds > 0) {
      throw errors.cooldown(`Backfill was restarted recently. Try again in ${result.retryAfterSeconds}s.`, result.retryAfterSeconds);
    }
    return { queued: result.queued };
  });

}
