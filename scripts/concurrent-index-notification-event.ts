/**
 * AUD-39 (D-5) — out-of-band CONCURRENT build of the NotificationEvent
 * diagnostics index, for large installs.
 *
 *   DATABASE_URL=postgresql://… pnpm exec tsx scripts/concurrent-index-notification-event.ts [--dry-run]
 *
 * WHY: migration 20261207120000_notification_event_lifecycle creates
 * "NotificationEvent_userId_status_detectedAt_idx" with a plain
 * CREATE INDEX inside Prisma's migration transaction. That takes a
 * SHARE lock and BLOCKS writes to NotificationEvent for the build
 * duration (the migration itself documents this honestly). Prisma
 * migrations always run in a transaction, where CREATE INDEX
 * CONCURRENTLY is illegal — so concurrent builds can only happen
 * out-of-band, with a tool like this one.
 *
 * DEPLOY NOTE (run this BEFORE `prisma migrate deploy` when the
 * NotificationEvent table is large):
 *   1. Take/verify a backup per docs/BACKUP.md.
 *   2. Run this script (add --dry-run first to rehearse the exact SQL).
 *      It builds the index CONCURRENTLY: writes keep flowing; only a
 *      brief metadata lock is taken at the start/end of the build.
 *   3. Run the normal deploy. The migration's
 *      CREATE INDEX IF NOT EXISTS then finds the index already present
 *      and becomes a no-op for it — no locking build inside the deploy.
 *   4. If the deploy runs WITHOUT this pre-build on a large table,
 *      schedule it in a LOW-TRAFFIC window (see the migration header
 *      and docs/DATABASE-MIGRATIONS.md).
 *
 * The script is idempotent: an existing valid index is verified and
 * left untouched; an existing INVALID index (left behind by an
 * interrupted concurrent build) is dropped concurrently and rebuilt.
 * Rollback is `DROP INDEX CONCURRENTLY
 * "NotificationEvent_userId_status_detectedAt_idx"` — the migration
 * will recreate it (with the locking build above) on the next deploy.
 *
 * No new locking index is introduced by any migration: future indexes
 * on hot tables should follow this same pre-build pattern.
 */

import { PrismaClient } from "../packages/database/src/generated/client/client.js";

const INDEX_NAME = "NotificationEvent_userId_status_detectedAt_idx";
const TABLE = "NotificationEvent";
const CREATE_SQL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX_NAME}" ON "${TABLE}"("userId", "status", "detectedAt")`;
const DROP_SQL = `DROP INDEX CONCURRENTLY IF EXISTS "${INDEX_NAME}"`;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("concurrent-index-notification-event: DATABASE_URL is required");

const dryRun = process.argv.includes("--dry-run");
const db = new PrismaClient({ datasourceUrl: url });

interface IndexRow {
  indexdef: string | null;
  indisvalid: boolean | null;
}

try {
  const rows = await db.$queryRawUnsafe<IndexRow[]>(
    `SELECT i.indexdef AS indexdef, ix.indisvalid AS indisvalid
       FROM pg_indexes i
       JOIN pg_class c ON c.relname = i.indexname
       JOIN pg_index ix ON ix.indexrelid = c.oid
      WHERE i.schemaname = 'public' AND i.indexname = $1`,
    INDEX_NAME,
  );
  const existing = rows[0];

  const estimate = await db.$queryRawUnsafe<Array<{ n: bigint }>>(
    `SELECT reltuples::bigint AS n FROM pg_class WHERE relname = $1 AND relkind = 'r'`,
    TABLE,
  );
  const approxRows = estimate[0]?.n ?? 0n;

  console.log(
    `[concurrent-index] table "${TABLE}" approx rows: ${approxRows < 0n ? "unknown (never analyzed)" : approxRows}`,
  );
  console.log(`[concurrent-index] index "${INDEX_NAME}" exists: ${existing ? "yes" : "no"}${existing ? `, valid: ${existing.indisvalid}` : ""}`);

  if (existing && existing.indisvalid) {
    console.log("[concurrent-index] valid index already present — nothing to do (migration deploy will no-op).");
    process.exit(0);
  }

  if (dryRun) {
    console.log("[concurrent-index] dry-run — would execute:");
    if (existing) console.log(`  ${DROP_SQL}   -- removes the INVALID index first`);
    console.log(`  ${CREATE_SQL}`);
    process.exit(0);
  }

  if (existing) {
    console.log("[concurrent-index] index exists but is INVALID (interrupted build) — dropping concurrently, then rebuilding.");
    await db.$executeRawUnsafe(DROP_SQL);
  }
  console.log("[concurrent-index] building concurrently (writes are not blocked; this can take a while on large tables)…");
  const started = Date.now();
  await db.$executeRawUnsafe(CREATE_SQL);
  console.log(`[concurrent-index] done in ${Math.round((Date.now() - started) / 1000)}s. Safe to run migrate deploy now.`);
} finally {
  await db.$disconnect();
}
