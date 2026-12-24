# TornScope 2.18.6 — Final Audit Remediation

Corrective patch on `fix/2.18.6-final-audit-remediation`, responding to the
independent read-only audit of the 2.18.5 branch (code HEAD `4f474fd`, report
commit `64707e4`). **Not a feature release.** Product identity remains
**Personal Torn Analytics first**; Trading is an additional read-only pillar.
No Companion code or unrelated functionality was changed.

**Status:** the final readiness decision and exact verification evidence are
recorded in
[2.18.6-FINAL-VERIFICATION.md](roadmap/2.18.6-FINAL-VERIFICATION.md). This
release is **not production-ready**: migration 47 remains **awaiting
production-copy rehearsal and release-owner approval**. No push, tag, merge,
release or deploy was performed.

## Upgrading

- **No new migration and no schema change in 2.18.6.** Migration 47
  (`20261229120000_trading_intelligence_user_cascades`, introduced in 2.18.5)
  remains additive and gated as described in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#2185-critical-correctness--security-remediation-migration-delta).
  It adds `TradingBacktestRun_userId_fkey` and `AiAnalystQuery_userId_fkey`
  (`ON DELETE CASCADE ON UPDATE CASCADE`).
- **Migration 47 pre-deploy requirements:** verify zero orphan rows in both
  audit tables on a production copy, obtain release-owner approval for orphan
  handling and cascade retention, rehearse migration 47 with lock/blocking
  monitoring, verify constraints/row counts/second no-op deploy, verify
  cascade-delete behavior, and verify application-only rollback leaves the FKs
  in place. The expanded checklist and exact SQL are in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#production-copy-rehearsal-checklist-mandatory-not-yet-performed).
  If orphans exist, do not deploy the migration or delete rows silently; follow
  the documented stop/retain or separately approved remediation process.
- **Rollback:** application-only (ADR-0001). Leave the two FK constraints in
  place; older code tolerates them and database-level cascade deletion remains
  active until a separately reviewed forward migration.
