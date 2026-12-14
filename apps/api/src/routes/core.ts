/**
 * core routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, assertCompanionEnabled, isCompanionTokenPath } from "./helpers.js";
import { assertSameOrigin, resolveSessionUser, type SessionUser } from "../auth.js";
import { getApiContext } from "../context.js";
import { env } from "../env.js";
import { errors } from "../errors.js";
import { checkRateLimit, clientIp } from "../ratelimit.js";
import { companionSessionUser, resolveCompanionToken, type ResolvedCompanionToken } from "../services/companion.js";
import { checkReadiness } from "../services/readiness.js";
import { getPrismaClient } from "@tornscope/database";
import { resolveBuildIdentity } from "@tornscope/shared";

export function registerCoreRoutes(app: FastifyInstance): void {
  // Resolve the browser-bound profile once per request (creates an anonymous
  // profile + session cookie on first visit) and guard mutations against
  // cross-origin calls. Ownership ALWAYS comes from this — never the body.
  app.addHook("preHandler", async (req, reply) => {
    // Health checks (bots/monitors) never create profiles or need identity.
    const url = (req.raw.url ?? "").split("?")[0]!;
    if (url === "/api/health" || url === "/" || url === "/api/ready") {
      assertSameOrigin(req);
      return;
    }
    if (isCompanionTokenPath(url)) {
      assertCompanionEnabled();
      // Throttle unauthenticated probing per IP BEFORE any token lookup
      // (the per-token bucket below only applies to valid tokens).
      const ipRl = checkRateLimit("companion-auth", clientIp(req), 60, 60_000);
      if (!ipRl.ok) throw errors.rateLimited("Too many Companion authentication attempts — slow down and retry.", ipRl.retryAfterSeconds);
      const auth = req.headers.authorization;
      const raw = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7).trim() : undefined;
      const resolved = await resolveCompanionToken(raw);
      const user = resolved ? await companionSessionUser(resolved.userId) : null;
      // Unauthenticated (missing/invalid/expired/revoked token) is 401;
      // authenticated-but-wrong-scope stays 403 via assertCompanionScope.
      if (!resolved || !user) throw errors.unauthorized("A valid Trading Companion token is required.");
      (req as unknown as { currentUserValue: SessionUser; companionTokenValue: ResolvedCompanionToken }).currentUserValue = user;
      (req as unknown as { companionTokenValue: ResolvedCompanionToken }).companionTokenValue = resolved;
      const rl = checkRateLimit("companion", resolved.tokenId, 120, 60_000);
      if (!rl.ok) throw errors.rateLimited("Trading Companion rate limit exceeded — slow down and retry.", rl.retryAfterSeconds);
      return;
    }
    (req as unknown as { currentUserValue: SessionUser | null }).currentUserValue = await resolveSessionUser(req, reply);
    assertSameOrigin(req);
    // The demo profile is a SHARED synthetic dataset. While the session is
    // resolved to it, no mutation may reach route logic — leaving demo view
    // (the one toggle that acts on the visitor's real profile) is exempt.
    // This blocks key save/delete, sync triggers and profile deletion against
    // the demo identity.
    if (currentUser(req).isDemo && req.method !== "GET" && req.method !== "HEAD" && url !== "/api/demo-view") {
      throw errors.conflict("This is the shared demo view — leave demo mode before changing anything.");
    }
  });

  app.get("/api/health", async () => ({
    status: "ok",
    ...resolveBuildIdentity({ version: env.build.version, gitSha: process.env.GIT_SHA ?? "dev", environment: env.build.environment }),
  }));

  // Readiness: can the hosted application actually serve users? Checks
  // PostgreSQL, Redis and worker heartbeat — never Torn API. (Migration
  // state is implicit: the API only starts after the migrate service
  // completed.) Returns 503 when any dependency is unreachable. Response
  // carries no credentials, connection strings or topology details.
  app.get("/api/ready", async (_req, reply) => {
    const db = getPrismaClient();
    const ctx = getApiContext();
    const { queueRedis } = await import("../redis.js");
    const result = await checkReadiness({
      dbPing: () => db.$queryRaw`SELECT 1`,
      withRedis: (fn) => queueRedis(ctx.syncQueue).then(fn),
    });
    if (!result.ready) {
      reply.status(503);
      return { status: "not_ready", ...result.checks };
    }
    return { status: "ready", ...result.checks };
  });

}
