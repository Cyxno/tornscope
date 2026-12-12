# TornScope Release Checklist (version-agnostic)

The living checklist for ANY stable release from `develop` → `main`. It is
the release-artifact contract `scripts/release-preflight.sh` validates:
preflight must never depend on a historical version's filename. Historical
per-version certifications (e.g. the V0.2 documents) are kept as history —
they are inputs to a release, not requirements of the next one.

The release version itself is chosen during release engineering (the root
`package.json` version is the canonical source; `scripts/version-check.mjs`
proves the tree is internally coherent whatever it is).

## 1. Tree and branch

- [ ] Work happens on `develop`; production deploys only from `main`.
- [ ] Working tree clean; local == `origin/develop` (preflight enforces).
- [ ] `node scripts/version-check.mjs` passes (versions + pnpm pin coherent).

## 2. Quality gates (fail-closed — no warning-but-pass)

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm --filter @tornscope/web exec svelte-kit sync`
- [ ] `pnpm --filter @tornscope/web exec svelte-check --tsconfig ./tsconfig.json`
- [ ] Full DB-backed suite with `TEST_DATABASE_URL` set (a Postgres instance;
      hosted CI runs the same suite — see `.github/workflows/ci.yml`).
      The vitest global setup resets the database to the deterministic
      baseline automatically — no manual cleanup, re-runs are safe
      (see `docs/TEST-DATABASE-LIFECYCLE.md`)
- [ ] `pnpm build`
- [ ] Compose variants validate: `docker compose config -q` for the base,
      dev and unraid files
- [ ] Docker smoke (`scripts/ci/docker-smoke-test.sh`) green

## 3. Database migrations

- [ ] Every migration directory is committed.
- [ ] `docs/DATABASE-MIGRATIONS.md` is the authoritative inventory: every
      migration newer than the doc's recorded production baseline is listed
      with a compatibility classification (`migration-safety.test.ts`
      enforces expand-only / allow-listed).
- [ ] Migration rehearsal against a copy of live production state
      (`scripts/rehearse-prod-upgrade.sh`) has passed for this release.
- [ ] Pre-deploy backup taken per `docs/DATABASE-MIGRATIONS.md`.

## 4. Security posture

- [ ] `docs/HOSTED-SECURITY.md` matches the shipped behavior (rate limits,
      session model, CSRF origin contract, secrets handling).
- [ ] Security regression suites green: security-hardening,
      security-regressions, trust-proxy, trust-proxy-untrusted,
      notifications-security, push-ssrf, multi-user-isolation.
- [ ] No secrets in logs (redaction paths in `apps/api/src/server.ts`).

## 5. Release-specific artifacts (created during release engineering)

- [ ] Release notes document user-visible changes since the last release.
- [ ] Version bumped in root + all workspace `package.json` files (one
      value, enforced by `scripts/version-check.mjs`).
- [ ] Upgrade/upgrade-checklist docs for operators updated when behavior,
      env vars or migrations changed. **2.13.1:** the complete operator
      upgrade / backup / verification / rollback runbook is §10 of
      [RELEASE-NOTES-2.13.1.md](RELEASE-NOTES-2.13.1.md). It follows the
      corrected GHCR prebuilt-image topology (`TORNSCOPE_VERSION`, one-shot
      `migrate` service, OCI revision / `x-tornscope-build` identity) first
      documented in §10 of [RELEASE-NOTES-2.10.2.md](RELEASE-NOTES-2.10.2.md);
      2.13.1 is a patch on the 2.13.0 editorial redesign (test-pin fix only), so its
      runbook recreates only web/api/worker with `--no-deps` and runs no
      migration. **2.13.2** (Live & Today) follows the same runbook shape in
      §10 of [RELEASE-NOTES-2.13.2.md](RELEASE-NOTES-2.13.2.md): a
      frontend-only Today-route redesign with no migration, no schema
      change and no new environment variables. **2.13.3** (Quality,
      Notifications & Live UX) follows the same shape in §10 of
      [RELEASE-NOTES-2.13.3.md](RELEASE-NOTES-2.13.3.md): notification
      reliability fixes (worker + shared), Live-first routing, hotbar
      wrap and PWA icon assets — still no migration, no schema change
      and no new environment variables. **2.14.0** (Trading Foundation) is the first release in the Trading Series: it adds four additive user-scoped tables (`20261212140000_trading_foundation`, expand-only, no backfill) plus API and web services changes, so deployment runs the migrate service once and recreates api/worker/web; see §10 of [RELEASE-NOTES-2.14.0.md](RELEASE-NOTES-2.14.0.md). **2.14.1** (Market Intelligence) adds one global snapshot table (`20261212150000_market_price_snapshots`, expand-only, no backfill) plus worker/API/web changes, so deployment runs the migrate service once and recreates api/worker/web; see [RELEASE-NOTES-2.14.1.md](RELEASE-NOTES-2.14.1.md). **2.14.2** (Deal Finder) adds one user-scoped table (`20261212160000_saved_deals`, expand-only, no backfill) plus analytics/worker/API/web changes, so deployment runs the migrate service once and recreates api/worker/web; see [RELEASE-NOTES-2.14.2.md](RELEASE-NOTES-2.14.2.md).
- [ ] `.env.example` `TORNSCOPE_VERSION` updated to the release version.

## 6. Container image publication

- [ ] Push the annotated `vX.Y.Z` tag to main — the `publish-images` workflow
      (`.github/workflows/publish-images.yml`) builds
      `tornscope-web` / `tornscope-api` / `tornscope-worker` for
      linux/amd64 + linux/arm64 and pushes exact `X.Y.Z` + full-SHA tags.
- [ ] Only after ALL three images have pushed does the workflow promote the
      floating `latest` / `X.Y` / `X` tags (a partial release never becomes
      `latest`). Verify the run's promote job succeeded.
- [ ] Tags are never re-pointed after publication; a broken release ships a
      new `X.Y.(Z+1)` instead.
- [ ] Package visibility checked after the first publish (GHCR packages start
      private; flip to Public for public self-hosting).

## 7. Deployment

- [ ] Dev stack ran the exact release SHA with green gates before promotion.
- [ ] On the ACTIVE Unraid host the only production path is §10 of the
      current release notes: from `/mnt/cache/appdata/tornscope/compose`,
      back up `.env` / the database, bump `TORNSCOPE_VERSION`, pull the
      verified GHCR images, then `up -d migrate` → `api worker` → `web`.
      Verify `/api/ready`, web 200 and `x-tornscope-build` against the release
      commit. `scripts/deploy-prod.sh` describes the retired local-build
      topology and MUST NOT be used there.
- [ ] Post-deploy: `/api/ready` green, web 200, build header == deployed SHA,
      no new sync failures over the first hours.