- No new runtime dependencies and no new required environment variables.
  `AI_ANALYST_*` behavior and validation are documented in
  [.env.example](../.env.example) and
  [CONFIGURATION.md](CONFIGURATION.md#ai-trading-analyst-optional-2184--2185).

## Audit findings remediated

| Finding | Area | What was wrong | What changed |
|---|---|---|---|
| H-1 | Backtest sale-day look-ahead | `observedSaleDaysAsOf` and the API sale query included the decision day (`observedDay <= decisionDay`), so a whole-day sale aggregate could leak later intraday sales into an earlier decision | Sale evidence now uses only strictly prior UTC days: `decisionDay - 30` through `decisionDay - 1` (`observedDay < decisionDay`); API query bounds are `day(fromSec) - 30d <= observedDay < day(asOfSec)`; missing evidence remains `null`, distinct from explicit no-sale days; disclosure updated |
| M-1 | Trading-signal circulation truncation | Circulation observations were read ascending by `itemId, observedDay` with `take: 10000` and no truncation metadata, favoring low item IDs and silently dropping newer/high-ID rows | Newest-first selection (`observedDay desc, itemId asc, id asc`) with `LIMIT + 1`; retained rows replayed chronologically; response exposes `truncation.circulation = {limit, returned, truncated, order}`; analytics disclosure and Signals-panel warning state that earlier 30d circulation observations were excluded and signals may be incomplete |
| M-2 | AI `evidenceCounts` / audit mismatch | Counts were incremented during claim push, so dropped provider claims and re-pushed survivors could be counted inconsistently with returned claims and the persisted audit row | `evidenceCounts` is computed from the final retained claims; persisted `AiAnalystQuery.evidenceClasses` matches returned `evidenceCounts`; deterministic null-fact gap reason uses the metric (`<metric> is unavailable`) |
| L-1 | AI validator gaps | `missing_information` prose was not validated; synthetic gap citations were loosely accepted; unsigned `$N`/`N%` regex missed signed currency/percent and bare numeric statements; gap claims could cite non-gap facts | Validator checks `missing_information` prose and canonical synthetic gap citation (`window="as_of"`, `source="none"`, null numeric, non-empty tool, sole citation); gap claims may cite only gap-class facts; strips fact label/value/source/window/tool/metric tokens from prose and rejects remaining `$`, `%` or standalone numeric tokens, including signed values; malformed/combined gap citations and non-gap citations on gap claims are violations |
| L-2 | Canonical IPv6 SSRF validation | Prefix-based IPv6 checks missed compressed/zero-padded/other non-canonical forms and incomplete IPv4-mapped validation | Dependency-free canonical IPv6 byte parser supports `::` and dotted IPv4 tails; IPv4-mapped checks the embedded IPv4; blocks everything outside `2000::/3` plus `2001::/23`, `2001:db8::/32`, `2002::/16` (6to4) and `3fff::/20` (documentation). DNS pinning, no redirects, 8s timeout and 64 KiB cap remain |
| L-3 | Test determinism / non-UTC DB timezone | Raw SQL wrote `now()`/bound JS dates into timezone-naive columns, shifting `updatedAt` on non-UTC sessions; Deal Finder raw window SQL bound JS Dates as session-local wall time while stored values were UTC; fixed wall-clock keys/boundaries made tests flaky | Catalog upserts use `CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`; snapshot-trigger claim/steal/finalize use explicit UTC `to_timestamp(...) AT TIME ZONE 'UTC'`; Deal Finder raw market-overview bucket/mover queries bind explicit UTC wall-time literals (`utcWallTimestamp`, `::timestamp`) while ORM keeps JS Dates; catalog test covers a `Europe/Amsterdam` session timezone; deal-finder adds a `SET LOCAL TIME ZONE 'Europe/Amsterdam'` transaction regression and converts P1-1 coverage-bucket probes (including the exact 30d cutoff) to isolated repeatable-read transactions with a frozen clock; economy `compare=prev` test freezes `Date.now` across both reads so the now-derived coverage `from` cannot cross a second boundary; snapshot-trigger DB suite uses a fixed day/time/exact-key cleanup |
| L-4 | Incomplete portfolio holding history | Truncated newest-2000 journal history could yield `NaN`/silent `null` or an average over only positions with known acquisitions | When any open position's acquisition is missing from retained history, `averageHoldingDays` is `null` with an explicit disclosure and no partial-history average; per-position unknown holding days remain `null` |

## Additional documentation and migration gate

- Migration 47 docs now document orphan count/inspection queries and
  remediation guidance, lock/blocking behavior, cascade deletion of
  `TradingBacktestRun` and `AiAnalystQuery`, mandatory release-owner retention
  approval, application-only rollback leaving FKs in place, and a full
  production-copy rehearsal checklist.
- 2.18.5 reports carry post-release audit addenda clarifying that the earlier
  remediation/verification claims are superseded where inconsistent and were
  not retroactively marked fully correct.
- `CHANGELOG.md`, `docs/TRADING-INTELLIGENCE.md` and `docs/CONFIGURATION.md`
  reflect the 2.18.6 behavior.

## Verification and limitations

- Full verification commands, static-check results, four default-parallel full
  test-suite runs (twice against a UTC throwaway database and twice against a
  `Europe/Amsterdam` throwaway database), remaining risks and the final
  readiness decision are recorded in
  [2.18.6-FINAL-VERIFICATION.md](roadmap/2.18.6-FINAL-VERIFICATION.md).
- Root cause, implementation and regression-test detail per finding is in
  [2.18.6-REMEDIATION-REPORT.md](roadmap/2.18.6-REMEDIATION-REPORT.md).
- Verification is local/throwaway-database only and does **not** substitute for
  an independent review, authorized production-copy migration 47 rehearsal,
  release-owner retention approval, or production deployment approval.
