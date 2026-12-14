/**
 * Shared route helpers (AUD-37/A1): extracted verbatim from routes.ts
 * module scope so domain route files can register independently.
 */
import { type SessionUser } from "../auth.js";
import { cursorWhere, encodeCursor } from "../cursor.js";
import { env } from "../env.js";
import { AppError, errors, mapTornError } from "../errors.js";
import { type ResolvedCompanionToken } from "../services/companion.js";
import { DateRangeSchema, PaginationQuerySchema } from "@tornscope/shared";
import { FastifyRequest } from "fastify";
import { z } from "zod";

/** Shared `:id` route-param schema (was local to registerRoutes; trading + companion slices both use it). */
export const idParam = z.object({ id: z.string().min(1).max(64) });

/** Shared `:itemId` route-param schema (trading item routes). */
export const itemIdParam = z.object({ itemId: z.coerce.number().int().positive().max(2_147_483_647) });

/** Prisma options continuing after a keyset cursor (merge into where.AND). */
export function cursorPrisma(cursor: string): Record<string, unknown> | undefined {
  return cursorWhere(cursor);
}

/** Cursor for a page of rows ordered by occurredAt desc, id desc. */
export function encodeLast(rows: Array<{ occurredAt: Date; id: string }>): string | null {
  const last = rows[rows.length - 1];
  if (!last) return null;
  return encodeCursor({ occurredAt: Math.floor(last.occurredAt.getTime() / 1000), id: last.id });
}

export function parseRange(query: Record<string, unknown>) {
  const parsed = DateRangeSchema.safeParse(query);
  if (!parsed.success) throw errors.validation(parsed.error.flatten());
  return parsed.data;
}

/** Optional period-over-period selector (A-02): `?compare=prev` or absent. */
export function parseCompare(query: Record<string, unknown>): "prev" | undefined {
  const raw = query.compare;
  if (raw === undefined) return undefined;
  if (raw === "prev") return "prev";
  throw errors.validation({ compare: ["must be \"prev\" when present"] });
}

export function parsePagination(query: Record<string, unknown>) {
  const parsed = PaginationQuerySchema.safeParse(query);
  if (!parsed.success) throw errors.validation(parsed.error.flatten());
  return parsed.data;
}

export function handleRouteError(err: unknown): never {
  if (err instanceof AppError) throw err;
  throw mapTornError(err);
}

/** Sync accessor for the profile resolved by the preHandler hook. */
export function currentUser(req: FastifyRequest): SessionUser {
  const user = (req as unknown as { currentUserValue: SessionUser | null }).currentUserValue;
  if (!user) throw errors.internal("Session identity was not resolved for this request.");
  return user;
}

export function isCompanionTokenPath(url: string): boolean {
  return (
    url.startsWith("/api/companion/context") ||
    url.startsWith("/api/companion/player") ||
    url === "/api/companion/watchlist"
  );
}

export function currentCompanion(req: FastifyRequest): ResolvedCompanionToken {
  const token = (req as unknown as { companionTokenValue?: ResolvedCompanionToken }).companionTokenValue;
  if (!token) throw errors.internal("Companion identity was not resolved for this request.");
  return token;
}

export function assertCompanionEnabled(): void {
  if (!env.companion.enabled) throw new AppError("not_found", "Trading Companion is disabled on this instance.", 404);
}

