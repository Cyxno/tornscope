/**
 * 2.10.2 startup schema compatibility validation (B4/F4 fix).
 *
 * The 2.10.2 worker WRITES the new lifecycle columns on every notification
 * it ingests. Against an un-migrated 2.10.1 database those writes used to
 * fail with "Unknown column detectedAt …", which `ingest()` swallowed as a
 * `duplicate` outcome — silently dropping ALL notifications until the
 * migration happened. The 2.10.2 API also reads `expiresAtReason` /
 * `dedupeKey` in history, so it needs the same guard.
 *
 * Fail fast at process start with an actionable message instead of letting
 * the application appear healthy while dropping work. This is a read-only
 * `information_schema` query; it never modifies the database.
 */

import { getPrismaClient } from "./client.js";

/** Columns added by migration 20261207120000_notification_event_lifecycle. */
const REQUIRED_COLUMNS: ReadonlyArray<{ table: string; column: string }> = [
  { table: "NotificationEvent", column: "detectedAt" },
  { table: "NotificationEvent", column: "scheduledAt" },
  { table: "NotificationEvent", column: "evaluatedAt" },
  { table: "NotificationEvent", column: "dispatchedAt" },
  { table: "NotificationEvent", column: "providerAcceptedAt" },
  { table: "NotificationEvent", column: "expiresAtReason" },
  { table: "NotificationEvent", column: "eventSource" },
  { table: "NotificationDelivery", column: "providerAcceptedAt" },
];

export interface SchemaCompatResult {
  ok: boolean;
  missing: string[];
}

/**
 * Check the required columns. Returns a structured result (so tests and
 * callers can inspect it) instead of throwing; `assertNotificationLifecycleSchema`
 * is the throwing wrapper used at process start.
 */
export async function checkNotificationLifecycleSchema(): Promise<SchemaCompatResult> {
  const db = getPrismaClient();
  const rows = await db.$queryRaw<Array<{ table_name: string; column_name: string }>>`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND (table_name = 'NotificationEvent' OR table_name = 'NotificationDelivery')
  `;
  const present = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  const missing = REQUIRED_COLUMNS
    .filter((c) => !present.has(`${c.table}.${c.column}`))
    .map((c) => `${c.table}.${c.column}`);
  return { ok: missing.length === 0, missing };
}

/**
 * Fail-fast startup guard. Throws an actionable error listing exactly which
 * columns are missing and the one command that fixes it.
 */
export async function assertNotificationLifecycleSchema(): Promise<void> {
  const result = await checkNotificationLifecycleSchema();
  if (result.ok) return;
  throw new Error(
    `[tornscope] 2.10.2 database schema is INCOMPATIBLE — missing required columns: ${result.missing.join(", ")}. ` +
    "The 2.10.2 migration has not been applied. Run `npx prisma migrate deploy` (the `migrate` one-shot " +
    "service in docker-compose.unraid.yml does this automatically) BEFORE starting the 2.10.2 api/worker. " +
    "Starting the new worker against an un-migrated database would silently drop notifications."
  );
}
