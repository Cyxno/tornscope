import { PrismaClient } from "../../../../packages/database/src/generated/client/client.js";

/**
 * Cross-worker serialization for shared global fixture rows whose identity is
 * resolved globally by the product (e.g. the single catalog row named
 * "Xanax"). Parallel Vitest files otherwise race on read-modify-cleanup of
 * the same row. The lock is a PostgreSQL session advisory lock held by a
 * dedicated single-connection client, so it is released automatically if the
 * worker dies.
 */
const LOCK_NAMESPACE = 21811;

function lockDatabaseUrl(): string {
  const raw = process.env.TEST_DATABASE_URL ?? "";
  if (!raw) throw new Error("shared fixture lock requires TEST_DATABASE_URL");
  // vitest.setup.ts in the test environment may already add connection_limit;
  // this client must own exactly one connection so lock/unlock share a session.
  const url = new URL(raw);
  url.searchParams.set("connection_limit", "1");
  return url.toString();
}

export async function acquireSharedFixtureLock(fixtureKey: string): Promise<() => Promise<void>> {
  const client = new PrismaClient({ datasourceUrl: lockDatabaseUrl() });
  const key = `tornscope-test-fixture:${LOCK_NAMESPACE}:${fixtureKey}`;
  try {
    // pg_advisory_lock returns void, which Prisma cannot deserialize; project
    // a supported boolean from the expression instead of selecting the raw call.
    await client.$queryRawUnsafe<unknown[]>(
      "SELECT pg_advisory_lock(hashtext($1)::bigint) IS NULL AS ok",
      key,
    );
  } catch (err) {
    await client.$disconnect().catch(() => undefined);
    throw err;
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await client.$queryRawUnsafe<unknown[]>(
        "SELECT pg_advisory_unlock(hashtext($1)::bigint) AS ok",
        key,
      );
    } finally {
      await client.$disconnect().catch(() => undefined);
    }
  };
}
