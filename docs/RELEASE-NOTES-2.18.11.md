# TornScope 2.18.11 — AI Validation Final Remediation

Corrective patch on `fix/2.18.11-ai-validation-final-remediation`, created from
the 2.18.10 branch HEAD `e62003d011523ed07d98200f561906a156c02cef` (`e62003d`),
responding to all findings in the independent 2.18.10 audit
(`docs/roadmap/2.18.10-INDEPENDENT-AUDIT.md`, preserved unchanged) plus
additional adversarial findings and independent review-round hardening.
**Not a feature release.** Product identity remains **Personal Torn Analytics
first**; Trading is an additional read-only pillar. No Companion, API route,
web, migration, schema, dependency or unrelated feature change is included;
PR #36 validation added only narrow repository/test hardening documented below.

**Post-merge status: CODE INTEGRATED — RELEASE NOT DEPLOYED.** PR #36 was
approved for merge and merged into `main` on 2026-12-24T20:31:53Z as GitHub
merge commit `9bc1d9775c5ae4e1c13f8a1f292814573eb74e4f` (parents `7ee4ae7` +
`13f3176`; tree `4a9cb1c556a3818aa75cc999dbb3cc9591a05ded`, identical to the
approved branch HEAD `13f3176b2ff37201a2bffc5e46597d683605972b`). The approved
code HEAD `cb056eb70be3561c42c9e02b0c086ee4d53e2739` is integrated unchanged
and independent review on `cb056eb` is **APPROVED**. This is **not production
readiness or production deployment approval**: migration 47 remains
**untouched, unexecuted and not released**, awaiting production-copy rehearsal
and release-owner approval; all of its production gates remain open. No tag,
GitHub Release, deployment, production database change or migration execution
was performed. The independent audit reports
`docs/roadmap/2.18.8-INDEPENDENT-AUDIT.md`,
`docs/roadmap/2.18.9-INDEPENDENT-AUDIT.md` and
`docs/roadmap/2.18.10-INDEPENDENT-AUDIT.md` were preserved byte-for-byte
unchanged (untracked working-tree files, not staged or committed). The full PR
validation, remediation rounds, merge and post-merge integration evidence are
in [2.18.11-PR-FINAL-REVIEW.md](roadmap/2.18.11-PR-FINAL-REVIEW.md) and
[2.18.11-MERGE-AND-INTEGRATION-REPORT.md](roadmap/2.18.11-MERGE-AND-INTEGRATION-REPORT.md).

**Release-engineering status (2.18.11 candidate): READY FOR REVIEW — NOT
PUBLISHED.** The root manifest and all seven app-package versions, README /
docs version claims and `.env.example` now name 2.18.11 on the preparation
branch (`node scripts/version-check.mjs` passes); the independently versioned
Companion remains 2.17.0. Production stays at 2.17.0 / database baseline 42
migrations (`20261215130000_syncrun_partial_status`). 2.18.11 adds no
migration of its own, and migrations 43–47 remain unapplied in production.
No `v2.18.11` tag, GHCR image, GitHub Release, deployment or production
change exists yet; publication requires the open gates above and below.

## Upgrading

- **No new migration in this patch; upgrading from production 2.17.0 (DB42)
  carries pending migrations 43–47.** Migration 47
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
- AI residual-prose validation is now an explicit allowlist contract checked on
  **both** raw and NFKC-normalized text with grapheme provenance back to the
  original source. Every `\p{C}` character (except tab/newline/CR) is rejected
  everywhere, including inside a would-be token. Exact cited tokens may be
  consumed in NFKC-compatible forms only at safe token boundaries. Residual
  prose is limited to Latin-script non-modifier letters, explicit harmless
  punctuation/whitespace, and contextual dashes; residual numbers, marks,
  symbols, controls, private-use/unassigned/invisible characters and expanded
  magnitude/unit words are rejected. Attached or spaced em/en-dashes as prose
  punctuation and word-internal dashes are accepted; sign-like, leading,
  trailing and token-to-token dash placements remain rejected. Parentheses
  wrapping a single exact token (`($420)`) are rejected as ambiguous
  accounting-negative notation; ordinary prose parentheses remain accepted.
