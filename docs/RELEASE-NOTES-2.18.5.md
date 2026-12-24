# TornScope 2.18.5 — Critical Correctness & Security Remediation

Corrective patch release on `fix/2.18.5-correctness-security`, based on the
independent read-only audit of `feat/2.18.x-trading-intelligence` at `2ab99e0`.
**Not a feature release.** Product identity remains **Personal Torn Analytics
first**; Trading is an additional read-only pillar. No Companion code or
historical Personal Torn Analytics functionality was changed.

**Status:** READY FOR INDEPENDENT REVIEW — **not** production-ready until an
authorized reviewer signs off and rehearses migration 47 against a production
copy. No push, tag, merge, release or deploy was performed.

> **2.18.6 post-release audit addendum:** an independent read-only audit of this
> 2.18.5 branch (code HEAD `4f474fd`, report commit `64707e4`) concluded
> **NOT APPROVED** and found further issues H-1, M-1, M-2 and L-1 through L-4.
> The 2.18.5 statements below are historical and superseded where inconsistent;
> for current behavior see
> [RELEASE-NOTES-2.18.6.md](RELEASE-NOTES-2.18.6.md) and
> [2.18.6-FINAL-VERIFICATION.md](roadmap/2.18.6-FINAL-VERIFICATION.md).
> Migration 47 remains awaiting production-copy rehearsal and release-owner
> approval. In particular: backtests now exclude the entire decision UTC day
> (strictly prior `decisionDay - 30`..`decisionDay - 1`); trading-signal
> circulation reads are newest-first capped with truncation metadata/disclosure;
> AI prose validation covers `missing_information` and signed/bare numeric
> statements, IPv6 checks parse canonical bytes, and portfolio
> `averageHoldingDays` is `null` with disclosure when acquisition history is
> incomplete.

## Upgrading

- One additive migration: `20261229120000_trading_intelligence_user_cascades`
  (47th). Adds two `userId -> User.id` FK constraints with
  `ON DELETE CASCADE ON UPDATE CASCADE` to `TradingBacktestRun` and
  `AiAnalystQuery`. No table, column, index, existing constraint or row is
  dropped or rewritten; rollback is application-only (ADR-0001).
