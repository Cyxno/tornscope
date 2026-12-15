# Backup & restore

TornScope's value is the history it collects — much of it **cannot be
recovered from Torn later** because Torn's log retention is limited. Back
it up.

## What must be backed up

| What | Why |
| --- | --- |
| PostgreSQL volume | All collected events, snapshots, preferences and delivery history |
| `.env` | `API_KEY_ENCRYPTION_KEY` and origin configuration |
| `API_KEY_ENCRYPTION_KEY` (in `.env`) | **Losing this key means stored Torn API credentials can no longer be decrypted.** Collected history survives, but every profile must re-connect its API key |

## Backup

```bash
docker compose exec postgres pg_dump -U tornscope tornscope | gzip > tornscope-$(date +%F).sql.gz
```

Keep a copy of your `.env` alongside the dump — a database restore without
the matching `API_KEY_ENCRYPTION_KEY` gives you history but no decryptable
API keys.

Schedule the dump (cron/systemd timer/Unraid User Scripts) rather than
running it by hand, and keep copies off the host.

## Automated backup: `scripts/backup-prod.sh` (AUD-55)

On the production host, use the script instead of hand-running the
commands above — it does the same dump plus the surrounding bookkeeping,
and is dry-run safe:

```bash
scripts/backup-prod.sh --dry-run   # print every command, change nothing
scripts/backup-prod.sh             # real backup + self-verification + retention sweep
scripts/backup-prod.sh --verify /mnt/user/appdata/tornscope/backups/pre-<stamp>
                                   # read-only integrity check (exit 0 = intact, 1 = problem)
```

A real run creates `/mnt/user/appdata/tornscope/backups/pre-<YYYYMMDD-HHMMSS>/`
containing:

| File | Why |
| --- | --- |
| `tornscope-<stamp>.sql.gz` | `pg_dump` of the production postgres container (`docker compose exec postgres`), gzipped |
| `SHA256SUMS` | `sha256sum` of the dump — verify before trusting a restore |
| `backup.meta` | non-secret integrity metadata (`format_version`, `created_at`, `dump_name`, `dump_size_bytes`, `dump_sha256`, compose/env basenames, `postgres_db`) that `--verify` checks the artifact against; mode `600` |
| copy of the compose file (`cp -p`) | the exact stack definition the dump was taken from |
| `.env` copy (`cp -p`) | the matching `API_KEY_ENCRYPTION_KEY` (see above); the directory is `chmod 700` |

After writing the artifact, checksums and metadata, the script
**verifies its own backup** (artifact present and non-empty, size and
SHA-256 against both `SHA256SUMS` and `backup.meta`, gzip integrity).
A backup that fails verification is reported as failed (exit 1, files
left for inspection) and retention does not run on its behalf — a
corrupt dump is never silently counted as a good backup.

`--verify <dir>` runs the same checks read-only against an existing
backup directory (direct child of `BACKUP_ROOT` only; no Docker,
compose file or `.env` needed). Backups created before this metadata
existed (manual pre-deploy dumps) verify as **FAIL with a "missing
metadata" reason** — that is detection working, not a script bug: for
those, fall back to a manual `sha256sum` recorded at creation time (or
take a fresh scripted backup). Verification detects corruption and
incompleteness; it is **not tamper-evidence** — `backup.meta` and
`SHA256SUMS` are unauthenticated, so anyone able to rewrite the
artifact plus both files can craft a passing set. Protect
`BACKUP_ROOT` permissions accordingly (the script creates `700`
directories).

**Scope — what is deliberately NOT in this backup:** Redis data/AOF
(BullMQ queues are transient; due syncs are re-enqueued by the
scheduler after a Redis loss, and no collected history lives only in
Redis), container filesystems and images (rebuildable from the compose
file and registry), and any other host appdata. Host-level tooling
(e.g. Unraid Kopia) is outside this script: do not rely on it for
TornScope database backups unless its policy is verified to cover
`BACKUP_ROOT`. The script installs no schedule by itself — scheduling
(cron/User Scripts) remains an operator decision; `--verify` gives any
future schedule a machine-checkable gate.

Defaults match the production deployment (`docker-compose.unraid.yml`,
project `tornscope`, database/user `tornscope`); override via environment
if needed: `BACKUP_ROOT`, `COMPOSE_FILE`, `ENV_FILE`, `POSTGRES_USER`,
`POSTGRES_DB`. The script sources `scripts/lib/ghcr-docker-env.sh` first
(like the deploy scripts) so Docker uses the persistent host GHCR config.

**Retention (conservative):** the newest `RETAIN_COUNT` (default **14**)
`pre-*` backups are always kept. A backup directory is deleted only when
it is *both* beyond that count *and* older than `RETAIN_DAYS` (default
**30**) days — and only directories matching this script's own
`pre-YYYYMMDD-HHMMSS` naming directly under `BACKUP_ROOT` are ever
considered. `--dry-run` prints the would-be deletions without removing
anything. The behaviour is covered by `scripts/tests/test-backup-prod.sh`
(mock-docker; no real daemon involved).

