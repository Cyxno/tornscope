# TornScope 2.18.3 — Trading Signals & Backtesting

2.18.3 adds deterministic, evidence-graded trading signals and reproducible,
strict-no-look-ahead backtests. Everything is **descriptive/simulated only**:
no recommendations, no order book or executable listings, no paper/actual
trades, and no personal journal entries used as simulated executions.

**Upgrading:** one expand-only migration (`20261227120000_trading_backtest_runs`,
45th). It creates `TradingBacktestRun` and two non-unique indexes; no existing
table, column, constraint or row is touched. Migrate before starting the new
API. Rollback is application-only (ADR-0001) — leave the table in place.

> **Corrected in 2.18.5:** "strict no look-ahead" was overstated — the
> `mean_reversion_sale_confirmed` gate used a static run-time count of sale
> days, so sale observations dated *after* a historical decision could
> influence it; historical signals/windows also filtered by collection
> `observedAt` rather than `observedDay`. 2.18.5 evaluates sale evidence
> point-in-time (`observedDay <= decisionDay`) and discloses the bounded 48h
> stale-price mark-to-market fill. `TradingBacktestRun` also gained a real
> user FK with `ON DELETE CASCADE` (migration 47). See
> [RELEASE-NOTES-2.18.5.md](RELEASE-NOTES-2.18.5.md).
>
> **Further corrected in 2.18.6:** a same-day daily sale aggregate could still
> include sales after an intraday decision; sale evidence now uses only
> strictly prior UTC days (`decisionDay - 30`..`decisionDay - 1`). Trading-signal
> circulation evidence is newest-first capped with explicit truncation metadata
> and disclosure. See [RELEASE-NOTES-2.18.6.md](RELEASE-NOTES-2.18.6.md) and
> [2.18.6-FINAL-VERIFICATION.md](roadmap/2.18.6-FINAL-VERIFICATION.md).

## What changed

### Pure analytics

- `packages/analytics/src/trading-signals.ts` — `buildTradingSignals` over
  observed catalog price snapshots, explicit no-sale/circulation observations
  from `/market/{id}/itemhistory`, and 2.18.0 estimated economics. Seven
  rules (`sharp_price_drop`, `sharp_price_rise`, `no_sale_streak`,
  `circulation_change`, `volatility_expansion`,
  `price_outlier_vs_30d_median`, `potential_roi_opportunity`) each carry exact
  numeric evidence, sources and one of three explicit evidence classes:
  `confirmed_observation`, `statistical_indicator`, `inferred_opportunity`.
  Requires ≥7 distinct days in 30d and a fresh (≤48h) observation; missing
  evidence produces no signal, never a guessed one. Capped at 100 signals.
- `packages/analytics/src/backtest.ts` — `runBacktest` with three strategies
  (`dip_reversion`, `momentum_breakout`,
  `mean_reversion_sale_confirmed`). Every decision at timestamp `t` sees only
  observations with `obs.t <= t`; symmetric flat fee assumption in bps
  (Torn publishes no fee schedule), integer fee flooring, bounded position
  sizing, explicit max-holding and as-of mark-to-market closing, drawdown,
  win rate, completeness %, trade log and an equal-weight buy-and-hold
  benchmark on the same candidate set. Results are `evidenceClass: "backtest"`
  with full limitation disclosures.

### API & persistence

- `GET /api/trading/signals` — evidence-graded signals and disclosures.
- `POST /api/trading/backtests` — Zod-validated simulation (rate-limited to
  20 runs / 10 min / user), persisted as canonical SHA-256 `inputHash` and
  `resultHash` plus summary metrics and limit disclosures. Future `asOfSec`
  is refused; the observation budget is bounded (1000 points).
- `GET /api/trading/backtests` and `GET /api/trading/backtests/compare?ids=…`
  — profile-scoped run history and 2–5 run comparison (foreign IDs → 404).
- `TradingBacktestRun` stores **no** personal trades, orders, executions,
  credentials or prompts.

### UI

- New **Signals** and **Backtesting** tabs in the Trading hub, with evidence
  filters, run configuration, KPIs, equity curve, trade log, limitations and
  side-by-side run comparison.

### Testing

- `packages/analytics/tests/trading-signals.test.ts` (5) and
  `packages/analytics/tests/backtest.test.ts` (6): determinism, evidence
  classification, source attribution, strict future-data rejection, fee
  arithmetic, real sale-day gate, holding limits, and strategy exits.
- `apps/api/tests/trading-signals.test.ts` (4): evidence grading with real
  no-sale observations, reproducible hashes, run/profile isolation, future
  `asOfSec` and HTTP validation.
- `packages/database/tests/migration-safety.test.ts`: static expand-only pin
  for migration 45.

## Known limitations

- Historical price history is forward-only from the first engine snapshot;
  sparse coverage lowers `completenessPct` and can legitimately yield zero
  trades.
- Simulated fills use observed catalog `market_price` points, never bid/ask,
  order-book depth or actual sales volume; real fills may differ or not occur.
- Signals and backtests are informational descriptions, not trading advice.