- **Pre-deploy rehearsal is mandatory:** verify zero orphan rows in the two
  audit tables on a production copy (exact query in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#2185-critical-correctness--security-remediation-migration-delta)).
  If orphans exist, the FK addition fails fast rather than deleting history.
- No new runtime dependencies, no new required environment variables. Optional
  `AI_ANALYST_*` variables are now documented in [.env.example](../.env.example)
  and [CONFIGURATION.md](CONFIGURATION.md#ai-trading-analyst-optional-2184--2185).

## Mandatory fixes (audit findings 1–8)

| # | Area | What was wrong | What changed |
|---|---|---|---|
| 1 | Test isolation | `portfolio-intelligence.test.ts` used catalog IDs `990xxx`, colliding with `trading-service.test.ts` (`990001`/`990002`), and deleted catalog rows far outside its own range; default parallel `pnpm test` failed twice | Reserved disjoint `992000..992999` block, bounded cleanup helper scoped to `[BASE, BASE+1000)`, plus a sentinel/disjointness regression test |
| 2 | Portfolio HHI / allocation | `denom = marketValue > 0 ? marketValue : investedCost` mixed priced market values with historical cost bases of unpriced holdings, producing `hhi = 2`, shares of 100% each, and false concentration flags | One consistent valuation basis (uniform fresh market value, or uniform known cost basis when nothing is priced); `0 <= HHI <= 1`; `valuationBasis`/`valuationComplete` exposed; mixed/unknown/zero valuations yield `null` shares and HHI; category shares use the same basis |
| 3 | Transaction truncation | `orderBy: [{ occurredAt: "asc" }, ...], take: 2000` kept the **oldest** 2000 rows, while the disclosure claimed the newest | Select newest `TX_CAP + 1` rows by `occurredAt/createdAt/id desc`, slice to `TX_CAP` and reverse into deterministic chronological replay order; disclosure states exact earliest retained timestamp and incomplete historical coverage |
| 4 | Unknown cash amount | `deposit`/`withdrawal` with `amount == null` used `(tx.amount ?? 0)`, silently reporting `$0` cash and `cashComplete: true` | Null amount sets `complete = false`, `cash = null`; propagates to `cashBalance`, `totalCapital`, `equityCurve.totalEquity` and a dedicated disclosure |
| 5 | Backtest sale-day look-ahead | `saleDaysByItem` was a static run-time count filtered only from window start, so sale observations dated *after* a historical decision affected its entry gate | `observedSaleDaysAsOf(observations, decisionT)` counts priced sale days with `observedDay <= decisionDay` in the trailing 30 UTC days; bounded `observedDay <= asOfSec` read (≤20,000 rows); missing evidence stays `null`, distinct from explicit no-sale days (`salePrice = null`); 48h stale-price mark-to-market fill disclosed |
| 6 | Historical observation-day handling | Signals no-sale streaks and circulation changes filtered by `observedAt` (collection timestamp), so one 180-day collection stamped `now` inflated 7d/30d windows | Filter by `observedDay` (UTC calendar days inclusive), deduplicate per observed day, keep `MARKET_SALE_SOURCE` separation; 180-observation single-collection regression test |
| 7 | AI claim grounding | `draftToClaim` trusted provider `text` and `evidenceClass`; `validateAnalystAnswer` checked only numeric values and citation existence, allowing `"You made $99999"` with a real citation and allowing `estimate` relabelled `verified_data` | Claim text and `evidenceClass` synthesized deterministically via `claimFromFact` from the cited fact only; conflicting numeric values and evidence-class promotion rejected; validator checks exact `source`, evidence-class match, conflicting citations and unsupported currency/percent statements in prose |
| 8 | AI provider SSRF | `dns.lookup` at config time vs separate `fetch` DNS resolution (rebinding TOCTOU), `redirect: "follow"`, IPv6 allowlist missed `::ffff:169.254.169.254` / `::ffff:10.0.0.1` / tunnels | Strict IPv4/IPv6 public-unicast allowlist (incl. IPv4-mapped IPv6, 6to4/Teredo/documentation exclusion), DNS pinning via `node:http(s)` transport `lookup` hook preserving TLS SNI/Host, redirects refused, 8s timeout, 64 KiB cap |

## Additional hardening in 2.18.5

- **Database ownership:** user FK + `ON DELETE CASCADE` on `TradingBacktestRun`
  and `AiAnalystQuery` (migration 47) plus live cascade-delete proof.
- **Accounting consistency:** `totalReturn` never combines incomplete realized
  P&L; `roiPct` documented as `totalReturn / current open investedCost` (not a
  period return); `equityCurve.totalEquity` = estimated holdings market value +
  known journal cash; `allocationChanges` no longer backfills today's category
  labels onto past checkpoints.
- **Market truncation:** catalog (2000), sale observations (20,000) and
  snapshots (40,000) now use relevance-ordered selection (circulation/price desc
  for catalog; newest day first for series), `LIMIT + 1` truncation detection,
  explicit `truncation` metadata and exact disclosure strings in all four
  analytics responses and the Market panel.
- **Market query reduction:** new
  `GET /api/trading/market/expansion?window=...&items=50` computes all four
  views from one DB snapshot (3 reads vs 12); the Market tab uses it while
  individual endpoints remain unchanged.
- **Configuration docs:** all four `AI_ANALYST_*` variables documented in
  `.env.example` and `docs/CONFIGURATION.md`, including SSRF, DNS pinning,
  redirect refusal, timeouts and failure behavior.
- **Corrected overstatements:** 2.18.2/2.18.3/2.18.4 release notes and
  `docs/roadmap/2.18.x-COMPLETION-REPORT.md` now explicitly flag the earlier
  no-look-ahead, AI grounding, SSRF and test-pass claims that 2.18.5 fixes.
- **Parallel-safe verification tests:** global market truncation/parity tests
  read from one repeatable-read transaction with fixed time (net-zero fixture
  rows, invisible to other suites), and the portfolio replay determinism test
  freezes `Date.now` for both calls (`1cfc680`, `7fa5355`), and the 180d
  coverage assertion excludes foreign observations inside a rollback-only
  transaction (`0930077`). Production market getters keep their defaults;
  optional read deps are used only by tests.

## Full details

See [2.18.5-REMEDIATION-REPORT.md](roadmap/2.18.5-REMEDIATION-REPORT.md) for
root cause, implementation, regression tests and limitations per finding, and
[2.18.5-FINAL-VERIFICATION.md](roadmap/2.18.5-FINAL-VERIFICATION.md) for exact
verification commands, exit codes and results.
