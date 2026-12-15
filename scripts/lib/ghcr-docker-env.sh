# shellcheck shell=bash
# TornScope GHCR Docker configuration selection.
#
# Why this exists (2026-12 GHCR incident): on the production host the
# DEFAULT Docker config (/root/.docker/config.json) holds a restricted PAT
# without packages scope, so image pulls fail with manifest 403. The
# working, persistent host credential lives at
# /mnt/cache/appdata/.secrets/ghcr-docker/config.json (600, dirs 700).
# Deployment scripts source this helper and call ts_select_ghcr_docker_config
# BEFORE their first Docker registry operation so DOCKER_CONFIG always
# points at the persistent configuration — never silently at ~/.docker.
#
# Behavior:
#   * TS_GHCR_DOCKER_CONFIG set (tests/dev): that path MUST contain a
#     readable config.json, else fail. This is the controlled override.
#   * Production host (secrets root exists; default
#     /mnt/cache/appdata/.secrets, overridable via TS_GHCR_SECRETS_ROOT
#     for tests): <root>/ghcr-docker MUST exist and be readable, else
#     fail early. No fallback — an inherited wrong DOCKER_CONFIG is
#     always overwritten in this branch.
#   * Anywhere else (dev laptop, CI): no-op; Docker's own config selection
#     is left alone (CI uses GITHUB_TOKEN package access, not host files).
#
# The helper never reads, prints or copies credential contents. It only
# checks existence/readability and exports DOCKER_CONFIG for child
# processes. See docs/operations/GHCR-AUTHENTICATION.md.
ts_select_ghcr_docker_config() {
  local secrets_root="${TS_GHCR_SECRETS_ROOT:-/mnt/cache/appdata/.secrets}"
  local candidate="${TS_GHCR_DOCKER_CONFIG:-$secrets_root/ghcr-docker}"
  if [[ -n "${TS_GHCR_DOCKER_CONFIG:-}" ]]; then
    if [[ ! -d "$candidate" || ! -f "$candidate/config.json" || ! -r "$candidate/config.json" ]]; then
      printf 'ts-ghcr-docker-env: TS_GHCR_DOCKER_CONFIG=%s has no readable config.json — aborting (no fallback to ~/.docker).\n' "$candidate" >&2
      return 1
    fi
  elif [[ -d "$secrets_root" ]]; then
    if [[ ! -f "$candidate/config.json" || ! -r "$candidate/config.json" ]]; then
      printf 'ts-ghcr-docker-env: production GHCR config missing/unreadable at %s/config.json — aborting (no fallback to ~/.docker).\n' "$candidate" >&2
      return 1
    fi
  else
    return 0
  fi
  export DOCKER_CONFIG="$candidate"
}
