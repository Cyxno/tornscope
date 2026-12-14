/**
 * companion routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, currentCompanion, assertCompanionEnabled, idParam } from "./helpers.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import { addCompanionWatchlistItem, assertCompanionScope, createCompanionToken, getCompanionBazaarContext, getCompanionItemContexts, getCompanionPlayerState, getCompanionTradeContext, listCompanionTokens, revokeCompanionToken } from "../services/companion.js";
import { CompanionBazaarContextRequestSchema, CompanionItemContextRequestSchema, CompanionPlayerStateRequestSchema, CompanionTokenCreateInputSchema, CompanionTradeContextRequestSchema, CompanionWatchlistAddRequestSchema } from "@tornscope/shared";

export function registerCompanionRoutes(app: FastifyInstance): void {
  /* --------------------- 2.14.3: Trading Companion --------------------- */
  // Token management stays on the normal session surface (same-origin
  // guarded, demo-mutation blocked by the preHandler). The context +
  // watchlist-add endpoints below authenticate ONLY via pairing token
  // (resolved in the preHandler) and check their scope per route.

  app.get("/api/companion/tokens", async (req) => {
    assertCompanionEnabled();
    return { items: await listCompanionTokens(currentUser(req).id) };
  });

  app.post("/api/companion/tokens", async (req, reply) => {
    assertCompanionEnabled();
    const rl = checkRateLimit("companion-token-create", currentUser(req).id, 10, 10 * 60_000);
    if (!rl.ok) throw errors.rateLimited("Too many Companion token creations — try again later.", rl.retryAfterSeconds);
    const body = CompanionTokenCreateInputSchema.safeParse(req.body ?? {});
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await createCompanionToken(currentUser(req).id, body.data));
  });

  app.delete("/api/companion/tokens/:id", async (req) => {
    assertCompanionEnabled();
    // AUD-43: revoke was one of the three bucket-less mutations — mirror the
    // creation limiter (10/10min per profile).
    const rl = checkRateLimit("companion-token-revoke", currentUser(req).id, 10, 10 * 60_000);
    if (!rl.ok) throw errors.rateLimited("Too many Companion token revocations — try again later.", rl.retryAfterSeconds);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return revokeCompanionToken(currentUser(req).id, params.data.id);
  });

  app.post("/api/companion/context/items", async (req) => {
    assertCompanionScope(currentCompanion(req), "context:read");
    const body = CompanionItemContextRequestSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return getCompanionItemContexts(currentUser(req).id, body.data.itemIds);
  });

  app.post("/api/companion/context/trade", async (req) => {
    assertCompanionScope(currentCompanion(req), "context:read");
    const body = CompanionTradeContextRequestSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return getCompanionTradeContext(currentUser(req).id, body.data);
  });

  app.post("/api/companion/context/bazaar", async (req) => {
    assertCompanionScope(currentCompanion(req), "context:read");
    const body = CompanionBazaarContextRequestSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return getCompanionBazaarContext(currentUser(req).id, body.data.stock);
  });

  app.post("/api/companion/player/state", async (req) => {
    assertCompanionScope(currentCompanion(req), "player:read");
    const body = CompanionPlayerStateRequestSchema.safeParse(req.body ?? {});
    if (!body.success) throw errors.validation(body.error.flatten());
    return getCompanionPlayerState(currentUser(req).id);
  });

  app.post("/api/companion/watchlist", async (req, reply) => {
    assertCompanionScope(currentCompanion(req), "watchlist:write");
    const body = CompanionWatchlistAddRequestSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await addCompanionWatchlistItem(currentUser(req).id, body.data.itemId));
  });

}
