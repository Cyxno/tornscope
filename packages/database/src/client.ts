import { PrismaClient } from "./generated/client/client.js";

export type PrismaClientType = PrismaClient;

export { Prisma } from "./generated/client/client.js";
export * from "./generated/client/models.js";

let singleton: PrismaClient | undefined;

/** Shared Prisma client (one per process). */
export function getPrismaClient(): PrismaClient {
  if (!singleton) {
    singleton = new PrismaClient();
  }
  return singleton;
}

/**
 * Convert a Prisma BigInt to a JS number for API boundaries.
 *
 * AUD-50 honesty note: an earlier version pretended to "flag" values beyond
 * Number.MAX_SAFE_INTEGER — both branches returned `Number(value)`, so the
 * branch was dead and nothing was ever flagged. Behavior is deliberately
 * UNCHANGED (single Number() conversion): Torn money values stay far below
 * 2^53 in practice, and every caller was already written against this
 * rounding behavior (several `?? 0` fallbacks would turn a null here into a
 * fabricated zero — worse than a rounded value). Code paths that need exact
 * arithmetic must stay on BigInt end-to-end (cf. AUD-15 >2^53 replay guards
 * in trading), NOT route through this helper.
 */
export function bigintToNumber(value: bigint | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return Number(value);
}
