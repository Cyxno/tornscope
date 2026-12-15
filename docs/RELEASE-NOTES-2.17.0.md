# TornScope 2.17.0 — Reliability & Honest Sync Outcomes

This release closes the four production-stabilization findings (F-01…F-04)
and lands the 2.17.0 quality follow-up (12 audit tickets) that was merged
in PR #31/#33/#34. The headline theme is honesty under failure: sync runs
no longer report partial failures as clean successes, queue failures say
whether they were handled business outcomes or real technical errors,
Torn API failures are diagnosable from logs without exposing secrets, and
production backups carry integrity metadata that can be verified before
they are trusted.

**Upgrading:** pull the `2.17.0` images (digest-pin them), let the
one-shot migrator apply migration 42 (expand-only), then start API,
worker and web. Existing data is untouched; the widened CHECK constraint
is backward-compatible with 2.16.0 writers, so an application rollback
does not need a database restore. No new environment variables are
required, and the Companion userscript is unchanged.

## Honest sync outcomes (F-03)

- A category walk that finishes with some due categories failed is now
  recorded as `partial` instead of `success` (shared
  `classifySyncRunOutcome`: 0 failures → `success`, some attempted
  categories failed → `partial`, every attempted category failed →
  `failed`; unknown attempt counts with failures present classify
  defensively as `partial`, never `failed` on zero evidence).
- Records from successful categories are kept; the resource cursor does
  **not** advance on a partial run, `lastSuccessAt` stays frozen,
  `errorCount` increments and the resource retries on the short ladder.
  The next clean run resets the error state — there is no data gap,
  categories simply re-walk their overlap window.
- `partial` runs feed incident derivation and metrics honestly:
  `partials24h` is reported alongside successes/failures, first-run
  partial resources show as `partial` rather than `queued`.
- Historical runs keep their recorded status (no backfill/rewrite);
  partially-failed runs from before this release therefore still read
  as the `success` they were recorded as. That is the expand-only
  contract, by design.

## Queue transparency (F-02)

- Final job failures are classified **handled** vs **technical**.
  Handled failures are completed business outcomes already recorded in
  sync state — the job completes in BullMQ and is *not* retried;
  replay remains the per-resource retry from Sync Status.
- Technical failures (the processor threw) retry under the shared
  policy (2 attempts, fixed 60 s backoff, same factory for every
  producer) and only count as final once attempts are exhausted.
- Reporting is three-channel and honest: a structured log line per
  class, a Redis snapshot with split counters (a legacy snapshot
  without a split stays unknown — no invented numbers), and System
  Health exposing `finalFailedJobs` plus the optional split, rendered
  in the web UI only when present. There is no auto-replay.

## Torn API diagnostics (F-01)

- Every Torn HTTP response body is read once, bounded and
  never-throwing. Failures carry diagnostics: `category`
  (`torn_error`, `http_401`, `http_403`, `http_429`, `http_5xx`,
  `http_4xx`, `invalid_json`, `empty_body`, `unexpected_content_type`,
  `timeout`, `network_error`), status, status text, content type, a
  ≤512-character body excerpt, truncation flags, a per-attempt request
  id and a timestamp.
- This is what makes the previously opaque HTTP 403 incident class
  diagnosable: a 403 with a JSON Torn error keeps the legacy
  code→kind mapping, while a 403 with an HTML/text body is now
  reported as `http_403` with its (redacted) body preserved instead of
  being thrown away by a JSON parse failure.
- Redaction is aggressive and applies before anything persists: the
  instance's own API key, `Bearer …`, `key=`/`token=`/`secret=`/
  `password=`/`authorization=`/`api_key=` in `k=v`, quoted and JSON
  forms, and email addresses are stripped from excerpts **and** from
  Torn error messages that land in `sync_state`/`sync_run`. Keys travel
  in the Authorization header only, never in URLs or logs.
- Retry behaviour is unchanged by design: the client retries only
  retryable failures (rate-limited, transient codes, HTTP ≥ 500,
  network/timeout) with exponential backoff; BullMQ retry is the
  separate, orthogonal second layer for technical processor failures.

## Backup integrity (F-04)

