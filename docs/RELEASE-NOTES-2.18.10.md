# TornScope 2.18.10 — AI Numeric Validation Hardening

Corrective patch on `fix/2.18.10-ai-numeric-validation`, created from the
2.18.9 branch HEAD `ec6a5c5e01f5026dfb6b23455e8202a2db7bb0f0` (`ec6a5c5`),
responding to the remaining N2/F2 finding in the independent 2.18.9 audit
(`docs/roadmap/2.18.9-INDEPENDENT-AUDIT.md`, preserved unchanged).
**Not a feature release.** Product identity remains **Personal Torn Analytics
first**; Trading is an additional read-only pillar. No Companion, API, worker,
web, migration, schema, dependency or unrelated feature change is included.

**Status:** N2/F2 is fully remediated with regression tests; the 2.18.9
documentation test count is corrected; exact static checks, targeted tests,
four successful full-suite runs (twice UTC, twice `Europe/Amsterdam`) and
residual risks are recorded in
[2.18.10-FINAL-VERIFICATION.md](roadmap/2.18.10-FINAL-VERIFICATION.md).
**Status: READY FOR INDEPENDENT REVIEW.** This is **not production-ready**:
migration 47 remains **untouched** and **awaiting production-copy rehearsal
and release-owner approval**; all of its production gates remain open. No
push, merge, tag, release, deploy or production database change was performed.
The independent audit reports
`docs/roadmap/2.18.8-INDEPENDENT-AUDIT.md` and
`docs/roadmap/2.18.9-INDEPENDENT-AUDIT.md` were preserved unchanged.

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
- AI numeric prose validation now NFKC-normalizes claim prose and allowlisted
  tokens, strips cited tokens only at strict token boundaries, and rejects
  every remaining Unicode number/currency/percent marker, magnitude/unit word,
  symbol (`\p{S}`) or dash (`\p{Pd}`) — except an ASCII hyphen strictly inside
  a word (`non-cash`) and the em-dash (`—`) prose punctuation character.
  Exact cited facts, negative facts, percentages, decimals/thousands,
  known metric identifiers in canonical gap prose, and ordinary hyphenated
  or em-dash prose remain grounded.
- The same validator is used by direct `validateAnalystAnswer` and provider
  mode `synthesizeAnalystAnswer`; rejected provider claims are not retained
  and an all-rejected provider response falls back deterministically with
  `providerFallbackReason: "rejected_claims"`.
- No UI, API route, worker, scheduler or database behavior changed.

## Review finding remediated

| # | Area | What was wrong | What changed |
|---|---|---|---|
| N2 / F2 (remaining) | AI numeric validation | `STANDALONE_SIGN` was bounded by `(?<![\p{L}\p{N}_])` / `(?![\p{L}\p{N}_])`, so a sign attached to a word was invisible after a cited `$420` token was stripped (`profit-$420`, `x-$420`). Its character set covered only ASCII `+`/`-`, `−`, and fullwidth `＋`/`－`, missing superscript/small signs, typographic dashes, en dash and `±`. `NUMERIC_MARKER` only checked `[$%€£¥\p{Nd}]`; token stripping could also leave arbitrary Unicode math/operator symbols (`^`, `➖`, `<`, `=`, `×`, …) behind. All 11 audited variants plus broader operator forms validated as `grounded: true` and were retained in provider mode | `packages/analytics/src/ai-analyst.ts` now NFKC-normalizes prose and tokens; strips an allowlisted token only when not adjacent to letters, numbers, combining marks, underscores, symbols or dashes; and scans residual prose for magnitude/unit words, `[\p{N}\p{Sc}%‰‱]`, and any remaining `[\p{S}\p{Pd}]` after removing only word-internal ASCII hyphens and em dashes. `packages/analytics/tests/ai-analyst.test.ts` adds five regression tests covering all 11 audit bypasses, broader Unicode/operator/combination cases, positive controls, opposite-sign facts/percentages, and mixed provider claims |

## Verification and limitations

- Static checks (`pnpm lint`, `pnpm typecheck`, `pnpm check:web`,
  `pnpm build`) and `git diff --check` pass.
- Four successful default-parallel `pnpm test` runs pass on verified code
  HEAD `aafea8bcc79241724e77786156736afbdeb14216` (`aafea8b`) with
  252/252 files and 3,120/3,120 tests each (twice UTC, twice
  `Europe/Amsterdam`). No test was skipped, serialized or excluded, and no
  worker count was reduced.
- Targeted verification: unit-only 3 files / 42 tests (`ai-analyst` 21,
  `portfolio-intelligence` 18, `trading-signals-panel` 3); DB-backed
  5 files / 67 tests (`apps/api/tests/ai-analyst.test.ts`,
  `portfolio-intelligence.test.ts`, `trading-signals.test.ts`,
  `apps/worker/tests/snapshot-retention.test.ts`,
  `release-2.10.2-regressions.test.ts`).
- Only two code/test files changed in the code commit
  (`packages/analytics/src/ai-analyst.ts` and
  `packages/analytics/tests/ai-analyst.test.ts`). No migration, schema,
  dependency, runtime configuration, Companion, web, API, worker or
  database-migration file changed. Migration 47 is untouched and its
  production gates remain open.
- Earlier 2.18.9 fixes remain in place and pass in all four full-suite runs:
  closed-position historical replay pricing, shared-database test isolation,
  worker push-mock isolation and all prior remediation regressions.
- **Residual risk:** the AI validator remains a numeric-prose guard, not a
  general semantic verifier; provider prose is still untrusted and the HTTP
  API adapter reconstructs canonical claims from facts. The stricter
  rejection of residual symbols/dashes is intentional; spelled-out numeric
  claims are not semantically interpreted.

Exact commands, database names, timings, commits and residual risks are in
[2.18.10-FINAL-VERIFICATION.md](roadmap/2.18.10-FINAL-VERIFICATION.md).
Root cause, implementation and regression-test detail are in
[2.18.10-REMEDIATION-REPORT.md](roadmap/2.18.10-REMEDIATION-REPORT.md).
The independent finding is in
[2.18.9-INDEPENDENT-AUDIT.md](roadmap/2.18.9-INDEPENDENT-AUDIT.md).

Verification is local/throwaway-database only and does **not** substitute for
independent review, authorized production-copy migration 47 rehearsal,
orphan preflight, lock-duration measurement, release-owner cascade-retention
approval, rollback compatibility verification or production deployment
approval.
