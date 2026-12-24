# TornScope 2.18.8 — Final Audit Remediation

Corrective patch on `fix/2.18.8-final-audit-remediation`, created from the
2.18.7 branch `fix/2.18.7-final-review-remediation` at
`470bf210b648e2af8e66070c15addb87d0ea4156` (code base
`61e9002b255fad3c74ccfb675b86b7d9296aaa5d`), responding to the four findings
of the independent 2.18.7 final audit. **Not a feature release.** Product
identity remains **Personal Torn Analytics first**; Trading is an additional
read-only pillar. No Companion code, migration or unrelated feature was
changed.

**Status:** all four findings are remediated with regression tests; exact
static checks, targeted tests, four successful full-suite runs (twice UTC,
twice `Europe/Amsterdam`) and residual risks are recorded in
[2.18.8-FINAL-VERIFICATION.md](roadmap/2.18.8-FINAL-VERIFICATION.md).
**Status: READY FOR INDEPENDENT REVIEW.** This is **not production-ready**:
migration 47 remains **awaiting production-copy rehearsal and release-owner
approval**. No push, tag, merge, release, deploy or production database change
was performed.

## Upgrading

- **No new migration, no schema change and migration 47 untouched** in this
  patch. Migration 47
  (`20261229120000_trading_intelligence_user_cascades`, introduced in 2.18.5)
  remains additive and gated exactly as documented in
  [DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md#2185-critical-correctness--security-remediation-migration-delta).
  It adds `TradingBacktestRun_userId_fkey` and `AiAnalystQuery_userId_fkey`
  (`ON DELETE CASCADE ON UPDATE CASCADE`).
- **Release gates that remain open (unchanged by 2.18.8):**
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
- Portfolio Intelligence truncation metadata now also exposes
  `truncation.priceSnapshots.maxPerItemLimit` (the highest water-filled cap,
  at most `perItemLimit + 1`). Existing consumers remain compatible; the
  bundled Portfolio Intelligence panel renders base and maximum when snapshot
  history is truncated.

## Review findings remediated

| # | Area | What was wrong | What changed |
|---|---|---|---|
| N1 | Portfolio Intelligence snapshot budget | Budget, snapshot, sale and catalog queries were built from every position row, including closed `quantity = 0` ghost positions and shorts. Ghost rows diluted `perItemLimit`, caused unnecessary truncation/disclosures for open positions and could make snapshots of closed items consume budget | All snapshot/sale/catalog reads and the snapshot budget now use `openItemIds` (unique positions with `quantity > 0`). The full position list still feeds realized P&L and historical analytics. `listPortfolio.truncated` is now disclosed in Portfolio Intelligence disclosures |
| N2 | AI numeric validation | The 2.18.7 regex exempted digit runs preceded by a letter/underscore, so `profit99999`, `USD99999`, `_99999`, `$420e9` and scale/unit forms such as `$420 million` could pass as grounded | After stripping exact cited fact tokens (whole-token boundaries only) and explicitly allowlisting known metric identifiers for synthetic gap prose, any remaining Unicode decimal digit, currency/percent marker or magnitude/unit word is rejected. Both `validateAnalystAnswer` and provider-mode `synthesizeAnalystAnswer` reject the bypasses |
| N3 | AI provider fallback metadata | When `AI_ANALYST_ENABLED=true` but configuration was missing/invalid, the answer stayed deterministic without `providerFallback` metadata and the audit row was recorded as `status: "ok"` | Missing/invalid enabled-provider configuration is now a `provider_error` fallback: deterministic grounded answer, `providerFallback: true`, `providerFallbackReason: "provider_error"`, config-invalid disclosure and persisted `provider_error` audit status. Empty/rejected/exception provider paths remain fallback paths |
| N4 | Snapshot budget redistribution | Equal floor division (`floor(40000 / itemCount)`) wasted unused capacity of items with little history while truncating items with more history | Per-item available observation counts are collected for open items, then a deterministic max-min water-fill allocation preserves all rows of light-history items, fills constrained items to the highest common level and gives any remainder (+1 row, at most) deterministically to the lowest item IDs. Selection remains newest-first per item with `cap + 1` truncation probes and the 40,000-row total cap |

## Verification and limitations

- Full verification commands, static-check results, exact commit identifiers,
  targeted tests, four successful full-suite runs (twice UTC, twice
  `Europe/Amsterdam`), the recorded transient DNS-dependent notification-test
  retry and residual risks are in
  [2.18.8-FINAL-VERIFICATION.md](roadmap/2.18.8-FINAL-VERIFICATION.md).
- Root cause, implementation, regression-test detail and remaining limitations
  per finding are in
  [2.18.8-REMEDIATION-REPORT.md](roadmap/2.18.8-REMEDIATION-REPORT.md).
- Verification is local/throwaway-database only and does **not** substitute for
  an independent review, authorized production-copy migration 47 rehearsal,
  lock-duration measurement, release-owner cascade-retention approval, rollback
  compatibility verification, or production deployment approval.
- Existing bounded-read limits remain in force and are disclosed where
  truncation affects reported metrics (positions 2,000, journal 2,000 entries,
  price snapshots 40,000 rows, circulation 10,000 rows, signals 100 returned).
