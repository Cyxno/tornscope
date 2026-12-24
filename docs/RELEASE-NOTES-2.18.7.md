# TornScope 2.18.7 — Final Review Remediation

Corrective patch on `fix/2.18.7-final-review-remediation`, responding to the
independent audit of TornScope 2.18.6 (`fix/2.18.6-final-audit-remediation` at
baseline HEAD `7faaec8f995c56019baee360aefa974fea5340cb`; earlier 2.18.5
baseline `2ab99e02525363eb9c5e97188c2b0ddc0f66a7d5`). **Not a feature
release.** Product identity remains **Personal Torn Analytics first**; Trading
is an additional read-only pillar. No Companion code, migration or unrelated
feature was changed.

**Status:** the final readiness decision and exact verification evidence are
recorded in
[2.18.7-FINAL-VERIFICATION.md](roadmap/2.18.7-FINAL-VERIFICATION.md). This
release is **not production-ready**: migration 47 remains **awaiting
production-copy rehearsal and release-owner approval**. No push, tag, merge,
release, deploy or production database change was performed.

## Upgrading

- **No new migration, no schema change and migration 47 untouched** in this
  patch. Migration 47
  (`20261229120000_trading_intelligence_user_cascades`, introduced in 2.18.5)
  remains additive and gated exactly as documented in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#2185-critical-correctness--security-remediation-migration-delta).
  It adds `TradingBacktestRun_userId_fkey` and `AiAnalystQuery_userId_fkey`
  (`ON DELETE CASCADE ON UPDATE CASCADE`).
- **Release gates that remain open (unchanged by 2.18.7):**
  - production-copy rehearsal of migration 47;
  - zero-orphan preflight in `TradingBacktestRun` and `AiAnalystQuery` on a
    production copy;
  - lock-duration measurement/blocking review on the production-copy rehearsal;
  - release-owner approval of cascade-retention semantics before deploy;
  - rollback compatibility verification (application-only rollback; leave the
    two FK constraints in place because older code tolerates them and database
    cascade deletion remains active until a separately reviewed forward
    migration).
  The expanded checklist and exact SQL are in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#production-copy-rehearsal-checklist-mandatory-not-yet-performed).
  If orphans exist, do not deploy the migration or delete rows silently; follow
  the documented stop/retain or separately approved remediation process.
- No new runtime dependencies and no new required environment variables.
  Existing `AI_ANALYST_*` behavior remains documented in
  [.env.example](../.env.example) and
  [CONFIGURATION.md](CONFIGURATION.md#ai-trading-analyst-optional-2184--2185).

## Review findings remediated

| # | Area | What was wrong | What changed |
|---|---|---|---|
| 1 | Portfolio analytics holding history | When the bounded journal was truncated, a retained later purchase could be treated as the original acquisition, understating holding days | `buildPortfolioIntelligence` accepts `journalTruncated`; when true, per-position `holdingDays`, `averageHoldingDays` stay `null` and a disclosure states that a retained later purchase is never treated as the original acquisition. `priceHistoryTruncated` adds an explicit partial-history disclosure |
| 2 | Backtest / live scan cache isolation | `createBacktest` cleared and then used the shared 60s Deal Finder scan cache, so a historical run could read or overwrite the cache used by live scans | `dealFinder.ts` exposes `loadDealScanUncached(nowMs)` over a shared `fetchDealScan` body; `createBacktest` uses the uncached loader and no longer touches the live cache. Live scans within 60s of a backtest use current data |
| 3 | Portfolio service snapshot bounds and fairness | Price snapshot reads were capped at 40,000 rows ordered by `itemId, observedAt` ascending, favoring low item IDs, silently truncating high IDs, with no metadata and without an as-of upper bound; truncation was not visible in the UI | Fair per-item ranking (`ROW_NUMBER() OVER (PARTITION BY itemId ORDER BY observedAt DESC, id DESC)`) with `LIMIT + 1` per item under a 40,000-row total budget (per-item budget `floor(40000 / itemCount)`, minimum 1), inclusive `observedAt <= asOfSec`, explicit UTC wall-time SQL literals. Response now carries `truncation.transactions` and `truncation.priceSnapshots`; analytics and the Portfolio Intelligence panel disclose partial history, incomplete holding periods and incomplete cash reconstruction |
| 4 | AI provider fallback | Empty or fully rejected provider claims could still be reported as `mode: "provider"` with no retained provider claims, and fallback metadata/audit status was ambiguous | Provider mode is reported only when at least one provider claim survives validation. Empty (`empty_claims`) or fully rejected (`rejected_claims`) provider output, and provider errors (`provider_error`), synthesize deterministic grounded claims with `mode: "deterministic"`, `providerModel: null`, `providerFallback: true`, an explicit `providerFallbackReason` and fallback disclosure; the persisted audit row uses deterministic mode and status `provider_error` |
| 5 | Trading-signal evidence counts | `evidenceCounts` were incremented during construction before the 100-signal cap, so counts included excluded signals and disagreed with returned signals | `evidenceCounts` is computed from the returned post-cap slice. When more than 100 signals qualify, `truncation.signals = { limit, produced, returned, truncated, order }` is emitted and a disclosure states that `evidenceCounts` cover only returned signals |
| 6 | Signals panel truncation wording | The circulation warning claimed an incorrect "oldest-first" tie order and did not clearly bound the excluded count | The panel shows the actual selection order from metadata, the row limit and returned count, states that earlier 30-day observations are excluded, that the exact number of excluded rows may be unknown, and that circulation-change signals may be incomplete; it also renders signal-list truncation metadata when the 100-signal cap applies |
| 7 | AI numeric validation gaps | Prose validation could miss scientific notation (`1e9`), unit-adjacent values (`99999coins`), multiplication (`5x`), Unicode decimal digits, and negative/compound numeric forms | Numeric prose detection now rejects currency symbols (`$ % € £ ¥`) and any Unicode decimal-digit run not embedded in an identifier token (`(?<![\p{L}\p{N}_])[\p{Nd}]+`), while cited fact label/value/source/window/tool/metric tokens are still stripped first. Deterministic `claimFromFact` construction and authoritative-fact citation checks are preserved |
| 8 | Backtest benchmark input-order dependence | The equal-weight benchmark took entry/exit from caller-supplied point arrays without normalizing, filtering or sorting them, so results depended on input array order | `benchmarkReturn` filters finite positive points within `[fromSec, toSec]` and sorts chronologically (`t asc, price asc`) internally; the benchmark is independent of callers' array order and does not mutate caller data |

## Verification and limitations

- Full verification commands, static-check results, four default-parallel full
  test-suite runs (twice against a UTC throwaway database and twice against a
  `Europe/Amsterdam` throwaway database), remaining risks and the final
  readiness decision are recorded in
  [2.18.7-FINAL-VERIFICATION.md](roadmap/2.18.7-FINAL-VERIFICATION.md).
- Root cause, implementation and regression-test detail per finding is in
  [2.18.7-REMEDIATION-REPORT.md](roadmap/2.18.7-REMEDIATION-REPORT.md).
- Verification is local/throwaway-database only and does **not** substitute for
  an independent review, authorized production-copy migration 47 rehearsal,
  lock-duration measurement, release-owner cascade-retention approval, rollback
  compatibility verification, or production deployment approval.
- Existing bounded-read limits remain in force and are now explicitly
  disclosed where truncation affects reported metrics (journal 2,000 entries,
  price snapshots 40,000 rows, circulation 10,000 rows, signals 100 returned).
