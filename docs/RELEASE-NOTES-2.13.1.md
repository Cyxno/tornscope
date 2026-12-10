# TornScope 2.13.1 — Editorial Financial Intelligence (patch)

**Type:** patch, test-only fix. No runtime, presentation, API, database or
data-collection changes relative to 2.13.0; no schema migration; no new
dependencies. The annotated tag `v2.13.1` points to the release commit;
`web`, `api` and `worker` images `2.13.1` are built from the same commit.

**Why a patch release:** hosted CI on the 2.13.0 merge commit failed in the
DB-backed test step — an onboarding-copy pin still read the retired
`Header.svelte` file (deleted in the 2.13.0 editorial migration; the
environment chip now lives on the editorial Masthead). Per the immutable-tag
policy (`scripts/release-tag.sh`), the fix ships as 2.13.1 rather than
re-pointing `v2.13.0`. **2.13.0 was never deployed to production**; upgrades
go directly from 2.12.0 to 2.13.1. The complete 2.13.0 editorial redesign
described in `RELEASE-NOTES-2.13.0.md` is included unchanged.

---

## 1. What changed

- `apps/api/tests/onboarding-copy-regressions.test.ts`: the
  environment-presentation pin now reads
  `lib/components/editorial/Masthead.svelte` (same `PUBLIC_ENV_LABEL` /
  `|| "Production"` assertions).
- Version references bumped to 2.13.1 (all 9 manifests, branding,
  `.env.example`, compose pin comment, README, ENVIRONMENTS,
  RELEASE-CHECKLIST, in-app changelog, this document).

## 2. Scope and compatibility

Identical to 2.13.0 (see its §2): presentation-only redesign, no schema
migration (baseline stays at 36 migrations), same operator topology.

## 3. Validation performed

- The previously failing suite (`onboarding-copy-regressions`) passes
  locally, with and without `TEST_DATABASE_URL`.
- Full local verification rerun on the 2.13.1 tree: svelte-check, typecheck,
  lint, web tests, full suite and production build (results recorded in the
  2.13.1 deployment report).
- Note on a local-only false alarm during investigation: the
  privacy-rehab freshness assertion fails when the test database session
  timezone is +08:00 (Postgres `now()` → naive `timestamp` storage skew);
  it passes under UTC (the CI environment) and is unrelated to this diff —
  the catalog repository code is untouched by 2.13.x. Flagged for a future
  backend hardening pass; not changed here.

## 4. Known exceptions

Carried from 2.13.0 unchanged (native `title=` tooltips; live-strip timer
derivation without the OC payload at layout level; retired shell files
removed, `LiveNow`/`CommandCenter` retained unmounted).

## 10. Operator upgrade runbook (Unraid production)

Identical topology and procedure to §10 of `RELEASE-NOTES-2.13.0.md`, with
`2.13.1` substituted for the target version everywhere (pre-upgrade version
expectation remains `2.12.0`; backup names use `pre-2.13.1-…`; rollback
restores the `pre-2.13.1-…` backups and verifies
`x-tornscope-build` == the 2.12.0 release commit `b0a8fa8…`). No migration
runs; only `web`/`api`/`worker` are recreated with `--no-deps` after
pulling the verified `2.13.1` GHCR images (revision == the `v2.13.1`
release commit). Never `docker compose down`; PostgreSQL and Redis stay
untouched.
