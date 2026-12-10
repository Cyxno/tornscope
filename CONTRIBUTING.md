# Contributing to TornScope

Thanks for your interest. TornScope is a personal, self-hosted analytics project maintained by one person — issues and pull requests are welcome, and small, focused changes are easiest to review.

## Development setup

Requirements: Node.js ≥ 20.19, pnpm ≥ 10, Docker (for PostgreSQL/Redis), a reachable PostgreSQL 16 + Redis 7 pair (or the dev compose services).

```bash
pnpm install
cp .env.example .env        # fill DATABASE_URL, REDIS_URL, API_KEY_ENCRYPTION_KEY
docker compose up -d postgres redis   # or provide your own instances via the URLs above
pnpm db:migrate && pnpm db:generate

pnpm dev                    # tsc watch + api + worker + web concurrently
```

The app runs at http://localhost:5173 (`/api/*` proxies to the Fastify server on :3000). To explore without Torn credentials, seed the synthetic demo profile:

```bash
pnpm seed:demo
```

## Before opening a PR

Run the same gates CI runs:

```bash
pnpm verify   # lint + typecheck + svelte-check + tests + build + docker compose config
```

- Keep changes scoped: one concern per PR, no drive-by refactors.
- Follow the existing conventions (TypeScript strict, the workspace layout in the [README](README.md#technology), honest confidence labels for derived figures).
- Add or update tests for behavior changes (`pnpm test`, vitest). Pure analytics functions should stay pure.
- Never commit secrets: no API keys, webhook URLs, `.env` contents, or production data. Screenshots should use the demo profile.
- Do not bump versions or edit release notes unless your change *is* the release — releases follow [docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md).

## Reporting bugs and asking for help

Open a GitHub Issue with what you expected, what happened, your deployment shape (Docker images vs. source build, version, reverse proxy or not) and relevant log excerpts with secrets removed. For anything security-sensitive, see [SECURITY.md](SECURITY.md) instead of filing a public issue.

## License

By contributing, you agree your contributions are licensed under the project's [AGPL-3.0-only](LICENSE) license.
