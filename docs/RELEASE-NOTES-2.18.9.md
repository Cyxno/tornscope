# TornScope 2.18.9 — Correctness and Test Isolation Remediation

Corrective patch on `fix/2.18.9-correctness-test-isolation`, created from the
2.18.8 branch HEAD `6438427373b7e0a26f3335d4fb7021e3488bb711` (`6438427`),
responding to the independent 2.18.8 audit findings N1 (closed-position
historical replay pricing), N2 (signed numeric prose bypass) and F3
(default-parallel shared-database test isolation). **Not a feature release.**
Product identity remains **Personal Torn Analytics first**; Trading is an
additional read-only pillar. No Companion code, migration or unrelated feature
was changed.

**Status:** all three findings are remediated with regression tests; exact
static checks, targeted tests, four successful full-suite runs (twice UTC,
twice `Europe/Amsterdam`) and residual risks are recorded in
[2.18.9-FINAL-VERIFICATION.md](roadmap/2.18.9-FINAL-VERIFICATION.md).
**Status: READY FOR INDEPENDENT REVIEW.** This is **not production-ready**:
migration 47 remains **awaiting production-copy rehearsal and release-owner
approval**, and its production gates are unchanged. No push, tag, merge,
release, deploy or production database change was performed. The independent
audit report `docs/roadmap/2.18.8-INDEPENDENT-AUDIT.md` was preserved unchanged.

## Upgrading

- **No new migration, no schema change and migration 47 untouched** in this
  patch. Migration 47
  (`20261229120000_trading_intelligence_user_cascades`, introduced in 2.18.5)
  remains additive and gated exactly as documented in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#production-copy-rehearsal-checklist-mandatory-not-yet-performed).
  Its open gates remain production-copy rehearsal, zero-orphan preflight,
  lock-duration measurement, release-owner cascade-retention approval and
  rollback compatibility verification.
- No new runtime dependencies and no new required environment variables.
  Existing `AI_ANALYST_*` behavior remains documented in
  [.env.example](../.env.example) and
  [CONFIGURATION.md](CONFIGURATION.md#ai-trading-analyst-optional-2184--2185).
- `cleanupSnapshotRetention` now accepts optional `snapshotItemIds` and
  `claimKeys` scopes for targeted cleanup used by tests. Omitting them keeps
  the production global retention sweep unchanged; an empty array is a
  deliberate snapshot no-op.
- Portfolio Intelligence again prices positions that are closed today when
  they were held at a historical replay checkpoint. Current open positions,
  closed-but-historically-held positions, closed ghost rows and shorts are
  distinguished so only relevant item IDs consume snapshot/sale/catalog budget
  and reads. Truncation metadata and disclosures are unchanged.
- AI numeric prose validation now also rejects standalone signs left after
  stripping a cited value (for example `-$420` or `+$420`). Exact cited fact
  values remain grounded.

## Review findings remediated

| # | Area | What was wrong | What changed |
|---|---|---|---|
| N1 / F1 | Portfolio historical replay pricing | Deriving snapshot/sale/catalog IDs only from positions with current `quantity > 0` dropped price history for positions closed today but held at historical checkpoints. Pre-sale coverage, market value and total equity were understated; a fully sold portfolio loaded no snapshot history at all | `getPortfolioIntelligence` now derives `relevantItemIds` as the sorted union of current open item IDs and item IDs whose transaction replay is positive at any `portfolioCheckpoints(window, nowSec)` checkpoint. Snapshot counting/water-filling/selection, sale observations and catalog lookups use only relevant IDs; ghost rows and shorts without historical long holdings never consume budget. The full position list still feeds realized P&L |
| N2 / F2 | AI numeric validation | `stripAllowedTokens` removed the cited `$420` token from `-$420` or `+$420`, leaving only a standalone sign that the post-strip checks ignored, so provider prose could assert the opposite sign while citing a positive fact | After exact cited tokens are stripped, standalone ASCII/Unicode signs (`+`, `-`, `−`, fullwidth `＋`/`－`) bounded by non-letter/non-digit/non-underscore characters are rejected. Hyphens inside words and em/en dashes are untouched. Applies in both `validateAnalystAnswer` and provider-mode `synthesizeAnalystAnswer`; exact cited values and synthetic gap/metric-identifier prose remain valid |
| F3 (A) | Trading-signals truncation test isolation | `apps/api/tests/trading-signals.test.ts` asserted the entire `res.truncation` object in a shared database; parallel fixtures could legitimately add `truncation.signals`, failing the exact-object expectation without any product defect | Extracted and exported `loadCirculationEvidence(nowMs)` from `apps/api/src/services/tradingSignals.ts`. The regression test now asserts the circulation evidence layer's exact truncation metadata and high-ID newest-row replay directly, then checks the service's `truncation.circulation` and disclosures without depending on unrelated `truncation.signals` |
| F3 (B) | Snapshot-retention vs N4 portfolio test collision | `cleanupSnapshotRetention` swept every old snapshot row globally, so the retention suite's expected deletion count collided with the N4 water-fill suite's 180-day fixture rows (and could delete that suite's history mid-run) | Added optional `snapshotItemIds` and `claimKeys` scopes to `cleanupSnapshotRetention`; production defaults remain global. The retention test scopes deletion to its own items/claims and seeds an unrelated stale item to prove it survives. The N4 test keeps dedicated `996xxx` IDs and no serialization/worker reduction was introduced |
| F3 (additional) | Worker notification push mock isolation | The worker `release-2.10.2-regressions` suite inspected every `webpushMock.state.calls` payload; `evaluateNotifications` sweeps all active devices in the shared database, so parallel suites' subscription payloads could fail the historical-event assertions | The suite filters mock calls to its own registration endpoint (`/reg-${userId}`) when asserting no historical rental/message payload was pushed. Product notification behavior and assertions for the user's own device are unchanged |

## Verification and limitations

- Static checks (`pnpm lint`, `pnpm typecheck`, `pnpm check:web`,
  `pnpm build`) pass; four successful default-parallel `pnpm test` runs pass
  on verified code HEAD `9d483673596892772793c9483213d84c2a8144e8` (`9d48367`)
  with 252/252 files and 3,115/3,115 tests each (twice UTC, twice
  `Europe/Amsterdam`).
- Regression coverage adds two API portfolio tests and one analytics AI test,
  and updates the trading-signals, snapshot-retention and worker
  notification-regression tests. No earlier product fix was reverted:
  ghost-budget exclusion, N3 provider fallback/audit, N4 water-filling,
  `listPortfolio.truncated`, backtest cache isolation, holding-period
  indeterminacy, same-day lookahead, signal metadata/UI, benchmark sorting and
  SSRF/IPv6 protections remain covered by the full suite.
- Exact commands, commit identifiers, targeted runs, full-suite timings and
  residual limitations are in
  [2.18.9-FINAL-VERIFICATION.md](roadmap/2.18.9-FINAL-VERIFICATION.md).
- Root cause, implementation and regression-test detail per finding are in
  [2.18.9-REMEDIATION-REPORT.md](roadmap/2.18.9-REMEDIATION-REPORT.md).
- Verification is local/throwaway-database only and does **not** substitute
  for independent review, authorized production-copy migration 47 rehearsal,
  orphan preflight, lock-duration measurement, release-owner cascade-retention
  approval, rollback compatibility verification or production deployment
  approval.
