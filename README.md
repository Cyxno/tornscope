# TornScope

### Play Torn. Track everything. Understand your progress.

TornScope is a personal historical analytics platform for Torn players. It transforms account history into meaningful insights about wealth, progression, combat, activity and long-term development — collecting continuously from day one, because Torn's own API only ever shows the present.

[![Release](https://img.shields.io/github/v/release/Cyxno/tornscope?label=release&color=c9a24b)](https://github.com/Cyxno/tornscope/releases/tag/v2.18.11)
[![CI](https://github.com/Cyxno/tornscope/actions/workflows/ci.yml/badge.svg)](https://github.com/Cyxno/tornscope/actions/workflows/ci.yml)
[![Docker images on GHCR](https://img.shields.io/badge/images-ghcr.io%2Fcyxno-2088FF)](https://github.com/Cyxno?tab=packages&repo_name=tornscope)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

**[Try the live instance →](https://tornscope.cyxno.eu)** · **[Quick start](#quick-start)** · **[Features](#features)** · **[Screenshots](#screenshots)** · **[Documentation](docs/README.md)**

![TornScope Overview — Paper edition](docs/images/overview-paper.webp)

*Overview in the Paper edition. Current production release: **2.18.11** — [release notes](https://github.com/Cyxno/tornscope/releases/tag/v2.18.11). Screenshots show TornScope's synthetic demo profile; no real account data.*

## Why historical analytics?

Torn's API shows the *present*. It cannot reconstruct your financial history, training patterns or net-worth trend — and Torn's log retention is limited, so some history can never be recovered later. TornScope's worker therefore collects continuously and stores everything Torn cannot give back: **events** (drug use, flights, purchases, money movements) and **snapshots** (net worth, personal stats, bars), append-only and deduplicated in PostgreSQL from your very first sync.

Every figure carries an honest confidence label — exact, derived, estimated or inferred — and unavailable data renders as "—", never as a fake zero. Cash moving into items, stocks or the bank is an asset conversion, never a loss.

## Screenshots

TornScope's identity is **Editorial Financial Intelligence**: a warm-paper edition with serif display type and gold rules, and a deep-ink edition with the same furniture. A masthead, a live strip and five desks — Finance, Character, Play, Record, System — carry the whole product.

| Economy — Ink edition | Progression — Paper edition |
| --- | --- |
| <img src="docs/images/economy-ink.webp" alt="Economy" width="640"> | <img src="docs/images/progression-paper.webp" alt="Progression" width="640"> |
| *Financial analytics: net worth, economic effect, conversions and cash movement, kept apart.* | *Historical development: battlestat growth and training sessions, every figure labeled.* |

| Combat — Ink edition | Today — Paper edition |
| --- | --- |
| <img src="docs/images/combat-ink.webp" alt="Combat" width="640"> | <img src="docs/images/today-paper.webp" alt="Today" width="640"> |
| *Performance analytics from your attack record: results, respect and activity.* | *Live (since 2.13.3): the compact live operations dashboard — resources, cooldown ledger, travel. Now the default landing page.* |

| Today on mobile — Ink edition | Overview on mobile — Paper edition |
| --- | --- |
| <img src="docs/images/today-mobile-ink.webp" alt="Today on mobile" width="300"> | <img src="docs/images/overview-mobile-paper.webp" alt="Overview on mobile" width="300"> |
| *The whole live board at a glance, resources and cooldowns in the first viewport.* | *The editorial front page, composed for a phone.* |

## Features

- **Historical net-worth tracking** — official Torn net worth plus extended wealth, with then-and-now charts over any period.
- **Battlestat progression** — growth from hourly snapshots, training sessions inferred from energy flow, gain-per-energy against your own baselines.
- **Economy and investments** — four lenses over the same money (official result, economic effect, asset conversions, cash movement) with wallet reconciliation; stocks valued with benefits, yield and payback; merits ledger.
- **Combat analytics** — attack history from your combat record, outgoing and incoming, wins, respect and muggings.
- **Crimes and activity history** — crime analytics from your logs, plus activity, casino, hunting and rewards desks.
- **Records and insights** — goals with honest trend-based projections, insights and decision signals derived from your own history, all-time records.
- **Timeline and historical logs** — a unified chronological feed and a full log explorer with filters and CSV/JSON export.
- **Live resources and cooldown tracking** — Today shows bars with full-times, cooldowns, travel, bank maturity, education and Organized Crime as one compact dashboard; the same live state appears as a strip on every page.
- **Daily and weekly summaries** — the account record for any day or week, preserved below Today's live dashboard.
- **Alerts and notifications** — proactive alerts with provenance and episode semantics, an inbox with snooze and quiet hours that defer rather than drop, Discord delivery and Web Push (including iOS home-screen PWA).
- **TornScope Companion** — an optional read-only userscript overlay on Torn.com (Item Market, Bazaar, Trade) showing your TornScope reference prices, scores, targets and watchlist in context, paired with scoped, revocable tokens; installable from your own instance and updated through it. The Player HUD adds live bars, cooldowns, travel and upcoming timers on every Torn page.
- **Paper and Ink themes** — light and dark editorial editions, system sync, chart palettes, density and motion preferences.
- **Demo mode** — a synthetic profile with 180+ days of history to explore without an API key.

## How it works

```mermaid
flowchart LR
    TornAPI[Torn API v2]
    Worker[Worker / Scheduler]
    Redis[Redis / BullMQ]
    DB[(PostgreSQL)]
    Analytics[Analytics]
    API[Fastify API]
    Web[SvelteKit Web]

    TornAPI --> Worker
    Redis <--> Worker
    Worker --> DB
    DB --> Analytics
    Analytics --> API
    API --> Web
```

The worker pulls incrementally (per-resource schedules and cursors, respecting Torn's 100 req/min cap), normalizes raw logs into typed events, and stores everything idempotently. Analytics are pure functions over the stored history, so every figure is reproducible from the database.

## Quick start

**Linux / macOS:**

```bash
git clone https://github.com/Cyxno/tornscope.git tornscope && cd tornscope
cp .env.example .env

# Database password (hex: URL-safe, no quoting or encoding pitfalls)
sed -i.bak "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env && rm .env.bak

# API key encryption master key (32 bytes = 64 hex chars, AES-256-GCM)
sed -i.bak "s/^API_KEY_ENCRYPTION_KEY=.*/API_KEY_ENCRYPTION_KEY=$(openssl rand -hex 32)/" .env && rm .env.bak

docker compose pull
docker compose up -d
```

**Windows PowerShell** (5.1 or later):

```powershell
git clone https://github.com/Cyxno/tornscope.git tornscope
cd tornscope
Copy-Item .env.example .env

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$pgBytes  = [byte[]]::new(16); $rng.GetBytes($pgBytes)   # database password
$keyBytes = [byte[]]::new(32); $rng.GetBytes($keyBytes)  # AES-256 master key
$pgPassword = -join ($pgBytes  | ForEach-Object { $_.ToString("x2") })
$masterKey  = -join ($keyBytes | ForEach-Object { $_.ToString("x2") })

(Get-Content .env -Encoding UTF8) | ForEach-Object {
  $_ -replace '^POSTGRES_PASSWORD=.*$', "POSTGRES_PASSWORD=$pgPassword" -replace '^API_KEY_ENCRYPTION_KEY=.*$', "API_KEY_ENCRYPTION_KEY=$masterKey"
} | Set-Content .env -Encoding UTF8

docker compose pull
docker compose up -d
```

Both variants generate the two required secrets straight into `.env`. Then open **http://localhost:5173**, follow the welcome flow and paste your Torn API key. The worker starts collecting immediately — the first sync covers up to 180 days of available Torn history. Prefer compiling images yourself? `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build` uses the same Dockerfiles.

Full details: [Configuration](#configuration) · [docs/CONFIGURATION.md](docs/CONFIGURATION.md) · [docs/REVERSE-PROXY.md](docs/REVERSE-PROXY.md)

## Configuration

The annotated [.env.example](.env.example) is the reference; defaults work on localhost. The essentials:

| Variable | Purpose |
| --- | --- |
| `TORNSCOPE_VERSION` | Release to run (`.env.example` pins the current stable, 2.18.11) |
| `POSTGRES_PASSWORD` | Database password (**required**) |
| `API_KEY_ENCRYPTION_KEY` | 64-hex AES-256-GCM master key (**required**) |
| `DATABASE_URL` / `REDIS_URL` | PostgreSQL and Redis connection strings |
| `APP_BASE_URL` / `PUBLIC_BASE_URL` / `ORIGIN` / `ALLOWED_ORIGINS` | Origins — must match how users reach the instance (see reverse-proxy docs) |
| `TRUST_PROXY` / `CLIENT_IP_HEADER` / `CLIENT_IP_DEPTH` | Real client-IP resolution behind a proxy |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push (optional; generate with `npx web-push generate-vapid-keys`) |

## Deployment

Runtime is a single Docker Compose stack: `web`, `api` and `worker` from GHCR (`ghcr.io/cyxno/tornscope-web`, `-api`, `-worker`, multi-arch `linux/amd64` + `linux/arm64`), plus official `postgres:16-alpine` and `redis:7-alpine`. Data persists on named volumes: `postgres-data` (`/var/lib/postgresql/data`) and `redis-data` (`/data`, Redis AOF persistence with `--appendonly yes --appendfsync everysec`, RDB snapshots off — a Redis restart must not lose queued/delayed/repeat BullMQ jobs). Pin the exact version tag; floating tags (`2.13.x`, `latest`) only move once all three images of a release have published. If the GHCR packages are private, `docker compose pull` needs a registry login first — see [docs/runbooks/ghcr-private-pull.md](docs/runbooks/ghcr-private-pull.md).

```bash
# update: bump TORNSCOPE_VERSION in .env, then
docker compose pull
docker compose up -d
```

Migrations apply automatically on startup; your PostgreSQL volume (and with it, collected history) persists across updates. Back up the database **and** `.env` — losing `API_KEY_ENCRYPTION_KEY` means stored Torn API keys can no longer be decrypted. See [docs/BACKUP.md](docs/BACKUP.md) and the [Update procedure](#updating).

### Updating

```bash
git pull
# bump TORNSCOPE_VERSION in .env to the new release (or set `latest` to always track stable)
docker compose pull
docker compose up -d
docker compose exec postgres pg_dump -U tornscope tornscope | gzip > tornscope-$(date +%F).sql.gz   # backup first!
```

## Security & privacy

- API keys are validated against Torn, encrypted at rest with **AES-256-GCM**, decrypted only in the service that calls Torn, never sent to the browser or logged; only the last 4 characters are shown again.
- Profiles are isolated server-side; sessions use HttpOnly/Secure/SameSite cookies; inputs are Zod-validated; SQL is parameterized only.
- **Access model — read before exposing TornScope:** there is no instance-owner login. Anyone who can reach your instance can create an isolated profile. For a private instance, put access control in front of it (Tailscale/VPN, Cloudflare Access, Authelia/Authentik, reverse-proxy auth, or localhost-only binding). See [SECURITY.md](SECURITY.md).

## Technology

| Layer | Technology |
| --- | --- |
| Frontend | SvelteKit 2 · Svelte 5 · Tailwind CSS 4 · ECharts 6 |
| Backend | Fastify · TypeScript · Zod |
| Worker | BullMQ on Redis |
| Database | PostgreSQL 16 · Prisma |
| Packaging | Docker Compose · GitHub Container Registry |

```
tornscope/
├── apps/
│   ├── web/          SvelteKit frontend (Editorial Financial Intelligence UI)
│   ├── api/          Fastify API + migration runtime
│   ├── companion/    TornScope Companion userscript (modular Core + Market module, single-file bundle)
│   └── worker/       BullMQ sync workers + scheduler + notification engine
├── packages/
│   ├── torn-api/     Torn API v2 client (rate limiter, retry, typed endpoints)
│   ├── database/     Prisma schema, repositories, normalizers, encryption, demo seed
│   ├── analytics/    Pure calculation functions (no I/O)
│   └── shared/       Branding, contracts, Torn constants
├── docker/           Production Dockerfiles (api, worker, web)
├── docs/             Documentation index: docs/README.md
└── docker-compose.yml
```

## Documentation

| Topic | Start here |
| --- | --- |
| Getting started | [Quick start](#quick-start) (above) · [Demo mode](#demo-mode) |
| Installation | This README · [docs/HOSTED-DEPLOYMENT.md](docs/HOSTED-DEPLOYMENT.md) |
| Configuration | [.env.example](.env.example) · [docs/CONFIGURATION.md](docs/CONFIGURATION.md) · [docs/ENVIRONMENTS.md](docs/ENVIRONMENTS.md) |
| Architecture | [docs/2.0-ARCHITECTURE.md](docs/2.0-ARCHITECTURE.md) · [docs/torn-api-notes.md](docs/torn-api-notes.md) |
| Features | [docs/ANALYTICS.md](docs/ANALYTICS.md) · [docs/ECONOMY-ANALYTICS.md](docs/ECONOMY-ANALYTICS.md) · [docs/TRADING.md](docs/TRADING.md) · [docs/TRADING-INTELLIGENCE.md](docs/TRADING-INTELLIGENCE.md) · [docs/RELEASE-NOTES-2.18.4.md](docs/RELEASE-NOTES-2.18.4.md) · [docs/APPEARANCE.md](docs/APPEARANCE.md) |
| Companion | [Install](docs/COMPANION-INSTALL.md) · [Architecture & security](docs/TRADING-COMPANION.md) · [Live test checklist](docs/COMPANION-LIVE-TEST.md) |
| Development | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Deployment | [docs/REVERSE-PROXY.md](docs/REVERSE-PROXY.md) · [docs/BACKUP.md](docs/BACKUP.md) · [docs/HOSTED-SECURITY.md](docs/HOSTED-SECURITY.md) |
| Changelog | [GitHub Releases](https://github.com/Cyxno/tornscope/releases) · [docs/RELEASE-NOTES-2.18.11.md](docs/RELEASE-NOTES-2.18.11.md) · [docs/RELEASE-NOTES-2.18.4.md](docs/RELEASE-NOTES-2.18.4.md) · [docs/RELEASE-NOTES-2.17.0.md](docs/RELEASE-NOTES-2.17.0.md) · in-app `/changelog` |
| Operations | [Runbooks](docs/runbooks/README.md) · [Sync reliability](docs/SYNC-RELIABILITY.md) · [Architecture decisions](docs/adr/README.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) |

The full index, including historical audits and migration reports, lives in [docs/README.md](docs/README.md).

## Demo mode

```bash
pnpm seed:demo
```

Seeds 180+ days of synthetic history for a dedicated demo profile (`source = 'demo'`, never calls Torn; re-running replaces demo data only). The [live instance](https://tornscope.cyxno.eu) offers the same demo profile — no API key required.

## Live instance

A live instance runs at **[https://tornscope.cyxno.eu](https://tornscope.cyxno.eu)**. Browse it with the demo profile, or connect your own Torn API key and start collecting your own history. Self-hosting is the intended path — the hosted instance is a convenience, not a guaranteed service.

## Development

```bash
pnpm install
cp .env.example .env        # fill DATABASE_URL, REDIS_URL, API_KEY_ENCRYPTION_KEY
docker compose up -d postgres redis
pnpm db:migrate && pnpm db:generate

pnpm dev        # tsc watch + api + worker + web (vite) concurrently
pnpm test       # vitest
pnpm typecheck  # strict TypeScript across all packages
pnpm check:web  # svelte-check
pnpm verify     # lint + typecheck + svelte-check + tests + build + compose config
```

Dev URL: http://localhost:5173 — `/api/*` is proxied to the Fastify server on :3000. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Known limitations

- **History starts when you start.** Torn's log retention is limited — events older than your first sync cannot be recovered.
- **Open access model** — no built-in instance login; restrict access externally for private instances (see [Security & privacy](#security--privacy)).
- **Single-node Compose** design; not horizontally scaled.
- Some figures are **estimated or inferred by nature** (travel profit, drug spend, training sessions) and are always labeled as such.
- **Web Push on iOS/iPadOS** requires installing TornScope as a home-screen PWA (iOS 16.4+).
- **Quiet hours defer, never bypass** — alerts inside a quiet window are delivered when it ends (or expire if no longer useful).
- Torn's **rate limits** (100 req/min) cap how fast history syncs; the initial sync takes a few minutes.

## Contact & support

Maintained by **Cyxno** — on Torn: [profiles.php?XID=1816206](https://www.torn.com/profiles.php?XID=1816206), or open a GitHub Issue for bugs and self-hosting questions.

## Disclaimer

TornScope is an independent community project — not operated, endorsed, or hosted by Torn. "Torn" and related marks belong to their respective owners.

## License

[AGPL-3.0-only](LICENSE)
