#!/usr/bin/env bash
# GHCR Docker config selection test (docs/operations/GHCR-AUTHENTICATION.md).
#
# Proves, without touching real credentials or a real Docker daemon:
#   1. scripts/lib/ghcr-docker-env.sh selects $DOCKER_CONFIG before any
#      docker invocation, and child processes inherit it.
#   2. An unavailable config (controlled TS_GHCR_DOCKER_CONFIG override)
#      fails BEFORE any docker command runs — no silent fallback to ~/.docker.
#   3. deploy-prod.sh aborts via the same rule before its git guards.
# A mock `docker` first on PATH records the environment it inherits.
set -uo pipefail

cd "$(dirname "$0")/../.." || exit 1

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/fake-docker-config"
# Dummy config: the helper checks existence/readability only; contents are
# never read by the helper and contain no real credential.
printf '{"auths":{}}\n' > "$TMP/fake-docker-config/config.json"
cat > "$TMP/bin/docker" <<'MOCK'
#!/usr/bin/env bash
printf 'MOCK-DOCKER DOCKER_CONFIG=%s ARGS=%s\n' "${DOCKER_CONFIG:-<unset>}" "$*" >> "$MOCK_LOG"
MOCK
chmod +x "$TMP/bin/docker"
export MOCK_LOG="$TMP/mock.log"
: > "$MOCK_LOG"

failures=0
note() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; failures=$((failures + 1)); }

# 1. Positive: valid override is selected and inherited by the docker child.
TS_GHCR_DOCKER_CONFIG="$TMP/fake-docker-config" PATH="$TMP/bin:$PATH" \
  bash -c 'source scripts/lib/ghcr-docker-env.sh; ts_select_ghcr_docker_config; docker compose version' \
  >"$TMP/pos.out" 2>&1
rc=$?
if [[ $rc -eq 0 ]] && grep -q "MOCK-DOCKER DOCKER_CONFIG=$TMP/fake-docker-config" "$MOCK_LOG"; then
  note "valid override selects DOCKER_CONFIG and child inherits it"
else
  bad "valid override selection/inheritance (rc=$rc)"; cat "$TMP/pos.out" >&2
fi

# 2. Negative: unavailable override fails closed; no docker invocation at all.
#    (Callers use the documented `ts_select_ghcr_docker_config || exit 1`.)
: > "$MOCK_LOG"
TS_GHCR_DOCKER_CONFIG="$TMP/does-not-exist" PATH="$TMP/bin:$PATH" \
  bash -c 'source scripts/lib/ghcr-docker-env.sh; ts_select_ghcr_docker_config || exit 1; docker compose version' \
  >"$TMP/neg.out" 2>&1
rc=$?
if [[ $rc -ne 0 ]] && [[ ! -s "$MOCK_LOG" ]] && grep -q "no fallback" "$TMP/neg.out"; then
  note "unavailable override fails before any docker invocation (no fallback)"
else
  bad "unavailable override handling (rc=$rc, mock-log bytes=$(wc -c < "$MOCK_LOG"))"; cat "$TMP/neg.out" >&2
fi

# 3. Integration: deploy-prod.sh aborts via the helper before its git guards
#    (and therefore before any docker operation).
: > "$MOCK_LOG"
TS_GHCR_DOCKER_CONFIG="$TMP/does-not-exist" PATH="$TMP/bin:$PATH" \
  bash scripts/deploy-prod.sh >"$TMP/prod.out" 2>&1
rc=$?
if [[ $rc -ne 0 ]] && grep -q "ts-ghcr-docker-env:" "$TMP/prod.out" && [[ ! -s "$MOCK_LOG" ]]; then
  note "deploy-prod.sh fails early on unavailable GHCR config, docker untouched"
else
  bad "deploy-prod.sh early-fail integration (rc=$rc)"; cat "$TMP/prod.out" >&2
fi

if [[ $failures -ne 0 ]]; then
  echo "test-ghcr-docker-env: $failures FAILURES" >&2
  exit 1
fi
echo "test-ghcr-docker-env: ALL PASS"
