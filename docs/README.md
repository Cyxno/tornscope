# Documentation index

Start with the [README](../README.md) (quick start, deployment, configuration essentials), then dive in here. Historical audits and migration reports are preserved as evidence — they describe the state at their time and may reference superseded designs.

## Getting started & installation

- [Configuration reference](CONFIGURATION.md) — every environment variable, annotated.
- [Environments: production-only runtime](ENVIRONMENTS.md)
- [Hosted deployment guide](HOSTED-DEPLOYMENT.md)
- [Public deployment checklist](production-checklist.md)

## Configuration & operations

- [Reverse proxy / HTTPS deployment](REVERSE-PROXY.md) — origins, forwarded headers, client-IP resolution.
- [Hosted security](HOSTED-SECURITY.md)
- [Backup & restore](BACKUP.md)
- [Database migrations: rules, release strategy and the upgrade rehearsal](DATABASE-MIGRATIONS.md)
- [Sync reliability & incident visibility](SYNC-RELIABILITY.md)
- [Runbooks](runbooks/README.md) — DLQ/replay, Redis-loss recovery, wedged scheduler, GHCR private pull, master-key rotation, CHECK-migration rehearsal.
- [Architecture decisions (ADR)](adr/README.md) — retroactive records: expand-only migrations, shared queue factory, scheduler deadline/heartbeat, token default expiry.
- [PWA & iOS (home screen, notifications, service worker)](PWA-IOS.md)

## Architecture

- [TornScope 2.0 Architecture](2.0-ARCHITECTURE.md)
- [Torn API v2 — verified schema notes](torn-api-notes.md)
- [Appearance & theming architecture](APPEARANCE.md)
- [Test database lifecycle](TEST-DATABASE-LIFECYCLE.md)

## Features

- [Analytics](ANALYTICS.md) · [Economy analytics](ECONOMY-ANALYTICS.md) · [Progression & energy](PROGRESSION-ENERGY.md)
- [Proactive alerts](ALERTS.md) · [Notifications](NOTIFICATIONS.md) · [Daily summary](DAILY-SUMMARY.md)
- [Stocks](STOCKS.md) · [Merits](MERITS.md) · [Activity rewards](ACTIVITY-REWARDS.md)
- [Trading & Market Intelligence](TRADING.md) · [Trading Intelligence formulas & semantics (2.18.0)](TRADING-INTELLIGENCE.md)
- [Decision intelligence](DECISION-INTELLIGENCE.md) · [Decision intelligence — performance](DECISION-INTELLIGENCE-PERFORMANCE.md)
- [Data confidence](DATA-CONFIDENCE.md) · [Value coverage](VALUE-COVERAGE.md) · [Date & time handling](DATETIME.md)

## Companion

- [Install guide](COMPANION-INSTALL.md) — managers, instance install/update URL, pairing, HTTPS rules.
- [Architecture & security model](TRADING-COMPANION.md) — Core/modules, token scopes, update endpoint, test coverage.
- [Guided live test](COMPANION-LIVE-TEST.md) — real-manager / real-Torn.com checklist (fixtures run in CI; this proves the rest).
- [2.15.0 architecture audit](COMPANION-2.15.0-ARCHITECTURE-AUDIT.md) — Fase 0 inventory, blueprint and roadmap (evidence).

## Development & releases

- [Contributing](../CONTRIBUTING.md)
- [Release checklist](RELEASE-CHECKLIST.md)
- Latest release notes: [2.18.4 — AI Trading Analyst](RELEASE-NOTES-2.18.4.md) · [2.18.3 — Trading Signals & Backtesting](RELEASE-NOTES-2.18.3.md) · [2.18.2 — Portfolio Intelligence](RELEASE-NOTES-2.18.2.md) · [2.18.1 — Market Intelligence Expansion](RELEASE-NOTES-2.18.1.md) · [2.18.0 — Trading Intelligence Foundation](RELEASE-NOTES-2.18.0.md) · [2.17.0 — Reliability & Honest Sync Outcomes](RELEASE-NOTES-2.17.0.md) · [2.16.0 — Full Quality Remediation](RELEASE-NOTES-2.16.0.md) · [2.15.2 — Market Intelligence](RELEASE-NOTES-2.15.2.md) · [2.14.2 — Deal Finder](RELEASE-NOTES-2.14.2.md) · [2.14.1 — Market Intelligence](RELEASE-NOTES-2.14.1.md) · [2.14.0 — Trading Foundation](RELEASE-NOTES-2.14.0.md) · [2.13.3 — Quality, Notifications & Live UX](RELEASE-NOTES-2.13.3.md) · [2.13.2 — Live & Today](RELEASE-NOTES-2.13.2.md) · [2.13.1](RELEASE-NOTES-2.13.1.md) · [2.13.0 — Editorial Financial Intelligence](RELEASE-NOTES-2.13.0.md).
- All release notes follow the `RELEASE-NOTES-<version>.md` naming in this directory; the canonical history is [GitHub Releases](https://github.com/Cyxno/tornscope/releases) (and the in-app `/changelog`).

## Design history (evidence, preserved)

- [UI redesign 2.13 — Editorial Financial Intelligence](ui-redesign-2.13/README.md) — design system, navigation, route inventory, before/after evidence, and the [Live & Today](ui-redesign-2.13/live-today/README.md) compact-dashboard record.
- [UI refresh 2.12](ui-refresh-2.12/README.md)
- [Product finish issues](PRODUCT-FINISH-ISSUES.md) · [Content & style](CONTENT-STYLE.md) · [UI design](UI-DESIGN.md) · [Roadmap](ROADMAP.md)
- [RC QA](RC-QA.md) · [Semantic audit 2.0](SEMANTIC-AUDIT-2.0.md)

Images used by the README live in [`images/`](images/).
