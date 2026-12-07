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
      env vars or migrations changed. **2.10.2:** the complete operator
      upgrade / backup / verification / rollback / partial-deployment-recovery
      runbook is §10 of
      [RELEASE-NOTES-2.10.2.md](RELEASE-NOTES-2.10.2.md). It is written for
      the ACTUAL Unraid production topology (local builds, one-shot `migrate`
      service, `GIT_SHA` build identity — NOT GHCR / `TORNSCOPE_VERSION`).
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
- [ ] `scripts/deploy-prod.sh` is the only production path: branch/dirty/
      origin guards, migration one-shot gating, readiness probe and the
      build-identity assertion (deploy fails non-zero when the running
      `x-tornscope-build` does not match the deployed commit).
- [ ] Post-deploy: `/api/ready` green, web 200, build header == deployed SHA,
      no new sync failures over the first hours.