- Ambiguous unit handling is now scoped so normal finance/trading prose stays
  valid (`gross margin`, `risk score`, `dozens of trades`, `dozens more`,
  `scores rose`, `gross/net margin`, `gross, trade volume, and fees`,
  `percentile/rank improved`, `basis (points) may vary`, snake_case identifiers
  such as `k_means`), while direct unit contexts, hedged unit forms, plural
  unit-noun contexts, slash/comma unit pairs and suffix splits remain rejected.
  This ruleset is finite-list and clause-boundary based; nonstandard pair edges,
  unlisted large-number synonyms and non-clause-final hedges remain documented
  residuals outside the contract.
- Provider-mode synthesis accounts for adapter-level rejected drafts:
  `AnalystAnswer.providerRejectedClaims` is additive, partial rejection keeps
  provider mode (`providerFallback: false`, `providerFallbackReason: null`) but
  adds one `missing_information` gap claim, a partial-rejection disclosure and a
  non-`ok` audit status; all-rejected/empty/error responses still fall back
  deterministically with `provider_error` audit status. The rejection gap and
  disclosure are reserved within the 12-claim cap.
- No UI, API route, Companion, migration or schema behavior changed. PR #36
  validation additionally tightened two cumulative correctness bounds
  (`completenessPct` capped by the inclusive UTC-day window; portfolio
  `saleDays30d` excludes future-dated observations) and made
  `ensureSyncStates` concurrency-safe with an atomic `createMany`
  skip-duplicates insert. It also repaired shared-DB test isolation in the
  deal-finder suite without weakening assertions.

## Findings remediated

| # | Area | What was wrong | What changed |
|---|---|---|---|
| L1 (2.18.10 audit) | Remaining Unicode bypasses | Validation classified only `\p{S}` / `\p{Pd}` after NFKC, so 17 audited Po/Sk/Sc/Cf/Nl/No/Mn variants (and broader categories found during 2.18.11 research) validated as grounded and were retained in provider mode | `packages/analytics/src/ai-analyst.ts` validates raw and NFKC residual prose against an explicit contract with grapheme provenance, rejects all `\p{C}`, restricts residual letters to Latin-script non-modifier forms, and expands magnitude/unit blocking. All 17 audited variants and the category matrix are rejected directly and in provider synthesis |
| L2 (2.18.10 audit) | Attached em-dash / NB hyphen false positive | `TOKEN_BOUNDARY_BLOCK` included `\p{Pd}`, so a cited token touching an em-dash was not stripped and valid prose such as `$420—non-cash` / `non‑cash` was rejected | Em/en-dash and word-internal dash positions are validated contextually; canonical claims with attached em-dashes, spaced en-dashes and word-internal hyphens/dashes are accepted while leading/trailing/sign-like/token-to-token dashes remain rejected |
| L3 (2.18.10 audit) | API adapter hid partial provider rejection | The API filtered invalid drafts before synthesis, so mixed provider output had no gap claim/disclosure and audit stayed `ok` | The API always calls provider-mode synthesis with surviving claims plus the original draft count (`providerAttemptedClaims`); synthesis returns `providerRejectedClaims`, adds one `missing_information` gap claim and partial disclosure, and the API audits `provider_error` whenever fallback or rejections occurred. All-invalid/empty/error/valid flows are tested end-to-end |
| N1 (2.18.11 adversarial research) | Hidden-word unit bypasses | Invisible/format/combining/filler characters, word-internal dashes and underscores could break magnitude/unit words (`mil\u200Blion`, `mil-lion`, `per-cent`, `mil_lion`, `per_cent`, `basis_points`, `US_D`) | `\p{C}` is rejected globally, residual letters exclude fillers/modifier letters, word-internal dashes and underscores are handled without underscore-to-space expansion, and unit/compound lists are expanded with prose controls |
| N2 (2.18.11 adversarial research) | Accounting-parenthesis sign ambiguity | `($420)` at a positive fact visually denotes a negative amount but validated as grounded | Parentheses wrapping a single exact token are rejected, including negative facts/nested variants; canonical metadata and prose parentheses remain accepted |
| N3 (2.18.11 adversarial research) | Cap could hide rejection signal | A full 12-claim list plus a rejected provider draft could fill `MAX_CLAIMS` and drop the mandatory gap/disclosure | Synthesis reserves one slot for the rejection gap whenever `providerRejectedClaims > 0`, including full valid provider output plus a rejected draft; tests cover 12-fact all-invalid fallback and 12-valid + 1-rejected output |
| F1–F3, R1–R7 (independent review rounds) | Punctuated/underscored compound units, missing scale/currency words, token-to-token em-dash, and ordinary-prose vs unit-context edge cases | Review found and re-found concrete regressions across several cuts (e.g. `$420 (grand)`, `$420—$420`, `mln`/`CAD`/`basis pts`, split compounds, ordinary `gross margin`/`risk score`/`dozens more`/`gross/net`, plural unit contexts, slash/comma unit pairs, comma-list finance phrases) | Each round was fixed in a subsequent additive code commit with tests: `1ad63c0`, `a1b7774`, `1317041`, `2ff18e0`, `15b091d`, `0574775`, `f19f116`. Final independent verdict on `f19f116`: **APPROVED** |

