/**
 * notifications routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser } from "./helpers.js";
import { env } from "../env.js";
import { errors } from "../errors.js";
import { checkRateLimit, clientIp } from "../ratelimit.js";
import { disableDevice, getNotificationHistory, getNotificationsStatus, sendTestNotification, subscribePush, unsubscribePush, updatePreferences } from "../services/notifications.js";
import { TypeConfigSchema } from "@tornscope/shared";
import { z } from "zod";

export function registerNotificationsRoutes(app: FastifyInstance): void {
  // ---- Push notifications (browser-bound, per-profile) --------------------

  app.get("/api/notifications", async (req) => {
    const user = currentUser(req);
    // The current browser identifies itself by its (unique) endpoint URL via
    // query — headers would be stripped by the same-origin proxy.
    const q = z.object({ endpoint: z.string().url().max(1000).optional() }).safeParse(req.query);
    // AUD-43/B5: an invalid endpoint query is a client error (400), never a
    // silent degrade to null — silently answering "no current device" for a
    // malformed endpoint hid real client bugs.
    if (!q.success) throw errors.validation(q.error.flatten());
    return getNotificationsStatus(user, q.data.endpoint ?? null);
  });

  app.post("/api/notifications/subscribe", async (req) => {
    const user = currentUser(req);
    // Dedicated subscribe limiter: endpoint registration is the one push
    // action that writes to the subscription table — never let it be
    // spammed from one address.
    const limit = checkRateLimit("push-subscribe", clientIp(req), 20, 10 * 60_000);
    if (!limit.ok) {
      throw errors.rateLimited("Too many notification attempts — try again later.", limit.retryAfterSeconds);
    }
    const body = z
      .object({
        endpoint: z.string().url().max(1000),
        keys: z.object({ p256dh: z.string().min(10).max(255), auth: z.string().min(10).max(255) }),
      })
      .safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    const ua = req.headers["user-agent"] ?? null;
    await subscribePush(user, body.data, typeof ua === "string" ? ua : null);
    return { ok: true };
  });

  app.post("/api/notifications/unsubscribe", async (req) => {
    const writeLimit = checkRateLimit("notif-write", currentUser(req).id, 30, 10 * 60_000);
    if (!writeLimit.ok) throw errors.rateLimited("Too many notification changes — try again later.", writeLimit.retryAfterSeconds);
    const user = currentUser(req);
    const body = z.object({ endpoint: z.string().url().max(1000) }).safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return unsubscribePush(user, body.data.endpoint);
  });

  app.post("/api/notifications/disable-device", async (req) => {
    const writeLimit = checkRateLimit("notif-write", currentUser(req).id, 30, 10 * 60_000);
    if (!writeLimit.ok) throw errors.rateLimited("Too many notification changes — try again later.", writeLimit.retryAfterSeconds);
    const user = currentUser(req);
    const body = z.object({ id: z.string().min(1).max(64) }).safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return disableDevice(user, body.data.id);
  });

  app.post("/api/notifications/preferences", async (req) => {
    const writeLimit = checkRateLimit("notif-write", currentUser(req).id, 30, 10 * 60_000);
    if (!writeLimit.ok) throw errors.rateLimited("Too many notification changes — try again later.", writeLimit.retryAfterSeconds);
    const user = currentUser(req);
    const body = z
      .object({
        categories: z.record(z.string(), z.boolean()).optional(),
        sensitiveDetails: z.boolean().optional(),
        quietStartMin: z.number().int().min(0).max(1439).nullable().optional(),
        quietEndMin: z.number().int().min(0).max(1439).nullable().optional(),
        bypassCritical: z.boolean().optional(),
        typeConfig: TypeConfigSchema.partial().optional(),
      })
      .safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updatePreferences(user, body.data);
  });

  // Delivery history: the visible "what fired / what didn't and why" ledger.
  app.get("/api/notifications/history", async (req) => {
    const user = currentUser(req);
    return getNotificationHistory(user);
  });

  app.post("/api/notifications/test", async (req) => {
    const user = currentUser(req);
    const limit = checkRateLimit("notif-test", user.id, 5, 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many test notifications — wait a minute.", limit.retryAfterSeconds);
    const body = z.object({ endpoint: z.string().url().max(1000) }).safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return sendTestNotification(user, body.data.endpoint);
  });

  app.get("/api/notifications/vapid-public-key", async () => {
    return { publicKey: env.vapidPublicKey || null };
  });

}
