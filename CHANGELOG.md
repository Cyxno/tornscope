# Changelog

All notable releases. The structured in-app changelog lives in
`apps/web/src/lib/changelog.ts`; full release notes per version live in
`docs/RELEASE-NOTES-<version>.md` (release bundles under `docs/releases/`).

## 2.18.6 — Final Audit Remediation

Corrective patch on `fix/2.18.6-final-audit-remediation` responding to the
independent read-only audit of 2.18.5 (`4f474fd` / report `64707e4`), which
concluded NOT APPROVED. No new migration or schema change; additive migration
47 remains **awaiting production-copy rehearsal and release-owner approval**
(see `docs/DATABASE-MIGRATIONS.md` for orphan remediation, lock/blocking,
cascade-retention approval, rollback and rehearsal checklist).

- **Backtests (H-1):** sale-day evidence now excludes the entire decision UTC
  day, using exactly `decisionDay - 30` through `decisionDay - 1`; same-day
  daily aggregates and future rows cannot affect an intraday decision.
- **Signals (M-1):** circulation history is selected newest-first
  (`observedDay desc, itemId asc, id asc`, `LIMIT+1`), replayed
  chronologically, and exposes `truncation.circulation` metadata, disclosure
  text and a Signals-panel warning instead of silently dropping rows.
- **AI Analyst (M-2, L-1, L-2):** `evidenceCounts`/audited
  `evidenceClasses` are computed from final retained claims; validator covers
  `missing_information` prose/canonical gap citations, rejects gap claims
  citing non-gap facts and signed currency/percent/bare numeric statements;
  provider SSRF guard now parses IPv6 canonically to bytes, validates embedded
  IPv4-mapped addresses and blocks `2000::/3`-outside and reserved ranges
  (`2001::/23`, `2001:db8::/32`, `2002::/16`, `3fff::/20`).
- **Portfolio (L-4):** `averageHoldingDays` is `null` with explicit disclosure
  (never a partial average or `NaN`) when any open position's acquisition is
  missing from retained journal history.
- **Storage/tests (L-3):** catalog upserts and snapshot-trigger raw SQL write
  explicit UTC wall times, and Deal Finder raw market-overview window SQL binds
  explicit UTC wall-time literals (instead of session-local JS Date params);
  catalog tests cover a non-UTC DB session timezone; deal-finder adds a
  Europe/Amsterdam-session transaction regression and isolates its
  coverage-bucket probes (including the exact 30d boundary) in repeatable-read
  transactions with a frozen clock; economy `compare=prev` tests freeze the
  clock across baseline/current reads; snapshot-trigger DB tests use fixed
  days/times/keys for deterministic parallel runs.
- **Docs:** new release notes, remediation report and final verification
  report; expanded migration 47 guidance; 2.18.5 report/verification addenda;
  updated trading definitions and configuration docs.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.6.md) · [remediation report](docs/roadmap/2.18.6-REMEDIATION-REPORT.md) · [verification report](docs/roadmap/2.18.6-FINAL-VERIFICATION.md) · [definitions](docs/TRADING-INTELLIGENCE.md) · [migration delta](docs/DATABASE-MIGRATIONS.md).

## 2.18.5 — Critical Correctness & Security Remediation

Corrective patch for the independent 2.18.x release audit on
`feat/2.18.x-trading-intelligence` (`2ab99e0`). Fixes all eight mandatory
findings plus recommended hardening; additive migration 47
(`20261229120000_trading_intelligence_user_cascades`) adds real user FKs with
`ON DELETE CASCADE` to `TradingBacktestRun` and `AiAnalystQuery`.

- **Test isolation:** disjoint `992000..992999` catalog ID block and bounded
  cleanup for the portfolio integration suite.
- **Portfolio valuation:** one consistent valuation basis for allocation shares
  and HHI (`0 <= HHI <= 1`), incomplete valuation stays `null`; newest-2000
  transaction window with deterministic chronological replay and disclosure;
  unknown cash amounts never become `$0`; `totalReturn` excludes incomplete
  realized P&L; `totalEquity` includes known cash; no fabricated historical
  category labels.
- **Backtests & signals:** point-in-time sale-day evidence
  (`observedDay <= decisionDay`), `observedDay` window filtering, bounded sale
  observation reads, explicit 48h stale mark-to-market disclosure.
- **AI Analyst:** deterministic fact-grounded claim text/evidence class,
  strict validation of numeric/prose/citation/evidence-class consistency;
  DNS-pinned SSRF guard with strict IPv4/IPv6 public-unicast allowlist, no
  redirects, 8s timeout and 64 KiB cap.
- **Market:** relevance-ordered bounded reads with explicit truncation metadata
  and disclosures; single-snapshot `GET /api/trading/market/expansion` reduces
  DB reads from 12 to 3.
- **Docs:** `AI_ANALYST_*` in `.env.example` and `docs/CONFIGURATION.md`;
  corrected overstatements in the 2.18.2–2.18.4 release notes and completion
  report.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.5.md) · [remediation report](docs/roadmap/2.18.5-REMEDIATION-REPORT.md) · [definitions](docs/TRADING-INTELLIGENCE.md) · [migration delta](docs/DATABASE-MIGRATIONS.md).