## Verification and limitations

- Static checks on `f19f116`: `pnpm lint`, `pnpm typecheck`,
  `pnpm --filter @tornscope/web exec svelte-kit sync`, `pnpm check:web`
  (0 errors/0 warnings), `pnpm build`, and `git diff --check` all pass.
- Four successful complete default-parallel `pnpm test` runs pass on `f19f116`
  with the same counts each: **252 test files / 3,129 tests**, twice in
  `TZ=UTC` against a UTC throwaway DB and twice in `TZ=Europe/Amsterdam`
  against a `Europe/Amsterdam` throwaway DB. No test was skipped, serialized or
  excluded, no retries occurred due to infrastructure failure, and no worker
  count was reduced. Exact timings, DB names and logs are in
  [2.18.11-FINAL-VERIFICATION.md](roadmap/2.18.11-FINAL-VERIFICATION.md).
- Targeted verification includes unit-only analytics `ai-analyst`
  (29 tests), full analytics unit suite (43 files / 607 tests), API
  `ai-analyst` provider/audit suite (16 tests), and static checks. The
  independent reviewer's full adversarial suite, single-code-point scan,
  differential corpora and API/audit/leak scenarios are summarized in
  [2.18.11-INDEPENDENT-AUDIT.md](roadmap/2.18.11-INDEPENDENT-AUDIT.md).
- The eight code commits (`6ac0cc1` through `f19f116`) change only
  `packages/analytics/src/ai-analyst.ts`,
  `packages/analytics/tests/ai-analyst.test.ts`,
  `packages/shared/src/ai-analyst.ts`,
  `apps/api/src/services/aiAnalyst.ts` and
  `apps/api/tests/ai-analyst.test.ts`. No migration, schema, dependency,
  runtime configuration, Companion, web, worker or database-migration file
  changed. Migration 47 is untouched and its production gates remain open.
- Earlier 2.18.5–2.18.10 fixes remain in place and pass in the full-suite runs:
  closed-position historical replay pricing, shared-database test isolation,
  worker push-mock isolation, N3 provider fallback/audit, N4 water-filling,
  `listPortfolio.truncated`, bounded analytics and all prior remediation
  regressions.
