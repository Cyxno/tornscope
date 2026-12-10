import { getPrismaClient, bigintToNumber } from "../client.js";
import { routeLog, moneyPlanFor, travelTransitionFor } from "../normalizers/titles.js";

/**
 * Developer audit: data-health + domain-coverage report over the collected
 * history.
 *
 *   pnpm torn:audit [--user <id|email|tornId>]   (DATABASE_URL must point at
 *                                                 the instance)
 *
 * Per user (real vs demo kept apart):
 * - record counts per table
 * - sync run outcomes + last errors per resource
 * - DOMAIN COVERAGE: raw candidate logs vs structured events per domain
 *   (money / rehab / travel / drugs). Coverage is only computed when the
 *   candidate set is known from real stored logs — never invented.
 * - travel pipeline detail: transitions by type, assembled trips, unmatched
 * - money ledger direction split (neutral + unknown never enter P&L)
 * - unknown log review: top-20 timeline-only (category, title) pairs with a
 *   sanitized sample payload
 */

function parseArgs(argv: string[]): { user?: string } {
  const args: { user?: string } = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--user") args.user = argv[++i];
  }
  return args;
}

async function resolveUser(db: ReturnType<typeof getPrismaClient>, selector?: string) {
  const users = await db.user.findMany({
    select: { id: true, displayName: true, isDemo: true, tornAccount: { select: { tornId: true } } },
    orderBy: [{ isDemo: "asc" }, { createdAt: "asc" }],
  });
  if (!selector) return users;
  const match = users.find(
    (u) =>
      u.id === selector ||
      u.displayName.toLowerCase() === selector.toLowerCase() ||
      u.tornAccount?.tornId === Number(selector)
  );
  if (!match) throw new Error(`no user matches "${selector}"`);
  return [match];
}

function sanitizePayload(data: unknown): string {
  if (data === null || data === undefined) return "(no payload)";
  let json: string;
  try {
    json = JSON.stringify(data);
  } catch {
    return "(unserializable payload)";
  }
  return json.length > 160 ? `${json.slice(0, 157)}...` : json;
}