- `scripts/backup-prod.sh` now writes `backup.meta` (format version,
  UTC timestamp, dump name/size/SHA-256, compose and env basenames,
  database name) alongside `SHA256SUMS`, into a `700` directory, and
  self-verifies before reporting success. A backup that fails
  verification is treated as unsuccessful and retention does not run.
- `--verify <dir>` is a read-only integrity gate (exit 0 = intact):
  metadata shape, artifact presence/size/symlink checks, `gzip -t`,
  SHA-256 against both meta and `SHA256SUMS`, and `.env`/compose copy
  presence. It deliberately does **not** parse the dump — a byte-intact
  backup is not proof of a restorable one; keep rehearsing restores.
- Retention remains conservative by design: only directories this
  script itself creates, deleted only when **both** beyond the newest
  14 **and** older than 30 days. Historical hand-made backups are
  never touched (and never pass `--verify` — they have no metadata;
  that failure is the detection working as intended).
- Integrity is corruption-detection, **not** tamper-evidence: meta and
  checksums are unauthenticated files in the same directory. Store the
  `dump_sha256` somewhere off-host if tamper-evidence matters.

## Database

- Migration `20261215130000_syncrun_partial_status` (42) widens the
  migration-41 `SyncRun_status_valid` CHECK with `'partial'` — the only
  database change in this release. No columns, tables or indexes are
  created or altered and no row is rewritten. The migrate one-shot
  applies it transactionally before api/worker start; the validating
  scan takes its lock briefly, so deploy in a low-traffic window.
  The schema diff is a documentation comment only.
- Rollback model is unchanged (expand-only + app rollback): never
  narrow the constraint again — it fails validation while `partial`
  rows exist. 2.16.0 started against a 42 database writes only the old
  vocabulary; its incident/metric derivation simply ignores `partial`
  rows until roll-forward.

## Deployment & GHCR hardening (PR #31, AUD-55)

- The shared GHCR helper now always selects the persistent host Docker
  config on production hosts: a preseeded (possibly wrong)
  `DOCKER_CONFIG` is overwritten, a missing/unreadable selected config
  fails closed, and there is no silent fallback to `~/.docker` with its
  restricted token. All host deploy/preflight/rehearsal scripts source
  the helper before their first docker call.
- Production procedure for this release is the GHCR path: tag-triggered
  image publish → verify digests from the publish run → pin the three
  index digests in the production compose → pull → migrate one-shot →
  start api/worker/web → verify `/api/ready` and `x-tornscope-build`.
  No host source checkout is involved.

## Quality follow-up (PR #33)

- Stricter TypeScript (`noUnusedLocals`, `noUncheckedIndexedAccess` on
  web) with lint warnings eliminated (47 → 0); no new unsafe-assertion
  escapes.
- Runtime images: digest-pinned `node:22-alpine` base and a pruned
  production stage (prod-only dependencies, tests/specs/sourcemaps
  removed); the migrator stage intentionally keeps the full build tree
  because the Prisma CLI is a devDependency.
- Percentage rendering is decimal-correct: `formatPercentFixed` rounds
  halves up on the decimal representation (`1.005%` → `1.01%`) instead
  of binary `toFixed`, at fixed widths per surface (2dp/1dp/0dp).
- Catalogue price sanity: a new catalogue price more than 10× or less
  than 0.1× the stored price is treated as a glitch (stored price
  kept, raw snapshot preserved verbatim); a genuine regime jump
  corroborates and lands one cycle later.
- Credential plumbing deduplicated into `packages/shared`; bounded
  concurrency pool for the alerts/notifications engines; the
  notifications import cycle is broken. No new indexes in this release.

## Known limitations (accepted, non-blocking)

- A real Torn 403 replay against the live API, a full restore drill of
  the new backup artefact, and live Tampermonkey Companion validation
  remain manual/staging steps; all are covered hermetically or by
  harness in CI (companion harness 98/98).
- The backup shell test and ShellCheck run outside CI (local/host
  evidence); `--verify` does not parse SQL dumps.
- `partial` rows are invisible to a rolled-back 2.16.0's incident and
  success-rate views until roll-forward (no corruption, reporting lag
  only).

See `docs/releases/2.17.0-RELEASE-READINESS.md` for the full gate
evidence behind this release.