- **Residual risk:** the AI validator remains a numeric-prose guard, not a
  general semantic verifier; provider prose is still untrusted and the HTTP API
  adapter reconstructs canonical claims from facts. Residual prose is
  deliberately limited to Latin-script letters and a small punctuation
  allowlist, so provider prose in other scripts or with unusual symbols is
  rejected; spelled-out numeric claims and natural-language sign words are not
  semantically interpreted. The stricter dash/parenthesis/unit policy is
  intentional. Unit/ordinary-word rules are finite-list and clause-boundary
  based; nonstandard pair edges, unlisted large-number synonyms (e.g.
  `centillion`, `peta`) and non-clause-final hedged forms (e.g.
  `guaranteed dozen approx`) remain open residuals outside that contract.
  Multiple different valid facts in one claim remain rejected as conflicting
  citations (existing design).
- **Not production approval:** migration 47 still requires authorized
  production-copy rehearsal, zero-orphan preflight, lock-duration measurement,
  release-owner cascade-retention approval and rollback compatibility
  verification; local/throwaway verification does not substitute for those
  gates.

Exact commands, database names, timings, commits and residual risks are in
[2.18.11-FINAL-VERIFICATION.md](roadmap/2.18.11-FINAL-VERIFICATION.md).
Root cause, implementation and regression-test detail are in
[2.18.11-REMEDIATION-REPORT.md](roadmap/2.18.11-REMEDIATION-REPORT.md).
Initial remediation review history and findings are in
[2.18.11-INDEPENDENT-AUDIT.md](roadmap/2.18.11-INDEPENDENT-AUDIT.md); the
final PR #36 independent review, re-review rounds and verdict are in
[2.18.11-PR-FINAL-REVIEW.md](roadmap/2.18.11-PR-FINAL-REVIEW.md). The preserved
untracked `2.18.10-INDEPENDENT-AUDIT.md` (and `2.18.8`/`2.18.9` reports) remain
unchanged in the working tree.

## PR #36 validation follow-up (final)

Live PR #36 validation found and fixed a required-CI test-isolation failure and
two additional validator-contract bypasses, plus two bounded correctness
issues and a database-init concurrency race. Five additive code/test commits
followed the initial remediation:

| Commit | Change |
|---|---|
| `142e4ac` | Isolate deal-finder opportunity/overview assertions from parallel-suite catalog fixtures (`DFDeal` scoping + deterministic 60-fixture regression test) |
| `6dfef56` | Reject punctuation-spliced fact tokens (`420,420`, `$420.90d`) and non-decimal compatibility numerics (`$4²⁰`, `$4Ⅳ0`) while keeping fullwidth NFKC values/canonical metadata valid |
| `d05848f` | Bound backtest `completenessPct` by the inclusive UTC-day window; bound portfolio `saleDays30d` to `observedDay <= now` |
| `54440e9` | Make `ensureSyncStates` concurrency-safe with atomic `createMany({ skipDuplicates: true })`; add concurrent-call regression test |
| `cb056eb` | Harden deal-finder regression fixture cleanup and assertions |

Final verified code HEAD: `cb056eb70be3561c42c9e02b0c086ee4d53e2739`.
Static checks pass; four complete default-parallel `pnpm test` runs passed on
`cb056eb` in UTC and `Europe/Amsterdam` (252 files / 3,134 tests each, no
skips/reduced workers/serialization/retries). Final GitHub CI:
**GREEN** — run `51656841103` on `cb056eb` completed success with `audit`, full `verify` (lint/typecheck/Svelte checks/route integrity/tests/coverage/DB-suite assertion/build/Companion harness/compose/preflight/GHCR checks) and `docker` (production image build + smoke/readiness) all green; final docs-only HEAD re-run also confirmed green before delivery.

Pre-merge verdict: **APPROVED FOR MERGE**; post-merge status: **MERGED &
VERIFIED — CODE INTEGRATED, RELEASE NOT DEPLOYED** (production remains
**NOT READY**; migration 47 untouched, unexecuted and all production gates
open). Full details are in
[2.18.11-PR-FINAL-REVIEW.md](roadmap/2.18.11-PR-FINAL-REVIEW.md) and
[2.18.11-MERGE-AND-INTEGRATION-REPORT.md](roadmap/2.18.11-MERGE-AND-INTEGRATION-REPORT.md).