## 2.18.4 — AI Trading Analyst

Adds an optional, disabled-by-default provider-independent AI Trading Analyst
with expand-only migration 46 (`20261228120000_ai_analyst_audit`). Deterministic
grounded synthesis works with no provider configured; when an
OpenAI-compatible provider is explicitly enabled (SSRF-guarded HTTPS, timeouts,
byte cap, zero new dependencies), every numeric claim is validated against
exact read-only tool facts and ungrounded claims are removed. Seven Zod
read-only tools bound to the session profile, evidence classes and citations,
hashed-only audit log, status/ask routes and an optional Analyst tab.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.4.md) · [definitions](docs/TRADING-INTELLIGENCE.md).

## 2.18.3 — Trading Signals & Backtesting

Adds deterministic evidence-graded trading signals and reproducible,
strict-no-look-ahead backtests with expand-only migration 45
(`20261227120000_trading_backtest_runs`). Signals distinguish confirmed
observations, statistical indicators and inferred opportunities with exact
numeric evidence and sources; simulations are `backtest` only — never paper,
actual or personal trades, never recommendations. New Signals and Backtesting
tabs, hashed run history, profile-isolated comparison and full disclosures.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.3.md) · [definitions](docs/TRADING-INTELLIGENCE.md).

## 2.18.2 — Portfolio Intelligence

Adds a read-only Portfolio Intelligence layer over the authoritative journal
and positions: performance with strict no-look-ahead as-of equity curves,
capital allocation (journal cash, HHI, category distribution, historical
checkpoints), investment analysis, informational risk flags, and an explicitly
inferred opportunity-cost comparison. No migration, no accounting change;
unknown basis stays unknown and valuations stay `estimated`.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.2.md) · [definitions](docs/TRADING-INTELLIGENCE.md).

## 2.18.1 — Market Intelligence Expansion

Adds opt-in, bounded collection of real daily sale observations from Torn's
public `/market/{id}/itemhistory` (Unstable) into a separate table with
explicit no-sale days (`salePrice = NULL`), expand-only migration 44, and
window-bounded (`7d`/`30d`/`90d`/`180d`) category heatmap, trends, liquidity
and anomalies APIs with supported/freshness/coverage disclosures. Real sale
days feed the 2.18.0 selling-activity factor; no automatic polling, no
invented volume or order book.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.1.md) · [definitions](docs/TRADING-INTELLIGENCE.md) · [migration delta](docs/DATABASE-MIGRATIONS.md).

## 2.18.0 — Trading Intelligence Foundation

Additive Trading Intelligence layer on the existing Deal Finder observation
scanner: real Torn-reported `circulation` captured from the daily catalog sync
(expand-only migration 43, zero extra Torn requests), deterministic BigInt
opportunity economics, an 8-factor explainable v2 score with explicit numeric
evidence, quality/freshness/outlier classification, a new Trading **Intelligence**
tab and dashboard API, and v2 Deal Finder filters/sorts. The v1 contract, hard
gates, alert evaluator and journal replay semantics are unchanged.

- Docs: [release notes](docs/RELEASE-NOTES-2.18.0.md) · [formulas & semantics](docs/TRADING-INTELLIGENCE.md) · [migration delta](docs/DATABASE-MIGRATIONS.md).

## 2.16.0 — Full Quality Remediation

Closes the 58-finding 2.15.2 quality audit (44 PASS, 14 PARTIAL with
documented non-critical limitations, 0 FAIL).

- **Fixed:** trading math can no longer present a negative cost basis as
  known; future-dated journal entries rejected; replay is exact BigInt
  with safe-range withdrawal to unknown.
- **Fixed:** Market Overview movers re-gated to priced/fresh/distinct-day
  evidence; truncation and score caps disclosed; stale-price valuation
  gated (where observations exist).
- **Improved:** every read path bounded with disclosure
  (`analysisTruncated`, window labels); Deal Finder scan cached 60s.
- **Fixed:** one shared queue factory (retries on manual jobs), dead-letter
  counting in system health, scheduler hard deadline with honest
  heartbeat, claim CAS, abort checkpoints for zombie handlers.
- **Technical:** migration 41 adds 17 CHECK constraints (expand-only,
  rehearsed on a production copy, rollback-safe without DB restore);
  snapshot retention (default 730d); batched ingest.
- **Fixed (security):** production dependency audit clean; companion
  tokens expire after 90 days by default; Actions SHA-pinned,
  least-privilege CI; Redis persists (AOF + volume); migrator non-root.
- **Improved:** web fetch timeouts + abort wiring, keyboard item picker,
  serialized toggles, a11y basics; Companion cross-tab pairing safety,
  body-swap lifecycle survival, cap disclosure. Live Tampermonkey
  validation remains a manual step.

Full notes: [docs/releases/2.16.0/RELEASE-NOTES.md](docs/releases/2.16.0/RELEASE-NOTES.md) ·
[docs/RELEASE-NOTES-2.16.0.md](docs/RELEASE-NOTES-2.16.0.md)

## 2.15.2 — Market Intelligence

See [docs/RELEASE-NOTES-2.15.2.md](docs/RELEASE-NOTES-2.15.2.md) and the
GitHub Release for v2.15.2.
