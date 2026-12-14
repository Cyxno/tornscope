# Changelog

All notable releases. The structured in-app changelog lives in
`apps/web/src/lib/changelog.ts`; full release notes per version live in
`docs/RELEASE-NOTES-<version>.md` (release bundles under `docs/releases/`).

## 2.16.0 — Full Quality Remediation

Closes the 58-finding 2.15.2 quality audit (44 PASS, 14 PARTIAL with
documented non-critical limitations, 0 FAIL).

- **Fixed:** trading math can no longer present a negative cost basis as
  known; future-dated journal entries rejected; replay is exact BigInt
  with safe-range withdrawal to unknown.
- **Fixed:** Market Overview movers re-gated to priced/fresh/distinct-day
  evidence; truncation and score caps disclosed; stale-price valuation
  gated (where observations exist).
- **Improved:** every read path bounded with disclosure
  (`analysisTruncated`, window labels); Deal Finder scan cached 60s.
- **Fixed:** one shared queue factory (retries on manual jobs), dead-letter
  counting in system health, scheduler hard deadline with honest
  heartbeat, claim CAS, abort checkpoints for zombie handlers.
- **Technical:** migration 41 adds 17 CHECK constraints (expand-only,
  rehearsed on a production copy, rollback-safe without DB restore);
  snapshot retention (default 730d); batched ingest.
- **Fixed (security):** production dependency audit clean; companion
  tokens expire after 90 days by default; Actions SHA-pinned,
  least-privilege CI; Redis persists (AOF + volume); migrator non-root.
- **Improved:** web fetch timeouts + abort wiring, keyboard item picker,
  serialized toggles, a11y basics; Companion cross-tab pairing safety,
  body-swap lifecycle survival, cap disclosure. Live Tampermonkey
  validation remains a manual step.

Full notes: [docs/releases/2.16.0/RELEASE-NOTES.md](docs/releases/2.16.0/RELEASE-NOTES.md) ·
[docs/RELEASE-NOTES-2.16.0.md](docs/RELEASE-NOTES-2.16.0.md)

## 2.15.2 — Market Intelligence

See [docs/RELEASE-NOTES-2.15.2.md](docs/RELEASE-NOTES-2.15.2.md) and the
GitHub Release for v2.15.2.
