#!/usr/bin/env bash
# TornScope production backup (AUD-55): pg_dump of the production
# postgres container into a timestamped directory, together with
# copies of the compose file and the .env (the encryption key in .env
# is required to decrypt stored Torn API credentials after a restore),
# plus a SHA-256 checksum of the dump.
#
# Usage:
#   scripts/backup-prod.sh            # real backup + verification + retention sweep
#   scripts/backup-prod.sh --dry-run  # print every command, change nothing
#   scripts/backup-prod.sh --verify <backup-dir>
#                                     # read-only integrity check of an existing
#                                     # backup (artifact, size, SHA-256 vs
#                                     # SHA256SUMS + backup.meta, gzip integrity)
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
#
# Scope (F-04): backed up = PostgreSQL logical dump (sql.gz), copies of
# the compose file and .env (the .env holds API_KEY_ENCRYPTION_KEY,
# required to decrypt stored Torn credentials after a restore), plus
# SHA256SUMS and backup.meta integrity metadata. Deliberately NOT backed
# up here: Redis data/AOF (BullMQ queues are transient — due syncs are
# re-enqueued by the scheduler after a loss; no collected history lives
# only in Redis), container filesystems/images (rebuildable from the
# compose file + registry images), and any other host appdata.
# Host-level tooling (e.g. Kopia on Unraid) is outside this script's
# scope and must not be relied on for TornScope database backups until
# its policy is verified to cover BACKUP_ROOT. Scheduling is
# intentionally NOT managed by this script — when/if an operator adds a
# schedule, --verify gives them a machine-checkable integrity gate
# (exit 0 = backup intact, exit 1 = problem found).
set -euo pipefail

cd "$(dirname "$0")/.."

die() { echo "backup-prod: ERROR: $*" >&2; exit 1; }

BACKUP_ROOT="${BACKUP_ROOT:-/mnt/user/appdata/tornscope/backups}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.unraid.yml}"
ENV_FILE="${ENV_FILE:-.env}"
POSTGRES_USER="${POSTGRES_USER:-tornscope}"
POSTGRES_DB="${POSTGRES_DB:-tornscope}"
RETAIN_COUNT="${RETAIN_COUNT:-14}"
RETAIN_DAYS="${RETAIN_DAYS:-30}"

