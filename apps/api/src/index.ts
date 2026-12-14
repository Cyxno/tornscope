import { buildServer } from "./server.js";
import { env, logger, validateVapidConfig } from "./env.js";
import { getApiContext } from "./context.js";
import { assertNotificationLifecycleSchema, getPrismaClient } from "@tornscope/database";

/** API entry point. */
async function main(): Promise<void> {
  if (!env.databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  // 2.10.2 (B4/F4): the history endpoint reads the new lifecycle columns.
  // Refuse to serve against an un-migrated database instead of failing on
  // the first user request with an opaque Prisma error.
  await assertNotificationLifecycleSchema();
  // Validate the encryption master key at boot (fail fast).
  getApiContext();
  // Push configuration: shape problems warn loudly here instead of
  // surfacing only as user-facing subscription failures.
  validateVapidConfig();

  const app = await buildServer();
  await app.listen({ port: env.port, host: env.host });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down api");
    await app.close();
    await getApiContext().syncQueue.close().catch(() => undefined);
    // AUD-50: release the Prisma pool explicitly — harmless under
    // process.exit, correct for embedded/test reuse of the singleton.
    await getPrismaClient().$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error({ err: (err as Error).stack ?? String(err) }, "api crashed");
  process.exit(1);
});
