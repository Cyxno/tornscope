# TornScope 2.18.4 — AI Trading Analyst

2.18.4 adds an optional, **disabled-by-default**, provider-independent AI
Trading Analyst. Deterministic grounded synthesis works with **no** AI
configuration; the core application is completely unaffected when disabled.
The analyst is read-only by construction: no orders, record edits, Torn API
calls or raw prompts are ever executed or stored.

**Upgrading:** one expand-only migration (`20261228120000_ai_analyst_audit`,
46th). It creates `AiAnalystQuery` and two indexes; no existing table,
column, constraint or row is touched. Migrate before starting the new API.
Rollback is application-only (ADR-0001) — leave the table in place.

## Optional provider configuration

All four env vars are required to enable provider mode; otherwise the
deterministic path is used:

| Env var | Purpose |
|---|---|
| `AI_ANALYST_ENABLED` | `true` to enable provider mode (default: unset/false) |
| `AI_ANALYST_BASE_URL` | HTTPS OpenAI-compatible base URL (SSRF-guarded; loopback plain `http` permitted only outside production) |
| `AI_ANALYST_API_KEY` | Bearer token, server-side only; never logged, returned or audited |
| `AI_ANALYST_MODEL` | Model identifier passed to the provider |

> **Superseded by 2.18.5:** the `fetch`-based adapter had a DNS-rebinding
> TOCTOU gap, followed redirects, and trusted provider-authored claim prose
> and evidence labels while checking only numeric values/citation existence.
> See `docs/RELEASE-NOTES-2.18.5.md` for the corrected DNS-pinned, no-redirect,
> full-grounding adapter. The configuration table above remains accurate.

The original adapter used global `fetch` (zero new runtime dependencies), an 8s
timeout, a 64 KiB response byte cap, `temperature: 0` and a strict Zod
claim schema. URLs with credentials/queries, non-public DNS resolutions or
non-HTTPS schemes were refused. Provider errors fall back to deterministic
grounded synthesis.

## Architecture & grounding

`AI → Zod read-only tools → Existing services → DB`, tool calls always bound
to `currentUser(req).id` (never to question text or provider output):

- Tool registry (`apps/api/src/services/aiAnalystTools.ts`): 7 read-only tools
  (`get_portfolio_intelligence`, `get_trading_signals`, `get_market_heatmap`,
  `get_market_anomalies`, `get_backtest_runs`, `get_opportunities`,
  `get_item_intelligence`), ≤4 calls/ask, 2.5s timeout/tool, 64 KiB output
  cap; no mutating function exists in the registry.
- Pure synthesis (`packages/analytics/src/ai-analyst.ts`): every claim carries
  one of `verified_data`, `calculated_metric`, `historical_observation`,
  `estimate`, `inference`, `missing_information`, plus citations (metric,
  window, asOf, source, tool). `validateAnalystAnswer` rejects ungrounded
  numeric claims and unresolved citations; unknown basis and absent data are
  stated explicitly, never zero-filled.
- `GET /api/ai-analyst/status` — capability status, tool descriptors, limits
  and disclosures; no secrets.
- `POST /api/ai-analyst/ask` — Zod-validated question (3–400 chars), rate
  limited to 20 asks/10min/user.
- UI: optional **Analyst** tab with sample questions, evidence tags, citations
  and explicit capability status.

### Audit

`AiAnalystQuery` records only the SHA-256 hash of the normalized question,
tool names, evidence-class counts, citation count, status (`ok`,
`insufficient_data`, `provider_error`) and duration. No raw prompts, API
keys, credentials or personal journal rows are persisted.

### Testing

- `packages/analytics/tests/ai-analyst.test.ts` (5): deterministic grounding,
  citation/evidence classes, rejection of ungrounded numeric claims and
  unresolved citations, provider fallback dropping, explicit
  `missing_information` when values are null/absent.
- `apps/api/tests/ai-analyst.test.ts` (6): read-only tool registry, bounded
  intent selection, SSRF/invalid URL rejection, disabled-by-default config,
  grounded answers with hashed-only audit, profile isolation, HTTP Zod
  validation and status.
- `packages/database/tests/migration-safety.test.ts`: static expand-only pin
  for migration 46.

## Known limitations

- Answers are structured evidence summaries over fixed read-only tools, not
  open-ended chat or financial advice; the question router is deterministic.
- Provider mode depends on an external OpenAI-compatible endpoint; no
  provider is bundled or recommended, and failures degrade to deterministic
  grounded synthesis.
- SSRF DNS validation checks resolved addresses at configuration time; do not
  point the provider at a host subject to DNS rebinding.
