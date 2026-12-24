import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

/**
 * Roadmap #5 regression coverage — migration upgrade safety.
 *
 * 1. INVENTORY GUARD (always runs): every migration introduced AFTER the
 *    production 0.1.x baseline is classified. Anything matching destructive
 *    patterns fails unless explicitly allow-listed here with a written
 *    compatibility plan — "zero unexplained destructive operations".
 *
 * 2. LIVE DEPLOY CHECK (runs when TEST_DATABASE_URL points at a throwaway
 *    database): `prisma migrate deploy` must succeed against an empty DB
 *    (clean install) and a second run must be a no-op (idempotence).
 *
 * The production baseline below is the migration set applied to the live
 * production database (verified read-only via _prisma_migrations).
 */

const MIGRATIONS_DIR = fileURLToPath(new URL("../prisma/migrations", import.meta.url));

/** Migrations already applied to production 0.1.x (read-only verified). */
const PROD_BASELINE = new Set([
  "20260904000000_init",
  "20260905000000_appsetting_drop_user_fk",
  "20260905120000_travel_transitions_unknown_money",
  "20260905150000_consumption_events",
  "20260905180000_syncstate_history_coverage",
  "20260905200000_syncstate_last_walk_pages",
  "20260905210000_sync_category_state",
  "20260905223000_adaptive_category_scheduling",
  "20260905230000_crimes_combat",
  "20260906010000_faction_analytics",
  "20260906080000_faction_member_identity",
  "20260906200000_faction_armory_events",
  "20260906220000_multi_user_sessions",
  "20260907090000_torn_identity_uniqueness",
  "20260907170000_travel_xanax_category",
  "20260907200000_rehab_sessions",
  "20260907200001_container_consumption",
  "20260907213000_push_notifications",
  "20260907220000_timeline_seq",
  "20260909120000_sync_state_last_heartbeat_at",
]);

/**
 * Migrations allowed to contain destructive SQL, each with its documented
 * compatibility plan (docs/DATABASE-MIGRATIONS.md). v0.2 needs none — this
 * list exists so a FUTURE destructive migration must be explained here or
 * the suite fails.
 */
const DESTRUCTIVE_ALLOWLIST: Record<string, string> = {};

/** Destructive / compatibility-sensitive SQL patterns. */
const DESTRUCTIVE_PATTERNS: Array<{ re: RegExp; why: string }> = [
  { re: /\bDROP\s+TABLE\b/i, why: "drops a table" },
  { re: /\bDROP\s+COLUMN\b/i, why: "drops a column" },
  { re: /\bRENAME\s+(TABLE|COLUMN)\b/i, why: "renames a table or column" },
  { re: /\bALTER\s+COLUMN\b[^;]*\bSET\s+NOT\s+NULL\b/i, why: "tightens a column to NOT NULL (locks + old-row risk)" },
  { re: /\bALTER\s+COLUMN\b[^;]*\bTYPE\b/i, why: "rewrites a column type (full-table rewrite risk)" },
  { re: /\bTRUNCATE\b/i, why: "truncates a table" },
  { re: /\bDELETE\s+FROM\b/i, why: "deletes rows" },
];

function migrationSql(name: string): string {
  return readFileSync(`${MIGRATIONS_DIR}/${name}/migration.sql`, "utf8");
}

