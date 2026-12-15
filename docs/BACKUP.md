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
scripts/backup-prod.sh             # real backup + retention sweep
```

A real run creates `/mnt/user/appdata/tornscope/backups/pre-<YYYYMMDD-HHMMSS>/`
containing:

| File | Why |
| --- | --- |
| `tornscope-<stamp>.sql.gz` | `pg_dump` of the production postgres container (`docker compose exec postgres`), gzipped |
| `SHA256SUMS` | `sha256sum` of the dump — verify before trusting a restore |
| copy of the compose file (`cp -p`) | the exact stack definition the dump was taken from |
| `.env` copy (`cp -p`) | the matching `API_KEY_ENCRYPTION_KEY` (see above); the directory is `chmod 700` |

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
after verifying `sha256sum -c SHA256SUMS` inside that directory and
using the bundled `.env`/compose copies.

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
