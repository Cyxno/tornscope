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

# ---- 4. F-04: --verify happy path + metadata from the real run ----------
verify_of() { # verify_of <root> <dir>; prints combined output, rc in $?
  BACKUP_ROOT="$1" PATH="$TMP/bin:$PATH" bash scripts/backup-prod.sh --verify "$2" 2>&1
}
newest_real="$(find "$REAL_ROOT" -maxdepth 1 -type d -name 'pre-[0-9]*' | sort | tail -1)"
ok=1
[[ -f "$newest_real/backup.meta" ]] || ok=0
grep -q '^dump_sha256=[0-9a-f]\{64\}$' "$newest_real/backup.meta" || ok=0
grep -q '^dump_size_bytes=[0-9][0-9]*$' "$newest_real/backup.meta" || ok=0
grep -q '^dump_name=tornscope-[0-9]\{8\}-[0-9]\{6\}\.sql\.gz$' "$newest_real/backup.meta" || ok=0
# Metadata must not leak secret VALUES from the env copy.
! grep -q 'fake' "$newest_real/backup.meta" || ok=0
: > "$MOCK_LOG"
out="$(verify_of "$REAL_ROOT" "$newest_real")"; rc=$?
[[ $rc -eq 0 ]] && grep -q 'VERIFY OK' <<<"$out" || ok=0
# Verification is read-only and docker-free: zero mock invocations.
[[ ! -s "$MOCK_LOG" ]] || ok=0
# Verification must not depend on compose/env files existing.
COMPOSE_FILE="$TMP/does-not-exist.yml" ENV_FILE="$TMP/does-not-exist.env" \
  BACKUP_ROOT="$REAL_ROOT" PATH="$TMP/bin:$PATH" bash scripts/backup-prod.sh --verify "$newest_real" >/dev/null 2>&1 || ok=0
if [[ $ok -eq 1 ]]; then
  note "--verify passes on a fresh backup (incl. backup.meta schema); docker-free and compose/env-independent"
else
  bad "--verify happy path (rc=$rc)"; echo "$out" >&2; ls -la "$newest_real" >&2
fi

# ---- 5. F-04: tamper detection -------------------------------------------
tamper_case() { # tamper_case <label> <root>; expects $ROOT/pre-tampered to FAIL verify
  local label="$1" root="$2"
  out="$(verify_of "$root" "$root/pre-tampered")"; rc=$?
  if [[ $rc -ne 0 ]] && grep -q 'FAIL' <<<"$out"; then
    note "tamper case detected: $label"
  else
    bad "tamper case NOT detected: $label (rc=$rc)"; echo "$out" >&2
  fi
}
TAMPER_ROOT="$TMP/tamper-backups"
mkdir -p "$TAMPER_ROOT"

# 5a. Appended byte -> size + SHA-256 mismatch.
cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
printf 'x' >> "$TAMPER_ROOT"/pre-tampered/*.sql.gz
tamper_case "appended byte (size+sha mismatch)" "$TAMPER_ROOT"

# 5b. Corrupted SHA256SUMS entry.
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
sed -i -E 's/^[0-9a-f]{64}/0000000000000000000000000000000000000000000000000000000000000000/' "$TAMPER_ROOT/pre-tampered/SHA256SUMS"
tamper_case "corrupted SHA256SUMS" "$TAMPER_ROOT"

# 5c. Missing metadata.
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
rm "$TAMPER_ROOT/pre-tampered/backup.meta"
tamper_case "missing backup.meta" "$TAMPER_ROOT"

# 5d. Missing artifact.
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
rm "$TAMPER_ROOT"/pre-tampered/*.sql.gz
tamper_case "missing artifact" "$TAMPER_ROOT"

# 5e. Empty artifact.
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
: > "$TAMPER_ROOT"/pre-tampered/*.sql.gz
tamper_case "empty artifact" "$TAMPER_ROOT"

# 5f. Legacy backup (pre-F-04 style: dump + copies only).
mkdir -p "$TAMPER_ROOT/pre-tampered"
printf -- '-- legacy dump\n' | gzip > "$TAMPER_ROOT/pre-tampered/tornscope-legacy.sql.gz"
tamper_case "legacy backup without checksum/metadata" "$TAMPER_ROOT"

# ---- 6. F-04: --verify boundary guards -----------------------------------
out="$(verify_of "$REAL_ROOT" "$TMP/outside/backup")"; rc=$?
if [[ $rc -ne 0 ]] && grep -q 'direct child of BACKUP_ROOT' <<<"$out"; then
  note "--verify rejects targets outside BACKUP_ROOT"
else
  bad "--verify outside-root guard (rc=$rc)"; echo "$out" >&2
fi

out="$(BACKUP_ROOT="$REAL_ROOT" PATH="$TMP/bin:$PATH" bash scripts/backup-prod.sh --verify "$newest_real" --dry-run 2>&1)"; rc=$?
if [[ $rc -ne 0 ]] && grep -q 'cannot be combined' <<<"$out"; then
  note "--verify + --dry-run combination rejected"
else
  bad "--verify/--dry-run combo guard (rc=$rc)"; echo "$out" >&2
fi

# ---- 7. F-04: dry-run shows metadata + verify plan, creates nothing ------
DRY2_ROOT="$TMP/dry2-backups"; mkdir -p "$DRY2_ROOT"
run_backup "$DRY2_ROOT" --dry-run >"$TMP/dry2.out" 2>&1; rc=$?
if [[ $rc -eq 0 ]] && grep -q 'backup.meta' "$TMP/dry2.out" && grep -q 'verify_backup_dir' "$TMP/dry2.out" \
   && [[ -z "$(find "$DRY2_ROOT" -mindepth 1 -print -quit)" ]]; then
  note "dry-run prints metadata + verification plan and creates nothing"
else
  bad "dry-run metadata/verify plan (rc=$rc)"; cat "$TMP/dry2.out" >&2
fi

# ---- 8. F-04 review (m8): identity/companion/symlink/path guards ---------
DUMP_NAME="$(basename "$(echo "$newest_real"/*.sql.gz)")"

# 8a. Missing .env copy -> FAIL (dump alone cannot restore credentials).
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
rm "$TAMPER_ROOT/pre-tampered/.env"
tamper_case "missing .env companion" "$TAMPER_ROOT"

# 8b. Crafted dump_name=.env with matching hashes -> FAIL (artifact identity).
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
ENV_SHA="$(sha256sum "$TAMPER_ROOT/pre-tampered/.env" | awk '{print $1}')"
ENV_SIZE="$(stat -c %s "$TAMPER_ROOT/pre-tampered/.env")"
sed -i -E "s/^dump_name=.*/dump_name=.env/; s/^dump_size_bytes=.*/dump_size_bytes=$ENV_SIZE/; s/^dump_sha256=.*/dump_sha256=$ENV_SHA/" "$TAMPER_ROOT/pre-tampered/backup.meta"
printf '%s  .env\n' "$ENV_SHA" > "$TAMPER_ROOT/pre-tampered/SHA256SUMS"
tamper_case "crafted dump_name=.env" "$TAMPER_ROOT"

