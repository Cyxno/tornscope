/**
 * identity routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, handleRouteError } from "./helpers.js";
import { clearSessionCookie, currentSessionTokenHash, rebindCurrentSession, requestIsSecure, resolveSessionUser } from "../auth.js";
import { errors } from "../errors.js";
import { checkRateLimit, clientIp } from "../ratelimit.js";
import { deleteApiKey, deleteProfile, getApiKeyStatus, getMe, linkProfile, saveApiKey, setDemoView, signOutOtherSessions, validateApiKey } from "../services/me.js";
import { deleteEmptyProfile, getPrismaClient } from "@tornscope/database";
import { z } from "zod";

export function registerIdentityRoutes(app: FastifyInstance): void {
  app.get("/api/me", async (req) => {
    const user = currentUser(req);
    return getMe(user);
  });

  app.post("/api/demo-view", async (req, reply) => {
    // Toggle the flag on the SESSION's real profile — not on the resolved
    // (demo) user — otherwise leaving demo mode is impossible. Bounded per
    // session: the toggle is exempt from the demo-mutation block, so a
    // scripted session could otherwise hammer it at the global cap.
    const limit = checkRateLimit("demo-view", currentUser(req).id, 20, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many demo-view toggles — try again later.", limit.retryAfterSeconds);
    const profileId = (req as unknown as { sessionProfileId?: string }).sessionProfileId ?? currentUser(req).id;
    const body = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    await setDemoView({ id: profileId }, body.data.enabled);
    const current = await resolveSessionUser(req, reply);
    return getMe(current);
  });

  app.get("/api/settings/api-key", async (req) => {
    const user = currentUser(req);
    return getApiKeyStatus(user.id);
  });

  const API_KEY_SCHEMA = z
    .object({
      key: z.string().regex(/^[A-Za-z0-9]{10,80}$/, "API key must be alphanumeric"),
      /** Set only after the user explicitly chose "start a new profile". */
      confirmNewProfile: z.boolean().optional(),
    })
    .strict();

  app.post("/api/settings/api-key/validate", async (req) => {
    const user = currentUser(req);
    const limit = checkRateLimit("key-save", clientIp(req), 10, 10 * 60_000);
    if (!limit.ok) {
      throw errors.rateLimited("Too many key attempts — try again later.", limit.retryAfterSeconds);
    }
    const body = API_KEY_SCHEMA.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    try {
      return await validateApiKey(user, body.data.key);
    } catch (err) {
      handleRouteError(err);
    }
  });

  app.post("/api/settings/api-key", async (req, reply) => {
    const user = currentUser(req);
    // Rate limit: key validation hits the Torn API — never let it be spammed.
    const limit = checkRateLimit("key-save", clientIp(req), 10, 10 * 60_000);
    if (!limit.ok) {
      // AUD-43: Retry-After header is emitted centrally from the structured
      // AppError.retryAfterSeconds — no per-route header setting.
      throw errors.rateLimited("Too many key attempts — try again later.", limit.retryAfterSeconds);
    }
    const body = API_KEY_SCHEMA.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    try {
      const result = await saveApiKey(user, body.data.key, { confirmNewProfile: body.data.confirmNewProfile === true });
      // Identity-conflict resolution: rebind this browser to the new profile.
      if (result.newProfileId) await rebindCurrentSession(req, reply, getPrismaClient(), result.newProfileId);
      return result.status;
    } catch (err) {
      handleRouteError(err);
    }
  });

  /**
   * Link this browser to the EXISTING profile of the Torn identity a valid
   * key resolves to (multi-device / profile-reuse flow). A Limited key is a
   * sufficient identity proof; the stored credential is never touched and no
   * historical import is (re)started. The session token rotates on success.
   */
  app.post("/api/profile/link", async (req, reply) => {
    const user = currentUser(req);
    const limit = checkRateLimit("profile-link", clientIp(req), 10, 10 * 60_000);
    if (!limit.ok) {
      throw errors.rateLimited("Too many attempts — try again later.", limit.retryAfterSeconds);
    }
    const body = z.object({ key: z.string().regex(/^[A-Za-z0-9]{10,80}$/, "API key must be alphanumeric") }).strict().safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    try {
      const handoff = await linkProfile(user, body.data.key);
      if (handoff.linkToUserId) {
        // Rotate the session token and move this browser to the target
        // profile; every other session of that profile stays valid.
        await rebindCurrentSession(req, reply, getPrismaClient(), handoff.linkToUserId);
        // The throwaway guest (never connected, never synced) is removed so
        // abandoned link attempts do not accumulate empty profiles.
        await deleteEmptyProfile(getPrismaClient(), handoff.cleanupGuestUserId!);
      }
      return handoff.result;
    } catch (err) {
      handleRouteError(err);
    }
  });

  /** Sign out every OTHER active browser session of this profile. */
  app.post("/api/session/sign-out-others", async (req) => {
    const user = currentUser(req);
    const limit = checkRateLimit("sign-out-others", clientIp(req), 10, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many attempts — try again later.", limit.retryAfterSeconds);
    const tokenHash = currentSessionTokenHash(req);
    if (!tokenHash) throw errors.conflict("No active session found for this browser.");
    return signOutOtherSessions(user.id, tokenHash);
  });

  app.delete("/api/settings/api-key", async (req) => {
    const user = currentUser(req);
    const limit = checkRateLimit("key-delete", clientIp(req), 10, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many attempts — try again later.", limit.retryAfterSeconds);
    await deleteApiKey(user.id);
    return { deleted: true };
  });

  // Destructive: deletes THIS browser profile, its encrypted key, sync state
  // and personal data. Never touches other profiles.
  app.post("/api/profile/delete", async (req, reply) => {
    const user = currentUser(req);
    const limit = checkRateLimit("profile-delete", clientIp(req), 5, 60 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many attempts — try again later.", limit.retryAfterSeconds);
    await deleteProfile(user.id);
    reply.header("Set-Cookie", clearSessionCookie(requestIsSecure(req)));
    return { deleted: true };
  });

}
