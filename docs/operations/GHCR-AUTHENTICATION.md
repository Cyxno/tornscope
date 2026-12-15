# GHCR Authentication (host deployments)

How TornScope host deployments authenticate to GitHub Container Registry
(`ghcr.io`), and why that selection is explicit in every deploy script.

## Why the default Docker config caused 403s

Docker reads credentials from `$DOCKER_CONFIG/config.json`, defaulting to
`~/.docker/config.json`. On the production host (`homeserver`) that default
file holds a **restricted PAT without packages scope**
(`gist, read:org, repo, workflow`). GHCR still issues a token for it —
the token exchange succeeds — but manifest requests are then denied
(**403**) for every package, including older releases. The working
credential (PAT with `read:packages`) lives in the persistent secrets
config instead. Nothing was wrong with GHCR, the packages, or the
images; the wrong config was simply being selected.

## Authoritative configuration

| Item | Value |
|---|---|
| Directory | `/mnt/cache/appdata/.secrets/ghcr-docker` (mode `700`, root) |
| File | `/mnt/cache/appdata/.secrets/ghcr-docker/config.json` (mode `600`, root) |
| Selection | `DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker` |

`/root/.docker/config.json` must remain **untouched**: it holds a
separate, deliberately restricted token used by other host tooling.
Never copy the GHCR credential into it, and never copy it anywhere else.

## How deploy scripts select it

`scripts/lib/ghcr-docker-env.sh` provides `ts_select_ghcr_docker_config`.
Every host-side deploy/maintenance script sources it and calls the
function **before its first Docker registry operation**:

```bash
source scripts/lib/ghcr-docker-env.sh
ts_select_ghcr_docker_config || exit 1
```

Selection rules:

- `TS_GHCR_DOCKER_CONFIG` set (tests/dev): that directory must contain a
  readable `config.json`, otherwise the script aborts.
- Production host (`/mnt/cache/appdata/.secrets` exists): the persistent
  path above must exist and be readable, otherwise the script aborts
  with a clear error. **There is no fallback to `~/.docker`.**
- Anywhere else (dev laptop, CI): no-op; Docker's own selection applies.
  GitHub Actions keeps using `GITHUB_TOKEN` package access — host
  credentials are never injected into CI.

The identical helper is installed on the host at
`/mnt/cache/appdata/tornscope/scripts/ghcr-docker-env.sh` for manual
host-side compose work in `/mnt/cache/appdata/tornscope/compose`:
`source` it (or simply `export DOCKER_CONFIG=...`) before manual
`docker compose pull/up` commands there.

Scripts using the shared selection: `deploy-prod.sh`, `deploy-dev.sh`,
`rehearse-prod-upgrade.sh`, `release-preflight.sh`,
`preflight-postgres-path.sh`. CI workflows are intentionally unchanged.

## Validating GHCR access safely

```bash
export DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker
docker manifest inspect ghcr.io/cyxno/tornscope-api:2.16.0 >/dev/null && echo OK
docker pull ghcr.io/cyxno/tornscope-api:2.16.0   # only when needed
```

Never print the config file or any credential. Token-exchange checks
should print only HTTP status codes and token-presence booleans.

## Troubleshooting 401/403

1. Confirm selection first:
   `bash -c 'source scripts/lib/ghcr-docker-env.sh; ts_select_ghcr_docker_config; echo $DOCKER_CONFIG'`
   must print `/mnt/cache/appdata/.secrets/ghcr-docker` on the host.
2. **403 with a successful token exchange** ⇒ the credential lacks
   package access (the original failure mode). Check the config being
   used — almost certainly `~/.docker` was selected instead.
3. **401** ⇒ credential missing, malformed or revoked. Re-check file
   existence/permissions (`600` file, `700` directories, readable by the
   executing user) before assuming token problems.
4. Anonymous manifest requests must fail (packages are private) — a 401
   without auth is expected and not an outage.

## Refreshing the PAT manually (operator only)

1. Create a classic PAT (or fine-grained equivalent) for the account that
   owns the packages, with at least **`read:packages`** (classic) —
   `write:packages` only if the host must also push. Authorize SSO if the
   owning org requires it.
2. Update the file **on the host**, without letting the token touch chat,
   logs or shell history, e.g. interactively:
   `DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker docker login ghcr.io`
   (Docker writes `config.json` itself with correct structure; then
   re-tighten permissions: file `600`, directories `700`, owner `root`.)
   Alternatively write the JSON directly with `install -m 600` from a
   securely transferred file — never via echo/chat.
3. Verify without printing anything sensitive:
   `DOCKER_CONFIG=/mnt/cache/appdata/.secrets/ghcr-docker docker manifest inspect ghcr.io/cyxno/tornscope-api:2.16.0`
   must succeed, for a current and a previous release tag.
4. Re-run `bash scripts/tests/test-ghcr-docker-env.sh` from a repo
   checkout (uses only dummy configs and a mock docker).

## Verifying scheduled/manual jobs

- Repo scripts: grep for `ts_select_ghcr_docker_config` — every host-side
  deploy entry point must call it before its first docker command.
- Cron/systemd/user-scripts on the host: they inherit the caller's
  environment, so `DOCKER_CONFIG` must be set inside the job itself
  (export it, or source the host helper) — a login-shell profile export
  does not reach cron. There are currently no TornScope cron entries;
  the manual compose workflow is the path the host helper covers.
