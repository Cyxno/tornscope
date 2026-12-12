# TornScope 2.14.3 — Trading Companion

> Draft release notes for the local 2.14.3 branch. Not published: no tag,
> no GitHub Release and no image publication happen from this branch
> without explicit approval (release engineering follows the standard
> tag → GHCR → production flow).

## Summary

TornScope comes to Torn.com. The Trading Companion is a read-only
userscript overlay that shows your TornScope market context — reference
prices, theoretical margins, Opportunity Scores, both confidences,
your price targets and watchlist status — directly on Item Market,
Trade and Bazaar pages, computed entirely by the existing TornScope
backend through a revocable, scope-limited pairing token. The
userscript contains no trading engine and no Torn API key; it cannot
send, accept or modify trades. Missing history is shown as unavailable,
unknown cost stays unknown. One additive migration (40); existing users
without the userscript notice nothing.

## Added

- **Item Market overlay** — per-item current/reference prices,
  deviation, theoretical net after the labelled fee preset, score when
  data gates pass (named gate reasons otherwise), Data/Liquidity
  Confidence, enabled price targets, watchlist status + one-click
  watchlist add.
- **Trade receipt** — side-attributed (or explicitly unlabelled)
  valuation: market value, known purchase value, estimated net
  proceeds, with partial totals flagged; fee assumption stated.
- **Bazaar valuation** — stock at market value vs known historical
  cost basis (never substituted), estimated net under the bazaar fee
  preset, targets/scores where available.
- **Pairing management** in Settings → Trading Companion: create/read/
  revoke tokens (SHA-256 hashes at rest, plaintext once), scopes,
  last-used visibility, install link for the userscript served by your
  own instance at `/companion/tornscope-companion.user.js`.

## Improved

- **Early daily snapshots** — the first worker tick of a UTC day
  without any snapshot enqueues one catalog sync instead of waiting for
  the per-user daily anchor (still ≤1 observation/item/day via the DB
  unique constraint). Disable with `SNAPSHOT_EARLY_TRIGGER_ENABLED=false`.

## Technical

- Migration `20261212171745_companion_tokens` (40th, additive only).
- New package `apps/companion` (TypeScript userscript, esbuild bundle in
  the web image); contracts in `@tornscope/shared` (`companion.ts`).
- New env switches: `COMPANION_ENABLED` (default on),
  `SNAPSHOT_EARLY_TRIGGER_ENABLED` (default on).
- Tests: token lifecycle/scope/session-rejection HTTP suite, trade +
  bazaar valuation honesty (unknown = null), parser fixtures for Torn
  page variants, snapshot-trigger decision/enqueue suite. Full existing
  suite + production build green (see implementation report).

## Upgrade notes

- Standard flow: backup → `migrate` (migration 40) → roll web/api/worker.
  Migration is additive; rollback is application-only while no tokens
  exist.
- No configuration is required. Operators who do not want the Companion
  surface set `COMPANION_ENABLED=false`.
- After upgrade, the first scheduler tick may enqueue one catalog sync
  for today's snapshot (by design; idempotent).