# 8c. Symlinked artifact -> FAIL (never follow out of the backup dir).
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
rm "$TAMPER_ROOT/pre-tampered/$DUMP_NAME"
ln -s "$newest_real/$DUMP_NAME" "$TAMPER_ROOT/pre-tampered/$DUMP_NAME"
tamper_case "symlinked artifact" "$TAMPER_ROOT"

# 8d. SHA256SUMS with an absolute-path entry -> FAIL even though -c would pass.
rm -rf "$TAMPER_ROOT/pre-tampered"; cp -R "$newest_real" "$TAMPER_ROOT/pre-tampered"
sed -i -E "s|  .*|  $TAMPER_ROOT/pre-tampered/$DUMP_NAME|" "$TAMPER_ROOT/pre-tampered/SHA256SUMS"
tamper_case "SHA256SUMS absolute-path entry" "$TAMPER_ROOT"

# ---- 9. F-04 review (m9): --verify "" must never start a real backup ----
: > "$MOCK_LOG"
before_count="$(find "$REAL_ROOT" -maxdepth 1 -type d -name 'pre-*' | wc -l | tr -d ' ')"
out="$(BACKUP_ROOT="$REAL_ROOT" PATH="$TMP/bin:$PATH" bash scripts/backup-prod.sh --verify "" 2>&1)"; rc=$?
after_count="$(find "$REAL_ROOT" -maxdepth 1 -type d -name 'pre-*' | wc -l | tr -d ' ')"
if [[ $rc -ne 0 ]] && grep -q 'non-empty backup directory' <<<"$out" && [[ ! -s "$MOCK_LOG" && "$before_count" == "$after_count" ]]; then
  note "--verify \"\" rejected; no backup started, docker untouched"
else
  bad "--verify \"\" guard (rc=$rc dirs $before_count->$after_count)"; echo "$out" >&2
fi

# ---- 10. F-04 review (n3): post-create verification failure blocks retention ----
mkdir -p "$TMP/bin2"
REAL_SHA256SUM="$(command -v sha256sum)"
cat > "$TMP/bin2/sha256sum" <<MOCK
#!/usr/bin/env bash
for a in "\$@"; do [[ \$a == "-c" ]] && exit 1; done
exec $REAL_SHA256SUM "\$@"
MOCK
chmod +x "$TMP/bin2/sha256sum"
BLOCK_ROOT="$TMP/block-backups"; mkdir -p "$BLOCK_ROOT/pre-20260101-000000"
touch -d '40 days ago' "$BLOCK_ROOT/pre-20260101-000000"
RETAIN_COUNT=1 RETAIN_DAYS=30 BACKUP_ROOT="$BLOCK_ROOT" COMPOSE_FILE="$TMP/docker-compose.unraid.yml" ENV_FILE="$TMP/.env" \
  PATH="$TMP/bin2:$TMP/bin:$PATH" bash scripts/backup-prod.sh >"$TMP/block.out" 2>&1; rc=$?
if [[ $rc -ne 0 ]] && grep -q 'post-backup verification FAILED' "$TMP/block.out" && [[ -d "$BLOCK_ROOT/pre-20260101-000000" ]]; then
  note "post-create verification failure aborts backup and blocks retention sweep"
else
  bad "post-create verification gate (rc=$rc)"; cat "$TMP/block.out" >&2
fi

if [[ $failures -ne 0 ]]; then
  echo "test-backup-prod: $failures FAILURES" >&2
  exit 1
fi
echo "test-backup-prod: ALL PASS"