async function main(): Promise<void> {
  const { user: userSelector } = parseArgs(process.argv);
  const db = getPrismaClient();

  const users = await resolveUser(db, userSelector);

  console.log("\n=== TornScope data audit ===\n");

  for (const user of users) {
    const label = user.isDemo ? "DEMO" : "REAL";
    console.log(`--- user ${user.id} [${label}] "${user.displayName}" ---`);

    const [
      tornAccount, credentials, syncStates, syncRuns, userSnapshots, networth,
      personalStats, drugs, rehab, travel, travelItems, transitions, money, timeline,
    ] = await Promise.all([
      db.tornAccount.count({ where: { userId: user.id } }),
      db.apiCredential.count({ where: { userId: user.id } }),
      db.syncState.count({ where: { userId: user.id } }),
      db.syncRun.count({ where: { userId: user.id } }),
      db.userSnapshot.count({ where: { userId: user.id } }),
      db.networthSnapshot.count({ where: { userId: user.id } }),
      db.personalStatSnapshot.count({ where: { userId: user.id } }),
      db.drugEvent.count({ where: { userId: user.id } }),
      db.rehabEvent.count({ where: { userId: user.id } }),
      db.travelEvent.count({ where: { userId: user.id } }),
      db.travelItemEvent.count({ where: { userId: user.id } }),
      db.travelTransition.count({ where: { userId: user.id } }),
      db.moneyEvent.count({ where: { userId: user.id } }),
      db.timelineEvent.count({ where: { userId: user.id } }),
    ]);

    const rows: Array<[string, number]> = [
      ["TornAccount", tornAccount],
      ["ApiCredential", credentials],
      ["SyncState", syncStates],
      ["SyncRun (90d retained)", syncRuns],
      ["UserSnapshot", userSnapshots],
      ["NetworthSnapshot", networth],
      ["PersonalStatSnapshot", personalStats],
      ["DrugEvent", drugs],
      ["RehabEvent", rehab],
      ["TravelEvent", travel],
      ["TravelItemEvent", travelItems],
      ["TravelTransition", transitions],
      ["MoneyEvent", money],
      ["TimelineEvent", timeline],
    ];
    for (const [table, count] of rows) console.log(`${table.padEnd(22)} ${String(count).padStart(8)}`);

    // Sync run outcomes
    const runs = await db.syncRun.groupBy({
      by: ["resource", "status"],
      where: { userId: user.id },
      _count: { _all: true },
      _sum: { recordsCollected: true },
    });
    if (runs.length > 0) {
      console.log("\n  sync runs:");
      for (const r of runs.sort((a, b) => a.resource.localeCompare(b.resource))) {
        console.log(
          `    ${r.resource.padEnd(15)} ${r.status.padEnd(8)} runs=${String(r._count._all).padStart(5)} records=${String(r._sum.recordsCollected ?? 0)}`
        );
      }
    }

    const failed = await db.syncState.findMany({
      where: { userId: user.id, errorMessage: { not: null } },
      select: { resource: true, errorMessage: true },
    });
    for (const f of failed) {
      console.log(`    ! ${f.resource}: ${f.errorMessage?.slice(0, 120)}`);
    }

    /* ------------------------------------------------------------------ */
    /* Domain coverage: candidate raw logs vs structured events            */
    /* ------------------------------------------------------------------ */

    const logRows = await db.timelineEvent.findMany({
      where: { userId: user.id, type: "log" },
      select: { category: true, title: true, metadata: true, occurredAt: true },
    });

    // Structured-event coverage windows per domain.
    const [drugWindow, moneyWindow, rehabWindow, transitionWindow, tornEventWindow, timelineWindow, networthWindow] = await Promise.all([
      db.drugEvent.aggregate({ where: { userId: user.id }, _min: { occurredAt: true }, _max: { occurredAt: true }, _count: { _all: true } }),
      db.moneyEvent.aggregate({ where: { userId: user.id }, _min: { occurredAt: true }, _max: { occurredAt: true }, _count: { _all: true } }),
      db.rehabEvent.aggregate({ where: { userId: user.id }, _min: { occurredAt: true }, _max: { occurredAt: true }, _count: { _all: true } }),
      db.travelTransition.aggregate({ where: { userId: user.id }, _min: { occurredAt: true }, _max: { occurredAt: true }, _count: { _all: true } }),
      db.timelineEvent.aggregate({ where: { userId: user.id, type: "torn_event" }, _min: { occurredAt: true }, _max: { occurredAt: true }, _count: { _all: true } }),
      db.timelineEvent.aggregate({ where: { userId: user.id }, _min: { occurredAt: true }, _max: { occurredAt: true }, _count: { _all: true } }),
      db.networthSnapshot.aggregate({ where: { userId: user.id }, _min: { capturedAt: true }, _max: { capturedAt: true }, _count: { _all: true } }),
    ]);

    const fmt = (d: Date | null): string => (d ? d.toISOString().slice(0, 16).replace("T", " ") : "—");
    const requestedStart = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

    const states = await db.syncState.findMany({ where: { userId: user.id }, orderBy: { resource: "asc" } });
    const stateByResource = new Map(states.map((s) => [s.resource, s]));
    const historyDays = Number(process.env.TORN_SYNC_INITIAL_HISTORY_DAYS ?? 180);

    const coverageRows: Array<[string, string, string, string, string, string]> = [];
    for (const resource of ["drugs", "rehab", "money_logs", "travel", "events"] as const) {
      const state = stateByResource.get(resource);
      const sourceEarliest = state?.sourceEarliestAt !== null && state?.sourceEarliestAt !== undefined ? fmt(new Date(Number(state.sourceEarliestAt) * 1000)) : "—";
      const stored = (() => {
        switch (resource) {
          case "drugs": return [drugWindow._min.occurredAt, drugWindow._max.occurredAt] as const;
          case "rehab": return [rehabWindow._min.occurredAt, rehabWindow._max.occurredAt] as const;
          case "money_logs": return [moneyWindow._min.occurredAt, moneyWindow._max.occurredAt] as const;
          case "travel": return [transitionWindow._min.occurredAt, transitionWindow._max.occurredAt] as const;
          case "events": return [tornEventWindow._min.occurredAt, tornEventWindow._max.occurredAt] as const;
        }
      })();
      coverageRows.push([
        resource,
        requestedStart(historyDays),
        sourceEarliest,
        fmt(stored[0]),
        fmt(stored[1]),
        state?.stopReason ?? "—",
      ]);
    }

    console.log(`\n  historical coverage (requested history: ${historyDays} days):`);
    console.log(`    ${["resource", "requested start", "available from", "stored since", "stored until", "stop reason"].join("  ")}`);
    for (const [resource, req, avail, since, until, reason] of coverageRows) {
      console.log(`    ${resource.padEnd(11)} ${req.padEnd(15)} ${avail.padEnd(18)} ${since.padEnd(18)} ${until.padEnd(18)} ${reason}`);
    }
    const distinctTotals = await db.networthSnapshot.findMany({
      where: { userId: user.id },
      distinct: ["total"],
      select: { total: true },
    });
    console.log(`    networth: snapshots=${networthWindow._count._all} distinctValues=${distinctTotals.length} trackingSince=${networthWindow._min.capturedAt ? fmt(networthWindow._min.capturedAt) : "—"} latest=${networthWindow._max.capturedAt ? fmt(networthWindow._max.capturedAt) : "—"}`);

    // Travel source retention differs per log type — report each title's
    // stored window (depart/arrive/purchase feed trip reconstruction).
    const travelTitles = await db.timelineEvent.groupBy({
      by: ["title"],
      where: { userId: user.id, type: "log", category: "Travel" },
      _count: { _all: true },
      _min: { occurredAt: true },
      _max: { occurredAt: true },
    });
    if (travelTitles.length > 0) {
      console.log("    travel source types stored (retention differs per type):");
      for (const t of travelTitles.sort((a, b) => (a._min.occurredAt?.getTime() ?? 0) - (b._min.occurredAt?.getTime() ?? 0))) {
        console.log(`      ${t.title.padEnd(22)} n=${String(t._count._all).padStart(5)}  ${fmt(t._min.occurredAt)} -> ${fmt(t._max.occurredAt)}`);
      }
      const earliestComplete = await db.travelEvent.findFirst({
        where: { userId: user.id, source: "trip", returnedAt: { not: null } },
        orderBy: { departedAt: "asc" },
        select: { departedAt: true, destination: true },
      });
      console.log(`    earliest complete stored trip: ${earliestComplete ? `${earliestComplete.destination} departing ${fmt(earliestComplete.departedAt)}` : "—"}`);
      const unattached = await db.travelItemEvent.count({ where: { userId: user.id, travelEventId: null } });
      console.log(`    unattached abroad purchases (kept, never invented into trips): ${unattached}`);
    }

    // Category sync efficiency (per-category incremental cursors).
    for (const resource of ["money_logs", "drugs"] as const) {
      const catStates = await db.syncCategoryState.findMany({
        where: { userId: user.id, resource },
        orderBy: { categoryId: "asc" },
      });
      if (catStates.length === 0) continue;
      const totalPages = catStates.reduce((n, c) => n + (c.lastWalkPages ?? 0), 0) as number;
      const totalInserted: number = catStates.reduce((n: number, c) => n + (c.lastRecordsInserted ?? 0), 0);
      console.log(`    ${resource} category sync (last walk): ${catStates.length} categories, ${totalPages} pages, ${totalInserted} inserted`);
      const sorted = [...catStates].sort((a, b) => (b.lastWalkPages ?? 0) - (a.lastWalkPages ?? 0)).slice(0, 10);
      for (const c of sorted) {
        const label = String(c.categoryTitle ?? c.categoryId).padEnd(24).slice(0, 24);
        console.log(`      ${label} pages ${String(c.lastWalkPages ?? 0).padStart(3)}  inserted ${String(c.lastRecordsInserted ?? 0).padStart(5)}  [${c.status}]`);
      }
    }

    // Adaptive scheduling efficiency per walk resource.
    for (const resource of ["money_logs", "drugs", "travel", "rehab"] as const) {
      const catStates = await db.syncCategoryState.findMany({
        where: { userId: user.id, resource },
        orderBy: { categoryId: "asc" },
      });
      if (catStates.length === 0) continue;
      const now = Date.now();
      const dueNow = catStates.filter((c) => c.nextRunAt === null || c.nextRunAt.getTime() <= now).length;
      const tier = (c: (typeof catStates)[number]): string => {
        if (c.status === "access_denied") return "access_denied";
        if (c.status === "failed") return "retry";
        if (!c.lastActivityAt) return "very_cold";
        const ageH = (now - c.lastActivityAt.getTime()) / 3_600_000;
        if (ageH <= 1) return "hot";
        if (ageH <= 6) return "warm";
        if (ageH <= 48) return "cold";
        return "very_cold";
      };
      const tiers: Record<string, number> = {};
      let callsPerHour = 0;
      for (const c of catStates) {
        tiers[tier(c)] = (tiers[tier(c)] ?? 0) + 1;
        callsPerHour += 3600 / Math.max(60, c.frequencySeconds ?? 21600);
      }
      const tierText = Object.entries(tiers).map(([k, v]) => `${k}=${v}`).join(" ");
      console.log(`    ${resource} schedule: ${tierText} | due now=${dueNow} | est. API calls/hour=${callsPerHour.toFixed(0)}`);
    }

    // Faction data audit.
    const factionIdRow = await db.faction.findFirst({ select: { id: true, name: true } });
    const factionIdForUser = (await db.tornAccount.findUnique({ where: { userId: user.id }, select: { factionId: true } }))?.factionId ?? null;
    const warWhere = factionIdForUser !== null ? { factionId: factionIdForUser } : {};
    const [warsStored, chainCountDb, ocCountDb, balanceSnapDb] = await Promise.all([
      db.rankedWar.count({ where: warWhere }),
      db.factionChain.count({ where: { userId: user.id } }),
      db.organizedCrime.count({ where: { userId: user.id } }),
      db.factionBalanceSnapshot.count({ where: { userId: user.id } }),
    ]);
    const warAgg = await db.rankedWar.aggregate({ where: warWhere, _min: { startedAt: true }, _max: { startedAt: true } });
    const rw = await db.rankedWar.findFirst({ where: warWhere, orderBy: { startedAt: "desc" }, select: { opponentName: true, endedAt: true, winnerFactionId: true, factionId: true } });
    const factionPayouts = await db.moneyEvent.aggregate({
      where: { userId: user.id, category: "faction", direction: "income" },
      _count: { _all: true },
      _sum: { amount: true },
    });
    console.log(`    faction: id=${factionIdRow?.id ?? "—"} name=${factionIdRow?.name ?? "—"} | wars=${warsStored} chains=${chainCountDb} ocs=${ocCountDb} balanceSnaps=${balanceSnapDb}`);
    const warMin = warAgg._min.startedAt as Date | null;
    const warMax = warAgg._max.startedAt as Date | null;
    console.log(`      wars range: ${warMin ? fmt(warMin) : "—"} -> ${warMax ? fmt(warMax) : "—"}`);
    if (rw) console.log(`      latest war: ${rw.opponentName ?? "?"} | ${rw.winnerFactionId === rw.factionId ? "WIN" : rw.winnerFactionId !== null ? "LOSS" : "DRAW"} | ended ${rw.endedAt ? fmt(rw.endedAt) : "ongoing"}`);
    console.log(`      personal faction payouts: n=${factionPayouts._count._all} total=${bigintToNumber(factionPayouts._sum.amount ?? 0n)}`);

    interface TitleStat {
      category: string;
      title: string;
      count: number;
      route: string;
      classified: boolean;
      sample: string;
      rawData: unknown;
    }
    const byTitle = new Map<string, TitleStat>();
    for (const row of logRows) {
      const category = row.category ?? "(none)";
      const raw = row.metadata as { title?: string; data?: unknown } | null;
      const title = raw?.title ?? row.title ?? "(unknown)";
      const key = `${category}||${title}`;
      const stat = byTitle.get(key) ?? { category, title, count: 0, route: routeLog(category, title), classified: false, sample: sanitizePayload(raw?.data), rawData: raw?.data ?? {} };
      stat.count += 1;
      byTitle.set(key, stat);
    }
    const stats = [...byTitle.values()].sort((a, b) => b.count - a.count);

    // Money plan classification per title (skip = definitively not a movement).
    for (const stat of stats) {
      if (stat.route === "money") {
        const plan = moneyPlanFor(stat.category, stat.title);
        stat.classified = !!plan && !plan.skip;
      }
    }

    const candidates = {
      money: stats.filter((s) => s.route === "money" && s.classified).reduce((n, s) => n + s.count, 0),
      rehab: stats.filter((s) => s.route === "rehab").reduce((n, s) => n + s.count, 0),
      drugs: stats.filter((s) => s.route === "drugs").reduce((n, s) => n + s.count, 0),
      travelTransitions: stats
        .filter((s) => s.route === "travel" && travelTransitionFor(s.title, (s.rawData ?? {}) as Record<string, unknown>) !== null)
        .reduce((n, s) => n + s.count, 0),
    };

    const pct = (part: number, whole: number): string =>
      whole === 0 ? "n/a (no candidate logs)" : `${Math.min(100, Math.round((part / whole) * 100))}%`;

    const moneyClassified = await db.moneyEvent.groupBy({
      by: ["direction"],
      where: { userId: user.id },
      _count: { _all: true },
      _sum: { amount: true },
    });
    const moneyMapped = moneyClassified.filter((d) => d.direction !== "unknown").reduce((n, d) => n + d._count._all, 0);
    const tripsCompleted = await db.travelEvent.count({ where: { userId: user.id, source: "trip" } });
    const transitionsByType = await db.travelTransition.groupBy({
      by: ["type"],
      where: { userId: user.id },
      _count: { _all: true },
    });

    console.log("\n  domain coverage:");
    console.log(`    Money   candidates=${String(candidates.money).padStart(6)}  structured=${String(moneyMapped).padStart(6)}  coverage=${pct(moneyMapped, candidates.money)}  (unknown-direction rows excluded from coverage)`);
    console.log(`    Rehab   candidates=${String(candidates.rehab).padStart(6)}  structured=${String(rehab).padStart(6)}  coverage=${pct(rehab, candidates.rehab)}`);
    console.log(`    Drugs   candidates=${String(candidates.drugs).padStart(6)}  structured=${String(drugs).padStart(6)}  coverage=${pct(drugs, candidates.drugs)}`);
    console.log(`    Travel  transitionLogs=${String(candidates.travelTransitions).padStart(6)}  transitions=${String(transitions).padStart(6)}  trips=${tripsCompleted}  coverage=${pct(transitions, candidates.travelTransitions)}`);

    if (transitionsByType.length > 0) {
      console.log("    transitions by type:");
      for (const t of transitionsByType.sort((a, b) => a.type.localeCompare(b.type))) {
        console.log(`      ${t.type.padEnd(16)} ${String(t._count._all).padStart(6)}`);
      }
    }

    /* ------------------------------------------------------------------ */
    /* Money ledger by direction                                           */
    /* ------------------------------------------------------------------ */

    if (moneyClassified.length > 0) {
      console.log("\n  money ledger by direction (neutral/unknown never enter P&L):");
      for (const m of moneyClassified.sort((a, b) => a.direction.localeCompare(b.direction))) {
        console.log(`    ${m.direction.padEnd(8)} n=${String(m._count._all).padStart(6)} sum=${bigintToNumber(m._sum.amount ?? 0n)}`);
      }
    }

    /* ------------------------------------------------------------------ */
    /* Unmapped / timeline-only log review (top 20)                        */
    /* ------------------------------------------------------------------ */

    const unmapped = stats.filter((s) => s.route === "timeline").slice(0, 20);
    if (unmapped.length > 0) {
      console.log("\n  unmapped log titles (timeline-only, top 20 by frequency):");
      for (const u of unmapped) {
        console.log(`    ${String(u.count).padStart(6)}  [${u.category}] ${u.title}`);
        console.log(`           ${u.sample}`);
      }
    }

    const malformed = logRows.filter((r) => r.metadata === null || r.metadata === undefined).length;
    if (malformed > 0) console.log(`\n  malformed timeline rows (raw payload missing): ${malformed}`);
    console.log("");
  }

  console.log("=== end audit ===\n");
  process.exit(0);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("audit failed:", err);
    process.exit(1);
  });
