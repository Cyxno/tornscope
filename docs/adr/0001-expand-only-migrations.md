# ADR-0001 — Expand-only migrations; application-only rollback

- **Status:** Accepted (retroactive — long-standing repo practice, now recorded)
- **Date:** 2026-12-15 (recorded during the 2.16.0 remediation, AUD-56)

## Context

TornScope deploys as a single Compose stack where a one-shot `migrate`
service (`prisma migrate deploy`) runs before api/worker start. Production
data is irreplaceable (Torn history cannot be re-fetched), installs vary in
age (2.10.x → current), and rolling/failed deploys must not corrupt data.
Policy detail lives in [DATABASE-MIGRATIONS.md](../DATABASE-MIGRATIONS.md).

## Decision

Migrations are **expand-only**: additive tables/columns/indexes/constraints,
no destructive change, no data rewrite in the same step. New app code may
require the expanded schema (fail-fast startup guards check this), but old
app code tolerates the expanded schema. Rollback is application-only
(restore previous image pins; leave the expanded schema in place).
Destructive follow-ups, when unavoidable, are separate explicitly reviewed
migrations after the expand step has shipped and soaked.

## Consequences

- Deploys are rehearsable against a production copy and downgrade-safe.
- Adding a `CHECK` constraint (AUD-26) still validates existing rows at
  deploy time — rehearsal with per-constraint violation counts is mandatory
  (see [runbook](../runbooks/prod-rehearsal-check-migration.md)).
- Dead columns/tables accumulate until a deliberate contract migration
  removes them; schema drift is guarded by migration-safety tests.
