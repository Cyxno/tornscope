#!/usr/bin/env bash
# TornScope production backup (AUD-55): pg_dump of the production
# postgres container into a timestamped directory, together with
# copies of the compose file and the .env (the encryption key in .env
# is required to decrypt stored Torn API credentials after a restore),
# plus a SHA-256 checksum of the dump.
#
# Usage:
#   scripts/backup-prod.sh            # real backup + retention sweep
#   scripts/backup-prod.sh --dry-run  # print every command, change nothing
#
# Overrides (environment):
#   BACKUP_ROOT    (default /mnt/user/appdata/tornscope/backups)
#   COMPOSE_FILE   (default docker-compose.unraid.yml — the prod file
#                   scripts/deploy-prod.sh uses)
#   ENV_FILE       (default .env)
#   POSTGRES_USER  (default tornscope), POSTGRES_DB (default tornscope)
#   RETAIN_COUNT   (default 14 — always keep this many newest backups)
#   RETAIN_DAYS    (default 30 — a backup is only deleted when it is
#                   BOTH beyond RETAIN_COUNT AND older than this)
#
# Retention is deliberately conservative: only directories this script
# creates (pre-YYYYMMDD-HHMMSS) directly under BACKUP_ROOT are ever
# considered, and deletion requires both conditions above.
set -euo pipefail

cd "$(dirname "$0")/.."

# GHCR auth selection — persistent host Docker config, never silent
# ~/.docker fallback (docs/operations/GHCR-AUTHENTICATION.md). This only
# sets DOCKER_CONFIG for child processes; it runs no docker command.
source scripts/lib/ghcr-docker-env.sh
ts_select_ghcr_docker_config || exit 1

BACKUP_ROOT="${BACKUP_ROOT:-/mnt/user/appdata/tornscope/backups}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.unraid.yml}"
ENV_FILE="${ENV_FILE:-.env}"
POSTGRES_USER="${POSTGRES_USER:-tornscope}"
POSTGRES_DB="${POSTGRES_DB:-tornscope}"
RETAIN_COUNT="${RETAIN_COUNT:-14}"
RETAIN_DAYS="${RETAIN_DAYS:-30}"

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "backup-prod: ERROR: unknown argument '$arg' (only --dry-run is supported)" >&2; exit 1 ;;
  esac
done

die() { echo "backup-prod: ERROR: $*" >&2; exit 1; }

# Retention bounds must be plain non-negative integers before they are
# used in arithmetic or rm paths.
[[ "$RETAIN_COUNT" =~ ^[0-9]+$ ]] || die "RETAIN_COUNT must be a non-negative integer (got '$RETAIN_COUNT')."
[[ "$RETAIN_DAYS" =~ ^[0-9]+$ ]] || die "RETAIN_DAYS must be a non-negative integer (got '$RETAIN_DAYS')."
[[ "$BACKUP_ROOT" == /* ]] || die "BACKUP_ROOT must be an absolute path (got '$BACKUP_ROOT')."

[[ -f "$COMPOSE_FILE" ]] || die "compose file not found: $COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || die "env file not found: $ENV_FILE"

stamp="$(date +%Y%m%d-%H%M%S)"
dest="$BACKUP_ROOT/pre-$stamp"
dump_name="tornscope-$stamp.sql.gz"

# run <cmd...>: execute in real mode; in dry-run simulate only.
run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

if [[ -e "$dest" ]]; then
  die "backup destination already exists (same-second rerun?): $dest — refusing to overwrite."
fi

echo "==> TornScope production backup"
echo "    compose: $COMPOSE_FILE   env: $ENV_FILE"
echo "    target:  $dest/$dump_name"
[[ "$DRY_RUN" -eq 1 ]] && echo "    mode:    DRY-RUN (nothing will be executed or changed)"

# ---- Backup ------------------------------------------------------------
# mkdir -m 700 from the start: the .env copy below must never sit in a
# briefly world-readable directory (chmod backstop further down kept).
run mkdir -m 700 -p "$dest"

if [[ "$DRY_RUN" -eq 1 ]]; then
  printf '[dry-run] docker compose -f %q exec -T postgres pg_dump -U %q -d %q | gzip > %q\n' \
    "$COMPOSE_FILE" "$POSTGRES_USER" "$POSTGRES_DB" "$dest/$dump_name"
else
  # pipefail (set above) makes a pg_dump failure abort the backup.
  docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" | gzip > "$dest/$dump_name"
  [[ -s "$dest/$dump_name" ]] || die "dump is empty — backup aborted (partial file left for inspection): $dest/$dump_name"
fi

run cp -p "$COMPOSE_FILE" "$dest/"
run cp -p "$ENV_FILE" "$dest/.env"
if [[ "$DRY_RUN" -eq 0 ]]; then
  # The destination holds a .env copy (encryption key) — owner-only.
  chmod 700 "$dest"
  (cd "$dest" && sha256sum "$dump_name" > SHA256SUMS)
fi
if [[ "$DRY_RUN" -eq 1 ]]; then
  printf '[dry-run] (cd %q && sha256sum %q > SHA256SUMS)\n' "$dest" "$dump_name"
else
  echo "    sha256: $dest/SHA256SUMS"
fi

# ---- Retention (only own pre-<stamp> dirs; both conditions required) --
echo "==> Retention: keep newest $RETAIN_COUNT, delete only pre-* backups older than $RETAIN_DAYS days"
now="$(date +%s)"
idx=0
# In dry-run the prospective new backup would occupy slot 0.
[[ "$DRY_RUN" -eq 1 ]] && idx=1
shopt -s nullglob
candidates=()
for d in "$BACKUP_ROOT"/pre-*; do
  [[ -d "$d" ]] || continue
  candidates+=("$d")
done
# Newest first: the fixed-width stamp in the name sorts chronologically.
if [[ "${#candidates[@]}" -gt 0 ]]; then
  mapfile -t candidates < <(printf '%s\n' "${candidates[@]}" | sort -r)
fi
for dir in "${candidates[@]}"; do
  base="$(basename "$dir")"
  # Belt and braces: direct child of BACKUP_ROOT and this script's own
  # output pattern only — anything else is skipped, never deleted.
  case "$dir" in
    "$BACKUP_ROOT"/pre-*) ;;
    *) echo "    skip (outside BACKUP_ROOT/pre-*): $dir"; idx=$((idx + 1)); continue ;;
  esac
  if [[ ! "$base" =~ ^pre-[0-9]{8}-[0-9]{6}$ ]]; then
    echo "    skip (not a backup-prod directory): $dir"
    idx=$((idx + 1))
    continue
  fi
  if [[ "$idx" -lt "$RETAIN_COUNT" ]]; then
    idx=$((idx + 1))
    continue
  fi
  mtime="$(stat -c %Y -- "$dir")"
  age_days=$(( (now - mtime) / 86400 ))
  if [[ "$age_days" -gt "$RETAIN_DAYS" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      printf '[dry-run] rm -rf -- %q  (age %s days > %s, beyond newest %s)\n' "$dir" "$age_days" "$RETAIN_DAYS" "$RETAIN_COUNT"
    else
      echo "    deleting old backup: $dir (age ${age_days}d)"
      rm -rf -- "$dir"
    fi
  else
    echo "    keep (beyond newest $RETAIN_COUNT but only ${age_days}d old): $dir"
  fi
  idx=$((idx + 1))
done

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "==> DRY-RUN complete — nothing was executed or changed."
else
  echo "==> Backup complete: $dest/$dump_name"
fi