[[ "$BACKUP_ROOT" == /* ]] || die "BACKUP_ROOT must be an absolute path (got '$BACKUP_ROOT')."

DRY_RUN=0
VERIFY_DIR=""
VERIFY_SET=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --verify)
      [[ $# -ge 2 ]] || die "--verify requires a backup directory argument."
      VERIFY_SET=1
      VERIFY_DIR="$2"
      shift 2
      ;;
    *) echo "backup-prod: ERROR: unknown argument '$1' (supported: --dry-run, --verify <dir>)" >&2; exit 1 ;;
  esac
done
# m9: an explicitly empty --verify argument must never fall through to a
# REAL backup — VERIFY_SET distinguishes "flag absent" from "flag empty".
[[ "$VERIFY_SET" -eq 0 || -n "$VERIFY_DIR" ]] || die "--verify requires a non-empty backup directory argument."
# --verify only reads; combining it with --dry-run would be a no-op mode.
[[ "$VERIFY_SET" -eq 0 || "$DRY_RUN" -eq 0 ]] || die "--verify cannot be combined with --dry-run (--verify is read-only by construction)."

# ---- Verification (F-04): shared by --verify and post-create checks ----
# backup.meta is parsed WITHOUT sourcing/eval (values are validated by
# shape below), so a tampered metadata file can never execute code.
verify_failures=0
verify_ok() { echo "verify: ok: $*"; }
verify_bad() { echo "verify: FAIL: $*" >&2; verify_failures=$((verify_failures + 1)); }

meta_get() { # meta_get <file> <key> -> value (first match) or empty
  awk -F= -v k="$2" '$1 == k { print substr($0, index($0, "=") + 1); exit }' "$1"
}

verify_backup_dir() { # verify_backup_dir <dir>; returns 0 only if ALL checks pass
  local dir="$1"
  verify_failures=0
  if [[ ! -d "$dir" ]]; then
    verify_bad "backup directory does not exist: $dir"
    return 1
  fi
  local dump_name="" meta_size="" meta_sha=""
  if [[ ! -f "$dir/backup.meta" ]]; then
    verify_bad "missing backup metadata (backup.meta) — legacy backup predating integrity metadata cannot be verified"
  else
    dump_name="$(meta_get "$dir/backup.meta" dump_name)"
    meta_size="$(meta_get "$dir/backup.meta" dump_size_bytes)"
    meta_sha="$(meta_get "$dir/backup.meta" dump_sha256)"
    # m8: artifact identity is part of the format — anything else (e.g.
    # ".env" renamed as the dump) is not a backup this script produced.
    if [[ ! "$dump_name" =~ ^tornscope-[0-9]{8}-[0-9]{6}\.sql\.gz$ ]]; then
      verify_bad "metadata dump_name missing or not a backup-prod artifact name: '$dump_name'"
      dump_name=""
    fi
    if [[ ! "$meta_size" =~ ^[0-9]+$ ]]; then
      verify_bad "metadata dump_size_bytes missing or invalid: '$meta_size'"
      meta_size=""
    fi
    if [[ ! "$meta_sha" =~ ^[0-9a-f]{64}$ ]]; then
      verify_bad "metadata dump_sha256 missing or invalid"
      meta_sha=""
    fi
  fi

  local dump_path=""
  if [[ -n "$dump_name" ]]; then
    dump_path="$dir/$dump_name"
    if [[ ! -f "$dump_path" ]]; then
      verify_bad "backup artifact missing: $dump_path"
      dump_path=""
    elif [[ -L "$dump_path" ]]; then
      # m8: never follow a symlinked artifact outside the backup dir.
      verify_bad "backup artifact is a symlink (refusing to follow): $dump_path"
      dump_path=""
    else
      local actual_size
      actual_size="$(stat -c %s -- "$dump_path")"
      if [[ "$actual_size" -eq 0 ]]; then
        verify_bad "backup artifact is empty: $dump_path"
      elif [[ -n "$meta_size" && "$actual_size" -ne "$meta_size" ]]; then
        verify_bad "size mismatch for $dump_name: metadata=$meta_size actual=$actual_size"
      else
        verify_ok "artifact present and non-empty: $dump_name ($actual_size bytes)"
      fi
      case "$dump_name" in
        *.gz)
          if gzip -t -- "$dump_path" 2>/dev/null; then
            verify_ok "gzip integrity ok: $dump_name"
          else
            verify_bad "gzip integrity check failed: $dump_name"
          fi
          ;;
      esac
      if [[ -n "$meta_sha" ]]; then
        local actual_sha
        actual_sha="$(sha256sum -- "$dump_path" | awk '{print $1}')"
        if [[ "$actual_sha" == "$meta_sha" ]]; then
          verify_ok "SHA-256 matches backup.meta: $dump_name"
        else
          verify_bad "SHA-256 mismatch vs backup.meta for $dump_name"
        fi
      fi
    fi
  fi

  # Companion files (m8): a scripted backup is only restorable with its
  # .env (credential-decryption key) and compose copy — a directory whose
  # dump hashes match but which lacks them is operationally incomplete.
  if [[ -L "$dir/.env" || ! -f "$dir/.env" ]]; then
    verify_bad "missing .env copy (required to decrypt stored credentials after restore)"
  fi
  if [[ -f "$dir/backup.meta" ]]; then
    local compose_name
    compose_name="$(meta_get "$dir/backup.meta" compose_file)"
    if [[ -z "$compose_name" || "$compose_name" == */* ]]; then
      verify_bad "metadata compose_file missing or invalid: '$compose_name'"
    elif [[ -L "$dir/$compose_name" || ! -f "$dir/$compose_name" ]]; then
      verify_bad "missing compose copy: $compose_name"
    fi
  fi

  if [[ ! -f "$dir/SHA256SUMS" ]]; then
    verify_bad "missing SHA256SUMS checksum file"
  elif [[ -n "$dump_name" ]] && ! awk -v f="$dump_name" 'NF { name = $2; sub(/^\*/, "", name); if (NF != 2 || name != f) bad = 1 } END { exit bad }' "$dir/SHA256SUMS"; then
    # m8: entries must be bare "<sha256>  <dump_name>" lines — an absolute
    # or relative path entry would turn sha256sum -c into a read oracle
    # for files outside the backup directory.
    verify_bad "SHA256SUMS entries are not bare '<sha256>  $dump_name' lines (path entries refused)"
  elif (cd "$dir" && sha256sum -c SHA256SUMS >/dev/null 2>&1); then
    verify_ok "SHA256SUMS verification ok"
  else
    verify_bad "SHA256SUMS verification failed (checksum mismatch or listed artifact missing)"
  fi

  [[ "$verify_failures" -eq 0 ]]
}

