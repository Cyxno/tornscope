# Runbooks

Operator procedures for known failure modes. Each runbook: symptom → checks →
action → verification. Code facts cited here are the 2.15.2 + 2.16.0-remediation
branch state (see [docs/audits/2.16.0-remediation-manifest.md](../audits/2.16.0-remediation-manifest.md)).

| Runbook | Failure mode |
|---|---|
| [dlq-replay.md](dlq-replay.md) | Jobs exhausted their attempts (dead-letter); inspect and replay safely |
| [redis-loss-recovery.md](redis-loss-recovery.md) | Redis data/volume lost; queued work is gone, scheduler rebuilds due work |
| [worker-wedged-scheduler.md](worker-wedged-scheduler.md) | Worker heartbeat alive/stale confusion, scheduler tick wedged or failing |
| [ghcr-private-pull.md](ghcr-private-pull.md) | `docker compose pull` denied; GHCR packages are private |
| [master-key-rotation.md](master-key-rotation.md) | Rotating `API_KEY_ENCRYPTION_KEY` (decrypt-all / re-encrypt) |
| [prod-rehearsal-check-migration.md](prod-rehearsal-check-migration.md) | Required rehearsal before the DB CHECK-constraints migration (AUD-26) |

## 2.18.4 expand-only migration 46 (`20261228120000_ai_analyst_audit`)

Creates `AiAnalystQuery` plus two indexes (no existing object is touched).
No CHECK rehearsal needed. Verify afterwards:

```sql
SELECT count(*) FROM "AiAnalystQuery";
SELECT count(*) FROM "AiAnalystQuery" WHERE "status" = 'provider_error';
```

Rows are written only by `POST /api/ai-analyst/ask` (20 asks/10min/user) and
store only a SHA-256 question hash, tool names, evidence-class counts, citation
count and status/duration — no raw prompts or provider secrets. If an optional
provider is configured and fails, claims fall back to deterministic grounded
synthesis and the ask is audited as `provider_error`. Rollback is
application-only (ADR-0001): leave the table in place.

## 2.18.3 expand-only migration 45 (`20261227120000_trading_backtest_runs`)

Creates `TradingBacktestRun` plus two indexes (no existing object is touched).
No CHECK rehearsal needed. Verify afterwards:

```sql
SELECT count(*) FROM "TradingBacktestRun";
SELECT count(*) FROM "TradingBacktestRun" WHERE "userId" <> '';
```

Both rows are written only by explicit `POST /api/trading/backtests`, rate-limited
to 20 runs/10min/user. Runs contain hashed inputs/results and summary metrics —
never personal trades, executions or API keys. Rollback is application-only
(ADR-0001): leave the table in place.

## 2.18.1 expand-only migration 44 (`20261225120000_market_sale_observations`)

Creates `TornItemSaleObservation` plus three indexes (no existing object is
touched). No CHECK rehearsal needed. Verify afterwards:

```sql
SELECT count(*) FROM "TornItemSaleObservation";
SELECT count(*) FROM "TornItemSaleObservation" WHERE "salePrice" IS NULL;
```

Both start at 0 and grow only when a user explicitly calls
`POST /api/trading/market/collect-sale-history` (≤5 items/call, 6 calls/10min/user,
24h per-item cache). `salePrice IS NULL` is Torn's real "no sales that day",
never `$0`. Rollback is application-only (ADR-0001): leave the table in place.

## 2.18.0 expand-only migration 43 (`20261224120000_trading_intelligence_circulation`)

No rehearsal of CHECK violations is needed: the migration only executes two
metadata-only `ALTER TABLE … ADD COLUMN "circulation" BIGINT` statements on
`TornItemCatalog` and `TornItemPriceSnapshot`, with no `NOT NULL`, `DEFAULT`,
index, row rewrite or constraint validation. Standard deploy order applies
(backup → one-shot `migrate` service → api/worker/web). Verify afterwards:

```sql
SELECT count(*) FROM "TornItemCatalog" WHERE "circulation" IS NOT NULL;
SELECT count(*) FROM "TornItemPriceSnapshot" WHERE "circulation" IS NOT NULL;
```

Both counts start at 0 and grow with the next daily `torn_catalog` sync;
`NULL` means unknown circulation (never 0). Rollback is application-only
(ADR-0001): redeploy the 2.17.x images and leave the two columns in place.

Related: [Sync reliability](../SYNC-RELIABILITY.md) ·
[Backup & restore](../BACKUP.md) ·
[Database migrations](../DATABASE-MIGRATIONS.md) ·
[Trading Intelligence](../TRADING-INTELLIGENCE.md)