describe("migration upgrade safety (roadmap #5)", () => {
  const all = readdirSync(MIGRATIONS_DIR).filter((n) => /^\d{14}_/.test(n)).sort();
  const pendingSinceProd = all.filter((n) => !PROD_BASELINE.has(n));

  it("knows the production baseline — every baseline migration exists on this branch", () => {
    for (const name of PROD_BASELINE) {
      expect(all, `production has ${name} but this branch does not`).toContain(name);
    }
  });

  it("every migration after the production baseline is expand-only (or explicitly allow-listed)", () => {
    expect(pendingSinceProd.length).toBeGreaterThan(0);
    for (const name of pendingSinceProd) {
      const sql = migrationSql(name);
      for (const { re, why } of DESTRUCTIVE_PATTERNS) {
        if (re.test(sql)) {
          expect(
            DESTRUCTIVE_ALLOWLIST[name],
            `${name} ${why} — add it to DESTRUCTIVE_ALLOWLIST with a written compatibility plan, or make the migration additive`
          ).toBeTruthy();
        }
      }
    }
  });

  it("new columns since the baseline are nullable or have defaults (old rows stay safe)", () => {
    for (const name of pendingSinceProd) {
      const sql = migrationSql(name);
      const adds = [...sql.matchAll(/ALTER\s+TABLE\s+"[^"]+"\s+ADD\s+COLUMN\s+"[^"]+"\s+([A-Za-z(\s]+)(NOT NULL)?/gi)];
      for (const add of adds) {
        const hasDefault = /DEFAULT/.test(add[0]);
        const notNull = /NOT NULL/i.test(add[1] ?? "") || /NOT NULL/i.test(add[2] ?? "");
        expect(hasDefault || !notNull, `${name}: added column must be nullable or defaulted for old rows`).toBe(true);
      }
    }
  });

  it("pending migrations are documented in the inventory doc", () => {
    const doc = readFileSync(fileURLToPath(new URL("../../../docs/DATABASE-MIGRATIONS.md", import.meta.url)), "utf8");
    for (const name of pendingSinceProd) {
      expect(doc.includes(name.slice(0, 14)), `${name} should be listed in docs/DATABASE-MIGRATIONS.md`).toBe(true);
    }
  });

  it("2.10.2 lifecycle migration is plain CREATE INDEX with HONEST lock wording", () => {
    const name = "20261207120000_notification_event_lifecycle";
    expect(all).toContain(name);
    const sql = migrationSql(name);
    // No destructive statement, no CONCURRENTLY (Prisma wraps migrations in a
    // transaction, where CONCURRENTLY is illegal). A plain CREATE INDEX takes
    // a SHARE lock and briefly blocks writes — the comment must say so.
    expect(sql).not.toMatch(/CREATE\s+INDEX\s+CONCURRENTLY/i);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS/);
    expect(sql).toMatch(/SHARE/i);
    // The ORIGINAL misleading claim was "non-blocking on PostgreSQL". The
    // corrected comment must explicitly deny it and warn about the window.
    expect(sql).not.toMatch(/non-blocking on PostgreSQL/i);
    expect(sql).toMatch(/is NOT non-blocking/i);
    expect(sql).toMatch(/LOW-TRAFFIC/i);
    // It backs the diagnostics aggregate, NOT a deadline scan.
    expect(sql).toMatch(/diagnostic/i);
  });

  /* ---------------------------------------------------------------------- */
  /* AUD-12 (D-3): partial unique index drift guard. The one-real-Torn-     */
  /* identity invariant lives ONLY as SQL (WHERE "isDemo" = false);         */
  /* schema.prisma can only model the plain lookup index. A future         */
  /* `prisma migrate dev` regeneration must never silently drop the        */
  /* partial unique index — these asserts pin the migration SQL, the       */
  /* schema anchor comment, and (live, below) the deployed index.          */
  /* ---------------------------------------------------------------------- */
  it("AUD-12: torn-identity partial unique index is pinned in migration SQL + schema anchor", () => {
    const sql = migrationSql("20260907090000_torn_identity_uniqueness").replace(/\s+/g, " ");
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "TornAccount_tornId_real_key" ON "TornAccount"\("tornId"\) WHERE "isDemo" = false/
    );
    const schema = readFileSync(fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)), "utf8");
    // The plain lookup index stays (it is not the invariant)…
    expect(schema).toMatch(/@@index\(\[tornId\]\)/);
    // …and the drift anchor names the SQL-only index + its predicate.
    expect(schema).toContain("TornAccount_tornId_real_key");
    expect(schema).toContain('WHERE "isDemo" = false');
    expect(schema).toContain("20260907090000_torn_identity_uniqueness");
    // The AUD-26 CHECK migration is anchored the same way.
    expect(schema).toContain("20261215120000_db_check_constraints");
  });

  /* ---------------------------------------------------------------------- */
  /* AUD-26 (D-1/D-2): CHECK-constraint inventory. Static half — every      */
  /* constraint must exist with its exact vocabulary, the migration must   */
  /* stay expand-only (generic guard above), and the deliberate exclusions */
  /* (notably: NO quantity bound, C-06) must stay excluded. Live half      */
  /* below asserts pg_constraint + reject/accept behaviour.                */
  /* ---------------------------------------------------------------------- */
  const EXPECTED_CHECKS: Array<[string, RegExp]> = [
    ["User_role_valid", /"role" IN \('owner', 'user'\)/],
    ["SyncState_status_valid", /"status" IN \('idle', 'running', 'failed', 'capability_denied', 'success'\)/],
    ["SyncState_frequencySeconds_positive", /"frequencySeconds" > 0/],
    ["SyncCategoryState_status_valid", /"status" IN \('active', 'access_denied', 'source_exhausted', 'failed'\)/],
    ["SyncRun_status_valid", /"status" IN \('success', 'failed', 'skipped', 'recovered'\)/],
    ["SavedDeal_status_valid", /"status" IN \('watching', 'interested', 'purchased', 'sold', 'rejected'\)/],
    ["SavedDeal_channel_valid", /"channel" IN \('item_market', 'item_market_anonymous', 'bazaar', 'direct_trade'\)/],
    ["SavedDeal_feeBps_range", /"feeBps" >= 0 AND "feeBps" <= 10000/],
    ["NotificationEvent_status_valid", /"status" IN \('pending', 'deferred', 'delivered', 'failed', 'suppressed', 'expired'\)/],
    ["NotificationDelivery_status_valid", /"status" IN \('pending', 'deferred', 'sent', 'failed', 'invalid_subscription', 'suppressed'\)/],
    ["Goal_status_valid", /"status" IN \('active', 'achieved', 'archived'\)/],
    ["TradingTransaction_type_valid", /"type" IN \('buy', 'sell', 'adjustment', 'deposit', 'withdrawal'\)/],
    ["TradingTransaction_source_valid", /"source" IN \('manual', 'imported', 'system'\)/],
    ["TradingPosition_quantitySource_valid", /"quantitySource" IN \('manual', 'imported', 'mixed'\)/],
    ["TradingPriceTarget_direction_valid", /"direction" IN \('below', 'above'\)/],
    ["AlertDelivery_status_valid", /"status" IN \('pending', 'sent', 'failed', 'suppressed', 'deferred'\)/],
    ["AlertChannelDelivery_status_valid", /"status" IN \('pending', 'sent', 'failed', 'suppressed'\)/],
    // CompanionToken expiry cross-field is deliberately NOT pinned: live
    // full-suite rehearsal proved backdating expiresAt (elapsed-token
    // simulation/update path) is legitimate — see the migration header.
  ];

  it("AUD-26: check-constraint migration pins the full inventoried vocabulary set", () => {
    const name = "20261215120000_db_check_constraints";
    expect(all).toContain(name);
    const sql = migrationSql(name).replace(/\s+/g, " ");
    expect(sql.match(/ADD CONSTRAINT/g) ?? []).toHaveLength(EXPECTED_CHECKS.length);
    for (const [constraint, expr] of EXPECTED_CHECKS) {
      expect(sql, `${constraint} must be added by ${name}`).toContain(`ADD CONSTRAINT "${constraint}" CHECK (${expr.source.replaceAll("\\(", "(").replaceAll("\\)", ")")}`);
    }
    // C-06 guard: signed/zero quantity is deliberate design — no CHECK may
    // bound the quantity column itself (the quantitySource vocabulary
    // check above is about provenance labels, not amounts).
    const checksOnly = [...sql.matchAll(/CHECK \(([^)]*)\)/g)].map((m) => m[1] ?? "");
    for (const expr of checksOnly) {
      expect(expr, `quantity must stay unbounded, got CHECK (${expr})`).not.toMatch(/"quantity"\s*(>|>=|<|<=)/);
    }
    // The documented exclusions stay documented.
    expect(sql).toContain("C-06");
    expect(sql).toContain("NO qty");
  });

  it("F-03: syncrun-partial migration widens ONLY the SyncRun status CHECK (expand-only)", () => {
    const name = "20261215130000_syncrun_partial_status";
    expect(all).toContain(name);
    const sql = migrationSql(name).replace(/\s+/g, " ");
    expect(sql).toContain('DROP CONSTRAINT "SyncRun_status_valid"');
    expect(sql).toContain(
      `ADD CONSTRAINT "SyncRun_status_valid" CHECK ("status" IN ('success', 'failed', 'skipped', 'recovered', 'partial'))`
    );
    // Exactly one constraint is replaced — no other DDL hides in the file.
    expect(sql.match(/ADD CONSTRAINT "/g) ?? []).toHaveLength(1);
    expect(sql.match(/DROP CONSTRAINT "/g) ?? []).toHaveLength(1);
    expect(sql).not.toMatch(/\b(CREATE|DROP)\s+(TABLE|INDEX|COLUMN)\b/i);
    expect(sql).not.toMatch(/\bADD\s+COLUMN\b/i);
  });

  it("2.18.0: circulation migration is metadata-only expand-only nullable ADD COLUMN", () => {
    const name = "20261224120000_trading_intelligence_circulation";
    expect(all).toContain(name);
    const sql = migrationSql(name)
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sql.match(/ADD COLUMN "circulation" BIGINT/g) ?? []).toHaveLength(2);
    expect(sql).toContain('ALTER TABLE "TornItemCatalog" ADD COLUMN "circulation" BIGINT;');
    expect(sql).toContain('ALTER TABLE "TornItemPriceSnapshot" ADD COLUMN "circulation" BIGINT;');
    expect(sql).not.toMatch(/\bDEFAULT\b|\bNOT NULL\b|\b(DROP|CREATE|UPDATE|DELETE)\b/i);
    expect(sql).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i);
  });

  it("2.18.1: sale-observations migration is expand-only CREATE TABLE + indexes", () => {
    const name = "20261225120000_market_sale_observations";
    expect(all).toContain(name);
    const sql = migrationSql(name)
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sql).toContain('CREATE TABLE "TornItemSaleObservation"');
    expect(sql).toContain('"salePrice" BIGINT');
    expect(sql).toContain('"circulation" BIGINT');
    expect(sql.match(/CREATE\s+(UNIQUE\s+)?INDEX/g) ?? []).toHaveLength(3);
    expect(sql).not.toMatch(/\b(ALTER|DROP|UPDATE|DELETE|INSERT|TRUNCATE)\b/i);
  });

  it("2.18.3: backtest-runs migration is expand-only CREATE TABLE + indexes", () => {
    const name = "20261227120000_trading_backtest_runs";
    expect(all).toContain(name);
    const sql = migrationSql(name)
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sql).toContain('CREATE TABLE "TradingBacktestRun"');
    expect(sql).toContain('"inputHash" VARCHAR NOT NULL');
    expect(sql).toContain('"resultHash" VARCHAR NOT NULL');
    expect(sql).toContain('"metrics" JSONB NOT NULL');
    expect(sql.match(/CREATE\s+(UNIQUE\s+)?INDEX/g) ?? []).toHaveLength(2);
    expect(sql).not.toMatch(/\b(ALTER|DROP|UPDATE|DELETE|INSERT|TRUNCATE)\b/i);
  });

  it("2.18.4: ai-analyst-audit migration is expand-only CREATE TABLE + indexes", () => {
    const name = "20261228120000_ai_analyst_audit";
    expect(all).toContain(name);
    const sql = migrationSql(name)
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sql).toContain('CREATE TABLE "AiAnalystQuery"');
    expect(sql).toContain('"questionHash" VARCHAR NOT NULL');
    expect(sql.match(/CREATE\s+(UNIQUE\s+)?INDEX/g) ?? []).toHaveLength(2);
    expect(sql).not.toMatch(/\b(ALTER|DROP|UPDATE|DELETE|INSERT|TRUNCATE)\b/i);
  });

  /* ---------------------------------------------------------------------- */
  /* AUD-39 (D-5): concurrent index builds stay OUT of migrations (Prisma  */
  /* wraps them in a transaction, where CONCURRENTLY is illegal); the      */
  /* out-of-band operator script owns that path with its deploy note.      */
  /* ---------------------------------------------------------------------- */
  it("AUD-39: concurrent-index script exists with deploy note; no migration builds concurrently", () => {
    for (const name of all) {
      expect(migrationSql(name), `${name} must not use CREATE INDEX CONCURRENTLY (illegal inside Prisma's migration transaction)`).not.toMatch(
        /CREATE\s+INDEX\s+CONCURRENTLY/i
      );
    }
    const script = readFileSync(
      fileURLToPath(new URL("../../../scripts/concurrent-index-notification-event.ts", import.meta.url)),
      "utf8"
    );
    expect(script).toContain("CREATE INDEX CONCURRENTLY IF NOT EXISTS");
    expect(script).toContain('"NotificationEvent_userId_status_detectedAt_idx"');
    expect(script).toContain("20261207120000_notification_event_lifecycle");
    expect(script).toContain("BEFORE `prisma migrate deploy`");
    expect(script).toContain("--dry-run");
    expect(script).toContain("DROP INDEX CONCURRENTLY");
  });

  describe("startup schema compatibility guard (B4/F4)", () => {
    const dbUrl = process.env.TEST_DATABASE_URL ?? "";
    const suite = dbUrl ? describe : describe.skip;

    suite("against the migrated throwaway database", () => {
      it("checkNotificationLifecycleSchema() reports all 8 required columns present", async () => {
        const { checkNotificationLifecycleSchema } = await import("../src/schema-compat.js");
        const result = await checkNotificationLifecycleSchema();
        expect(result.ok).toBe(true);
        expect(result.missing).toEqual([]);
      });
    });
  });

  describe("live deploy check (TEST_DATABASE_URL)", () => {
    const dbUrl = process.env.TEST_DATABASE_URL ?? "";
    const suite = dbUrl ? describe : describe.skip;

    suite("against a throwaway database", () => {
      const prisma = (args: string[]): string =>
        execFileSync("pnpm", ["exec", "prisma", ...args, "--schema", "packages/database/prisma/schema.prisma"], {
          env: { ...process.env, DATABASE_URL: dbUrl },
          encoding: "utf8",
        });

      it("migrate deploy succeeds (clean install when the DB is empty)", () => {
        const out = prisma(["migrate", "deploy"]);
        expect(out).toMatch(/migrations? (have|has) been (successfully )?applied|No pending migrations/i);
      });

      it("a second migrate deploy is a no-op (idempotence)", () => {
        const out = prisma(["migrate", "deploy"]);
        expect(out).toMatch(/No pending migrations|already in sync/i);
      });

      it("prisma validate accepts the resulting schema", () => {
        const out = prisma(["validate"]);
        expect(out).toMatch(/valid/i);
      });
    });
  });

  /* ---------------------------------------------------------------------- */
  /* AUD-12/AUD-26 live half (TEST_DATABASE_URL): the deployed objects     */
  /* must match the pinned SQL, and the invariants must actually reject    */
  /* junk while accepting every boundary-legal value (incl. C-06 signed    */
  /* quantity). Throwaway rows are cascade-deleted in `finally`.           */
  /* ---------------------------------------------------------------------- */
  describe("live DB invariants (AUD-12 partial index + AUD-26 CHECKs)", () => {
    const dbUrl = process.env.TEST_DATABASE_URL ?? "";
    const suite = dbUrl ? describe : describe.skip;

    suite("against the migrated throwaway database", () => {
      const cleanupIds: string[] = [];

      const client = async () => {
        const { getPrismaClient } = await import("../src/client.js");
        return getPrismaClient();
      };

      it("AUD-12: pg_indexes shows the partial unique index with its WHERE predicate", async () => {
        const db = await client();
        const rows = await db.$queryRawUnsafe<Array<{ indexdef: string }>>(
          `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'TornAccount' AND indexname = 'TornAccount_tornId_real_key'`
        );
        expect(rows, "TornAccount_tornId_real_key must exist on the live DB").toHaveLength(1);
        const def = (rows[0]?.indexdef ?? "").replace(/\s+/g, " ");
        expect(def).toContain('CREATE UNIQUE INDEX "TornAccount_tornId_real_key"');
        expect(def).toContain('WHERE ("isDemo" = false)');
      });

      it("AUD-12: duplicate REAL tornId is rejected; duplicate DEMO tornId stays legal", async () => {
        const db = await client();
        const tag = `mig-safety-${Date.now()}`;
        const ids = [`${tag}-real-a`, `${tag}-real-b`, `${tag}-demo-a`, `${tag}-demo-b`];
        cleanupIds.push(...ids);
        const tornId = 2_000_000_216;
        try {
          for (const [id, isDemo] of [
            [ids[0]!, false],
            [ids[1]!, false],
            [ids[2]!, true],
            [ids[3]!, true],
          ] as const) {
            await db.user.create({ data: { id, displayName: id, role: isDemo ? "owner" : "user", isDemo } });
          }
          const account = (userId: string, isDemo: boolean) => ({
            userId,
            tornId,
            isDemo,
            name: "Migration Safety Probe",
            level: 1,
            firstSeenAt: new Date(),
            lastSeenAt: new Date(),
          });
          await db.tornAccount.create({ data: account(ids[0]!, false) });
          await expect(db.tornAccount.create({ data: account(ids[1]!, false) })).rejects.toThrow(
            /TornAccount_tornId_real_key|unique/i
          );
          // Demo identities sit outside the invariant by design (segmented
          // demo datasets reuse the synthetic tornId freely).
          await db.tornAccount.create({ data: account(ids[2]!, true) });
          await db.tornAccount.create({ data: account(ids[3]!, true) });
        } finally {
          await db.user.deleteMany({ where: { id: { in: ids } } });
        }
      });

      it("AUD-26: pg_constraint shows every pinned CHECK, validated", async () => {
        const db = await client();
        const rows = await db.$queryRawUnsafe<Array<{ conname: string; convalidated: boolean }>>(
          `SELECT conname, convalidated FROM pg_constraint
            WHERE connamespace = 'public'::regnamespace AND contype = 'c'`
        );
        const byName = new Map(rows.map((r) => [r.conname, r.convalidated]));
        for (const [constraint] of EXPECTED_CHECKS) {
          expect(byName.get(constraint), `${constraint} must exist on the live DB`).toBe(true);
        }
      });

      it("AUD-26: junk vocabulary/ranges are rejected; boundary-legal values (incl. signed qty) accepted", async () => {
        const db = await client();
        const userId = `mig-safety-aud26-${Date.now()}`;
        cleanupIds.push(userId);
        try {
          await expect(db.user.create({ data: { id: userId, displayName: "probe", role: "superadmin" } })).rejects.toThrow(
            /User_role_valid|check constraint/i
          );
          const user = await db.user.create({ data: { id: userId, displayName: "probe", role: "user" } });
          expect(user.role).toBe("user");

          await expect(
            db.syncState.create({ data: { userId, resource: "probe-bogus", status: "bogus" } })
          ).rejects.toThrow(/SyncState_status_valid|check constraint/i);
          await expect(
            db.syncState.create({ data: { userId, resource: "probe-zero-freq", frequencySeconds: 0, status: "idle" } })
          ).rejects.toThrow(/SyncState_frequencySeconds_positive|check constraint/i);
          await db.syncState.create({ data: { userId, resource: "probe-ok", frequencySeconds: 60, status: "capability_denied" } });

          const deal = (feeBps: number, status: string) =>
            db.savedDeal.create({
              data: { userId, itemId: 206, buyPrice: 100n, sellPrice: 150n, quantity: 1, feeBps, expectedNet: 0n, status },
            });
          await expect(deal(10_001, "watching")).rejects.toThrow(/SavedDeal_feeBps_range|check constraint/i);
          await expect(deal(-1, "watching")).rejects.toThrow(/SavedDeal_feeBps_range|check constraint/i);
          await expect(deal(500, "bogus")).rejects.toThrow(/SavedDeal_status_valid|check constraint/i);
          await deal(0, "watching");
          await deal(10_000, "purchased");

          const now = new Date();
          // CompanionToken: null expiry (never-expires opt-out) is the
          // boundary-legal shape; no expiry cross-field CHECK is pinned
          // (backdated expiresAt is a legitimate elapsed-token path).
          await db.companionToken.create({
            data: { userId, tokenHash: `mig-safety-null-${Date.now()}`, scopes: [], createdAt: now, expiresAt: null },
          });

          // C-06: negative adjustment quantity and zero-quantity cash
          // movements are legitimate journal rows and must be accepted.
          await db.tradingTransaction.create({
            data: { userId, itemId: 206, type: "adjustment", quantity: -3, occurredAt: now },
          });
          await db.tradingTransaction.create({ data: { userId, type: "deposit", quantity: 0, occurredAt: now } });
          await expect(
            db.tradingTransaction.create({ data: { userId, type: "bogus", quantity: 1, occurredAt: now } })
          ).rejects.toThrow(/TradingTransaction_type_valid|check constraint/i);

          // F-03: "partial" is a legal SyncRun terminal status; junk is not.
          await expect(db.syncRun.create({ data: { userId, resource: "money_logs", status: "partial" } })).resolves.toMatchObject({
            status: "partial",
          });
          await expect(db.syncRun.create({ data: { userId, resource: "money_logs", status: "mostly-fine" } })).rejects.toThrow(
            /SyncRun_status_valid|check constraint/i
          );
        } finally {
          await db.user.deleteMany({ where: { id: { in: [userId] } } });
        }
      });
    });
  });

  /* ---------------------------------------------------------------------- */
  /* 2.18.5: user FKs + ON DELETE CASCADE on 2.18.3/2.18.4 audit tables.    */
  /* ---------------------------------------------------------------------- */
  it("2.18.5: user cascade migration is pinned in SQL and schema", () => {
    const sql = migrationSql("20261229120000_trading_intelligence_user_cascades").replace(/\s+/g, " ");
    expect(sql).toMatch(/ALTER TABLE "TradingBacktestRun"\s+ADD CONSTRAINT "TradingBacktestRun_userId_fkey"/);
    expect(sql).toMatch(/ALTER TABLE "AiAnalystQuery"\s+ADD CONSTRAINT "AiAnalystQuery_userId_fkey"/);
    expect(sql.match(/FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE ON UPDATE CASCADE/g)?.length).toBe(2);
    const schema = readFileSync(fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)), "utf8");
    expect(schema).toContain('model TradingBacktestRun {\n  id         String   @id @default(cuid())\n  userId     String\n  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)');
    expect(schema).toContain('model AiAnalystQuery {\n  id              String   @id @default(cuid())\n  userId          String\n  user            User     @relation(fields: [userId], references: [id], onDelete: Cascade)');
  });

  describe("2.18.5 live user-cascade proof (TEST_DATABASE_URL)", () => {
    const dbUrl = process.env.TEST_DATABASE_URL ?? "";
    const suite = dbUrl ? describe : describe.skip;

    suite("against the migrated throwaway database", () => {
      it("deleting a user cascades backtest runs and AI query audits", async () => {
        const { getPrismaClient } = await import("@tornscope/database");
        const db = getPrismaClient();
        const userId = `mig-cascade-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        try {
          await db.user.create({ data: { id: userId, displayName: "cascade probe", role: "user" } });
          await db.tradingBacktestRun.create({
            data: {
              userId,
              strategy: "momentum_breakout",
              window: "7d",
              asOfSec: 1_782_000_000n,
              inputHash: "a".repeat(64),
              resultHash: "b".repeat(64),
              metrics: {},
              limits: {},
            },
          });
          await db.aiAnalystQuery.create({
            data: {
              userId,
              mode: "deterministic",
              questionHash: "c".repeat(64),
              toolsCalled: [],
              evidenceClasses: {},
              citationCount: 0,
              status: "ok",
              durationMs: 1,
            },
          });
          expect(await db.tradingBacktestRun.count({ where: { userId } })).toBe(1);
          expect(await db.aiAnalystQuery.count({ where: { userId } })).toBe(1);

          await db.user.delete({ where: { id: userId } });
          expect(await db.tradingBacktestRun.count({ where: { userId } })).toBe(0);
          expect(await db.aiAnalystQuery.count({ where: { userId } })).toBe(0);
        } finally {
          await db.user.deleteMany({ where: { id: userId } });
          await db.$disconnect();
        }
      });
    });
  });
});