Schedule it, e.g. weekly via cron (adjust paths to your checkout):

```cron
0 4 * * 1 /path/to/tornscope/scripts/backup-prod.sh >> /var/log/tornscope-backup.log 2>&1
```

Then restore from a backup directory exactly as in the manual flow
below: `gunzip -c <dir>/tornscope-<stamp>.sql.gz | docker compose exec -T postgres psql -U tornscope -d tornscope`,
after verifying the backup (`scripts/backup-prod.sh --verify <dir>`,
or `sha256sum -c SHA256SUMS` inside that directory for older backups)
and using the bundled `.env`/compose copies.

### Operational procedure (production, from 2.17.0)

- **When:** (1) a fresh backup is **mandatory before every production
  deployment or migration** — no verified backup, no migration;
  (2) additionally on the weekly schedule below.
- **How (production host):** the script, helper and build-identity lib
  are installed under `/mnt/cache/appdata/tornscope/scripts/` (the host
  has no repo checkout). Run with absolute paths, e.g.:

  ```bash
  BACKUP_ROOT=/mnt/cache/appdata/tornscope/backups \
  COMPOSE_FILE=/mnt/cache/appdata/tornscope/compose/docker-compose.yml \
  ENV_FILE=/mnt/cache/appdata/tornscope/compose/.env \
  bash /mnt/cache/appdata/tornscope/scripts/backup-prod.sh
  ```

  Use `/mnt/cache/...`, not the `/mnt/user/...` shfs view of the same
  tree (direct writes, no FUSE overhead). Confirm disk headroom first
  (`df -h` — dumps are ~24 MB, trivial against current free space).
- **Verification gate:** the script self-verifies after creation
  (failure = exit 1, retention skipped, files left for inspection).
  Independently re-check with `--verify <dir>` and, inside the dir,
  `sha256sum -c SHA256SUMS` + `gzip -t`. Record `dump_sha256` from
  `backup.meta` in the release/deployment report — that off-directory
  copy is what gives the checksum tamper-evidence value.
- **Failure visibility:** any failure exits non-zero and prints
  `backup-prod: ERROR: …` (or `verify: FAIL: …`) on stderr. Scheduled
  runs append both streams to
  `/mnt/cache/appdata/tornscope/backups/backup-cron.log`; a missing
  new `pre-…` directory or a non-zero log tail means the backup did
  **not** happen — never report it as success.
- **Retention:** defaults above (newest 14 AND older than 30 days;
  only this script's own `pre-YYYYMMDD-HHMMSS` dirs). Historical
  hand-made `pre-<version>-…` backups are never deleted by the script.
- **Schedule (Unraid host):** the wrapper
  `/boot/config/custom/tornscope-backup.sh` (same command as above,
  output to `backups/backup-cron.log`) runs weekly (Mondays 04:00) via
  a root crontab line installed idempotently by the user.scripts entry
  `TornScope backup cron install` (`/boot/config/plugins/user.scripts/
  scripts/TornScope backup cron install/script`); set that entry to
  run at array start in the plugin GUI so the crontab line is
  re-installed after reboots that reset it. The wrapper was tested
  end-to-end (real backup + verify, `rc=0` in the log) before
  scheduling; if cron is ever removed, the manual pre-deploy backup
  remains the hard gate.
- **Restore:** `--verify` first, then the Restore flow below using the
  bundled `.env`/compose copies from that backup directory (the
  `.env` copy carries the encryption key needed to decrypt stored Torn
  credentials). Rehearse restores on a throwaway database — see
  *Test your restore*.

## Resource limits (recommendation only — not enabled by default)

No CPU/memory limits are set in the shipped compose files, deliberately:
a limit chosen without measuring the host can OOM-kill PostgreSQL or
starve the worker, which is worse than no limit. Measure first
(`docker stats` under normal load for a week; note postgres/redis peaks,
not averages), then — if the host is shared or memory pressure is real —
opt in per service with a commented-out stanza like:

```yaml
    # deploy:
    #   resources:
    #     limits:
    #       cpus: "1.0"
    #       memory: 1G
```

Apply such limits via a local override compose file (never edit the
shipped files for this), keep generous headroom above measured peaks
(PostgreSQL especially), and re-measure after enabling.

## Restore

```bash
# start an empty database with the SAME .env (same POSTGRES_PASSWORD)
docker compose up -d postgres
gunzip -c tornscope-2026-09-17.sql.gz | docker compose exec -T postgres psql -U tornscope -d tornscope
docker compose up -d
```

Restore into the same TornScope version or newer — migrations are additive
and the `migrate` service brings the schema up to date on startup. Restoring
into an older TornScope version is not supported.

## Test your restore

A backup that has never been restored is a hypothesis. Rehearse the steps
above on a scratch machine or a throwaway compose project before you need
them. For production upgrade rehearsals see
[DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md).
