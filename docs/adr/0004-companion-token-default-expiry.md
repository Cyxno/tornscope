# ADR-0004 — Companion tokens expire by default (90 days)

- **Status:** Accepted (AUD-11, 2.16.0 remediation)
- **Date:** 2026-12-15

## Context

Companion pairing tokens were created with no expiry unless the caller
explicitly requested one. A leaked userscript token was therefore a
permanent credential (scoped, but still: player context, watchlist, live
bars) with exposure limited only by manual revocation.

## Decision

Omitting `expiresInDays` at creation defaults to **90 days**
(`COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS` in `packages/shared/src/companion.ts`,
applied in `apps/api/src/services/companion.ts`). The ONLY opt-out is an
explicit `expiresInDays: null` ("never expires", still revocable).
Pre-existing tokens keep their stored `expiresAt` untouched — **no
retroactive expiry**; expired tokens are rejected in the lookup path
(→ null → 401/403 as before).

## Consequences

- New pairings have bounded leak exposure by default; the UI surfaces the
  default so users see the chosen lifetime before confirming.
- Operators with pre-remediation never-expiring tokens should review and
  revoke/rotate them deliberately (Token management in Settings) rather
  than expecting automatic invalidation.
- Deliberately accepted: a user who never re-pairs loses companion access
  after 90 days — visible, recoverable by creating a new token.
