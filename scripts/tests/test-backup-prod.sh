#!/usr/bin/env bash
# backup-prod.sh test (AUD-55), following test-ghcr-docker-env.sh style.
#
# Proves, with a mock `docker` first on PATH (no real daemon, no real
# pg_dump):
#   1. --dry-run prints the exact docker/cp/sha256/rm commands it WOULD
#      run, invokes docker zero times, and creates/deletes nothing.
#   2. A real run (mock docker emits a fake dump) creates the
#      pre-<stamp> directory with dump + SHA256SUMS + compose/.env
#      copies, and retention deletes ONLY a pre-* directory that is
#      both beyond the keep count AND older than the day threshold.
#   3. Invalid retention config fails before any docker invocation.
set -uo pipefail

cd "$(dirname "$0")/../.." || exit 1

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<'MOCK'
#!/usr/bin/env bash
printf 'MOCK-DOCKER ARGS=%s\n' "$*" >> "$MOCK_LOG"
case " $* " in
  *" pg_dump "*)
    printf -- '-- tornscope fake dump\nCREATE TABLE t (id int);\n'
    ;;
esac
MOCK
chmod +x "$TMP/bin/docker"
export MOCK_LOG="$TMP/mock.log"
: > "$MOCK_LOG"

failures=0
note() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; failures=$((failures + 1)); }

echo 'services: {}' > "$TMP/docker-compose.unraid.yml"
printf 'POSTGRES_PASSWORD=fake\n' > "$TMP/.env"
chmod 640 "$TMP/.env"

run_backup() {
  # $1 = backup root, rest = extra script args; env knobs via caller's env.
  BACKUP_ROOT="$1" COMPOSE_FILE="$TMP/docker-compose.unraid.yml" ENV_FILE="$TMP/.env" \
  PATH="$TMP/bin:$PATH" bash scripts/backup-prod.sh "${@:2}"
}

# ---- 1. Dry-run: prints commands, runs nothing, changes nothing --------
DRY_ROOT="$TMP/dry-backups"
mkdir -p "$DRY_ROOT/pre-20261214-000000" "$DRY_ROOT/pre-20261201-000000" "$DRY_ROOT/pre-keepme"
touch -d '1 day ago' "$DRY_ROOT/pre-20261214-000000"
touch -d '40 days ago' "$DRY_ROOT/pre-20261201-000000" "$DRY_ROOT/pre-keepme"
: > "$MOCK_LOG"
RETAIN_COUNT=2 RETAIN_DAYS=30 run_backup "$DRY_ROOT" --dry-run >"$TMP/dry.out" 2>&1
rc=$?
checks=0
grep -q '\[dry-run\] docker compose -f .* exec -T postgres pg_dump -U tornscope -d tornscope' "$TMP/dry.out" && checks=$((checks+1))
grep -q '\[dry-run\] cp -p .*\.env' "$TMP/dry.out" && checks=$((checks+1))
grep -q 'sha256sum .* > SHA256SUMS' "$TMP/dry.out" && checks=$((checks+1))
grep -q '\[dry-run\] rm -rf -- .*pre-20261201-000000' "$TMP/dry.out" && checks=$((checks+1))
new_dirs=$(find "$DRY_ROOT" -maxdepth 1 -type d -name 'pre-*' | wc -l | tr -d ' ')
ok=1
[[ $rc -eq 0 && $checks -eq 4 && ! -s "$MOCK_LOG" && "$new_dirs" -eq 3 \
   && -d "$DRY_ROOT/pre-20261201-000000" && -d "$DRY_ROOT/pre-keepme" ]] || ok=0
grep -q 'rm -rf -- .*pre-20261214-000000' "$TMP/dry.out" && ok=0
grep -q 'rm -rf -- .*pre-keepme' "$TMP/dry.out" && ok=0
if [[ $ok -eq 1 ]]; then
  note "dry-run prints pg_dump/cp/sha256/rm plan, invokes no docker, changes nothing"
else
  bad "dry-run behaviour (rc=$rc checks=$checks/4 dirs=$new_dirs mocklog=$(cat "$MOCK_LOG"))"; cat "$TMP/dry.out" >&2
fi

# ---- 2. Real run against mock docker + retention -----------------------
REAL_ROOT="$TMP/real-backups"
mkdir -p "$REAL_ROOT/pre-20260101-000000" "$REAL_ROOT/pre-20261213-120000" "$REAL_ROOT/pre-keepme"
touch -d '40 days ago' "$REAL_ROOT/pre-20260101-000000" "$REAL_ROOT/pre-keepme"
touch -d '2 days ago' "$REAL_ROOT/pre-20261213-120000"
: > "$MOCK_LOG"
before_dirs=$(find "$REAL_ROOT" -maxdepth 1 -type d -name 'pre-*' | sort)
RETAIN_COUNT=1 RETAIN_DAYS=30 run_backup "$REAL_ROOT" >"$TMP/real.out" 2>&1
rc=$?
new_dir=$(find "$REAL_ROOT" -maxdepth 1 -type d -name 'pre-*' | sort | grep -v -F -x "$before_dirs" | head -1)
if [[ $rc -eq 0 && -n "$new_dir" && -d "$new_dir" ]] \
   && grep -q 'pg_dump' "$MOCK_LOG" \
   && [[ -f "$new_dir/docker-compose.unraid.yml" && -f "$new_dir/.env" && -f "$new_dir/SHA256SUMS" ]] \
   && (cd "$new_dir" && sha256sum -c SHA256SUMS >/dev/null) \
   && gunzip -c "$new_dir"/*.sql.gz | grep -q 'fake dump' \
   && [[ ! -e "$REAL_ROOT/pre-20260101-000000" && -d "$REAL_ROOT/pre-20261213-120000" && -d "$REAL_ROOT/pre-keepme" ]]; then
  note "real run (mock docker) creates verified backup; retention deletes only beyond-count AND old pre-* dir"
else
  bad "real run / retention (rc=$rc new_dir='$new_dir')"; cat "$TMP/real.out" >&2; cat "$MOCK_LOG" >&2; ls -la "$REAL_ROOT" >&2
fi

# ---- 3. Invalid retention config fails before docker --------------------
: > "$MOCK_LOG"
RETAIN_COUNT=abc run_backup "$TMP/real-backups" >"$TMP/bad.out" 2>&1
rc=$?
if [[ $rc -ne 0 && ! -s "$MOCK_LOG" ]] && grep -q 'RETAIN_COUNT must be' "$TMP/bad.out"; then
  note "invalid RETAIN_COUNT aborts before any docker invocation"
else
  bad "invalid RETAIN_COUNT handling (rc=$rc)"; cat "$TMP/bad.out" >&2
fi

if [[ $failures -ne 0 ]]; then
  echo "test-backup-prod: $failures FAILURES" >&2
  exit 1
fi
echo "test-backup-prod: ALL PASS"
