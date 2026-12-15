# Runbook: GHCR private pull (AUD-55 / M-6)

## Symptom

`docker compose pull` fails with `denied` / `unauthorized` for
`ghcr.io/cyxno/tornscope-{api,worker,web}`, while the release exists in
GitHub Packages.

## Background

The runtime images are published to the GitHub Container Registry under the
`Cyxno` account (`tornscope-api`, `tornscope-worker`, `tornscope-web`).
If those packages are **private**, pulling requires an authenticated
registry session on the Docker host — anonymous pulls only work while the
packages are public. Compose selects the registry via
`TORNSCOPE_REGISTRY` (default `ghcr.io/cyxno`) in `.env`.

## Procedure

1. Create (or use) a GitHub Personal Access Token with **`read:packages`**
   scope only (fine-grained PAT: "Packages: Read-only"). Never commit it;
   it belongs in the Docker client's credential store on the host.
2. Log in on the Docker host — always into the **persistent secrets-backed
   config** (never the default `~/.docker`, whose restricted credential
   causes manifest 403s; see [../operations/GHCR-AUTHENTICATION.md](../operations/GHCR-AUTHENTICATION.md)):
   ```bash
   echo "$GHCR_PAT" | DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker \
     docker login ghcr.io -u Cyxno --password-stdin
   ```
   For headless/non-interactive hosts prefer a credential helper
   (`credStore` in that same config file) over plaintext `auths`.
   Deploy scripts select this config themselves via
   `scripts/lib/ghcr-docker-env.sh`; manual compose work must export
   `DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker` first.
3. Verify:
   ```bash
   DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker \
     docker manifest inspect ghcr.io/cyxno/tornscope-api:<TORNSCOPE_VERSION> >/dev/null \
     && echo pullable
   DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker docker compose pull
   ```
4. Pin the exact version in `.env` (`TORNSCOPE_VERSION=2.15.2` or newer
   released) — floating `latest`/`2.15.x` tags only move once all three
   images of a release exist; pinning by exact tag (and, for strict
   operators, by the digest recorded in the publish run summary) is the
   supported rollback unit. See [REVERSE-PROXY / deployment notes](../HOSTED-DEPLOYMENT.md).

## Troubleshooting

- `denied: requested access to the resource is denied` → not logged in, or
  the token lacks `read:packages`, or the token's owner cannot read the
  package (org SSO/authorization: approve the token for the org).
- `manifest unknown` → wrong tag (version not published yet — check the
  publish-images run completed for all three images) or wrong
  `TORNSCOPE_REGISTRY`.
- Token expiry breaks future pulls only; already-pulled local images keep
  working. Rotate the PAT before expiry, or it becomes an outage at the
  next update (see [redis-loss-recovery.md](redis-loss-recovery.md) if a
  forced re-pull coincides with data loss — always pull BEFORE recreating
  containers).