if [[ "$VERIFY_SET" -eq 1 ]]; then
  # Read-only mode: the target must be a direct child of BACKUP_ROOT
  # (the same boundary retention uses), so --verify can never be aimed
  # at arbitrary host paths. No docker, GHCR config or compose/env
  # prerequisites apply to verification.
  resolved_root="$(realpath -m -- "$BACKUP_ROOT")"
  resolved_dir="$(realpath -m -- "$VERIFY_DIR")"
  if [[ "$(dirname "$resolved_dir")" != "$resolved_root" ]]; then
    die "--verify target must be a direct child of BACKUP_ROOT ($resolved_root), got: $VERIFY_DIR"
  fi
  echo "==> Verifying backup: $resolved_dir"
  rc=0
  verify_backup_dir "$resolved_dir" || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    echo "==> VERIFY OK: $resolved_dir"
  else
    echo "==> VERIFY FAILED: $resolved_dir ($verify_failures check(s) failed)" >&2
  fi
  exit "$rc"
fi

# GHCR auth selection — persistent host Docker config, never silent
# ~/.docker fallback (docs/operations/GHCR-AUTHENTICATION.md). This only
# sets DOCKER_CONFIG for child processes; it runs no docker command.
source scripts/lib/ghcr-docker-env.sh
ts_select_ghcr_docker_config || exit 1

# Retention bounds must be plain non-negative integers before they are
# used in arithmetic or rm paths.
[[ "$RETAIN_COUNT" =~ ^[0-9]+$ ]] || die "RETAIN_COUNT must be a non-negative integer (got '$RETAIN_COUNT')."
[[ "$RETAIN_DAYS" =~ ^[0-9]+$ ]] || die "RETAIN_DAYS must be a non-negative integer (got '$RETAIN_DAYS')."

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
  # Integrity metadata (F-04): non-secret key=value facts that --verify
  # later checks the artifact against. Basenames only — never file
  # contents (the copied .env itself stays out of logs/metadata).
  dump_sha="$(awk '{print $1}' "$dest/SHA256SUMS")"
  dump_size="$(stat -c %s -- "$dest/$dump_name")"
  {
    printf 'format_version=1\n'
    printf 'created_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'dump_name=%s\n' "$dump_name"
    printf 'dump_size_bytes=%s\n' "$dump_size"
    printf 'dump_sha256=%s\n' "$dump_sha"
    printf 'compose_file=%s\n' "$(basename -- "$COMPOSE_FILE")"
    printf 'env_file=%s\n' "$(basename -- "$ENV_FILE")"
    printf 'postgres_db=%s\n' "$POSTGRES_DB"
  } > "$dest/backup.meta"
  chmod 600 "$dest/backup.meta"
  # A backup that does not verify is NOT a successful backup (F-04):
  # fail loudly here — retention below must not sweep on its behalf.
  # Files stay in place for inspection.
  verify_backup_dir "$dest" || die "post-backup verification FAILED for $dest — backup treated as unsuccessful (files left for inspection; retention not run)"
  echo "    verified: SHA-256 + metadata + gzip integrity OK"
fi
if [[ "$DRY_RUN" -eq 1 ]]; then
  printf '[dry-run] (cd %q && sha256sum %q > SHA256SUMS)\n' "$dest" "$dump_name"
  printf '[dry-run] write %q (format_version, created_at, dump_name, dump_size_bytes, dump_sha256, compose_file, env_file, postgres_db)\n' "$dest/backup.meta"
  printf '[dry-run] verify_backup_dir %q (SHA256SUMS + metadata + gzip; failure aborts before retention)\n' "$dest"
else
  echo "    sha256: $dest/SHA256SUMS"
  echo "    metadata: $dest/backup.meta"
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
